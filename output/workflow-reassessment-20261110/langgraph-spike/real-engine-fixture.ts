import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Annotation, StateGraph, START, END } from '@langchain/langgraph'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelEvent, ModelProvider, ModelSelection } from '../../../src/shared/workbench/modelProvider'

const directory = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.join(directory, 'engine-fixture-workspace')
await mkdir(workspace, { recursive: true })
const inputPath = path.join(workspace, 'numbers.txt')
await writeFile(inputPath, '7,13\n')
const selection: ModelSelection = { model: 'deterministic-fixture-no-network', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unsupported' },
} }
const requests: Array<{ requestId: string; hasToolReceipt: boolean }> = []
const provider: ModelProvider = { async *stream(request) {
  const hasToolReceipt = request.messages.some(message => message.role === 'tool')
  requests.push({ requestId: request.requestId, hasToolReceipt })
  if (requests.length > 3) throw new Error('Unexpected fixture provider loop')
  const calls = hasToolReceipt ? [] : [{ id: request.requestId, name: 'file.read', argumentsText: JSON.stringify({ path: inputPath }) }]
  yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: request.requestId,
    actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: calls.length ? '' : 'Fixture read complete.',
      ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) } : {}) },
  } satisfies ModelEvent
} }
const host = new DocumentHostService(path.join(directory, 'engine-fixture-documents'))
const runs = new ExecutionRunStore(path.join(directory, 'engine-fixture-runs'))
const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host), provider, runs,
  events: new ExecutionEventStore({ directory: path.join(directory, 'engine-fixture-events') }) })
const result: Record<string, unknown> = { noExternalModelCalls: true, realExecutionEngine: true,
  realAgentFileService: true, realRunStore: true, langGraphAgentLoopUsed: false, checkpointAdapterImplemented: false }
try {
  const State = Annotation.Root({ runId: Annotation<string>(), receiptCount: Annotation<number>() })
  const graph = new StateGraph(State)
    .addNode('existingAgent', async () => {
      const opened = await engine.start({ conversationId: randomUUID(), taskId: randomUUID(),
        instruction: 'Read the provided local numbers file, then finish.', selection, documents: [], workspaceRoot: workspace, permission: 'read-only' })
      const record = await engine.wait(opened.runId)
      assert.equal(record?.status, 'completed')
      const receipts = record!.tools.filter(tool => tool.call.name === 'file.read')
      assert.equal(receipts.length, 1)
      assert.equal(receipts[0].state, 'returned')
      assert.notEqual(receipts[0].result?.kind, 'error')
      assert.equal(record!.workflow, undefined)
      return { runId: opened.runId, receiptCount: receipts.length }
    }).addEdge(START, 'existingAgent').addEdge('existingAgent', END).compile()
  const output = await graph.invoke({})
  const coldStore = new ExecutionRunStore(path.join(directory, 'engine-fixture-runs'))
  const restored = await coldStore.read(output.runId)
  assert.equal(restored?.status, 'completed')
  assert.equal(requests.length, 2)
  assert.equal(await readFile(inputPath, 'utf8'), '7,13\n')
  Object.assign(result, { status: 'passed', output, providerFixtureRequests: requests.length,
    restoredOriginalRun: restored?.runId,
    qualification: 'One ordinary LangGraph node invokes the unchanged real ExecutionEngine. The provider is a deterministic local stub; no paid model or external Agent ran. Original Engine owns permissions/tool execution and its RunStore. This does not implement a LangGraph checkpoint-to-RunStore adapter.' })
} catch (error) {
  Object.assign(result, { status: 'failed', error: String(error), stack: (error as Error)?.stack })
  process.exitCode = 1
} finally {
  await engine.shutdown()
  await writeFile(path.join(directory, 'real-engine-results.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result))
}
