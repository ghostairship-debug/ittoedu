// @vitest-environment node
import { expect, it } from 'vitest'
import { executionExitDecision, runEndSummary } from '../../src/main/workbench/execution/executionOutcome'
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
