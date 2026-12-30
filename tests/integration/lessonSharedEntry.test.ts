// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { runEndSummary } from '../../src/main/workbench/execution/executionOutcome'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

const preview: HostToolServices['htmlActions'] = {
  execute: async (_, { documentId, epoch, revision }) => ({
    source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
    readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
  }),
  readResource: async () => { throw Error('No images requested') },
}

it.each(['open before patch', 'open after patch', 'edited'])('checks the shared data for the selected lesson (%s)', async mode => {
  let inspectData: () => Promise<unknown>
  const { host, requests, send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) {
      if (mode === 'open before patch') await inspectData()
      return { name: 'write', input: { to: 'shared.js', body: [{ old: 'rain = 30', text: 'rain = 28' }] } }
    }
    if (turn === 2) {
      if (mode !== 'open before patch') await inspectData()
      return { name: 'write', input: { offline: { entry: 'b.html', to: '课堂-b.html' }, finish: true } }
    }
    return '收到。'
  }, undefined, true, preview, true)
  const file = (name: string) => join(workspaceRoot, name)
  const page = '<!doctype html><meta charset=utf-8><title>一班</title><script src="shared.js"></script>'
  const data = 'const rain = 30; document.title += " | " + rain'
  await writeFile(file('a.html'), page)
  const selected = page.replace('一班', '二班手改')
  await writeFile(file('b.html'), mode === 'open before patch' ? selected : page.replace('一班', '二班'))
  await writeFile(file('课堂-a.html'), '<title>一班旧稿</title>')
  await writeFile(file('shared.js'), data)
  const edit = async (name: string, source: string) => {
    const { documentId, epoch, revision } = await host.open(file(name))
    await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    return { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' as const }] }
  }
  const first = await edit('a.html', page.replace('一班', '一班手改'))
  const second = mode === 'open before patch'
    ? await host.open(file('b.html')).then(({ documentId, epoch, revision }) =>
        ({ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }))
    : await edit('b.html', selected)
  inspectData = () => mode === 'edited' ? edit('shared.js', data.replace('30', '45')) : host.open(file('shared.js'))
  const run = await send('把共用数据改为 28，保留手改，只导出二班。', [], [second])
  expect(await readFile(file('shared.js'), 'utf8')).toBe(data.replace('30', '28'))
  expect(await readFile(file('a.html'), 'utf8')).toBe(page)
  expect(await readFile(file('课堂-a.html'), 'utf8')).toBe('<title>一班旧稿</title>')
  expect(await host.internalAPI.read(first.documentId)).toMatchObject({ dirty: true, model: { source: expect.stringContaining('一班手改') } })
  if (mode === 'edited') {
    expect(host.registry.findOpenFile(file('shared.js'))?.read()).toMatchObject({ dirty: true, model: { source: data.replace('30', '45') } })
    await expect(readFile(file('课堂-b.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).toBe('partial')
    expect(runEndSummary(run)).toContain('未导出“课堂-b.html”')
    return
  }
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  const receipt = requests.at(-1)!.messages.find(m => typeof m.content === 'string' && m.content.startsWith('工作流回执'))?.content
  expect(receipt).toContain('已保存 shared.js')
  expect(receipt).toContain('已导出 ' + file('课堂-b.html'))
  expect(receipt).not.toContain('a.html')
  const { window } = new JSDOM(await readFile(file('课堂-b.html'), 'utf8'), { runScripts: 'dangerously' })
  try { expect(window.document.title).toBe('二班手改 | 28') }
  finally { window.close() }
})

it.each([
  { name: 'index.html', beforeExport: false },
  { name: 'board.js', beforeExport: false },
  { name: 'index.html', beforeExport: true },
])('keeps a newer teacher edit in $name separate from the saved revision (before export $beforeExport)', async ({ name, beforeExport }) => {
  const linked = name === 'board.js'
  const source = linked ? 'document.title="夜场六点"' : '<!doctype html><title>夜场六点</title>'
  const delivered = source.replace('六点', '七点'), draft = source.replace('六点', '八点')
  const { host, send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'write', input: { to: name, body: [{ old: '六点', text: '七点' }],
      offline: linked ? { entry: 'index.html', to: 'show.html' } : 'show.html', finish: true } }
    if (!beforeExport && turn === 2) await editDraft()
    return beforeExport ? '只保存了原件。' : '已交七点版。'
  }, undefined, true, preview, true)
  const original = join(workspaceRoot, name), entry = join(workspaceRoot, 'index.html')
  const editDraft = async () => {
    const { documentId, epoch, revision } = await host.open(original)
    await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  }
  if (beforeExport) {
    const execute = host.tools.execute.bind(host.tools)
    host.tools.execute = async (...args) => {
      if (args[2].name === 'document.export') await editDraft()
      return execute(...args)
    }
  }
  if (linked) await writeFile(entry, '<!doctype html><script src="board.js"></script>')
  await writeFile(original, source)
  if (linked) await host.open(original)
  const { documentId, epoch, revision } = await host.open(entry)
  const run = await send('将六点改为七点，保存原件并导出 show.html。', [],
    [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(await readFile(original, 'utf8')).toBe(delivered)
  expect(host.registry.findOpenFile(original)?.read()).toMatchObject({ dirty: true, model: { source: draft } })
  if (beforeExport) {
    expect(run.tools.find(t => t.call.name === 'document.export')?.result).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
    await expect(readFile(join(workspaceRoot, 'show.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.status).toBe('partial')
    expect(run.remainingGoal?.join(' ')).toContain('导出 show.html')
    expect(run.remainingGoal?.join(' ')).not.toContain('保存本批原件')
    return
  }
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('七点')
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
})

it('keeps the first export distinct when its entry closes before reexport', async () => {
  const { host, send, workspaceRoot } = await creationWorkspace(async turn => {
    if (turn === 1) return { name: 'write', input: { to: 'index.html', offline: 'show.html', finish: false } }
    if (turn === 2) return { name: 'write', input: { to: 'board.js', body: [{ old: '六点', text: '七点' }], finish: false } }
    if (turn === 3) {
      await host.operate({ type: 'close', documentId, discardDirty: false })
      return { name: 'write', input: { to: 'index.html', offline: true, finish: true } }
    }
    return '已收到。'
  }, undefined, true, preview, true)
  const entry = join(workspaceRoot, 'index.html'), script = join(workspaceRoot, 'board.js')
  await writeFile(script, 'document.title="晚场六点"')
  await writeFile(entry, '<button>查看</button><script src="board.js"></script>')
  const { documentId, epoch, revision } = await host.open(entry)
  const run = await send('先交六点版，再更新同份独立页至七点。', [], [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }])
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.result)).toMatchObject([
    { kind: 'read', data: { status: 'written' } }, { kind: 'error', code: 'delivery-rejected' },
  ])
  expect(await readFile(join(workspaceRoot, 'show.html'), 'utf8')).toContain('六点')
  expect(await readFile(script, 'utf8')).toContain('七点')
  expect(run.status).toBe('partial')
  expect(runEndSummary(run)).toContain('show.html')
  expect(runEndSummary(run)).not.toContain(documentId)
})
