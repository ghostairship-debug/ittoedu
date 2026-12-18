import { expect, it, vi } from 'vitest'
import { compileCoursePlayback } from '../../src/core/publish/componentPlatform/compileCoursePlayback'
import { mountCompiledCourse } from '../../src/player/componentPlatform/compiledPlayer'
import { resolveWebResourceBindings } from '../../src/components/web/resources'
import { webRuntimeResourceAddress } from '../../src/components/web/resourceUrlLease'
import type { PublishedCourseV4 } from '../../src/shared/contracts/component-platform/published'

vi.mock('../../src/components/web/resources', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/components/web/resources')>()
  return { ...original, resolveWebResourceBindings: vi.fn(original.resolveWebResourceBindings) }
})
const mountedKinds = vi.hoisted(() => vi.fn())
// Browser lifecycle is covered by the native-iframe test. This fixture observes
// the actual compiled data adapter independently of iframe/animation timing.
vi.mock('../../src/player/components/runtime/SandboxComponentRuntime', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/player/components/runtime/SandboxComponentRuntime')>()
  return { ...original, preparePublishedNativeComponent: async (_artifact: unknown, _signal: unknown,
    snapshots: import('../../src/player/components/runtime/SandboxComponentRuntime').SandboxRuntimeSnapshots) => ({
    isWebDocument: () => true,
    implementation: { async mount(context: import('../../src/shared/contracts/component-platform').ComponentRuntimeContext) {
      mountedKinds(snapshots.nativeDocument)
      await snapshots.instance?.(context.instance)
      return { async update(instance: import('../../src/shared/contracts/component-platform').ComponentInstance) { await snapshots.instance?.(instance) }, dispose() {} }
    } },
  }) }
})

it.each(['document', 'fragment'])('preserves native %s syntax through compiled references and refreshes state/author bindings', async kind => {
  mountedKinds.mockClear()
  const source = (label: string) => `${kind === 'document' ? '<!doctype html>' : ''}<script>const worker=new Worker('./worker.js')</script><p>${label}</p><img src="cw-resource:picture"><button onclick="this.textContent='Clicked'">Apply</button>`
  const payload: PublishedCourseV4 = { schemaVersion: 4, id: 'native-projection-reuse', title: 'Native projection reuse',
    rootIds: ['page'], entry: { rootInstanceId: 'page' }, global: { underlay: [], overlay: [] },
    definitions: { page: { id: 'page', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.container.slide' } },
      web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } },
    instances: { page: { id: 'page', definitionId: 'page', data: {}, childIds: ['program'], container: { kind: 'slide', designSize: { width: 800, height: 600 },
      presentation: { initialStateId: 'base', states: [{ id: 'base', title: 'Base', overrides: {} },
        { id: 'detail', title: 'Detail', overrides: { program: { data: { html: source('Detail'), resourceBindings: { 'cw-resource:picture': 'first' } } } } }] } } },
      program: { id: 'program', definitionId: 'web', data: { html: source('Base'), resourceBindings: { 'cw-resource:picture': 'first' } },
        frame: { width: 400, height: 300, transform: [1, 0, 0, 1, 0, 0] } } },
    assets: { first: { id: 'first', mimeType: 'image/png', url: 'data:image/png;base64,AQ==' }, second: { id: 'second', mimeType: 'image/png', url: 'data:image/png;base64,Ag==' } } }
  const artifact = await compileCoursePlayback(payload, { document, renderBuiltin: async () => '' })
  expect(artifact.webPrograms.program.every(entry => entry.program.nativeData)).toBe(true)
  // A behavior reads the formal target while the first native resource owner
  // is still preparing. Its cached unavailable binding must not survive that
  // owner's actual byte publication.
  delete artifact.course.assets.first.url
  artifact.course.definitions.reader = { id: 'reader', role: 'behavior', implementation: { kind: 'builtin', key: 'probe.reader' } }
  artifact.course.instances.reader = { id: 'reader', definitionId: 'reader', data: {} }
  artifact.course.instances.page.childIds!.push('reader')
  artifact.builtinFactories['probe.reader'] = 'function(){return {default:{mount({scope}){scope.state.set("before-native-resources",scope.target({kind:"instance",instanceId:"program"}).read().html);return {update(){},dispose(){}}}}}}'
  const root = document.createElement('main'); document.body.append(root)
  const create = vi.fn(() => `blob:native-projection/${create.mock.calls.length}`)
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: vi.fn() }))
  const projection = vi.mocked(resolveWebResourceBindings); projection.mockClear()
  let player: Awaited<ReturnType<typeof mountCompiledCourse>> | undefined
  try {
    const prepareAssetBytes = vi.fn(async () => { await new Promise<void>(done => setTimeout(done, 0)); return { first: new Uint8Array([1]) } })
    player = await mountCompiledCourse(artifact, root, { keyboardNavigation: false, prepareAssetBytes })
    expect(mountedKinds).toHaveBeenCalledWith(kind)
    const current = () => player!.runtime.targetSnapshots().find(value => value.reference.kind === 'instance' && value.instanceId === 'program')!.value as { html: string; resourceBindings: Record<string, string> }
    const calls = () => projection.mock.calls.filter(([instance]) => instance.id === 'program').length
    expect(current().html).toContain('Base')
    expect(player.runtime.getState('before-native-resources')).toContain('src="cw-resource:picture"')
    expect(current().html).toContain(webRuntimeResourceAddress('first'))
    expect(prepareAssetBytes).toHaveBeenCalledOnce()
    const initial = calls()
    expect(initial).toBeGreaterThan(0)
    await player.update()
    current(); current()
    expect(calls()).toBe(initial)

    artifact.course.instances.program = { ...artifact.course.instances.program, authoring: { resourceBindings: { 'cw-resource:picture': 'second' } } }
    await player.update()
    expect(current().resourceBindings['cw-resource:picture']).toBe('second')
    expect(current().html).toContain(webRuntimeResourceAddress('second'))
    const authorChanged = calls()
    expect(authorChanged).toBeGreaterThan(initial)
    await player.update(); current()
    expect(calls()).toBe(authorChanged)

    expect(await player.go('page', 'detail')).toBe(true)
    expect(current().html).toContain('Detail')
    expect(current().html).toContain(webRuntimeResourceAddress('second'))
    expect(calls()).toBeGreaterThan(authorChanged)
  } finally { await player?.dispose(); root.remove(); vi.unstubAllGlobals() }
})
