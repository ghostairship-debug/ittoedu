import { expect, it } from 'vitest'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { executionCompletionIssues, executionExitDecision, type SettledExecutionRun } from '../../src/main/workbench/execution/executionOutcome'

const run = (...tools: ExecutionToolRecord[]): SettledExecutionRun => ({
  schemaVersion: 1, runId: 'r', version: 1, status: 'running', createdAt: 1, updatedAt: 1,
  input: { conversationId: 'chat', taskId: 'task', instruction: '交付', workspaceRoot: 'C:/out',
    selection: {} as SettledExecutionRun['input']['selection'], documents: [] },
  messages: [], initialMessageCount: 0, requests: [], tools,
})
const tool = (name: string, id: string, input: unknown, data: unknown): ExecutionToolRecord => ({
  callId: id, providerCallId: id, requestId: 'request', call: { name, input }, state: 'returned', result: { kind: 'read', data },
})
const source = { documentId: 'lesson', epoch: 'editor' }
const output = (file: string, revision: number, extra: object = {}) => tool('document.export', file + revision,
  { format: 'html-offline', destination: file }, { ...source, path: 'C:/out/' + file, format: 'html-offline',
    status: 'written', currentRevision: revision, exportedRevision: revision, ...extra })

it('settles each partial workflow gap from an actual current export, including package files', () => {
  const start = tool('workflow', 'start', {}, { status: 'running',
    gaps: ['a.html', 'b.html'].map((targetFile, index) => ({ index, goal: targetFile, targetFile })) })
  const record = run(start, output('a.html', 1))
  record.workflow = { status: 'completed', definition: { name: 'part', schemaVersion: 2, nodes: [] }, revision: 1, nodes: {} }
  const missing = () => executionCompletionIssues(record).filter(x => x.code === 'workflow-file-pending')
  expect(missing().map(x => x.message)).toEqual([expect.stringContaining('b.html')])
  record.tools.push(output('index.html', 1, { files: [{ path: 'C:\\out\\b.html' }], status: 'generated' }))
  expect(missing()).toHaveLength(1)
  record.tools.push(output('index.html', 1, { files: [{ path: 'C:\\out\\b.html' }] }))
  expect(executionCompletionIssues(record)).toEqual([])
  record.currentDocuments = { lesson: { epoch: 'editor', revision: 2, dirty: true } }
  expect(missing()).toHaveLength(2)
})

it('does not let a later export of the same format hide another destination still on the old version', () => {
  const record = run(output('a.html', 1), output('b.html', 2))
  expect(executionCompletionIssues(record)).toMatchObject([{ callId: 'a.html1', message: expect.stringContaining('a.html') }])
  record.tools.push(output('a.html', 2, { status: 'generated' }))
  expect(executionCompletionIssues(record)).toHaveLength(1)
  record.tools.push(output('a.html', 2))
  expect(executionCompletionIssues(record)).toEqual([])
})

it('retains a missing explicitly requested copy alongside a successful second save of the same document', () => {
  const save = (destination: string) => tool('task.delivery', destination, { destination }, {
    ...source, path: 'C:/out/' + destination, status: 'saved', currentRevision: 1, savedRevision: 1, dirty: false,
  })
  const refused = save('a.html')
  refused.effectTargets = [{ ...source, target: { kind: 'document' } }]
  refused.result = { kind: 'error', code: 'delivery-rejected', message: 'a.html' }
  const record = run(refused, save('b.html'))
  expect(executionCompletionIssues(record)).toMatchObject([{ status: 'unsaved', message: expect.stringContaining('a.html') }])
  record.tools.push(save('a.html'))
  expect(executionCompletionIssues(record)).toEqual([])
})

it('reports a rejected extra destination separately from the saved original', () => {
  const version = { ...source, currentRevision: 2, dirty: false }
  const save = tool('file.save', 'stored', {}, { ...version, status: 'saved', savedRevision: 2, path: 'source.html' })
  const extra = tool('file.save', 'refused', { destination: 'taken.html' }, null)
  extra.effectTargets = [{ ...source, target: { kind: 'document' } }]
  extra.result = { kind: 'error', code: 'delivery-rejected', message: '目标已存在', data: { ...version, status: 'rejected' } }
  expect(executionCompletionIssues(run(save, extra))).toMatchObject([{
    callId: 'refused', message: '当前稿已保存到 source.html，另存目标 taken.html 被拒，未写入。',
  }])
})

it('records an independent replacement at the same path without claiming a fresh export', () => {
  const dest = 'offline/index.html'
  const doc = { documentId: 'direct', epoch: 'copy' }
  const exported = output(dest, 1)
  const write = tool('file.write', 'write', { path: dest }, { path: dest, status: 'applied',
    documentResult: { documentId: doc.documentId, status: 'applied', revision: 1, beforeRevision: 0,
      operationId: 'edit', persistence: 'recoverable' } })
  const saved = tool('file.save', 'save', {}, { ...doc, path: dest, status: 'saved', savedRevision: 1,
    currentRevision: 1, fileVersion: 'fresh', dirty: false })
  const record = run(exported, write, saved)
  const live = { epoch: 'copy', revision: 3, dirty: false, htmlPath: dest, fileVersion: 'sha256:fresh' }
  record.currentDocuments = { lesson: { epoch: 'editor', revision: 3, dirty: false }, direct: live }
  expect(executionExitDecision(record)).toMatchObject({ status: 'completed', remaining: [],
    warnings: [expect.objectContaining({ message: expect.stringContaining('原导出仅对应源稿版本 1') })] })
  for (const change of [{ dirty: true }, { fileVersion: 'sha256:changed' }, { htmlPath: 'other.html' }]) {
    record.currentDocuments.direct = { ...live, ...change }
    expect(executionCompletionIssues(record)).toContainEqual(expect.objectContaining({ name: 'task.delivery' }))
  }
  record.currentDocuments.direct = live
  record.tools = [exported, saved]
  expect(executionCompletionIssues(record)).toContainEqual(expect.objectContaining({ name: 'task.delivery' }))
})

it('accepts explicit exit after actual work without making skipped steps obligations or discarding stale exports', () => {
  const delivered = output('a.html', 1)
  const record = run(delivered)
  record.input.orchestration = 'workflow'
  record.workflow = { status: 'exited', definition: { name: 'part', schemaVersion: 2, nodes: [] }, revision: 1,
    nodes: { first: { status: 'succeeded', callId: delivered.callId }, second: { status: 'skipped' } } }
  expect(executionCompletionIssues(record)).toEqual([])
  record.currentDocuments = { lesson: { epoch: 'editor', revision: 2, dirty: false } }
  expect(executionCompletionIssues(record)).toMatchObject([{ name: 'task.delivery', callId: delivered.callId }])
})
