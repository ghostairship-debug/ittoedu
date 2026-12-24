// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ExcelJS from 'exceljs'
import { build } from 'esbuild'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxKey, serializeGlx } from '../../src/core/glx/container'
import { LinkageConflictError } from '../../src/core/office/linkage'
import { applyGuolingLinkage } from '../../src/core/v2/guolingLinkage'
import { textTarget } from '../../src/core/v2/guolingLinkageTargets'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyExternal, compareExternal } from '../../src/main/workbench/glx/GlxExternal'
import { originals } from '../../src/main/workbench/glx/glxExternalMerge'
import { installExternalSession } from '../../src/main/workbench/glx/glxExternalSession'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { projectEmbeddedOfficeOffThread, projectEmbeddedWorkbookOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { confirmPosterSave, exportPosterStandalone, inspectPosterPage, openPosterOffline,
  posterExportCovers, preparePosterAssembly } from '../../src/main/workbench/glx/posterAssembly'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { PosterAssembly, PosterReceipt } from '../../src/shared/workbench/glxDesktop'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

const index = 'index.html', poster = 'poster.html', path = 'schedule.xlsx'
const date = '2026-05-16', later = '2026-05-23'
const blank = '<!doctype html><meta charset="utf-8">'
const key = { sheet: '排期', keyColumn: '场次', keyValue: 'A' }
// Fixed 4×2 red PNG from the CW03/CW04 fixture. Neither assembly calls an image provider.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWO4o6b2HxkzoAsAACNFETnwzX1mAAAAAElFTkSuQmCC'
const artwork = { id: 'i1', path: 'red.png', bytes: new Uint8Array(Buffer.from(png, 'base64')) }
const title = '校园艺术节', editedTitle = '春日艺术节'
const signup: PosterAssembly['page'] = {
  targetPath: index, before: blank, title: '报名', width: 1280, height: 720,
  locators: { date: '#event-date', remaining: '#remaining' },
  source: blank + '<h1>校园艺术节</h1><img src="red.png" alt="背景"><p>A · <time id="event-date">2026-05-16</time></p>'
    + '<p>余位 <output id="remaining">3</output></p><button onclick="this.textContent=document.querySelector(\'#remaining\').value">查看余位</button>',
}
const graphic: PosterAssembly['page'] = {
  targetPath: poster, title: '海报', width: 360, height: 540,
  locators: { date: '#event-date', badge: '#event-badge' },
  source: blank + '<body style="margin:0"><svg width="360" height="540" viewBox="0 0 360 540">'
    + '<image href="red.png" width="360" height="540" preserveAspectRatio="none"/>'
    + '<text id="event-title" x="32" y="180" font-size="32">校园艺术节</text>'
    + '<text id="event-date" x="32" y="260" font-size="24">2026-05-16</text>'
    + '<g id="event-badge" transform="translate(24 24)"><rect width="60" height="40" fill="white"/>'
    + '<text x="16" y="28">A</text></g></svg>',
}

async function workbook(eventDate: string, registered: number, reorder: boolean) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet(key.sheet)
  sheet.addRow(['场次', '日期', '容量', '已报', '余位', '内部备注', '联系人电话'])
  const a = ['A', eventDate, 20, registered, 20 - registered, '后台借用礼堂钥匙', '13800000001']
  const b = ['B', '2026-05-17', 30, 12, 18, '需准备话筒', '13800000002']
  for (const row of reorder ? [b, a] : [a, b]) {
    const added = sheet.addRow(row)
    added.getCell(5).value = { formula: 'C' + added.number + '-D' + added.number, result: Number(row[4]) }
  }
  return new Uint8Array(await book.xlsx.writeBuffer())
}
let materials: PosterAssembly['materials'], seatsOnly: Uint8Array, changedDate: Uint8Array
beforeAll(async () => {
  materials = { artwork, schedule: { id: 's1', path, ...key, bytes: await workbook(date, 17, false) } }
  seatsOnly = await workbook(date, 16, true)
  changedDate = await workbook(later, 16, true)
})

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'cw05-'))
  const file = join(root, '艺术节.glx')
  const host = new DocumentHostService(join(root, 'journal'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { force: true, recursive: true, maxRetries: 5 })
  })
  const model = createGlxModel({ title })
  const manifest = { ...JSON.parse(model.source), projectId: 'P' }
  await writeFile(file, await serializeGlx(await createGlxKey(), [
    { id: '.guoling/manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    ...Object.entries(model.resources.assets).map(([id, data]) => ({ id, data })),
  ], undefined, { revision: 7, media: {} }))
  let owner = host.registry.get((await host.open(file)).documentId)
  const read = () => owner.read()
  const data = () => modelToProjectData(read().model)
  function scope() {
    const { documentId, epoch, revision } = owner.readIdentity()
    return { documentId, epoch, baseRevision: revision }
  }
  async function apply(assembly: PosterAssembly) {
    const result = await operateGlx(host, null!, { type: 'assemble-poster', ...scope(), assembly })
    if (!result || typeof result !== 'object' || !('receipt' in result)) throw new Error('缺少装配回执')
    return result.receipt
  }
  async function edit(path: string, source: string) {
    await operateGlx(host, null!, { type: 'source', ...scope(), path, source })
  }
  async function history(type: 'undo' | 'redo') {
    expect(await owner.execute({ ...scope(), operationId: randomUUID(), actor: 'human', mutation: { type } }))
      .toMatchObject({ status: 'applied' })
    return data().files
  }
  async function replace(bytes: Uint8Array) {
    const snapshot = read()
    const state = installExternalSession(owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
      originals(data(), path))
    const review = compareExternal(state, snapshot, { [path]: bytes })
    return applyExternal(owner, state, snapshot, review.reviewId, [])
  }
  async function reopen() {
    await host.operate({ type: 'close', documentId: owner.documentId })
    owner = host.registry.get((await host.open(file)).documentId)
    return data()
  }
  const prepare = (page: PosterAssembly['page']) => preparePosterAssembly(read(), page, materials)
  const save = () => host.saveWithFact(owner.documentId)
  return { host, root, get owner() { return owner }, read, data, edit, history, save, reopen, replace, prepare, apply }
}

async function assembled() {
  const h = await project()
  const first = await h.apply(h.prepare(signup))
  const second = await h.apply(h.prepare(graphic))
  return { h, first, second }
}

async function clean(receipt: PosterReceipt) {
  const html = await readFile(receipt.exportedStandalonePath!, 'utf8')
  expect(html).toContain('data:image/png;base64,' + png)
  expect(readHtmlAuthoringRecords(html)).toEqual({})
  expect(html).not.toMatch(/\.xlsx|\.guoling|red\.png|file:|[A-Z]:\\|keyColumn|keyValue|valueColumn|sourceVersion|scheduleSourceId|bindings\.json|排期|内部备注|联系人电话|后台借用礼堂钥匙|需准备话筒|1380000000[12]/i)
  expect(html).not.toMatch(/(?:src|href)=["'](?!data:|#)/i)
  return html
}

it('prepares both at P/r7, writes r8 then r9, and never promotes an r8 export to r9', async () => {
  const h = await project()
  const base = h.read()
  const [web, art] = await Promise.all([signup, graphic].map(async page => preparePosterAssembly(base, page, materials)))
  expect(art.candidate).toMatchObject({
    stage: 'candidate', projectId: 'P', expectedRevision: 'r7', targetPath: poster, savedClaim: false,
    keyColumn: '场次', keyValue: 'A', scheduleSourceId: 's1', artworkSourceId: 'i1', locators: graphic.locators,
  })
  expect(web.candidate.expectedRevision).toBe('r7')
  expect(art.candidate).not.toHaveProperty('savedRevision')
  const applied = await h.apply(art)
  expect(applied).toMatchObject({ stage: 'receipt', appliedRevision: 'r8', savedRevision: null,
    targetReadable: true, linksReadable: true, exportedStandalonePath: null, openedOffline: false })
  expect(applied).not.toHaveProperty('savedClaim')
  expect(h.read().dirty).toBe(true)
  const saved = await confirmPosterSave(applied, await h.save())
  expect(saved.savedRevision).toBe('r8')
  const exported = await exportPosterStandalone(h.owner, saved, join(h.root, 'poster-r8.html'))
  expect(posterExportCovers(exported, h.read(), poster)).toBe(true)
  expect(posterExportCovers(exported, h.read(), index)).toBe(false)
  expect(await clean(exported)).not.toMatch(/余位|remaining/)
  await expect(h.apply(web)).rejects.toMatchObject({ code: 'stale-revision' })
  const staleBook = preparePosterAssembly(h.read(), signup, { artwork, schedule: { ...materials.schedule, bytes: seatsOnly } })
  await expect(h.apply(staleBook)).rejects.toThrow('排期')
  expect(h.data().files[index]).toBe(blank)
  const page = await h.apply(h.prepare(web.page))
  expect(page).toMatchObject({ appliedRevision: 'r9', savedRevision: null })
  expect(posterExportCovers(exported, h.read(), poster)).toBe(false)
  await expect(exportPosterStandalone(h.owner, saved, join(h.root, 'stale.html'))).rejects.toThrow('保存')
  const fact = await h.save()
  const newPoster = await confirmPosterSave(exported, fact)
  expect(newPoster).toMatchObject({ savedRevision: 'r9', exportedStandalonePath: null, openedOffline: false })
  const newSignup = await confirmPosterSave(page, fact)
  expect(newSignup.savedRevision).toBe('r9')
  for (const original of [newSignup, newPoster]) {
    const written = await exportPosterStandalone(h.owner, original, join(h.root, original.targetPath))
    expect(written).toMatchObject({ exportedRevision: 'r9', openedOffline: false })
    expect(posterExportCovers(written, fact.snapshot, original.targetPath)).toBe(true)
    const html = await clean(written)
    expect(html).toContain(date)
    if (original.targetPath === index) expect(html).toContain('>3</output>')
    else {
      expect(html).toContain('<g id="event-badge"')
      expect(html).toContain('<text id="event-date"')
      expect(html).not.toMatch(/余位|remaining/)
    }
  }
  const cold = await h.reopen()
  const continued = await confirmPosterSave(newPoster, await h.save())
  expect(continued).toMatchObject({ epoch: h.read().epoch, savedRevision: 'r9', linksReadable: true })
  expect(cold.deck.pages.map(p => p.path)).toEqual([index, poster])
  expect(cold.deck.pages[1]).toMatchObject({ width: 360, height: 540 })
  expect(cold.bindings.links.map(({ from, to }) => [to.path, to.field, from.path, from.keyValue, from.valueColumn]))
    .toEqual([[poster, 'event-date', path, 'A', '日期'], [index, 'event-date', path, 'A', '日期'], [index, 'remaining', path, 'A', '余位']])
  expect(Object.keys(cold.files).sort()).toEqual([index, poster, artwork.path, path].sort())
}, 30000)

it('preserves a human title and movable badge through undo, save, cold edit and atomic keyed replacements', async () => {
  const { h } = await assembled()
  const edited = graphic.source.replace(title, editedTitle)
  const moved = edited.replace('translate(24 24)', 'translate(64 48)')
  await h.edit(poster, edited)
  await h.edit(poster, moved)
  expect((await h.history('undo'))[poster]).toBe(edited)
  expect((await h.history('redo'))[poster]).toBe(moved)
  await h.save()
  expect((await h.reopen()).files[poster]).toBe(moved)
  const continued = moved.replace(editedTitle, '春日艺术节 · A')
  await h.edit(poster, continued)
  const page = signup.source.replace(title, editedTitle)
  await h.edit(index, page)
  const before = h.read()
  await h.replace(seatsOnly)
  const after = h.read()
  const updated = page.replace('>3</output>', '>4</output>')
  expect(h.data().files[index]).toBe(updated)
  expect(h.data().files[poster]).toBe(continued)
  expect(after.model.resources.assets[poster]).toEqual(before.model.resources.assets[poster])
  expect(h.data().files[artwork.path]).toEqual(artwork.bytes)
  expect(h.data().bindings.links.map(link => link.from.field)).toEqual(['B3', 'E3', 'B3'])
  const changed = await h.replace(changedDate)
  expect(changed.revision).toBe(after.revision + 1)
  expect(changed.undoDepth).toBe(after.undoDepth + 1)
  const both = { [index]: updated.replace(date, later), [poster]: continued.replace(date, later) }
  expect(h.data().files).toMatchObject(both)
  expect(h.data().files[poster]).toContain('transform="translate(64 48)"')
  expect(await h.history('undo')).toMatchObject({ [index]: updated, [poster]: continued })
  expect(h.data().files[path]).toEqual(seatsOnly)
  expect(await h.history('redo')).toMatchObject(both)
  expect(h.data().files[path]).toEqual(changedDate)
}, 30000)

it.each([
  ['hand edit', graphic.source.replace(date, '2026-06-01'), 'conflict'],
  ['deletion', graphic.source.replace(/<text id="event-date".*?<\/text>/, ''), 'unlinked'],
  ['split', graphic.source.replace(date, '<tspan>2026-</tspan><tspan>05-16</tspan>'), 'unlinked'],
])('reports the source-level %s and retains the entire current draft', async (_, source, status) => {
  const { h } = await assembled()
  // Deliberately bypass the graphical panel's linked-text guard, retaining the actual CW04 link.
  await h.edit(poster, source)
  const before = h.read()
  await expect(h.replace(changedDate)).rejects.toMatchObject({
    adoptSource: false,
    conflicts: expect.arrayContaining([expect.objectContaining({ path: poster, field: 'event-date', status })]),
    safeUpdates: expect.arrayContaining([expect.objectContaining({ path: index, field: 'event-date', expected: later })]),
  })
  expect(h.read().revision).toBe(before.revision)
  expect(h.data().files[poster]).toBe(source)
  expect(h.data().files[index]).toBe(signup.source)
  expect(h.data().files[path]).toEqual(materials.schedule.bytes)
}, 30000)

it('keeps the approved signup delivery and a recoverable poster on failure, without replacing an unsaved target', async () => {
  const h = await project()
  const web = await h.apply(h.prepare(signup))
  const saved = await confirmPosterSave(web, await h.save())
  const written = await exportPosterStandalone(h.owner, saved, join(h.root, 'signup.html'))
  const damaged = h.prepare({ ...graphic, source: graphic.source.replace(date, '<tspan>' + date + '</tspan>') })
  await expect(h.apply(damaged)).rejects.toThrow('event-date')
  await expect(h.apply(h.prepare({ ...graphic, source: graphic.source.replace('id="event-badge"', '') }))).rejects.toThrow('徽章')
  await expect(h.apply(h.prepare({ ...graphic, source: graphic.source + '<a href="schedule.xlsx">原表</a>' }))).rejects.toThrow('工作簿')
  expect(damaged.candidate.savedClaim).toBe(false)
  expect(damaged.page.source).toContain('<tspan>')
  expect(h.data().files[poster]).toBeUndefined()
  expect(posterExportCovers(written, h.read(), index)).toBe(true)
  expect(await clean(written)).toContain('id="remaining"')
  const recovered = h.prepare({ ...damaged.page, source: damaged.page.source.replace(/<\/?tspan>/g, '') })
  const changed = structuredClone(recovered)
  changed.page.source = changed.page.source.replace(title, '未知改动')
  await expect(h.apply(changed)).rejects.toThrow('候选')
  const { documentId, epoch, revision } = h.read()
  const manual = graphic.source.replace(title, '未保存的海报')
  await operateGlx(h.host, null!, { type: 'sources', documentId, epoch, baseRevision: revision,
    changes: [{ path: poster, after: manual }] })
  await expect(h.apply(h.prepare(recovered.page))).rejects.toThrow('未覆盖')
  expect(h.data().files[poster]).toBe(manual)
  await h.history('undo')
  expect(await h.apply(h.prepare(recovered.page))).toMatchObject({ targetReadable: true, linksReadable: true })
  expect(h.data().files[poster]).toBe(graphic.source)
}, 30000)

it('opens the two written programs separately in offline Chromium with intact images, text and signup behavior', async () => {
  const { h, first, second } = await assembled()
  const fact = await h.save()
  const browser = await launchTestChromium()
  try {
    for (const applied of [first, second]) {
      const saved = await confirmPosterSave(applied, fact)
      const exported = await exportPosterStandalone(h.owner, saved, join(h.root, applied.targetPath))
      expect(exported.openedOffline).toBe(false)
      await clean(exported)
      const verified = await openPosterOffline(exported, async (filename, locators) => {
        const page = await browser.newPage({ offline: true, viewport: { width: 420, height: 660 } })
        const errors: string[] = []
        page.on('requestfailed', request => errors.push(request.url()))
        page.on('pageerror', error => errors.push(error.message))
        await page.goto(pathToFileURL(filename).href)
        expect(await page.evaluate(() => navigator.onLine)).toBe(false)
        expect(await page.locator('#event-date').textContent()).toBe(date)
        if (applied.targetPath === index) {
          await page.getByRole('button').click()
          expect(await page.getByRole('button').textContent()).toBe('3')
        } else {
          expect(await page.locator('svg #event-date').evaluate(node =>
            node.childNodes.length === 1 && node.firstChild?.nodeType === Node.TEXT_NODE)).toBe(true)
          expect(await page.locator('svg #event-badge').getAttribute('transform')).toBe('translate(24 24)')
          expect(await page.locator('#remaining').count()).toBe(0)
        }
        const intact = await page.evaluate(inspectPosterPage, locators)
        expect(errors).toEqual([])
        await page.close()
        return intact
      })
      expect(verified).toMatchObject({ savedRevision: 'r9', exportedRevision: 'r9', openedOffline: true })
    }
  } finally { await browser.close() }
}, 30000)

it('edits the linked poster through GlxInlineSvgEditor before and after cold open, keeping its shared image reference', async () => {
  const { h } = await assembled()
  const contents = `
    import { createRoot } from 'react-dom/client'
    import { GlxInlineSvgEditor } from './src/renderer/glx/GlxSvgEditor'
    import './src/renderer/glx/glxWorkspace.css'
    const {html, bindings, bytes} = window.input
    const project = {bindings, files:{'red.png':new Uint8Array(bytes), 'schedule.xlsx':new Uint8Array()}}
    const graphic = {from:html.indexOf('<svg'), to:html.indexOf('</svg>')+6, initialPath:[1]}
    createRoot(document.querySelector('main')).render(<GlxInlineSvgEditor html={html} graphic={graphic}
      project={project} path="poster.html" onClose={()=>{}} onBindings={()=>{}}
      commit={async source=>{await window.applySource(source); window.applied=true; return true}} />)
  `
  const bundle = await build({ stdin: { contents, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    async function panel() {
      const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } })
      page.setDefaultTimeout(4000)
      const { files, bindings } = h.data()
      await page.exposeFunction('applySource', (source: string) => h.edit(poster, source))
      await page.setContent('<main></main>')
      await page.evaluate(input => { Object.assign(window, { input }) },
        { html: files[poster], bindings, bytes: Array.from(files[artwork.path] as Uint8Array) })
      for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
        if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
      }
      const dialog = page.getByRole('dialog', { name: '编辑内联图形' })
      const layer = (id: string) => dialog.getByRole('button', { name: new RegExp(id) })
      await layer('event-date').click()
      expect(await dialog.getByLabel('图层文字').isEditable()).toBe(false)
      expect(await dialog.frameLocator('iframe').locator('image').getAttribute('href')).toContain('data:image/png;base64,' + png)
      await layer('event-title').click()
      return { dialog, layer, async apply() {
        await dialog.getByRole('button', { name: '应用到网页' }).click()
        await page.waitForFunction(() => Reflect.get(window, 'applied'))
        await page.close()
      } }
    }
    const first = await panel()
    await first.dialog.getByLabel('图层文字').fill(editedTitle)
    await first.layer('event-badge').click()
    await first.dialog.getByText('变换', { exact: true }).click()
    await first.dialog.getByLabel('变换').fill('translate(64 48)')
    await first.apply()
    expect(h.data().files[poster]).toContain('href="red.png"')
    expect((await h.history('undo'))[poster]).toBe(graphic.source)
    await h.history('redo')
    await h.save()
    await h.reopen()
    const second = await panel()
    expect(await second.dialog.getByLabel('图层文字').inputValue()).toBe(editedTitle)
    await second.dialog.getByLabel('图层文字').fill('继续编辑')
    await second.apply()
    const html = h.data().files[poster]
    expect(html).toContain('继续编辑')
    expect(html).toContain('translate(64 48)')
    expect(html).toContain('href="red.png"')
    expect(html).not.toContain('base64')
  } finally { await browser.close() }
}, 30000)

it('refuses a binary HTML original before the project CAS', async () => {
  const h = await project()
  const before = h.read()
  await expect(h.apply(h.prepare({ ...graphic, source: graphic.source + '<!--\0-->' }))).rejects.toThrow('文本')
  expect(before).toMatchObject({ revision: 7, dirty: false })
  expect(h.read()).toMatchObject({ revision: 7, dirty: false, undoDepth: before.undoDepth })
  expect(h.data().bindings.links).toEqual([])
  expect(h.data().files).toEqual({ [index]: blank })
})

it('identifies the applied revision if the post-commit readback fails', async () => {
  const h = await project()
  const readback = vi.spyOn(h.owner, 'readRevision').mockReturnValueOnce(undefined)
  try {
    await expect(h.apply(h.prepare(graphic))).rejects.toMatchObject({
      appliedRevision: 'r8', message: expect.stringContaining('已应用修订 r8'),
    })
    expect(readback).toHaveBeenCalledWith(8)
  } finally { readback.mockRestore() }
  expect(h.read()).toMatchObject({ revision: 8, dirty: true, undoDepth: 1 })
  expect(h.data().files[poster]).toBe(graphic.source)
  expect(h.data().bindings.links).toHaveLength(1)
}, 30000)

it('reuses only the adopted source, workbook path and business key after cold open', async () => {
  const h = await project()
  await h.apply(h.prepare(signup))
  await h.save()
  const before = await h.reopen()
  const attempt = (change: Partial<PosterAssembly['materials']['schedule']>) =>
    h.apply(preparePosterAssembly(h.read(), graphic, { artwork, schedule: { ...materials.schedule, ...change } }))
  await expect(attempt({ path: 'copy.xlsx' })).rejects.toThrow(path)
  await expect(attempt({ id: 's2' })).rejects.toThrow('排期来源')
  await expect(attempt({ keyValue: 'B' })).rejects.toThrow('业务键')
  expect(h.read()).toMatchObject({ revision: 8, dirty: false })
  expect(h.data().bindings.links).toEqual(before.bindings.links)
  expect(h.data().files['copy.xlsx']).toBeUndefined()
  expect(h.data().files[poster]).toBeUndefined()
}, 30000)

it('rejects a date moved to an SVG title or into the declared badge without changing either page', async () => {
  const h = await project()
  const html = signup.source.replaceAll('output', 'span')
  await h.apply(h.prepare({ ...signup, source: html }))
  const source = graphic.source.replace('event-badge', 'festival-stamp')
  await h.apply(h.prepare({ ...graphic, source, locators: { date: '#event-date', badge: '#festival-stamp' } }))
  const label = source.match(/<text id="event-date".*?<\/text>/)![0]
  for (const draft of [
    source.replace(label, '<title id="event-date">' + date + '</title>' + label.replace(' id="event-date"', '')),
    source.replace(label, '').replace('</g>', label + '</g>'),
  ]) {
    await h.edit(poster, draft)
    const before = h.read()
    await expect(h.replace(changedDate)).rejects.toMatchObject({
      adoptSource: false,
      conflicts: expect.arrayContaining([expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' })]),
      safeUpdates: expect.arrayContaining([expect.objectContaining({ path: index, field: 'remaining', expected: '4' })]),
    })
    expect(h.read().revision).toBe(before.revision)
    expect(h.data().files).toMatchObject({ [poster]: draft, [index]: html })
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
}, 30000)

it('reports a truly unlinked joint member after save and reopen and never relinks the draft', async () => {
  const { h } = await assembled()
  const bindingId = h.data().bindings.links.find(link => link.to.path === poster)!.id
  const { documentId, epoch, revision } = h.read()
  await operateGlx(h.host, null!, { type: 'project', documentId, epoch, baseRevision: revision,
    operations: [{ op: 'binding.unlink', bindingId }] })
  const manual = graphic.source.replace(date, '2026-06-01')
  await h.edit(poster, manual)
  await h.save()
  const before = await h.reopen()
  expect(before.bindings.links.map(link => link.to.path)).toEqual([index, index])
  const saved = h.read()
  await expect(h.replace(changedDate)).rejects.toMatchObject({
    adoptSource: false,
    conflicts: [expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked',
      issues: [expect.objectContaining({ code: 'missing-binding' })] })],
    safeUpdates: expect.arrayContaining([expect.objectContaining({ path: index, field: 'event-date', expected: later })]),
  })
  expect(h.read()).toMatchObject({ revision: saved.revision, dirty: false })
  expect(h.data().bindings.links).toEqual(before.bindings.links)
  expect(h.data().files).toMatchObject({ [poster]: manual, [index]: signup.source })
  expect(h.data().files[path]).toEqual(materials.schedule.bytes)
}, 30000)

it('rejects private data, unresolved links, external use and compiler warnings before publishing any file', async () => {
  const h = await project()
  const applied = await h.apply(h.prepare(graphic))
  const use = (ref: string) => graphic.source.replace('<rect ', '<use ' + ref + '/><rect ')
  const failures: [string, RegExp][] = [
    [graphic.source + '<a href="missing.html">报名</a>', /未解决的引用/],
    [graphic.source + '<a href="SCHEDULE.xlsx" download>原表</a>', /未解决的引用/],
    [graphic.source + '<script type="application/json">{"keyColumn":"场次","file":"D:/private/SCHEDULE.xlsx","联系人电话":"13800000001"}</script>', /私有路径/],
    [graphic.source + '<script type="application/json">{"keyColumn":"场次"}</script>', /绑定信息/],
    [graphic.source + '<script type="application/json">{"file":"D:/private/book"}</script>', /私有路径/],
    [graphic.source + '<script type="application/json">{"file":"file:///private/book"}</script>', /私有路径/],
    [use('href="icons.svg#A"'), /SVG use/],
    [use('xlink:href="icons.svg#A"'), /SVG use/],
    [use('href="#missing"'), /SVG use/],
    [graphic.source + '<img src="https://example.invalid/art.png">', /外部依赖/],
  ]
  for (const [i, [source, reason]] of failures.entries()) {
    await h.edit(poster, source)
    const saved = await confirmPosterSave(applied, await h.save())
    const destination = join(h.root, 'rejected-' + i + '.html')
    await expect(exportPosterStandalone(h.owner, saved, destination)).rejects.toThrow(reason)
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  await h.edit(poster, use('href="#A"').replace('<image ', '<defs><rect id="A" width="3" height="3"/></defs><image '))
  const saved = await confirmPosterSave(applied, await h.save())
  const valid = await exportPosterStandalone(h.owner, saved, join(h.root, 'internal.html'))
  expect(await clean(valid)).toContain('<use href="#A"')
}, 30000)

it('rechecks script ownership on save and requires visible badge and date layers', async () => {
  const h = await project()
  const hidden = graphic.source.replace('<g id=', '<defs><g id=').replace('</g>', '</g></defs>')
  await expect(h.apply(h.prepare({ ...graphic, source: hidden }))).rejects.toThrow('徽章')
  expect(h.read().revision).toBe(7)
  const receipt = await h.apply(h.prepare(graphic))
  for (const lookup of ["getElementById('event-date')", "querySelector('svg #event-date')"]) {
    await h.edit(poster, graphic.source + '<script>document.' + lookup + '.textContent="2026-06-01"</script>')
    await expect(confirmPosterSave(receipt, await h.save())).rejects.toThrow('event-date')
  }
  await h.edit(poster, graphic.source + '<script>document.querySelector("#event-title").textContent="艺术节"</script>')
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, expected: { date } })
}, 30000)

it('checks saved readings, ancestor clips, badge bounds and image size in offline Chromium', async () => {
  const { h, first, second } = await assembled()
  const fact = await h.save()
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 420, height: 660 } })
    for (const receipt of [first, second]) {
      const saved = await confirmPosterSave(receipt, fact)
      const exported = await exportPosterStandalone(h.owner, saved, join(h.root, receipt.targetPath))
      const result = await openPosterOffline(exported, async (filename, checks) => {
        await page.goto(pathToFileURL(filename).href)
        const inspect = () => page.evaluate(inspectPosterPage, checks)
        expect(await inspect()).toBe(true)
        await page.locator('#event-date').evaluate(node => { node.textContent = '2026-06-01' })
        expect(await inspect()).toBe(false)
        await page.reload()
        if ('badge' in checks) {
          await page.locator('svg').evaluate(svg => {
            const crop = document.createElement('div')
            crop.style.cssText = 'height:200px;overflow:hidden'
            svg.replaceWith(crop)
            crop.append(svg)
          })
          expect(await inspect()).toBe(false)
          await page.reload()
          await page.locator('#event-badge').evaluate(node => node.replaceChildren())
          expect(await inspect()).toBe(false)
          await page.reload()
          await page.locator('svg image').evaluate(node => node.setAttribute('width', '0'))
        } else {
          await page.locator('#remaining').evaluate(node => { node.textContent = '99' })
          expect(await inspect()).toBe(false)
          await page.reload()
          await page.locator('img').evaluate(node => node.setAttribute('width', '0'))
        }
        return inspect()
      })
      expect(result.openedOffline).toBe(false)
    }
  } finally { await browser.close() }
}, 30000)

it('keeps matching data URLs and authored xlink:href while resolving the project base only in the SVG frame', async () => {
  const contents = `
    import { createRoot } from 'react-dom/client'
    import { GlxInlineSvgEditor } from './src/renderer/glx/GlxSvgEditor'
    import './src/renderer/glx/glxWorkspace.css'
    const { html, bytes, path } = window.input
    const graphic = {from:html.indexOf('<svg'), to:html.indexOf('</svg>')+6, initialPath:[1]}
    const project = {bindings:{links:[]}, files:{[path]:new Uint8Array(bytes)}}
    createRoot(document.querySelector('main')).render(<GlxInlineSvgEditor html={html} graphic={graphic}
      project={project} path="poster.html" onClose={()=>{}}
      commit={async source=>{window.saved=source;return true}} />)
  `
  const bundle = await build({ stdin: { contents, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, platform: 'browser', write: false, outdir: 'in-memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  const data = 'data:image/png;base64,' + png
  const original = data + '#red.png'
  try {
    for (const base of ['', 'assets/']) {
      const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } })
      page.setDefaultTimeout(4000)
      const html = graphic.source.replace('<body', (base ? '<base href="assets/">' : '') + '<body')
        .replace('</svg>', '<image id="original" href="' + original + '" width="1" height="1"/></svg>')
      await page.setContent('<main></main>')
      await page.evaluate(input => { Object.assign(window, { input }) },
        { html, bytes: Array.from(artwork.bytes), path: base + 'red.png' })
      for (const file of bundle.outputFiles) {
        if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
        if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
      }
      const dialog = page.getByRole('dialog', { name: '编辑内联图形' })
      const images = dialog.frameLocator('iframe').locator('image')
      expect(await images.first().getAttribute('href')).toContain(data)
      expect(await images.last().getAttribute('href')).toBe(original)
      await dialog.getByLabel('图层文字').fill(editedTitle)
      await dialog.getByRole('button', { name: '编辑源码' }).click()
      const code = dialog.getByLabel('SVG 源码')
      const draft = await code.inputValue()
      expect(draft).toContain('href="red.png"')
      expect(draft.split('base64,')).toHaveLength(2)
      if (base) {
        await code.fill(draft.replace('href="red.png"', 'xlink:href="red.png"'))
        await expect.poll(() => images.first().getAttribute('xlink:href')).toContain(data)
      }
      await dialog.getByRole('button', { name: '应用到网页' }).click()
      const saved = await (await page.waitForFunction(() => Reflect.get(window, 'saved'))).jsonValue() as string
      expect(saved).toContain(editedTitle)
      expect(saved).toContain(base ? 'xlink:href="red.png"' : 'href="red.png"')
      expect(saved).toContain('href="' + original + '"')
      expect(saved.split('base64,')).toHaveLength(2)
      await page.close()
    }
  } finally { await browser.close() }
}, 30000)

type Harness = Awaited<ReturnType<typeof project>>

function command(h: Harness, input: Record<string, unknown>) {
  const { documentId, epoch, revision } = h.read()
  return operateGlx(h.host, null!, { ...input, documentId, epoch, baseRevision: revision })
}

function unlink(h: Harness, ...ids: string[]) {
  return command(h, { type: 'project', operations: ids.map(bindingId => ({ op: 'binding.unlink', bindingId })) })
}

it('rejects hidden SVG dates at assembly, replacement and save while retaining HTML title support', async () => {
  const h = await project()
  const label = graphic.source.match(/<text id="event-date".*?<\/text>/)![0]
  const migrate = (hidden: string) => graphic.source.replace(label, hidden + '<text>' + date + '</text>')
  const drafts = [
    migrate('<g display="none">' + label + '</g>'),
    migrate(label.replace('<text ', '<text style="display:none" ')),
    migrate('<metadata>' + label + '</metadata>'),
    migrate('<g style="fill:red; visibility : hidden !important">' + label + '</g>'),
    migrate('<g style="opacity: 0.0">' + label + '</g>'),
    migrate('<g hidden>' + label + '</g>'),
  ]
  expect(textTarget(index, 'text', '<title id="text">test</title>').current).toBe('test')
  for (const source of drafts) {
    expect(() => textTarget(poster, 'event-date', source)).toThrow(LinkageConflictError)
    await expect(h.apply(h.prepare({ ...graphic, source }))).rejects.toBeInstanceOf(LinkageConflictError)
  }
  expect(h.read()).toMatchObject({ revision: 7, dirty: false })
  const receipt = await h.apply(h.prepare(graphic))
  for (const source of drafts) {
    await h.edit(poster, source)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
    const attempt = h.replace(changedDate)
    await expect(attempt).rejects.toBeInstanceOf(LinkageConflictError)
    await expect(attempt).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
}, 30000)

it('keeps CW04 IDs and members when a poster joins and reports the removed poster link after cold open', async () => {
  const h = await project()
  await h.edit(index, signup.source)
  await command(h, { type: 'bind-schedule', bytes: materials.schedule.bytes, path, source: key, targets: [
    { id: 'web-date', to: { path: index, field: 'event-date' }, valueColumn: '日期' },
    { id: 'web-seats', to: { path: index, field: 'remaining' }, valueColumn: '余位' },
  ] })
  const original = h.data().bindings
  expect(original.scheduleGroups).toBeUndefined()
  await h.apply(h.prepare(graphic))
  const { links, scheduleGroups } = h.data().bindings
  expect(links.slice(0, 2)).toEqual(original.links)
  expect(scheduleGroups).toEqual([{ sourceId: 's1', path, ...key, members: [
    { pageId: h.data().deck.pages[0].id, field: 'event-date', column: '日期' },
    { pageId: h.data().deck.pages[0].id, field: 'remaining', column: '余位' },
    { pageId: h.data().deck.pages[1].id, field: 'event-date', column: '日期', badge: 'event-badge' },
  ] }])
  await unlink(h, links.find(link => link.to.path === poster)!.id)
  const draft = graphic.source.replace(date, '2026-06-01')
  await h.edit(poster, draft)
  await h.save()
  const cold = await h.reopen()
  expect(cold.bindings.links).toEqual(original.links)
  expect(cold.bindings.scheduleGroups).toEqual(scheduleGroups)
  const revision = h.read().revision
  await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false,
    conflicts: [expect.objectContaining({ path: poster, field: 'event-date',
      issues: [expect.objectContaining({ code: 'missing-binding' })] })],
    safeUpdates: expect.arrayContaining([expect.objectContaining({ path: index, field: 'event-date', expected: later })]),
  })
  expect(h.read()).toMatchObject({ revision, dirty: false })
  expect(h.data().files).toMatchObject({ [index]: signup.source, [poster]: draft })
  await unlink(h, original.links[0].id)
  expect(h.data().bindings.links).toEqual([original.links[1]])
}, 30000)

it('retains CW05 link IDs, source identity and missing members even after every link is removed', async () => {
  const h = await project()
  await h.apply(h.prepare(signup))
  const prior = h.data().bindings.links
  await h.apply(h.prepare(graphic))
  const { links, scheduleGroups } = h.data().bindings
  expect(links.slice(0, 2)).toEqual(prior)
  await unlink(h, ...prior.map(link => link.id), links[2].id)
  await h.save()
  const cold = await h.reopen()
  expect(cold.bindings.links).toEqual([])
  expect(cold.bindings.scheduleGroups).toEqual(scheduleGroups)
  const revision = h.read().revision
  const attempt = (id: string) => h.apply(preparePosterAssembly(h.read(), { ...graphic, targetPath: 'copy.html' },
    { artwork, schedule: { ...materials.schedule, id, path: 'copy.xlsx' } }))
  await expect(attempt('s1')).rejects.toThrow(path)
  expect(h.data().files['copy.xlsx']).toBeUndefined()
  const prepared = await projectEmbeddedWorkbookOffThread({ id: path, bytes: changedDate })
  await expect(applyGuolingLinkage(createGlxProjectSession(h.owner), { path, expectedRevision: revision, prepared },
    { workbook: projectEmbeddedWorkbookOffThread, office: projectEmbeddedOfficeOffThread })).rejects.toMatchObject({
    adoptSource: false, conflicts: ['event-date', 'remaining', 'event-date'].map(field =>
      expect.objectContaining({ field, issues: [expect.objectContaining({ code: 'missing-binding' })] })),
  })
  expect(h.read()).toMatchObject({ revision, dirty: false })
  expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  expect((await attempt('s2')).linksReadable).toBe(true)
  expect(h.data().bindings.scheduleGroups?.map(group => group.path)).toEqual([path, 'copy.xlsx'])
}, 30000)

it('blocks returned and merged workbooks in applyExternal after all CW05 links are removed and reopened', async () => {
  const { h } = await assembled()
  const { links, scheduleGroups } = h.data().bindings
  await unlink(h, ...links.map(link => link.id))
  const draft = graphic.source.replace(date, '2026-06-01')
  await h.edit(poster, draft)
  await h.save()
  const cold = await h.reopen()
  expect(cold.bindings.links).toEqual([])
  expect(cold.bindings.scheduleGroups).toEqual(scheduleGroups)
  const snapshot = h.read()
  async function expectBlocked(attempt: ReturnType<typeof applyExternal>) {
    await expect(attempt).rejects.toMatchObject({
      adoptSource: false,
      conflicts: [[index, 'event-date'], [index, 'remaining'], [poster, 'event-date']].map(([path, field]) =>
        expect.objectContaining({ path, field, issues: [expect.objectContaining({ code: 'missing-binding' })] })),
    })
    expect(h.read()).toMatchObject({ revision: snapshot.revision, dirty: false, undoDepth: snapshot.undoDepth })
    const { files, bindings } = h.data()
    expect(files[path]).toEqual(materials.schedule.bytes)
    expect(files[index]).toBe(signup.source)
    expect(files[poster]).toBe(draft)
    expect(bindings).toEqual(cold.bindings)
  }
  await expectBlocked(h.replace(changedDate))

  // The local workbook changed registrations since dispatch, the returned copy changed the date.
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(new Uint8Array(materials.schedule.bytes).buffer)
  const sheet = book.getWorksheet(key.sheet)!
  sheet.getCell('D2').value = 16
  sheet.getCell('E2').value = { formula: 'C2-D2', result: 4 }
  const sent = new Uint8Array(await book.xlsx.writeBuffer())
  sheet.getCell('B2').value = later
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    { [path]: sent })
  const review = compareExternal(state, snapshot, { [path]: new Uint8Array(await book.xlsx.writeBuffer()) })
  expect(review.items).toMatchObject([{ path, suggested: 'merged' }])
  await expectBlocked(applyExternal(h.owner, state, snapshot, review.reviewId, []))
}, 30000)

it('allows an unrelated second workbook while the first one still has active keyed links', async () => {
  const h = await project()
  await h.apply(h.prepare(signup))
  const original = h.data().bindings.links
  const second = preparePosterAssembly(h.read(), graphic,
    { artwork, schedule: { ...materials.schedule, id: 's2', path: 'other.xlsx' } })
  await h.apply(second)
  await h.replace(changedDate)
  expect(h.data().bindings.links.slice(0, 2).map(link => link.id)).toEqual(original.map(link => link.id))
  expect(h.data().files[index]).toContain(later)
  expect(h.data().files[poster]).toBe(graphic.source)
}, 30000)

async function rejectBeforePublication(h: Harness, receipt: PosterReceipt, source: string, reason: RegExp) {
  await h.edit(poster, source)
  const saved = await confirmPosterSave(receipt, await h.save())
  const target = join(h.root, 'rejected-' + saved.savedRevision + '.html')
  await expect(exportPosterStandalone(h.owner, saved, target)).rejects.toThrow(reason)
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
}

it('checks private sheet values, decoded HTML and recursive JSON data before publication', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  for (const extra of [
    '<script type="application/json">{"phone":"13800000001"}</script>',
    '<div data-record="D:/private/SCHEDULE.xlsx"></div>',
    '<script type="application/json">{"\\u006beyColumn":"场次"}</script>',
    '<script type="application/ld+json">{"data":[{"id":"\\u0073ourceId"}]}</script>',
    '<script type="text/json">[{"phone":"1380000000\\u0031"}]</script>',
    '<div data-record="file&#58;///private/a"></div>',
    '<span data-notes="需准备话&#x7b52;"></span>',
    '<p>请联系 1380000000&#49;</p>',
  ]) await rejectBeforePublication(h, receipt, graphic.source + extra, /私有路径|非公开数据|绑定信息/)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(new Uint8Array(materials.schedule.bytes).buffer)
  const sheet = book.getWorksheet(key.sheet)!
  sheet.getCell('G2').value = 'only-in-new-workbook'
  sheet.getCell('H1').value = '备注'
  sheet.getCell('H2').value = 1
  await h.replace(new Uint8Array(await book.xlsx.writeBuffer()))
  await rejectBeforePublication(h, receipt, graphic.source + '<p>only-in-new-workbook</p>', /非公开数据/)
  await h.edit(poster, graphic.source + '<script type="application/json">{"备注":"' + date + '"}</script>')
  const saved = await confirmPosterSave(receipt, await h.save())
  expect((await exportPosterStandalone(h.owner, saved, join(h.root, 'clean.html'))).exportedRevision).toBe(saved.savedRevision)
}, 30000)

it('rejects broken form and fragment targets, inert IDs, embedded CSS imports and JavaScript loads before writing', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const css = 'body{background:url(https://example.invalid/image.png)}'
  const js = 'new Image().src="https://example.invalid/p.png"'
  for (const extra of [
    '<form action="missing.html"></form>',
    '<button formaction="missing.html">go</button>',
    '<input type="submit" formaction="missing.html">',
    '<a href="#missing">报名</a>',
    '<map><area href="#missing"></map>',
    '<template><svg><rect id="A"/></svg></template><svg><use href="#A"/></svg>',
    '<link rel="stylesheet" href="data:text/css,' + encodeURIComponent(css) + '">',
    '<link rel="stylesheet" href="data:text/css,' + encodeURIComponent('@import "data:text/css;base64,' +
      Buffer.from(css).toString('base64') + '";') + '">',
    '<script src="data:text/javascript,' + encodeURIComponent(js) + '"></script>',
    '<script src="data:text/javascript;base64,' + Buffer.from('image.href="//example.invalid/a"').toString('base64') + '"></script>',
  ]) await rejectBeforePublication(h, receipt, graphic.source + extra, /未解决的引用|SVG use|外部依赖/)
  await h.edit(poster, graphic.source + '<a href="#event-date">日期</a><form action="#event-badge"></form>')
  const saved = await confirmPosterSave(receipt, await h.save())
  await exportPosterStandalone(h.owner, saved, join(h.root, 'fragments.html'))
}, 30000)

it('detects controlled text and child writes from inline, loaded package and data scripts on save and replacement', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const assignment = (prop: string) => 'document.querySelector("#event-date").' + prop + '="2026-06-01"'
  await command(h, { type: 'sources', changes: [{ path: 'date.js', after: assignment('textContent') }] })
  for (const code of [
    ...['firstChild.nodeValue', 'lastChild.nodeValue', 'childNodes[0].nodeValue', 'nodeValue', 'innerText', 'innerHTML']
      .map(prop => '<script>' + assignment(prop) + '</script>'),
    '<script src="date.js"></script>',
    '<script src="data:text/javascript,' + encodeURIComponent(assignment('nodeValue')) + '"></script>',
    '<script src="data:text/javascript;base64,' + Buffer.from(assignment('textContent')).toString('base64') + '"></script>',
  ]) {
    await h.edit(poster, graphic.source + code)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toThrow('event-date')
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date',
        issues: expect.arrayContaining([expect.objectContaining({ code: 'script-overwrite' })]) }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
  }
  await h.edit(poster, graphic.source + '<script>' + assignment('firstChild.nodeValue').replace('event-date', 'event-title') +
    '</script><template><script src="date.js"></script></template>')
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toContain(later)
}, 30000)

it('clips the date in viewport coordinates when the 200px ancestor is scaled to half height', async () => {
  const { JSDOM } = await import('jsdom')
  const style = 'height:200px;overflow:hidden;transform:scale(.5);transform-origin:0 0'
  const { window } = new JSDOM(graphic.source.replace('<svg ', '<div style="' + style + '"><svg ') + '</div>')
  const { document } = window
  const crop = document.querySelector('div')!, svg = document.querySelector('svg')!
  const label = document.getElementById('event-date')!, badge = document.getElementById('event-badge')!
  const image = document.querySelector('image')!
  const rect = (y: number, height: number, width = 180) => new window.DOMRect(0, y, width, height)
  Object.defineProperties(crop, {
    offsetWidth: { value: 360 }, offsetHeight: { value: 200 }, clientWidth: { value: 360 }, clientHeight: { value: 200 },
  })
  crop.getBoundingClientRect = () => rect(0, 100)
  svg.getBoundingClientRect = image.getBoundingClientRect = () => rect(0, 270)
  Object.defineProperty(image, 'href', { value: { baseVal: 'data:image/png;base64,' + png } })
  Object.assign(badge, { getBBox: () => rect(0, 40, 60) })
  svg.querySelectorAll('g,text').forEach(node => { node.getBoundingClientRect = () => rect(12, 20, 30) })
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() } })
  vi.stubGlobal('document', document)
  vi.stubGlobal('HTMLElement', window.HTMLElement)
  vi.stubGlobal('HTMLImageElement', window.HTMLImageElement)
  vi.stubGlobal('SVGSVGElement', window.SVGSVGElement)
  vi.stubGlobal('SVGTextElement', window.SVGElement)
  vi.stubGlobal('SVGGElement', window.SVGElement)
  vi.stubGlobal('Image', class { async decode() {} })
  vi.stubGlobal('getComputedStyle', (node: Element) => ({
    display: 'block', visibility: 'visible', opacity: '1',
    overflowX: node === crop ? 'hidden' : 'visible', overflowY: node === crop ? 'hidden' : 'visible',
  }))
  try {
    label.getBoundingClientRect = () => rect(88, 12)
    expect(await inspectPosterPage(graphic.locators, { date })).toBe(true)
    label.getBoundingClientRect = () => rect(118, 12)
    expect(await inspectPosterPage(graphic.locators, { date })).toBe(false)
  } finally {
    vi.unstubAllGlobals()
    window.close()
  }
})

it('resolves RED.png to red.png for preview without rewriting the original href', async () => {
  const { projectImagePreview } = await import('../../src/renderer/glx/GlxSvgEditor')
  const h = await project()
  const source = graphic.source.replace('red.png', 'RED.png')
  await h.apply(h.prepare({ ...graphic, source }))
  const data = h.data()
  expect(projectImagePreview(data, poster)('RED.png')).toBe('data:image/png;base64,' + png)
  expect(data.files[poster]).toBe(source)
}, 30000)

it('rejects a stylesheet-hidden date with a visible unbound copy, including a package rule on its ancestor', async () => {
  const h = await project()
  await command(h, { type: 'sources', changes: [{ path: 'poster.css', after: '.concealed { display:none }' }] })
  const label = graphic.source.match(/<text id="event-date".*?<\/text>/)![0]
  const visible = label.replace(' id="event-date"', '')
  const link = '<link rel="stylesheet" href="./poster.css">'
  for (const rule of ['svg > #event-date { visibility: hidden !important }', 'body svg { opacity: 0 }']) {
    const source = graphic.source.replace('<body', '<style>' + rule + '</style><body')
    expect(() => textTarget(poster, 'event-date', source)).toThrow(LinkageConflictError)
  }
  const drafts = [
    graphic.source.replace('<body', '<style>#event-date { display:none }</style><body').replace(label, label + visible),
    graphic.source.replace('<body', link + '<body').replace(label, '<g class="concealed">' + label + '</g>' + visible),
  ]
  for (const source of drafts)
    await expect(h.apply(h.prepare({ ...graphic, source }))).rejects.toBeInstanceOf(LinkageConflictError)
  const receipt = await h.apply(h.prepare(graphic))
  for (const source of drafts) {
    await h.edit(poster, source)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
    const attempt = h.replace(changedDate)
    await expect(attempt).rejects.toBeInstanceOf(LinkageConflictError)
    await expect(attempt).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit(poster, graphic.source.replace('<body', link + '<body'))
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toContain(later)
}, 30000)

it('remembers a CW04 signup inside an iframe after the poster joins and its signup date is unlinked', async () => {
  const { deliveryFiles } = await import('../../src/core/v2/glxDeliveryFiles')
  const h = await project()
  const embedded = 'signup.html'
  await command(h, { type: 'sources', changes: [
    { path: index, before: blank, after: blank + '<iframe src="signup.html"></iframe>' },
    { path: embedded, after: signup.source },
  ] })
  await command(h, { type: 'bind-schedule', bytes: materials.schedule.bytes, path, source: key, targets: [
    { id: 'embedded-date', to: { path: embedded, field: 'event-date' }, valueColumn: '日期' },
    { id: 'embedded-seats', to: { path: embedded, field: 'remaining' }, valueColumn: '余位' },
  ] })
  await h.apply(h.prepare(graphic))
  await unlink(h, 'embedded-date')
  const manual = signup.source.replace(date, '2026-06-01')
  await h.edit(embedded, manual)
  await h.save()
  const cold = await h.reopen()
  expect(cold.deck.pages.map(page => page.path)).not.toContain(embedded)
  expect(deliveryFiles(cold, new Set([index])).has(embedded)).toBe(true)
  expect(cold.bindings.scheduleGroups?.[0].members).toEqual(expect.arrayContaining([
    { path: embedded, field: 'event-date', column: '日期' },
    { path: embedded, field: 'remaining', column: '余位' },
  ]))
  const revision = h.read().revision
  await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false,
    conflicts: [expect.objectContaining({ path: embedded, field: 'event-date', status: 'unlinked',
      issues: [expect.objectContaining({ code: 'missing-binding' })] })],
    safeUpdates: expect.arrayContaining([
      expect.objectContaining({ path: embedded, field: 'remaining', expected: '4' }),
      expect.objectContaining({ path: poster, field: 'event-date', expected: later }),
    ]),
  })
  expect(h.read()).toMatchObject({ revision, dirty: false })
  expect(h.data().files).toMatchObject({ [embedded]: manual, [poster]: graphic.source })
  expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  expect(h.data().bindings).toEqual(cold.bindings)
}, 30000)

it.each(['cold mixed case', 'returned mixed case', 'returned legacy bindings', 'returned partial group'])(
  'keeps all three unlinked fields on external workbook replacement with %s', async scenario => {
    const { h } = await assembled()
    await unlink(h, ...h.data().bindings.links.map(link => link.id))
    const manual = graphic.source.replace(date, '2026-06-01')
    await h.edit(poster, manual)
    await h.save()
    const metadata = '.guoling/bindings.json'
    const mixed = h.data().bindings
    mixed.scheduleGroups![0].path = 'SCHEDULE.xlsx'
    const direct = scenario === 'cold mixed case'
    let owner = h.owner
    if (direct) {
      // Encode the old spelling on disk, bypassing canonicalization by the current project writer.
      const file = join(h.root, 'mixed.glx')
      const raw = { ...originals(h.data()), [metadata]: JSON.stringify(mixed) }
      const entries = Object.entries(raw).map(([id, value]) =>
        ({ id, data: typeof value === 'string' ? Buffer.from(value) : value }))
      await writeFile(file, await serializeGlx(await createGlxKey(), entries, undefined,
        { revision: h.read().revision, media: {} }))
      await h.host.operate({ type: 'close', documentId: owner.documentId })
      owner = h.host.registry.get((await h.host.open(file)).documentId)
    }
    const snapshot = owner.read()
    const cold = modelToProjectData(snapshot.model)
    expect(cold.bindings.links).toEqual([])
    expect(cold.bindings.scheduleGroups?.[0].path).toBe(path)
    const sourcePath = direct ? path : undefined
    const base = originals(cold, sourcePath)
    const state = installExternalSession(owner, { sourcePath, origin: sourcePath ?? 'returned.glx',
      linked: false, version: 'current' }, base)
    const incoming: typeof base = { ...base, [path]: changedDate }
    if (scenario === 'returned partial group') mixed.scheduleGroups![0].members.splice(1)
    if (!direct) incoming[metadata] = JSON.stringify(scenario === 'returned legacy bindings' ? { links: [] } : mixed)
    const review = compareExternal(state, snapshot, incoming)
    expect(review.items.map(row => row.path).sort()).toEqual(direct ? [path] : [metadata, path])
    await expect(applyExternal(owner, state, snapshot, review.reviewId, [])).rejects.toMatchObject({ adoptSource: false,
      conflicts: [[index, 'event-date'], [index, 'remaining'], [poster, 'event-date']].map(([path, field]) =>
        expect.objectContaining({ path, field, issues: [expect.objectContaining({ code: 'missing-binding' })] })),
    })
    expect(owner.read()).toMatchObject({ revision: snapshot.revision, dirty: false, undoDepth: snapshot.undoDepth })
    const after = modelToProjectData(owner.read().model)
    expect(after.bindings).toEqual(cold.bindings)
    expect(after.files).toMatchObject({ [index]: signup.source, [poster]: manual })
    expect(after.files[path]).toEqual(materials.schedule.bytes)
  }, 30000)

it('rejects empty schedule groups, duplicate groups and missing workbook paths at project parse time', async () => {
  const { bindingsSchema, parseProject } = await import('../../src/core/v2/guolingProject')
  const { h } = await assembled()
  const data = h.data()
  const group = data.bindings.scheduleGroups![0]
  const parse = (...scheduleGroups: typeof group[]) => parseProject({ ...data, bindings: { links: [], scheduleGroups } })
  expect(parse(group).bindings.scheduleGroups).toEqual([group])
  expect(() => parse({ ...group, members: [] })).toThrow()
  expect(() => parse(group, group)).toThrow()
  for (const other of [{ ...group, path: 'other.xlsx' }, { ...group, sourceId: 'other', path: 'SCHEDULE.xlsx' }])
    expect(bindingsSchema.safeParse({ links: [], scheduleGroups: [group, other] }).success).toBe(false)
  expect(() => parse({ ...group, path: 'absent.xlsx' })).toThrow()
}, 30000)

it('rejects private text split across inline tags but keeps an ordinary SVG stroke width', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  for (const extra of ['<p>需准备<b>话筒</b></p>', '<p>138<span>0000</span>0001</p>'])
    await rejectBeforePublication(h, receipt, graphic.source + extra, /非公开数据/)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(new Uint8Array(materials.schedule.bytes).buffer)
  const sheet = book.getWorksheet(key.sheet)!
  sheet.getCell('H1').value = '备注'
  sheet.getCell('H2').value = 1
  await h.replace(new Uint8Array(await book.xlsx.writeBuffer()))
  await h.edit(poster, graphic.source.replace('<rect ', '<rect stroke="red" stroke-width="1" ') + '<p>需准备</p><p>话筒</p>')
  const saved = await confirmPosterSave(receipt, await h.save())
  const exported = await exportPosterStandalone(h.owner, saved, join(h.root, 'stroke.html'))
  expect(await clean(exported)).toContain('stroke-width="1"')
}, 30000)

it('checks explicit loads in data scripts and nested HTML before writing a standalone file', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const script = (code: string) => '<script src="data:text/javascript,' + encodeURIComponent(code) + '"></script>'
  const frame = (html: string) => '<iframe src="data:text/html,' + encodeURIComponent(html) + '"></iframe>'
  for (const extra of [
    script('new Image().src = "missing.png"'),
    script('const url = "https://example.invalid/p.png"; new Image().src = url'),
    script('let url = "missing.svg"; document.createElement("a").href = url'),
    script('fetch("missing.json")'),
    frame('<img src="https://example.invalid/p.png">'),
    frame('<a href="#event-date">日期</a>'),
  ]) await rejectBeforePublication(h, receipt, graphic.source + extra, /未解决的引用|外部依赖/)
  await rejectBeforePublication(h, receipt, graphic.source + frame('<p>需准备<b>话筒</b></p>'), /非公开数据/)
  await h.edit(poster, graphic.source +
    script('const url = "missing.png"; { let url = "#event-date"; document.createElement("a").href = url }') +
    frame('<p>欢迎报名</p>'))
  const saved = await confirmPosterSave(receipt, await h.save())
  const exported = await exportPosterStandalone(h.owner, saved, join(h.root, 'embedded.html'))
  expect(exported.exportedRevision).toBe(saved.savedRevision)
}, 30000)

it('checks child data, node aliases and imported module writes on both save and workbook change', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const target = 'document.querySelector("#event-date")'
  const module = '<script type="module">import "./date.js"</script>'
  await command(h, { type: 'sources', changes: [
    { path: 'date.js', after: target + '.textContent = "2026-06-01"' },
    { path: 'title.js', after: 'import "./date.js"; document.querySelector("#event-title").firstChild.data = "艺术节"' },
  ] })
  for (const extra of [
    '<script>' + target + '.firstChild.data = "2026-06-01"</script>',
    '<script>const n = ' + target + '.firstChild; n.nodeValue = "2026-06-01"</script>',
    '<script>let el = ' + target + '; let n = el.firstChild; n.data = "2026-06-01"</script>',
    '<script type="module" src="title.js"></script>',
    module,
  ]) {
    const source = graphic.source + extra
    await h.edit(poster, source)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toThrow('event-date')
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'conflict',
        issues: expect.arrayContaining([expect.objectContaining({ code: 'script-overwrite' })]) }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  // The same entry module now participates in a harmless date.js ↔ title.js cycle.
  await h.edit('date.js', 'import "./title.js"; const n = ' + target + '.firstChild; console.log(n.data)')
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toContain(later)
}, 30000)

it('follows package CSS imports relative to each sheet and accepts a harmless import cycle', async () => {
  const h = await project()
  await command(h, { type: 'sources', changes: [
    { path: 'poster.css', after: '#event-date { display: none }' },
    { path: 'theme/main.css', after: '@import url("../poster.css");' },
  ] })
  const draft = (head: string) => graphic.source.replace('<body', head + '<body')
    .replace('</svg>', '<text x="32" y="260">' + date + '</text></svg>')
  const direct = draft('<style>@import "./poster.css";</style>')
  await expect(h.apply(h.prepare({ ...graphic, source: direct }))).rejects.toBeInstanceOf(LinkageConflictError)
  const receipt = await h.apply(h.prepare(graphic))
  const nested = draft('<link rel="stylesheet" href="./theme/main.css">')
  await h.edit(poster, nested)
  const fact = await h.save()
  await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
  await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
    expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
  ] })
  expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
  expect(h.data().files[poster]).toBe(nested)
  expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  await h.edit('poster.css', '@import "./theme/main.css"; .unrelated { display: none }')
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toBe(nested.replace(date, later))
}, 30000)

it('checks script-assigned HTML, constant attribute names and every srcset candidate before writing', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const source = (code: string) => graphic.source + '<iframe id="info"></iframe><script src="data:text/javascript,' +
    encodeURIComponent(code) + '"></script>'
  const frame = 'document.getElementById("info").src = "data:text/html,'
  const image = 'data:image/png;base64,' + png
  await rejectBeforePublication(h, receipt, source(frame + '<p>需准备<b>话筒</b></p>"'), /非公开数据/)
  for (const code of [
    frame + '<img src=missing.png>"',
    frame + '<img src=https://example.invalid/p.png>"',
    'const attr = "src"; new Image().setAttribute(attr, "missing.png")',
    'new Image().srcset = "missing.png 1x"',
    'new Image().srcset = "' + image + ' 1x, https://example.invalid/p.png 2x"',
    'const attr = "srcset"; new Image().setAttribute(attr, "' + image + ' 1x, missing.png 2x")',
  ]) await rejectBeforePublication(h, receipt, source(code), /未解决的引用/)
  await h.edit(poster, source(frame + '<p>欢迎报名</p>"; new Image().srcset = "' + image + ' 1x, ' + image +
    ' 2x"; const attr = "src"; { const attr = "alt"; new Image().setAttribute(attr, "missing.png") }'))
  const saved = await confirmPosterSave(receipt, await h.save())
  const exported = await exportPosterStandalone(h.owner, saved, join(h.root, 'candidates.html'))
  expect(exported.exportedRevision).toBe(saved.savedRevision)
}, 30000)

it('resolves let receivers of DOM writes without following reassigned or shadowed elements', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const source = (code: string) => graphic.source + '<script>let el = document.querySelector("#event-date"); ' + code + '</script>'
  for (const call of [
    'el.replaceChildren("2026-06-01")',
    'el.replaceWith("2026-06-01")',
    'el.insertAdjacentHTML("beforeend", "2026-06-01")',
    'el.insertAdjacentText("afterbegin", "2026-06-01")',
  ]) {
    await h.edit(poster, source(call))
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toThrow('event-date')
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date',
        issues: expect.arrayContaining([expect.objectContaining({ code: 'script-overwrite' })]) }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source(call))
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit(poster, source('el.insertAdjacentText("afterend", "旁注"); ' +
    '{ let el = document.querySelector("#event-title"); el.replaceChildren("标题") } ' +
    'el = document.querySelector("#event-title"); el.replaceWith("春日艺术节")'))
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toContain(later)
}, 30000)

it('checks named and anonymous CSS layer imports at assembly, save and workbook change', async () => {
  const h = await project()
  await command(h, { type: 'sources', changes: [
    { path: 'poster.css', after: '#event-date { display: none }' },
    { path: 'colors.css', after: '#event-date { fill: navy }' },
  ] })
  const draft = (conditions: string, sheet = 'poster.css') => graphic.source.replace('<body',
    '<style>@import "./' + sheet + '" ' + conditions + ';</style><body')
  const reading = (conditions: string) => textTarget(poster, 'event-date', draft(conditions), 'event-badge', h.data().files)
  expect(() => reading('layer(poster) screen')).toThrow(LinkageConflictError)
  expect(reading('layer print').current).toBe(date)
  expect(reading('layer(poster) supports(display: unsupported-value) screen').current).toBe(date)

  const hidden = ['layer(poster)', 'layer'].map(layer => draft(layer)
    .replace('</svg>', '<text x="32" y="260">' + date + '</text></svg>'))
  for (const source of hidden)
    await expect(h.apply(h.prepare({ ...graphic, source }))).rejects.toBeInstanceOf(LinkageConflictError)
  const safe = draft('layer(poster)', 'colors.css')
  const receipt = await h.apply(h.prepare({ ...graphic, source: safe }))
  for (const source of hidden) {
    await h.edit(poster, source)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit(poster, safe)
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toBe(safe.replace(date, later))
}, 30000)

it('checks the last assigned iframe URL and srcset before writing a standalone file', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const source = (code: string) => graphic.source + '<iframe id="info"></iframe><script src="data:text/javascript,' +
    encodeURIComponent(code) + '"></script>'
  const image = 'data:image/png;base64,' + png + ' 1x'
  await rejectBeforePublication(h, receipt, source('let url; url = "data:text/html,<p>需准备<b>话筒</b></p>"; ' +
    'document.getElementById("info").src = url'), /非公开数据/)
  for (const declaration of ['let candidates = "' + image + '"', 'var candidates'])
    await rejectBeforePublication(h, receipt, source(declaration +
      '; candidates = "missing.png 1x"; new Image().srcset = candidates'), /未解决的引用/)
  await h.edit(poster, source('let candidates = "missing.png 1x"; candidates = "' + image + '"; ' +
    'function unused() { candidates = "missing.png 1x" } new Image().srcset = candidates'))
  const saved = await confirmPosterSave(receipt, await h.save())
  const exported = await exportPosterStandalone(h.owner, saved, join(h.root, 'assigned.html'))
  expect(exported.exportedRevision).toBe(saved.savedRevision)
}, 30000)

it('tracks reassignment to the controlled date without confusing other DOM receivers', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const heading = 'document.querySelector("#event-title")', target = 'document.querySelector("#event-date")'
  const source = (code: string) => graphic.source + '<script>' + code + '</script>'
  for (const code of [
    'let el = ' + heading + '; el = ' + target + '; el.replaceChildren("2026-06-01")',
    '{ var el; } el = ' + target + '; { let el; el = ' + heading + ' } ' +
      'const selected = el; el = ' + heading + '; selected.replaceChildren("2026-06-01")',
  ]) {
    await h.edit(poster, source(code))
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toThrow('event-date')
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'conflict',
        issues: [expect.objectContaining({ code: 'script-overwrite' })] }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source(code))
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit(poster, source('let label = ' + heading + '; if (false) label = ' + target + '; label.replaceChildren("标题"); ' +
    'while (false) label = ' + target + '; label.replaceWith("标题"); ' +
    'try {} catch { label = ' + target + ' } label.replaceChildren("标题"); ' +
    'let el = ' + target + '; el = ' + heading + '; el.replaceWith("春日艺术节")'))
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toContain(later)
}, 30000)

it('checks layered imports with screen media lists and only screen at assembly, save and workbook change', async () => {
  const h = await project()
  await command(h, { type: 'sources', changes: [{ path: 'poster.css', after: '#event-date { display: none }' }] })
  const draft = (media: string) => graphic.source.replace('<body',
    '<style>@import "./poster.css" layer(poster) ' + media + ';</style><body')
    .replace('</svg>', '<text x="32" y="260">' + date + '</text></svg>')
  const hidden = ['screen, print', 'only screen'].map(draft)
  for (const source of hidden)
    await expect(h.apply(h.prepare({ ...graphic, source }))).rejects.toBeInstanceOf(LinkageConflictError)
  const reading = (media: string) => textTarget(poster, 'event-date', draft(media), 'event-badge', h.data().files)
  expect(() => reading('print, only screen')).toThrow(LinkageConflictError)
  for (const media of ['not all', 'not screen', 'print, screen and (max-width: 0px)',
    'supports(display: unsupported-value) print, screen'])
    expect(reading(media).current).toBe(date)
  const receipt = await h.apply(h.prepare({ ...graphic, source: draft('print') }))
  for (const source of hidden) {
    await h.edit(poster, source)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit(poster, draft('print'))
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toBe(draft('print').replace(date, later))
}, 30000)

it('checks assigned iframe and srcset values across an unused function declaration before writing', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const source = (code: string) => graphic.source + '<iframe id="info"></iframe><script src="data:text/javascript,' +
    encodeURIComponent(code) + '"></script>'
  await rejectBeforePublication(h, receipt, source('let url; url = "data:text/html,<p>需准备<b>话筒</b></p>"; ' +
    'function unused() {} document.getElementById("info").src = url'), /非公开数据/)
  await rejectBeforePublication(h, receipt, source('let candidates = "data:image/png;base64,' + png + ' 1x"; ' +
    'candidates = "missing.png 1x"; function unused() {} new Image().srcset = candidates'), /未解决的引用/)
}, 30000)

it('keeps the date receiver across unrelated functions and distinguishes writes to an outer binding', async () => {
  const h = await project()
  const receipt = await h.apply(h.prepare(graphic))
  const heading = 'document.querySelector("#event-title")'
  const source = (code: string) => graphic.source + '<script>let el = ' + heading +
    '; el = document.querySelector("#event-date"); ' + code + '</script>'
  for (const declaration of [
    'function unused() {}',
    'function unused(el) { el = ' + heading + ' }',
    'function unused() { let el; el = ' + heading + ' }',
    'let other; function unused() { other = ' + heading + ' }',
  ]) {
    const draft = source(declaration + ' el.replaceChildren("2026-06-01")')
    await h.edit(poster, draft)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toThrow('event-date')
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'conflict',
        issues: [expect.objectContaining({ code: 'script-overwrite' })] }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(draft)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  const safe = source('function selectTitle() { el = ' + heading + ' } selectTitle(); el.replaceChildren("春日艺术节")')
  await h.edit(poster, safe)
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toBe(safe.replace(date, later))
}, 30000)

it('checks negated import media and nested @media at assembly, save and workbook change', async () => {
  const h = await project()
  const rule = '#event-date { display: none }'
  const nested = (media: string) => '@media ' + media + ' { ' + rule + ' }'
  const draft = (media: string) => graphic.source.replace('<body',
    '<style>@import "./poster.css" layer(poster) ' + media + ';</style><body')
    .replace('</svg>', '<text x="32" y="260">' + date + '</text></svg>')
  const screen = draft('only screen')
  const hidden = [
    ...['not print', 'print, not print'].map(media => ({ source: draft(media), css: rule })),
    ...['only screen', 'screen, print', 'not print'].map(media => ({ source: screen, css: nested(media) })),
  ]
  await command(h, { type: 'sources', changes: [{ path: 'poster.css', after: rule }] })
  const reading = (media: string) => textTarget(poster, 'event-date', draft(media), 'event-badge', h.data().files)
  for (const media of ['not speech', 'not braille'])
    expect(() => reading(media)).toThrow(LinkageConflictError)
  expect(reading('not print and (max-width: 0px)').current).toBe(date)
  for (const { source, css } of hidden) {
    if (h.data().files['poster.css'] !== css) await h.edit('poster.css', css)
    await expect(h.apply(h.prepare({ ...graphic, source }))).rejects.toBeInstanceOf(LinkageConflictError)
  }
  const safe = ['print', 'not screen', 'not all', 'screen and (max-width: 0px)'].map(nested).join('\n')
  await h.edit('poster.css', safe)
  const receipt = await h.apply(h.prepare({ ...graphic, source: screen }))
  for (const { source, css } of hidden) {
    if (h.data().files[poster] !== source) await h.edit(poster, source)
    if (h.data().files['poster.css'] !== css) await h.edit('poster.css', css)
    const fact = await h.save()
    await expect(confirmPosterSave(receipt, fact)).rejects.toBeInstanceOf(LinkageConflictError)
    await expect(h.replace(changedDate)).rejects.toMatchObject({ adoptSource: false, conflicts: [
      expect.objectContaining({ path: poster, field: 'event-date', status: 'unlinked' }),
    ] })
    expect(h.read()).toMatchObject({ revision: fact.savedRevision, dirty: false })
    expect(h.data().files[poster]).toBe(source)
    expect(h.data().files['poster.css']).toBe(css)
    expect(h.data().files[path]).toEqual(materials.schedule.bytes)
  }
  await h.edit('poster.css', safe)
  expect(await confirmPosterSave(receipt, await h.save())).toMatchObject({ linksReadable: true, targetReadable: true })
  await h.replace(changedDate)
  expect(h.data().files[poster]).toBe(screen.replace(date, later))
}, 30000)
