// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planCourseTemplateTableEdits } from '../../src/core/course/courseTemplateTable'
import { appendRootContainers } from '../helpers/glxWorkFixture'

it('reports missing and overflowing cells without clearing or truncating template text on other pages', () => {
  const project = createBlankCourseProjectV10()
  appendRootContainers(project, { id: 'second', title: '练习', kind: 'slide', childIds: [], designSize: { width: 1280, height: 720 } })
  project.definitions.text = { id: 'text', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.text' } }
  for (const [id, page, text] of [
    ['missing', 0, '标题'], ['extra', 0, '提示'], ['clear', 1, '标题'], ['update', 1, '甲|乙'],
  ] as const) {
    project.instances[id] = { id, definitionId: 'text', data: { content: { inlines: [{ type: 'text', text }] } } }
    project.instances[project.rootIds[page]!]!.childIds!.push(id)
  }
  const plan = planCourseTemplateTableEdits(project, [
    '| 页 | 原文 | 定稿 | 备注 |',
    '|---|---|---|---|',
    '| 01 | 标题 |',
    '| 01 | 提示 | 左边 | 右边 | 示意图 |',
    '| 练习 | 标题 | |',
    String.raw`02 | 甲\|乙 | 先\|后\n下一行`,
  ].join('\r\n'), { columns: { page: '页', original: '原文', replacement: '定稿' }, lineBreak: '\\n' })
  expect(plan.receipt).toMatchObject({ total: 4, matched: 2, issues: [
    { row: 1, page: '01', original: '标题', reason: expect.stringContaining('定稿') },
    { row: 2, page: '01', original: '提示', reason: expect.stringContaining('\\|') },
  ] })
  expect(plan.edits).toMatchObject([
    { type: 'data.set', instanceId: 'clear', value: { inlines: [{ text: '' }] } },
    { type: 'data.set', instanceId: 'update', value: { inlines: [{ text: '先|后\n下一行' }] } },
  ])
})
