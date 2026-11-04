import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planRecipe } from '../../src/renderer/recipes/applyRecipe'
import type { CapturedCourseTarget } from '../../src/renderer/documents/CourseV10DocumentBridge'
import { RecipePanel } from '../../src/renderer/ui/recipes/RecipePanel'

afterEach(cleanup)
function fixture(activeStateId: string | null = null) {
  const project = createBlankCourseProjectV10('局部配方UI'), surfaceId = project.rootIds[0]!
  const target: CapturedCourseTarget = { documentId: 'document', epoch: 'epoch', project, editingProject: project,
    resources: { assets: {}, components: {} }, surfaceId, instanceIds: [], instanceId: null, activeStateId }
  const onApply = vi.fn()
  render(<RecipePanel project={project} locationId={surfaceId} captureTarget={() => target} onApply={onApply} />)
  fireEvent.change(screen.getByRole('combobox', { name: '选择配方' }), { target: { value: 'choice-feedback-v1' } })
  return { project, surfaceId, target, onApply }
}

it('keeps new-page as the UI default and forwards the explicit local choice through the same renderer planner', () => {
  const h = fixture()
  fireEvent.click(screen.getByRole('button', { name: '新建配方页' }))
  const legacy = h.onApply.mock.calls[0][0]
  expect(legacy.placement).toBeUndefined()
  const oldPlan = planRecipe(h.project, legacy)
  expect(oldPlan.ok && oldPlan.edits.some(edit => edit.type === 'surface.insert')).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: '配方放置' }), { target: { value: 'current-page' } })
  fireEvent.click(screen.getByRole('button', { name: '插入当前页面' }))
  const local = h.onApply.mock.calls[1][0], plan = planRecipe(h.project, local)
  expect(local).toMatchObject({ placement: 'current-page', target: h.target })
  expect(plan).toMatchObject({ ok: true, createdLocationId: h.surfaceId })
  expect(plan.ok && plan.edits.some(edit => edit.type === 'surface.insert')).toBe(false)
})

it('does not carry local placement into a background recipe', () => {
  const h = fixture()
  fireEvent.change(screen.getByRole('combobox', { name: '配方放置' }), { target: { value: 'current-page' } })
  fireEvent.change(screen.getByRole('combobox', { name: '选择配方' }), { target: { value: 'static-background-v1' } })
  expect(screen.queryByRole('combobox', { name: '配方放置' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '添加底层背景' }))
  expect(h.onApply.mock.calls[0][0].placement).toBeUndefined()
})

it('disables current-page in a named state and the renderer planner independently rejects an explicit request', () => {
  const h = fixture('alternate')
  expect((screen.getByRole('option', { name: '插入当前页面' }) as HTMLOptionElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '新建配方页' }))
  const input = { ...h.onApply.mock.calls[0][0], placement: 'current-page' as const }
  expect(planRecipe(h.project, input)).toMatchObject({ ok: false, reason: expect.stringContaining('命名展示状态') })
})
