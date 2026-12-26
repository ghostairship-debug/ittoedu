// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([false, true])('delivers the pinned Markdown draft without a parent preview (edited during delivery: %s)', async changed => {
  const disk = '旧安排在周五'
  // A short Markdown file now fits the parent preview. Keep this draft
  // beyond that preview but within a single native author's material budget.
  const current = 'Meeting notes. '.repeat(600) + '改在下周一'
  const later = '再改到下周二'
  const { host, workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'tools.load', input: { names: ['workflow'] } }
    if (turn === 2) return { name: 'workflow', input: { files: [{ path: 'notice.md', task: '写通知' }], finish: true } }
    return JSON.stringify(request.messages).includes(current) ? '通知：下周一见。' : '缺少最新安排'
  }, async () => {
    if (changed) await host.internalAPI.dispatch({ documentId, epoch, baseRevision: draft.revision, actor: 'human',
      operationId: 'later', mutation: { type: 'command', command: { type: 'markdown.replace', source: later } } })
  })
  await host.files.registerRoot(workspaceRoot)
  const file = join(workspaceRoot, 'plan.md')
  await writeFile(file, disk)
  const { documentId, epoch, revision } = await host.internalAPI.open(file)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: 'manual', mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  const draft = await host.internalAPI.read(documentId)
  const end = await send('根据固定的安排写一份通知。', [], [
    { documentId, epoch, revision: draft.revision, pinned: true, writable: [] },
  ])
  expect(end.status, JSON.stringify(end.failure)).toBe(changed ? 'partial' : 'completed')
  if (changed) expect(end.remainingGoal).toContain('已按制作时的原稿保存，当前稿已变化或关闭，未确认最新内容。')
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[0].messages)).not.toContain('改在下周一')
  expect(requests[2].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[2].messages)).not.toContain(disk)
  expect(await readFile(join(workspaceRoot, 'notice.md'), 'utf8')).toBe('通知：下周一见。')
  expect(await readFile(file, 'utf8')).toBe(disk)
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: changed ? later : current } })
  expect(end.requests).toHaveLength(2)
})
