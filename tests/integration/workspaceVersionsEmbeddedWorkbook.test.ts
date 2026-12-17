// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { compareWorkspaceCourses } from '../../src/main/workbench/workspaceCourseDiff'
import { readGlxWorkbook } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import type { WorkspaceSourceLink } from '../../src/shared/contracts/component-platform/project'
import type { WorkspaceVersionsRequest } from '../../src/shared/workbench/workspaceVersions'

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function lesson(title: string) {
  const project = createBlankCourseProjectV10(title), assets: Record<string, Uint8Array> = {}
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const archive = () => createCourseProjectV10Archive({ project, resources: { assets, components: {} } })
  function place(id: string, name: string, bytes: Uint8Array, workspaceLink?: WorkspaceSourceLink): WorkspaceSourceLink {
    const version = digest(bytes)
    assets[id] = bytes
    project.assets[id] = { id, filename: name, path: 'workbooks/' + id + '.xlsx', workbookVersion: version, workspaceLink }
    project.instances[id] = { id, definitionId: WEB_DEFINITION.id, data: { html: '<table></table>' },
      authoring: { workbook: { assetId: id, sheet: '汇总', range: 'A1:A1' } } }
    project.instances[project.rootIds[0]].childIds = Object.keys(assets)
    return { path: title + '.glx', version, mode: 'live', embedded: { projectId: project.id, assetId: id, name } }
  }
  return { project, place, archive }
}

it('saves each source GLX once and verifies individual workbooks at the selected revision without following unrelated links', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-project-versions-'))
  try {
    const directory = path.join(root, '工作区'), storage = path.join(root, 'history')
    await fs.mkdir(directory)
    const book = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '汇总', rows: [[n]] }] })
    const [names, fees, changed] = await Promise.all([book(41), book(1200), book(1500)])
    const a = lesson('原始资料'), b = lesson('展示')
    const first = a.place('list', '名单.xlsx', names), second = a.place('fee', '费用.xlsx', fees)
    const back = b.place('people', '参与人数.xlsx', names, first)
    b.place('total', '总额.xlsx', fees, second)
    a.place('related', '回链.xlsx', names, back)
    a.place('other', '另页.xlsx', fees, { path: '未选择的来源.xlsx', mode: 'live', version: digest(fees) })
    a.project.instances[a.project.rootIds[0]].name = '只改页面标题'
    const source = path.join(directory, first.path), target = path.join(directory, back.path)
    await Promise.all([fs.writeFile(source, a.archive()), fs.writeFile(target, b.archive())])
    const files = new WorkspaceFiles(), { workspaceId, rootEntryId } = await files.registerRoot(directory)
    const run = <T extends WorkspaceVersionsRequest['request']>(request: T) =>
      operateWorkspaceVersions(files, { type: 'workspace-versions' as const, workspaceId, request }, storage)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const ids = entries.flatMap(file => file.status === 'accessible' ? [file.entryId] : [])
    const select = entries.find(file => file.name === back.path)
    if (select?.status !== 'accessible') throw new Error('Missing fixture')
    const create = { action: 'create' as const, name: '含来源', entryIds: [select.entryId], includeSources: true }
    const original = await run(create)
    expect(original.files.map(file => file.path)).toEqual([back.path, first.path])
    const check = async (commit: string) =>
      (await run({ action: 'sources', commit })).relations.filter(use => use.destination === back.path)
    a.place('fee', '费用.xlsx', changed)
    await fs.writeFile(source, a.archive())
    const next = await run(create)
    expect(await check(next.commit)).toMatchObject([
      { embedded: first.embedded, state: 'same' }, { embedded: second.embedded, state: 'different' },
    ])
    delete a.project.instances.fee
    a.project.instances[a.project.rootIds[0]].childIds = ['list', 'related', 'other']
    await fs.writeFile(source, a.archive())
    await expect(run(create)).rejects.toThrow(/原始资料.glx.*费用.xlsx.*只存所选文件/)
    const partial = await run({ action: 'create', name: '手选', entryIds: ids })
    expect((await check(partial.commit))[1]).toMatchObject({ state: 'missing', missing: [expect.stringContaining('费用.xlsx')] })
    const saved = await check(original.commit)
    expect(saved.map(use => use.state)).toEqual(['same', 'same'])
    expect(saved[1].locations.join(' ')).toContain('费用.xlsx')
    const copy = await run({ action: 'restore', commit: original.commit })
    const restored = await fs.readFile(path.join(directory, copy.directory, first.path))
    expect(readGlxWorkbook(restored, second.embedded!).version).toBe(digest(fees))
    expect((await check(partial.commit))[1].state).toBe('missing')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 15_000)

it('reports a same-name workbook switch in one source project even when all adopted bytes match', () => {
  const a = lesson('原表'), b = lesson('报告'), bytes = Uint8Array.of(1)
  const first = a.place('one', '费用.xlsx', bytes), second = a.place('two', '费用.xlsx', bytes)
  b.place('cost', '开支.xlsx', bytes, first)
  const before = b.archive()
  b.project.assets.cost.workspaceLink = second
  expect(compareWorkspaceCourses(before, b.archive()).changes).toMatchObject([
    { change: '文件关联', before: expect.stringContaining('费用.xlsx'), after: expect.stringContaining('同名工作簿') },
  ])
})
