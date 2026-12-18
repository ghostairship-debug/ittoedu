// @vitest-environment node
import { build } from 'esbuild'
import ExcelJS from 'exceljs'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { EmbeddedWorkbookRequest } from '../../src/shared/workbench/embeddedWorkbook'

it('keeps the selected poster threshold on its own Excel cell through moves, copies, conflicts and undo', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('报名')
  sheet.addRow([.7, .7])
  for (const ref of ['A1', 'B1']) sheet.getCell(ref).numFmt = '0%'
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { createV10StoreHost } from './tests/helpers/courseV10StoreHost'
      import { createBlankCourseProjectV10 } from './src/core/course/createCourseProjectV10'
      import { designFieldConflict } from './src/core/course/embeddedDesignFields'
      import { newDesign, newLayer } from './src/renderer/workbench/studio/designBoard'
      import { packDesign } from './src/renderer/workbench/studio/designArchive'
      import { insertEmbeddedWorkbook, editEmbeddedWorkbook, readEmbeddedWorkbook } from './src/renderer/composition/embeddedWorkbook'
      import { insertEmbeddedDesign, readEmbeddedDesign, commitEmbeddedDesign, editDesignField, changeDesignLink } from './src/renderer/composition/embeddedDesign'

      window.checkFields = async workbook => {
        window.desktopAPI = { embeddedWorkbook: async request => {
          const response = await window.projectWorkbook({ ...request, bytes: Array.from(request.bytes) })
          response.snapshot.bytes = Uint8Array.from(response.snapshot.bytes)
          return response
        } }
        let h = await createV10StoreHost(createBlankCourseProjectV10())
        const target = () => h.kernel.captureTarget()
        const source = await insertEmbeddedWorkbook(h.kernel, target(), { bytes: Uint8Array.from(workbook), range: 'A1:B1' })
        const assetId = h.model().project.instances[source].authoring.workbook.assetId
        const text = '实报 70% · 满 70% 成行'
        const title = newLayer('text', { name: '报名说明', text, width: 530, height: 80, fontSize: 32 })
        const design = { ...newDesign(), width: 540, height: 80, layers: [title] }
        const a = await insertEmbeddedDesign(h.kernel, target(), { board: design })
        const asset = id => h.model().project.assets[h.model().project.instances[id].authoring.designView.assetId]
        const read = id => readEmbeddedDesign(h.kernel, id)
        const b = await insertEmbeddedDesign(h.kernel, target(), { assetId: asset(a).id })
        const bind = (cell, start = text.lastIndexOf('70%')) => editDesignField(h.kernel, target(), a,
          { type: 'bind', layerId: title.id, text: '70%', start, assetId, sheet: '报名', cell },
          asset(a).designVersion, h.model().project.assets[assetId].workbookVersion)
        const field = id => Object.values(asset(id).officeCells)[0]
        const value = async id => (await read(id)).board.layers[0].text
        const edit = async edits => editEmbeddedWorkbook(h.kernel, source, (await readEmbeddedWorkbook(h.kernel, source)).binding,
          { format: 'xlsx', edits })
        const version = asset(a).designVersion
        await bind('A1')
        await bind('b1')
        const result = { sameValue: version === asset(b).designVersion && field(b).cell === 'B1' }
        const c = await insertEmbeddedDesign(h.kernel, target(), { copyOf: asset(a).id })
        const copiedId = (await read(c)).board.layers[0].id
        result.remapped = copiedId !== title.id && asset(c).officeCells[copiedId].cell === 'B1'
        const saved = h.driver.load(h.driver.serialize(h.model()))
        h.bridge.dispose()
        h = await createV10StoreHost(saved.project, saved.resources)
        const html = id => h.model().project.instances[id].data.html
        const pixels = async html => {
          const image = new Image()
          image.src = new DOMParser().parseFromString(html, 'text/html').images[0].src
          await image.decode()
          const canvas = document.createElement('canvas')
          canvas.width = image.width; canvas.height = image.height
          const ctx = canvas.getContext('2d')
          ctx.drawImage(image, 0, 0)
          return ctx.getImageData(0, 0, image.width, image.height).data
        }
        const oldPixels = await pixels(html(b))
        await edit([{ type: 'sheetRename', sheet: '报名', name: '本期' },
          { type: 'insertRows', sheet: '本期', index: 1, count: 1 }, { sheet: '本期', cell: 'B2', value: .75 }])
        result.depth = h.first.read().undoDepth
        result.ref = field(b)
        result.updated = await Promise.all([a,b,c].map(value))
        result.repainted = await Promise.all([a,b,c].map(async id => (await pixels(html(id))).some((n,i) => n !== oldPixels[i])))
        await h.bridge.undo()
        result.undo = { value: await value(b), ref: field(b) }
        await h.bridge.redo()
        const modify = async (id, patch) => {
          const current = await read(id)
          await commitEmbeddedDesign(h.kernel, id, current.version, { ...current.board,
            layers: patch ? [{ ...current.board.layers[0], ...patch }] : [] })
        }
        await modify(a, { text: '实报 70% · 满 75% 即可成行' })
        await edit([{ sheet: '本期', cell: 'B2', value: .7 }])
        result.polished = await value(b)
        await modify(a, { text: '本周实报 70% · 满 70% 即可成行' })
        await edit([{ sheet: '本期', cell: 'B2', value: .75 }])
        result.prefixed = await value(b)
        result.ambiguous = ['本周实报 70% · 满 175% 即可成行', '本周实报 70% · 满 75% 或 75% 即可成行']
          .every(line => designFieldConflict(line, field(b)))
        await modify(a, { text: '手改 90%' })
        await modify(c, { locked: true })
        const next = await edit([{ sheet: '本期', cell: 'B2', value: .8 }])
        result.messages = next.diagnostics.map(d => d.message)
        result.conflict = designFieldConflict(await value(b), field(b))
        result.held = await Promise.all([a,b,c].map(value))
        try {
          await editDesignField(h.kernel, target(), c, { type: 'bind', layerId: copiedId, text: '75%', start: text.lastIndexOf('70%'),
            assetId, sheet: '本期', cell: 'B2' }, asset(c).designVersion)
        } catch (error) { result.locked = error.message.includes('解锁') }
        await editDesignField(h.kernel, target(), c, { type: 'unlink', layerId: copiedId }, asset(c).designVersion)
        result.detached = !asset(c).officeCells && (await value(c)).includes('75%')
        await modify(a, null)
        result.deleted = !asset(b).officeCells
        await h.bridge.undo()
        const replacement = { action: 'link', path: '外来.design.json', mode: 'live',
          bytes: await packDesign({ ...design, layers: [newLayer('text', { text })] }) }
        try { await changeDesignLink(h.kernel, target(), a, replacement, () => true) }
        catch (error) {
          if (!error.version || !error.message.includes('表格关联')) throw error
          result.warned = !!field(b)
          await changeDesignLink(h.kernel, target(), a, { ...replacement, confirmView: error.version }, () => true)
        }
        result.replaced = !asset(b).officeCells
        h.bridge.dispose()
        return result
      }
    ` }, bundle: true, write: false, outfile: 'design-fields.js', platform: 'browser', format: 'esm',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.exposeFunction('projectWorkbook', async ({ bytes, ...request }: Omit<EmbeddedWorkbookRequest, 'bytes'> & { bytes: number[] }) => {
      const { snapshot } = await projectEmbeddedWorkbook({ ...request, bytes: Uint8Array.from(bytes) })
      return { snapshot: { ...snapshot, bytes: Array.from(snapshot.bytes) } }
    })
    await page.route('http://localhost/design', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
    await page.goto('http://localhost/design')
    await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const result = await page.evaluate(bytes => (window as any).checkFields(bytes), Array.from(new Uint8Array(await book.xlsx.writeBuffer())))
    const changed = '实报 70% · 满 75% 成行'
    expect(result).toMatchObject({ sameValue: true, remapped: true, depth: 1, updated: [changed, changed, changed],
      repainted: [true, true, true], ref: { sheet: '本期', cell: 'B2', text: { prefix: '实报 70% · 满 ', suffix: ' 成行', lastValue: '75%' } },
      undo: { value: '实报 70% · 满 70% 成行', ref: { sheet: '报名', cell: 'B1' } },
      polished: '实报 70% · 满 70% 即可成行', prefixed: '本周实报 70% · 满 75% 即可成行', ambiguous: true, warned: true,
      held: ['手改 90%', '手改 90%', changed], conflict: true, locked: true, detached: true, deleted: true, replaced: true })
    expect(result.messages).toEqual(expect.arrayContaining([expect.stringContaining('已手改'), expect.stringContaining('已锁定')]))
  } finally { await browser.close() }
}, 30000)
