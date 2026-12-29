// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { ModelRequest } from '../../src/shared/workbench/modelProvider'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

function workflowReceipt(request: ModelRequest) {
  return request.messages.findLast(m => typeof m.content === 'string' && m.content.startsWith('工作流回执'))?.content
}

const preview: NonNullable<HostToolServices['htmlActions']> = {
  execute: async (_, { documentId, epoch, revision }, action) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [],
    elements: [{ handle: 'button', label: '查看', text: action.name === 'html.click' ? '初版' : '查看', role: 'button' }],
    ...(action.name === 'html.click' && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }),
  }),
  readResource: async () => { throw Error('State checks need no images') },
}

// Model calls are journaled together, before host saves and exports. Read
// the actual output at dispatch to prove which edition the action sees.
function observeReader(filename: () => string) {
  let clicked: string | undefined
  const review: HostToolServices['htmlActions'] = { ...preview, execute: async (context, identity, action) => {
    if (action.name === 'html.click') clicked = await readFile(filename(), 'utf8')
    return preview.execute(context, identity, action)
  } }
  return { review, clicked: () => clicked }
}

it('exports a read workspace entry without rewriting it and checks the new reader', async () => {
  const output = '新独立页.html'
  const { review, clicked } = observeReader(() => join(workspaceRoot, output))
  const { send, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'read', input: { from: 'index.html' } }
    if (turn === 2) return [
      { name: 'write', input: { to: 'index.html', offline: output, finish: true } },
      { name: 'run', input: { page: output, input: [{ target: '查看' }], detail: 'state' } },
    ]
    return '已导出新独立页，已点击查看。'
  }, undefined, false, review, true)
  const source = '<button>查看</button><script src="board.js"></script>'
  await writeFile(join(workspaceRoot, 'index.html'), source)
  await writeFile(join(workspaceRoot, 'board.js'), 'document.title="晚场六点"')
  const run = await send('将已有展板导出为新独立页并点查看。')
  const report = JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])])
  expect(run.status, report).toBe('completed')
  expect(run.requests, report).toHaveLength(3)
  const receipt = workflowReceipt(requests[2])
  expect(receipt).toContain('已导出 ' + join(workspaceRoot, output))
  expect(receipt).toContain('交互检查 unverified')
  expect(receipt).not.toContain('未确认保存')
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(1)
  expect(run.tools.some(t => ['file.patch', 'file.save', 'file.write'].includes(t.call.name))).toBe(false)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(source)
  expect(clicked()).toContain('晚场六点')
  expect(await readFile(join(workspaceRoot, output), 'utf8')).toContain('晚场六点')
})

it('exports only the named page when a fresh batch creates two entries', async () => {
  const { send, workspaceRoot } = await creationWorkspace(turn => turn === 1 ? [
    { name: 'write', input: { to: 'other.html', body: '<h1>另一场</h1>' } },
    { name: 'write', input: { to: 'board.html', body: '<h1>主场</h1><script src="board.js"></script>' } },
    { name: 'write', input: { to: 'board.js', body: 'document.title="晚场六点"',
      offline: { entry: 'board.html', to: 'show.html' }, finish: true } },
  ] : '已保存原件并导出主场独立页。', undefined, false, preview, true)
  const result = await send('原件分两场，主场另交一份独立页。')
  expect(result.status, JSON.stringify(result.remainingGoal)).toBe('completed')
  expect(result.requests).toHaveLength(2)
  const output = await readFile(join(workspaceRoot, 'show.html'), 'utf8')
  expect(output).toContain('主场')
  expect(output).toContain('晚场六点')
  expect(output).not.toContain('另一场')
})

it.each(['named', 'after export'])('saves the existing entry patch before exporting on a new dependency (%s)', async mode => {
  const reuse = mode === 'after export'
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'read', input: { from: 'index.html' } }
    if (turn === 2 && reuse) return { name: 'write', input: { to: 'index.html', offline: 'show.html' } }
    if (turn === (reuse ? 3 : 2)) return [
      { name: 'write', input: { to: 'index.html', body: [{ old: '</h1>', text: '</h1><script src="board.js"></script>' }] } },
      { name: 'write', input: { to: 'board.js', body: 'document.title="晚场六点"',
        offline: reuse ? true : { entry: 'index.html', to: 'show.html' }, finish: true } },
    ]
    return '已保存展板和脚本，更新了独立页。'
  }, undefined, false, preview, true)
  const entry = join(workspaceRoot, 'index.html')
  await writeFile(entry, '<!doctype html><h1>手改展板</h1>')
  const result = await send('在展板中接入新脚本，交一份独立页。')
  expect(result.status, JSON.stringify([result.remainingGoal, result.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])]))
    .toBe('completed')
  expect(result.requests).toHaveLength(reuse ? 4 : 3)
  expect(await readFile(entry, 'utf8')).toContain('src="board.js"')
  const output = await readFile(join(workspaceRoot, 'show.html'), 'utf8')
  expect(output).toContain('手改展板')
  expect(output).toContain('晚场六点')
})

it('returns a rejected finish patch to the author for a separate export without replaying writes', async () => {
  const page = '<button>查看</button><script src="board.js"></script>'
  const { send, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return [
      { name: 'write', input: { to: 'board.js', body: 'document.title="晚场六点"' } },
      { name: 'write', input: { to: 'index.html', body: page, offline: 'show.html' } },
    ]
    if (turn === 2) return { name: 'tools.load', input: { names: ['file.patch'] } }
    if (turn === 3) return { name: 'file.patch', input: { path: 'board.js', oldText: '六点', newText: '七点' } }
    if (turn === 4) return { name: 'file.patch', input: { path: 'index.html', source: 'workspace',
      deliver: true, reuseDestination: true, finish: true, check: { steps: [{ action: 'click', target: { label: '查看' } }] } } }
    if (turn === 5) return { name: 'write', input: { to: 'index.html', offline: true, finish: true } }
    return '已更新原来的独立页至七点。'
  }, undefined, false, preview, true)
  const run = await send('先交六点版，再把时间改到七点并更新原来的独立页。')
  const report = JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call.name, t.result?.kind === 'error' && t.result.message])])
  expect(run.tools.filter(t => t.call.name === 'file.patch').map(t => t.result), report).toMatchObject([
    { kind: 'read' }, { kind: 'error', code: 'invalid-tool-arguments', message: expect.stringContaining('edits') },
  ])
  expect(requests, report).toHaveLength(6)
  expect(workflowReceipt(requests[5])).toContain('已导出 ' + join(workspaceRoot, 'show.html'))
  expect(String(requests[4].messages.findLast(m => m.role === 'tool')?.content)).toContain('edits')
  expect(run.status, report).toBe('completed')
  expect(run.tools.filter(t => t.call.name === 'file.write')).toHaveLength(2)
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.requestId))
    .toEqual([requests[0].requestId, requests[4].requestId])
  expect(run.tools.some(t => t.call.name === 'view.check')).toBe(false)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toBe(page)
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('晚场七点')
})

it('reuses the explicit cold entry on a second script-only submission and checks the updated output', async () => {
  const { review, clicked } = observeReader(() => join(workspaceRoot, 'show.html'))
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'read', input: { from: 'board.js' } }
    if (turn === 2) return { name: 'write', input: { to: 'board.js', body: [{ old: '六点', text: '七点' }],
      offline: { entry: 'index.html', to: 'show.html' } } }
    if (turn === 3) return [
      { name: 'write', input: { to: 'board.js', body: [{ old: '七点', text: '八点' }], offline: true, finish: true } },
      { name: 'run', input: { page: 'show.html', input: [{ target: '查看' }], detail: 'state' } },
    ]
    return '已更新至八点并点击查看。'
  }, undefined, false, review, true)
  await writeFile(join(workspaceRoot, 'board.js'), 'document.title="晚场六点"')
  await writeFile(join(workspaceRoot, 'index.html'), '<button>查看</button><script src="board.js"></script>')
  const run = await send('先交七点版，再更新同份独立页至八点并点查看。')
  const report = JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])])
  expect(run.status, report).toBe('completed')
  expect(run.requests, report).toHaveLength(4)
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.result)).toMatchObject([
    { data: { status: 'written', path: join(workspaceRoot, 'show.html') } },
    { data: { status: 'written', path: join(workspaceRoot, 'show.html') } },
  ])
  expect(clicked()).toContain('晚场八点')
  expect(await readFile(join(workspaceRoot, 'board.js'), 'utf8')).toContain('晚场八点')
})

it.each(['refresh', 'dirty', 'edited', 'unrelated'] as const)('uses a named cold entry from the last linked patch (%s)', async mode => {
  const source = '<!doctype html><link rel="stylesheet" href="theme.css"><h1>展板</h1><script src="board.js"></script>'
  const entry = mode === 'unrelated' ? 'other.html' : 'index.html'
  const { send, host, workspaceRoot, requests } = await creationWorkspace(turn => {
    if (turn === 1) return [
      { name: 'write', input: { to: 'board.js', body: 'document.title="晚场六点"' } },
      { name: 'write', input: { to: 'theme.css', body: 'h1{color:teal}' } },
      { name: 'write', input: { to: 'index.html', body: source, offline: 'show.html', finish: true } },
    ]
    if (turn === 2) return '已创建展板并导出独立页。'
    if (turn === 3) return [{ name: 'read', input: { from: 'board.js' } }, { name: 'read', input: { from: 'theme.css' } }]
    if (turn === 4) return [
      { name: 'write', input: { to: 'board.js', body: [{ old: '晚场六点', text: '晚场七点' }] } },
      { name: 'write', input: { to: 'theme.css', body: [{ old: 'teal', text: 'purple' }],
        offline: { entry, to: 'show.html' }, finish: true } },
    ]
    return mode === 'edited' || mode === 'unrelated' ? '原独立页未更新。' : '已更新指定的独立页。'
  }, undefined, false, preview, true)
  const file = (name: string) => join(workspaceRoot, name)
  const initial = await send('创建展板和独立页。')
  expect(initial.status, JSON.stringify(initial.remainingGoal)).toBe('completed')
  expect(initial.requests).toHaveLength(2)
  for (const { documentId } of host.registry.list())
    await host.operate({ type: 'close', documentId, discardDirty: false })
  await writeFile(file('other.html'), '<h1>其他页</h1>')
  const updated = source.replace('展板', '手改展板')
  if (mode === 'dirty') {
    const { documentId, epoch, revision } = await host.open(file('index.html'))
    await host.registry.get(documentId).execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: updated } } })
  } else await writeFile(file('index.html'), updated)
  if (mode === 'edited') await writeFile(file('show.html'), '读者手改')
  const result = await send('改时间和配色，更新指定的独立页。')
  const report = JSON.stringify([result.remainingGoal, result.failure,
    result.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])])
  const delivered = mode === 'refresh' || mode === 'dirty'
  expect(result.status, report).toBe(delivered ? 'completed' : 'partial')
  expect(result.requests, report).toHaveLength(3)
  expect(result.tools.filter(t => !t.origin && t.call.name === 'file.read').map(t => t.call.input))
    .toMatchObject([{ path: 'board.js' }, { path: 'theme.css' }])
  expect(await readFile(file('index.html'), 'utf8')).toBe(mode === 'dirty' ? source : updated)
  if (mode === 'dirty') expect(host.registry.findOpenFile(file('index.html'))?.read())
    .toMatchObject({ dirty: true, model: { source: updated } })
  const output = await readFile(file('show.html'), 'utf8')
  if (delivered) {
    expect(output).toContain('手改展板')
    expect(output).toContain('晚场七点')
    expect(output).toContain('purple')
  } else if (mode === 'edited') {
    expect(output).toBe('读者手改')
    expect(result.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({ code: 'delivery-rejected' })
  } else {
    expect(output).toContain('晚场六点')
    expect(workflowReceipt(requests[4])).toContain('仅能在可交付的当前稿或关联文件的补丁上请求交付')
    expect(result.tools.some(t => t.call.name === 'document.export')).toBe(false)
  }
})

it.each(['save', 'reuse', 'edited'] as const)('binds a reader to exactly the selected batch (%s)', async mode => {
  const { review, clicked } = observeReader(() => join(workspaceRoot, 'reader.html'))
  const { send, workspaceRoot, requests } = await creationWorkspace(async turn => {
    if (turn === 1) return [
      { name: 'write', input: { to: 'index.html',
        body: '<!doctype html><meta charset=utf-8><button onclick="this.textContent=document.title">查看</button><script src="app.js"></script>' } },
      { name: 'write', input: { to: 'app.js', body: 'document.title="初版"', offline: 'reader.html' } },
      { name: 'run', input: { page: 'reader.html', input: [{ target: '查看', expect: '初版' }], detail: 'state' } },
    ]
    if (turn !== 2) return mode === 'reuse' ? '已更新独立页。' : '脚本已更新，独立页未更新。'
    if (mode === 'edited') await writeFile(join(workspaceRoot, 'reader.html'), '用户手改')
    return { name: 'write', input: { to: 'app.js', body: [{ old: '初版', text: '第二版' }],
      finish: true, ...(mode !== 'save' && { offline: true }) } }
  }, undefined, false, review, true)
  const run = await send('先交初版并点击查看，再修改关联脚本。')
  const report = JSON.stringify([run.failure, run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])])
  expect(run.status, report).toBe(mode === 'edited' ? 'partial' : 'completed')
  expect(requests, report).toHaveLength(3)
  const receipt = workflowReceipt(requests[2])
  expect(receipt).toContain('app.js')
  if (mode === 'reuse') expect(receipt).toContain('已导出 ' + join(workspaceRoot, 'reader.html'))
  else expect(receipt).not.toContain('已导出')
  expect(receipt).not.toContain('交互检查 passed')
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(exports, report).toHaveLength(mode === 'save' ? 1 : 2)
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  expect(checks).toHaveLength(1)
  expect(run.tools.some(t => t.requestId === checks[0].requestId && t.call.name === 'view.observe')).toBe(false)
  expect(clicked()).toContain('初版')
  expect(checks[0].result).toMatchObject({ data: { check: { status: 'passed' } } })
  expect(exports[0].result).toMatchObject({ data: { status: 'written', exportedRevision: 0 } })
  if (mode === 'reuse') expect(exports[1].result).toMatchObject({ data: { status: 'written', exportedRevision: 1 } })
  if (mode === 'edited') expect(exports[1].result).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  expect(await readFile(join(workspaceRoot, 'app.js'), 'utf8')).toContain('第二版')
  expect(await readFile(join(workspaceRoot, 'reader.html'), 'utf8')).toContain(
    mode === 'edited' ? '用户手改' : mode === 'reuse' ? '第二版' : '初版')
  expect(await readdir(workspaceRoot)).toHaveLength(3)
})

it('accepts a reader refresh on a new dependency together with the patch that links it', async () => {
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'write', input: { to: 'index.html',
      body: '<!doctype html><meta charset=utf-8><title>初版</title>', offline: 'reader.html' } }
    if (turn !== 2) return '已接入脚本并重新交付。'
    return [
      { name: 'write', input: { to: 'index.html', body: [{ old: '</title>', text: '</title><script src="app.js"></script>' }] } },
      { name: 'write', input: { to: 'app.js', body: 'document.title="更新版"', offline: true, finish: true } },
    ]
  }, undefined, false, preview, true)
  const run = await send('交初版后补一个脚本并重新交付同一份离线网页。')
  expect(run.status, JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])]))
    .toBe('completed')
  expect(run.requests).toHaveLength(3)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toContain('src="app.js"')
  expect(await readFile(join(workspaceRoot, 'reader.html'), 'utf8')).toContain('更新版')
})

it.each(['write', 'patch', 'same batch'] as const)('continues the explicit single-page extension with a late script (%s)', async mode => {
  const { send, workspaceRoot } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'tools.load', input: { names: ['html.create'] } }
    const offered = (name: string) => request.tools?.some(tool => tool.name === name)
    if (turn === 2) {
      expect(offered('html.create')).toBe(true)
      return { name: 'html.create', input: { finish: false,
        content: '<!doctype html><meta charset=utf-8><h1>初稿</h1><script src="app.js"></script>' } }
    }
    const compact = offered('write')
    const edit = compact
      ? { name: 'write', input: { body: [{ old: '初稿', text: '修订稿' }], ...(mode !== 'same batch' && { finish: false }) } }
      : { name: 'file.patch', input: { oldText: '初稿', newText: '修订稿', ...(mode !== 'same batch' && { finish: false }) } }
    const output = compact ? { offline: 'reader.html', finish: true } : { destination: 'reader.html', finish: true }
    const content = 'document.title="到站"'
    const script = compact
      ? { name: 'write', input: { to: 'app.js', body: content, ...(mode !== 'patch' && output) } }
      : { name: 'file.write', input: { mode: 'create', path: 'app.js', content, ...(mode !== 'patch' && output) } }
    if (turn === 3) return mode === 'same batch' ? [edit, script] : edit
    if (turn === 4 && mode !== 'same batch') return script
    if (turn === 5 && mode === 'patch') return compact
      ? { name: 'write', input: { to: 'app.js', body: [{ old: '到站', text: '到站时间' }], ...output } }
      : { name: 'file.patch', input: { path: 'app.js', oldText: '到站', newText: '到站时间', deliver: true, ...output } }
    return '已修改标题、补充脚本并交付离线版。'
  }, undefined, false, preview, true)
  const run = await send('先修订页面标题，再补脚本并交付离线版。')
  expect(run.status, JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])]))
    .toBe('completed')
  expect(run.requests).toHaveLength(mode === 'same batch' ? 4 : mode === 'write' ? 5 : 6)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toContain('修订稿')
  const reader = await readFile(join(workspaceRoot, 'reader.html'), 'utf8')
  expect(reader).toContain('修订稿')
  expect(reader).toContain(mode === 'patch' ? '到站时间' : '到站')
})
