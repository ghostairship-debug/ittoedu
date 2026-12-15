// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { prepareExecutionContentOutput, type HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { captureSelection, selectionReference } from '../../src/renderer/workbench/SelectionContextController'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
  accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'supported' },
} }
const original = '春天来了，跟着小溪去寻找岸边的花 & 草吧！'
const encoded = original.replace('&', '&amp;')
const proposed = '沿着小溪，找找春天的花草吧！'
const manual = '和老师一起踏青去！'
const instruction = '把这个标题改得更简短'
const source = patchHtmlAuthoringRecords(
  `<!doctype html><html><body><img id="cover" src="spring.jpg"><h1 id="title">${encoded}</h1></body></html>`,
  { cover: { kind: 'image', binding: { kind: 'dom', baseline: 'spring.jpg',
    path: [{ tag: 'body', index: 0 }, { tag: 'img', index: 0, attributes: { id: 'cover' } }] },
    overrides: { geometry: { translateX: 5 } } } })
const from = source.indexOf(encoded)
const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'title', field: 'text',
  record: { kind: 'text', binding: { kind: 'dom', baseline: original, textIndex: 0,
    path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 1, attributes: { id: 'title' } }] }, overrides: {} },
  source: { from, to: from + encoded.length } }

it.each([
  { edit: 'move another image', conflict: false },
  { edit: 'rewrite the same title', conflict: true },
])('applies one tool-free HTML text response only to the unchanged title after a user edit ($edit)', async ({ conflict }) => {
  const driver = new TextDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { append: async () => {}, save: async () => { throw new Error('Unexpected file save') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'spring.html')
  const initial = session.read()
  const capture = captureSelection(initial, [target], original)
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    // The edit lands after the host has frozen the field and before the model returns any text.
    const records = readHtmlAuthoringRecords(source)
    records.cover.overrides.geometry = { translateX: 127 }
    const edited = conflict ? source.replace(encoded, manual) : patchHtmlAuthoringRecords(source, records)
    await session.execute({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture',
      actualModel: 'fixture', nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '过程说明' + proposed,
        nativeResponses: { protocol: 'chatgpt-responses', responseId: 'fixture', output: [
          { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: '过程说明' }] },
          { type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: proposed }] },
        ] } } }
  } }
  const root = await mkdtemp(join(tmpdir(), 'direct-html-field-'))
  const engine = new ExecutionEngine({ registry, gateway: new DocumentToolGateway(registry, [driver], randomUUID), provider,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }) })
  const tracker = new ElementChangeTracker('card', initial.documentId, target, session, initial)
  try {
    const run = await engine.start({ conversationId: 'card', taskId: 'title', instruction, selection,
      documents: [selectionReference(capture, true, true)], directOutput: 'text',
      contentOutput: prepareExecutionContentOutput(initial, target) })
    tracker.bindRun(run.runId)
    const result = await engine.wait(run.runId)
    tracker.finish()
    expect(requests).toHaveLength(1)
    expect(requests[0].tools ?? []).toEqual([])
    const input = JSON.stringify(requests[0].messages)
    expect(input).toContain(original)
    expect(input).toContain(instruction)
    expect(input).not.toContain('spring.jpg')
    const { model, undoDepth } = session.read()
    if (model.kind !== 'text') throw new Error('Expected an HTML text document')
    const expected = conflict ? manual : proposed
    expect(model.source).toContain(`<h1 id="title">${expected}</h1>`)
    expect(readHtmlAuthoringRecords(model.source).cover.overrides.geometry?.translateX).toBe(conflict ? 5 : 127)
    expect(undoDepth).toBe(conflict ? 1 : 2)
    expect(tracker.view('title')).toMatchObject({ state: conflict ? 'none' : 'applied', content: expected })
    expect(result.messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: '过程说明' + proposed }))
    expect(result.status, JSON.stringify(result.failure)).toBe(conflict ? 'partial' : 'completed')
  } finally {
    tracker.dispose()
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 20 })
  }
})
