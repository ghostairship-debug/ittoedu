import { afterEach, expect, it, vi } from 'vitest'
import { installCourseNavigationReady, type WebCourseNavigation } from '../../src/components/web/courseNavigation'
import { createNavigationControlBinder } from '../../src/player/behaviors/navigation/bindNavigationControl'
import { missingNavigationControls, navigationCoverage } from '../../src/player/behaviors/navigation/navigationControls'
import { createComponentFragmentProjection } from '../../src/player/componentPlatform/fragments'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { pagePlaybackChecks } from '../../src/core/projectFiles/componentPlatform/pagePlaybackChecks'
import type { TeacherControllerAction, TeacherControllerSnapshot } from '../../src/shared/contracts/component-platform'

const snapshot = (): TeacherControllerSnapshot => ({ locationId: 'b', interactive: true,
  scenes: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', targets: [
    { id: 'one', name: 'One', kind: 'state', action: { type: 'scene.go', sceneId: 'b', targetStateId: 'one' } },
    { id: 'two', name: 'Two', kind: 'state', action: { type: 'scene.go', sceneId: 'b', targetStateId: 'two' } },
  ] }, { id: 'c', name: 'C' }],
  progress: { sceneIndex: 1, sceneCount: 3, stepIndex: 1, stepCount: 3, sceneName: 'B', stepName: 'One' },
  zoom: 1, muted: false, fullscreen: false })
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

it('identifies an authored entry and return as page navigation in a deck without reveals', () => {
  const project = createBlankCourseProjectV10()
  const entry = project.rootIds[0]!
  project.rootIds.push('second')
  project.instances.second = { ...project.instances[entry]!, id: 'second', childIds: ['back'] }
  project.instances[entry]!.childIds = ['open']
  project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
  project.instances.open = { id: 'open', definitionId: 'web', data: { html: '<button data-guoling-nav="step.next">开始</button>' } }
  project.instances.back = { id: 'back', definitionId: 'web', data: { html: '<button data-guoling-nav="step.previous">返回</button>' } }
  const targets = [{ surfaceId: entry, path: 'pages/cover.json' }]
  expect(pagePlaybackChecks(project, targets).reveal).toMatchObject({ mode: 'entry', available: true, input: { steps: [
    { target: { label: '开始', role: 'button' }, expect: { locationId: 'second' } },
    { target: { label: '返回', role: 'button' }, expect: { locationId: entry } },
  ] } })
  project.instances.back!.data = { html: '<a href="#first">返回</a>' }
  const forward = pagePlaybackChecks(project, targets).reveal
  expect(forward.available && forward.input.steps).toHaveLength(1)
})

it('recognizes authored page arrows without imposing a page-internal step sequence or an extra directory', () => {
  expect(navigationCoverage(snapshot(), { actions: [{ type: 'scene.previous' }, { type: 'scene.next' }] }))
    .toMatchObject({ previous: true, next: true, needsDirectory: false })
  expect(navigationCoverage(snapshot(), { actions: [{ type: 'scene.next', containerId: 'unrelated' }] }).next).toBe(false)
  expect(navigationCoverage(snapshot(), { actions: [{ type: 'scene.go', sceneId: 'missing' }] }).next).toBe(false)
})

it('checks directed links against lesson order and still supplements a missing or dead destination', () => {
  const state = snapshot()
  state.scenes = ['a', 'c', 'b'].map(id => ({ id, name: id }))
  state.locationId = 'c'
  state.progress = { ...state.progress!, stepIndex: 0, stepCount: 1 }
  const go = (sceneId: string) => ({ type: 'scene.go' as const, sceneId })
  const review = { actions: [go('b'), { type: 'course.restart' } as const] }
  expect(missingNavigationControls(state, review)).toEqual(['previous'])
  state.lessonOrder = ['a', 'b', 'c']
  expect(missingNavigationControls(state, review)).toEqual([])
  expect(missingNavigationControls(state, { actions: [go('a')] })).toContain('previous')

  state.locationId = 'b'
  state.progress.sceneIndex = 2
  expect(missingNavigationControls(state, { actions: [go('a'), go('c')] })).toEqual([])
  expect(missingNavigationControls(state, { actions: [go('a'), { type: 'step.next' }] })).toEqual([])
  expect(missingNavigationControls(state, { actions: [go('a'), { type: 'scene.next' }] })).toEqual(['next'])
  expect(missingNavigationControls(state, { actions: [go('a'), go('deleted')], modalActions: [go('deleted')] })).toEqual(['next'])
})

it('binds only explicitly declared HTML navigation buttons and releases the previous binding when markup changes', async () => {
  const root = document.createElement('main')
  root.innerHTML = '<button data-guoling-nav="step.next">继续</button><button>继续</button>' +
    '<button data-guoling-nav="unrecognized">其他</button><div data-guoling-nav="step.next">普通正文</div>'
  document.body.append(root)
  const execute = vi.fn(async () => true)
  const binder = createNavigationControlBinder({ root, live: () => true, read: snapshot, canExecute: () => true, execute,
    report: () => {}, remove: () => {} })
  const projection = createComponentFragmentProjection(root, () => 0, () => false, binder.bind)
  const next = root.querySelector('button')!
  try {
    root.querySelectorAll<HTMLElement>('button, div').forEach(element => element.click())
    expect(execute.mock.calls).toEqual([[{ type: 'step.next' }]])
    next.dataset.guolingNav = 'step.previous'
    await Promise.resolve()
    next.click()
    expect(execute.mock.calls).toEqual([[{ type: 'step.next' }], [{ type: 'step.previous' }]])
  } finally { projection.dispose(); next.click(); binder.dispose() }
  expect(execute).toHaveBeenCalledTimes(2)
})

it('the parser-time HTML navigation proxy preserves real bindings, shadow ownership and teardown', async () => {
  const root = document.createElement('main'), host = document.createElement('section')
  root.append(host); document.body.append(root)
  const shadow = host.attachShadow({ mode: 'open' }), button = document.createElement('button')
  button.textContent = 'Continue'; shadow.append(button)
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 } as DOMRect)
  const actions = new Map<number, { action: TeacherControllerAction; visible: boolean }>(), execute = vi.fn(async () => true)
  const binder = createNavigationControlBinder({ root, live: () => true, read: snapshot, canExecute: () => true, execute,
    report: (id, action, visible) => { actions.set(id, { action, visible }) }, remove: id => { actions.delete(id) } })
  const bridge = installCourseNavigationReady()
  const ready = (window as unknown as { courseNavigationReady: Promise<WebCourseNavigation> }).courseNavigationReady
  try {
    bridge.connect({ read: snapshot, readLocation: () => 'b', subscribe: () => () => {}, canExecute: () => true, execute,
      bindControl: binder.bind })
    const navigation = await ready
    const unbind = navigation.bindControl!(button, { type: 'scene.next' })
    expect([...actions.values()]).toEqual([{ action: { type: 'scene.next' }, visible: true }])
    button.click(); await Promise.resolve()
    expect(execute).toHaveBeenCalledExactlyOnceWith({ type: 'scene.next' })
    unbind(); expect(actions.size).toBe(0)
    button.click(); expect(execute).toHaveBeenCalledOnce()
    expect(() => navigation.bindControl!(document.createElement('button'), { type: 'scene.next' })).toThrow('当前组件内容')
  } finally { bridge.dispose(); binder.dispose() }
})
