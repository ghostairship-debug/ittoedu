// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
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

it.each(['before first check', 'before retry', 'after a passed check', 'on the source after delivery'])(
  'uses the written reader when the teacher starts a draft %s', async timing => {
    const sourceDraft = timing === 'on the source after delivery'
    const passed = sourceDraft || timing === 'after a passed check'
    const clicks: string[] = []
    const preview: HostToolServices['htmlActions'] = {
      execute: async (_, { documentId, epoch, revision }, action) => {
        const { model } = host.registry.get(documentId).read()
        if (!isSourceDocumentModel(model)) throw Error('Expected an HTML page')
        const click = action.name === 'html.click'
        const text = click ? clickCounter(model.source) : '计数'
        if (click) clicks.push(text)
        return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
          viewport: { width: 1280, height: 800 }, readyState: 'complete', errors: [],
          elements: [{ handle: 'counter', label: text, text, role: 'button' }],
          ...(click && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
      },
      readResource: async () => { throw Error('State checks need no images') },
    }
    const check = { detail: 'state', steps: [{ action: 'click', target: { label: '计数' }, expect: { text: '1' } }] }
    const { host, workspaceRoot, send } = await creationWorkspace(async turn => {
      if (turn === 1) return { name: 'tools.load', input: { names: ['file.patch', 'view.check'] } }
      if (turn === 2) return { name: 'file.patch', input: { path: 'index.html', oldText: '旧名', newText: '新名',
        deliver: true, destination: 'show.html', check } }
      if (turn === 3 && timing !== 'before first check') {
        await editDraft()
        if (!passed) return { name: 'view.check', input: { path: 'show.html', ...check } }
      }
      return '核对完成。'
    }, undefined, true, preview, true)
    const file = join(workspaceRoot, 'index.html'), show = join(workspaceRoot, 'show.html')
    const draft = sourceDraft ? file : show
    const page = (title: string, count: number) =>
      `<!doctype html><h1>${title}</h1><button onclick="this.textContent=${count}">计数</button>`
    await writeFile(file, page('旧名', passed ? 1 : 2))
    const { documentId, epoch, revision } = await host.open(file)
    async function editDraft() {
      const { documentId, epoch, revision } = await host.open(draft)
      await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'teacher', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: page('教师草稿', passed ? 2 : 1) } } })
    }
    if (timing === 'before first check') {
      const execute = host.tools.execute.bind(host.tools)
      host.tools.execute = async (...args) => {
        if (args[2].name === 'view.check') await editDraft()
        return execute(...args)
      }
    }
    const run = await send('改名，保存并导出 show.html，实测交付页点击计数后应显示 1。', [],
      [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
    expect(clickCounter(await readFile(show, 'utf8'))).toBe(passed ? '1' : '2')
    if (sourceDraft) expect(await readFile(file, 'utf8')).toContain('新名')
    expect(host.registry.findOpenFile(draft)?.read()).toMatchObject({ dirty: true, model: { source: page('教师草稿', passed ? 2 : 1) } })
    expect(clicks).toEqual(timing === 'before first check' ? [] : [passed ? '1' : '2'])
    const checks = run.tools.filter(tool => tool.call.name === 'view.check')
    expect(checks).toHaveLength(timing === 'before retry' ? 2 : 1)
    if (!passed) expect(checks.at(-1)?.result).toMatchObject({ kind: 'read',
      data: { check: { status: 'unverified', initial: { code: 'observation-stale' } } } })
    expect(run.status).toBe(passed ? 'completed' : 'partial')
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
  expect(exportedPageForCheck(record, review)).toEqual(file)
  const retry = tool('edit:revisit', 'view.check', { path: file.path })
  expect(exportedPageForCheck(record, retry)).toBeUndefined()
  expect(exportedPageForCheck(record, { ...retry, origin: undefined })).toBeUndefined()
})
