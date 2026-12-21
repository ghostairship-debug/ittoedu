// @vitest-environment node
import { expect, it } from 'vitest'
import { CardTextEdits, sourceTextCodec } from '../../src/main/workbench/execution/CardTextEdits'
import { serviceToolOutcome, toolFailed } from '../../src/core/tools/modelToolResult'
import { executionExitDecision } from '../../src/main/workbench/execution/executionOutcome'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'

it('CA-228 creates the confirmed new own inverse against current human content, never the invalid old baseline', () => {
  const edits = new CardTextEdits(sourceTextCodec, 'one', { from: 0, to: 3 })
  edits.advance('one', 'two', true)
  edits.advance('two', 'human', false)
  expect(edits.prepare('human', 'undo')).toBeNull()
  // The canonical grant owner confirms currentDraft before this new owned commit is possible.
  edits.advance('human', 'final', true)
  expect(edits.prepare('final', 'undo')?.value).toBe('human')
})

const artifact = { sourceKind: 'compute', sourceId: 'job-1@result.png' }
it.each([
  { name: 'file.save', input: { source: artifact.sourceId, destination: 'images/result.png' },
    failure: { ...artifact, status: 'rejected' }, success: { ...artifact, status: 'written', path: 'C:/work/images/result.png' } },
  { name: 'file.copy', input: { sources: ['materials/title.png'], destination: 'images' },
    failure: { operation: { status: 'failed' } }, success: { operation: { status: 'success' } } },
  { name: 'file.trash', input: { paths: ['images/title.png', 'images/result.png'] },
    failure: { operation: { status: 'partial' } }, success: { operation: { status: 'success' } } },
])('CA-033 keeps an incomplete $name visible and accepts a persisted result', ({ name, input, failure, success }) => {
  const decision = (result: ToolResult) => executionExitDecision({
    schemaVersion: 1, runId: 'run', version: 1, status: 'running', createdAt: 0, updatedAt: 1,
    input: { conversationId: 'conversation', taskId: 'task', instruction: '处理文件', documents: [],
      selection: { model: 'no-model-fixture' } as ModelSelection },
    messages: [], requests: [], initialMessageCount: 0,
    tools: [{ requestId: 'request', callId: 'a', providerCallId: 'a', call: { name, input }, state: 'returned', result }],
  })
  const incomplete = { kind: 'read' as const, data: failure }, written = { kind: 'read' as const, data: success }
  expect(toolFailed(name, incomplete)).toBe(true)
  expect(decision(incomplete).status).toBe('continue')
  expect(serviceToolOutcome(name, written)?.status).toBe('written')
  expect(decision(written).status).toBe('completed')
})
