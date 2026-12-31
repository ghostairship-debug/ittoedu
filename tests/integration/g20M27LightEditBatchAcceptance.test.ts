// @vitest-environment node
import path from 'node:path'
import { expect, it } from 'vitest'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { glxOfficeSession, projectModel } from '../helpers/glxOfficeSession'
import { block, programSession } from '../helpers/glxProgramSession'

const sources = { 'index.html': '<h1>舞台</h1>', 'button.html': '<button style="opacity:.45" onclick="this.hidden=true">按钮</button>' }
const operations: ProjectEditInput['operations'] = [
  { op: 'block.place', block: block('button', 'button.html') },
  { op: 'block.resize', blockId: 'button', w: 160, h: 72 },
  { op: 'state.add', state: { id: 'intro', pageId: 'start', name: '开场', initial: true, visibleBlockIds: ['button'] } },
]

it('places an interactive original, sizes it and binds visibility in one reversible GLX operation', async () => {
  const h = await programSession(sources), before = h.snapshot()
  expect(await h.project(operations)).toMatchObject({ kind: 'read', data: { beforeRevision: 0, revision: 1 } })
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  const reopened = await h.save()
  expect(reopened.canvas.blocks).toMatchObject([{ id: 'button', path: 'button.html', frame: { w: 160, h: 72 } }])
  expect(reopened.canvas.states).toMatchObject([{ id: 'intro', visibleBlockIds: ['button'] }])
  expect(reopened.files['button.html']).toBe(sources['button.html'])
  expect(await h.history('undo')).toEqual(before)
})

it('rejects unavailable, forward and cross-project references without a partial change', async () => {
  const h = await programSession(sources)
  const second = await h.host.createGlx(projectModel({ 'other.html': '<p>其他工程</p>' }))
  const before = h.snapshot()
  for (const batch of [
    [operations[1]!, operations[0]!],
    [operations[0]!, { op: 'block.move' as const, blockId: 'unknown', x: 0, y: 0 }],
    [operations[0]!, { op: 'block.place' as const, block: block('other', 'other.html') }],
  ]) {
    expect(await h.project(batch)).toMatchObject({ kind: 'error' })
    expect(h.snapshot()).toEqual(before)
    expect(h.owner.read().undoDepth).toBe(0)
    expect(h.host.registry.get(second.documentId).read().revision).toBe(second.revision)
  }
})

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

async function task(calls: ModelToolCall[]) {
  const h = await glxOfficeSession(sources)
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    const call = calls[turn++]
    const tools = call ? [{ id: 'call-' + turn, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture-' + turn, actualModel: 'fixture',
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: tools,
      assistant: { role: 'assistant', content: call ? '' : '已结束。', ...(call ? { tool_calls: tools.map(item => ({ id: item.id,
        type: 'function', function: { name: item.name, arguments: item.argumentsText } })) } : {}) } }
  } }
  const engine = new ThinExecutionEngine({ documents: h.host, gateway: h.host.tools, provider, runs: new ExecutionRunStore(path.join(h.root, 'runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'events') }) })
  const approvals: { undoDepth: number; reason?: string; preview?: string }[] = []
  engine.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    approvals.push({ undoDepth: h.owner.read().undoDepth, reason: event.data.approval?.reason, preview: event.data.approval?.preview })
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: approvals.length === 1 ? 'allow' : 'deny' })
  })
  try {
    const started = await engine.start({ conversationId: 'c', taskId: 'batch', instruction: '添加按钮并关联状态',
      documents: [{ documentId: h.documentId, writable: [{ kind: 'document' }] }], selection, permission: 'ask', workspaceRoot: h.root })
    return { h, approvals, run: await engine.wait(started.runId) }
  } finally { await engine.shutdown() }
}

it('M27-T06 approves a single GLX transaction and asks again for the next transaction', async () => {
  const { h, run, approvals } = await task([
    { name: 'project.edit', input: { operationId: 'first', expectedRevision: 0, operations } },
    { name: 'project.edit', input: { operationId: 'second', expectedRevision: 1, operations: [
      { op: 'block.move', blockId: 'button', x: 42, y: 70 }, { op: 'state.remove', stateId: 'intro' },
    ] } },
  ])
  expect(approvals, JSON.stringify(run.tools)).toMatchObject([
    { undoDepth: 0, reason: 'ask', preview: expect.stringContaining('state.add') },
    { undoDepth: 1, reason: 'ask', preview: expect.stringContaining('state.remove') },
  ])
  expect(run.tools[1]!.result).toMatchObject({ kind: 'error', code: 'user-denied' })
  expect(h.owner.read().undoDepth).toBe(1)
  expect(h.snapshot().canvas.states).toMatchObject([{ id: 'intro' }])
  expect(h.snapshot().canvas.blocks).toMatchObject([{ id: 'button', frame: { x: 30, y: 40 } }])
})

it('M27-T06 rejects a malformed multi-edit payload before requesting permission', async () => {
  const { h, run, approvals } = await task([{ name: 'file.patch', input: {
    source: 'project', path: 'button.html', edits: [
      { oldText: '按钮', newText: '新标题' }, { oldText: { operation: 2 }, newText: '无效引用' },
    ],
  } }])
  expect(approvals).toEqual([])
  expect(run.tools[0]!.result).toMatchObject({ kind: 'error' })
  expect(h.snapshot().files['button.html']).toBe(sources['button.html'])
  expect(h.owner.read().undoDepth).toBe(0)
})
