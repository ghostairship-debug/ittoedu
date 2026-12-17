import { afterEach, expect, it, vi } from 'vitest'
import { ComponentRuntimeHost, type ComponentRuntimeRequest } from '../../src/player/components/runtime/ComponentRuntimeHost'
import { ComponentPlatformRuntime } from '../../src/player/components/ComponentPlatformRuntime'
import type { ComponentRuntimeContext, ComponentRuntimeImplementation, CourseProjectV10 } from '../../src/shared/contracts/component-platform'

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })
const ports = () => ({ target: () => null, events: { emit() {}, subscribe: () => () => {} },
  state: { get: () => undefined, set() {}, subscribe: () => () => {} } })
const request = (root: HTMLElement, value = 'good', source = 'old'): ComponentRuntimeRequest => ({ runScopeId: 'input-observation', root,
  instance: { id: 'example', definitionId: 'example', data: { value } },
  definition: { id: 'example', role: 'content', implementation: { kind: 'source', language: 'javascript', source } } })

it('orders a quick Undo after an in-flight Web text acknowledgement', async () => {
  const root = document.createElement('div')
  const title = (html: string) => ({ ...request(root), instance: { ...request(root).instance, data: { html } } })
  let start!: () => void, acknowledge!: () => void
  const started = new Promise<void>(done => { start = done }), ready = new Promise<void>(done => { acknowledge = done })
  const applied: string[] = []
  const host = new ComponentRuntimeHost({ ports, resolveImplementation: () => ({
    document: 'web' as const, mount: () => ({
      async tryUpdateAuthorText(instance: ComponentRuntimeRequest['instance']) {
        start()
        await ready
        applied.push((instance.data as { html: string }).html)
        return true
      },
      update() {}, dispose() {},
    }),
  }) })
  try {
    const initial = await host.sync(title('A'))
    const edit = host.sync(title('B'))
    await started
    const undo = host.sync(title('A'))
    acknowledge()
    await Promise.all([edit, undo])
    expect(applied).toEqual(['B', 'A'])
    expect(host.capabilities('input-observation', 'example')).toMatchObject({
      generation: initial!.scope.generation, html: 'A', projection: { status: 'applied' },
    })
  } finally { acknowledge(); await host.disposeScope('input-observation') }
})

it('reports new preparation failure without claiming the retained ready generation applied that input', async () => {
  const root = document.createElement('div'); document.body.append(root)
  const host = new ComponentRuntimeHost({ ports, resolveImplementation: implementation => {
    if (implementation.kind === 'source' && implementation.source === 'bad') throw new Error('source load failed')
    return { mount(context) { context.root!.textContent = 'healthy previous'; return { update() {}, dispose() {} } } }
  } })
  try {
    await host.sync(request(root))
    const previous = host.capabilities('input-observation', 'example')
    await expect(host.sync(request(root, 'good', 'bad'))).rejects.toThrow('source load failed')
    const failed = host.capabilities('input-observation', 'example')
    expect(failed).toMatchObject({ status: 'ready', generation: previous.generation, projection: {
      status: 'failed', appliedInputId: previous.projection!.inputId, issues: [{ phase: 'prepare', message: 'source load failed' }],
    } })
    expect(failed.projection!.inputId).not.toBe(failed.projection!.appliedInputId)
    expect(root.textContent).toBe('healthy previous')
    await host.sync(request(root, 'good', 'fixed'))
    expect(host.capabilities('input-observation', 'example').projection).toMatchObject({ status: 'applied', issues: [] })
  } finally { await host.disposeScope('input-observation') }
})

it('reapplies original data after a partially failed update, in the same generation', async () => {
  const root = document.createElement('div'); document.body.append(root)
  const update = vi.fn((context: ComponentRuntimeContext, next: ComponentRuntimeRequest['instance']) => {
    context.root!.textContent = String((next.data as { value: string }).value)
    if ((next.data as { value: string }).value === 'bad') throw new Error('options must be an array')
  })
  const mount = vi.fn((context: ComponentRuntimeContext) => { context.root!.textContent = 'good'; return { update: (next: typeof context.instance) => update(context, next), dispose() {} } })
  const host = new ComponentRuntimeHost({ ports, resolveImplementation: () => ({ mount }) })
  try {
    const original = request(root); await host.sync(original)
    const generation = host.capabilities('input-observation', 'example').generation
    await expect(host.sync(request(root, 'bad'))).rejects.toThrow('options must be an array')
    expect(root.textContent).toBe('bad')
    expect(host.projection('input-observation', 'example')).toMatchObject({ status: 'failed', issues: [{ phase: 'update' }] })
    await host.sync(original)
    expect(root.textContent).toBe('good'); expect(mount).toHaveBeenCalledTimes(1); expect(update).toHaveBeenCalledTimes(2)
    expect(host.capabilities('input-observation', 'example')).toMatchObject({ generation, projection: { status: 'applied', issues: [] } })
  } finally { await host.disposeScope('input-observation') }
})

it('reports target-refresh failure and retries the original input without remounting', async () => {
  const root = document.createElement('div'); document.body.append(root)
  let broken = true
  const update = vi.fn(() => { root.textContent = broken ? 'partial' : 'rebound'; if (broken) throw new Error('target binding unavailable') })
  const mount = vi.fn(() => ({ update, dispose() {} }))
  const host = new ComponentRuntimeHost({ ports, resolveImplementation: () => ({ mount }) })
  try {
    const original = request(root); await host.sync(original)
    const before = host.projection('input-observation', 'example')!
    await expect(host.refreshTargets('input-observation', 'example')).rejects.toThrow('target binding unavailable')
    expect(host.projection('input-observation', 'example')).toMatchObject({ inputId: before.inputId,
      status: 'failed', issues: [{ phase: 'update', inputId: before.inputId, message: 'target binding unavailable' }] })
    broken = false
    await host.sync(original)
    expect(root.textContent).toBe('rebound'); expect(mount).toHaveBeenCalledTimes(1); expect(update).toHaveBeenCalledTimes(2)
    expect(host.projection('input-observation', 'example')).toMatchObject({ generation: before.generation, status: 'applied', issues: [] })
  } finally { await host.disposeScope('input-observation') }
})

it('keeps the failing asynchronous input identity and lets the next queued input recover', async () => {
  const root = document.createElement('div'); document.body.append(root)
  let release!: () => void, started!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), begin = new Promise<void>(resolve => { started = resolve })
  const reportError = vi.fn()
  const host = new ComponentRuntimeHost({ ports, reportError, resolveImplementation: () => ({ mount(context) {
    return { async update(next) { if ((next.data as { value: string }).value === 'bad') { started(); await gate; throw new Error('late bad update') }
      context.root!.textContent = String((next.data as { value: string }).value) }, dispose() {} }
  } }) })
  try {
    await host.sync(request(root))
    const failing = host.sync(request(root, 'bad')), failure = expect(failing).rejects.toThrow('late bad update')
    await begin
    const failedInput = host.projection('input-observation', 'example')!.inputId
    const correcting = host.sync(request(root, 'corrected')), newestInput = host.projection('input-observation', 'example')!.inputId
    release(); await failure; await correcting
    expect(failedInput).not.toBe(newestInput)
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), 'update', 'input-observation', 'example', expect.objectContaining({ inputId: failedInput }))
    expect(host.projection('input-observation', 'example')).toMatchObject({ inputId: newestInput, status: 'applied', issues: [] })
    expect(root.textContent).toBe('corrected')
  } finally { await host.disposeScope('input-observation') }
})

it('shows a local failure badge and leaves healthy siblings usable; ordinary notes remain notes', async () => {
  const value: CourseProjectV10 = { schemaVersion: 11, id: 'diagnostics', title: 'Diagnostics', revision: 0,
    rootIds: ['broken', 'healthy'], global: { underlay: [], overlay: [] }, assets: {},
    definitions: { probe: { id: 'probe', role: 'content', implementation: { kind: 'builtin', key: 'probe' } } },
    instances: { broken: { id: 'broken', definitionId: 'probe', data: {} }, healthy: { id: 'healthy', definitionId: 'probe', data: {} } } }
  let healthy!: ComponentRuntimeContext
  const implementation: ComponentRuntimeImplementation = { mount(context) {
    if (context.instance.id === 'broken') throw new Error('broken mount')
    healthy = context
    const button = document.createElement('button'); button.textContent = 'healthy'
    button.onclick = () => { button.textContent = 'clicked' }; context.root!.append(button)
    return { update() {}, dispose() {} }
  } }
  const world = new ComponentPlatformRuntime('visible-diagnostics', { builtins: new Map([['probe', implementation]]) })
  const a = document.createElement('div'), b = document.createElement('div'); document.body.append(a, b)
  world.bind('broken', a); world.bind('healthy', b)
  try {
    await world.sync(value, { assets: {}, components: {} })
    expect(a.querySelector('[data-component-runtime-diagnostic]')?.textContent).toContain('broken mount')
    b.querySelector('button')!.click(); expect(b.textContent).toContain('clicked')
    healthy.scope.events.emit('component.diagnostic', { message: 'compatibility note' })
    expect(b.querySelector('[data-component-runtime-diagnostic]')).toBeNull()
    healthy.scope.events.emit('component.diagnostic', { severity: 'error', message: 'local event failed' })
    expect(b.querySelector('[data-component-runtime-diagnostic]')?.textContent).toContain('输入归属未确认')
    expect(world.runtimeDiagnostics()).toEqual(expect.arrayContaining([expect.objectContaining({ instanceId: 'healthy', status: 'partial' })]))
    b.querySelector('button')!.click(); expect(b.textContent).toContain('clicked')
  } finally { await world.dispose() }
})
