import { expect, it, vi } from 'vitest'
import { createTestPublishedFromLegacy } from '../helpers/glxWorkFixture'

type OutputTarget = { surfaceId: string; instanceId?: string; spatialFrameId?: string; staticExport?: true }
const observed = vi.hoisted(() => ({ order: [] as string[], mounts: vi.fn(), prepare: vi.fn(async (_input: OutputTarget) => ({ x: 0, y: 0, width: 320, height: 180 })) }))
vi.mock('../../src/shared/fonts/installBundledFontFaces', () => ({ installBundledFontFaces: vi.fn() }))
vi.mock('../../src/shared/fonts/installedBundledFontFaceCss', () => ({ installedBundledFontFaceCss: () => '' }))
vi.mock('../../src/player/componentPlatform/outputCapture', () => ({ prepareComponentOutputRegion: observed.prepare }))
vi.mock('../../src/player/componentPlatform/publishedPlayer', () => ({
  mountPublishedCourseV3: observed.mounts.mockImplementation(async (_payload, _root, options) => {
    const location = options.initialSurfaceId
    observed.order.push(`mount:${location}`)
    return { navigation: { read: () => ({ locationId: location, interactive: false }), readControls: () => ({ actions: [] }), currentStateId: () => options.initialStateId },
      runtime: { runtimeDiagnostics: () => [] },
      dispose: async () => { observed.order.push(`dispose:${location}`) } }
  }),
}))
import { renderObservationSnapshot, type ObservationWorkerResult } from '../../src/renderer/authoring/generation/observationWorker'
import type { TeacherControllerAction } from '../../src/shared/contracts/component-platform/teacherController'

it('disposes the previous noninteractive Player before remounting each requested output target', async () => {
  const published = createTestPublishedFromLegacy({ schemaVersion: 3, id: 'reset-course', title: 'Reset', definitions: {}, instances: {}, assets: {},
    surfaces: [{ id: 'first', kind: 'slide', title: 'First', childIds: [], designSize: { width: 320, height: 180 } },
      { id: 'second', kind: 'spatial', title: 'Second', childIds: [], designSize: { width: 640, height: 360 } }], global: { underlay: [], overlay: [] } })
  await renderObservationSnapshot({ published, locationId: 'first', instanceId: 'local-object', staticExport: true })
  const oldRoot = document.getElementById('observation-root')!
  oldRoot.append(document.createElement('aside'))
  await renderObservationSnapshot({ published, locationId: 'second', stateId: 'named-state', spatialFrameId: 'camera', staticExport: true })
  expect(observed.order).toEqual(['mount:first', 'dispose:first', 'mount:second'])
  expect(oldRoot.isConnected).toBe(false)
  expect(document.getElementById('observation-root')!.style.width).toBe('640px')
  expect(observed.mounts.mock.calls.map(([, , options]) => [options.initialSurfaceId, options.initialStateId, options.capture])).toEqual([
    ['first', null, true], ['second', 'named-state', true],
  ])
  expect(observed.prepare.mock.calls.map(([input]) => [input.surfaceId, input.instanceId, input.spatialFrameId, input.staticExport])).toEqual([
    ['first', 'local-object', undefined, true], ['second', undefined, 'camera', true],
  ])
})

it('reports current mounted author-navigation gaps and clears them after real binding facts change', async () => {
  const published = createTestPublishedFromLegacy({ schemaVersion: 3, id: 'navigation-course', title: 'Navigation', definitions: {}, instances: {}, assets: {},
    surfaces: [{ id: 'first', kind: 'slide', title: 'First', childIds: [] }, { id: 'second', kind: 'slide', title: 'Second', childIds: [] }],
    global: { underlay: [], overlay: [] } })
  let actions: TeacherControllerAction[] = []
  let locationId = 'first'
  observed.mounts.mockImplementationOnce(async () => ({
    navigation: { read: () => ({ locationId, interactive: true, scenes: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }],
      progress: { sceneIndex: locationId === 'first' ? 0 : 1, sceneCount: 2, sceneName: locationId, stepIndex: 0, stepCount: 1, stepName: '' } }),
      readControls: () => ({ actions }), currentStateId: () => null },
    runtime: { runtimeDiagnostics: () => [], readPresenterCommands: () => [] }, waitForCaptureReady: async () => {}, dispose: async () => {},
  }))
  const before = await renderObservationSnapshot({ published, locationId: 'first', interactive: true })
  expect(before.navigation?.hostFallback.supplements).toEqual(['next', 'directory'])
  expect(before.diagnostics[0]).toContain('宿主补充入口：next、directory')
  expect(before.diagnostics[0]).toContain('不是作品必备按钮清单')
  expect(before.diagnostics[0]).toContain('window.courseNavigationReady.then(nav =>')
  expect(before.diagnostics[0]).toContain('nav.bindControl(element, action)')
  expect(before.diagnostics[0]).toContain('context.teacherController.bindControl(element, action)')
  expect(before.diagnostics[0]).toContain('file.read({source:"skill",sourceId:"orchestrate-courseware",path:"references/teacher-controller.md"})')
  const read = Reflect.get(window, '__COURSEWARE_OBSERVATION_READ__') as () => Promise<ObservationWorkerResult>
  // A visible conditional/disabled control still registers its legitimate action.
  actions = [{ type: 'scene.next' }]
  const bound = await read()
  expect(bound.navigation?.formalBindings).toEqual(actions)
  expect(bound.navigation?.hostFallback.supplements).toEqual([])
  expect(bound.diagnostics).toEqual([])
  actions = []
  locationId = 'second'
  const second = await read()
  expect(second.locationId).toBe('second')
  expect(second.diagnostics).toEqual([expect.stringContaining('宿主补充入口：previous、directory')])
  actions = [{ type: 'scene.previous' }]
  expect((await read()).diagnostics).toEqual([])
  actions = []
  published.playback = { controls: 'none', keyboardNavigation: false, presenter: { enabled: true, strategy: 'scene-navigation', additionalBindings: [] },
    hostNavigation: 'intentionally-hidden' }
  expect((await read()).diagnostics).toEqual([])
})
