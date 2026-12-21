// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ViewObservationService } from '../../src/main/workbench/observation/ViewObservationService'
import { observationModelMessage } from '../../src/main/workbench/execution/observationModelInput'
import { executionExitDecision, hasUnresolvedToolFailure } from '../../src/main/workbench/execution/executionOutcome'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ToolResult } from '../../src/shared/workbench/tools'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture(readOnly = false, startsNamed = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'glx-view-tools-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const host = new DocumentHostService(directory)
  const { registry, tools: gateway } = host
  const { snapshot } = glxObservationFixture('公开页面操作', ['start'], project => {
    project.files['start.html'] = '<p>作者正文</p>'
    if (startsNamed) project.canvas.states = [
      { id: 'title', pageId: 'start', name: '标题', initial: true },
      { id: 'started', pageId: 'start', name: '开始' },
    ]
  })
  const session = registry.get((await host.createGlx(snapshot.model)).documentId)
  const images = new ObservationImageStore()
  cleanups.push(() => images.clearRun('run'))
  let identity: ObservationResult['identity'] | null = null
  let generation = 0
  let runtimeValue = '0'
  const capture = async (runId: string, target: ObservationResult['identity']): Promise<ObservationResult> => {
    generation++
    return { source: 'isolated-published', identity: { ...target, viewGeneration: 'worker-generation' },
      coverage: { width: 1, height: 1 }, structure: [`运行值：${runtimeValue}`], diagnostics: [],
      generation, image: await images.put(runId, png, 1, 1), elements: [
        ...(!startsNamed || target.stateId === 'title' ? [
          { handle: `button-${generation}`, tag: 'button', role: 'button', label: '增加', text: '增加', editable: false,
            rect: { x: 0, y: 0, width: 1, height: 1 } },
        ] : []),
        { handle: `input-${generation}`, tag: 'input', role: 'textbox', label: '雨量', text: '', editable: true, value: runtimeValue,
          rect: { x: 0, y: 0, width: 1, height: 1 } },
      ] }
  }
  const observeInteractive = vi.fn(async ({ runId, identity: target }: Parameters<NonNullable<ConstructorParameters<typeof ViewObservationService>[0]['observeInteractive']>>[0]) => {
    const result = await capture(runId, target)
    identity = result.identity
    return result
  })
  const service = new ViewObservationService({ snapshot: async id => registry.get(id).drain(), images,
    captureIsolated: async () => { throw new Error('interactive path must own capture') }, observeInteractive })
  const applied = { dispatch: 'dispatched', application: 'applied', goal: 'achieved', observation: 'complete' } as const
  const click = vi.fn(async (input: Parameters<NonNullable<ObservationServicePort['click']>>[0]) => {
    expect(input.handle).toBe(`button-${generation}`)
    runtimeValue = String(Number(runtimeValue) + 1)
    if (startsNamed) {
      const result = await capture(input.runId, { ...identity!, stateId: 'started' })
      identity = result.identity
      return { ...result, actionReceipt: applied }
    }
    return { ...await capture(input.runId, identity!), actionReceipt: applied }
  })
  const input = vi.fn(async (input: Parameters<NonNullable<ObservationServicePort['input']>>[0]) => {
    expect(input.handle).toBe(`input-${generation}`)
    runtimeValue = input.value
    return { ...await capture(input.runId, identity!), actionReceipt: applied }
  })
  const readResource = vi.fn((input: Parameters<ObservationServicePort['readResource']>[0]) => service.readResource(input))
  const stopRun = vi.fn(async (runId: string) => { identity = null; await service.stopRun(runId) })
  const observations: ObservationServicePort = { observe: request => service.observe(request), actionIdentity: () => identity,
    click, input, readResource, stopRun }
  gateway.configureHostServices({ observations })
  await gateway.beginRun({ runId: 'run', actor: 'agent', documents: [{ documentId: session.documentId,
    writable: readOnly ? [] : [{ kind: 'document' }] }], ...(readOnly ? { fileAccess: { permission: 'read-only' as const } } : {}) })
  const target = await gateway.issueTarget('run', session.documentId, { kind: 'course-surface', surfaceId: 'start' })
  const execute = (name: string, input: unknown) => gateway.executeOrdinary('run', crypto.randomUUID(), { name, input })
  const observe = () => execute('view.observe', { target })
  const check = (handle: string, value?: string) => execute('view.check',
    { steps: [value === undefined ? { action: 'click', target: { handle } } : { action: 'input', target: { handle }, value }] })
  return { host, registry, session, gateway, target, execute, observe, check, click, input, readResource, stopRun, observeInteractive,
    runtimeValue: () => runtimeValue, setIdentity: (next: ObservationResult['identity']) => { identity = next } }
}

function observation(result: ToolResult): ObservationResult {
  expect(result.kind).toBe('read')
  if (result.kind !== 'read') throw new Error(JSON.stringify(result))
  return result.data as ObservationResult
}

const stepFailure = (code: string) => ({ kind: 'read', data: { check: { steps: [{ index: 0, result: { kind: 'error', code } }] } } })

describe('published view actions through the public document gateway', () => {
  it('opens the named author entry for a course and checks its entry button, preserving an explicitly selected state', async () => {
    const f = await fixture(false, true), before = f.session.read()
    const surfaceId = 'start'
    const document = await f.gateway.issueTarget('run', before.documentId, { kind: 'document' })
    const base = await f.gateway.issueTarget('run', before.documentId, { kind: 'course-surface', surfaceId, stateId: null })
    const started = await f.gateway.issueTarget('run', before.documentId, { kind: 'course-surface', surfaceId, stateId: 'started' })
    expect(observation(await f.execute('view.observe', { target: document })).identity.stateId).toBe('title')
    expect(observation(await f.observe()).identity.stateId).toBe('title')
    expect(observation(await f.execute('view.observe', { target: base })).identity.stateId).toBeNull()
    expect(observation(await f.execute('view.observe', { target: started })).identity.stateId).toBe('started')
    expect(await f.execute('view.check', { project: document, path: 'start.html', steps: [
      { action: 'click', target: { label: '增加', role: 'button' }, expect: { locationId: surfaceId, stateId: 'started' } },
    ] })).toMatchObject({ kind: 'read', data: { identity: { locationId: surfaceId, stateId: 'started' },
      check: { status: 'passed', steps: [{ before: { locationId: surfaceId, stateId: 'title' }, expectation: { status: 'matched' } }] } } })
    expect(f.click).toHaveBeenCalledOnce()
    expect(f.session.read()).toEqual(before)
  })

  it('advertises actions, observes the canonical page, forwards each PNG, and leaves the author model unchanged', async () => {
    const f = await fixture()
    const names = f.gateway.ordinaryTools().map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['view.observe', 'view.check']))
    expect(names.filter(name => /^(html|view)\.(click|input)$/.test(name))).toEqual([])
    expect(await f.execute('view.click', { handle: 'retired' })).toMatchObject({ kind: 'error' })
    const before = structuredClone(f.session.read())
    const seen = observation(await f.observe())
    expect(seen.identity).toMatchObject({ documentId: before.documentId, epoch: before.epoch,
      revision: before.revision, locationId: f.observeInteractive.mock.calls[0][0].identity.locationId,
      viewGeneration: 'worker-generation' })
    const clicked = await f.check(seen.elements![0].handle)
    const afterClick = observation(clicked)
    expect(afterClick.structure).toEqual(['运行值：1'])
    const entered = await f.check(afterClick.elements![1].handle, '35')
    expect(observation(entered).elements![1].value).toBe('35')
    expect(f.runtimeValue()).toBe('35')
    expect(f.click).toHaveBeenCalledTimes(1)
    expect(f.input).toHaveBeenCalledTimes(1)
    expect(f.click.mock.calls[0][0]).toMatchObject({ runId: 'run', operationId: expect.any(String) })
    for (const result of [clicked, entered]) {
      const name = 'view.check'
      const data = observation(result)
      expect(result).toMatchObject({ images: [{ source: 'observation', resourceId: data.image.resourceId, mimeType: 'image/png' }] })
      const prepared = await f.gateway.prepareResultImages('run', result)
      expect(prepared).toHaveLength(1)
      expect(prepared[0]).toMatchObject({ mimeType: 'image/png', source: `observation:run:${data.image.resourceId}` })
      expect(prepared[0].bytes).toEqual(png)
      expect(f.readResource).toHaveBeenLastCalledWith({ runId: 'run', resourceId: data.image.resourceId })
      const message = observationModelMessage({ toolCallId: `call-${name}`, toolName: name,
        target: f.target, observation: data, bytes: prepared[0].bytes })
      expect(message).toMatchObject({ role: 'user', content: [
        { type: 'text', text: expect.stringContaining(`工具 ${name} 的真实画面`) },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` } },
      ] })
    }
    const after = f.session.read()
    expect(after.model).toEqual(before.model)
    expect({ revision: after.revision, dirty: after.dirty, undoDepth: after.undoDepth, redoDepth: after.redoDepth })
      .toEqual({ revision: before.revision, dirty: before.dirty, undoDepth: before.undoDepth, redoDepth: before.redoDepth })
  })

  it('refuses actions before an observation without invoking the runtime', async () => {
    const f = await fixture()
    expect(await f.check('guessed-button')).toMatchObject(stepFailure('observation-required'))
    expect(await f.check('guessed-input', '35')).toMatchObject(stepFailure('observation-required'))
    expect(f.click).not.toHaveBeenCalled()
    expect(f.input).not.toHaveBeenCalled()
  })

  it('checks the Registry revision before dispatching an observed action', async () => {
    const f = await fixture(), seen = observation(await f.observe()), snapshot = f.session.read()
    const editable = createGlxProjectSession(f.session, { actor: 'human' })
    const draft = editable.snapshot()
    draft.files['start.html'] = '<p>人工改字</p>'
    await editable.commit(draft, snapshot.revision)
    expect(f.session.read().revision).toBe(snapshot.revision + 1)
    expect(await f.check(seen.elements![0].handle)).toMatchObject(stepFailure('observation-stale'))
    expect(f.click).not.toHaveBeenCalled()
  })

  it('checks the frozen document grant even if a runtime supplies another document identity', async () => {
    const f = await fixture(), seen = observation(await f.observe())
    const other = await f.host.createGlx(glxObservationFixture('other').snapshot.model)
    f.setIdentity({ ...seen.identity, documentId: other.documentId, epoch: other.epoch })
    expect(await f.check(seen.elements![0].handle)).toMatchObject(stepFailure('not-authorized'))
    expect(f.click).not.toHaveBeenCalled()
  })

  it('allows observation but refuses both runtime actions in a readonly task', async () => {
    const f = await fixture(true), seen = observation(await f.observe())
    expect(await f.check(seen.elements![0].handle)).toMatchObject(stepFailure('not-authorized'))
    expect(await f.check(seen.elements![1].handle, '35')).toMatchObject(stepFailure('not-authorized'))
    expect(f.click).not.toHaveBeenCalled()
    expect(f.input).not.toHaveBeenCalled()
  })

  it('does not accept a worker capture of another canonical page', async () => {
    const f = await fixture()
    f.observeInteractive.mockImplementationOnce(async ({ runId, identity }) => ({ source: 'isolated-published',
      identity: { ...identity, locationId: 'wrong-page', viewGeneration: 'worker-generation' },
      coverage: { width: 1, height: 1 }, structure: [], diagnostics: [],
      image: { resourceId: `unused-${runId}`, mimeType: 'image/png', width: 1, height: 1, byteLength: png.byteLength } }))
    expect(await f.observe()).toMatchObject({ kind: 'error', code: 'observation-failed', message: expect.stringContaining('请求目标不符') })
    expect(f.click).not.toHaveBeenCalled()
  })

  it('stops the observation session and rejects later public actions', async () => {
    const f = await fixture(), seen = observation(await f.observe())
    await f.gateway.stop('run')
    expect(f.stopRun).toHaveBeenCalledOnce()
    expect(await f.check(seen.elements![0].handle)).toMatchObject({ kind: 'error', code: 'run-stopped' })
    expect(f.click).not.toHaveBeenCalled()
  })
})

const tool = (name: string, result: ToolResult, index: number): ExecutionToolRecord => ({ callId: `call-${index}`,
  providerCallId: `provider-${index}`, requestId: 'request', call: { name, input: { handle: 'observed-control' } }, state: 'returned', result })
const run = (...tools: ExecutionToolRecord[]): ExecutionRunRecord => ({ schemaVersion: 1, runId: 'run', version: 1,
  status: 'running', createdAt: 1, updatedAt: 1, input: { conversationId: 'conversation', taskId: 'task', instruction: '操作当前页',
    selection: {} as ExecutionRunRecord['input']['selection'], documents: [] }, messages: [], initialMessageCount: 0, requests: [], tools })
const pixels = (locationId: string): ToolResult => ({ kind: 'read', data: {
  identity: { documentId: 'course', locationId }, image: { resourceId: `pixels-${locationId}` },
} })

it('keeps a required action image failure unfinished and never settles an unknown action with a later screenshot', () => {
  const failed = { ...tool('view.input', pixels('one'), 0), observationFailure: { message: 'PNG unreadable' } }
  expect(hasUnresolvedToolFailure(run(failed))).toBe(true)
  expect(executionExitDecision(run(failed))).toMatchObject({ status: 'continue' })
  expect(hasUnresolvedToolFailure(run(failed, tool('view.observe', pixels('two'), 1)))).toBe(true)
  expect(hasUnresolvedToolFailure(run(failed, tool('view.observe', pixels('one'), 1)))).toBe(false)
  const unknown = tool('view.click', { kind: 'error', code: 'html-action-outcome-unknown', message: '运行结果未知，不应重放' }, 2)
  expect(hasUnresolvedToolFailure(run(unknown, tool('view.observe', pixels('one'), 3)))).toBe(true)
  expect(executionExitDecision(run(unknown, tool('view.observe', pixels('one'), 3)))).toMatchObject({ status: 'continue' })
})

it('settles a legacy HTML image failure through view.observe only with the matching preview version and pixels', () => {
  const identity = { documentId: 'html', epoch: 'a', revision: 2 }
  const frame = (revision: number): ToolResult => ({ kind: 'read', data: { identity: { ...identity, revision }, image: { resourceId: 'png' } } })
  const failed = { ...tool('html.observe', frame(2), 0), observationFailure: { message: 'PNG unavailable' } }
  const errors = tool('view.observe', { kind: 'read', data: { identity, errors: [] } }, 1)
  expect(hasUnresolvedToolFailure(run(failed, errors))).toBe(true)
  expect(hasUnresolvedToolFailure(run(failed, tool('view.observe', frame(3), 1)))).toBe(true)
  expect(hasUnresolvedToolFailure(run(failed, tool('view.observe', frame(2), 1)))).toBe(false)
})

it('does not call known current runtime failures complete, and requires same-target runtime recovery facts', () => {
  const observed = (locationId: string, issues: boolean): ToolResult => ({ kind: 'read', data: {
    identity: { documentId: 'course', epoch: 'epoch', revision: 2, locationId }, image: { resourceId: 'real-image' },
    runtimeDiagnostics: issues ? [{ runScopeId: 'view', instanceId: 'quiz', inputId: 2, appliedInputId: 1,
      generation: 1, status: 'failed', issues: [{ phase: 'update', impact: 'instance', inputId: 2, message: 'invalid options' }] }] : [],
  } })
  const failed = tool('view.observe', observed('one', true), 0)
  expect(executionExitDecision(run(failed)).remaining).toEqual(expect.arrayContaining([expect.objectContaining({ name: '组件运行', status: 'unverified' })]))
  expect(executionExitDecision(run(failed, tool('view.observe', observed('two', false), 1))).remaining).toHaveLength(1)
  expect(executionExitDecision(run(failed, tool('view.observe', pixels('one'), 1))).remaining).toHaveLength(1)
  expect(executionExitDecision(run(failed, tool('view.observe', observed('one', false), 1))).remaining).toHaveLength(0)
  const optional = { ...failed, call: { ...failed.call, input: { purpose: 'diagnostic' } } }
  expect(executionExitDecision(run(optional))).toMatchObject({ remaining: [], warnings: [expect.objectContaining({ name: '组件运行' })] })
})
