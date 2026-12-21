// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { readGlxWorkbook, savedWorkspaceProject } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { readWorkspaceSource } from '../../src/main/workbench/workspaceLinks'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import type { WorkspaceVersionsRequest } from '../../src/shared/workbench/workspaceVersions'

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

it('saves one GLX for two Office links and reads each workbook from the selected revision', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-project-versions-'))
  try {
    const directory = path.join(root, '工作区'), storage = path.join(root, 'history')
    await fs.mkdir(directory)
    const book = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '汇总', rows: [[n]] }] })
    const [names, fees, changed] = await Promise.all([book(41), book(1200), book(1500)])
    const model = createGlxModel({ title: '原始资料' })
    const project = modelToProjectData(model)
    const origin = '原始资料.glx', consumer = '报告.docx'
    const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', text: '41' }, { type: 'paragraph', text: '1200' },
    ] })
    let linked = doc.bytes
    function place(assetId: string, bytes: Uint8Array, index: number, text: string) {
      const embedded = { projectId: project.manifest.projectId, assetId, name: assetId }
      project.files[assetId] = bytes
      project.canvas.blocks.push({ id: assetId, path: assetId, pageId: 'start', shared: true,
        frame: { x: 0, y: 0, w: 320, h: 240, z: index } })
      linked = applyOfficeFields(linked, { type: 'bind', source: {
        path: origin, embedded, sheet: '汇总', cell: 'A1', mode: 'live',
      }, paragraphId: 'p' + index, start: 0, value: text, text, adoptedVersion: digest(bytes) }).bytes
      return embedded
    }
    const first = place('名单.xlsx', names, 0, '41'), second = place('费用.xlsx', fees, 1, '1200')
    const save = async () => fs.writeFile(path.join(directory, origin), await createGlxBytes(projectDataToGlxModel(project, model)))
    await save()
    await fs.writeFile(path.join(directory, consumer), linked)
    const files = new WorkspaceFiles(), { workspaceId, rootEntryId } = await files.registerRoot(directory)
    const run = <T extends WorkspaceVersionsRequest['request']>(request: T) =>
      operateWorkspaceVersions(files, { type: 'workspace-versions' as const, workspaceId, request }, storage)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const ids = entries.flatMap(file => file.status === 'accessible' ? [file.entryId] : [])
    const select = entries.find(file => file.name === consumer)
    if (select?.status !== 'accessible') throw new Error('Missing fixture')
    const create = { action: 'create' as const, name: '含来源', entryIds: [select.entryId], includeSources: true }
    const original = await run(create)
    expect(original.files.map(file => file.path)).toEqual([consumer, origin])
    const check = async (commit: string) =>
      (await run({ action: 'sources', commit })).relations.filter(use => use.destination === consumer)
    project.files[second.assetId] = changed
    await save()
    const next = await run(create)
    expect(await check(next.commit)).toMatchObject([
      { embedded: first, state: 'same' }, { embedded: second, state: 'different' },
    ])
    expect((await readWorkspaceSource(files, workspaceId, origin, undefined, second, original.commit, storage)).version).toBe(digest(fees))
    project.canvas.blocks.pop()
    delete project.files[second.assetId]
    await save()
    await expect(run(create)).rejects.toThrow(/原始资料.glx.*费用.xlsx.*只存所选文件/)
    const partial = await run({ action: 'create', name: '手选', entryIds: ids })
    expect((await check(partial.commit))[1]).toMatchObject({ state: 'missing', missing: [expect.stringContaining('费用.xlsx')] })
    const saved = await check(original.commit)
    expect(saved.map(use => use.state)).toEqual(['same', 'same'])
    expect(saved[1].locations.join(' ')).toContain('费用.xlsx')
    const copy = await run({ action: 'restore', commit: original.commit })
    const restored = await savedWorkspaceProject(path.join(directory, copy.directory, origin))
    expect(readGlxWorkbook(restored, second).version).toBe(digest(fees))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 15_000)
