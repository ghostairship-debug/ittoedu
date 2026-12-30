// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportedPageForCheck } from '../../src/main/workbench/execution/exportedPageCheck'
import { isSourceDocumentModel } from '../../src/shared/workbench/document'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

function clickCounter(source: string) {
  const dom = new JSDOM(source, { runScripts: 'dangerously' })
  try {
    const button = dom.window.document.querySelector('button')!
    button.click()
    return button.textContent ?? ''
  } finally { dom.window.close() }
}

function counterPreview(host: () => DocumentHostService, clicks: string[]): NonNullable<HostToolServices['htmlActions']> {
  let viewport = { width: 1280, height: 800 }
  return {
    execute: async (_, { documentId, epoch, revision }, action) => {
      const { model } = host().registry.get(documentId).read()
      if (!isSourceDocumentModel(model)) throw Error('Expected an HTML page')
      const click = action.name === 'html.click'
      if (action.name === 'html.observe') viewport = (action.input as { viewport?: typeof viewport }).viewport ?? viewport
      const text = click ? clickCounter(model.source) : '计数'
      if (click) clicks.push(text)
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
        viewport, readyState: 'complete', errors: [],
        elements: [{ handle: 'counter', label: text, text, role: 'button' }],
        ...(click && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
    },
    readResource: async () => { throw Error('State checks need no images') },
  }
}

it.each([false, true])('settles a refused new page only on a saved revision of that page and export (repaired %s)', async repair => {
  const preview = counterPreview(() => host, [])
  const create = (name: string) => ({ name: 'write', input: { to: name + '.html', offline: 'out-' + name + '.html',
    body: '<!doctype html><h1>New page</h1>' } })
  const { host, workspaceRoot, send } = await creationWorkspace(turn => {
    if (turn === 1) return create('a')
    if (turn === 2) return create('b')
    if (repair && turn === 3) return { name: 'read', input: { from: 'a.html' } }
    if (repair && turn === 4) return { name: 'write', input: { to: 'a.html', offline: 'out-a.html',
      body: [{ old: 'Original', text: 'Corrected' }] } }
    return '已交付。'
  }, undefined, false, preview, true)
  const entry = join(workspaceRoot, 'a.html'), output = join(workspaceRoot, 'out-a.html')
  await writeFile(entry, '<!doctype html><h1>Original</h1>')
  const run = await send('已有网页则修改，分别交付 a.html 和 b.html 对应的 out-a.html 和 out-b.html。')
  expect(await readFile(join(workspaceRoot, 'out-b.html'), 'utf8')).toContain('New page')
  expect(await readFile(entry, 'utf8')).toContain(repair ? 'Corrected' : 'Original')
  if (repair) {
    expect(run.tools.map(tool => tool.call.name)).toEqual(expect.arrayContaining(['file.patch', 'file.save']))
    expect(await readFile(output, 'utf8')).toContain('Corrected')
  } else await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(run.status, run.remainingGoal?.join('\n')).toBe(repair ? 'completed' : 'partial')
})

it('settles the corrected export when its same-batch check was recorded before the export receipt', async () => {
  const clicks: string[] = []
  const preview = counterPreview(() => host, clicks)
  const check = { name: 'run', input: { page: 'show.html', input: [{ target: '计数', expect: '1' }], detail: 'state' } }
  const { host, workspaceRoot, send } = await creationWorkspace(turn => {
    if (turn === 1) return [
      { name: 'write', input: { to: 'index.html', body: '<!doctype html><button onclick="this.textContent=2">计数</button>', offline: 'show.html' } },
      check,
    ]
    if (turn === 2) return [
      { name: 'write', input: { to: 'index.html', body: [{ old: 'this.textContent=2', text: 'this.textContent=1' }], offline: true } },
      check,
    ]
    return '已订正并复测。'
  }, undefined, false, preview, true)
  const run = await send('导出 show.html 并实测计数，若不是 1 则改正、更新同一交付页并重试。')
  expect(clicks).toEqual(['2', '1'])
  expect(clickCounter(await readFile(join(workspaceRoot, 'show.html'), 'utf8'))).toBe('1')
  const second = run.tools.filter(t => t.call.name === 'view.check').at(-1)!
  const output = run.tools.filter(t => t.call.name === 'document.export').at(-1)!
  expect(run.tools.indexOf(second)).toBeLessThan(run.tools.indexOf(output))
  expect(second.result).toMatchObject({ data: { check: { status: 'passed' } } })
  expect(run.status, run.remainingGoal?.join('\n')).toBe('completed')
})

it.each(['same-batch run', 'same-batch re-export', 'same-batch run after undo', 'same-batch re-export after undo',
  'same-batch run before retry', 'before first check', 'before retry', 'after a passed check', 'on the source after delivery'])(
  'uses the written reader while preserving a teacher draft (%s)', async timing => {
    const deferred = timing.startsWith('same-batch')
    const reexport = timing.includes('re-export')
    const restored = timing.endsWith('after undo')
    const beforeRetry = timing.endsWith('before retry')
    const beforeCheck = (deferred && !beforeRetry) || timing === 'before first check'
    const sourceDraft = timing === 'on the source after delivery'
    const passed = sourceDraft || restored || timing === 'after a passed check'
    const clicks: string[] = []
    const preview = counterPreview(() => host, clicks)
    const check = { detail: 'state', steps: [{ action: 'click', target: { label: '计数' }, expect: { text: '1' } }] }
    const { host, workspaceRoot, send } = await creationWorkspace(async turn => {
      if (reexport && turn === 1) return { name: 'read', input: { from: 'index.html' } }
      if (deferred) {
        const batch = reexport ? 2 : 1
        const run = { name: 'run', input: { page: 'show.html', input: [{ target: '计数', expect: '1' }], detail: 'state' } }
        if (turn === batch) return [
          { name: 'write', input: { to: 'index.html', ...(!reexport && { body: page('交付页', passed ? 1 : 2) }), offline: 'show.html' } },
          run,
        ]
        if (beforeRetry && turn === batch + 1) { await editDraft(); return run }
        if (restored && turn === batch + 1) {
          const { documentId, epoch, revision } = host.registry.findOpenFile(show)!.read()
          await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'undo', actor: 'human',
            mutation: { type: 'undo' } })
          return run
        }
        return '核对完成。'
      }
      if (turn === 1) return { name: 'tools.load', input: { names: ['file.patch', 'view.check'] } }
      if (turn === 2) return { name: 'file.patch', input: { path: 'index.html', oldText: '旧名', newText: '新名',
        deliver: true, destination: 'show.html', check } }
      if (turn === 3 && timing !== 'before first check') {
        await editDraft()
        if (!passed) return { name: 'view.check', input: { path: 'show.html', ...check } }
      }
      return '核对完成。'
    }, undefined, !deferred, preview, true)
    const file = join(workspaceRoot, 'index.html'), show = join(workspaceRoot, 'show.html')
    const draft = sourceDraft ? file : show
    const page = (title: string, count: number) =>
      `<!doctype html><h1>${title}</h1><button onclick="this.textContent=${count}">计数</button>`
    async function editDraft() {
      const { documentId, epoch, revision } = await host.open(draft)
      await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: page('教师草稿', passed ? 2 : 1) } } })
    }
    if (beforeCheck) {
      const execute = host.tools.execute.bind(host.tools)
      let edited = false
      host.tools.execute = async (...args) => {
        if (!edited && args[2].name === 'view.check') { edited = true; await editDraft() }
        return execute(...args)
      }
    }
    if (!deferred || reexport) await writeFile(file, page('旧名', passed ? 1 : 2))
    const entry = deferred ? undefined : await host.open(file)
    const run = await send(deferred ? '交付 show.html，实测交付页点击计数后应显示 1。' : '改名，保存并导出 show.html，实测交付页点击计数后应显示 1。', [],
      entry ? [{ documentId: entry.documentId, epoch: entry.epoch, revision: entry.revision, writable: [{ kind: 'document' }] }] : [])
    expect(clickCounter(await readFile(show, 'utf8'))).toBe(passed ? '1' : '2')
    if (sourceDraft) expect(await readFile(file, 'utf8')).toContain('新名')
    if (restored) expect(host.registry.findOpenFile(draft)?.read().dirty).toBe(false)
    else expect(host.registry.findOpenFile(draft)?.read()).toMatchObject({ dirty: true, model: { source: page('教师草稿', passed ? 2 : 1) } })
    const checks = run.tools.filter(tool => tool.call.name === 'view.check')
    expect(clicks).toEqual(beforeCheck && !restored ? [] : [passed ? '1' : '2'])
    expect(checks).toHaveLength(restored || beforeRetry ? 2 : 1)
    if (!passed || restored) expect(checks[restored ? 0 : checks.length - 1]?.result).toMatchObject({ kind: 'read',
      data: { check: { status: 'unverified', initial: { code: 'observation-stale' } } } })
    if (restored) expect(checks.at(-1)?.result).toMatchObject({ data: { check: { status: 'passed' } } })
    expect(run.status, run.remainingGoal?.join('\n')).toBe(passed ? 'completed' : 'partial')
  })

it.each([
  { reexport: true, retryBoth: false }, { reexport: true, retryBoth: true },
  { reexport: false, retryBoth: false }, { reexport: false, retryBoth: true },
])('keeps both requested sizes after undo (re-export: $reexport, retry both: $retryBoth)', async ({ reexport, retryBoth }) => {
  const clicks: string[] = []
  const preview = counterPreview(() => host, clicks)
  const body = '<!doctype html><button onclick="this.textContent=1">计数</button>'
  const batch = reexport ? 2 : 1
  const first = reexport ? 1280 : 600, second = reexport ? 600 : 1280
  const check = (width: number) => ({ name: 'run', input: { page: 'show.html', size: [width, 800],
    input: [{ target: '计数', expect: '1' }], detail: 'state' } })
  const { host, workspaceRoot, send } = await creationWorkspace(async turn => {
    if (turn < batch) return { name: 'read', input: { from: 'index.html' } }
    if (turn === batch) return [
      { name: 'write', input: { to: 'index.html', ...(!reexport && { body }), offline: 'show.html' } },
      check(600), check(1280),
    ]
    if (turn === batch + 1) {
      const { documentId, epoch, revision } = host.registry.findOpenFile(show)!.read()
      await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'undo', actor: 'human',
        mutation: { type: 'undo' } })
      return check(first)
    }
    if (turn === batch + 2 && retryBoth) return check(second)
    return '试答结束。'
  }, undefined, false, preview, true)
  const show = join(workspaceRoot, 'show.html')
  if (reexport) await writeFile(join(workspaceRoot, 'index.html'), body)
  const execute = host.tools.execute.bind(host.tools)
  let edited = false
  host.tools.execute = async (...args) => {
    if (!edited && args[2].name === 'view.check') {
      edited = true
      const { documentId, epoch, revision } = await host.open(show)
      await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: '<h1>教师草稿</h1>' } } })
    }
    return execute(...args)
  }
  const run = await send('导出 show.html，分别在 600 和 1280 宽度实测点击后计数显示 1。')
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  expect(checks).toHaveLength(retryBoth ? 4 : 3)
  for (const t of checks.slice(0, 2)) expect(t.result).toMatchObject({
    data: { check: { status: 'unverified', initial: { code: 'observation-stale' } } },
  })
  expect(clicks).toEqual(retryBoth ? ['1', '1'] : ['1'])
  for (const [i, t] of checks.slice(2).entries()) expect(t.result).toMatchObject({
    data: { check: { status: 'passed', steps: [{ viewport: { width: i === 0 ? first : second } }] } },
  })
  expect(run.status, run.remainingGoal?.join('\n')).toBe(retryBoth ? 'completed' : 'partial')
})

it('does not pin a new edit of the reader itself to its previous export', () => {
  const source = { documentId: 'source', epoch: 'open', revision: 1 }
  const file = { path: 'show.html', fileVersion: 'old' }
  const tool = (callId: string, name: string, input: object, data?: object): ExecutionToolRecord => ({
    callId, requestId: 'request', providerCallId: callId, state: 'returned', origin: 'host',
    call: { name, input }, result: { kind: 'read', data },
  })
  const create = tool('create', 'file.write', {})
  create.revisionDelivery = { documentId: 'source', path: 'index.html', destination: file.path, check: {}, members: [] }
  const write = tool('create:export', 'document.export', { destination: file.path, format: 'html-offline' },
    { ...source, ...file, status: 'written', format: 'html-offline', currentRevision: 1, exportedRevision: 1 })
  write.hostExpectedDocument = source
  const review = tool('create:revisit', 'view.check', { path: file.path }, {
    reviewedFileVersion: file.fileVersion, check: { status: 'passed', steps: [] },
  })
  const edit = tool('edit', 'file.patch', {})
  edit.revisionDelivery = { documentId: 'reader', path: file.path, check: {} }
  const record = { input: {}, tools: [create, write, review, edit] } as ExecutionRunRecord
  const observe = { ...tool('preview', 'view.observe', { path: file.path }), origin: undefined }
  const batch = { ...record, tools: [create, observe, write] }
  expect(exportedPageForCheck(batch, observe)).toEqual(file)
  expect(exportedPageForCheck(batch, { ...observe, requestId: 'next' })).toBeUndefined()
  expect(exportedPageForCheck(record, review)).toEqual(file)
  const retry = tool('edit:revisit', 'view.check', { path: file.path })
  expect(exportedPageForCheck(record, retry)).toBeUndefined()
  expect(exportedPageForCheck(record, { ...retry, origin: undefined })).toBeUndefined()
})
