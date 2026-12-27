// @vitest-environment node
import { expect, it } from 'vitest'
import { ordinaryTools, withInteractiveCreation } from '../../src/core/tools/ordinaryTools'
import { acceptExploration, authorMessages, beginExploration, explorationFact, explorationTool, finishExploration } from '../../src/main/workbench/execution/authorExploration'
import { resolveAuthorRun } from '../../src/main/workbench/execution/authorRun'
import { projectExecutionContext, toolResultSourceId } from '../../src/main/workbench/execution/ExecutionContextProjection'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'

const tools = [...ordinaryTools.map(withInteractiveCreation), explorationTool]
const input = { page: 'game.html', input: [{ target: '开始' }], question: '查明计数没有增加的原因' }
function turn(args: object, result: ToolResult, id = 'req:0') {
  const { call, question } = resolveAuthorRun(args, tools)
  const tool: ExecutionToolRecord = { requestId: id, callId: id, providerCallId: 'native', call, result, state: 'returned' }
  const messages: ModelChatMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: tool.providerCallId, type: 'function',
      function: { name: 'run', arguments: JSON.stringify(args) } }] },
    { role: 'tool', tool_call_id: tool.providerCallId, content: JSON.stringify(result) },
  ]
  const record = { runId: 'r', messages, tools: [tool] } as ExecutionRunRecord
  const active: Parameters<typeof beginExploration>[0] = { record, deliveredFileReads: new Set() }
  return { active, tool, questions: new Map(question ? [[tool.callId, question]] : []) }
}

it('keeps one native run pair, the actual trial and the separate local return, even under context pressure', () => {
  const result: ToolResult = { kind: 'read', data: { diagnostics: ['d'.repeat(750)], check: { status: 'unverified' } } }
  const { active, tool, questions } = turn(input, result)
  const { record } = active, pair = structuredClone(record.messages)
  beginExploration(active, record.tools, questions)
  expect(active.exploration?.handoff).toBe(tool)
  expect(record.messages.slice(0, 2)).toEqual(pair)
  const reply: ModelChatMessage = { role: 'assistant', content: '按钮未绑定计数。' }
  record.messages.push(reply)
  expect(finishExploration(active, reply)).toBe(true)
  const projection = projectExecutionContext('r', record.messages, 0, 'bounded', 600, undefined,
    new Set(record.hostDataMessageIndexes), undefined, record.tools, {})
  const resumed = authorMessages(active, projection.messages)
  expect(resumed.slice(0, 2)).toEqual(pair)
  expect(resumed).toHaveLength(3)
  expect(resumed[2]?.content).toContain(reply.content)
  expect(record.tools).toHaveLength(1)
  expect(tool.result).toBe(result)
  const fact = { callId: tool.callId, name: tool.call.name, result: { kind: 'read', note: '原观察' } }
  expect(explorationFact(record, tool, fact)).toMatchObject({ name: 'view.check', result: {
    ...fact.result, sourceId: toolResultSourceId('r', tool.callId),
    exploration: { sourceId: 'run:r:4', note: record.messages[4]?.content },
  } })
})

it.each([true, false])('accepts a bare question without a synthetic command and honors wholeTask=%s', wholeTask => {
  const { active, tool, questions } = turn({ question: input.question, wholeTask }, { kind: 'read', data: {} })
  tool.result = acceptExploration(tool, active.record.tools)
  expect(tool.result).toEqual({ kind: 'read', data: { returnTo: wholeTask ? 'user' : 'author' } })
  beginExploration(active, active.record.tools, questions)
  expect(active.exploration?.handoff.call.name).toBe('agent.explore')
  expect(finishExploration(active, { role: 'assistant', content: '查明原因。' })).toBe(!wholeTask)
})

it('does not turn a plain failure, a refused command or an unknown outcome into a handoff', () => {
  const command = { argv: ['node', 'check.mjs'], question: '查明原因' }
  for (const { active, questions } of [
    turn({ page: input.page }, { kind: 'error', code: 'missing', message: '文件不存在' }),
    turn(command, { kind: 'error', code: 'user-denied', message: '未执行' }),
    turn(command, { kind: 'error', code: 'tool-outcome-unknown', message: '待核对' }),
  ]) {
    beginExploration(active, active.record.tools, questions)
    expect(active.exploration).toBeUndefined()
    expect(active.record.messages).toHaveLength(2)
  }
})

it('retires only superseded page controls even if the provider reuses an id for different run operations', () => {
  const page = (generation: number) => turn({ page: input.page }, { kind: 'read', data: {
    source: 'isolated-published', identity: { documentId: 'd', epoch: 'e', revision: 1, locationId: 'p', viewGeneration: 'v' },
    detail: 'state', generation, diagnostics: [], structure: ['画面' + generation], elements: [{ handle: 'target-' + generation }],
  } }, 'page' + generation)
  const command = turn({ argv: ['node', 'check.mjs'] }, { kind: 'read', data: { status: 'completed' } })
  const turns = [page(1), command, page(2)]
  const original = turns.flatMap(({ active }) => active.record.messages)
  const { messages } = projectExecutionContext('r', original, 0, 'bounded', undefined, undefined, undefined,
    undefined, turns.map(({ tool }) => tool), {})
  expect(messages[1]?.content).toContain('historical')
  expect(messages[1]?.content).not.toContain('target-1')
  expect(messages[3]?.content).toContain('completed')
  expect(messages[5]?.content).toContain('target-2')
  expect(original[1]?.content).toContain('target-1')
})
