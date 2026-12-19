import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { currentEmbeddedSources, workspaceEmbeddedInventory, workspaceEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import type { ComponentAuthoring } from '../../src/shared/contracts/component-platform/project'
import { originalImageExtension } from '../../src/shared/document/fileResourceMime'

function fixture() {
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.assets.book = { id: 'book', filename: '预算.xlsx', path: 'workbooks/book.xlsx', workbookVersion: 'v1',
    workspaceLink: { path: '计划/预算.xlsx', mode: 'manual', version: 'v1' } }
  const root = project.instances[project.rootIds[0]]
  root.name = '周末安排'
  const add = (id: string, authoring: ComponentAuthoring) => {
    project.instances[id] = { id, authoring, definitionId: authoring.workbookProgram ? HTML_PROGRAM_DEFINITION.id : WEB_DEFINITION.id,
      data: { html: '<p>预算</p>' }, frame: { width: 240, height: 180, transform: [1, 0, 0, 1, 100, 100] } }
    root.childIds!.push(id)
  }
  return { project, add }
}

it('follows saved, shared views by identity and reads actual field positions in reordered slides', async () => {
  const { project, add } = fixture()
  const ref = { assetId: 'book', sheet: '春游', cell: 'C2' }
  const [doc, ppt] = await Promise.all([
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '通知' }, { type: 'paragraph', text: '费用' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '费用' }, { title: '介绍' }] }),
  ])
  const word = new OfficePackage(doc.bytes), deck = new OfficePackage(ppt.bytes)
  for (const pkg of [word, deck]) {
    const paragraph = projectEmbeddedFields(pkg).paragraphs.find(p => p.text === '费用')!
    projectEmbeddedFields(pkg, { type: 'bind', id: 'cost', paragraphId: paragraph.id, start: 0, text: '费用', value: '80' })
  }
  const main = deck.main()
  const [first, second] = descendants(deck.xml(main), NS.slide, 'sldId')
  first.parentNode!.insertBefore(second, first)
  deck.write(main)
  project.assets.doc = { id: 'doc', path: 'office/doc.docx', officeVersion: 'd1', officeCells: { cost: ref } }
  project.assets.slides = { id: 'slides', path: 'office/slides.pptx', officeVersion: 's1', officeCells: { cost: ref } }
  const layer = newLayer('text', { name: '总费用' })
  const design = { format: 'guoling.design', version: 1, board: { ...newDesign(), layers: [layer] }, assets: [] }
  project.assets.poster = { id: 'poster', path: 'designs/poster.design.json', designVersion: 'p1', officeCells: { [layer.id]: ref } }
  project.assets.copy = { id: 'copy', filename: '预算.xlsx', path: 'workbooks/copy.xlsx', workbookVersion: 'v1' }
  add('a', { workbook: { assetId: 'book', sheet: '春游', range: 'A1:B2' } })
  add('b', { workbook: { assetId: 'book', sheet: '春游', range: 'C2' } })
  add('copyView', { workbook: { assetId: 'copy', sheet: '春游', range: 'A1:B2' } })
  add('word', { officeView: { format: 'docx', assetId: 'doc', start: 1, end: 1 } })
  add('ppt', { officeView: { format: 'pptx', assetId: 'slides', slidePart: 'ppt/slides/slide1.xml' } })
  add('posterView', { designView: { assetId: 'poster' } })
  add('program', { workbookProgram: { assetId: 'book', sheet: '春游', range: 'H1:I4', input: 'C3', read: ['C2'], values: '{}' } })
  const bytes = createCourseProjectV10Archive({ project, resources: { assets: {
    book: Uint8Array.of(1), copy: Uint8Array.of(1), doc: word.save(), slides: deck.save(), poster: strToU8(JSON.stringify(design)),
  }, components: {} } })
  const sources = workspaceEmbeddedSources(bytes)
  const book = sources.find(source => source.id === 'book')!
  expect(book.origin).toEqual({ path: '计划/预算.xlsx', mode: 'manual' })
  expect(book.views.map(view => view.detail)).toEqual(['春游!A1:B2', '春游!C2'])
  expect(book.views[0].location).toBe('第 1 页 · 周末安排')
  expect(sources.find(source => source.id === 'copy')).toMatchObject({ name: '预算.xlsx', views: [{ instanceId: 'copyView' }], readers: [] })
  expect(sources.find(source => source.id === 'slides')?.views[0].detail).toBe('幻灯片第 2 页')
  const fields = Object.fromEntries(book.readers.map(item => [item.id, item.fields]))
  expect(fields.doc).toEqual(['春游!C2 → 第 2 段（仅原件中）'])
  expect(fields.slides[0]).toContain('春游!C2 → 第 2 页')
  expect(fields.poster).toEqual(['春游!C2 → 图层「总费用」'])
  expect(fields.program).toEqual(['已开放 春游!C2', '试算 春游!C3 → H1:I4'])
  expect(sources.find(source => source.id === 'program')?.views[0].detail).toBe('可用读数来自 预算.xlsx')
})

it('reads the active unsaved model without repacking or opening unrelated originals', () => {
  const { project, add } = fixture()
  const layer = newLayer('text', { name: '费用' })
  const design = { format: 'guoling.design', version: 1, board: { ...newDesign(), layers: [layer] }, assets: [] }
  project.assets.poster = { id: 'poster', path: 'designs/poster.design.json', designVersion: 'p1',
    officeCells: { [layer.id]: { assetId: 'book', sheet: '春游', cell: 'B2' } } }
  project.assets.unused = { id: 'unused', path: 'office/unused.pptx', officeVersion: 'v1' }
  project.assets.cover = { id: 'cover', kind: 'image', path: 'assets/cover.png',
    workspaceLink: { path: '配图/封面.png', mode: 'manual', version: 'v1' } }
  project.definitions.image = { id: 'image', role: 'content', implementation: { kind: 'builtin', key: 'guoling.image' } }
  project.instances.photo = { id: 'photo', definitionId: 'image', name: '封面', data: { assetId: 'cover', originalAssetId: 'cover' } }
  project.instances[project.rootIds[0]].childIds!.push('photo')
  add('posterView', { designView: { assetId: 'poster' } })
  const assets = { book: Uint8Array.of(1), unused: Uint8Array.of(2), cover: Uint8Array.of(3), poster: strToU8(JSON.stringify(design)) }
  const model = { kind: 'course-v10' as const, project, resources: { assets, components: {} } }
  const saved = workspaceEmbeddedInventory(createCourseProjectV10Archive(model))
  expect(saved).toEqual({ projectId: project.id, internal: currentEmbeddedSources(model) })
  expect(saved.internal[0].readers[0].fields).toEqual(['春游!B2 → 图层「费用」'])
  for (const id of ['book', 'unused', 'cover']) Object.defineProperty(assets, id, {
    get() { throw new Error('Unexpected resource read: ' + id) },
  })
  project.instances[project.rootIds[0]].name = '未保存的安排'
  layer.name = '人均费用'
  assets.poster = strToU8(JSON.stringify(design))
  project.assets.poster.designVersion = 'p2'
  add('newView', { workbook: { assetId: 'book', sheet: '春游', range: 'C4' } })
  const current = currentEmbeddedSources(model)
  expect(current[0].views).toEqual([{ instanceId: 'newView', location: '第 1 页 · 未保存的安排', detail: '春游!C4',
    areas: { sheet: '春游', ranges: ['C4'] } }])
  expect(current[0].readers[0].fields).toEqual(['春游!B2 → 图层「人均费用」'])
  expect(current.find(item => item.id === 'cover')?.views[0].detail).toBe('封面')
  expect(saved.internal[0].views).toEqual([])
})

it('lists a shared embedded picture after unlink without counting a pixel derivative as the same original', () => {
  const { project } = fixture()
  project.assets.cover = { id: 'cover', kind: 'image', path: 'assets/cover.svg', mimeType: 'image/svg+xml' }
  project.assets.crop = { id: 'crop', kind: 'image', path: 'assets/crop.png', mimeType: 'image/png' }
  project.definitions.image = { id: 'image', role: 'content', implementation: { kind: 'builtin', key: 'guoling.image' } }
  for (const id of ['a', 'b', 'crop']) {
    project.instances[id] = { id, name: id, definitionId: 'image', data: { assetId: id === 'crop' ? id : 'cover', originalAssetId: 'cover' } }
    project.instances[project.rootIds[0]].childIds!.push(id)
  }
  const result = currentEmbeddedSources({ kind: 'course-v10', project, resources: { assets: {}, components: {} } })
    .filter(item => item.format === 'image')
  expect(result).toMatchObject([{ name: 'cover.svg', views: [{ instanceId: 'a' }, { instanceId: 'b' }] }])
  expect(result[0].origin).toBeUndefined()
  expect(originalImageExtension('地图', 'image/svg+xml')).toBe('svg')
  expect(originalImageExtension('Photo.JPEG', 'image/jpeg')).toBe('jpeg')
  expect(originalImageExtension('Demo.jpg', 'image/webp')).toBe('webp')
})

it('retains the saved address if an original cannot supply its label in an older path-based package', () => {
  const { project } = fixture()
  project.assets.text = { id: 'text', path: 'office/note.docx', officeVersion: 'd1',
    officeCells: { amount: { assetId: 'book', sheet: 'Sheet1', cell: 'A4' } } }
  const sources = workspaceEmbeddedSources(zipSync({ 'project.json': strToU8(JSON.stringify(project)), 'office/note.docx': Uint8Array.of(0) }))
  expect(sources[0].readers).toMatchObject([{ id: 'text', location: '仅原件，暂无展示', fields: ['Sheet1!A4 → 字段位置待核对'] }])
})
