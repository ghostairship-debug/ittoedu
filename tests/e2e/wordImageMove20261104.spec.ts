import { test, expect } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

test('Word image moves from the canvas quick bar across ordinary text and a whole table with shared History and cold preservation', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-image-move-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '原有行内图片上移下移.docx', file = join(workspace, name)
  const baseline = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/workspace/行内图片拖动与页面缩放.docx')
  copyFileSync(baseline, file)
  const original = readFileSync(file), originalParts = unzipSync(original), hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'), errors: string[] = []
  const imageName = 'word-image-direct-120x60.png', imagePart = 'word/media/guoling-image-1.png', baselineSha256 = hash(original)
  const expected = { movedImage: { index: 1, name: imageName, alternativeText: imageName, sourcePart: imagePart,
    sourceSha256: 'f7e7e2ad218d626e05c1f0122277b437b8c73efffa370b761a6256d9e515936a',
    originalInspectionParagraphIndex: 5, originalNativeParagraphIndex: 6, raisedInspectionParagraphIndex: 4, raisedNativeParagraphIndex: 5,
    inspectionParagraphIndex: 9, nativeParagraphIndex: 10, textOffset: 0, previousParagraphText: 'B2', previousTopLevelBlock: 'table',
    widthMillimeters: 47.63, heightMillimeters: 23.82, widthPoints: 47.63 * 72 / 25.4, heightPoints: 23.82 * 72 / 25.4, nativePointTolerance: 0.05 },
    originalInlineDrawingCount: 1, expectedInlineDrawingCount: 1, originalFloatingDrawingCount: 1, expectedFloatingDrawingCount: 1,
    tableTexts: [['A1', 'B1'], ['A2', 'B2']], paragraphCountUnchanged: true, onlyMainPartChanged: true, movedParagraphSubtreeUnchanged: true }
  const facts: Record<string, unknown> = { directory, file, baseline, baselineSha256, expected, status: 'running', phase: 'open' }
  const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', originalPackage = new OfficePackage(original), serializer = new XMLSerializer()
  const bodyElements = (pkg: OfficePackage) => Array.from(descendants(pkg.xml(pkg.main()), NS.word, 'body')[0].childNodes).filter((node): node is Element => node.nodeType === 1)
  const originalElements = bodyElements(originalPackage), originalImage = descendants(originalPackage.xml(originalPackage.main()), NS.word, 'drawing')[1].parentNode!.parentNode! as Element
  const originalImageBlock = originalElements.indexOf(originalImage), originalElementXml = originalElements.map(node => serializer.serializeToString(node))
  const preserved = (bytes: Uint8Array, imageBlock: number) => {
    const pkg = new OfficePackage(bytes), parts = pkg.parts, expectedElements = [...originalElementXml]
    const [imageXml] = expectedElements.splice(originalImageBlock, 1); expectedElements.splice(imageBlock, 0, imageXml)
    expect(bodyElements(pkg).map(node => serializer.serializeToString(node))).toEqual(expectedElements)
    expect(Object.keys(parts).sort()).toEqual(Object.keys(originalParts).sort())
    for (const part of Object.keys(originalParts).filter(part => part !== originalPackage.main())) expect(parts[part], part).toEqual(originalParts[part])
    expect(descendants(pkg.xml(pkg.main()), WP, 'inline')).toHaveLength(1); expect(descendants(pkg.xml(pkg.main()), WP, 'anchor')).toHaveLength(1)
    expect(hash(parts[imagePart])).toBe(expected.movedImage.sourceSha256)
  }
  let { app, page } = await launchM20(f, { visible: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const state = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!state || state.inspection.format !== 'docx') throw new Error('Expected Word snapshot')
    return { binding: state.binding, inspection: state.inspection, history: state.history, bytes: Array.from(state.bytes) }
  }, file)
  type Snapshot = Awaited<ReturnType<typeof current>>
  const paragraphOf = (state: Snapshot) => state.inspection.paragraphs.find(paragraph => paragraph.images?.some(image => image.name === imageName))!
  const idle = async () => expect(page.locator('.office-word-editor').filter({ visible: true })).toHaveAttribute('aria-busy', 'false')
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true }), picture = editor.getByRole('img', { name: imageName, exact: true })
    await expect(picture).toBeVisible({ timeout: 45000 })
    const before = await current(), undo = editor.getByRole('button', { name: '撤销', exact: true }), redo = editor.getByRole('button', { name: '重做', exact: true })
    expect(paragraphOf(before).index).toBe(5); expect(paragraphOf(before).images![0]).toMatchObject({ index: 1, part: imagePart, name: imageName, width: 47.63, height: 23.82, offset: 0 })
    const tools = page.getByRole('toolbar', { name: '选中内容快捷工具', exact: true })
    const displayedParagraph = async (index: number) => expect.poll(() => picture.evaluate(element => element.closest('[data-paragraph-index]')?.getAttribute('data-paragraph-index'))).toBe(String(index))
    const move = async (direction: 'up' | 'down', paragraph: number, prior: Snapshot) => {
      await picture.scrollIntoViewIfNeeded(); await picture.click()
      const button = tools.getByRole('button', { name: direction === 'up' ? '上移图片' : '下移图片', exact: true })
      await expect(button).toBeEnabled(); await button.click(); await displayedParagraph(paragraph); await idle()
      const state = await current(); expect(paragraphOf(state).index).toBe(paragraph); expect(state.history.undoDepth).toBe(prior.history.undoDepth + 1)
      expect(paragraphOf(state).images![0]).toEqual(paragraphOf(before).images![0]); expect(state.inspection.paragraphs).toHaveLength(before.inspection.paragraphs.length)
      expect(readFileSync(file)).toEqual(original); return state
    }

    facts.phase = 'canvas-up-one-ordinary-paragraph'
    const raised = await move('up', 4, before); preserved(Uint8Array.from(raised.bytes), originalImageBlock - 1)
    expect(raised.inspection.paragraphs[5].text).toBe('Table below.')

    facts.phase = 'shared-undo-redo'
    await undo.click(); await displayedParagraph(5); await expect(redo).toBeEnabled(); await idle()
    const undone = await current(); expect(undone.bytes).toEqual(before.bytes); expect(undone.history.undoDepth).toBe(before.history.undoDepth)
    await redo.click(); await displayedParagraph(4); await expect(redo).toBeDisabled(); await idle()
    const redone = await current(); expect(redone.bytes).toEqual(raised.bytes); expect(redone.history.undoDepth).toBe(raised.history.undoDepth)

    facts.phase = 'canvas-down-through-text-and-table'
    const restored = await move('down', 5, redone); preserved(Uint8Array.from(restored.bytes), originalImageBlock)
    const lowered = await move('down', 9, restored); preserved(Uint8Array.from(lowered.bytes), originalImageBlock + 1)
    expect(lowered.inspection.paragraphs.slice(4, 10).map(paragraph => paragraph.text)).toEqual(['Table below.', 'A1', 'B1', 'A2', 'B2', ''])
    expect(lowered.history.undoDepth).toBe(before.history.undoDepth + 3)
    facts.history = { before: before.history, raised: raised.history, undone: undone.history, redone: redone.history, restored: restored.history, lowered: lowered.history }

    facts.phase = 'save-and-exact-subtree-preservation'
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const savedBytes = readFileSync(file), saved = inspectOfficeContent(savedBytes, 'docx'); preserved(savedBytes, originalImageBlock + 1)
    expect(saved).toEqual(lowered.inspection); expect(hash(readFileSync(baseline))).toBe(baselineSha256)
    facts.savedInspection = saved; facts.savedSha256 = hash(savedBytes); facts.originalOtherPartsPreserved = Object.keys(originalParts).filter(part => part !== originalPackage.main())
    await page.screenshot({ path: join(directory, 'image-moved-after-table.png'), fullPage: true })

    facts.phase = 'cold-open'
    const pid = app.process().pid; await closeM20(app); ({ app, page } = await launchM20(f, { visible: true })); expect(app.process().pid).not.toBe(pid)
    page.on('pageerror', error => errors.push(error.message)); await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true }); picture = editor.getByRole('img', { name: imageName, exact: true })
    await expect(picture).toBeVisible({ timeout: 45000 }); await displayedParagraph(9)
    const cold = await current(); expect(cold.inspection).toEqual(saved); expect(cold.history.undoDepth).toBe(lowered.history.undoDepth); expect(errors).toEqual([])
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; await m20Evidence(info, f, page, facts)
  } catch (error) { facts.errors = errors; await m20Evidence(info, f, page, facts, error); throw error }
  finally { await closeM20(app) }
})
