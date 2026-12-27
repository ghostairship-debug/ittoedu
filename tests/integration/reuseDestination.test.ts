// @vitest-environment node
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }, action) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [],
    elements: [{ handle: 'button', label: '查看', text: action.name === 'html.click' ? '初版' : '查看', role: 'button' }],
    ...(action.name === 'html.click' && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }),
  }),
  readResource: async () => { throw Error('State checks need no images') },
}

it.each(['save', 'reuse', 'edited'] as const)('binds a reader to exactly the selected batch (%s)', async mode => {
  const { send, workspaceRoot, requests } = await creationWorkspace(async turn => {
    if (turn === 1) return [
      { name: 'file.write', input: { path: 'index.html', mode: 'create',
        content: '<!doctype html><meta charset=utf-8><button onclick="this.textContent=document.title">查看</button><script src="app.js"></script>' } },
      { name: 'file.write', input: { path: 'app.js', mode: 'create', content: 'document.title="初版"',
        destination: 'reader.html', check: { steps: [{ action: 'click', target: { label: '查看' }, expect: { text: '初版' } }], detail: 'state' } } },
    ]
    if (turn !== 2) return '无需额外总结'
    if (mode === 'edited') await writeFile(join(workspaceRoot, 'reader.html'), '用户手改')
    return { name: 'file.patch', input: { path: 'app.js', oldText: '初版', newText: '第二版',
      deliver: true, finish: true, ...(mode !== 'save' && { reuseDestination: true }) } }
  }, undefined, false, preview, true)
  const run = await send('先交初版并点击查看，再修改关联脚本。')
  const report = JSON.stringify([run.failure, run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])])
  expect(run.status, report).toBe(mode === 'edited' ? 'partial' : 'completed')
  expect(requests, report).toHaveLength(2)
  const exports = run.tools.filter(t => t.call.name === 'document.export')
  expect(exports, report).toHaveLength(mode === 'save' ? 1 : 2)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(1)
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
    if (turn === 1) return { name: 'file.write', input: { path: 'index.html', mode: 'create',
      content: '<!doctype html><meta charset=utf-8><title>初版</title>', destination: 'reader.html' } }
    if (turn !== 2) return '不再更改'
    return [
      { name: 'file.patch', input: { path: 'index.html', oldText: '</title>', newText: '</title><script src="app.js"></script>' } },
      { name: 'file.write', input: { path: 'app.js', mode: 'create', content: 'document.title="更新版"',
        reuseDestination: true, finish: true } },
    ]
  }, undefined, false, preview, true)
  const run = await send('交初版后补一个脚本并重新交付同一份离线网页。')
  expect(run.status, JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])]))
    .toBe('completed')
  expect(run.requests).toHaveLength(2)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toContain('src="app.js"')
  expect(await readFile(join(workspaceRoot, 'reader.html'), 'utf8')).toContain('更新版')
})

it.each(['write', 'patch', 'same batch'] as const)('continues a saved single-page revision with a late script (%s)', async mode => {
  const { send, workspaceRoot } = await creationWorkspace(turn => {
    if (turn === 1) return { name: 'html.create', input: { finish: false,
      content: '<!doctype html><meta charset=utf-8><h1>初稿</h1><script src="app.js"></script>' } }
    const edit = { name: 'file.patch', input: { oldText: '初稿', newText: '修订稿', ...(mode !== 'same batch' && { finish: false }) } }
    const output = { destination: 'reader.html', finish: true }
    const script = { name: 'file.write', input: { mode: 'create', path: 'app.js',
      content: 'document.title="到站"', ...(mode !== 'patch' && output) } }
    if (turn === 2) return mode === 'same batch' ? [edit, script] : edit
    if (turn === 3 && mode !== 'same batch') return script
    if (turn === 4 && mode === 'patch') return { name: 'file.patch', input: { path: 'app.js', oldText: '到站',
      newText: '到站时间', deliver: true, ...output } }
    return '未交付'
  }, undefined, false, preview, true)
  const run = await send('先修订页面标题，再补脚本并交付离线版。')
  expect(run.status, JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call, t.result?.kind === 'error' && t.result.message])]))
    .toBe('completed')
  expect(run.requests).toHaveLength(mode === 'same batch' ? 2 : mode === 'write' ? 3 : 4)
  expect(await readFile(join(workspaceRoot, 'index.html'), 'utf8')).toContain('修订稿')
  const reader = await readFile(join(workspaceRoot, 'reader.html'), 'utf8')
  expect(reader).toContain('修订稿')
  expect(reader).toContain(mode === 'patch' ? '到站时间' : '到站')
})
