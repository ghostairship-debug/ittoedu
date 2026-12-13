import { expect, test, type BrowserContext, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createReadStream, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { XMLSerializer } from '@xmldom/xmldom'
import { children, descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { chooseM20Workspace, closeM20, launchM20, m20Evidence, m20Row } from './helpers/g20M20Harness'

const expectedSourceSha256 = '21d8355c444ab8d069f5d83dd9222aa5d2044bc33a1d94f61a4fba87954d5194'
const originalTitle = '最新原件：声速与频率', suffix = '（复核）'
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const fileHash = (path: string) => digest(readFileSync(path))
async function streamHash(path: string) { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex') }

function packageFacts(bytes: Uint8Array) {
  const pkg = new OfficePackage(bytes), main = pkg.xml(pkg.main()), body = descendants(main, NS.word, 'body')[0]
  const paragraphs = descendants(body, NS.word, 'p'), first = paragraphs[0], serializer = new XMLSerializer()
  expect(first.parentNode).toBe(body)
  const remainder = main.cloneNode(true) as Document, remainingBody = descendants(remainder, NS.word, 'body')[0]
  const removed = descendants(remainingBody, NS.word, 'p')[0]; remainingBody.removeChild(removed)
  const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
  const fonts = new Set<string>()
  for (const part of Object.keys(pkg.parts).filter(part => /^word\/[^/]+\.xml$/.test(part))) {
    for (const font of descendants(pkg.xml(part), NS.word, 'rFonts')) for (const attribute of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
      const value = font.getAttributeNS(NS.word, attribute); if (value) fonts.add(value)
    }
  }
  const firstStyle = children(first, NS.word, 'pPr')[0]
  return { pkg, firstText: textOf(first, NS.word), firstStyle: firstStyle ? serializer.serializeToString(firstStyle) : null,
    remainderXml: serializer.serializeToString(remainder),
    features: {
      fonts: [...fonts].sort(), paragraphCount: paragraphs.length,
      tables: descendants(body, NS.word, 'tbl').map(table => children(table, NS.word, 'tr').map(row => children(row, NS.word, 'tc').map(cell => textOf(cell, NS.word)))),
      drawingCount: descendants(body, NS.word, 'drawing').length,
      media: Object.keys(pkg.parts).filter(part => part.startsWith('word/media/')).sort().map(part => ({ part, sha256: digest(pkg.parts[part]) })),
      headers: Object.keys(pkg.parts).filter(part => /^word\/header[^/]*\.xml$/.test(part)).sort().map(part => ({ part, text: textOf(pkg.xml(part), NS.word) })),
      footers: Object.keys(pkg.parts).filter(part => /^word\/footer[^/]*\.xml$/.test(part)).sort().map(part => ({ part, text: textOf(pkg.xml(part), NS.word), fields: descendants(pkg.xml(part), NS.word, 'instrText').map(field => field.textContent) })),
      fractions: descendants(body, math, 'f').map(fraction => ({ numerator: descendants(fraction, math, 'num').map(node => textOf(node, math)), denominator: descendants(fraction, math, 'den').map(node => textOf(node, math)) })),
      explicitPageBreaks: descendants(body, NS.word, 'pageBreakBefore').length,
      pageSizes: descendants(body, NS.word, 'pgSz').map(size => ({ width: size.getAttributeNS(NS.word, 'w'), height: size.getAttributeNS(NS.word, 'h') })),
    } }
}

async function runtimeIdentity(app: ElectronApplication) {
  const identity = await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/package.json`)
    const fs = load('node:fs') as typeof import('node:fs'), path = load('node:path') as typeof import('node:path'), crypto = load('node:crypto') as typeof import('node:crypto')
    const { BUILD_INFO } = load('./dist-electron/main/buildInfo.js') as { BUILD_INFO: { buildId: string; builtAt: string; revision: string } }
    const html = fs.readFileSync(path.join(app.getAppPath(), 'dist-renderer/index.html'), 'utf8')
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)].map(match => 'dist-renderer/' + match[1].replace(/^\.?\//, ''))
    if (!scripts.length) throw new Error('Built renderer entry was not found.')
    const files = ['dist-electron/main/index.js', 'dist-electron/main/build-info.json', 'dist-renderer/index.html', ...scripts]
    return { pid: process.pid, packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), version: app.getVersion(), userData: app.getPath('userData'), buildInfo: BUILD_INFO,
      files: Object.fromEntries(files.map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(app.getAppPath(), file))).digest('hex')])) }
  })
  return { ...identity, executableSha256: await streamHash(identity.execPath), ...(identity.packaged ? { asarSha256: await streamHash(identity.appPath) } : {}) }
}

// Preserve both explicitly owned Electron-context traces in the unique run
// directory, on success and failure; avoid a second framework trace owner.
test.use({ trace: 'off', video: 'off' })
test('current Word GUI preserves the exact two-page source through common draft, Save, preview refresh and offline cold opening', async ({}, info) => {
  test.skip(process.platform !== 'win32'); test.setTimeout(240000)
  const entryPath = resolve('output/office-complete-20261104/g14-fidelity-entrypoints.json'), entryBytes = readFileSync(entryPath)
  const entry = JSON.parse(entryBytes.toString('utf8')) as { word: { source: string; sourceSha256: string; referencePdf: string; referencePdfSha256: string; referencePage1Sha256: string; referencePage2Sha256: string; referenceFacts: string; referenceBoundary: string } }
  const base = resolve('output/office-complete-20261104/word-fidelity-ui'); mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const fixture = { directory, workspace, profile: join(directory, 'profile') }, name = '中文原件版式复核.docx', file = join(workspace, name), source = resolve(entry.word.source)
  const captures: Record<string, unknown> = {}, traces: Array<{ path: string; sha256: string }> = [], errors: string[] = []
  const facts: Record<string, unknown> = { directory, workspace, file, source, status: 'running', phase: 'preflight', entryPath, entrySha256: digest(entryBytes), captures, traces,
    visualReviewStatus: 'pending-root-comparison', referenceBoundary: entry.word.referenceBoundary,
    visualReviewRequired: ['Chinese font shapes and spacing', 'table geometry', 'embedded image', 'header/footer and page numbers', 'OMML fraction', 'two-page pagination'],
    writeEntry: 'GUI title append, existing draft preparation, GUI Save; no service mutation or alternate writer' }
  const persist = (phase?: string) => { if (phase) facts.phase = phase; writeFileSync(join(directory, 'evidence.json'), JSON.stringify(facts, null, 2) + '\n') }
  let running: Awaited<ReturnType<typeof launchM20>> | undefined, trace: { context: BrowserContext; label: string } | undefined
  const startTrace = async (page: Page, label: string) => { await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true }); trace = { context: page.context(), label } }
  const stopTrace = async () => { if (!trace) return; const active = trace; trace = undefined; const path = join(directory, `${active.label}-trace.zip`); await active.context.tracing.stop({ path }); traces.push({ path, sha256: fileHash(path) }); persist() }
  const inspect = (page: Page) => page.evaluate(async path => {
    const snapshot = await window.desktopAPI.officeDocument!({ type: 'office-document.open', path, draft: true })
    if (!snapshot || snapshot.inspection.format !== 'docx') throw new Error('Expected the current DOCX draft snapshot.')
    return { binding: snapshot.binding, history: snapshot.history, draftDirty: snapshot.draftDirty, bytes: Array.from(snapshot.bytes), firstText: snapshot.inspection.paragraphs[0]?.text }
  }, file)
  const previewFor = (page: Page) => page.locator('.docx-file-preview').filter({ visible: true })
  const ready = async (preview: Locator, page: number, hash: string) => {
    await expect(preview).toBeVisible({ timeout: 60000 }); await expect(preview).toContainText(`第 ${page} / 2 页`, { timeout: 60000 })
    await expect(preview).toHaveAttribute('data-source-sha256', hash, { timeout: 60000 })
    await expect(preview.locator('.docx-file-preview__paper')).toHaveAttribute('data-ready', 'true', { timeout: 60000 })
    await expect(preview.getByRole('alert')).toHaveCount(0)
  }
  const capturePages = async (page: Page, label: string, hash: string) => {
    const preview = previewFor(page), result: Array<{ page: number; canvasPath: string; canvasSha256: string; windowPath: string; windowSha256: string; width: number; height: number; pixelRatio: number; css: { width: number; height: number } }> = []
    await preview.getByRole('spinbutton', { name: '转到 Word 页码', exact: true }).fill('1')
    for (const number of [1, 2]) {
      if (number === 2) await preview.getByRole('button', { name: '下一页', exact: true }).click()
      await ready(preview, number, hash)
      const data = await preview.locator('canvas').evaluate(node => { const canvas = node as HTMLCanvasElement, box = canvas.getBoundingClientRect(); return { png: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, pixelRatio: devicePixelRatio, css: { width: box.width, height: box.height } } })
      expect(data.width).toBeGreaterThan(100); expect(data.height).toBeGreaterThan(100)
      const png = Buffer.from(data.png.split(',')[1], 'base64'), canvasPath = join(directory, `${label}-page-${number}-canvas.png`), windowPath = join(directory, `${label}-page-${number}-window.png`)
      writeFileSync(canvasPath, png); await page.screenshot({ path: windowPath, fullPage: true })
      const { png: _png, ...geometry } = data
      result.push({ page: number, canvasPath, canvasSha256: digest(png), windowPath, windowSha256: fileHash(windowPath), ...geometry })
      captures[label] = { sourceSha256: hash, engine: await preview.locator('.docx-file-preview__footer').innerText(), pages: result }; persist()
    }
    expect(result[0].canvasSha256).not.toBe(result[1].canvasSha256)
    return result
  }
  try {
    expect(entry.word.sourceSha256).toBe(expectedSourceSha256)
    const original = readFileSync(source); expect(digest(original)).toBe(expectedSourceSha256)
    const referencePath = resolve(entry.word.referenceFacts), reference = JSON.parse(readFileSync(referencePath, 'utf8')) as { sourceSha256: string; images: string[]; pages: unknown[]; note: string }
    expect(reference.sourceSha256).toBe(expectedSourceSha256); expect(reference.pages).toHaveLength(2)
    expect(fileHash(resolve(entry.word.referencePdf))).toBe(entry.word.referencePdfSha256)
    expect(reference.images.map(fileHash)).toEqual([entry.word.referencePage1Sha256, entry.word.referencePage2Sha256])
    facts.reference = { factsPath: referencePath, factsSha256: fileHash(referencePath), sourceSha256: reference.sourceSha256, pdfPath: resolve(entry.word.referencePdf), pdfSha256: entry.word.referencePdfSha256,
      pages: reference.images.map((path, index) => ({ page: index + 1, path, sha256: fileHash(path) })), comparison: 'Historical independent LibreOffice output; actual product engine is recorded per capture. The trusted native Word output and current visual qualification are reviewed separately.' }
    const before = packageFacts(original)
    expect(before.pkg.main()).toBe('word/document.xml'); expect(before.firstText).toBe(originalTitle)
    expect(before.features.tables).toHaveLength(1); expect(before.features.drawingCount).toBe(1)
    expect(before.features.fractions).toEqual([{ numerator: ['λ'], denominator: ['T'] }])
    expect(before.features.fonts).toContain('Microsoft YaHei')
    facts.sourceFeatures = { ...before.features, firstText: before.firstText, nonFirstMainStructureSha256: digest(before.remainderXml), firstParagraphStyleSha256: digest(before.firstStyle ?? '') }
    copyFileSync(source, file); expect(fileHash(file)).toBe(expectedSourceSha256); persist('launch-current-build')

    running = await launchM20(fixture, { visible: true }); let { app, page } = running
    page.on('pageerror', error => errors.push(error.message)); await startTrace(page, 'warm')
    const initialRuntime = await runtimeIdentity(app); facts.runtime = initialRuntime
    expect(initialRuntime.buildInfo.buildId).not.toBe('source-unbuilt')
    expect(resolve(initialRuntime.userData).toLowerCase()).toBe(resolve(fixture.profile).toLowerCase())
    persist('original-two-page-layout')
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    let editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 1 段', exact: true })).toHaveText(originalTitle, { timeout: 45000 })
    await expect(editor.getByRole('switch', { name: '自动保存', exact: true })).not.toBeChecked()
    const initial = await inspect(page)
    await editor.getByRole('tab', { name: '视图', exact: true }).click()
    await editor.getByRole('button', { name: '版式预览', exact: true }).click()
    await ready(previewFor(page), 1, expectedSourceSha256)
    await capturePages(page, 'original', expectedSourceSha256)
    expect(fileHash(file)).toBe(expectedSourceSha256); expect(fileHash(source)).toBe(expectedSourceSha256)

    persist('gui-append-and-common-draft')
    await page.getByRole('button', { name: '返回正文编辑', exact: true }).click()
    editor = page.locator('.office-word-editor').filter({ visible: true })
    const title = editor.getByRole('textbox', { name: '第 1 段', exact: true })
    await title.click(); await title.press('End'); await page.keyboard.insertText(suffix)
    await expect(title).toHaveText(originalTitle + suffix)
    await expect(editor.locator('.office-leaf-status')).toHaveText('有未保存修改')
    expect(fileHash(file)).toBe(expectedSourceSha256)
    // The actual layout button calls the existing prepareOfficeFiles/flush path.
    // It stages one common draft; it is not an implicit file save.
    await editor.getByRole('tab', { name: '视图', exact: true }).click()
    await editor.getByRole('button', { name: '版式预览', exact: true }).click()
    await expect(previewFor(page)).toBeVisible({ timeout: 60000 })
    await expect(previewFor(page)).toContainText('未保存稿')
    const draft = await inspect(page), draftHash = digest(Uint8Array.from(draft.bytes))
    expect(draft.firstText).toBe(originalTitle + suffix); expect(draft.draftDirty).toBe(true)
    expect(draft.binding.fileVersion).toMatch(/^office-draft:/)
    expect(draft.history.undoDepth).toBe(initial.history.undoDepth + 1)
    expect(draftHash).not.toBe(expectedSourceSha256)
    await ready(previewFor(page), 1, draftHash); await expect(previewFor(page)).toContainText('未保存稿')
    expect(fileHash(file)).toBe(expectedSourceSha256); expect(fileHash(source)).toBe(expectedSourceSha256)
    facts.draft = { binding: draft.binding, hash: draftHash, history: draft.history, firstText: draft.firstText, physicalCopySha256: fileHash(file), sourceSha256: fileHash(source) }

    persist('gui-save-and-layout-refresh')
    await previewFor(page).getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => fileHash(file)).not.toBe(expectedSourceSha256)
    await expect(previewFor(page)).not.toContainText('未保存稿')
    const savedBytes = readFileSync(file), savedHash = digest(savedBytes), saved = packageFacts(savedBytes)
    expect(saved.firstText).toBe(originalTitle + suffix); expect(saved.firstStyle).toBe(before.firstStyle)
    expect(saved.remainderXml).toBe(before.remainderXml)
    expect(Object.keys(saved.pkg.parts).sort()).toEqual(Object.keys(before.pkg.parts).sort())
    const changedParts = Object.keys(before.pkg.parts).filter(part => !Buffer.from(before.pkg.parts[part]).equals(Buffer.from(saved.pkg.parts[part]))).sort()
    expect(changedParts).toEqual(['word/document.xml'])
    const preservedParts = Object.keys(before.pkg.parts).filter(part => part !== 'word/document.xml').sort().map(part => {
      expect(saved.pkg.parts[part]).toEqual(before.pkg.parts[part]); return { part, sha256: digest(saved.pkg.parts[part]) }
    })
    const savedSnapshot = await inspect(page); expect(savedSnapshot.draftDirty).toBe(false); expect(savedSnapshot.firstText).toBe(originalTitle + suffix)
    facts.saved = { path: file, sha256: savedHash, binding: savedSnapshot.binding, changedParts, preservedParts, features: saved.features, nonFirstMainStructureSha256: digest(saved.remainderXml), firstParagraphStyleSha256: digest(saved.firstStyle ?? '') }
    facts.independentSavedReferenceCommand = ['node', resolve('output/goal-correction-20261102/word-independent-tools/convert.mjs'), '--source', file, '--out', join(directory, 'independent-saved-reference'), '--expected-sha256', savedHash]
    await previewFor(page).getByRole('button', { name: '重新载入', exact: true }).click()
    await ready(previewFor(page), 1, savedHash)
    const warmPages = await capturePages(page, 'saved', savedHash)
    expect(fileHash(file)).toBe(savedHash); expect(fileHash(source)).toBe(expectedSourceSha256)

    persist('new-pid-offline-cold-opening')
    await stopTrace(); await closeM20(app); running = undefined
    running = await launchM20(fixture, { visible: true }); ({ app, page } = running)
    page.on('pageerror', error => errors.push(error.message)); await startTrace(page, 'cold')
    const coldRuntime = await runtimeIdentity(app); facts.coldRuntime = coldRuntime
    expect(coldRuntime.pid).not.toBe(initialRuntime.pid)
    expect(coldRuntime.buildInfo).toEqual(initialRuntime.buildInfo); expect(coldRuntime.files).toEqual(initialRuntime.files)
    expect(coldRuntime.executableSha256).toBe(initialRuntime.executableSha256); expect(coldRuntime.asarSha256).toBe(initialRuntime.asarSha256)
    await app.evaluate(({ session }) => {
      session.defaultSession.enableNetworkEmulation({ offline: true })
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
    })
    await page.context().setOffline(true)
    facts.offline = { chromiumOffline: true, electronHttpHttpsBlocked: true, hostNetworkDisabled: false, nativeConverterNetworkSandboxClaimed: false, profile: fixture.profile, coldScope: 'new process, same isolated acceptance profile' }
    await chooseM20Workspace(app, page, workspace); await m20Row(page, name).dblclick()
    editor = page.locator('.office-word-editor').filter({ visible: true })
    await expect(editor.getByRole('textbox', { name: '第 1 段', exact: true })).toHaveText(originalTitle + suffix, { timeout: 45000 })
    await editor.getByRole('tab', { name: '视图', exact: true }).click()
    await editor.getByRole('button', { name: '版式预览', exact: true }).click()
    await ready(previewFor(page), 1, savedHash)
    const coldPages = await capturePages(page, 'cold-offline', savedHash)
    expect(coldPages.map(({ width, height, pixelRatio }) => ({ width, height, pixelRatio }))).toEqual(warmPages.map(({ width, height, pixelRatio }) => ({ width, height, pixelRatio })))
    expect(fileHash(file)).toBe(savedHash); expect(fileHash(source)).toBe(expectedSourceSha256); expect(errors).toEqual([])
    await stopTrace()
    facts.status = 'passed'; facts.phase = 'complete'; facts.errors = errors; facts.finalSourceSha256 = fileHash(source); facts.finalSavedSha256 = fileHash(file)
    facts.acceptanceBoundary = 'GUI/draft/save/part-preservation/offline-cold checks passed; fidelity comparison of the captured pages still requires root visual review and a separate reference for saved.sha256.'
    await m20Evidence(info, fixture, page, facts)
  } catch (error) {
    facts.status = 'failed'; facts.failure = error instanceof Error ? error.message : String(error); facts.errors = errors
    await stopTrace().catch(reason => { facts.traceFailure = String(reason) })
    if (running) await m20Evidence(info, fixture, running.page, facts, error)
    else persist()
    throw error
  } finally { if (running) await closeM20(running.app) }
})
