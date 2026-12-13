// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCompiledPlaybackIndex } from '../../src/core/publish/componentPlatform/compiledPlaybackIndex'
import { publishedComponentModel } from '../../src/player/componentPlatform/publishedProjection'
import {
  componentOperationBatchSchema, courseProjectV11Schema, invalidFrameLinks, publishedCourseV4Schema,
  resolveComponentPresentation, resolveFrameLinks, resolveLinkedFrame, type ComponentFrame,
} from '../../src/shared/contracts/component-platform'

const frame = (x: number, y: number, width = 20, height = 10): ComponentFrame =>
  ({ width, height, transform: [1, 0, 0, 1, x, y] })

function fixture() {
  const project = createBlankCourseProjectV10()
  const slide = project.instances[project.rootIds[0]]
  const common = { data: {}, definitionId: 'item' }
  project.definitions.item = { id: 'item', role: 'content', implementation: { kind: 'builtin', key: 'fixture.item' } }
  slide.childIds = ['shade', 'label', 'title']
  project.instances.shade = { ...common, id: 'shade', frame: frame(0, 0), frameLink: { anchorId: 'label', relation: 'behind', padding: 2 } }
  project.instances.label = { ...common, id: 'label', frame: frame(0, 0), frameLink: { anchorId: 'title', relation: 'below', gap: 5, align: 'stretch' } }
  project.instances.title = { ...common, id: 'title', frame: frame(100, 50, 80, 30) }
  return { project, slide }
}

it('places sibling frames in the scaled, rotated axes of the anchor', () => {
  const anchor: ComponentFrame = { width: 80, height: 30, transform: [0, 2, -3, 0, 100, 200] }
  const current = frame(0, 0), anchorId = 'a'
  for (const relation of ['behind', 'front'] as const)
    expect(resolveLinkedFrame(anchor, current, { anchorId, relation, padding: 5 }))
      .toEqual({ width: 90, height: 40, transform: [0, 2, -3, 0, 115, 190] })
  expect(resolveLinkedFrame(anchor, current, { anchorId, relation: 'below', align: 'center', gap: 4 }))
    .toEqual({ width: 20, height: 10, transform: [0, 2, -3, 0, -2, 260] })
  expect(resolveLinkedFrame(anchor, current, { anchorId, relation: 'above', align: 'end', gap: 4 }).transform)
    .toEqual([0, 2, -3, 0, 142, 320])
  expect(resolveLinkedFrame(anchor, current, { anchorId, relation: 'left', gap: 3 }).transform)
    .toEqual([0, 2, -3, 0, 100, 154])
  expect(resolveLinkedFrame(anchor, current, { anchorId, relation: 'right', align: 'stretch' }))
    .toEqual({ width: 20, height: 30, transform: [0, 2, -3, 0, 100, 360] })
})

it('resolves a reversed chain once and shares unchanged instances', () => {
  const { project, slide } = fixture()
  const view = resolveFrameLinks(project)
  expect(view.instances.label.frame).toEqual(frame(100, 85, 80))
  expect(view.instances.shade.frame).toEqual(frame(98, 83, 84, 14))
  expect(view.instances[slide.id]).toBe(slide)
  expect(view.instances.title).toBe(project.instances.title)
  expect(project.instances.label.frame).toEqual(frame(0, 0))
  expect(resolveFrameLinks(view)).toBe(view)
})

it('isolates invalid links and keeps downstream siblings attached to the last usable frame', () => {
  const { project, slide } = fixture()
  const { title, label } = project.instances
  title.frameLink = { anchorId: 'label', relation: 'above' }
  expect(invalidFrameLinks(project)).toEqual(new Set(['title', 'label']))
  const view = resolveFrameLinks(project)
  expect(view.instances.title).toBe(title)
  expect(view.instances.label).toBe(label)
  expect(view.instances.shade.frame).toEqual(frame(-2, -2, 24, 14))
  delete title.frameLink
  slide.childIds = ['shade', 'label']
  project.global.overlay.push('title')
  expect(invalidFrameLinks(project)).toEqual(new Set(['label']))
  slide.container = { kind: 'flow' }
  expect(resolveFrameLinks(project)).toBe(project)
  slide.container = { kind: 'spatial' }
  delete label.frame
  expect(invalidFrameLinks(project)).toEqual(new Set(['label', 'shade']))
})

it('accepts patch, detach and published data, and indexes every state-dependent follower for compiled playback', () => {
  const { project, slide } = fixture()
  const manual = frame(10, 40)
  slide.container!.presentation = { states: [
    { id: 'move', title: '移动', overrides: { title: { frame: frame(40, 10, 120, 60) } } },
    { id: 'manual', title: '手调', overrides: { label: { frame: manual } } },
  ] }
  const edits = [project.instances.label.frameLink, null].map(frameLink => ({ type: 'instance.patch', instanceId: 'label', patch: { frameLink } }))
  expect(componentOperationBatchSchema.parse({ type: 'component-platform.apply', edits, expected: [] }).edits).toEqual(edits)
  const { revision: _revision, ...author } = courseProjectV11Schema.parse(resolveFrameLinks(project))
  const payload = publishedCourseV4Schema.parse({ ...author, schemaVersion: 4 })
  const base = publishedComponentModel(payload).project
  expect(createCompiledPlaybackIndex(base).stateTargets[slide.id].move).toEqual([slide.id, 'title', 'label', 'shade'])
  const moved = resolveComponentPresentation(base, slide.id, 'move')
  expect(moved.instances.shade.frame).toEqual(frame(38, 73, 124, 14))
  const adjusted = resolveComponentPresentation(base, slide.id, 'manual')
  expect(adjusted.instances.label.frame).toEqual(manual)
  expect(adjusted.instances.shade.frame).toEqual(frame(8, 38, 24, 14))
  expect(base.instances.label.frameLink).toEqual(project.instances.label.frameLink)
  expect(base.instances.label.frame).toEqual(frame(100, 85, 80))
})
