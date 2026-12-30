// @vitest-environment node
import { expect, it } from 'vitest'
import { executionExitDecision, revisionDeliveryIssues, runEndSummary } from '../../src/main/workbench/execution/executionOutcome'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

const workspaceRoot = 'D:/lessons'
const page = { documentId: 'b', epoch: 'open', revision: 2 }
const destination = '课堂-b.html'
const format = 'html-offline'
function run(...tools: ExecutionToolRecord[]): ExecutionRunRecord {
  return { schemaVersion: 1, runId: 'run', version: 1, status: 'running', createdAt: 0, updatedAt: 1,
    input: { conversationId: 'c', taskId: 't', instruction: '只导出二班', workspaceRoot,
      documents: ['a', 'b'].map(documentId => ({ documentId, writable: [] })),
      selection: {} as ExecutionRunRecord['input']['selection'] },
    tools, messages: [], initialMessageCount: 0, requests: [] }
}
function tool(callId: string, name: string, input: unknown, data: unknown): ExecutionToolRecord {
  return { callId, providerCallId: callId, requestId: callId, state: 'returned',
    call: { name, input }, result: { kind: 'read', data } }
}
function exported(id: string, name = destination, source = page) {
  return tool(id, 'document.export', { format, destination: name }, {
    ...source, format, status: 'written', exportedRevision: source.revision, currentRevision: source.revision,
    path: workspaceRoot + '/' + name,
  })
}

it('keeps a refused re-export tied to the selected entry and target until both are delivered', () => {
  const refused = tool('refused', 'document.export', { format, destination }, null)
  refused.hostExpectedDocument = page
  refused.result = { kind: 'error', code: 'delivery-rejected', message: '关联文件有新稿，未重导。',
    data: { ...page, status: 'rejected', format, currentRevision: page.revision } }
  const record = run(exported('previous'), refused)
  const missing = expect.objectContaining({ callId: 'refused', documentId: page.documentId,
    code: 'revision-delivery-pending', message: expect.stringContaining(destination) })
  expect(executionExitDecision(record).remaining).toEqual([missing])
  expect(runEndSummary({ ...record, status: 'partial' })).toContain('未导出“课堂-b.html”')
  record.tools.push(exported('other-name', '一班.html'), exported('other-entry', destination, { ...page, documentId: 'a' }))
  expect(executionExitDecision(record).remaining).toEqual([missing])
  record.tools.push(exported('retry'))
  expect(executionExitDecision(record).status).toBe('completed')
})

it('settles an initially unbound creation only after a matching entry is saved and exported', () => {
  const path = 'index.html'
  const first = tool('first', 'file.write', { mode: 'create', path }, null)
  first.revisionDelivery = { path, destination }
  first.result = { kind: 'error', code: 'pinned-source-changed', message: '固定材料已变化。' }
  const file = workspaceRoot + '/' + path
  const retry = tool('retry', 'file.write', { mode: 'create', path },
    { status: 'written', saved: true, path: file, operation: { status: 'success' } })
  retry.revisionDelivery = { path: file, destination, documentId: page.documentId, members: [] }
  const record = run(first, retry)
  expect(executionExitDecision(record).remaining).toContainEqual(expect.objectContaining({ code: 'revision-delivery-pending' }))
  const output = exported('retry:export')
  output.origin = 'host'
  output.hostExpectedDocument = page
  record.tools.push(output)
  expect(executionExitDecision(record).status).toBe('completed')
  first.revisionDelivery.path = 'other/index.html'
  expect(executionExitDecision(record).remaining).toContainEqual(expect.objectContaining({
    callId: first.callId, code: 'revision-delivery-pending',
  }))
})

it('accepts an existing entry as a creation retry only with its own saved patch and matching output', () => {
  const path = 'index.html', file = workspaceRoot + '/' + path
  const initial = tool('new', 'file.write', { path, mode: 'create' }, { path: file, saved: false })
  initial.revisionDelivery = { path, destination }
  const edit = tool('edit', 'file.patch', { path }, { path: file, saved: false, documentResult: {
    status: 'applied', operationId: 'edit', beforeRevision: 1, revision: 2, documentId: page.documentId, persistence: 'recoverable',
  } })
  edit.revisionDelivery = { path: file, documentId: page.documentId, destination, members: [] }
  const saved = tool('edit:deliver', 'file.save', {}, {
    ...page, status: 'saved', savedRevision: 2, currentRevision: 2, dirty: false, path: file,
  })
  saved.origin = 'host'
  saved.hostExpectedDocument = page
  const output = exported('edit:export')
  output.origin = 'host'
  output.hostExpectedDocument = page
  // Once the entry is bound, the missing export belongs to the repair.
  const pending = (record: ExecutionRunRecord) => revisionDeliveryIssues(record).length > 0
  expect(pending(run(initial, edit, output))).toBe(true)
  expect(pending(run(initial, edit, saved))).toBe(true)
  expect(pending(run(initial, edit, saved, exported('other', 'other.html')))).toBe(true)
  expect(pending(run(initial, edit, saved, exported('other', destination, { ...page, documentId: 'a' })))).toBe(true)
  expect(pending(run(initial, edit, saved, output))).toBe(false)
  edit.revisionDelivery.path = 'other/index.html'
  expect(pending(run(initial, edit, saved, output))).toBe(true)
})

it('requires a later action at the delivered version and observed dimensions after a same-batch failure', () => {
  const viewport = { width: 600, height: 800 }, other = { width: 900, height: 800 }
  const steps = ['开始', '提交'].map(label => ({ action: 'click', target: { label } }))
  const input = { path: destination, steps }
  const create = tool('new', 'file.write', { path: 'index.html' }, { saved: true, path: 'index.html' })
  create.revisionDelivery = { documentId: page.documentId, path: 'index.html', destination, members: [],
    check: { ...input, viewport, failedCallId: 'failed' } }
  const output = exported('new:export')
  output.origin = 'host'
  output.hostExpectedDocument = page
  if (output.result?.kind === 'read') output.result.data = { ...output.result.data as object, fileVersion: 'v2' }
  const failed = tool('failed', 'view.check', { ...input, viewport }, null)
  failed.result = { kind: 'error', code: 'observation-stale', message: '页面暂不可用' }
  const action = (id: string, version: string, last?: typeof viewport, requested?: typeof viewport) =>
    tool(id, 'view.check', { ...input, viewport: requested }, { reviewedFileVersion: version,
      check: { status: 'passed', steps: steps.map(({ target }, index) => ({
        index, target, viewport: index ? last : viewport, result: { kind: 'read', data: {} },
      })) } })
  const early = action('early', 'v2', viewport, viewport)
  for (const call of [early, failed, output]) call.requestId = create.requestId
  const record = run(create, early, failed, output)
  expect(revisionDeliveryIssues(record)).toHaveLength(1)
  for (const retry of [action('stale', 'v1', viewport), action('wrong size', 'v2', other),
    action('unconfirmed', 'v2', undefined, viewport), action('different request', 'v2', viewport, other)]) {
    record.tools.push(retry)
    expect(revisionDeliveryIssues(record)).toHaveLength(1)
  }
  record.tools.push(action('verified', 'v2', viewport))
  expect(revisionDeliveryIssues(record)).toEqual([])
})
