import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { sameWorkspacePath } from '../../../src/shared/workspaceIdentity'
import { chooseM20Workspace, m20Row } from './g20M20Harness'

/** Leave the editable summary and its HTML attachment in the current unsent draft. */
export async function addExcelTrial(app: ElectronApplication, page: Page, workspace: string, readerLabel?: string) {
  const actions: string[] = []
  const current = await page.getByLabel('切换工作空间', { exact: true }).getAttribute('title')
  if (!sameWorkspacePath(current, workspace)) {
    await chooseM20Workspace(app, page, workspace)
    actions.push('切换工作空间', '选择其他工作空间文件夹…')
  }

  await m20Row(page, '报名.xlsx').dblclick()
  actions.push('双击报名.xlsx')
  const grid = page.locator('.office-sheet-editor')
  const cell = (ref: string) => grid.getByRole('textbox', { name: '原表!' + ref, exact: true })
  await expect(cell('C3')).toHaveValue('23')
  await cell('H1').click()
  await cell('I4').click({ modifiers: ['Shift'] })
  actions.push('单击原表!H1', '按住 Shift 单击原表!I4')
  await expect(grid.locator('.office-xlsx-selection-status')).toHaveAttribute('title', 'H1:I4')

  const assistant = page.getByRole('region', { name: '创作助手', exact: true })
  const message = assistant.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
  await expect(message).toHaveValue('')
  await assistant.getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menuitem', { name: '添加 Excel 试算', exact: true }).click()
  actions.push('添加', '添加 Excel 试算')
  const trial = page.getByRole('dialog', { name: '添加 Excel 试算', exact: true })
  await expect(trial.getByLabel('试算输入')).toHaveValue('C3')
  await expect(trial.getByRole('checkbox', { name: '附上可操作的试算网页' })).toBeChecked()
  if (readerLabel !== undefined) {
    await trial.getByRole('textbox', { name: '读者看到的输入名称', exact: true }).fill(readerLabel)
    actions.push('填写读者看到的输入名称为' + readerLabel)
  }
  await trial.getByRole('button', { name: '放入消息', exact: true }).click()
  actions.push('放入消息')
  await expect(trial).toBeHidden({ timeout: 60_000 })

  const attachment = '试算-C3.html'
  const summary = assistant.getByRole('button', { name: /^查看引用与附件 · 试算-C3\.html · 共 / })
  await expect(summary).toBeVisible()
  const referenceSummary = (await summary.getAttribute('aria-label'))!
  const draft = await message.inputValue()
  expect(draft).toContain('试算输入 C3，原值 23')
  expect(draft).toMatch(/23\t暂缓\t.*68\.3%/)
  expect(draft).toMatch(/24\t成行\t.*70\.0%/)
  expect(draft).toContain(attachment)
  return { draft, actionCount: actions.length, actions, attachment, referenceSummary }
}
