import { test, expect, type Locator } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { auditExportPng } from '../fixtures/auditExportPng'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

async function showOutline(editor: Locator) {
  const toggle = editor.getByRole('button', { name: '文档大纲', exact: true })
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const outline = editor.getByRole('navigation', { name: '文档大纲', exact: true })
  await expect(outline).toBeVisible()
  return outline
}

test('native Word outline navigates a safe body split, preserves protected objects and isolates the new section header', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-outline-breaks-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '大纲定位与安全分节.docx', file = join(workspace, name)
  const baseline = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), originalParts = unzipSync(original), errors: string[] = []
  const facts: Record<string, unknown> = { directory, file, baseline, status: 'running', phase: 'open',
    expected: { originalSafeParagraph: 'Table below.', splitParagraphs: ['Table', ' below.', '第二节执行内容'], splitParagraphSections: [1, 1, 2], outlineLevel: 1, pageBeforeText: ' below.', newSectionStartText: '第二节执行内容', sectionCount: 2,
      sections: [{ nativeIndex: 1, startType: 'nextPage', header: 'NATIVE HEADER preserve' }, { nativeIndex: 2, startType: 'continuous', header: '第二节独立页眉' }],
      footerPrefix: 'NATIVE FOOTER page ', pageFieldPreserved: true, protectedBodyParagraphs: [1, 2, 3, 4], originalTablePreserved: true,
      pageBeforeInspectionParagraph: 5, newSectionStartInspectionParagraph: 6, precisePaginationClaimed: false } }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  const headerText = (state: Awaited<ReturnType<typeof current>>, section: number) => state.inspection.sections![section].stories!.find(story => story.kind === 'header' && story.variant === 'default')!.text
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    const format = editor.getByRole('toolbar', { name: 'Word 正文格式', exact: true }), breaks = editor.getByRole('toolbar', { name: 'Word 分页与分节', exact: true })
    const layoutTab = editor.getByRole('tab', { name: '布局', exact: true })
    const fifth = editor.getByRole('textbox', { name: '第 5 段', exact: true })
    await expect(fifth).toHaveText('Table below.', { timeout: 45000 })

    facts.phase = 'protected-boundary-refusal'
    const beforeProtected = await current(), protectedParagraph = editor.getByRole('textbox', { name: '第 3 段', exact: true })
    await layoutTab.click()
    await protectedParagraph.click(); await page.keyboard.press('Home')
    await expect(breaks.getByRole('button', { name: '在光标处分页', exact: true })).toBeDisabled()
    await expect(breaks.getByRole('button', { name: '插入连续分节', exact: true })).toBeDisabled()
    const protectedState = await current()
    expect(protectedState.bytes).toEqual(beforeProtected.bytes); expect(protectedState.binding).toEqual(beforeProtected.binding); expect(protectedState.history).toEqual(beforeProtected.history)
    expect(readFileSync(file)).toEqual(original)
    facts.protectedRefusal = { inspectionParagraph: 2, disabledControls: true, workingBytesUnchanged: true, historyUnchanged: true }

    facts.phase = 'heading-outline-navigation'
    await editor.getByRole('tab', { name: '开始', exact: true }).click()
    await fifth.click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
    await format.getByLabel('段落样式', { exact: true }).selectOption('Heading1'); await idle()
    const outline = await showOutline(editor)
    await outline.getByLabel('筛选大纲标题', { exact: true }).fill('Table')
    const heading = outline.getByRole('button', { name: '定位标题：Table below.', exact: true })
    await expect(heading).toBeVisible(); await heading.click(); await expect(heading).toHaveAttribute('aria-current', 'location')
    expect((await current()).inspection.outline).toContainEqual({ index: 4, level: 0 })

    facts.phase = 'safe-caret-page-break'
    await fifth.click(); await page.keyboard.press('Home')
    for (let index = 0; index < 5; index++) await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Control+Enter'); await idle()
    const paged = await current()
    expect(paged.inspection.paragraphs.slice(4, 6).map(paragraph => paragraph.text)).toEqual(['Table', ' below.'])
    expect(paged.inspection.paragraphs[5].style?.pageBreakBefore).toBe(true); expect(paged.inspection.sections).toHaveLength(1)
    await expect(outline.getByRole('button', { name: '定位标题：Table', exact: true })).toBeVisible()

    facts.phase = 'continuous-section-and-independent-header'
    const sixth = editor.getByRole('textbox', { name: '第 6 段', exact: true })
    await layoutTab.click()
    await sixth.click(); await page.keyboard.press('End')
    await breaks.getByRole('button', { name: '插入连续分节', exact: true }).click(); await idle()
    const sectioned = await current()
    expect(sectioned.inspection.sections).toHaveLength(2); expect(sectioned.inspection.sections![1]).toMatchObject({ startType: 'continuous', startParagraph: 6 })
    expect(headerText(sectioned, 0)).toBe('NATIVE HEADER preserve'); expect(headerText(sectioned, 1)).toBe('NATIVE HEADER preserve')
    await expect(editor.locator('[data-section-break]')).toHaveAttribute('data-section-break', '分节 · 连续')
    await outline.getByRole('button', { name: '定位第 2 节', exact: true }).click()
    const newSectionBody = editor.getByRole('textbox', { name: '第 7 段', exact: true })
    await expect(newSectionBody).toHaveText(''); await newSectionBody.fill('第二节执行内容')
    await editor.getByRole('tab', { name: '页眉页脚与分栏', exact: true }).click()
    await editor.getByLabel('页眉页脚节', { exact: true }).selectOption('1')
    await editor.getByRole('textbox', { name: '页眉文字', exact: true }).fill('第二节独立页眉')
    await editor.getByRole('textbox', { name: '页眉文字', exact: true }).press('Enter'); await idle()
    const edited = await current()
    expect(headerText(edited, 0)).toBe('NATIVE HEADER preserve'); expect(headerText(edited, 1)).toBe('第二节独立页眉')
    expect(edited.inspection.paragraphs[6].text).toBe('第二节执行内容')
    expect(edited.history.undoDepth).toBe(sectioned.history.undoDepth + 1)

    facts.phase = 'shared-history'
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await idle()
    const undone = await current(); expect(headerText(undone, 1)).toBe('NATIVE HEADER preserve'); expect(undone.inspection.paragraphs[6].text).toBe(''); expect(undone.inspection.sections).toHaveLength(2)
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await idle()
    const redone = await current(); expect(headerText(redone, 1)).toBe('第二节独立页眉'); expect(headerText(redone, 0)).toBe('NATIVE HEADER preserve')
    expect(readFileSync(file)).toEqual(original)

    facts.phase = 'save-and-preservation'
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'), savedParts = unzipSync(savedBytes)
    for (const part of Object.keys(originalParts)) if (!['word/document.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml', 'word/styles.xml'].includes(part)) expect(savedParts[part], part).toEqual(originalParts[part])
    const before = new OfficePackage(original), after = new OfficePackage(savedBytes), serializer = new XMLSerializer()
    const body = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
    const oldParagraphs = children(body(before), NS.word, 'p'), newParagraphs = children(body(after), NS.word, 'p')
    for (const index of [0, 1, 2, 3]) expect(serializer.serializeToString(newParagraphs[index])).toBe(serializer.serializeToString(oldParagraphs[index]))
    expect(serializer.serializeToString(children(body(after), NS.word, 'tbl')[0])).toBe(serializer.serializeToString(children(body(before), NS.word, 'tbl')[0]))
    const oldStyles = children(before.xml('word/styles.xml').documentElement, NS.word, '*'), newStyles = children(after.xml('word/styles.xml').documentElement, NS.word, '*')
    for (const old of oldStyles) {
      const id = old.getAttributeNS(NS.word, 'styleId')
      const retained = newStyles.find(node => node.localName === old.localName && node.getAttributeNS(NS.word, 'styleId') === id)
      expect(retained).toBeDefined(); expect(serializer.serializeToString(retained!)).toBe(serializer.serializeToString(old))
    }
    const originalIds = new Set(oldStyles.filter(node => node.localName === 'style').map(node => node.getAttributeNS(NS.word, 'styleId')))
    expect(newStyles.filter(node => node.localName === 'style' && !originalIds.has(node.getAttributeNS(NS.word, 'styleId'))).map(node => node.getAttributeNS(NS.word, 'styleId'))).toEqual(['Heading1'])
    facts.savedInspection = saved; facts.savedHistory = redone.history
    await page.screenshot({ path: join(directory, 'outline-section-saved.png'), fullPage: true })

    facts.phase = 'cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 7 段', exact: true })).toHaveText('第二节执行内容', { timeout: 45000 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})

test('Word image inserts through the picker, resizes on canvas, retains shared history and fits the outlined viewport', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-image-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '行内图片拖动与页面缩放.docx', file = join(workspace, name)
  const baseline = resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), originalParts = unzipSync(original), errors: string[] = []
  const imageName = 'word-image-direct-120x60.png', imageFile = join(directory, imageName)
  const png = auditExportPng(120, 60, (x, y) => x < 60 ? [30, 113, 184, 255] : y < 30 ? [42, 156, 105, 255] : [236, 172, 42, 255])
  writeFileSync(imageFile, png)
  const imageSha256 = createHash('sha256').update(png).digest('hex')
  const facts: Record<string, unknown> = { directory, file, baseline, status: 'running', phase: 'open', imageFile, imageSha256 }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected DOCX snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  type Snapshot = Awaited<ReturnType<typeof current>>
  const imageFrom = (state: Snapshot) => state.inspection.paragraphs.flatMap(paragraph => paragraph.images ?? []).find(image => image.name === imageName)
  const imageCount = (state: Snapshot) => state.inspection.paragraphs.reduce((count, paragraph) => count + (paragraph.images?.length ?? 0), 0)
  const layout = async () => page.locator('.office-word-editor:visible .office-word-workspace > .office-leaf-scroll').evaluate(element => ({
    clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, scrollLeft: element.scrollLeft,
    overflow: element.scrollWidth - element.clientWidth, overflowX: getComputedStyle(element).overflowX,
  }))
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    const fifth = editor.getByRole('textbox', { name: '第 5 段', exact: true })
    await expect(fifth).toHaveText('Table below.', { timeout: 45000 })
    const before = await current(), originalImageCount = imageCount(before)

    facts.phase = 'fit-and-200-percent-scroll'
    const zoom = editor.getByLabel('页面缩放', { exact: true })
    await expect(zoom).toHaveValue('fit'); await showOutline(editor)
    await expect.poll(async () => (await layout()).overflow).toBeLessThanOrEqual(2)
    const initialFit = await layout(); expect(initialFit.clientWidth).toBeGreaterThan(200)
    await zoom.selectOption('200')
    await expect.poll(async () => (await layout()).overflow).toBeGreaterThan(100)
    const viewport = editor.locator('.office-word-workspace > .office-leaf-scroll')
    await viewport.hover(); await page.mouse.wheel(300, 0)
    await expect.poll(async () => (await layout()).scrollLeft).toBeGreaterThan(0)
    const at200 = await layout()
    await zoom.selectOption('fit')
    await expect.poll(async () => (await layout()).overflow).toBeLessThanOrEqual(2)
    await expect.poll(async () => (await layout()).scrollLeft).toBeLessThanOrEqual(2)
    facts.viewport = { initialFit, at200, restoredFit: await layout(), fitTolerancePixels: 2, horizontalScrollUsedRealMouseWheel: true }
    expect((await current()).bytes).toEqual(before.bytes); expect((await current()).history).toEqual(before.history)

    facts.phase = 'actionable-page-refusal'
    await editor.getByRole('tab', { name: '布局', exact: true }).click()
    const leftMargin = editor.getByRole('spinbutton', { name: '左边距（毫米）', exact: true })
    const rightMargin = editor.getByRole('spinbutton', { name: '右边距（毫米）', exact: true })
    await leftMargin.fill('200'); await rightMargin.fill('200')
    await editor.getByRole('button', { name: '应用页面设置', exact: true }).click()
    await expect(editor.getByRole('alert')).toContainText('页边距之和必须小于纸张尺寸。')
    await expect(leftMargin).toHaveValue('200'); await expect(rightMargin).toHaveValue('200'); await idle()
    expect((await current()).bytes).toEqual(before.bytes); expect((await current()).history).toEqual(before.history)
    facts.refusal = { visible: '页边距之和必须小于纸张尺寸。', inputRetained: true, documentAndHistoryUnchanged: true }
    await leftMargin.fill(String(before.inspection.sections![0].margins.left)); await rightMargin.fill(String(before.inspection.sections![0].margins.right))

    facts.phase = 'ordinary-paragraph-image-picker'
    await editor.getByRole('tab', { name: '插入', exact: true }).click()
    await fifth.click(); await page.keyboard.press('End')
    const images = editor.getByRole('toolbar', { name: 'Word 图片操作', exact: true })
    const chooser = page.waitForEvent('filechooser')
    await images.getByRole('button', { name: '插入图片', exact: true }).click()
    await (await chooser).setFiles(imageFile)
    let picture = editor.getByRole('img', { name: imageName, exact: true })
    await expect(picture).toBeVisible(); await idle()
    await expect.poll(async () => imageCount(await current())).toBe(originalImageCount + 1)
    const inserted = await current(), insertedImage = imageFrom(inserted)!
    expect(inserted.inspection.paragraphs[4].text).toBe('Table below.')
    expect(inserted.inspection.paragraphs[5].images).toHaveLength(1)
    expect(insertedImage).toMatchObject({ name: imageName, alt: imageName, width: 31.75, height: 15.88, offset: 0 })
    expect(inserted.history.undoDepth).toBe(before.history.undoDepth + 1)
    await expect.poll(() => picture.evaluate(element => ({ complete: (element as HTMLImageElement).complete, width: (element as HTMLImageElement).naturalWidth, height: (element as HTMLImageElement).naturalHeight }))).toEqual({ complete: true, width: 120, height: 60 })

    facts.phase = 'canvas-select-and-resize-handle'
    // Use the displayed bitmap and its actual corner handle; no property-field
    // resize, direct renderer transaction, synthetic DOM pointer event or IPC edit.
    await picture.scrollIntoViewIfNeeded(); await picture.click()
    const wrapper = editor.locator(`[data-word-image-index="${insertedImage.index}"]`)
    await expect(wrapper).toHaveAttribute('data-selected', 'true')
    const handle = wrapper.getByRole('button', { name: `拖动调整图片大小：${imageName}`, exact: true })
    await expect(handle).toBeVisible()
    const rectangle = await picture.boundingBox(), grip = await handle.boundingBox()
    if (!rectangle || !grip) throw new Error('The real image or resize handle has no rendered bounds')
    const start = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }
    const end = { x: start.x + rectangle.width / 2, y: start.y + rectangle.height / 2 }
    await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 8 }); await page.mouse.up()
    await expect.poll(async () => imageFrom(await current())?.width ?? 0).toBeGreaterThan(insertedImage.width * 1.4)
    await idle()
    const resized = await current(), resizedImage = imageFrom(resized)!
    // The gesture requests 150%; up to one device-pixel pointer rounding is
    // allowed here. Native acceptance uses the exact persisted millimeters below.
    expect(Math.abs(resizedImage.width - 47.63)).toBeLessThanOrEqual(0.4)
    expect(Math.abs(resizedImage.height - 23.82)).toBeLessThanOrEqual(0.25)
    expect(Math.abs(resizedImage.width / resizedImage.height - insertedImage.width / insertedImage.height)).toBeLessThan(0.003)
    expect(resized.history.undoDepth).toBe(inserted.history.undoDepth + 1)
    const renderedAfter = await picture.boundingBox()
    expect(renderedAfter).not.toBeNull(); expect(renderedAfter!.width).toBeGreaterThan(rectangle.width * 1.4)
    facts.drag = { start, end, before: { width: insertedImage.width, height: insertedImage.height, rendered: rectangle }, after: { width: resizedImage.width, height: resizedImage.height, rendered: renderedAfter }, ratioRequested: 1.5 }

    facts.phase = 'shared-history-two-undo-two-redo'
    const undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true })
    const pictureSize = async (width: number, height: number) => expect.poll(() => picture.evaluate(element => ({ width: (element as HTMLImageElement).style.width, height: (element as HTMLImageElement).style.height }))).toEqual({ width: `${width}mm`, height: `${height}mm` })
    await undo.click(); await pictureSize(insertedImage.width, insertedImage.height); await expect(redo).toBeEnabled(); await idle()
    const undoResize = await current(); expect(undoResize.bytes).toEqual(inserted.bytes)
    await undo.click(); await expect(picture).toHaveCount(0); await expect(redo).toBeEnabled()
    if (before.history.undoDepth === 0) await expect(undo).toBeDisabled()
    await idle()
    const undoInsert = await current(); expect(undoInsert.bytes).toEqual(before.bytes); expect(imageCount(undoInsert)).toBe(originalImageCount)
    await redo.click(); await expect(picture).toBeVisible(); await pictureSize(insertedImage.width, insertedImage.height)
    await expect(undo).toBeEnabled(); await expect(redo).toBeEnabled(); await idle()
    expect((await current()).bytes).toEqual(inserted.bytes)
    await redo.click(); await pictureSize(resizedImage.width, resizedImage.height); await expect(undo).toBeEnabled(); await expect(redo).toBeDisabled(); await idle()
    const redone = await current(); expect(redone.bytes).toEqual(resized.bytes); expect(readFileSync(file)).toEqual(original)
    facts.history = { before: before.history, inserted: inserted.history, resized: resized.history, undoResize: undoResize.history, undoInsert: undoInsert.history, redone: redone.history }

    facts.phase = 'save-preserve-original-package'
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'), savedParts = unzipSync(savedBytes)
    for (const part of Object.keys(originalParts)) if (!['word/document.xml', 'word/_rels/document.xml.rels', '[Content_Types].xml'].includes(part)) expect(savedParts[part], part).toEqual(originalParts[part])
    const originalPackage = new OfficePackage(original), savedPackage = new OfficePackage(savedBytes), serializer = new XMLSerializer()
    const body = (pkg: OfficePackage) => children(pkg.xml(pkg.main()).documentElement, NS.word, 'body')[0]
    const elements = (parent: Element) => Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1)
    const oldBody = elements(body(originalPackage)), newBody = elements(body(savedPackage))
    const anchor = oldBody.indexOf(children(body(originalPackage), NS.word, 'p')[4])
    expect(anchor).toBeGreaterThanOrEqual(0); expect(newBody).toHaveLength(oldBody.length + 1)
    for (const [index, node] of oldBody.entries()) expect(serializer.serializeToString(newBody[index > anchor ? index + 1 : index]), `original body element ${index}`).toBe(serializer.serializeToString(node))
    const relationshipPart = 'word/_rels/document.xml.rels'
    const oldRelationships = children(originalPackage.xml(relationshipPart).documentElement, NS.relationship, 'Relationship'), newRelationships = children(savedPackage.xml(relationshipPart).documentElement, NS.relationship, 'Relationship')
    expect(newRelationships).toHaveLength(oldRelationships.length + 1)
    for (const node of oldRelationships) {
      const retained = newRelationships.find(candidate => candidate.getAttribute('Id') === node.getAttribute('Id'))
      expect(retained).toBeDefined(); expect(serializer.serializeToString(retained!)).toBe(serializer.serializeToString(node))
    }
    for (const node of elements(originalPackage.xml('[Content_Types].xml').documentElement)) {
      const retained = elements(savedPackage.xml('[Content_Types].xml').documentElement).find(candidate => candidate.namespaceURI === node.namespaceURI && candidate.localName === node.localName && candidate.getAttribute('PartName') === node.getAttribute('PartName') && candidate.getAttribute('Extension') === node.getAttribute('Extension'))
      expect(retained).toBeDefined(); expect(serializer.serializeToString(retained!)).toBe(serializer.serializeToString(node))
    }
    const addedParts = Object.keys(savedParts).filter(part => !(part in originalParts))
    expect(addedParts).toHaveLength(1); expect(addedParts[0]).toMatch(/^word\/media\/guoling-image-\d+\.png$/)
    expect(savedParts[addedParts[0]]).toEqual(png)
    const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
    facts.expected = {
      newImage: { name: imageName, alternativeText: imageName, inline: true, sourcePart: addedParts[0], sourceSha256: imageSha256,
        pixelWidth: 120, pixelHeight: 60, inspectionParagraphIndex: 5, nativeParagraphIndex: 6, afterText: 'Table below.', textOffset: 0,
        widthMillimeters: resizedImage.width, heightMillimeters: resizedImage.height,
        widthPoints: resizedImage.width * 72 / 25.4, heightPoints: resizedImage.height * 72 / 25.4, nativePointTolerance: 0.05 },
      originalInlineDrawingCount: descendants(body(originalPackage), wp, 'inline').length,
      expectedInlineDrawingCount: descendants(body(originalPackage), wp, 'inline').length + 1,
      originalFloatingDrawingCount: descendants(body(originalPackage), wp, 'anchor').length,
      originalBodyElementsPreserved: oldBody.length, originalPackagePartsPreserved: Object.keys(originalParts).length - 3,
      fitMaxHorizontalOverflowPixels: 2, scale200AllowsRealHorizontalScroll: true, precisePaginationClaimed: false,
    }
    facts.savedHistory = redone.history
    await page.screenshot({ path: join(directory, 'image-resized-saved.png'), fullPage: true })

    facts.phase = 'cold-open-image-and-default-fit'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true }); picture = editor.getByRole('img', { name: imageName, exact: true })
    await expect(picture).toBeVisible({ timeout: 45000 }); await expect(editor.getByLabel('页面缩放', { exact: true })).toHaveValue('fit')
    await showOutline(editor)
    await expect.poll(async () => (await layout()).overflow).toBeLessThanOrEqual(2)
    await expect.poll(() => picture.evaluate(element => ({ width: (element as HTMLImageElement).naturalWidth, height: (element as HTMLImageElement).naturalHeight }))).toEqual({ width: 120, height: 60 })
    expect((await current()).inspection).toEqual(saved); expect(errors).toEqual([])
    facts.coldFit = await layout(); facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors
    await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
