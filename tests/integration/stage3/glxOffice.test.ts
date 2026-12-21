// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { pptxEditableChartsFixture } from '../../fixtures/pptxImport'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice, glxOfficePaths, renderOffice } from '../../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const xlsx = '原件/晚场.xlsx', docx = '原件/简报.docx', pptx = '原件/大屏.pptx'
const sheet = '报名'
const bookSource = { path: xlsx, sheet, cell: 'C1', mode: 'live' }
const wordSource = { kind: 'docx', path: docx, mode: 'live' }
async function model() {
  const [book, doc, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
      sheets: [{ name: sheet, rows: [[18, 23, { formula: 'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', heading: 'title', text: '晚场简报' }, { type: 'paragraph', text: '合计 41 人' },
      { type: 'table', rows: [['甲', '乙']] },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
      { title: '本场 41 人', notes: '内部讲稿' }, { title: '简报原文' }, { title: '标题位置' },
    ] }),
  ])
  return createGlxModel({ title: '报名', entry: 'index.html', files: {
    'index.html': Buffer.from('<output id="total">41</output>'),
    '.guoling/bindings.json': Buffer.from(JSON.stringify({ links: [
      { id: 'net', from: { path: xlsx, sheet, field: 'C1' }, to: { path: 'index.html', field: 'total' } },
    ] })),
    [xlsx]: book.bytes, [docx]: doc.bytes, [pptx]: deck.bytes,
  } })
}

it('routes project: Office tools through the granted GLX draft and the observed original version', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-gateway-'))
  const host = new DocumentHostService(join(dir, 'host'))
  const path = 'project:' + xlsx
  const inspect = { name: 'office.inspect', input: { path } }
  const change = { name: 'office.edit', input: { path,
    content: { format: 'xlsx', edits: [{ sheet, cell: 'A1', value: 35 }] } } }
  try {
    const { documentId, revision } = await host.createGlx(await model())
    const owner = host.registry.get(documentId)
    const runId = 'project-office'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    try {
      expect(await host.tools.execute(runId, 'read', inspect)).toMatchObject({
        kind: 'read', data: { writable: true, inspection: { format: 'xlsx' } },
      })
      expect(await host.tools.execute(runId, 'edit', change)).toMatchObject({
        kind: 'read', data: { applied: true, saved: false, revision: revision + 1 },
      })
      const current = owner.read()
      expect(current.undoDepth).toBe(1)
      expect(modelToProjectData(current.model).files['index.html']).toBe('<output id="total">58</output>')
      await executeGlxOffice(createGlxProjectSession(owner, { actor: 'human' }), 'office.edit', {
        path: xlsx, content: { format: 'xlsx', edits: [{ sheet, cell: 'A1', value: 50 }] },
      }, { expectedRevision: current.revision })
      expect(await host.tools.execute(runId, 'stale', change)).toMatchObject({ kind: 'error' })
      expect(modelToProjectData(owner.read().model).files['index.html']).toBe('<output id="total">73</output>')
    } finally { await host.tools.stop(runId) }
  } finally {
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('commits semantic and native Office edits, formulas, linked prose and HTML as a single undoable GLX revision', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-v2-'))
  const host = new DocumentHostService(join(dir, 'host')), cold = new DocumentHostService(join(dir, 'cold'))
  try {
    const { documentId, epoch } = await host.createGlx(await model())
    const owner = host.registry.get(documentId)
    let session = createGlxProjectSession(owner, { actor: 'human' })
    expect(glxOfficePaths(session.snapshot())).toEqual([xlsx, docx, pptx])
    const read = async (path: string, extra = {}) => (await executeGlxOffice(session, 'office.inspect', { path, ...extra })).data
    const write = async (path: string, content: object, expectedRevision = session.revision) =>
      (await executeGlxOffice(session, 'office.edit', { path, content }, { expectedRevision })).data
    const bind = async (path: string, text: string, source: object) => {
      const { links } = await read(path, { links: true })
      const p = links!.paragraphs.find(p => p.text.includes(text))!
      return write(path, { format: path === docx ? 'docx' : 'pptx',
        field: { action: 'bind', paragraphId: p.id, start: p.text.indexOf(text), text, source } })
    }
    const docField = (await bind(docx, '41', { ...bookSource, path: 'project:' + xlsx })).links!.fields[0]
    expect(docField.from?.path).toBe(xlsx)
    await bind(pptx, '41', bookSource)
    await bind(pptx, '简报原文', { ...wordSource, target: { kind: 'field', id: docField.id } })
    await bind(pptx, '标题位置', { ...wordSource, target: { kind: 'title' } })
    await write(docx, { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '复核简报' }] })
    const target = { format: 'docx', table: 0, row: 0, column: 0 }
    const { links } = await read(docx, { links: { path: xlsx, sheet, range: 'A1:B1', target, mode: 'live' } })
    if (!links || !('range' in links)) throw new Error('区域预览缺失')
    const { version, source } = links.range
    await write(docx, { format: 'docx', field: { action: 'bindRange', target, source, version } })
    const check = async (total: number) => {
      const paragraphs = async (path: string) => (await read(path, { links: true })).links!.paragraphs.map(p => p.text)
      expect(await paragraphs(docx)).toEqual(expect.arrayContaining(['合计 ' + total + ' 人', String(total - 23), '23']))
      expect(await paragraphs(pptx)).toEqual(expect.arrayContaining(['本场 ' + total + ' 人', '合计 ' + total + ' 人', '复核简报']))
      expect(session.snapshot().files['index.html']).toBe('<output id="total">' + total + '</output>')
    }
    await check(41)
    const observed = await read(xlsx, { trial: { sheet, inputs: { A1: 20 }, read: ['C1'] } })
    expect(observed.trial?.read[0]).toMatchObject({ before: 41, after: 43 })
    const edit = { format: 'xlsx', edits: [{ sheet, cell: 'A1', value: 35 }] }
    await expect(executeGlxOffice(session, 'office.edit', { path: xlsx, content: edit },
      { writable: false, expectedRevision: session.revision })).rejects.toThrow('只读')
    const receipt = await write(xlsx, edit)
    expect(receipt).toMatchObject({ applied: true, saved: false, revision: observed.revision + 1 })
    await expect(write(xlsx, edit, observed.revision)).rejects.toThrow('版本')
    await expect(executeGlxOffice(session, 'office.edit', { path: xlsx, content: edit,
      expectedVersion: observed.binding.fileVersion })).rejects.toThrow('原件已改变')
    await check(58)
    expect((await owner.execute({ documentId, epoch, baseRevision: session.revision, actor: 'human', operationId: 'undo',
      mutation: { type: 'undo' } })).status).toBe('applied')
    await check(41)
    const object = { format: 'xlsx', target: { sheet, cell: 'A1' } }
    const native = await read(xlsx, { object })
    expect(native.object).toMatchObject({ xml: expect.stringContaining('18') })
    await write(xlsx, { ...object, native: { path: [{ name: 'v' }], xml: '<v>40</v>' } })
    await check(63)
    const wordTarget = { format: 'docx', target: { kind: 'paragraph', paragraph: 0 } }
    await write(docx, { ...wordTarget, properties: ['<w:spacing w:after="160"/>'] })
    expect((await read(docx, { object: wordTarget })).object).toMatchObject({ xml: expect.stringContaining('w:after="160"') })
    const file = join(dir, '报名.glx')
    await host.saveGlx(documentId, file)
    await closeTestDocuments(host)
    session = createGlxProjectSession(cold.registry.get((await cold.open(file)).documentId), { actor: 'human' })
    await check(63)
    await write(xlsx, edit)
    await check(58)
  } finally {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 45000)

it('refreshes a stale chart from the embedded workbook through the native editor only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'office-chart-'))
  const host = new DocumentHostService(join(dir, 'host'))
  try {
    const files = unzipSync(await pptxEditableChartsFixture())
    const chartPart = 'ppt/charts/chart1.xml'
    files[chartPart] = strToU8(strFromU8(files[chartPart]).replace('<c:v>18</c:v>', '<c:v>99</c:v>'))
    const { documentId, revision } = await host.createGlx(createGlxModel({ title: '图表', files: { [pptx]: zipSync(files) } }))
    const session = createGlxProjectSession(host.registry.get(documentId), { actor: 'human' })
    const { data } = await executeGlxOffice(session, 'office.inspect', { path: pptx })
    if (data.inspection?.format !== 'pptx') throw new Error('缺少演示文稿')
    const slide = data.inspection.slides[0], shape = slide.shapes.find(n => n.chart)!, chart = shape.chart!
    expect(chart.series[0].values[1].value).toBe(99)
    const input = { path: pptx, expectedVersion: data.binding.fileVersion, content: { format: 'pptx', edits: [
      { type: 'chartRefresh', slide: 0, shapeId: shape.shapeId, part: slide.part, partVersion: slide.partVersion,
        chartPart: chart.part, chartVersion: chart.partVersion },
    ] } }
    await expect(executeGlxOffice(session, 'office.edit', input, { expectedRevision: revision })).rejects.toThrow()
    const result = await executeGlxOffice(session, 'office.edit', input, { expectedRevision: revision, nativeEditor: true })
    expect(result.data.revision).toBe(revision + 1)
    if (result.data.inspection?.format !== 'pptx') throw new Error('缺少更新后的演示文稿')
    expect(result.data.inspection.slides[0].shapes.find(n => n.chart)!.chart!.series[0].values[1].value).toBe(18)
  } finally {
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30000)

it('renders every slide and Word text in a compiled offline reader without speaker notes or original packages', async () => {
  const data = modelToProjectData(await model())
  const parts = unzipSync(data.files[pptx] as Uint8Array)
  const slide = 'ppt/slides/slide1.xml', rels = 'ppt/slides/_rels/slide1.xml.rels'
  parts[slide] = strToU8(strFromU8(parts[slide]).replace('</p:cNvPr>',
    '<a:hlinkClick r:id="nextPage" action="ppaction://hlinksldjump"/></p:cNvPr>'))
  parts[rels] = strToU8(strFromU8(parts[rels]).replace('</Relationships>',
    '<Relationship Id="nextPage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/></Relationships>'))
  data.files[pptx] = zipSync(parts)
  data.canvas.blocks = [docx, pptx].map((path, z) => ({
    id: 'block' + z, path, shared: true, pageId: 'start', frame: { x: z * 640, y: 0, w: 640, h: 520, z },
  }))
  const browser = await launchTestChromium()
  try {
    const preview = await browser.newPage({ offline: true })
    const bundle = await build({ stdin: { contents: 'export { buildEmbeddedOfficeHtml } from "./src/renderer/composition/officePreview"',
      resolveDir: process.cwd() }, bundle: true, format: 'iife', globalName: 'office', write: false,
      platform: 'browser', loader: { '.css': 'empty' }, logLevel: 'silent' })
    await preview.addScriptTag({ content: bundle.outputFiles[0].text })
    const { html } = await compileDelivery(data, {
      renderOffice: (path, bytes) => renderOffice(path, bytes, (snapshot, view) =>
        preview.evaluate(({ bytes, inspection, view }) =>
          Reflect.get(window, 'office').buildEmbeddedOfficeHtml({ bytes: Uint8Array.from(bytes), inspection }, view),
        { bytes: [...snapshot.bytes], inspection: snapshot.inspection, view })),
    })
    expect(html).not.toMatch(/内部讲稿|原件\//)
    const page = await browser.newPage({ offline: true })
    await page.setContent(html)
    const word = page.frameLocator('[data-block="block0"] iframe')
    expect(await word.locator('body').innerText()).toContain('合计 41 人')
    const deck = page.frameLocator('[data-block="block1"] iframe')
    await deck.frameLocator('#view-0').locator('a[data-slide="2"]').first().click({ timeout: 3500 })
    await deck.locator('#view-1').waitFor({ state: 'visible', timeout: 3500 })
    expect(await deck.frameLocator('#view-1').locator('svg').first().textContent()).toContain('简报原文')
    await deck.getByRole('radio', { name: '第 3 页' }).click()
    expect(await deck.frameLocator('#view-2').locator('svg').first().textContent()).toContain('标题位置')
    expect(await deck.locator('#view-2').isVisible()).toBe(true)
    expect(await deck.locator('#view-0').isVisible()).toBe(false)
  } finally { await browser.close() }
}, 40000)
