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
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectOfficeFields, projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'
import type { WorkbookStructureCommand } from '../../src/shared/workbench/workbookStructure'

const sheet = '报名', name = '统计.xlsx', projectFile = '活动.glx'
const insert = { type: 'insertRows', sheet, index: 2, count: 1 } as const
async function fixture() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-office-source-'))
  onTestFinished(async () => { await fs.rm(home, { recursive: true, force: true }) })
  const root = path.join(home, '工作空间'), versions = path.join(home, 'versions')
  await fs.mkdir(root)
  const host = new DocumentHostService(path.join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
  const run = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) => operateWorkspaceOfficeLinks(
    host.files, workspaceOfficeLinksRequestSchema.parse({ type: 'workspace-office-links', workspaceId, binding, request }), office, versions)
  const project = createBlankCourseProjectV10()
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const base = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [['班级', '计划', '实报'], ['甲', 30, 18], ['乙', 30, 23]] }] })
  const embedded = (assetId: string) => ({ projectId: project.id, assetId, name })
  const assets: Record<string, Uint8Array> = {}
  async function replace(id: string, moves: WorkbookStructureCommand[], cell: string, value: number, page = sheet) {
    const { bytes } = await applyOfficeContent(base.bytes, { format: 'xlsx', operation: 'edit',
      edits: [...moves, { sheet: page, cell, value }] })
    assets[id] = bytes
    project.assets[id] = { id, path: 'workbooks/' + id + '.xlsx', filename: name, workbookMoves: moves, workbookVersion: resourceContentSha256(bytes) }
  }
  const save = (file = projectFile) => fs.writeFile(path.join(root, file), createCourseProjectV10Archive({
    project, resources: { assets, components: {} },
  }))
  for (const id of ['a', 'b']) {
    await replace(id, [insert], 'C2', 10)
    project.instances[id] = { id, definitionId: WEB_DEFINITION.id, data: { html: '<table></table>' },
      authoring: { workbook: { assetId: id, sheet, range: 'A1' } } }
    project.instances[project.rootIds[0]].childIds!.push(id)
  }
  await save()
  return { office, root, host, workspaceId, rootEntryId, versions, embedded, assets, run, replace, save }
}

it('reads two same-named GLX workbooks separately and follows a different saved branch after reopening Word', async () => {
  const { office, root, run, embedded, replace, save, assets } = await fixture()
  const file = path.join(root, '通知.docx')
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '23 和 23' }] })
  await fs.writeFile(file, doc.bytes)
  const opened = await office.bindWorking(file, true)
  const source = { path: projectFile, embedded: embedded('a'), mode: 'live', sheet, cell: 'C4' } as const
  const preview = await run(opened, { action: 'sheet', path: projectFile, embedded: source.embedded })
  expect(preview.sourceVersion).toBe(resourceContentSha256(assets.a))
  const bind = { action: 'bind', paragraphId: 'p0', start: 0, text: '23', source, sourceVersion: preview.sourceVersion } as const
  const first = await run(opened, bind)
  const other = await run(first.binding, { action: 'relink', id: first.inspection.fields[0].id, source: { ...source, embedded: embedded('b') } })
  expect(other.changed).toBe(true)
  const both = await run(other.binding, { ...bind, start: 5 })
  const ids = both.inspection.fields.map(field => field.id)
  await office.saveWorking(both.binding)
  await office.closeWorking(file, false)
  const original = await fs.readFile(file)
  const anchor = { sheet, cell: 'C3', from: 0 }
  expect(inspectOfficeFields(original).fields).toMatchObject([
    { source: { embedded: embedded('b'), anchor } }, { source: { embedded: embedded('a'), anchor } },
  ])
  expect(() => projectEmbeddedFields(new OfficePackage(original), { type: 'convertMany',
    values: Object.fromEntries(ids.map(id => [id, '23'])) })).toThrow('同一 Excel 工作簿')
  await replace('a', [{ type: 'insertColumns', sheet, index: 2, count: 1 }, { type: 'sheetRename', sheet, name: '本期' }], 'D3', 27, '本期')
  await replace('b', [insert], 'C4', 25)
  await save()
  const reopened = await office.bindWorking(file, true)
  await expect(run(reopened, { action: 'relink', id: ids[0], source, sourceVersion: preview.sourceVersion }))
    .rejects.toThrow('来源已变化')
  const updated = await run(reopened, { action: 'refresh', liveOnly: true, changedPaths: [projectFile] })
  expect(updated.inspection.fields).toMatchObject([
    { id: ids[0], source: { cell: 'C4', anchor }, value: '25', adoptedVersion: resourceContentSha256(assets.b) },
    { id: ids[1], source: { sheet: '本期', cell: 'D3', anchor }, value: '27', adoptedVersion: resourceContentSha256(assets.a) },
  ])
  await save('另存.glx')
  const moved = await run(updated.binding, { action: 'relocate', from: projectFile, to: '另存.glx', fieldIds: ids })
  expect(moved.inspection.fields.map(f => f.source.path)).toEqual(['另存.glx', '另存.glx'])
  await replace('a', [{ type: 'deleteRows', sheet, index: 3, count: 1 }, { type: 'insertRows', sheet, index: 3, count: 1 }], 'C3', 99)
  await save('另存.glx')
  const deleted = await run(moved.binding, { action: 'refresh', id: ids[1] })
  expect(deleted.changed).toBe(false)
  expect(deleted.notices[0]).toContain('已删除')
  expect(deleted.inspection.fields[1].value).toBe('27')
}, 20_000)

it('pins a PPT range to an archived GLX and distinguishes newly inserted cells when resuming live updates', async () => {
  const { office, root, host, run, workspaceId, rootEntryId, versions, embedded, replace, save, assets } = await fixture()
  const entries = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
  const entry = entries.entries.find(file => file.name === projectFile)
  if (entry?.status !== 'accessible') throw new Error('Missing GLX')
  const { commit } = await operateWorkspaceVersions(host.files, { type: 'workspace-versions', workspaceId,
    request: { action: 'create', entryIds: [entry.entryId], name: '第一版' } }, versions)
  const version = resourceContentSha256(assets.a)
  await replace('a', [{ ...insert, count: 2 }], 'C5', 31)
  await save()
  const file = path.join(root, '汇报.pptx')
  const deck = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '人数', table: { rows: [['甲', ''], ['乙', ''], ['丙', '']] } }] })
  await fs.writeFile(file, deck.bytes)
  const binding = await office.bindWorking(file, true)
  const view = (await office.inspect(binding, 'pptx')).inspection
  if (view.format !== 'pptx') throw new Error('Missing PPT')
  const slide = view.slides[0]
  const target = { format: 'pptx', part: slide.part, shapeId: slide.shapes.find(shape => shape.kind === 'table')!.shapeId, row: 0, column: 1 } as const
  const source = { path: projectFile, embedded: embedded('a'), mode: 'pinned', commit, sheet, range: 'C2:C4' } as const
  const preview = await run(binding, { action: 'previewRange', source, target })
  expect(preview.sourceVersion).toBe(version)
  expect(preview.range?.cells.map(c => c.value)).toEqual(['10', '18', '23'])
  const bound = await run(binding, { action: 'bindRange', source, target, version: preview.range!.version })
  const fields = bound.inspection.fields
  expect(fields[0]).toMatchObject({ adoptedVersion: version, source: { anchor: { from: 1, prefix: expect.any(String) } } })
  expect(fields[2]).toMatchObject({ adoptedVersion: version, source: { anchor: { sheet, cell: 'C3', from: 0 } } })
  expect((await run(bound.binding, { action: 'refresh' })).changed).toBe(false)
  const refused = await run(bound.binding, { action: 'mode', id: fields[0].id, mode: 'live' })
  expect(refused.changed).toBe(false)
  expect(refused.notices[0]).toContain('重新选择')
  const live = await run(bound.binding, { action: 'mode', id: fields[2].id, mode: 'live' })
  expect(live.inspection.fields[2]).toMatchObject({ source: { cell: 'C5', mode: 'live' }, value: '31' })
  expect(live.inspection.fields[0]).toEqual(fields[0])
}, 20_000)
