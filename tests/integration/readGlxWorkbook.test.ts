// @vitest-environment node
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { createXlsx, inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { readGlxWorkbook, workspaceEmbeddedInventory, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

// Keep the real inflater, observing only which members it actually returns.
const inflated = vi.hoisted(() => [] as string[])
vi.mock('fflate', async importOriginal => {
  const original = await importOriginal<typeof import('fflate')>()
  return { ...original, unzipSync(...args: Parameters<typeof original.unzipSync>) {
    const entries = original.unzipSync(...args)
    inflated.push(...Object.keys(entries))
    return entries
  } }
})

const name = '报名.xlsx'
const origin = { projectId: 'source-project', assetId: 'source-book', name: '上期.xlsx' }
const rename = { type: 'sheetRename', sheet: '原表', name: '报名' } as const

async function fixture() {
  const book = (count: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[count]] }] })
  const [shown, indirect, doc] = await Promise.all([book(18), book(23),
    createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '乙班 23 人' }] })])
  const pkg = new OfficePackage(doc)
  projectEmbeddedFields(pkg, { type: 'bind', id: 'count', paragraphId: 'p0', start: 3, text: '23', value: '23' })
  const notice = pkg.save()
  const project = createBlankCourseProjectV10('春游')
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const assets = { shown, indirect, notice, unused: indirect }
  for (const id of ['shown', 'indirect', 'unused'] as const) {
    project.assets[id] = { id, path: 'workbooks/' + id + '.xlsx', filename: name, workbookVersion: resourceContentSha256(assets[id]) }
  }
  project.assets.indirect.workbookMoves = [rename]
  project.assets.shown.workspaceLink = { path: '上期.glx', version: resourceContentSha256(shown), mode: 'manual', embedded: origin }
  project.assets.notice = { id: 'notice', path: 'office/通知.docx', officeVersion: resourceContentSha256(notice),
    officeCells: { count: { assetId: 'indirect', sheet: '报名', cell: 'A1' } } }
  project.instances.table = { id: 'table', definitionId: WEB_DEFINITION.id, data: { html: '<table></table>' },
    authoring: { workbook: { assetId: 'shown', sheet: '报名', range: 'A1' } } }
  project.instances.letter = { id: 'letter', definitionId: WEB_DEFINITION.id, data: { html: '<p>乙班 23 人</p>' },
    authoring: { officeView: { assetId: 'notice', format: 'docx' } } }
  project.instances[project.rootIds[0]].childIds!.push('table', 'letter')
  const archive = createCourseProjectV10Archive({ project, resources: { assets, components: {} } })
  const logical = { 'project.json': strToU8(JSON.stringify(project)),
    ...Object.fromEntries(Object.entries(assets).map(([id, bytes]) => [project.assets[id].path, bytes])) }
  const target = { projectId: project.id, assetId: 'indirect', name }
  return { archive, logical, target, project, assets }
}

it('lists active GLX originals from the manifest and reads only the selected workbook, including a Word-only dependency', async () => {
  const { archive, logical, target, assets } = await fixture()
  const version = resourceContentSha256(assets.indirect)
  inflated.length = 0
  expect(workspaceEmbeddedWorkbooks(archive)).toEqual([{ ...target, assetId: 'shown' }, target])
  expect(inflated).toEqual(['project.json'])
  for (const [bytes, entry] of [[archive, 'resources/sha256/' + version], [zipSync(logical), 'workbooks/indirect.xlsx']] as const) {
    inflated.length = 0
    const result = readGlxWorkbook(bytes, { ...target, name: '改名前.xlsx' })
    expect(inflated.sort()).toEqual((bytes === archive ? ['project.json', 'resource-index.json', entry] : ['project.json', entry]).sort())
    expect(result).toMatchObject({ version, name, workbookMoves: [rename] })
    expect(inspectXlsx(new OfficePackage(result.bytes)).sheets[0].cells[0]).toMatchObject({ cell: 'A1', value: 23 })
  }
  const inventory = workspaceEmbeddedInventory(archive)
  expect(inventory.internal.find(item => item.id === 'shown')?.origin).toMatchObject({ path: '上期.glx', embedded: origin })
  expect(inventory.internal.find(item => item.id === 'indirect')?.readers).toMatchObject([{ id: 'notice', fields: ['报名!A1 → 第 1 段'] }])
})

it('rejects stale identities, recycled names, missing originals and swapped bytes without selecting another workbook', async () => {
  const { archive, logical, target, assets } = await fixture()
  expect(() => readGlxWorkbook(archive, { ...target, projectId: 'different' })).toThrow('工程已变化')
  for (const assetId of ['unused', 'notice', 'deleted'])
    expect(() => readGlxWorkbook(archive, { ...target, assetId })).toThrow('不再使用')
  const entries = unzipSync(archive), index = JSON.parse(strFromU8(entries['resource-index.json']))
  const wanted = 'workbooks/indirect.xlsx'
  delete entries['resources/sha256/' + index.paths[wanted]]
  expect(() => readGlxWorkbook(zipSync(entries), target)).toThrow('缺少工作簿原件')
  index.paths[wanted] = index.paths['workbooks/shown.xlsx']
  entries['resource-index.json'] = strToU8(JSON.stringify(index))
  expect(() => readGlxWorkbook(zipSync(entries), target)).toThrow('索引不符')
  expect(() => readGlxWorkbook(zipSync({ ...logical, [wanted]: assets.shown }), target)).toThrow('版本不符')
})
