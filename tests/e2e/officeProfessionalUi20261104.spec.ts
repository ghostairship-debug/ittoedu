import { test, expect, type Locator, type Page } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

function fixture(kind: string, source: string, name: string) {
  const base = resolve('output/office-complete-20261104/ui'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, kind + '-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const file = join(workspace, name); copyFileSync(resolve(source), file)
  return { directory, workspace, profile: join(directory, 'profile'), file, name }
}
async function ready(editor: Locator) { await expect(editor).toHaveAttribute('aria-busy', 'false') }
async function save(editor: Locator) {
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await expect(editor.locator('.office-leaf-status')).toHaveText('已保存'); await ready(editor)
}
async function working(page: Page, file: string) {
  return page.evaluate(async path => {
    const value = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!value) throw new Error('Office working snapshot absent')
    return value.inspection
  }, file)
}
async function wordSelectionProbe(page: Page, phase: string) {
  return page.evaluate(phase => {
    const selection = document.getSelection(), root = document.querySelector('[data-word-kernel="prosemirror"]')
    const brief = (node: Node | null | undefined) => node ? { type: node.nodeType, text: node.textContent?.slice(0,100),
      parent: node instanceof Element ? node.outerHTML.slice(0,200) : node.parentElement?.outerHTML.slice(0,200) } : null
    const candidates = root ? [root, ...root.querySelectorAll('[contenteditable="true"], .ProseMirror')] : []
    const view = candidates.map(node => (node as any).pmViewDesc?.view).find(Boolean)
    return { phase, active: brief(document.activeElement), dom: { text: selection?.toString(), anchor: brief(selection?.anchorNode), anchorOffset: selection?.anchorOffset,
      focus: brief(selection?.focusNode), focusOffset: selection?.focusOffset }, pm: view ? { selection: view.state.selection.toJSON(), focused: view.hasFocus() } : null }
  }, phase)
}
async function selectParagraph(page: Page, paragraph: Locator, probes?: unknown[]) {
  await paragraph.click(); if (probes) probes.push(await wordSelectionProbe(page, 'after-click'))
  await page.keyboard.press('Home'); if (probes) probes.push(await wordSelectionProbe(page, 'after-home'))
  await page.keyboard.press('Shift+End'); if (probes) probes.push(await wordSelectionProbe(page, 'after-shift-end'))
}

test('native Word supports professional formatting, links, table structure and page setup without discarding complex content', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const f = fixture('word', 'output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx', '专业文档.docx')
  const original = unzipSync(readFileSync(f.file)), initial = inspectOfficeContent(readFileSync(f.file), 'docx')
  const facts: Record<string, unknown> = { directory: f.directory, file: f.file, status: 'running', phase: 'open',
    nativeOriginal: true, boundary: 'Real Electron manual controls. Native Windows IME, actual model and native Office roundtrip are separate gates.' }
  const errors: string[] = []
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  try {
    await chooseM20Workspace(app, page, f.workspace); await m20Row(page, f.name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    const body = editor.locator('[data-word-kernel="prosemirror"]'), toolbar = editor.getByRole('toolbar', { name: 'Word 正文格式' })
    const first = editor.getByRole('textbox', { name: '第 1 段', exact: true })
    await expect(first).toHaveText('Editable body before.', { timeout: 45000 })
    await expect(editor.getByRole('switch', { name: '自动保存' })).not.toBeChecked()
    facts.phase = 'text-and-font'
    await first.fill('人工起草年度计划'); await ready(editor)
    await selectParagraph(page, first)
    await toolbar.getByLabel('文字字体', { exact: true }).selectOption('微软雅黑'); await ready(editor)
    await toolbar.getByLabel('字号（磅）', { exact: true }).fill('16')
    await toolbar.getByLabel('字号（磅）', { exact: true }).press('Tab'); await ready(editor)
    await toolbar.getByLabel('文字颜色', { exact: true }).fill('#147d91'); await ready(editor)
    await toolbar.getByLabel('段落样式', { exact: true }).selectOption('Heading1'); await ready(editor)
    await editor.getByRole('tab', { name: '段落', exact: true }).click()
    await editor.getByLabel('段落列表', { exact: true }).selectOption('decimal'); await ready(editor)
    await editor.getByLabel('段落行距', { exact: true }).selectOption('1.5'); await ready(editor)
    const formatted = await working(page, f.file)
    expect(formatted.format).toBe('docx')
    if (formatted.format !== 'docx') throw new Error('Word expected')
    expect(formatted.paragraphs[0].style).toMatchObject({ heading: 'Heading1', list: 'decimal', lineSpacing: 1.5 })
    expect(formatted.paragraphs[0].runs?.some(run => run.style.fontSize === 16 && run.style.fontFamily === '微软雅黑' && run.style.color === '147D91')).toBe(true)
    expect(inspectOfficeContent(readFileSync(f.file), 'docx')).toEqual(initial)

    facts.phase = 'link-and-table'
    await editor.getByRole('tab', { name: '插入', exact: true }).click()
    const probes = process.env.GUOLING_WORD_SELECTION_PROBE === '1' ? facts.selectionProbe = [] as unknown[] : undefined
    await selectParagraph(page, first, probes)
    await editor.getByLabel('链接地址', { exact: true }).fill('https://example.com/project')
    if (probes) probes.push(await wordSelectionProbe(page, 'after-link-focus-and-fill'))
    await editor.getByRole('button', { name: '设置链接', exact: true }).click(); await ready(editor)
    const linked = await working(page, f.file)
    expect(linked.format === 'docx' && linked.paragraphs[0].runs?.some(run => run.hyperlink === 'https://example.com/project')).toBe(true)
    await editor.getByLabel('新表格行数', { exact: true }).fill('2')
    await editor.getByLabel('新表格列数', { exact: true }).fill('2')
    await editor.getByRole('button', { name: '插入表格', exact: true }).click(); await ready(editor)
    await expect(body.locator('table')).toHaveCount(2)
    const table = body.locator('table').first()
    await table.locator('td').nth(0).getByRole('textbox').fill('计划项目'); await ready(editor)
    await table.locator('td').nth(1).getByRole('textbox').fill('负责人'); await ready(editor)
    await table.locator('td').nth(0).click(); await page.keyboard.press('Home')
    await table.locator('td').nth(1).click({ modifiers: ['Shift'] })
    await editor.getByRole('tab', { name: '表格', exact: true }).click()
    await editor.getByRole('button', { name: '合并所选单元格', exact: true }).click(); await ready(editor)
    await expect(table.locator('td[colspan="2"]')).toHaveCount(1)
    await table.locator('td[colspan="2"]').click()
    await editor.getByRole('button', { name: '拆分合并单元格', exact: true }).click(); await ready(editor)
    await expect(table.locator('td')).toHaveCount(4)
    await table.locator('td').first().click()
    await editor.getByRole('button', { name: '下方插入行', exact: true }).click(); await ready(editor)
    await expect(table.locator('tr')).toHaveCount(3)

    facts.phase = 'page-layout-and-history'
    await editor.getByRole('tab', { name: '布局', exact: true }).click()
    await editor.getByLabel('纸张方向', { exact: true }).selectOption('landscape')
    await editor.getByLabel('左边距（毫米）', { exact: true }).fill('15')
    await editor.getByRole('button', { name: '应用页面设置', exact: true }).click(); await ready(editor)
    await expect.poll(async () => { const state = await working(page, f.file); return state.format === 'docx' ? state.sections?.[0].orientation : null }).toBe('landscape')
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await ready(editor)
    await expect.poll(async () => { const state = await working(page, f.file); return state.format === 'docx' ? state.sections?.[0].orientation : null }).toBe('portrait')
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await ready(editor)
    await save(editor)
    const saved = inspectOfficeContent(readFileSync(f.file), 'docx')
    expect(saved.format).toBe('docx')
    if (saved.format !== 'docx' || initial.format !== 'docx') throw new Error('Word expected')
    expect(saved.sections?.[0]?.orientation).toBe('landscape')
    expect(saved.sections?.[0]?.margins.left).toBeCloseTo(15, 1)
    expect(saved.tables.at(-1)).toEqual(initial.tables[0])
    const after = unzipSync(readFileSync(f.file)), allowed = new Set(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'])
    for (const part of Object.keys(original)) if (!allowed.has(part)) expect(after[part], part).toEqual(original[part])
    // Applying Heading1 may add its style. Every pre-existing native style and
    // document default must survive unchanged, including the localized default.
    const serializer = new XMLSerializer(), beforeStyles = new OfficePackage(readFileSync(resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx'))).xml('word/styles.xml')
    const afterStyles = new OfficePackage(readFileSync(f.file)).xml('word/styles.xml')
    const originalNodes = Array.from(beforeStyles.documentElement.childNodes).map(node => serializer.serializeToString(node))
    expect(Array.from(afterStyles.documentElement.childNodes).slice(0, originalNodes.length).map(node => serializer.serializeToString(node))).toEqual(originalNodes)
    const defaults = (xml: Document) => descendants(xml, NS.word, 'style').filter(style => ['1', 'true'].includes(style.getAttributeNS(NS.word, 'default') ?? '')).map(style => style.getAttributeNS(NS.word, 'styleId'))
    expect(defaults(afterStyles)).toEqual(defaults(beforeStyles))
    const originalIds = descendants(beforeStyles, NS.word, 'style').map(style => style.getAttributeNS(NS.word, 'styleId'))
    expect(descendants(afterStyles, NS.word, 'style').map(style => style.getAttributeNS(NS.word, 'styleId')).filter(id => !originalIds.includes(id))).toEqual(originalIds.includes('Heading1') ? [] : ['Heading1'])
    await page.screenshot({ path: join(f.directory, 'word-professional.png'), fullPage: true })
    facts.phase = 'cold-open'; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true }))
    await chooseM20Workspace(app, page, f.workspace); await m20Row(page, f.name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 1 段', exact: true })).toHaveText('人工起草年度计划', { timeout: 45000 })
    expect(inspectOfficeContent(readFileSync(f.file), 'docx')).toEqual(saved)
    expect(errors).toEqual([]); facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors
    await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})

test('native PPT table controls retain input focus and playback starts at the current slide', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const f = fixture('ppt', 'output/office-coedit-20261103/native/powerpoint-authored.pptx', '专业演示.pptx')
  const original = unzipSync(readFileSync(f.file)), facts: Record<string, unknown> = { directory: f.directory, file: f.file, status: 'running', phase: 'open', nativeOriginal: true }
  let { app, page } = await launchM20(f, { visible: true })
  try {
    await chooseM20Workspace(app, page, f.workspace); await m20Row(page, f.name).dblclick()
    const editor = page.locator('.pptx-editor'), stage = editor.getByTestId('pptx-edit-surface')
    await expect(stage).toContainText('Complex original title', { timeout: 45000 })
    await editor.getByRole('tab', { name: '插入', exact: true }).click()
    await editor.getByRole('button', { name: '插入表格', exact: true }).click()
    await page.getByRole('button', { name: '更多对象与文字操作', exact: true }).click()
    const height = page.locator('.pptx-selection-more').getByLabel('所选表格行高（厘米）', { exact: true })
    await height.fill('2'); await height.press('End'); await height.press('Period'); await height.press('5')
    await expect(height).toBeFocused(); await expect(height).toHaveValue('2.5')
    await height.press('Tab')
    await page.locator('.pptx-selection-more').getByLabel('单元格填充颜色', { exact: true }).fill('#147d91')
    await page.locator('.pptx-selection-more').getByLabel('单元格垂直对齐', { exact: true }).selectOption('middle')
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => strFromU8(unzipSync(readFileSync(f.file))['ppt/slides/slide1.xml']).includes('147D91')).toBe(true)
    const after = unzipSync(readFileSync(f.file))
    for (const part of Object.keys(original)) if (part !== 'ppt/slides/slide1.xml') expect(after[part], part).toEqual(original[part])
    facts.phase = 'current-page-playback'
    await editor.getByRole('button', { name: '幻灯片 2', exact: true }).click()
    await editor.getByRole('button', { name: '播放', exact: true }).click()
    await expect(editor).toContainText('第 2 / 2 页')
    await page.screenshot({ path: join(f.directory, 'ppt-current-slide-playback.png'), fullPage: true })
    await editor.getByRole('button', { name: '返回编辑', exact: true }).click()
    await editor.getByRole('button', { name: '幻灯片 1', exact: true }).click()
    await page.screenshot({ path: join(f.directory, 'ppt-table-tools.png'), fullPage: true })
    facts.phase = 'cold-open'; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true }))
    await chooseM20Workspace(app, page, f.workspace); await m20Row(page, f.name).dblclick()
    await expect(page.getByTestId('pptx-edit-surface')).toContainText('Complex original title', { timeout: 45000 })
    const saved = inspectOfficeContent(readFileSync(f.file), 'pptx')
    expect(saved.format === 'pptx' && saved.slides[0].shapes.some(shape => shape.kind === 'table')).toBe(true)
    facts.status = 'passed'; facts.phase = 'complete'; await m20Evidence(info, f, page, facts)
  } catch (error) { await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
