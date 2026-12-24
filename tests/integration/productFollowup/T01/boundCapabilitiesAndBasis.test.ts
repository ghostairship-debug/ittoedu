// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { SelectionContextController, captureSelection, selectionReference } from '../../../../src/renderer/workbench/SelectionContextController'
import { ExecutionEngine } from '../../../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../../../src/main/workbench/execution/ExecutionEventStore'
import { EditSessionService } from '../../../../src/main/workbench/execution/EditSessionService'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../../../src/shared/workbench/modelProvider'
import { teacherEdit, withProject } from '../glxFixture'

const selection: ModelSelection = { model: 'controlled', connection: { id: 'controlled', revision: 1, provider: 'controlled', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'controlled', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
function finish(request: ModelRequest, content: string, tool?: { name: string; args: unknown } | Array<{ name: string; args: unknown }>): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = (tool ? Array.isArray(tool) ? tool : [tool] : []).map((value, index) => ({ id: `provider-${request.requestId}-${index}`, name: value.name, argumentsText: JSON.stringify(value.args) }))
  return { type: 'response.completed', requestId: request.requestId, sequence: 10, responseId: request.requestId, actualModel: 'controlled', nativeResponse: {},
    finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls, assistant: { role: 'assistant', content,
      ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}
function offered(request: ModelRequest, name: string) {
  const tool = request.tools?.find(value => value.name === name)
  expect(tool, `Actual model catalog must offer ${name}`).toBeTruthy()
  return tool!.name
}
function lastTool(request: ModelRequest): unknown {
  const message = request.messages.filter(value => value.role === 'tool').at(-1)
  expect(typeof message?.content).toBe('string')
  return JSON.parse(message!.content as string)
}

it.each(['explain', 'read then edit', 'edit then read', 'repair'] as const)(
  'keeps a bound selection authoritative throughout a card request to %s', async mode => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bound-card-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const source = '[**原说明**](https://example.org/area) $x^2$\n\n教师手改'
  const initial = await host.internalAPI.create({ kind: 'markdown', source, resources: { assets: {}, components: {} } }, '课堂.md')
  const target = { kind: 'markdown-range' as const, from: 3, to: 6 }
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    turn++
    const read = () => finish(request, '读取资料，保留正文以外的解释。', { name: offered(request, 'file.read'), args: { path: '资料.md' } })
    const patch = (oldText: string) => finish(request, '', { name: offered(request, 'file.patch'), args: { oldText, newText: '修订说明' } })
    if (mode === 'explain') { yield finish(request, '这是一段平方公式的说明。'); return }
    if (mode === 'read then edit' && turn === 1) { yield read(); return }
    if (mode === 'repair' && turn === 1) { yield patch('教师手改'); return }
    if (turn === 1 || mode !== 'edit then read' && turn === 2) {
      if (mode === 'read then edit') expect(JSON.stringify(lastTool(request))).toContain('教师材料')
      if (mode === 'repair') expect(lastTool(request)).toMatchObject({ kind: 'error' })
      yield patch('原说明'); return
    }
    if (mode === 'edit then read' && turn === 2) {
      expect(lastTool(request)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
      yield read(); return
    }
    expect(turn).toBe(3)
    if (mode === 'edit then read') expect(JSON.stringify(lastTool(request))).toContain('教师材料')
    yield finish(request, '修改已完成。')
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    edits: new EditSessionService(host.registry, host.tools), runs: new ExecutionRunStore(path.join(directory, 'runs')),
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    await fs.writeFile(path.join(directory, '资料.md'), '教师材料')
    const controller = new SelectionContextController(host.internalAPI.read)
    let started: ReturnType<ExecutionEngine['start']> | undefined
    controller.onRequest(request => {
      if ('htmlLocation' in request) throw new Error('Expected an exact source selection, received a visual quote')
      expect(request.contentOutput?.target).toEqual(target)
      started = engine.start({ conversationId: 'card', taskId: 'rewrite', instruction: request.instruction, selection,
        documents: [selectionReference(request.selection, true, true)], contentOutput: request.contentOutput,
        workspaceRoot: directory, permission: 'workspace' })
    })
    await controller.request(captureSelection(initial, [target], '所选正文', source),
      mode === 'explain' ? '解释当前文字，不修改正文。' : '只修改所选说明，读取资料.md并解释。', true)
    const ended = await engine.wait((await started!).runId)
    expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
    const current = await host.internalAPI.read(initial.documentId)
    expect(current.model.source).toBe(mode === 'explain' ? source : source.replace('原说明', '修订说明'))
    expect(current.undoDepth).toBe(mode === 'explain' ? 0 : 1)
  } finally {
    await engine.shutdown()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
})

it.each(['same source', 'unrelated layout'] as const)('checks the basis of a chart revision after a teacher changes %s', async change => {
  const original = '<table><tr><td>2</td><td>5</td></tr></table>'
  await withProject({ 'index.html': original }, async ({ host, initial, run, inspect }) => {
    const file = { source: 'project', path: 'index.html' }
    const read = await run('file.read', file)
    if (read.kind !== 'read') throw new Error(JSON.stringify(read))
    const { version, content } = read.data as { version: string; content: string }
    await teacherEdit(host, initial, project => {
      if (change === 'same source') project.files['index.html'] = original.replace('5', '8')
      else project.deck.pages[0].width = 1600
    })
    const chart = '<meter max="5" value="2"></meter>'
    const result = await run('file.write', { ...file, mode: 'replace', expectedVersion: version, content: content + chart })
    const project = await inspect()
    if (change === 'same source') {
      expect(result).toMatchObject({ kind: 'error', code: 'version-conflict' })
      expect(project.files['index.html']).toBe(original.replace('5', '8'))
    } else {
      expect(result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      expect(project.files['index.html']).toBe(original + chart)
      expect(project.deck.pages[0].width).toBe(1600)
    }
  })
})
