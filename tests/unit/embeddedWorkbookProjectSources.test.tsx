import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { useEmbeddedWorkbookLinks } from '../../src/renderer/composition/embeddedWorkbookLinks'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 as version } from '../../src/shared/resourceContent'
import type { WorkbookStructureEdit } from '../../src/shared/workbench/workbookStructure'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals() })
const path = 'A.glx', workspaceId = 'work', commit = 'b'.repeat(40), plain = '报名.xlsx'
const sheet = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[n], [n]] }] })
const insert: WorkbookStructureEdit[] = [{ type: 'insertRows', sheet: '报名', index: 1, count: 1 }]

async function open() {
  const project = createBlankCourseProjectV10(), initial = await sheet(10)
  const book = (assetId: string) => ({ path, embedded: { projectId: project.id, assetId, name: plain } })
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  for (const id of ['left', 'right']) {
    project.assets[id] = { id, path: id + '.xlsx', filename: plain, workbookVersion: version(initial),
      workspaceLink: { mode: 'live', version: version(initial), ...book(id) } }
    project.instances[id] = { id, definitionId: WEB_DEFINITION.id, data: { html: '10' },
      authoring: { workbook: { assetId: id, sheet: '报名', range: 'A1:A1' } } }
  }
  project.instances[project.rootIds[0]].childIds = ['left', 'right']
  const host = await createV10StoreHost(project, { assets: { left: initial, right: initial }, components: {} }, false)
  await host.api.save(host.first.documentId, 'D:/工作/B.glx')
  await state().connectCourseDocuments(host.api)
  // A and B are saved copies of the same project. Only the current path is ineligible.
  function save(left = initial, right = initial, moves?: WorkbookStructureEdit[]) {
    const source = structuredClone(project)
    source.title = '另存的工程'
    const assets = { left, right }
    for (const [id, bytes] of Object.entries(assets)) {
      delete source.assets[id].workspaceLink
      source.assets[id].workbookVersion = version(bytes)
    }
    if (moves) source.assets.left.workbookMoves = moves
    return host.driver.serialize({ kind: 'course-v10', project: source, resources: { assets, components: {} } })
  }
  const historical = save()
  let disk = historical, scans = 0
  const listeners = new Set<(event: WorkspaceFilesChange) => void>()
  const reads: string[] = []
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type !== 'workspace-links') throw new Error(req.type)
    const input = req.request
    if (input.action === 'sources') return [plain]
    if (input.action === 'project-workbooks') {
      scans++
      return workspaceEmbeddedWorkbooks(disk).flatMap(embedded => [{ path, embedded }, { path: 'b.GLX', embedded }])
    }
    if (input.action === 'read') {
      if (input.path === plain && !input.embedded) return { bytes: initial, version: version(initial) }
      if (!input.embedded) throw new Error('未指定内表')
      reads.push([input.path, input.embedded.assetId, input.commit].join('/'))
      return readGlxWorkbook(input.commit === commit ? historical : disk, input.embedded)
    }
    throw new Error(input.action)
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
  const projectBook = vi.fn(projectEmbeddedWorkbook)
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectBook })
  const { result } = renderHook(useEmbeddedWorkbookLinks, { wrapper: ({ children }) =>
    <WorkspaceMediaSourceProvider directory="D:/工作" files={files}>{children}</WorkspaceMediaSourceProvider> })
  const kernel = state().courseKernel
  function panel(id = 'left') {
    const current = kernel.captureTarget()
    return result.current.panel(current.documentId, current.epoch, current.project.assets[id], id, () => kernel.captureTarget())
  }
  const notify = (relocations?: WorkspaceFilesChange['relocations']) => act(async () => {
    for (const listener of listeners) listener({ workspaceId, changedPaths: [path], relocations })
  })
  await waitFor(() => expect(reads).toEqual(['A.glx/left/', 'A.glx/right/']))
  return { host, panel, book, projectBook, reads, scans: () => scans, notify,
    store: (...args: Parameters<typeof save>) => { disk = save(...args) } }
}

it('follows two same-named workbooks in one GLX save without projecting unrelated changes', async () => {
  const { host, panel, book, projectBook, scans, notify, store } = await open()
  expect(scans()).toBe(0)
  expect(await panel().list()).toEqual([plain])
  expect(await panel().listProjectWorkbooks!()).toEqual([book('left'), book('right')])
  await expect(panel().apply({ action: 'link', mode: 'live', ...book('left'), path: 'b.GLX' })).rejects.toThrow('当前工程')
  await notify()
  expect(projectBook).not.toHaveBeenCalled()
  const [left, right] = await Promise.all([sheet(14), sheet(28)])
  store(left, right, insert)
  await notify()
  await waitFor(() => expect(host.model().project.assets.right.workbookVersion).toBe(version(right)))
  const { project } = host.model()
  expect(project.assets.left).toMatchObject({ workbookVersion: version(left), workbookMoves: insert })
  expect(project.instances.left.authoring?.workbook?.range).toBe('A2:A2')
  expect(project.instances.right.authoring?.workbook?.range).toBe('A1:A1')
  expect(host.first.read().undoDepth).toBe(1)
  await notify()
  expect(projectBook).toHaveBeenCalledTimes(2)
})

it('keeps the other workbook warning when two originals in a GLX have the same displayed source', async () => {
  const { panel, store, notify } = await open()
  for (const id of ['left', 'right']) await act(async () => { await panel(id).apply({ action: 'pause' }) })
  store(await sheet(11), await sheet(12))
  await notify()
  await waitFor(() => expect(panel('right').notice).toContain('来源与工程中采用的版本不同'))
  expect(panel('left').notice).toBe(panel('right').notice)
  const warning = path + ' · ' + panel('right').notice
  await act(async () => { await panel('left').apply({ action: 'refresh' }) })
  expect(panel('left').notice).toBeFalsy()
  expect(state().statusMessage).toBe(warning)
  await act(async () => { await panel('right').apply({ action: 'refresh' }) })
  expect(state().statusMessage).toBeNull()
})

it('checks the chosen original and its structural edits through refresh, relocation, Git and switching back to XLSX', async () => {
  const { host, panel, book, reads, notify, store } = await open()
  const left = await sheet(11), right = await sheet(30)
  store(left, right)
  const preview = await panel().compare!(book('left'))
  store(left, right, insert)
  await expect(panel().apply({ action: 'refresh', expectedSourceVersion: preview.version })).rejects.toThrow('对比后又有变化')
  const adopt = (choice: Parameters<ReturnType<typeof panel>['apply']>[0]) => act(async () => { await panel().apply(choice) })
  await adopt({ action: 'refresh' })
  expect(host.model().project.assets.left.workbookMoves).toEqual(insert)
  await adopt({ action: 'link', ...book('right'), mode: 'manual' })
  const workbookBase = { localCount: 1, moves: [] }
  expect(panel().link).toEqual({ ...book('right'), mode: 'manual', version: version(right), workbookBase })
  expect(host.model().project.assets.left.workbookMoves).toEqual(insert)
  const to = '资料/A.glx'
  await notify([{ from: path, to }])
  expect(panel().movedTo).toBe(to)
  await adopt({ action: 'relocate', to })
  expect(reads).toContain(to + '/right/')
  expect(panel().link).toMatchObject({ path: to, embedded: book('right').embedded })
  const old = { ...book('right'), commit }
  const pinned = await panel().compare!(old)
  await adopt({ action: 'link', ...old, mode: 'pinned', expectedSourceVersion: pinned.version })
  expect(reads.slice(-2)).toEqual([path + '/right/' + commit, path + '/right/' + commit])
  expect(panel().link).toEqual({ ...old, mode: 'pinned', version: pinned.version, workbookBase })
  await adopt({ action: 'link', mode: 'live', path: plain })
  expect(panel().link).toEqual({ path: plain, mode: 'live', version: pinned.version })
})
