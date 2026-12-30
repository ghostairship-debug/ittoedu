// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { DocumentFileSession } from '../../src/renderer/documentFiles/documentFileSession'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'

const hosts = testDocumentHosts()
const views: DocumentFileSession[] = []
const roots: string[] = []
afterEach(async () => {
  for (const view of views.splice(0)) view.dispose()
  await hosts.close()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected fixture path')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function fixture(original: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'observed-baseline-'))
  roots.push(root)
  const filename = path.join(root, 'order.md')
  await fs.writeFile(filename, original)
  const { host, documents } = hosts.track(createMarkdownTestHost(path.join(root, 'journal')))
  const files = createLessonDocumentFiles({ recoveryDirectory: path.join(root, 'raw'), validateTarget: async () => {}, documents })
  const open = async () => {
    const view = new DocumentFileSession({ kind: 'file', path: filename }, { ...files, documents })
    views.push(view)
    await view.open()
    return view
  }
  return { root, filename, host, documents, open, view: await open() }
}

it.each([9, 8])('merges from the version kept local while inactive when the next price is %s', async price => {
  const order = (price: number, count: number, day: string) => `单价 ${price}\n数量 ${count}\n日期 ${day}`
  const { root, filename, host, open, view } = await fixture(order(1, 1, '周一'))
  view.edit(order(1, 2, '周一'))
  expect(await view.drain()).toBe(true)
  view.setActive(false)

  // The old workspace's task rejected price 9 without saving over the file.
  const agent = new AgentFileService(host)
  const context = { runId: 'background', workspaceRoot: root, permission: 'workspace' as const }
  await fs.writeFile(filename, order(9, 1, '周一'))
  await agent.execute(context, 'file.observe', { path: filename }, 'compare')
  const kept = await agent.execute(context, 'file.reconcile', { path: filename, choice: 'local' }, 'keep')
  expect(kept.data).toMatchObject({ status: 'reconciled', dirty: true, saved: false })
  expect(view.committedDocument?.model).toMatchObject({ source: order(1, 2, '周一') })

  await fs.writeFile(filename, order(price, 1, '周五'))
  view.setActive(true)
  await vi.waitFor(() => expect(view.getSnapshot().source).toContain('周五'))
  view.setActive(false)
  expect(view.getSnapshot()).toMatchObject({ source: order(1, 2, '周五'), dirty: true, error: null })
  expect(await fs.readFile(filename, 'utf8')).toBe(order(price, 1, '周五'))
  if (price === 9) {
    await vi.waitFor(() => expect(view.getSnapshot().conflict).toBeNull())
    expect(await view.flush()).toBe(true)
    expect(await fs.readFile(filename, 'utf8')).toBe(order(1, 2, '周五'))
  } else {
    expect(view.getSnapshot().conflictHunks).toMatchObject([{ base: '9', local: '1', remote: '8' }])
    const { id } = view.getSnapshot().conflictHunks[0]!
    view.setConflictDraft(id, '7')
    expect(await view.preserveAndClose()).toBe(true)
    const reopened = await open()
    expect(reopened.getSnapshot().conflictDrafts).toEqual({ [id]: '7' })
    await reopened.resolveConflictHunk(id, 'local', '7')
    expect(await fs.readFile(filename, 'utf8')).toBe(order(7, 2, '周五'))
  }
})

it('respects a keep-local decision made while the foreground check drains the current draft', async () => {
  const { root, filename, host, documents, view } = await fixture('单价 1\n数量 1')
  view.edit('单价 1\n数量 2')
  expect(await view.drain()).toBe(true)
  view.setActive(false)
  await fs.writeFile(filename, '单价 9\n数量 1')
  const agent = new AgentFileService(host)
  const context = { runId: 'background', workspaceRoot: root, permission: 'workspace' as const }
  await agent.execute(context, 'file.observe', { path: filename }, 'compare')
  const observed = await documents.observeFile(view.documentId!)
  const read = documents.read.bind(documents)
  vi.spyOn(documents, 'read').mockImplementationOnce(async id => {
    await agent.execute(context, 'file.reconcile', { path: filename, choice: 'local' }, 'keep')
    return read(id)
  })
  await (view as unknown as { observe(observation: typeof observed): Promise<void> }).observe(observed)
  expect(view.getSnapshot()).toMatchObject({ source: '单价 1\n数量 2', conflict: null, dirty: true })
  expect(await view.flush()).toBe(true)
  expect(await fs.readFile(filename, 'utf8')).toBe('单价 1\n数量 2')
})

it.each(['before any choice', 'after manually restoring the original'])('keeps a card undo on another line %s', async timing => {
  const { filename, host, view } = await fixture('北门\n观察\n白鹭\n行程\n铅笔')
  const local = '东门\n观察\n野鸭\n行程\n铅笔'
  view.edit(local)
  expect(await view.drain()).toBe(true)
  view.setActive(false)
  const { documentId, epoch, revision } = view.committedDocument!
  const owner = host.registry.get(documentId)
  const range = { kind: 'markdown-range' as const, from: local.indexOf('铅笔'), to: local.length }
  const card = new ElementChangeTracker('card', documentId, range, owner, owner.read())
  card.bindRun('pencil')
  const edited = await owner.execute({ documentId, epoch, actor: 'agent', runId: 'pencil', baseRevision: revision,
    operationId: 'change-pencil', mutation: { type: 'command',
      command: { type: 'markdown.splice', from: range.from, to: range.to, text: '彩笔' } } })
  expect(edited.status).toBe('applied')
  card.finish()
  await fs.writeFile(filename, '西门\n观察\n灰雁\n行程\n铅笔')
  view.setActive(true)
  await vi.waitFor(() => expect(view.getSnapshot().conflictHunks).toHaveLength(2))
  view.setActive(false)
  const [gate, bird] = view.getSnapshot().conflictHunks
  const manual = timing === 'after manually restoring the original'
  if (manual) {
    view.setConflictDraft(gate!.id, '北')
    await view.resolveConflictHunk(gate!.id, 'local', '北')
    expect(view.committedDocument?.model).toMatchObject({ source: '北门\n观察\n野鸭\n行程\n彩笔' })
  }
  expect((await card.revert('submission', 'undo')).status).toBe('applied')
  if (!manual) {
    expect(view.committedDocument?.model).toMatchObject({ source: local })
    await view.resolveConflictHunk(gate!.id, 'remote')
  }
  const expected = (manual ? '北门' : '西门') + '\n观察\n野鸭\n行程\n铅笔'
  expect(view.committedDocument?.model).toMatchObject({ source: expected })
  await view.resolveConflictHunk(bird!.id, 'local')
  expect(await fs.readFile(filename, 'utf8')).toBe(expected)
})
