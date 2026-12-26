// @vitest-environment node
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { expect, it } from 'vitest'
import { HtmlActionService, type PublishedActionPreviewPort, type PublishedActionTarget } from '../../src/main/workbench/observation/HtmlActionService'
import type { HtmlActionFramePort, PublishedActionAutomationContext } from '../../src/main/workbench/observation/HtmlActionDesktopPort'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { PreviewDelta } from '../../src/shared/workbench/toolPorts'
import { modelToolResult } from '../../src/core/tools/modelToolResult'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))

function fixture(showCheckFeedback = false) {
  const { snapshot, projectId } = glxObservationFixture('View actions', ['first', 'second'])
  snapshot.documentId = 'doc'
  snapshot.revision = 1
  let current: PublishedActionAutomationContext | undefined, mounts = 0, clicks = 0, value = '', slider = '0', failAfterInput = false, lastFrame = ''
  let mismatch = false, inputs = 0
  const images = new ObservationImageStore()
  const target = (locationId = 'first'): PublishedActionTarget => ({ snapshot,
    identity: { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, projectId, locationId, stateId: null } })
  const published: PublishedActionPreviewPort = {
    async contextForTarget(input) {
      if (!current || current.identity.revision !== input.identity.revision) {
        mounts++
        current = { kind: 'published', runId: input.runId, identity: { ...input.identity, viewGeneration: `host-${mounts}` },
          frameProcessId: 3, frameToken: `root-${mounts}`, webContentsId: mounts, url: 'courseware-editor://app/observation.html' }
      } else current = { ...current, identity: { ...current.identity, locationId: input.identity.locationId } }
      return current
    },
    async currentContext(context) {
      if (!current || current.webContentsId !== context.webContentsId || context.identity.revision !== snapshot.revision) throw new Error('课件来源版本已改变')
      return context
    },
    async readState(context) { return { locationId: context.identity.locationId, stateId: null,
      pageIndex: context.identity.locationId === 'first' ? 0 : 1, pageCount: 2,
      structure: [`clicks:${clicks};value:${value};slider:${slider}`], diagnostics: [] } },
    releaseRun() { current = undefined },
  }
  const frames: HtmlActionFramePort = {
    async frameToken(context) { return 'frameToken' in context ? context.frameToken : 'html-root' },
    async observe() { return { url: 'courseware-editor://app/observation.html', title: 'Published', readyState: 'complete', pageIndex: 0, pageCount: 1,
      structure: [], diagnostics: [], elements: [
        { path: [0], fingerprint: 'button', tag: 'button', role: '', label: 'Increment', text: 'Increment', editable: false, rect: { x: 0, y: 0, width: 80, height: 30 } },
        { path: [1], fingerprint: 'input', tag: 'input', role: '', label: 'Answer', text: '', editable: true, value, rect: { x: 0, y: 40, width: 80, height: 30 } },
        { path: [2], fingerprint: 'range', frameToken: 'nested', frameProcessId: 9, tag: 'input', role: '', label: 'Power', text: '', editable: true, value: slider, rect: { x: 0, y: 80, width: 100, height: 20 } },
        ...(showCheckFeedback && clicks ? [{ path: [3], fingerprint: 'feedback', tag: 'p', role: '', label: 'Count advanced', text: 'Count advanced',
          editable: false, rect: { x: 0, y: 110, width: 100, height: 20 } }] : []),
      ] } },
    async act(_context, _frame, input, isCurrent) {
      if (!isCurrent?.()) throw new Error('Stopped')
      if (input.type === 'click') clicks++
      else if (input.fingerprint === 'range') { inputs++; slider = mismatch ? '8' : input.value; lastFrame = input.frameToken ?? '' }
      else value = input.value
      if (failAfterInput) { failAfterInput = false; throw new Error('Lost action response') }
      if (mismatch && input.type === 'input') {
        mismatch = false
        return { applied: true, inputOutcome: { status: 'value-mismatch', requestedValue: input.value, actualValue: slider } }
      }
      return { applied: true }
    },
    async navigate() { throw new Error('Published navigation must use its player') },
    async capture() { return { png, width: 1, height: 1 } },
    onDiagnostic() { return () => {} },
  }
  const service = new HtmlActionService({ preview: { async automationContext() { throw new Error('No HTML context') },
    async automationContextForDocument() { throw new Error('No HTML context') } }, published, frames, images })
  return { service, published, frames, target, snapshot, images, mounts: () => mounts, clicks: () => clicks, inputs: () => inputs, lastFrame: () => lastFrame,
    failNextAction() { failAfterInput = true }, mismatchNextInput() { mismatch = true } }
}

it('retires the previous live feed when Published switches pages on the same host', async () => {
  const f = fixture(), events: PreviewDelta[] = []
  const sinks: Array<(text: string | null) => void> = []
  f.frames.onChange = (_context, _token, _scope, receive) => { sinks.push(receive); return () => {} }
  f.service.subscribePreview('run', event => events.push(event))
  try {
    await f.service.observePublished('run', f.target('first'))
    await f.service.observePublished('run', f.target('second'))
    sinks[0]!('old')
    sinks[1]!('new')
    await new Promise(resolve => setImmediate(resolve))
    expect(f.mounts()).toBe(1)
    expect(events.map(event => event.kind)).toEqual(['opened', 'closed', 'opened', 'change'])
    expect(events[0]!.sessionId).not.toBe(events[2]!.sessionId)
    expect(events[3]).toMatchObject({ text: 'new', sessionId: events[2]!.sessionId })
  } finally { f.service.stopRun('run') }
})

it('waits for the requested Published location and state without sending navigation again', async () => {
  const f = fixture(), read = f.published.readState
  let reads = 0
  try {
    const first = await f.service.observePublished('run', { ...f.target(), detail: 'state' })
    f.published.readState = async context => ({ ...await read(context), locationId: 'second',
      pageIndex: 1, stateId: ++reads === 1 ? 'loading' : 'ready' })
    const transition = { operationId: 'go', handle: first.elements[0]!.handle, detail: 'state' as const,
      expect: { locationId: 'second', stateId: 'ready' } }
    const second = await f.service.clickPublished('run', transition)
    expect(second).toMatchObject({ identity: transition.expect, pageIndex: 1, generation: first.generation + 1 })
    expect(await f.service.clickPublished('run', transition)).toBe(second)
    expect(f.clicks()).toBe(1)
    expect(reads).toBe(2)
  } finally { f.service.stopRun('run') }
})

it('shares one action owner for persistent Published click, fill, nested slider, reobserve and page navigation', async () => {
  const f = fixture(), before = structuredClone(f.snapshot)
  const first = await f.service.observePublished('run', f.target())
  const clicked = await f.service.clickPublished('run', { operationId: 'click', handle: first.elements[0]!.handle })
  expect(clicked.structure).toEqual(['clicks:1;value:;slider:0'])
  expect(await f.service.clickPublished('run', { operationId: 'click', handle: first.elements[0]!.handle })).toBe(clicked)
  expect(f.clicks()).toBe(1)
  expect(() => f.service.inputPublished('run', { operationId: 'stale', handle: first.elements[1]!.handle, value: 'old' })).toThrow('已过期')
  const filled = await f.service.inputPublished('run', { operationId: 'fill', handle: clicked.elements[1]!.handle, value: 'correct' })
  const range = await f.service.inputPublished('run', { operationId: 'slide', handle: filled.elements[2]!.handle, value: '7' })
  expect(range.structure).toEqual(['clicks:1;value:correct;slider:7'])
  expect(f.lastFrame()).toBe('nested')
  expect(JSON.stringify(range.elements)).not.toMatch(/frameToken|frameProcessId|fingerprint|"path"/)
  const second = await f.service.observePublished('run', f.target('second'))
  const returned = await f.service.observePublished('run', f.target())
  expect(second.identity.locationId).toBe('second')
  expect(second).toMatchObject({ pageIndex: 1, pageCount: 2 })
  expect(returned).toMatchObject({ pageIndex: 0, pageCount: 2 })
  expect(returned.structure).toEqual(range.structure)
  expect(returned.identity.viewGeneration).toBe(first.identity.viewGeneration)
  expect(f.mounts()).toBe(1)
  expect((await f.service.readResource('run', returned.image.resourceId)).bytes).toEqual(png)
  expect(f.snapshot).toEqual(before)
  f.service.stopRun('run')
  expect(() => f.service.clickPublished('run', { operationId: 'stopped', handle: returned.elements[0]!.handle })).toThrow('停止')
  await expect(f.service.observePublished('run', f.target())).rejects.toThrow('停止')
})

it('rejects a changed canonical revision before input and does not replay a spent action in a new runtime', async () => {
  const f = fixture(), first = await f.service.observePublished('run', f.target())
  await f.service.clickPublished('run', { operationId: 'spent', handle: first.elements[0]!.handle })
  const observed = await f.service.observePublished('run', f.target())
  f.snapshot.revision++
  await expect(f.service.clickPublished('run', { operationId: 'old-revision', handle: observed.elements[0]!.handle })).rejects.toThrow('版本已改变')
  expect(f.clicks()).toBe(1)
  const fresh = await f.service.observePublished('run', f.target())
  expect(f.mounts()).toBe(2)
  expect(fresh.identity.viewGeneration).not.toBe(first.identity.viewGeneration)
  expect((await f.service.readResource('run', first.image.resourceId)).bytes).toEqual(png)
  expect(() => f.service.clickPublished('run', { operationId: 'retired-handle', handle: first.elements[0]!.handle })).toThrow('已过期')
  expect(() => f.service.clickPublished('run', { operationId: 'spent', handle: fresh.elements[0]!.handle })).toThrow('不能重发')
  f.service.stopRun('run')
})

it('keeps visible runtime feedback alongside the Published page names, including the last captured text segment', async () => {
  const f = fixture(), observe = f.frames.observe
  const visible = Array.from({ length: 40 }, (_, index) => `可见说明 ${index}`)
  visible.push('实际结果：42，继续按钮可用')
  f.frames.observe = async (...args) => ({ ...await observe(...args), structure: visible })
  try {
    const observation = await f.service.observePublished('run', f.target())
    expect(observation.structure).toEqual(['clicks:0;value:;slider:0', ...visible])
    expect(observation.generation).toBe(1)
    expect(observation.elements.map(element => element.label)).toContain('Increment')
  } finally { f.service.stopRun('run') }
})

it('carries current formal bindings through the same Published observation and action owner', async () => {
  const f = fixture(), readState = f.published.readState.bind(f.published)
  const navigation = { source: 'live-formal-bindings' as const, locationId: 'first',
    formalBindings: [{ type: 'scene.next' as const }], hostFallback: { policy: 'auto' as const, supplements: [] },
    journeyEvidence: 'unverified' as const }
  f.published.readState = async context => ({ ...await readState(context), navigation })
  try {
    const observation = await f.service.observePublished('navigation', f.target())
    expect(observation.navigation).toEqual(navigation)
    const action = await f.service.clickPublished('navigation', { operationId: 'click', handle: observation.elements[0]!.handle })
    expect(action.navigation).toEqual(navigation)
    expect(action.actionReceipt).toMatchObject({ application: 'applied' })
  } finally { f.service.stopRun('navigation') }
})

it('keeps an unknown action receipt while a new observation proves the current runtime state', async () => {
  const f = fixture(), first = await f.service.observePublished('run', f.target())
  f.failNextAction()
  const input = { operationId: 'unknown', handle: first.elements[0]!.handle }
  await expect(f.service.clickPublished('run', input)).rejects.toMatchObject({ code: 'view-action-outcome-unknown' })
  await expect(f.service.clickPublished('run', input)).rejects.toMatchObject({ code: 'view-action-outcome-unknown' })
  const current = await f.service.observePublished('run', f.target())
  expect(current.structure).toEqual(['clicks:1;value:;slider:0'])
  expect(f.clicks()).toBe(1)
  f.service.stopRun('run')
})

it('keeps a measured input mismatch terminal and spends its operation without blocking a fresh action', async () => {
  const f = fixture(), first = await f.service.observePublished('run', f.target())
  f.mismatchNextInput()
  const input = { operationId: 'measured-mismatch', handle: first.elements[2]!.handle, value: '40' }
  await expect(f.service.inputPublished('run', input)).rejects.toMatchObject({ code: 'view-input-value-mismatch',
    message: expect.stringContaining('当前值：8') })
  await expect(f.service.inputPublished('run', input)).rejects.toMatchObject({ code: 'view-input-value-mismatch' })
  expect(f.inputs()).toBe(1)
  const current = await f.service.observePublished('run', f.target())
  expect(current.elements[2]!.value).toBe('8')
  const clicked = await f.service.clickPublished('run', { operationId: 'different-action', handle: current.elements[0]!.handle })
  expect(clicked.structure).toEqual(['clicks:1;value:;slider:8'])
  f.service.stopRun('run')
})

it('checks a sequence with fresh handles and returns the same receipt without replaying actions', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'view-check-')), f = fixture(true)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const runId = 'check'
  try {
    const session = await host.createGlx(f.snapshot.model)
    Object.assign(f.snapshot, session)
    host.tools.configureHostServices({ observations: {
      observe: ({ runId }) => f.service.observePublished(runId, f.target()),
      actionIdentity: runId => f.service.publishedIdentity(runId),
      click: ({ runId, ...input }) => f.service.clickPublished(runId, input),
      input: ({ runId, ...input }) => f.service.inputPublished(runId, input),
      readResource: ({ runId, resourceId }) => f.service.readResource(runId, resourceId),
      stopRun: runId => f.service.stopRun(runId),
    } })
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const target = await host.tools.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId: 'first' })
    expect(host.tools.ordinaryTools().map(tool => tool.name)).toContain('view.check')
    const call = { name: 'view.check', input: { target, steps: [
      { action: 'click', target: { label: 'Increment', role: 'button' }, expect: { text: 'Count advanced' } },
      { action: 'input', target: { label: 'Answer' }, value: 'correct', expect: { label: 'Answer', value: 'correct' } },
    ] } }
    const result = await host.tools.executeOrdinary(runId, 'check-path', call)
    const identity = host.tools.operationIdentity(runId, 'check-path')
    expect(result).toMatchObject({ kind: 'read', data: {
      structure: ['clicks:1;value:correct;slider:0'],
      actionReceipt: { operationId: `${identity}:step:2`, application: 'applied' },
      check: { status: 'passed', observationStep: 1, steps: [
        { index: 0, result: { data: { actionReceipt: { operationId: `${identity}:step:1` } } }, expectation: { status: 'matched' } },
        { index: 1, result: { data: { actionReceipt: { operationId: `${identity}:step:2` } } }, expectation: { status: 'matched' } },
      ] },
    }, images: [expect.objectContaining({ source: 'observation' })] })
    expect(await host.tools.executeOrdinary(runId, 'check-path', call)).toEqual(result)
    expect(await host.tools.lookup(runId, 'check-path', call)).toEqual(result)
    expect(f.clicks()).toBe(1)
    const projected = modelToolResult('view.check', result)
    expect(projected).toMatchObject({ kind: 'read', data: { check: { status: 'passed', steps: [
      { actionReceipt: { operationId: `${identity}:step:1` } }, { actionReceipt: { operationId: `${identity}:step:2` } },
    ] } } })
    expect(JSON.stringify(projected)).not.toContain('"result":')

    f.failNextAction()
    const unknown = await host.tools.executeOrdinary(runId, 'lost-ack', call)
    expect(unknown).toMatchObject({ kind: 'read', data: {
      actionReceipt: { application: 'unknown' }, check: { status: 'unverified', steps: [
        { index: 0, result: { kind: 'error', code: 'view-action-outcome-unknown' } },
      ] },
    } })
    expect(unknown.kind === 'read' && unknown.images).toBeUndefined()
    expect(await host.tools.executeOrdinary(runId, 'lost-ack', call)).toEqual(unknown)
    expect(f.clicks()).toBe(2)
    const alreadyVisible = await host.tools.executeOrdinary(runId, 'already-visible', call)
    expect(alreadyVisible).toMatchObject({ kind: 'read', data: { check: { status: 'unverified', observationStep: 0,
      steps: [{ index: 0, expectation: { status: 'unverified', reason: 'already-matched' } }],
    } } })
    expect(f.clicks()).toBe(3)
    const substring = await host.tools.executeOrdinary(runId, 'substring', { ...call, input: { target, steps: [
      { action: 'click', target: { label: 'Increment', role: 'button' }, expect: { text: 'advanced' } },
    ] } })
    expect(substring).toMatchObject({ kind: 'read', data: { check: { status: 'unverified',
      steps: [{ index: 0, expectation: { status: 'unverified' } }],
    } } })
    expect((await host.registry.get(session.documentId).drain()).revision).toBe(session.revision)
  } finally {
    await host.tools.stop(runId)
    await rm(directory, { recursive: true, force: true })
  }
})

const selection: ModelSelection = { model: 'fixture', connection: { id: 'local', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'http://127.0.0.1:1/v1', accountId: 'local', auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' } } }
function complete(request: ModelRequest, name?: string, input?: unknown): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = name ? [{ id: `call-${request.requestId}`, name, argumentsText: JSON.stringify(input) }] : []
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${request.requestId}`,
    actualModel: 'fixture', nativeResponse: {}, finishReason: name ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: name ? '' : '已核对当前值并结束验证', ...(name ? { tool_calls: calls.map(call => ({
      id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
}

const clickStep = (handle: string) => ({ steps: [{ action: 'click', target: { handle } }] })
const inputStep = (handle: string, value: string) => ({ steps: [{ action: 'input', target: { handle }, value }] })

it('keeps the captured GLX frame in place and adds no pixels during state-only actions', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'view-state-')), f = fixture()
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const requests: ModelRequest[] = []
  let engine: ExecutionEngine | undefined, captures = 0
  try {
    const session = await host.createGlx(f.snapshot.model)
    Object.assign(f.snapshot, session)
    const capture = f.frames.capture
    f.frames.capture = async (...args) => { captures++; return capture(...args) }
    const views = new ViewObservationService({ snapshot: host.internalAPI.read, images: f.images,
      captureIsolated: async () => { throw new Error('Expected the persistent interactive preview') },
      observeInteractive: ({ runId, identity, projectId, ...options }) =>
        f.service.observePublished(runId, { identity: { ...identity, projectId }, ...options }) })
    host.tools.configureHostServices({ observations: {
      observe: input => views.observe(input), actionIdentity: runId => f.service.publishedIdentity(runId),
      click: input => f.service.clickPublished(input.runId, input), input: input => f.service.inputPublished(input.runId, input),
      readResource: input => views.readResource(input), stopRun: runId => f.service.stopRun(runId),
    } })
    const latest = (request: ModelRequest) => JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content)).data
    const provider: ModelProvider = { async *stream(request) {
      requests.push(request)
      const [{ target }] = JSON.parse(String(request.messages[1]!.content).split('：')[1]!)
      switch (requests.length) {
        case 1: yield complete(request, 'view.observe', { target }); break
        case 2: yield complete(request, 'view.check', { ...clickStep(latest(request).elements[0].handle), detail: 'state' }); break
        case 3: yield complete(request, 'view.check', { ...inputStep(latest(request).elements[1].handle, 'kept'), detail: 'state' }); break
        case 4: yield complete(request, 'view.observe', { target, detail: 'state' }); break
        case 5: yield complete(request, 'view.check', { target, detail: 'state', steps: [
          { action: 'input', target: { label: 'Power' }, value: '7', expect: { label: 'Power', value: '7' } },
        ] }); break
        case 6: yield complete(request, 'view.observe', { target }); break
        default: yield complete(request)
      }
    } }
    engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider,
      runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
    const started = await engine.start({ conversationId: 'conversation', taskId: 'task', instruction: '试运行并核对实际值', selection,
      documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const final = await engine.wait(started.runId)
    expect(final.status).toBe('completed')
    expect(requests).toHaveLength(7)
    const first = latest(requests[1]!)
    const frames = (request: ModelRequest) => request.messages.flatMap((message, index) => Array.isArray(message.content)
      ? message.content.flatMap(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url'
        ? [{ index, part }] : []) : [])
    const initial = frames(requests[1]!)
    expect(initial).toHaveLength(1)
    expect(JSON.stringify(initial)).toContain('data:image/png;base64')
    for (const request of requests.slice(2, 6)) {
      const state = latest(request)
      expect(state).toMatchObject({ identity: first.identity, detail: 'state', fullObservationSource: { notice: expect.stringContaining('未截图') } })
      expect(state.elements[0].handle).not.toBe(first.elements[0].handle)
      expect(state.image).toBeUndefined()
      expect(state.quickFacts).toBeUndefined()
      expect(frames(request)).toEqual(initial)
    }
    expect(latest(requests[2]!)).toMatchObject({ actionReceipt: { application: 'applied', observation: 'complete' },
      generation: 2, structure: ['clicks:1;value:;slider:0'] })
    expect(latest(requests[4]!).structure).toEqual(['clicks:1;value:kept;slider:0'])
    expect(latest(requests[5]!).check.status).toBe('passed')
    expect(latest(requests[6]!)).toMatchObject({ generation: 7, structure: ['clicks:1;value:kept;slider:7'] })
    // The fixture captured the same pixels twice. Keep both originals and
    // their new handles, without repeating the image or rewriting the prefix.
    expect(frames(requests[6]!)).toEqual(initial)
    const stored = final.messages.flatMap((message, index) => Array.isArray(message.content)
      && message.content.some(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'image_url') ? [index] : [])
    expect(stored).toHaveLength(2)
    const tail = JSON.stringify(requests[6]!.messages.slice(initial[0]!.index + 1))
    for (const index of stored) expect(tail).toContain('run:' + final.runId + ':' + index)
    expect(tail).toContain(latest(requests[6]!).image.resourceId)
    expect([captures, f.mounts(), f.clicks()]).toEqual([2, 1, 1])
  } finally {
    await engine?.shutdown(); f.service.dispose()
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
})

it.each(['measured-mismatch', 'unknown', 'unknown-replay'] as const)('uses the frame result to decide whether the engine may dispatch a new action (%s)', async outcome => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'view-input-outcome-')), f = fixture()
  try {
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const session = await host.createGlx(f.snapshot.model)
    Object.assign(f.snapshot, session)
    host.tools.configureHostServices({ observations: {
      observe: ({ runId }) => f.service.observePublished(runId, f.target()),
      actionIdentity: runId => f.service.publishedIdentity(runId),
      click: ({ runId, ...input }) => f.service.clickPublished(runId, input),
      input: ({ runId, ...input }) => f.service.inputPublished(runId, input),
      readResource: ({ runId, resourceId }) => f.service.readResource(runId, resourceId),
      stopRun: runId => f.service.stopRun(runId),
    } })
    let round = 0
    const provider: ModelProvider = { async *stream(request) {
      const refs = JSON.parse(String(request.messages[1]!.content).split('：')[1]!) as { target: string }[]
      const seen = () => JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content)) as {
        data: { elements: { handle: string; value?: string }[] } }
      switch (++round) {
        case 1: yield complete(request, 'view.observe', { target: refs[0]!.target }); break
        case 2:
          if (outcome === 'measured-mismatch') f.mismatchNextInput()
          else f.failNextAction()
          yield complete(request, 'view.check', inputStep(seen().data.elements[2]!.handle, '40')); break
        case 3: yield complete(request, 'view.observe', { target: refs[0]!.target }); break
        case 4:
          // Re-observation creates a new random handle for the same control.
          // A new call ID plus that handle must not resend the unknown input.
          if (outcome === 'unknown-replay') yield complete(request, 'view.check', inputStep(seen().data.elements[2]!.handle, '40'))
          else yield complete(request, 'view.check', clickStep(seen().data.elements[0]!.handle))
          break
        default: yield complete(request)
      }
    } }
    const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider,
      runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
    const started = await engine.start({ conversationId: 'conversation', taskId: 'task', instruction: '输入40；重新观察实际值，再记录当前设置', selection,
      documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const final = await engine.wait(started.runId)
    expect(final.tools[1]!.result).toMatchObject({ kind: 'read', data: { check: { steps: [{ index: 0,
      result: { kind: 'error', code: outcome === 'measured-mismatch' ? 'view-input-value-mismatch' : 'view-action-outcome-unknown' } }] } } })
    expect(final.tools[2]!.result).toMatchObject({ kind: 'read' })
    expect(f.inputs()).toBe(1)
    expect(f.clicks()).toBe(outcome === 'measured-mismatch' ? 1 : 0)
    expect(final.tools[3]!.result).toMatchObject(outcome === 'measured-mismatch' ? { kind: 'read' } : { kind: 'error', code: 'unresolved-prior-tool' })
    expect(final.status).toBe(outcome === 'measured-mismatch' ? 'completed' : 'partial')
  } finally {
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
})


it('blocks a legacy unknown preview input without effectTargets after a cold Engine opens a fresh handle', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'legacy-view-input-')), f = fixture()
  const runDirectory = path.join(directory, 'runs'), eventDirectory = path.join(directory, 'events')
  let engine: ExecutionEngine | undefined, coldEngine: ExecutionEngine | undefined
  try {
    const host = new DocumentHostService(path.join(directory, 'documents'))
    const session = await host.createGlx(f.snapshot.model)
    Object.assign(f.snapshot, session)
    host.tools.configureHostServices({ observations: {
      observe: ({ runId }) => f.service.observePublished(runId, f.target()),
      actionIdentity: runId => f.service.publishedIdentity(runId),
      click: ({ runId, ...input }) => f.service.clickPublished(runId, input),
      input: ({ runId, ...input }) => f.service.inputPublished(runId, input),
      readResource: ({ runId, resourceId }) => f.service.readResource(runId, resourceId),
      stopRun: runId => f.service.stopRun(runId),
    } })
    let originalRound = 0, continuedRound = 0, originalHandle = '', continuedHandle = ''
    const target = (request: ModelRequest) => {
      for (const message of request.messages) {
        if (typeof message.content !== 'string') continue
        try {
          const value = JSON.parse(message.content.split('：')[1]!)
          if (Array.isArray(value) && typeof value[0]?.target === 'string') return value[0].target as string
        } catch { /* Other request messages are not the host target disclosure. */ }
      }
      throw new Error('Missing fresh host target')
    }
    const handle = (request: ModelRequest) => {
      const result = JSON.parse(String(request.messages.filter(message => message.role === 'tool').at(-1)!.content))
      return result.data.elements.find((element: { label: string }) => element.label === 'Power').handle as string
    }
    const originalProvider: ModelProvider = { async *stream(request) {
      if (++originalRound === 1) yield complete(request, 'view.observe', { target: target(request) })
      else if (originalRound === 2) {
        originalHandle = handle(request); f.failNextAction()
        yield complete(request, 'view.check', inputStep(originalHandle, '40'))
      } else yield complete(request)
    } }
    const runs = new ExecutionRunStore(runDirectory)
    engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider: originalProvider,
      runs, events: new ExecutionEventStore({ directory: eventDirectory }) })
    const started = await engine.start({ conversationId: 'legacy-conversation', taskId: 'original', instruction: '输入40并核对真实结果', selection,
      documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const original = await engine.wait(started.runId)
    expect(original.status).toBe('partial')
    const originalInput = original.tools.find(tool => tool.call.name === 'view.check')!
    const originalFailure = (originalInput.result as { data: { check: { steps: { result: ToolResult }[] } } }).data.check.steps[0]!.result
    expect(originalFailure).toMatchObject({ kind: 'error', code: 'view-action-outcome-unknown' })
    expect(f.inputs()).toBe(1)
    await engine.shutdown()
    f.service.stopRun(original.runId)
    // Only this disposable fixture changes format: older persisted receipts
    // lacked stable preview scope. Preserve the exact original outcome and IDs.
    const legacy = structuredClone(original), legacyInput = legacy.tools.find(tool => tool.callId === originalInput.callId)!
    legacyInput.call = { name: 'view.input', input: { handle: originalHandle, value: '40' } }
    legacyInput.result = originalFailure
    delete legacyInput.effectTargets
    await runs.save(legacy)
    const coldRuns = new ExecutionRunStore(runDirectory)
    expect((await coldRuns.read(original.runId))!.tools.find(tool => tool.callId === originalInput.callId)!.effectTargets).toBeUndefined()
    const continuedProvider: ModelProvider = { async *stream(request) {
      if (++continuedRound === 1) yield complete(request, 'view.observe', { target: target(request) })
      else if (continuedRound === 2) {
        continuedHandle = handle(request)
        yield complete(request, 'view.check', inputStep(continuedHandle, '40'))
      } else yield complete(request)
    } }
    coldEngine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider: continuedProvider,
      runs: coldRuns, events: new ExecutionEventStore({ directory: eventDirectory }) })
    const resumed = await coldEngine.resume(original.runId, { ...original.input, taskId: 'explicit-continue' })
    const final = await coldEngine.wait(resumed.runId)
    expect(continuedHandle).not.toBe(originalHandle)
    expect(final.tools[0]!.result).toMatchObject({ kind: 'read' })
    expect(final.tools[1]!.callId).not.toBe(originalInput.callId)
    expect(final.tools[1]!.result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
    expect(f.inputs()).toBe(1)
    expect(f.clicks()).toBe(0)
    expect(final.status).toBe('partial')
    const retained = (await coldRuns.read(original.runId))!.tools.find(tool => tool.callId === originalInput.callId)!
    expect(retained.result).toEqual(originalFailure)
    expect(retained.effectTargets).toBeUndefined()
  } finally {
    await coldEngine?.shutdown(); await engine?.shutdown(); f.service.dispose()
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  }
})

it('keeps an acknowledged action applied when Stop interrupts only its following observation', async () => {
  const f = fixture(), first = await f.service.observePublished('pending', f.target())
  let entered!: () => void
  const captured = new Promise<void>(resolve => { entered = resolve })
  f.frames.capture = () => { entered(); return new Promise(() => {}) }
  const pending = f.service.clickPublished('pending', { operationId: 'once', handle: first.elements[0]!.handle })
  const rejected = expect(pending).rejects.toMatchObject({ code: 'view-action-observation-failed',
    actionReceipt: { operationId: 'once', dispatch: 'dispatched', application: 'applied', observation: 'failed' } })
  await captured
  f.service.stopRun('pending')
  await rejected
  expect(f.clicks()).toBe(1)
  await expect(f.service.observePublished('pending', f.target())).rejects.toThrow('停止')
}, 1500)


it('passes run Stop to an in-flight Published host before context registration', async () => {
  const f = fixture()
  let began!: () => void, release!: () => void, captured: AbortSignal | undefined, closed = 0
  const beginning = new Promise<void>(resolve => { began = resolve })
  const acquire = f.published.contextForTarget.bind(f.published)
  f.published.contextForTarget = async input => {
    captured = input.signal
    captured?.addEventListener('abort', () => { closed++ }, { once: true })
    began()
    await new Promise<void>(resolve => { release = resolve })
    return acquire(input)
  }
  const pending = f.service.observePublished('preparing', f.target())
  const rejected = expect(pending).rejects.toThrow('停止')
  await beginning
  f.service.stopRun('preparing')
  await rejected
  expect(captured?.aborted).toBe(true)
  expect(closed).toBe(1)
  release()
  await Promise.resolve()
}, 1500)

it.each(['before-delivery', 'after-delivery'] as const)('retires a context resolving at the Stop boundary (%s)', async timing => {
  const f = fixture()
  let owned = false, release!: () => void, entered!: () => void
  const beginning = new Promise<void>(resolve => { entered = resolve })
  const acquire = f.published.contextForTarget.bind(f.published)
  f.published.contextForTarget = async input => {
    await new Promise<void>(resolve => { release = resolve; entered() })
    const context = await acquire(input)
    owned = true
    return context
  }
  const clear = f.published.releaseRun!.bind(f.published)
  f.published.releaseRun = id => { owned = false; clear(id) }
  f.published.releaseContext = () => { owned = false }
  const pending = f.service.observePublished('boundary', f.target())
  const rejected = expect(pending).rejects.toThrow('停止')
  await beginning
  if (timing === 'before-delivery') {
    f.service.stopRun('boundary'); release()
  } else {
    release()
    queueMicrotask(() => f.service.stopRun('boundary'))
  }
  await rejected
  // Drain the bounded Promise pipeline without imposing a production deadline.
  for (let i = 0; i < 10; i++) await Promise.resolve()
  expect(owned).toBe(false)
  expect(() => f.service.publishedIdentity('boundary')).toThrow('停止')
}, 1500)
