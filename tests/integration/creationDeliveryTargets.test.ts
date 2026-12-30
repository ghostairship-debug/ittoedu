import { expect, it } from 'vitest'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { executionCompletionIssues, executionExitDecision, runEndSummary, type SettledExecutionRun } from '../../src/main/workbench/execution/executionOutcome'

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

it.each(['a', 'b'])('keeps both failed file.save targets until each is saved, retrying %s first', first => {
  const save = (name: string, success: boolean) => {
    const destination = name + '.html'
    const attempt = tool('file.save', name + success, { destination }, { ...source, path: 'C:/OUT/' + destination,
      status: 'saved', currentRevision: 1, savedRevision: 1, dirty: false })
    attempt.effectTargets = [{ ...source, target: { kind: 'document' } }]
    if (!success) attempt.result = { kind: 'error', code: 'delivery-rejected', message: destination }
    return attempt
  }
  const record = run(save('a', false), save('b', false))
  expect(executionCompletionIssues(record).filter(issue => issue.status === 'unsaved')).toHaveLength(2)
  const other = first === 'a' ? 'b' : 'a'
  record.tools.push(save(first, true))
  expect(executionExitDecision(record)).toMatchObject({ status: 'continue',
    remaining: [{ status: 'unsaved', message: expect.stringContaining(other + '.html') }] })
  record.tools.push(save(other, true))
  expect(executionExitDecision(record)).toMatchObject({ status: 'completed', remaining: [] })
})

it('does not settle a rejected refresh with a save made before the disk conflict', () => {
  const version = { ...source, currentRevision: 2, dirty: false }
  const saved = tool('file.save', 'before', {}, { ...version, path: 'C:/out/source.html', status: 'saved', savedRevision: 2 })
  const rejected = tool('file.save', 'conflict', {}, null)
  rejected.effectTargets = [{ ...source, target: { kind: 'document' } }]
  rejected.result = { kind: 'error', code: 'delivery-rejected', message: '磁盘文件已更改', data: { ...version, status: 'rejected' } }
  const record = run(saved, rejected)
  record.currentDocuments = { lesson: { epoch: source.epoch, revision: 2, dirty: false, filePath: 'C:/out/source.html' } }
  expect(executionExitDecision(record)).toMatchObject({ status: 'continue', remaining: [{ name: 'project.save', status: 'unsaved' }] })
  record.tools.push({ ...saved, callId: 'retry' })
  expect(executionExitDecision(record)).toMatchObject({ status: 'completed', remaining: [] })
})

it('retains only the latest refusal per requested copy after saving in place', () => {
  const version = { ...source, currentRevision: 2, dirty: false }
  const saved = tool('file.save', 'stored', {}, { ...version, path: 'source.html', status: 'saved', savedRevision: 2 })
  const rejected = (id: string, destination: string) => {
    const attempt = tool('file.save', id, { destination }, null)
    attempt.effectTargets = [{ ...source, target: { kind: 'document' } }]
    attempt.result = { kind: 'error', code: 'delivery-rejected', message: '目标已存在', data: { ...version, status: 'rejected' } }
    return attempt
  }
  const record = run(rejected('first', 'A.html'), rejected('other', 'b.html'), rejected('retry', 'C:/out/a.html'), saved)
  expect(executionCompletionIssues(record).map(issue => issue.callId).sort()).toEqual(['other', 'retry'])
})

it.each(['partial', 'interrupted', 'stopped'] as const)('keeps written originals and exports visible when a later step ends %s', status => {
  const saved = tool('file.save', 'saved', {}, { ...source, path: 'C:/out/source.html', status: 'saved',
    currentRevision: 1, savedRevision: 1, dirty: false })
  const record = run(saved, tool('file.patch', 'edit', {}, { path: 'C:/out/lesson.js', saved: true }),
    tool('file.write', 'temporary', {}, { path: 'C:/out/assembly.js', saved: true, purpose: 'assembly' }),
    output('offline.html', 1), output('preview.html', 1, { status: 'generated' }))
  record.status = status
  const summary = runEndSummary(record)
  expect(summary).toContain('此前写入“C:/out/source.html”')
  expect(summary).toContain('此前写入“C:/out/lesson.js”')
  expect(summary).toContain('此前写入“C:/out/offline.html”')
  expect(summary).not.toContain('assembly.js')
  expect(summary).not.toContain('此前写入“C:/out/preview.html”')
})

it('keeps the earlier written file and distinguishes a refused refresh when the run stops', () => {
  const rejected = output('home.html', 2)
  rejected.result = { kind: 'error', code: 'delivery-rejected', message: '目标已变化', data: {
    ...source, status: 'rejected', format: 'html-offline', currentRevision: 2, destinationConflict: true,
  } }
  const record = run(output('home.html', 1), rejected)
  record.status = 'stopped'
  expect(runEndSummary(record)).toContain('此前写入“C:/out/home.html”，后续写入被拒')
  record.tools.push({ ...output('home.html', 2), callId: 'retry' })
  expect(runEndSummary(record)).toContain('此前写入“C:/out/home.html”')
  expect(runEndSummary(record)).not.toContain('被拒')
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

it('reports the current draft saved in place after a rejected Save As only with a matching later receipt', () => {
  const rejected = tool('file.save', 'refused', { destination: 'occupied.txt' }, null)
  rejected.effectTargets = [{ ...source, target: { kind: 'document' } }]
  rejected.result = { kind: 'error', code: 'delivery-rejected', message: '目标已存在',
    data: { ...source, status: 'rejected', currentRevision: 2, dirty: true } }
  const saved = (revision: number, input = {}, epoch = source.epoch) => tool('file.save', 'stored', input, {
    ...source, epoch, path: 'C:/out/original.txt', status: 'saved', savedRevision: revision, currentRevision: revision, dirty: false,
  })
  const report = { callId: 'refused', status: 'unsaved',
    message: '当前稿已保存到 C:/out/original.txt，另存目标 occupied.txt 被拒，未写入。' }
  const record = run(rejected, saved(2))
  expect(executionCompletionIssues(record)).toMatchObject([report])
  record.status = 'partial'
  expect(runEndSummary(record)).toBe('当前稿已保存到 C:/out/original.txt，另存目标 occupied.txt 被拒，未写入；剩余工作未完成。')
  const other = tool('file.save', 'other', {}, { documentId: 'other', epoch: 'copy', path: 'C:/out/occupied.txt',
    status: 'saved', savedRevision: 1, currentRevision: 1, dirty: false, fileVersion: 'different' })
  expect(executionCompletionIssues(run(rejected, saved(2), other))[0]!.message).not.toContain('未写入')
  for (const attempt of [run(saved(2), rejected), run(rejected, saved(3)), run(rejected, saved(2, {}, 'reopened')),
    run(rejected, saved(2, { destination: 'original.txt' }))]) {
    expect(executionCompletionIssues(attempt)).toMatchObject([{ status: 'unsaved' }])
    expect(executionCompletionIssues(attempt)[0]!.message).not.toContain('当前稿已保存到')
  }
  record.currentDocuments = { lesson: { epoch: source.epoch, revision: 2, dirty: false, filePath: 'C:/out/other.txt' } }
  expect(executionCompletionIssues(record)[0]!.message).not.toContain('当前稿已保存到')
  record.currentDocuments = { lesson: { epoch: source.epoch, revision: 3, dirty: true } }
  expect(executionCompletionIssues(record)[0]!.message).not.toContain('当前稿已保存到')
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
