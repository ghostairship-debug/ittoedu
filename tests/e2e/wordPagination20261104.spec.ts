import { test, expect, type ElectronApplication, type Locator } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { createDocx, editDocx, inspectDocx } from '../../src/main/workbench/office/docxContent'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { launchM20, chooseM20Workspace, m20Row, closeM20, m20Evidence } from './helpers/g20M20Harness'

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
async function runtime(app: ElectronApplication) {
  return app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/package.json`)
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; revision: string; builtAt: string } }
    const html = fs.readFileSync(path.join(app.getAppPath(), 'dist-renderer/index.html'), 'utf8')
    const entries = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)].map(match => 'dist-renderer/' + match[1].replace(/^\.?\//, ''))
    if (!entries.length) throw new Error('Built renderer entry missing')
    return { pid: process.pid, execPath: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged, buildInfo: BUILD_INFO,
      files: Object.fromEntries(['dist-electron/main/index.js', 'dist-electron/main/build-info.json', 'dist-renderer/index.html', ...entries].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), file))).digest('hex')])) }
  })
}
async function pageBoxes(editor: Locator) {
  return editor.evaluate(element => {
    const paper = element.querySelector<HTMLElement>('.office-word-paper')!, body = element.querySelector<HTMLElement>('[data-word-kernel="prosemirror"]')!
    const pages = [...paper.querySelectorAll<HTMLElement>('[data-word-editing-page]')].map(page => { const box = page.getBoundingClientRect(); return { page: Number(page.dataset.wordEditingPage), top: box.top, bottom: box.bottom, height: box.height, width: box.width } })
    const scale = paper.getBoundingClientRect().width / Number.parseFloat(getComputedStyle(paper).width)
    const top = Number.parseFloat(getComputedStyle(paper).paddingTop) * scale, bottom = Number.parseFloat(getComputedStyle(paper).paddingBottom) * scale
    const blocks = [...body.children].filter(child => !child.classList.contains('office-word-page-space')).map(child => {
      const box = child.getBoundingClientRect(), owner = pages.find(page => box.top >= page.top + top - 1.5 && box.bottom <= page.bottom - bottom + 1.5)
      return { kind: child.tagName, paragraph: child.getAttribute('data-paragraph-index'), top: box.top, bottom: box.bottom, page: owner?.page ?? null }
    })
    return { pages, blocks, pageCount: pages.length, gaps: body.querySelectorAll(':scope > .office-word-page-space').length }
  })
}

test('Word whole-block editing pages preserve one document/History through navigation, zoom, editing, save and offline cold open', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(180000)
  const root = resolve('output/office-complete-20261104/word-pagination-ui'); mkdirSync(root, { recursive: true })
  const directory = mkdtempSync(join(root, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const f = { directory, workspace, profile: join(directory, 'profile') }, name = '整块分页与普通对象.docx', file = join(workspace, name)
  const imageSource = resolve('output/office-complete-20261104/word-image-ui/run-HnhEkK/workspace/行内图片拖动与页面缩放.docx')
  const sourceImageParts = unzipSync(readFileSync(imageSource)), media = sourceImageParts['word/media/guoling-image-1.png']
  expect(hash(media)).toBe('f7e7e2ad218d626e05c1f0122277b437b8c73efffa370b761a6256d9e515936a')
  const blocks: Parameters<typeof createDocx>[0]['blocks'] = [{ type: 'paragraph', heading: 'title', text: '分页编辑验证' }]
  for (let index = 1; index <= 48; index++) {
    blocks.push({ type: 'paragraph', text: `正文 ${index}：持续编辑保留同一份文稿。页面之间只插入显示留白，人工文字修改、撤销和保存仍由共同草稿处理。` })
    if (index === 18) blocks.push({ type: 'table', rows: [['任务', '状态'], ['原件表格', '完整保留'], ['共同草稿', '同一 History']] })
  }
  const pkg = new OfficePackage(await createDocx({ format: 'docx', operation: 'create', blocks })), fixtureInspection = inspectDocx(pkg)
  const paragraph = (prefix: string) => fixtureInspection.paragraphs.find(value => value.text.startsWith(prefix))!.index
  editDocx(pkg, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraphStyle', index: paragraph('正文 5：'), style: { list: 'decimal', keepNext: true } },
    { type: 'paragraphStyle', index: paragraph('正文 6：'), style: { list: 'decimal' } },
    { type: 'paragraphStyle', index: paragraph('正文 12：'), style: { pageBreakBefore: true } },
    { type: 'insertImage', after: paragraph('正文 8：'), name: '分页行内图.png', mime: 'image/png', base64: Buffer.from(media).toString('base64'), width: 60, height: 30 },
  ] })
  const original = pkg.save(), baseline = join(directory, 'baseline.docx'); writeFileSync(baseline, original); writeFileSync(file, original)
  const beforePackage = new OfficePackage(original), beforeInspection = inspectDocx(beforePackage), originalSha = hash(original)
  expect(beforeInspection.paragraphs.every(value => value.paginationSafe)).toBe(true)
  const longName = '超长块回退.docx', columnsName = '两栏回退.docx', complexName = '浮动图复杂原件回退.docx'
  writeFileSync(join(workspace, longName), await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '超长段落保留完整内容。'.repeat(1500) }] }))
  const columns = new OfficePackage(original); editDocx(columns, { format: 'docx', operation: 'edit', edits: [{ type: 'sectionColumns', section: 0, count: 2, space: 10 }] }); writeFileSync(join(workspace, columnsName), columns.save())
  copyFileSync(resolve('output/office-coedit-20261103/native-word-excel/run-7XZpTR/complex-original.docx'), join(workspace, complexName))
  const fallbackHashes = Object.fromEntries([longName, columnsName, complexName].map(name => [name, hash(readFileSync(join(workspace, name)))]))
  const facts: Record<string, unknown> = { status: 'running', phase: 'open', directory, file, baseline, originalSha256: originalSha, imageSource, imageSha256: hash(media), nativeImeClaimed: false, layoutScope: 'whole-block HTML editing pages; native Word page-count equality is not claimed' }
  const errors: string[] = []; let running: Awaited<ReturnType<typeof launchM20>> | undefined = await launchM20(f, { visible: true }), { app, page } = running
  let trace = true; await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true }); page.on('pageerror', error => errors.push(error.message))
  const current = async () => page.evaluate(async path => {
    const value = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!value || value.inspection.format !== 'docx') throw new Error('Expected Word draft')
    return { binding: value.binding, inspection: value.inspection, history: value.history, dirty: value.draftDirty, bytes: Array.from(value.bytes) }
  }, file)
  const ready = async (editor: Locator) => {
    await expect(editor.locator('.office-word-paper')).toHaveAttribute('data-word-pagination', 'paginated', { timeout: 45000 })
    await expect(editor.getByRole('navigation', { name: 'Word 编辑页导航' })).toHaveAttribute('aria-busy', 'false')
    const boxes = await pageBoxes(editor); expect(boxes.pageCount).toBeGreaterThan(2); expect(boxes.gaps).toBe(boxes.pageCount - 1); expect(boxes.blocks.every(block => block.page !== null)).toBe(true)
    return boxes
  }
  try {
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true }); await expect(editor.getByRole('textbox', { name: '第 1 段', exact: true })).toHaveText('分页编辑验证', { timeout: 45000 })
    const identity = await runtime(app); facts.runtime = identity; expect(identity.buildInfo.buildId).not.toBe('source-unbuilt')
    const first = await ready(editor), before = await current(); facts.initialPages = first
    await page.screenshot({ path: join(directory, 'initial-pages.png'), fullPage: true })
    facts.phase = 'navigation-zoom-no-write'
    await editor.getByRole('button', { name: '下一编辑页', exact: true }).click(); await expect(editor.getByLabel('转到编辑页', { exact: true })).toHaveValue('2')
    await page.screenshot({ path: join(directory, 'second-page.png'), fullPage: true })
    for (const zoom of ['75', '200', 'fit']) { await editor.getByLabel('页面缩放', { exact: true }).selectOption(zoom); expect((await ready(editor)).pageCount).toBe(first.pageCount) }
    await editor.getByRole('checkbox', { name: '分页编辑', exact: true }).uncheck(); await expect(editor.locator('.office-word-page-space')).toHaveCount(0)
    await editor.getByRole('checkbox', { name: '分页编辑', exact: true }).check(); await ready(editor)
    const unchanged = await current(); expect(unchanged.bytes).toEqual(before.bytes); expect(unchanged.history).toEqual(before.history); expect(hash(readFileSync(file))).toBe(originalSha)

    facts.phase = 'explicit-continuous-fallbacks'
    for (const [fallback, message] of [[longName, '超过一页正文高度'], [columnsName, '多栏'], [complexName, '结构']] as const) {
      await m20Row(page, fallback).dblclick(); const fallbackEditor = page.locator('.office-word-editor').filter({ visible: true })
      await expect(fallbackEditor.getByRole('navigation', { name: 'Word 编辑页导航' })).toContainText(message, { timeout: 45000 })
      await expect(fallbackEditor.locator('[data-word-editing-page]')).toHaveCount(0); await expect(fallbackEditor.locator('.office-word-page-space')).toHaveCount(0)
      await fallbackEditor.getByRole('tab', { name: '视图', exact: true }).click()
      await expect(fallbackEditor.getByRole('button', { name: '版式预览', exact: true })).toBeEnabled()
      expect(hash(readFileSync(join(workspace, fallback)))).toBe(fallbackHashes[fallback])
    }
    await m20Row(page, name).dblclick(); editor = page.locator('.office-word-editor').filter({ visible: true }); await ready(editor)
    facts.phase = 'real-text-common-draft'
    const title = editor.getByRole('textbox', { name: '第 1 段', exact: true }); await title.scrollIntoViewIfNeeded(); await title.click(); await page.keyboard.press('End'); await page.keyboard.insertText('（人工复核）')
    await expect(title).toHaveText('分页编辑验证（人工复核）'); await ready(editor); expect(hash(readFileSync(file))).toBe(originalSha)
    await editor.getByRole('tab', { name: '视图', exact: true }).click()
    await editor.getByRole('button', { name: '版式预览', exact: true }).click()
    const preview = page.locator('.docx-file-preview').filter({ visible: true }); await expect(preview).toContainText('未保存稿', { timeout: 60000 })
    const draft = await current(); expect(draft.dirty).toBe(true); expect(draft.history.undoDepth).toBe(before.history.undoDepth + 1); expect(draft.inspection.paragraphs).toHaveLength(before.inspection.paragraphs.length); expect(hash(readFileSync(file))).toBe(originalSha)
    await page.getByRole('button', { name: '返回正文编辑', exact: true }).click(); editor = page.locator('.office-word-editor').filter({ visible: true }); await ready(editor)
    await editor.getByRole('button', { name: '撤销', exact: true }).click(); await expect(title).toHaveText('分页编辑验证'); await ready(editor); expect((await current()).bytes).toEqual(before.bytes)
    await editor.getByRole('button', { name: '重做', exact: true }).click(); await expect(title).toHaveText('分页编辑验证（人工复核）'); await ready(editor); expect((await current()).bytes).toEqual(draft.bytes)
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await expect.poll(() => hash(readFileSync(file))).not.toBe(originalSha); await expect(editor.locator('.office-leaf-status')).toHaveText('已保存')
    const saved = readFileSync(file), savedSha = hash(saved), savedPackage = new OfficePackage(saved), serializer = new XMLSerializer()
    expect(Object.keys(savedPackage.parts).sort()).toEqual(Object.keys(beforePackage.parts).sort())
    const changedParts = Object.keys(beforePackage.parts).filter(part => hash(beforePackage.parts[part]) !== hash(savedPackage.parts[part])); expect(changedParts).toEqual([beforePackage.main()])
    const bodyNodes = (value: OfficePackage) => Array.from(descendants(value.xml(value.main()), NS.word, 'body')[0].childNodes)
    const oldNodes = bodyNodes(beforePackage), newNodes = bodyNodes(savedPackage); expect(newNodes).toHaveLength(oldNodes.length)
    const target = oldNodes.findIndex(node => node.nodeType === 1 && (node as Element).namespaceURI === NS.word && (node as Element).localName === 'p')
    oldNodes.forEach((node, index) => { if (index !== target) expect(serializer.serializeToString(newNodes[index])).toBe(serializer.serializeToString(node)) })
    const oldParagraph = oldNodes[target] as Element, newParagraph = newNodes[target] as Element
    expect(Array.from(newParagraph.attributes).map(value => [value.name, value.value])).toEqual(Array.from(oldParagraph.attributes).map(value => [value.name, value.value]))
    expect(descendants(newParagraph, NS.word, 'pPr').map(value => serializer.serializeToString(value))).toEqual(descendants(oldParagraph, NS.word, 'pPr').map(value => serializer.serializeToString(value)))
    expect(inspectDocx(savedPackage).paragraphs[0].text).toBe('分页编辑验证（人工复核）')
    expect(hash(readFileSync(baseline))).toBe(originalSha); const warm = await ready(editor)
    facts.saved = { sha256: savedSha, changedParts, paragraphCount: draft.inspection.paragraphs.length, pages: warm, history: (await current()).history, otherBodyNodesPreserved: oldNodes.length - 1 }
    await page.context().tracing.stop({ path: join(directory, 'warm-trace.zip') }); trace = false; await closeM20(app); running = undefined

    facts.phase = 'new-pid-offline-cold'
    running = await launchM20(f, { visible: true }); ({ app, page } = running); page.on('pageerror', error => errors.push(error.message)); await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true }); trace = true
    const cold = await runtime(app); facts.coldRuntime = cold; expect(cold.pid).not.toBe(identity.pid); expect(cold.buildInfo).toEqual(identity.buildInfo); expect(cold.files).toEqual(identity.files)
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))); await page.context().setOffline(true)
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick(); editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 1 段', exact: true })).toHaveText('分页编辑验证（人工复核）', { timeout: 45000 }); expect((await ready(editor)).pageCount).toBe(warm.pageCount)
    expect(hash(readFileSync(file))).toBe(savedSha); expect(hash(readFileSync(baseline))).toBe(originalSha); expect(errors).toEqual([])
    await page.context().tracing.stop({ path: join(directory, 'cold-trace.zip') }); trace = false
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; facts.offline = { electronHttpHttpsBlocked: true, chromiumOffline: true, hostNetworkDisabled: false }
    await m20Evidence(info, f, page, facts)
  } catch (error) {
    if (trace) await page.context().tracing.stop({ path: join(directory, 'failure-trace.zip') }).catch(() => undefined)
    facts.errors = errors; if (running) await m20Evidence(info, f, page, facts, error); else writeFileSync(join(directory, 'evidence.json'), JSON.stringify({ ...facts, status: 'failed', failure: String(error) }, null, 2))
    throw error
  } finally { if (running) await closeM20(running.app) }
})
