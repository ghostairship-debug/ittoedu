import { test, expect, type Locator } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('native Word has direct paper header/footer, PAGE, format reuse and native columns in the shared draft', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-furniture-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '页眉页脚与格式复用.docx', file = join(workspace, name)
  copyFileSync(resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx'), file)
  const original = readFileSync(file), parts = unzipSync(original), facts: Record<string, unknown> = { directory, file, status: 'running', phase: 'open' }, errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => {
    const state = await page.evaluate(async path => window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true }), file)
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { ...state, inspection: state.inspection }
  }
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  const select = async (paragraph: Locator) => { await paragraph.click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End') }
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    const toolbar = editor.getByRole('toolbar', { name: 'Word 正文格式', exact: true })
    const first = editor.getByRole('textbox', { name: '第 1 段', exact: true }), fifth = editor.getByRole('textbox', { name: '第 5 段', exact: true })
    await expect(first).toHaveText('Editable body before.', { timeout: 45000 })
    facts.phase = 'copy-apply-format'
    await select(first); await toolbar.getByLabel('文字字体', { exact: true }).selectOption('宋体'); await idle()
    await toolbar.getByLabel('字号（磅）', { exact: true }).fill('18'); await toolbar.getByLabel('字号（磅）', { exact: true }).press('Tab'); await idle()
    await toolbar.getByLabel('文字颜色', { exact: true }).fill('#147d91'); await idle()
    await toolbar.getByRole('button', { name: '复制格式', exact: true }).click()
    await select(fifth); await toolbar.getByRole('button', { name: '应用格式', exact: true }).click(); await idle()
    const formatted = (await current()).inspection
    expect(formatted.paragraphs[4].text).toBe('Table below.')
    expect(formatted.paragraphs[4].runs).toContainEqual(expect.objectContaining({ style: expect.objectContaining({ fontFamily: '宋体', fontSize: 18, color: '147D91' }) }))
    facts.phase = 'direct-header-footer'
    const header = editor.getByRole('textbox', { name: '页眉文字', exact: true })
    await expect(header).toHaveValue('NATIVE HEADER preserve')
    await header.fill('人工页眉 · 年度计划'); await header.press('Enter'); await idle()
    const footer = editor.getByRole('textbox', { name: '页脚文字', exact: true })
    await expect(editor.getByRole('checkbox', { name: '页脚显示页码', exact: true })).toBeChecked()
    await footer.fill('项目计划 · 第 '); await footer.press('Enter'); await idle()
    const stories = (await current()).inspection.sections![0].stories!
    expect(stories).toContainEqual(expect.objectContaining({ kind: 'header', variant: 'default', text: '人工页眉 · 年度计划' }))
    expect(stories).toContainEqual(expect.objectContaining({ kind: 'footer', variant: 'default', text: '项目计划 · 第 ', pageNumber: true }))
    facts.phase = 'columns-and-history'
    await editor.getByRole('tab', { name: '页眉页脚与分栏', exact: true }).click()
    await editor.getByLabel('分栏数', { exact: true }).selectOption('2'); await editor.getByLabel('栏间距（毫米）', { exact: true }).fill('10')
    await editor.getByRole('button', { name: '应用分栏', exact: true }).click(); await idle()
    expect((await current()).inspection.sections![0].columns).toMatchObject({ count: 2 })
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await idle()
    expect((await current()).inspection.sections![0].columns?.count).toBe(1)
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await idle()
    expect((await current()).inspection.sections![0].columns?.count).toBe(2)
    expect(readFileSync(file)).toEqual(original)
    facts.phase = 'save-and-preservation'
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const saved = inspectOfficeContent(readFileSync(file), 'docx'), savedParts = unzipSync(readFileSync(file))
    for (const part of Object.keys(parts)) if (!['word/document.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'].includes(part)) expect(savedParts[part], part).toEqual(parts[part])
    const serializer = new XMLSerializer(), beforePkg = new OfficePackage(original), afterPkg = new OfficePackage(readFileSync(file))
    const paragraphs = (pkg: OfficePackage) => children(children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0], NS.word, 'p')
    for (const index of [1, 2, 3]) expect(serializer.serializeToString(paragraphs(afterPkg)[index])).toBe(serializer.serializeToString(paragraphs(beforePkg)[index]))
    await page.screenshot({ path: join(directory, 'paper-furniture-saved.png'), fullPage: true })
    facts.phase = 'cold-open'; const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true }); await expect(editor.getByRole('textbox', { name: '页眉文字', exact: true })).toHaveValue('人工页眉 · 年度计划', { timeout: 45000 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
