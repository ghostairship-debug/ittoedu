// @vitest-environment node
import { block, programSession } from '../helpers/glxProgramSession'
import { expect, it } from 'vitest'
import path from 'node:path'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { modelToolWireName, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

function completed(request: ModelRequest, name?: string, input?: unknown): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = name ? [{ id: `${name}-${request.requestId}`, type: 'function' as const, function: { name, arguments: JSON.stringify(input) } }] : []
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r-${request.requestId}`, actualModel: 'fixture', nativeResponse: {},
    finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })),
    assistant: { role: 'assistant', content: calls.length ? '' : '已完成指定修改。', ...(calls.length ? { tool_calls: calls } : {}) } }
}

it('discloses GLX and source editing together and changes only the selected original without broadening a narrow grant', async () => {
  const source = '<h1 style="color:#112233">标题不变</h1>'
  const h = await programSession({ 'index.html': source, 'card.html': source })
  await h.project([{ op: 'block.place', block: block('card', 'card.html') }])
  const tools = h.host.tools
  const wires: { function: { name: string; parameters: object; description: string } }[][] = []
  const provider: ModelProvider = { async *stream(request) {
    wires.push(JSON.parse(serializeModelRequest(request)).tools)
    if (wires.length === 1) yield completed(request, 'file.patch', {
      source: 'project', path: 'card.html', oldText: 'color:#112233', newText: 'color:#0057B8' })
    else yield completed(request)
  } }
  const engine = new ThinExecutionEngine({ documents: h.host, gateway: tools, provider, runs: new ExecutionRunStore(path.join(h.root, 'runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'events') }) })
  const glxSelection = { pageId: 'start', blockIds: ['card'] }
  const run = await engine.wait((await engine.start({ conversationId: 'c', taskId: 'style', instruction: '把选中标题改成蓝色，文字不变',
    selection, workspaceRoot: h.root, permission: 'workspace',
    documents: [{ documentId: h.documentId, writable: [{ kind: 'document' }], glxSelection }] })).runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(run.input.documents[0].glxSelection).toEqual(glxSelection)
  expect(wires).toHaveLength(2)
  expect(wires[1]).toEqual(wires[0])
  const names = wires[0].map(item => item.function.name)
  for (const name of ['file.read', 'file.patch', 'project.edit']) expect(names).toContain(modelToolWireName(name))
  const patch = wires[0].find(item => item.function.name === modelToolWireName('file.patch'))!.function
  expect(patch.description).toContain('UTF-16')
  expect(JSON.stringify(patch.parameters)).toContain('expectedVersion')
  expect(JSON.stringify(wires[0])).not.toContain('标题不变')
  expect(run.tools).toMatchObject([{ call: { name: 'file.patch' }, result: { kind: 'read', data: { status: 'applied' } } }])
  expect(h.snapshot().files).toEqual({ 'index.html': source, 'card.html': source.replace('#112233', '#0057B8') })

  const before = h.owner.read()
  const selected = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: 'card' }
  for (const [runId, writable] of [['readonly', []], ['block-only', [selected]]] as const) {
    await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable }] })
    try {
      const handle = await tools.issueTarget(runId, h.documentId, selected, { readOnly: true })
      expect(await tools.execute(runId, 'read', { name: 'file.read', input: { target: handle } })).toMatchObject({ kind: 'read' })
      await tools.loadToolFamilies(runId, ['layout'])
      expect((await tools.describeRun(runId)).map(t => t.name)).not.toContain('project.edit')
      expect(await tools.execute(runId, 'write', { name: 'file.patch', input: {
        source: 'project', path: 'index.html', oldText: '标题不变', newText: '不应落入' } })).toMatchObject({ kind: 'error', code: 'not-authorized' })
      expect(h.owner.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, model: before.model })
    } finally { await tools.stop(runId) }
  }
}, 20000)
