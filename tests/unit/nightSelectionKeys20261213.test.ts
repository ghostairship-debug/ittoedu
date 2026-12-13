// @vitest-environment node
import { expect, it } from 'vitest'
import { createInputData, INPUT_DEFINITION } from '../../src/components/input/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProductivityPreview, planCourseProductivityEdits, type ProductivityRequest } from '../../src/core/course/courseProductivityEdits'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import type { CourseProjectV10, JsonValue } from '../../src/shared/contracts/component-platform/project'

const request = { kind: 'text', scope: 'course', find: '旧', replacement: '新' } as const
const slashId = 'state/s/show/b'
const data = (label: string): JsonValue => JSON.parse(JSON.stringify(createInputData({ label })))

function roundTrip(project: CourseProjectV10) {
  const driver = new CourseV10Driver()
  const loaded = driver.load(driver.serialize({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }))
  driver.validate(loaded)
  if (loaded.kind !== 'course-v10') throw new Error('Expected a GLX project')
  return loaded.project
}

function blank(page: string) {
  const ids = ['work', page]
  return createBlankCourseProjectV10('练习', () => ids.shift()!)
}

function exercise(override: string) {
  const project = blank('s')
  project.definitions[INPUT_DEFINITION.id] = INPUT_DEFINITION
  project.instances.s.childIds = [slashId, 'b']
  for (const [index, id] of project.instances.s.childIds.entries()) {
    project.instances[id] = { id, name: '填空', definitionId: INPUT_DEFINITION.id, data: data(index === 0 ? '旧题' : '正文'),
      frame: { width: 220, height: 60, transform: [1, 0, 0, 1, 10, 100 * index] } }
  }
  project.instances.s.container!.presentation = { states: [{ id: 'show', title: '讲解', overrides: { b: { data: data(override) } } }] }
  return roundTrip(project)
}

function preview(project: CourseProjectV10, change: ProductivityRequest = request) {
  const surfaceId = project.rootIds[0]
  const { items } = createCourseProductivityPreview(project, surfaceId, change)
  const apply = (selectedIds: string[]) => {
    const plan = planCourseProductivityEdits(project, surfaceId, change, { previewItems: items, selectedIds })
    return roundTrip(applyComponentOperation(project, captureComponentOperation(project, plan.edits)))
  }
  return { items, apply }
}

function labels(project: CourseProjectV10) {
  const state = project.instances.s.container!.presentation!.states[0]
  return { ordinary: (project.instances[slashId].data as { label: string }).label,
    override: (state.overrides.b.data as { label: string }).label }
}

it('writes the checked instance without overwriting an unlisted state field on GLX reopen', () => {
  const project = exercise('说明')
  expect(labels(project)).toEqual({ ordinary: '旧题', override: '说明' })
  const { items, apply } = preview(project)
  expect(items.map(item => item.oldValue)).toEqual(['旧题'])
  expect(labels(apply([items[0].id]))).toEqual({ ordinary: '新题', override: '说明' })
})

it('can select either one of two identically worded fields with colliding slash paths', () => {
  const { items, apply } = preview(exercise('旧题'))
  expect(items).toHaveLength(2)
  expect(items[0].id).not.toBe(items[1].id)
  expect(items[1].id).toBe('state/s/show/b/data/label')
  expect(labels(apply([items[0].id]))).toEqual({ ordinary: '新题', override: '旧题' })
  expect(labels(apply([items[1].id]))).toEqual({ ordinary: '旧题', override: '新题' })
})

it('distinguishes a literal escape sequence and preserves normal IDs and an empty selection', () => {
  const project = exercise('说明')
  const literal = 'state~1s~1show~1b'
  project.instances.s.childIds!.push(literal)
  project.instances[literal] = { ...structuredClone(project.instances[slashId]), id: literal, data: data('旧文') }
  project.instances.b.data = data('旧行')
  const model = roundTrip(project)
  const { items, apply } = preview(model)
  expect(new Set(items.map(item => item.id)).size).toBe(3)
  expect(items.find(item => item.oldValue === '旧行')?.id).toBe('b/data/label')
  const result = apply([items.find(item => item.oldValue === '旧文')!.id])
  expect(result.instances[literal].data).toMatchObject({ label: '新文' })
  expect(result.instances[slashId].data).toEqual(model.instances[slashId].data)
  expect(result.instances.b.data).toEqual(model.instances.b.data)
  expect(planCourseProductivityEdits(model, 's', request, { previewItems: items, selectedIds: [] }).edits).toEqual([])
})

it('separates project and page background choices for a page whose legal ID is project', () => {
  const project = blank('project')
  project.designTokens = { colors: [{ id: 'accent', label: '强调色', color: '#2563eb' }], fonts: [] }
  project.background = { mode: 'own', color: '#111111' }
  project.instances.project.container!.background = { mode: 'own', color: '#ffffff' }
  const { items, apply } = preview(roundTrip(project), { kind: 'color', scope: 'course', tokenId: 'accent', property: 'background' })
  expect(items).toHaveLength(2)
  expect(items[0].id).not.toBe(items[1].id)
  expect(items[0].id).toBe('project/background')
  const changed = apply([items[0].id])
  expect(changed.background?.color).toBe('#2563eb')
  expect(changed.instances.project.container!.background?.color).toBe('#ffffff')
  const page = apply([items[1].id])
  expect(page.background?.color).toBe('#111111')
  expect(page.instances.project.container!.background?.color).toBe('#2563eb')
})
