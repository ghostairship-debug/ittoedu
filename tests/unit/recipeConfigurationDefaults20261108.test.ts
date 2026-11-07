// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { normalizeRecipeSlots, planCourseRecipeEdits, recipeDefaults, type RecipeId } from '../../src/core/course/courseRecipeEdits'
import type { JsonObject } from '../../src/shared/contracts/component-platform'

function plan(recipeId: RecipeId, slots: Record<string, string>) {
  const project = createBlankCourseProjectV10('真实业务输入')
  return planCourseRecipeEdits(project, { recipeId, slots, surfaceId: project.rootIds[0] })
}
function interaction(recipeId: RecipeId, slots: Record<string, string>) {
  const result = plan(recipeId, slots)
  if (!result.ok) throw new Error(result.reason)
  const instances = result.edits.flatMap(edit => edit.type === 'instance.insert' ? edit.instances : [])
  const instance = instances.find(instance => (instance.data as JsonObject).mode)
  if (!instance) throw new Error('Expected saved interaction')
  return { result, instance, data: instance.data as JsonObject }
}

it('derives choice mode and common feedback from real answers without catalog example merging', () => {
  const { data } = interaction('choice-feedback-v1', { title: '哪些是目标？', options: '甲\n乙\n丙', correct: '1,3' })
  expect(data).toMatchObject({ contractVersion: 3, selectionMode: 'multiple', success: '回答正确！', failure: '再想一想。' })
  expect((data.correctOptionIds as string[]).length).toBe(2)
  expect(data.success).not.toBe(recipeDefaults('choice-feedback-v1').success)
  const options = data.options as { id: string; text: string }[]
  expect((data.correctOptionIds as string[]).map(id => options.find(option => option.id === id)!.text)).toEqual(['甲', '丙'])
})

it('honors explicit multiple mode, empty feedback and invalid explicit mode rather than treating them as absent', () => {
  const slots = { title: '选择', options: '甲\n乙', correct: '2', selectionMode: 'multiple', success: '', failure: '' }
  expect(interaction('choice-feedback-v1', slots).data).toMatchObject({ selectionMode: 'multiple', success: '', failure: '' })
  expect(plan('choice-feedback-v1', { ...slots, selectionMode: 'single', correct: '1,2' })).toMatchObject({ ok: false, kind: 'invalid' })
  expect(plan('choice-feedback-v1', { ...slots, selectionMode: '' })).toMatchObject({ ok: false, kind: 'invalid' })
})

it('uses zero initial reveal steps and retains an explicit starting step', () => {
  const slots = { title: '过程', steps: '观察\n解释' }
  expect(interaction('step-reveal-v1', slots).data).toEqual({ mode: 'reveal', steps: ['观察', '解释'], initialStep: 0 })
  expect(interaction('step-reveal-v1', { ...slots, initialStep: '1' }).data.initialStep).toBe(1)
  expect(plan('step-reveal-v1', { ...slots, initialStep: '' })).toMatchObject({ ok: false, reason: expect.stringContaining('slots.initialStep') })
})

it('derives variable value and step only from supplied business range and uses neutral labels without bindings', () => {
  const { data, instance } = interaction('continuous-variable-v1', { title: '变量实验', min: '-2', max: '8', multiplier: '0' })
  expect(data).toMatchObject({ mode: 'variable', min: -2, max: 8, multiplier: 0, value: -2, step: .1,
    variableLabel: '变量', resultLabel: '结果', unit: '', resultUnit: '' })
  expect(data).not.toHaveProperty('stateKey'); expect(instance).not.toHaveProperty('stateBindings')
})

it('retains explicit zero variable values, positive steps, author labels, units and intentional shared state', () => {
  const { data, instance } = interaction('continuous-variable-v1', { title: '流量', min: '-2', max: '8', multiplier: '3', value: '0', step: '.5',
    variableLabel: '输入流量', resultLabel: '输出流量', unit: 'L', resultUnit: 'L', stateKey: 'flow' })
  expect(data).toMatchObject({ value: 0, step: .5, variableLabel: '输入流量', resultLabel: '输出流量', unit: 'L', resultUnit: 'L' })
  expect(instance.stateBindings?.value).toBeTruthy()
})

it('gives sort and classification common feedback while preserving required mechanism and grouping facts', () => {
  const sorted = interaction('classify-sort-v1', { title: '排序', mode: 'sort', items: '观察\n解释' }).data
  expect(sorted).toMatchObject({ mode: 'sort', success: '回答正确！', failure: '再想一想。' })
  expect(sorted.correctOrder).toEqual((sorted.items as JsonObject[]).map(item => item.id))
  const classified = interaction('classify-sort-v1', { title: '分类', mode: 'classify', items: '小猫 | 动物\n大树 | 植物', groups: '动物\n植物', success: '' }).data
  expect(classified).toMatchObject({ mode: 'classify', groups: ['动物', '植物'], success: '', failure: '再想一想。' })
  expect(plan('classify-sort-v1', { title: '分类', mode: 'classify', items: '小猫 | 动物\n大树 | 植物' })).toMatchObject({ ok: false })
})

it.each(['static-background-v1', 'dynamic-background-v1'] as const)('uses configuration-only %s defaults without requiring empty binding or page inputs', recipeId => {
  const { data, instance } = interaction(recipeId, { title: '背景' })
  expect(data).toMatchObject({ mode: 'background', colorStart: '#dbeafe', colorEnd: '#f8fafc', pattern: 'gradient', intensity: .3 })
  expect(instance.visibility).toMatchObject({ mode: 'include' })
  expect(data).not.toHaveProperty('eventName'); expect(data).not.toHaveProperty('stateKey'); expect(instance).not.toHaveProperty('stateBindings')
  const all = interaction(recipeId, { title: '全局背景', scope: 'all', intensity: '0', pages: '未使用的页面' })
  expect(all.instance.visibility).toEqual({ mode: 'all', surfaceIds: [] }); expect(all.data.intensity).toBe(0)
  expect(plan(recipeId, { title: '局部背景', scope: 'include' })).toMatchObject({ ok: false, reason: expect.stringContaining('页面') })
  expect(plan(recipeId, { title: '局部背景', scope: 'exclude' })).toMatchObject({ ok: false, reason: expect.stringContaining('页面') })
})

it.each([
  ['choice-feedback-v1', { title: '题目', options: '甲\n乙' }, '正确选项'],
  ['choice-feedback-v1', { title: '题目', correct: '1' }, '选项'],
  ['choice-feedback-v1', { options: '甲\n乙', correct: '1' }, '题干'],
  ['step-reveal-v1', { title: '过程' }, '步骤'],
  ['continuous-variable-v1', { title: '实验', max: '8', multiplier: '3' }, '最小值'],
  ['continuous-variable-v1', { title: '实验', min: '1', multiplier: '3' }, '最大值'],
  ['continuous-variable-v1', { title: '实验', min: '1', max: '8' }, '倍数'],
] as const)('does not fill missing %s business facts from examples: %j', (recipeId, slots, field) => {
  expect(plan(recipeId, slots)).toMatchObject({ ok: false, kind: 'invalid', reason: expect.stringContaining(field) })
})

it('rejects empty or invalid numeric facts instead of coercing them to zero or using an example', () => {
  const slots = { title: '变量', min: '0', max: '8', multiplier: '3' }
  for (const key of ['min', 'max', 'multiplier', 'step', 'value'])
    expect(plan('continuous-variable-v1', { ...slots, [key]: '' })).toMatchObject({ ok: false, reason: expect.stringContaining(`slots.${key}`) })
  expect(plan('continuous-variable-v1', { ...slots, min: '8' })).toMatchObject({ ok: false })
})

it('preserves UI catalog examples while the tool configuration owner supplies neutral defaults', () => {
  expect(recipeDefaults('continuous-variable-v1')).toMatchObject({ title: '改变长度，观察面积', variableLabel: '长度', resultLabel: '面积', unit: 'cm', resultUnit: 'cm²', value: '4' })
  const normalized = normalizeRecipeSlots('continuous-variable-v1', { title: '真实实验', min: '0', max: '8', multiplier: '2' })
  expect(normalized).toMatchObject({ variableLabel: '变量', resultLabel: '结果', unit: '', resultUnit: '', stateKey: '' })
  expect(normalized).not.toHaveProperty('value'); expect(normalized).not.toHaveProperty('step')
})
