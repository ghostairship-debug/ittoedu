import { expect, it } from 'vitest'
import { createTextData } from '../../src/components/text'
import { frameCorners } from '../../src/core/components/geometry'
import { prepareCourseGroup } from '../../src/core/course/courseGroupEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation, componentParentMatrix } from '../../src/core/drivers/courseV10Operations'
import { ComponentRuntimeWorld } from '../../src/player/components/ComponentRuntimeWorld'
import { ComponentWorldInteractions } from '../../src/player/components/runtime/ComponentWorldInteractions'
import { componentRevealSequenceEdits } from '../../src/shared/componentInteractionData'
import { resolveComponentPresentation, type CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

function fixture() {
  const p = createBlankCourseProjectV10(), slide = p.instances[p.rootIds[0]]
  p.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
  p.definitions.text = { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } }
  slide.childIds = ['outer']
  p.instances.outer = { id: 'outer', definitionId: 'group', data: {}, childIds: ['card'],
    frame: { width: 600, height: 480, transform: [1.5, 0, 0, .75, 100, 80] } }
  p.instances.card = { id: 'card', definitionId: 'group', data: {}, childIds: ['answer'],
    frame: { width: 250, height: 120, transform: [0, 1, -1, 0, 200, 20] },
    style: { background: '#abc', fontFamily: 'serif', color: '#345' } }
  p.instances.answer = { id: 'answer', definitionId: 'text', data: JSON.parse(JSON.stringify(createTextData('答案'))),
    frame: { width: 100, height: 40, transform: [1, 0, 0, 1, 20, 30] } }
  slide.container!.presentation = { states: [{ id: 'step', title: '第二步', overrides: {
    answer: { style: { color: '#789' }, visible: true, playbackInitialVisibility: 'inherit' },
  } }] }
  return p
}

function hidden(project: CourseProjectV10, id: string, playback: boolean) {
  const element = document.createElement('div')
  const world = new ComponentWorldInteractions({ project: () => project, element: () => element, document: () => document,
    audio: () => undefined, active: () => true, playback: () => playback, report() {} })
  world.applyVisibility(id)
  return element.hidden
}

it('keeps the answer hidden until its authored click and preserves the entrance rule when ungrouped', async () => {
  const project = fixture(), root = project.rootIds[0]!
  project.instances.card!.style = {}
  project.instances.card!.playbackInitialVisibility = 'hidden'
  project.instances[root]!.childIds!.push('show')
  project.instances.show = { ...structuredClone(project.instances.answer!), id: 'show' }
  const rule = componentRevealSequenceEdits(project, { kind: 'instance', instanceId: root }, {
    id: 'reveal', enabled: true, trigger: { type: 'node.click', nodeId: 'show' }, conditions: [],
    actions: [{ id: 'enter', start: 'after-previous', delayMs: 0,
      action: { type: 'node.enter', nodeId: 'answer', effect: 'none', durationMs: 0, easing: 'linear' } }],
  })
  const grouped = applyComponentOperation(project, captureComponentOperation(project, rule))
  const plan = prepareCourseGroup(grouped, ['card'], 'ungroup')
  const ungrouped = applyComponentOperation(grouped, captureComponentOperation(grouped, plan.edits))
  for (const doc of [grouped, ungrouped]) {
    const world = new ComponentRuntimeWorld('reveal', { builtins: new Map([
      ['guoling.text', { mount: () => ({ update() {}, dispose() {} }) }],
    ]) })
    const nodes = new Map(Object.keys(doc.instances).map(id => [id, document.createElement('div')]))
    for (const [id, instance] of Object.entries(doc.instances)) {
      for (const child of instance.childIds ?? []) nodes.get(id)!.append(nodes.get(child)!)
    }
    document.body.append(nodes.get(root)!)
    try {
      for (const [id, element] of nodes) { world.bind(id, element); world.bindTarget(id, element) }
      await world.sync(doc, { assets: {}, components: {} })
      const answer = nodes.get('answer')!
      expect(answer).not.toBeVisible()
      nodes.get('show')!.click()
      await expect.poll(() => answer.hidden).toBe(false)
      if (doc === grouped) expect(answer).not.toBeVisible()
      else expect(answer).toBeVisible()
    } finally { await world.dispose(); nodes.get(root)!.remove() }
  }
})

it('keeps both the separated background and answer hidden only during playback, even after a GLX reload', async () => {
  const p = fixture()
  p.instances.card.playbackInitialVisibility = 'hidden'
  const h = await createV10StoreHost(p)
  try {
    expect(hidden(p, 'card', true)).toBe(true)
    const plan = prepareCourseGroup(p, ['card'], 'ungroup')
    await h.bridge.edit(plan.edits)
    await h.api.save(h.first.documentId, 'answer.glx')
    const loaded = await h.driver.load(h.disk.get('answer.glx')!)
    if (loaded.kind !== 'course-v10') throw Error('unexpected file')
    expect(loaded.project.instances.outer.childIds).toEqual([plan.selectedIds[0], 'answer'])
    for (const state of [null, 'step']) {
      const view = resolveComponentPresentation(loaded.project, p.rootIds[0], state)
      expect(plan.selectedIds.map(id => hidden(view, id, true))).toEqual([true, true])
      expect(plan.selectedIds.map(id => hidden(view, id, false))).toEqual([false, false])
    }
  } finally { h.bridge.dispose() }
})

it('preserves inherited typography and visibility in child style overrides without losing the state-specific position', async () => {
  const p = fixture(), slide = p.rootIds[0]
  p.instances.card.visible = false
  p.instances[slide].container!.presentation!.states[0].overrides.answer.frame =
    { width: 120, height: 40, transform: [1, 0, 0, 1, 35, 55] }
  const step = (project: CourseProjectV10) => resolveComponentPresentation(project, slide, 'step')
  const corners = (project: CourseProjectV10) => frameCorners(project.instances.answer.frame!, componentParentMatrix(project, 'answer'))
  const h = await createV10StoreHost(p)
  try {
    await h.bridge.edit(prepareCourseGroup(p, ['card'], 'ungroup').edits)
    const view = step(h.model().project)
    expect(corners(view)).toEqual(corners(step(p)))
    expect(view.instances.answer.style).toEqual({ color: '#789', 'font-family': 'serif' })
    expect(view.instances.answer.visible).toBe(false)
    await h.bridge.undo()
    expect(h.model().project.instances).toEqual(p.instances)
  } finally { h.bridge.dispose() }
})
