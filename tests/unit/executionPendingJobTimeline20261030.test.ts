import { expect, it } from 'vitest'
import { applyExecutionProjectionOwned, emptyExecutionProjection, executionEventInputSchema, prepareExecutionEvents, type ExecutionEvent, type ExecutionItem } from '../../src/shared/workbench/executionEvents'
import { ExecutionTimelineReadModel, currentExecutionStatus, executionActivity, toolGroupSummary } from '../../src/shared/workbench/executionTimelineReadModel'

const item = (data: ExecutionItem['data']): ExecutionItem => ({ runId: 'run', taskId: 'task', itemId: 'delegate', source: 'builtin', type: 'tool', time: 1, sequence: 1, data, content: [] })
const receipt = { toolName: 'delegate.agent', label: '执行操作', status: 'pending', output: '{"kind":"read","data":{"status":"running","jobId":"child"}}' }

it('shows file generation progress only for the current snapshot and keeps it out of chat', () => {
  const projection = emptyExecutionProjection('conversation'), reader = new ExecutionTimelineReadModel(projection)
  function snapshot(data: ExecutionEvent['data']) {
    const sequence = projection.cursor + 1
    const plan = prepareExecutionEvents(projection, [{ eventId: String(sequence), sequence, time: sequence,
      conversationId: 'conversation', taskId: 'task', runId: 'run', itemId: 'run-state',
      source: 'builtin', type: 'run.state', update: 'snapshot', data: { status: 'running', ...data } }])
    applyExecutionProjectionOwned(projection, plan)
    reader.apply(plan)
    return reader.entryPage().status
  }
  const waiting = { phase: 'waiting-response', requestId: 'bind' } as const
  expect(snapshot({ ...waiting, lastReceivedAt: 1, receivedSource: 'heartbeat' })).toBe('等待模型响应 · 最近收到服务心跳')
  expect(snapshot(waiting)).toBe('等待模型响应 · 最近收到服务心跳')
  expect(snapshot({ ...waiting, requestId: 'author' })).toBe('等待模型响应')
  expect(projection.items[0].data.receivedSource).toBeUndefined()
  for (const text of ['正在创作文件', '正在创作文件 · 已接收 123 字符']) {
    expect(snapshot({ requestId: 'author', phase: 'generating', text })).toBe(text)
    expect(currentExecutionStatus(projection)).toBe(text)
  }
  expect(snapshot({ requestId: 'other', phase: 'generating', label: '正在思考' })).toBe('正在生成／思考')
  expect(reader.entryPage().entries).toEqual([])
})

it('shows an ordinary host edit and its commit once without attributing a tool call to the model', () => {
  const projection = emptyExecutionProjection('conversation')
  const reader = new ExecutionTimelineReadModel(projection)
  const append = (itemId: string, type: ExecutionEvent['type'], data: ExecutionEvent['data']) => {
    const sequence = projection.cursor + 1
    const input = executionEventInputSchema.parse({ eventId: String(sequence), conversationId: 'conversation', taskId: 'task',
      runId: 'run', source: 'builtin', time: sequence, update: 'append', itemId, type, data })
    const plan = prepareExecutionEvents(projection, [{ ...input, sequence }])
    applyExecutionProjectionOwned(projection, plan)
    reader.apply(plan)
  }
  append('first', 'tool', { origin: 'host', toolName: 'text.replace', label: '修改正文', status: 'running' })
  expect(reader.currentStatus()).toBe('工作台处理中 · 修改正文')
  append('first', 'tool', { status: 'returned', applicationStatus: 'applied' })
  append('first:commit', 'document.commit', { status: 'applied', documentId: 'doc', operationId: 'edit', revision: 2 })
  const summary = '1 次工作台操作 · 1 项修改'
  expect(toolGroupSummary(projection.items)).toBe(summary)
  expect(reader.entryPage().entries).toMatchObject([{ kind: 'tools', itemCount: 2, summary, items: [
    { type: 'tool', data: { origin: 'host', status: 'returned', applicationStatus: 'applied' } },
    { type: 'document.commit', data: { operationId: 'edit', documentId: 'doc', status: 'applied', revision: 2 } },
  ] }])
  // The same tool can also come from the model. The operation name cannot identify its caller.
  append('second', 'tool', { toolName: 'text.replace', status: 'returned', applicationStatus: 'unchanged' })
  expect(reader.entryPage().entries[0]).toMatchObject({ summary: '1 次工具调用 · ' + summary })
  append('second', 'tool', { origin: 'host' })
  expect(reader.entryPage().entries[0]).toMatchObject({ summary: '2 次工作台操作 · 1 项修改' })
  expect(reader.entryPage()).toEqual(new ExecutionTimelineReadModel(projection).entryPage())
})

it('keeps a failed host application visible without reporting a modification or a failed model call', () => {
  const host = item({ origin: 'host', status: 'failed', toolName: 'text.replace', applicationStatus: 'conflict' })
  expect(toolGroupSummary([host])).toBe('1 次工作台操作 · 1 次工作台操作失败')
})

it('does not show a returned asynchronous receipt as a still-executing call, without declaring the job completed', () => {
  const call = item(receipt)
  expect(toolGroupSummary([call])).toBe('1 次工具调用')
  expect(call.data.status).toBe('pending')
  const state: ExecutionItem = { ...call, itemId: 'state', type: 'run.state', data: { status: 'running', phase: 'waiting-response' } }
  const projection = { conversationId: 'conversation', cursor: 2, items: [state, call] }
  expect(currentExecutionStatus(projection)).toBe('等待模型响应')
  expect(executionActivity(projection).busy).toBe(true)
  const external = { ...projection, items: [{ ...call, source: 'external-mcp' as const }] }
  expect(executionActivity(external)).toMatchObject({ busy: false, externalTools: 0 })
  for (const status of ['running', 'executing', 'pending', 'queued']) expect(toolGroupSummary([item({ status, label: '执行操作' })])).toContain('正在执行操作')
  expect(toolGroupSummary([item({ ...receipt, status: 'running' })])).toContain('正在执行操作')
  const unknown = item({ status: 'unknown', output: receipt.output })
  expect(toolGroupSummary([unknown])).not.toContain('正在')
  expect(unknown.data.status).toBe('unknown')
})

it('updates the cached group when the pending receipt arrives inline or by blob, and preserves active calls', () => {
  for (const output of [{ output: receipt.output }, { outputRef: { id: 'a'.repeat(64), bytes: 30, mime: 'text/plain;charset=utf-8' as const } }]) {
    const projection = emptyExecutionProjection('conversation'), reader = new ExecutionTimelineReadModel(projection)
    const base = { conversationId: 'conversation', taskId: 'task', runId: 'run', itemId: 'delegate', source: 'builtin' as const, type: 'tool' as const, update: 'append' as const }
    const apply = (event: ExecutionEvent) => { const plan = prepareExecutionEvents(projection, [event]); applyExecutionProjectionOwned(projection, plan); reader.apply(plan) }
    apply({ ...base, eventId: 'start', sequence: 1, time: 1, data: { status: 'pending', label: '执行操作' } })
    const group = reader.entryPage().entries.find(entry => entry.kind === 'tools')!
    expect(group.kind === 'tools' && group.summary).toContain('正在执行操作')
    apply({ ...base, eventId: 'receipt', sequence: 2, time: 2, data: { status: 'pending', ...output } })
    const returned = reader.entryPage().entries.find(entry => entry.kind === 'tools')!
    expect(returned.kind === 'tools' && returned.summary).toBe('1 次工具调用')
    expect(projection.items[0]!.data.status).toBe('pending')
    apply({ ...base, itemId: 'later', eventId: 'later-start', sequence: 3, time: 3, data: { status: 'running', label: '读取结果' } })
    const active = reader.entryPage().entries.find(entry => entry.kind === 'tools')!
    expect(active.kind === 'tools' && active.summary).toBe('2 次工具调用 · 正在读取结果')
  }
})
