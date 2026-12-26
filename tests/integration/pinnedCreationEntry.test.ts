// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it('delivers the current pinned Markdown draft even when omitted from the parent preview', async () => {
  const disk = '旧安排在周五'
  const current = '改在下周一'
  const { host, workspaceRoot, requests, send } = await creationWorkspace((turn, request) => {
    if (turn === 1) return { name: 'workflow', input: { files: [{ path: 'notice.md', task: '写通知' }] } }
    return JSON.stringify(request.messages).includes(current) ? '通知：下周一见。' : '缺少最新安排'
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
  expect(end.status, JSON.stringify(end.failure)).toBe('completed')
  expect(requests[0].messages.some(message => String(message.content).startsWith('固定引用中预读'))).toBe(false)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(requests[1].messages)).not.toContain(disk)
  expect(await readFile(join(workspaceRoot, 'notice.md'), 'utf8')).toBe('通知：下周一见。')
  expect(await readFile(file, 'utf8')).toBe(disk)
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: current } })
  expect(end.requests).toHaveLength(1)
})
