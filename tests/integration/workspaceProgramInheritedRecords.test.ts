// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { createDomAuthoring } from '../../src/components/web/authoringDom'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { boundAssets, planProgramAdoption, planProgramLink } from '../../src/core/course/embeddedProgram'
import { planProgramMemberEdit } from '../../src/core/course/embeddedProgramFiles'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import { prepareEmbeddedProgramFiles } from '../../src/main/workbench/htmlImport/embeddedProgramFiles'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { readWorkspaceProgramSource } from '../../src/main/workbench/workspaceLinks'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { ComponentEdit, ComponentInstance } from '../../src/shared/contracts/component-platform'
import { patchHtmlAuthoringRecords, type HtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { priorProgramFiles } from '../../src/shared/workbench/workspaceLinks'

const page = '<!doctype html><html><body><h1 id="title">路线</h1></body></html>'
const title = (text: string, color = 'red', y = 4): HtmlAuthoringRecords => ({
  title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }], baseline: '路线' },
    overrides: { text, style: { color, 'font-size': '20px' }, geometry: { translateX: 2, translateY: y } } },
})

function visibleTitle(instance: Pick<ComponentInstance, 'data' | 'authoring'>) {
  const dom = new JSDOM((instance.data as WebData).html)
  const doc = dom.window.document
  const author = createDomAuthoring(doc.documentElement, { records: () => instance.authoring?.records ?? {} })
  try { return doc.querySelector('#title')!.textContent }
  finally { author.dispose(); dom.window.close() }
}

async function fixture(linked: boolean, sourcePage = page, initial = title('春季线路')) {
  const root = await mkdtemp(join(tmpdir(), 'inherited-web-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const files = new WorkspaceFiles(), { workspaceId } = await files.registerRoot(root)
  const input = { mode: 'live' as const, path: '投票.html' }
  const driver = new CourseV10Driver(), project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.vote = { id: 'vote', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  project.instances[project.rootIds[0]].childIds = ['vote']
  type Course = Extract<DocumentModel, { kind: 'course-v10' }>
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const instance = () => model.project.instances.vote
  const apply = (edits: ComponentEdit[]) => {
    const command = captureComponentOperation(model.project, edits, [], { resources: model.resources })
    model = driver.load(driver.serialize(driver.apply(model, command))) as Course
  }
  async function source(html: string) {
    await writeFile(join(root, input.path), html)
    return readWorkspaceProgramSource(files, workspaceId, { action: 'program', path: input.path, instance: instance(),
      assetVersions: boundAssets(instance(), model.resources.assets), ...priorProgramFiles(instance(), model.resources.assets) })
  }
  const original = await source(patchHtmlAuthoringRecords(sourcePage, initial))
  apply(planProgramAdoption(model, instance(), { source: original, input: linked ? input : undefined }).edits)
  return { instance, apply, source, root, input, model: () => model, async replace(records: HtmlAuthoringRecords) {
    const html = patchHtmlAuthoringRecords(sourcePage, records)
    if (linked) {
      const next = await source(html)
      apply(planProgramLink(model, 'vote', { action: 'adopt', input, source: next }))
      return next.notices
    }
    const result = await planProgramMemberEdit(model, 'vote', { [input.path]: html }, prepareEmbeddedProgramFiles)
    apply(result.edits)
    return result.notices
  } }
}

it('reports that an adopted sibling supplies the fetch on initial adoption and on a data-only live refresh', async () => {
  const f = await fixture(false, page, {})
  const book = await createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '场次', rows: [[52]] }] })
  f.model().resources.assets.book = book
  f.model().project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', workbookVersion: resourceContentSha256(book) }
  const values = JSON.stringify({ name: '场次', cells: { A1: 52 } })
  f.instance().authoring!.workbookProgram = { assetId: 'book', sheet: '场次', read: ['A1'], values }
  const markup = '<script>fetch("./workbook.json").then(r=>r.json())</script>'
  for (const value of [73, 81, 96]) {
    const external = JSON.stringify({ name: '场次', cells: { A1: value } })
    await writeFile(join(f.root, 'workbook.json'), external)
    const source = await f.source(markup)
    expect(source.notices.join(' ')).toContain('读取随源码采用的 workbook.json')
    f.apply(value === 73 ? planProgramAdoption(f.model(), f.instance(), { source }).edits :
      planProgramLink(f.model(), 'vote', { action: 'adopt', input: f.input, source }))
    expect(f.instance().authoring!.workbookProgram!.values).toBe(values)
    const data = f.instance().data as WebData
    const [token, asset] = Object.entries(data.resourceBindings!)[0]
    expect(data.html).toContain(token)
    expect(new TextDecoder().decode(f.model().resources.assets[asset])).toBe(external)
  }
  expect((await f.source('<p>workbook.json</p>')).notices.join(' ')).not.toContain('读取随源码采用')
})

it('removing an inherited title in the embedded HTML restores the page text on reopen and in the reader', async () => {
  const f = await fixture(false)
  expect(visibleTitle(f.instance())).toBe('春季线路')
  await f.replace({})
  expect(visibleTitle(f.instance())).toBe('路线')
  const { project, resources } = f.model()
  const { payload } = await buildPublishedCourseV4({ project, assetBytes: resources.assets },
    { compilation: new InMemoryComponentCompilation(createEsbuildComponentCompiler()) })
  expect(visibleTitle(payload.instances.vote)).toBe('路线')
})

it('follows inherited fields on refresh while preserving later GLX changes on the very same heading', async () => {
  const f = await fixture(true)
  const edit = (path: string[], value: string | number): ComponentEdit =>
    ({ type: 'authoring.set', instanceId: 'vote', path: ['records', 'title', 'overrides', ...path], value })
  f.apply([edit(['style', 'font-size'], '32px'), edit(['geometry', 'translateX'], 44)])
  const notices = await f.replace(title('新线路', 'blue', 12))
  expect(notices.join(' ')).not.toContain('同时有改动')
  expect(f.instance().authoring!.records!.title.overrides).toEqual({ text: '新线路',
    style: { color: 'blue', 'font-size': '32px' }, geometry: { translateX: 44, translateY: 12 } })
  f.apply([edit(['text'], '工程手改')])
  expect((await f.replace(title('新线路', 'green', 12))).join(' ')).not.toContain('同时有改动')
  expect(visibleTitle(f.instance())).toBe('工程手改')
  expect((await f.replace(title('外部再次修改'))).join(' ')).toContain('保留工程内的手改')
  expect(visibleTitle(f.instance())).toBe('工程手改')
})

it('recognises a source-owned inline picture after import has replaced its data URL with an asset token', async () => {
  const image = (color: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect fill="${color}"/></svg>`)
  const url = (color: string) => 'data:image/svg+xml;base64,' + image(color).toString('base64')
  const record = (color: string): HtmlAuthoringRecords => ({
    cover: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'img', index: 0 }], baseline: url('black') },
      overrides: { src: url(color) } },
  })
  const f = await fixture(false, `<img src="${url('black')}">`, record('red'))
  await f.replace(record('blue'))
  const token = f.instance().authoring!.records!.cover.overrides.src!
  const id = (f.instance().data as WebData).resourceBindings![token]
  expect(Buffer.from(f.model().resources.assets[id])).toEqual(image('blue'))
})
