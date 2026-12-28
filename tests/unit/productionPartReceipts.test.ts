// @vitest-environment node
import path from 'node:path'
import { expect, it } from 'vitest'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { executionCompletionIssues } from '../../src/main/workbench/execution/executionOutcome'
import { createdPageWrites, revisionReceipts, type RevisionTarget } from '../../src/main/workbench/execution/revisionDelivery'

const root = path.resolve('site')
const file = (name: string) => path.join(root, name)
const create = (name: string, part?: number): ExecutionToolRecord => {
  const callId = 'request:0' + (part === undefined ? '' : ':part:' + part)
  return { callId, providerCallId: part === undefined ? 'delegation' : callId, requestId: 'request',
    ...(part !== undefined && { origin: 'host' as const }), state: 'returned',
    call: { name: 'file.write', input: { mode: 'create', path: name, content: 'source' } },
    result: { kind: 'read', data: { saved: true, path: file(name), afterVersion: 'sha256:' + name } } }
}
function run(...tools: ExecutionToolRecord[]): ExecutionRunRecord {
  return { schemaVersion: 1, runId: 'run', version: 1, status: 'running', createdAt: 0, updatedAt: 1,
    input: { conversationId: 'conversation', taskId: 'task', instruction: '交付网页', workspaceRoot: root, documents: [],
      selection: { model: 'fixture' } as ExecutionRunRecord['input']['selection'] },
    tools, initialMessageCount: 0,
    requests: [{ requestId: 'request', state: 'completed', assistantMessageIndex: 0 }],
    messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'delegation', type: 'function', function: { name: 'produce', arguments: '{}' } }] }],
  }
}
const target = { documentId: 'entry', epoch: 'open', revision: 0, html: true, path: file('index.html'),
  basis: { binding: { kind: 'file', version: 'index.html' }, dirty: false, model: { resources: { assets: {}, components: {} } } },
} as RevisionTarget

it('assembles an entry and dependencies delivered under one provider call', () => {
  const entry = create('index.html', 2)
  entry.revisionDelivery = { documentId: 'entry', path: target.path, destination: 'show.html' }
  const record = run(create('app.js'), create('style.css', 1), entry)
  const createdMembers = createdPageWrites(target, record)
  expect([...createdMembers.keys()]).toEqual([file('app.js'), file('style.css')])
  const plan = revisionReceipts({ ...target, createdMembers }, undefined, record.tools, {} as DocumentRegistry, record)
  expect(plan?.entryCreated).toBe(true)
  expect(executionCompletionIssues(record).some(x => x.code === 'revision-delivery-pending')).toBe(true)
})

it.each(['file.write', 'file.patch'])('does not let a saved sibling hide a failed %s until that path is saved', name => {
  const part = create('app.js', 1)
  part.call = { name, input: { path: 'app.js' } }
  part.result = { kind: 'error', code: 'file-tool-failed', message: '稿件发生变化' }
  const record = run(create('index.html'), part, create('style.css', 2))
  const outstanding = () => executionCompletionIssues(record).filter(x => x.code === 'source-write-pending')
  expect(outstanding()).toMatchObject([{ callId: part.callId, message: expect.stringContaining('app.js') }])
  record.tools.push(create('app.js', 3))
  expect(outstanding()).toEqual([])
})

it('excludes other host operations, mismatched requests and unrelated author tools', () => {
  const first = create('index.html')
  const record = run(first, { ...create('unrelated.js', 1), requestId: 'different' },
    { ...create('output.js', 2), callId: first.callId + ':export' },
    { ...create('orphan.js', 3), callId: 'missing:part:3' })
  expect(createdPageWrites(target, record).size).toBe(0)
  record.messages[0].tool_calls = [{ id: 'delegation', function: { name: 'write' } }]
  const other = create('other.js', 4)
  record.tools.push(other)
  expect(createdPageWrites(target, record).size).toBe(0)
  other.result = { kind: 'error', code: 'file-tool-failed', message: '操作失败' }
  expect(executionCompletionIssues(record).some(x => x.code === 'source-write-pending')).toBe(false)
})
