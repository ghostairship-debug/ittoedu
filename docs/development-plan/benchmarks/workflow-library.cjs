// Offline measurement only. The real engine, SQLite store and Responses serializer
// are used, but the transport always returns a local text answer.
const { mkdtempSync } = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const load = file => require(path.resolve('src', file + '.ts'))
const desktop = file => load('main/workbench/' + file)
const { DocumentHostService } = desktop('DocumentHostService')
const { WorkflowLibraryStore } = desktop('WorkflowLibraryStore')
const { AgentFileService } = desktop('execution/AgentFileService')
const { ExecutionEngine } = desktop('execution/ExecutionEngine')
const { ExecutionRunStore } = desktop('execution/ExecutionRunStore')
const { ExecutionEventStore } = desktop('execution/ExecutionEventStore')
const { PayloadCompiler } = load('core/execution/PayloadCompiler')
const { serializeModelPayload } = desktop('providers/ModelProviderRouter')
const { composeWorkflows, libraryDraft } = load('shared/workbench/workflowComposition')
const selection = { model: 'gpt-6-luna', connection: { id: 'fixture', revision: 1, accountId: 'fixture',
  auth: { kind: 'oauth', credentialRef: 'unused' }, billing: { kind: 'subscription' }, provider: 'openai',
  protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1',
  capabilities: { stream: 'supported', tools: 'supported', vision: 'supported', reasoning: 'supported' } } }
const space = 'test'
async function measure(store, count) {
  const root = mkdtempSync(path.join(process.env.AI_SCRATCH, 'probe-'))
  const host = new DocumentHostService(path.join(root, 'docs'))
  const requests = []
  const provider = { async *stream(request) {
    requests.push({ bytes: Buffer.byteLength(serializeModelPayload(request)), names: request.tools.map(t => t.name) })
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
      actualModel: selection.model, finishReason: 'stop', nativeResponse: {}, toolCalls: [],
      assistant: { role: 'assistant', content: '可以把留言整理成一本互动小册子。' } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: new AgentFileService(host),
    runs: new ExecutionRunStore(path.join(root, 'runs')), provider, workflowLibrary: store,
    initialCompiler: new PayloadCompiler({ attachments: {}, serializePayload: serializeModelPayload }),
    events: new ExecutionEventStore({ directory: path.join(root, 'events') }) })
  const instruction = '毕业留言可以做成什么形式？'
  const started = await engine.start({ conversationId: 'test', taskId: 'test', instruction, documents: [],
    workspaceRoot: root, workspaceId: space, selection, permission: 'workspace',
    selectionSource: { role: 'conversation', reason: 'fixture' },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const result = await engine.wait(started.runId)
  await engine.shutdown()
  assert.equal(result.status, 'completed', result.failure?.message)
  const start = performance.now()
  const items = await store.enabled(space)
  const choice = goal => composeWorkflows(items, { goals: [{ goal, kind: 'html' }] }, goal)
  const direct = choice('为六年级制作毕业留言簿')
  const ms = Math.round((performance.now() - start) * 10) / 10
  const similar = choice('班级毕业')
  assert.equal(items.length, count)
  return { count, requests, readAndMatchMs: ms, direct: direct.status, related: similar.status,
    choices: similar.gaps?.[0].choices?.length ?? 0, noMatch: choice('星空观测').status }
}
async function main() {
  const store = new WorkflowLibraryStore(mkdtempSync(path.join(process.env.AI_SCRATCH, 'catalog-')))
  let saved = 0
  for (const count of [0, 1, 100, 500]) {
    while (saved < count) {
      const name = saved ? '班级毕业活动方案' + saved : '毕业留言簿'
      const plan = { name, brief: '', nodes: [
        { id: 'n1', label: '摘要', kind: 'worker', task: '整理本次要求', needs: [] },
        { id: 'n2', label: name, kind: 'html', task: '根据要求制作网页，样式序号 ' + saved, needs: ['n1'] },
      ] }
      await store.save(space, { ...libraryDraft(plan), enabled: true })
      saved++
    }
    console.log(JSON.stringify(await measure(store, count)))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
