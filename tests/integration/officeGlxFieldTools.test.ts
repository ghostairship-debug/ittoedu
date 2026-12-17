// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { EmbeddedWorkbookOrigin } from '../../src/shared/contracts/component-platform/project'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { OfficeFieldInspection, OfficeTableTarget } from '../../src/shared/workbench/officeFields'
import type { OfficeTableChoice } from '../../src/shared/workbench/officeTableTargets'
import type { OfficeRangeSource, WorkspaceOfficeLinksResponse } from '../../src/shared/workbench/workspaceOfficeLinks'

const glx = '春游.glx', sheet = '名单', name = '报名.xlsx'
type Summary = OfficeFieldInspection & {
  embedded: EmbeddedWorkbookOrigin
  tables: OfficeTableChoice[]
  workbook: WorkspaceOfficeLinksResponse['workbook']
  range: NonNullable<WorkspaceOfficeLinksResponse['range']> & { target: OfficeTableTarget; source: OfficeRangeSource }
}

async function fixture(format: 'pptx' | 'docx', rows = [['', ''], ['', '']]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-glx-tools-'))
  const host = new DocumentHostService(path.join(root, 'owner')), office = new OfficeFileService(host)
  const target = '通知.' + format, filename = path.join(root, target)
  const access = { runId: 'fields', workspaceRoot: root, permission: 'workspace' } as const
  onTestFinished(async () => {
    host.agentFiles.releaseRun(access.runId)
    await office.closeWorking(filename, true)
    if (path.dirname(path.resolve(root)) === path.resolve(os.tmpdir())) await fs.rm(root, { recursive: true, force: true })
  })
  const { bytes } = await applyOfficeContent(undefined, format === 'pptx'
    ? { operation: 'create', format, slides: [{ title: '待填', table: { rows } }] }
    : { operation: 'create', format, blocks: [{ type: 'paragraph', text: '待填' }, { type: 'table', rows }] })
  await fs.writeFile(filename, bytes)
  const projectId = 'spring'
  async function save(counts: number[], projectKey = projectId) {
    const project = createBlankCourseProjectV10('春游')
    project.id = projectKey
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    const assets: Record<string, Uint8Array> = {}
    const books = await Promise.all(counts.map(count => applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: sheet, rows: [['班级', '人数'], ['乙班', count]] }] })))
    books.forEach((book, index) => {
      const id = 'book' + index, view = 'table' + index
      assets[id] = book.bytes
      project.assets[id] = { id, path: 'workbooks/' + id + '.xlsx', filename: name, workbookVersion: resourceContentSha256(book.bytes) }
      project.instances[view] = { id: view, definitionId: WEB_DEFINITION.id, data: { html: '<table></table>' },
        authoring: { workbook: { assetId: id, sheet, range: 'A1:B2' } } }
      project.instances[project.rootIds[0]].childIds!.push(view)
    })
    await fs.writeFile(path.join(root, glx), createCourseProjectV10Archive({ project, resources: { assets, components: {} } }))
  }
  let number = 0
  async function inspect(links: object | true) {
    const outcome = await host.agentFiles.executeOffice(access, 'office.inspect', { path: target, links }, 'read-' + ++number)
    expect(JSON.stringify(outcome.data)).not.toMatch(/observedBytes|sourceVersion/)
    return (outcome.data as { links: Summary }).links
  }
  const change = (field: object) => host.agentFiles.executeOffice(access, 'office.edit', { path: target, content: { format, field } }, 'edit-' + ++number)
  const saved = async () => inspectOfficeFields(await fs.readFile(filename))
  return { office, host, access, filename, projectId, save, inspect, change, saved }
}

it('keeps observations separate for same-name GLX originals and rejects a changed book or replacement project', async () => {
  const { projectId, save, inspect, change, saved } = await fixture('docx')
  await save([18, 23])
  await expect(inspect({ path: glx, workbook: name })).rejects.toThrow(/book0.*book1/)
  const first = await inspect({ path: glx, workbook: 'book0' })
  expect(first.embedded).toEqual({ projectId, assetId: 'book0', name })
  expect(first.workbook?.cells.at(-1)).toEqual({ cell: 'B2', value: '18' })
  const bind = { action: 'bind', paragraphId: first.paragraphs[0].id, start: 0, text: '待填' }
  const source = { path: glx, sheet, cell: 'B2', mode: 'manual' }
  await expect(change({ ...bind, source: { ...source, workbook: 'book1' } })).rejects.toThrow('先用 office.inspect')
  const second = await inspect({ path: glx, workbook: 'book1' })
  expect(second.embedded.assetId).toBe('book1')
  await change({ ...bind, source: { ...source, embedded: first.embedded } })
  const [{ id }] = (await saved()).fields
  expect((await saved()).fields).toMatchObject([{ value: '18', source: { embedded: first.embedded } }])
  const switchBook = { action: 'relink', id, source: { ...source, workbook: 'book1' } }
  await save([18, 27])
  await expect(change(switchBook)).rejects.toThrow('来源已变化')
  await inspect({ path: glx, workbook: 'book1' })
  await change(switchBook)
  expect((await saved()).fields).toMatchObject([{ id, value: '27', source: { embedded: second.embedded } }])
  await save([18, 27], 'different')
  await expect(change(switchBook)).rejects.toThrow('先用 office.inspect')
})

it.each(['docx', 'pptx'] as const)('previews a saved GLX range and binds it into an open %s table in one operation', async format => {
  const { office, filename, inspect, change, save, saved } = await fixture(format)
  await save([23])
  const binding = await office.bindWorking(filename, true)
  const info = await inspect({ path: glx })
  const target = info.tables[0].target
  const options = { path: glx, workbook: name, range: 'A1:B2', sheet, target, mode: 'live' }
  const preview = await inspect(options)
  expect(preview.range.cells.map(item => item.value)).toEqual(['班级', '人数', '乙班', '23'])
  expect(preview.range.source.embedded).toEqual(info.embedded)
  expect((await office.history(binding)).undoDepth).toBe(0)
  const bind = ({ target, version, source }: Summary['range']) => change({ action: 'bindRange', version, source, target })
  await save([24])
  await expect(bind(preview.range)).rejects.toThrow('来源已变化')
  await bind((await inspect(options)).range)
  const draft = await office.bindWorking(filename)
  expect((await office.history(draft)).undoDepth).toBe(1)
  expect((await saved()).fields).toEqual([])
  await office.saveWorking(draft)
  const fields = (await saved()).fields
  expect(fields.map(field => field.value)).toEqual(['班级', '人数', '乙班', '24'])
  expect(fields.at(-1)?.source).toMatchObject({ path: glx, embedded: info.embedded, cell: 'B2', anchor: { cell: 'B2', sheet } })
})

it('checks all destination cells against a frozen PowerPoint selection before applying a GLX range', async () => {
  const { host, access, office, filename, inspect, change, save } = await fixture('pptx')
  await save([23])
  const binding = await office.bindWorking(filename, true)
  const target = (await inspect(true)).tables[0].target
  if (target.format !== 'pptx') throw new Error('Expected a PowerPoint table')
  host.agentFiles.captureOfficeDraftTargets(access.runId, { openFiles: [], references: [], officeCard: {
    ...binding, restrictToSelection: true, selection: { format: 'pptx', page: 0, part: target.part, shapeIds: [target.shapeId],
      tableCells: [{ row: 0, column: 0 }] },
  } })
  const { range } = await inspect({ path: glx, sheet, range: 'A1:B2', target, mode: 'manual' })
  await expect(change({ action: 'bindRange', target, source: range.source, version: range.version })).rejects.toThrow('超出表格选区')
  expect((await office.history(binding)).undoDepth).toBe(0)
})

it('uses logical Word columns after a merged heading when enforcing the frozen selection', async () => {
  const { host, access, office, filename, inspect, change, save } = await fixture('docx', [['标题', '', '甲', '乙']])
  await save([23])
  const { binding } = await office.edit(await office.bindWorking(filename, true), { format: 'docx', operation: 'edit', edits: [
    { type: 'tableStructure', action: 'mergeCells', table: 0, row: 0, column: 0, columnCount: 2 },
  ] }, { actor: 'human' })
  const result = await inspect(true)
  expect(result.tables[0].columns).toBe(4)
  const { paragraph } = result.paragraphs.find(item => item.text === '乙')!
  host.agentFiles.captureOfficeDraftTargets(access.runId, { references: [], openFiles: [], officeCard: {
    ...binding, restrictToSelection: true, selection: { format: 'docx', start: { paragraph, offset: 0 },
      end: { paragraph, offset: 1 }, wholeParagraphs: [paragraph] },
  } })
  async function bind(column: number) {
    const target = { ...result.tables[0].target, column }
    const { range } = await inspect({ path: glx, sheet, range: 'B2', target, mode: 'manual' })
    return change({ action: 'bindRange', target, source: range.source, version: range.version })
  }
  await expect(bind(2)).rejects.toThrow('超出表格选区')
  await bind(3)
  expect((await inspect(true)).paragraphs.slice(-2).map(item => item.text)).toEqual(['甲', '23'])
})
