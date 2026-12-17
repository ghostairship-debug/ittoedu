// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { EmbeddedOfficeRequest } from '../../src/shared/workbench/embeddedOffice'
import type { EmbeddedWorkbookRequest } from '../../src/shared/workbench/embeddedWorkbook'

it('places viewless originals and extracts the latest values without dropping external fields', async () => {
  const [book, doc, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[22]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '报名 22 人' }, { type: 'paragraph', text: '东站集合' },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '第一页' }, { title: '第二页' }] }),
  ])
  const external = { path: '车站.xlsx', sheet: '行程', cell: 'B1', mode: 'live' as const }
  const marked = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId: 'p1', start: 0, text: '东站', value: '东站', source: external })
  const notice = await projectEmbeddedOffice({ id: 'notice', format: 'docx', bytes: marked.bytes,
    fieldEdit: { type: 'bind', id: 'count', paragraphId: 'p0', start: 3, text: '22', value: '22' } })
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { createV10StoreHost } from './tests/helpers/courseV10StoreHost'
      import { createBlankCourseProjectV10 } from './src/core/course/createCourseProjectV10'
      import { resourceContentSha256 } from './src/shared/resourceContent'
      import { packDesign } from './src/renderer/workbench/studio/designArchive'
      import { newDesign, newLayer } from './src/renderer/workbench/studio/designBoard'
      import { placeExistingOriginal, extractExistingOriginal } from './src/renderer/composition/placeExistingOriginal'
      import { editEmbeddedWorkbook, readEmbeddedWorkbook } from './src/renderer/composition/embeddedWorkbook'
      import { readEmbeddedOffice } from './src/renderer/composition/embeddedOffice'

      window.testOriginals = async input => {
        const output = {}
        const project = createBlankCourseProjectV10(), assets = {}
        const add = (id, filename, version, bytes, extra = {}) => {
          project.assets[id] = { id, filename, path: 'originals/' + filename, byteLength: bytes.length,
            [version]: resourceContentSha256(bytes), ...extra }
          assets[id] = bytes
        }
        add('book', '报名.xlsx', 'workbookVersion', Uint8Array.from(input.book))
        add('notice', '通知.docx', 'officeVersion', Uint8Array.from(input.notice),
          { officeCells: { count: { assetId: 'book', sheet: '报名', cell: 'A1' } } })
        add('deck', '行程.pptx', 'officeVersion', Uint8Array.from(input.deck))
        const art = await packDesign({ ...newDesign(), width: 120, height: 80, layers: [newLayer('text', { text: '海报' })] })
        add('art', '海报.design.json', 'designVersion', art)
        window.desktopAPI = {
          embeddedOffice: async request => {
            const result = await window.office({ ...request, bytes: Array.from(request.bytes) })
            return { ...result, bytes: Uint8Array.from(result.bytes) }
          },
          embeddedWorkbook: async request => {
            const { snapshot } = await window.workbook({ ...request, bytes: Array.from(request.bytes) })
            return { snapshot: { ...snapshot, bytes: Uint8Array.from(snapshot.bytes) } }
          },
          extractOffice: async ({ format, bytes }) => {
            if (format === 'pptx') return false
            output.extracted = Array.from(bytes)
            return true
          },
          extractWorkbook: async ({ name, bytes }) => {
            const { snapshot } = await window.desktopAPI.embeddedWorkbook({ id: 'book', bytes })
            output.workbook = [name, snapshot.inspection.sheets[0].cells[0].value]
            return true
          },
          exportBinary: async ({ suggestedName, bytes }) => {
            output.design = [suggestedName, JSON.parse(new TextDecoder().decode(bytes)).board.layers[0].text]
            return { path: suggestedName }
          },
        }
        const h = await createV10StoreHost(project, { assets, components: {} })
        const { kernel, bridge, first } = h
        const initial = kernel.captureTarget()
        output.hidden = await extractExistingOriginal(kernel, initial, 'book')
        const ids = {}
        for (const id of ['book', 'notice', 'deck', 'art']) {
          ids[id] = await placeExistingOriginal(kernel, kernel.captureTarget(), id, { x: 90, y: 120 })
        }
        const placed = id => h.model().project.instances[ids[id]]
        output.views = [placed('book').authoring.workbook, placed('notice').authoring.officeView,
          placed('deck').authoring.officeView, placed('art').authoring.designView]
        output.assets = Object.keys(h.model().project.assets).length
        output.position = placed('book').frame.transform.slice(4)
        output.artwork = placed('art').data.html.includes('data:image/png;base64,')
        const book = await readEmbeddedWorkbook(kernel, ids.book)
        await editEmbeddedWorkbook(kernel, ids.book, book.binding, { format: 'xlsx', edits: [
          { sheet: '报名', cell: 'A1', value: 27 },
        ] })
        const revision = first.read().revision
        output.saved = []
        for (const id of ['notice', 'deck', 'art']) output.saved.push(await extractExistingOriginal(kernel, initial, id))
        output.remaining = (await readEmbeddedOffice(kernel, ids.notice)).fieldInfo.fields.length
        output.clean = revision === first.read().revision
        bridge.dispose()
        return output
      }
    ` }, bundle: true, write: false, outfile: 'originals.js', platform: 'browser', format: 'esm',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
  })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.exposeFunction('office', async ({ bytes, ...request }: Omit<EmbeddedOfficeRequest, 'bytes'> & { bytes: number[] }) => {
      const snapshot = await projectEmbeddedOffice({ ...request, bytes: Uint8Array.from(bytes) })
      return { ...snapshot, bytes: Array.from(snapshot.bytes) }
    })
    await page.exposeFunction('workbook', async ({ bytes, ...request }: Omit<EmbeddedWorkbookRequest, 'bytes'> & { bytes: number[] }) => {
      const { snapshot } = await projectEmbeddedWorkbook({ ...request, bytes: Uint8Array.from(bytes) })
      return { snapshot: { ...snapshot, bytes: Array.from(snapshot.bytes) } }
    })
    await page.route('http://localhost/originals', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
    await page.goto('http://localhost/originals')
    await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    const { extracted, ...result } = await page.evaluate(data => (window as any).testOriginals(data),
      { book: Array.from(book.bytes), notice: Array.from(notice.bytes), deck: Array.from(deck.bytes) })
    expect(result).toMatchObject({ hidden: true, workbook: ['报名.xlsx', 22], assets: 4, position: [90, 120], artwork: true,
      design: ['海报.design.json', '海报'], saved: [true, false, true], remaining: 2, clean: true })
    expect(result.views).toEqual([{ assetId: 'book', sheet: '报名', range: 'A1:C3' }, { assetId: 'notice', format: 'docx' },
      { assetId: 'deck', format: 'pptx', slidePart: 'ppt/slides/slide1.xml' }, { assetId: 'art' }])
    const file = await projectEmbeddedOffice({ id: 'taken', format: 'docx', bytes: Uint8Array.from(extracted) })
    expect(file.fieldInfo!.paragraphs.map(p => p.text)).toEqual(['报名 27 人', '东站集合'])
    expect(file.fieldInfo!.fields).toMatchObject([{ source: external }])
  } finally { await browser.close() }
}, 30000)
