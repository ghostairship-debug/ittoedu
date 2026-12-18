// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { createCourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { courseAuthorFieldTarget, prepareExecutionContentOutput, readTarget, replaceCourseAuthorField, type HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { captureSelection, selectionReference } from '../../src/renderer/workbench/SelectionContextController'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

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
  { edit: 'move another image', conflict: false, keep: false },
  { edit: 'rewrite the same title and keep the manual draft', conflict: true, keep: true },
  { edit: 'rewrite the same title and accept the suggestion', conflict: true, keep: false },
])('resolves one tool-free HTML text response against the latest draft ($edit)', async ({ conflict, keep }) => {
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
    const terminal: ModelEvent = { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture',
      actualModel: 'fixture', nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '过程说明' + proposed,
        nativeResponses: { protocol: 'chatgpt-responses', responseId: 'fixture', output: [
          { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: '过程说明' }] },
          { type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: proposed }] },
        ] } } }
    yield terminal
    if (!conflict) yield terminal // A repeated completion must not produce another edit.
  } }
  const root = await mkdtemp(join(tmpdir(), 'direct-html-field-'))
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  const engine = new ExecutionEngine({ registry, gateway: new DocumentToolGateway(registry, [driver], randomUUID), provider,
    runs: new ExecutionRunStore(join(root, 'runs')), events })
  const tracker = new ElementChangeTracker('card', initial.documentId, target, session, initial)
  try {
    const run = await engine.start({ conversationId: 'card', taskId: 'title', instruction, selection,
      documents: [selectionReference(capture, true, true)], directOutput: 'text',
      contentOutput: prepareExecutionContentOutput(initial, target) })
    tracker.bindRun(run.runId)
    if (conflict) {
      const question = await vi.waitFor(async () => {
        const asked = (await events.readPage({ conversationId: 'card' })).events.find(item => item.data.question?.compareText)
        expect(asked?.data.question).toMatchObject({ text: expect.stringContaining(original),
          options: [{ label: '保留现句', description: manual }, { label: '采用建议', description: proposed }] })
        return asked!
      }, { timeout: 4000 })
      expect(session.read().undoDepth).toBe(1)
      await engine.answer({ runId: run.runId, callId: question.itemId, answer: { choices: [keep ? 0 : 1] } })
    }
    const result = await engine.wait(run.runId)
    tracker.finish()
    expect(requests).toHaveLength(1)
    expect(requests[0].tools ?? []).toEqual([])
    if (!conflict) expect(result.tools.map(step => step.call.name)).toEqual(['text.replace'])
    const input = JSON.stringify(requests[0].messages)
    expect(input).toContain(original)
    expect(input).toContain(instruction)
    expect(input).not.toContain('spring.jpg')
    const { model, undoDepth } = session.read()
    if (model.kind !== 'text') throw new Error('Expected an HTML text document')
    const expected = keep ? manual : proposed
    expect(model.source).toContain(`<h1 id="title">${expected}</h1>`)
    expect(readHtmlAuthoringRecords(model.source).cover.overrides.geometry?.translateX).toBe(conflict ? 5 : 127)
    expect(undoDepth).toBe(keep ? 1 : 2)
    expect(tracker.view('title')).toMatchObject({ state: keep ? 'none' : 'applied', content: expected })
    expect(result.messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: '过程说明' + proposed }))
    expect(result.status, JSON.stringify(result.failure)).toBe('completed')
  } finally {
    tracker.dispose()
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 20 })
  }
})

it.each(['parallel', 'update again', 'stop before reply', 'stop at comparison', 'scoped tool', 'scoped tool conflict'] as const)(
  'keeps a GLX author field local while drafting (%s)', async mode => {
  await loadBuiltinComponentSource('guoling.html-program')
  const driver = createCourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { append: async () => {}, save: async () => { throw new Error('Unexpected file save') } } })
  const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
  const html = '<h1>看花</h1><p id="feedback"></p><script>feedback.textContent="达到目标了吗？"</script>'
  project.instances[instanceId]!.data = { html }
  const field = courseAuthorFieldTarget(instanceId, { instanceId, kind: 'text', initialValue: '达到目标了吗？',
    authorKey: 'feedback', bindingStatus: 'bound', binding: { kind: 'dom', baseline: '达到目标了吗？', textIndex: 0,
      path: [{ tag: 'p', index: 1, attributes: { id: 'feedback' } }] } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '观察.glx')
  const initial = session.read()
  const { documentId, epoch } = initial
  const human = async (text?: string) => {
    const { model, revision } = session.read()
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    const command = captureComponentOperation(model.project, text ? replaceCourseAuthorField(model, field, text)
      : [{ type: 'data.set', instanceId, path: ['html'], value: html.replace('看花', '动手看花') }])
    const outcome = await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'command', command } })
    expect(outcome.status).toBe('applied')
  }
  let finish!: () => void, started!: () => void
  const waiting = new Promise<void>(r => { started = r }), reply = new Promise<void>(r => { finish = r })
  const scoped = mode.startsWith('scoped tool')
  let sent = false
  const provider: ModelProvider = { async *stream(request): AsyncGenerator<ModelEvent> {
    started()
    await reply
    if (scoped && !sent) {
      sent = true
      const [{ selection: [{ writableTarget: target }] }] = JSON.parse(String(request.messages[1]!.content).split('：')[1]!)
      const call = { id: 'field', name: 'text.replace', argumentsText: JSON.stringify({ target, content: proposed }) }
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture',
        actualModel: 'fixture', nativeResponse: {}, finishReason: 'tool_calls', toolCalls: [call],
        assistant: { role: 'assistant', content: '', tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.argumentsText } }] } }
      return
    }
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture',
      actualModel: 'fixture', nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: proposed } }
  } }
  const root = await mkdtemp(join(tmpdir(), 'direct-glx-field-'))
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  const engine = new ExecutionEngine({ registry, gateway: new DocumentToolGateway(registry, [driver], randomUUID), provider,
    runs: new ExecutionRunStore(join(root, 'runs')), events })
  const read = () => readTarget(session.read().model, field)
  const question = (current: string) => vi.waitFor(async () => {
    const all = (await events.readPage({ conversationId: 'card' })).events
    const event = all.find(e => e.data.question?.compareText && e.data.question.options[0]?.description === current)
    expect(event?.data.question).toMatchObject({ text: expect.stringContaining('达到目标了吗？'),
      options: [{ description: current }, { description: proposed }] })
    return event!.itemId
  }, { timeout: 4000 })
  try {
    const { runId } = await engine.start({ conversationId: 'card', taskId: 'feedback', instruction, selection,
      documents: [{ documentId, epoch, revision: initial.revision, selection: [field], writable: [field] }],
      ...(!scoped && { directOutput: 'text' as const, contentOutput: prepareExecutionContentOutput(initial, field) }) })
    await waiting
    await human()
    const conflict = mode === 'update again' || mode === 'stop at comparison'
    if (conflict || mode === 'scoped tool conflict') await human(manual)
    const stopped = mode === 'stop before reply' ? engine.stop(runId) : null
    finish()
    if (stopped) await stopped
    if (conflict) {
      const callId = await question(manual)
      if (mode === 'stop at comparison') {
        await engine.stop(runId)
        await expect(engine.answer({ runId, callId, answer: { choices: [1] } })).rejects.toThrow()
      } else {
        await human('老师又改过了')
        await engine.answer({ runId, callId, answer: { choices: [1] } })
        const second = await question('老师又改过了')
        expect(read()).toBe('老师又改过了')
        await engine.answer({ runId, callId: second, answer: { choices: [1] } })
      }
    }
    const result = await engine.wait(runId)
    if (scoped) {
      const change = result.tools.find(tool => tool.call.name === 'text.replace')
      if (mode === 'scoped tool conflict') {
        expect(change?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
        expect(read()).toBe(manual)
        const { events: log } = await events.readPage({ conversationId: 'card' })
        const message = log.find(e => e.data.toolName === 'text.replace' && e.data.error)?.data.error
        expect(message).toContain(manual)
        expect(message).toContain(proposed)
      } else {
        expect(change?.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
        expect(read()).toBe(proposed)
      }
      expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2 })
      expect(JSON.stringify(session.read().model)).toContain('动手看花')
      return
    }
    expect(result.status, JSON.stringify([result.failure, result.remainingGoal, result.tools.map(tool => tool.result)])).toBe(mode.startsWith('stop') ? 'stopped' : 'completed')
    expect(result.requests).toHaveLength(1)
    expect(read()).toBe(mode === 'stop before reply' ? '达到目标了吗？' : mode === 'stop at comparison' ? manual : proposed)
    const { model, undoDepth, dirty } = session.read()
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(model.project.instances[instanceId]?.data).toEqual({ html: html.replace('看花', '动手看花') })
    expect(dirty).toBe(true)
    expect(undoDepth).toBe(mode === 'update again' ? 4 : mode === 'stop before reply' ? 1 : 2)
    if (mode === 'parallel') {
      for (const type of ['undo', 'undo', 'redo', 'redo'] as const) {
        const result = await session.execute({ documentId, epoch, baseRevision: session.read().revision, actor: 'human',
          operationId: randomUUID(), mutation: { type } })
        expect(result.status).toBe('applied')
        expect(read()).toBe(session.read().undoDepth === 2 ? proposed : '达到目标了吗？')
      }
    }
  } finally {
    finish()
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 20 })
  }
})
