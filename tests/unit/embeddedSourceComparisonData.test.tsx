import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import { IMAGE_DEFINITION, createImageData } from '../../src/components/image'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { useEmbeddedWorkbookLinks } from '../../src/renderer/composition/embeddedWorkbookLinks'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 as version } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals() })

async function open(project: ReturnType<typeof createBlankCourseProjectV10>, assets: Record<string, Uint8Array>,
  read: (request: WorkspaceFilesRequest) => unknown, savedAs?: string) {
  const host = await createV10StoreHost(project, { assets, components: {} }, false)
  if (savedAs) await host.api.save(host.first.documentId, savedAs)
  await state().connectCourseDocuments(host.api)
  const files = (async (req: WorkspaceFilesRequest) => req.type === 'root'
    ? { workspaceId: 'work', resolvedPath: req.directory, rootEntryId: 'root' } : read(req)) as WorkspaceFilesAPI
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectEmbeddedWorkbook })
  const { result } = renderHook(useEmbeddedWorkbookLinks, { wrapper: ({ children }) =>
    <WorkspaceMediaSourceProvider directory="D:/春游" files={files}>{children}</WorkspaceMediaSourceProvider> })
  const kernel = state().courseKernel
  const panel = (id: string, assetId?: string) => {
    const current = kernel.captureTarget()
    return result.current.panel(current.documentId, current.epoch, assetId ? current.project.assets[assetId] : current.project.instances[id],
      id, () => kernel.captureTarget())
  }
  await waitFor(() => expect(panel('view', project.instances.view.authoring?.workbook?.assetId).workspaceId).toBe('work'))
  return { host, panel, kernel }
}

const sheet = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '原表', rows: [[n]] }] })

function manualWorkbook(local: Uint8Array, baseline = version(local)) {
  const project = createBlankCourseProjectV10(), path = '报名.xlsx'
  project.assets.book = { id: 'book', path: 'book.xlsx', workbookVersion: version(local),
    workspaceLink: { path, mode: 'manual', version: baseline } }
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.view = { id: 'view', definitionId: WEB_DEFINITION.id, data: { html: '1' },
    authoring: { workbook: { assetId: 'book', sheet: '原表', range: 'A1:A1' } } }
  project.instances[project.rootIds[0]].childIds = ['view']
  return { project, path }
}

it('keeps a missing manual Excel source local to the link when opening a standalone GLX', async () => {
  const local = await sheet(1), { project, path } = manualWorkbook(local)
  const reason = '文件操作未完成', status = state().statusMessage
  const { host, panel } = await open(project, { book: local }, req => {
    if (req.type === 'workspace-links' && req.request.action === 'read' && req.request.path === path) throw new Error(reason)
    throw new Error(req.type)
  }, 'D:/春游/第51版.glx')
  const source = () => panel('view', 'book')
  await waitFor(() => expect(source().notice).toBe('暂时无法核对外部来源，仍使用工程内原件。'))
  expect(state().statusMessage).toBe(status)
  await expect(source().apply({ action: 'refresh' })).rejects.toThrow(reason)
  expect(host.operations).toHaveLength(0)
})

it.each([null, '已保留其他页面的输入。'])('retires only the manual refresh warning when the next status is %s', async next => {
  const [local, incoming] = await Promise.all([sheet(20), sheet(19)])
  const { project, path } = manualWorkbook(local)
  let refreshing = false
  const { host, panel } = await open(project, { book: local }, req => {
    if (req.type !== 'workspace-links' || req.request.action !== 'read') throw new Error(req.type)
    if (refreshing && next) state().courseKernel.setFeedback({ statusMessage: next })
    return { bytes: incoming, version: version(incoming) }
  })
  const source = () => panel('view', 'book')
  await waitFor(() => expect(source().notice).toContain('来源与工程中采用的版本不同'))
  expect(state().statusMessage).toBe(path + ' · ' + source().notice)
  expect(host.operations).toHaveLength(0)
  refreshing = true
  await act(async () => { await source().apply({ action: 'refresh' }) })
  expect(source().notice).toBeFalsy()
  expect(state().statusMessage).toBe(next)
  expect(source().link).toMatchObject({ mode: 'manual', path, version: version(incoming) })
  expect(host.first.read().undoDepth).toBe(1)
})

it('does not replace manual workbook edits with a later disk save, then adopts the compared Git revision', async () => {
  const [local, stored, recent] = await Promise.all([sheet(1), sheet(2), sheet(3)])
  const { project, path } = manualWorkbook(local, 'before'), commit = 'a'.repeat(40)
  let disk = stored
  const { host, panel } = await open(project, { book: local }, req => {
    if (req.type === 'workspace-links' && req.request.action === 'read') return { bytes: disk, version: version(disk) }
    if (req.type === 'workspace-versions' && req.request.action === 'read' && req.request.commit === commit) return { bytes: stored, path }
    throw new Error(req.type)
  })
  const source = panel('view', 'book')
  const preview = await source.compare!({ path })
  if (preview.format !== 'xlsx') throw new Error('Expected the selected workbook')
  const values = await Promise.all([preview.current, preview.incoming].map(async bytes =>
    (await projectEmbeddedWorkbook({ bytes, id: 'book' })).snapshot.inspection.sheets[0].cells[0].value))
  expect(values).toEqual([1, 2])
  disk = recent
  await expect(source.apply({ action: 'refresh', overwrite: true, expectedSourceVersion: preview.version })).rejects.toThrow('来源在对比后又有变化')
  expect(host.operations).toHaveLength(0)
  const pinned = await source.compare!({ path, commit })
  await act(async () => { await source.apply({ action: 'link', mode: 'pinned', path, commit, overwrite: true, expectedSourceVersion: pinned.version }) })
  expect(host.model().project.assets.book.workspaceLink).toEqual({ path, mode: 'pinned', commit, version: version(stored) })
})

it('checks HTML dependencies and local overrides independently before a first association', async () => {
  const project = createBlankCourseProjectV10(), path = '行程.html'
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.view = { id: 'view', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '<p>原文</p>' } }
  project.definitions[IMAGE_DEFINITION.id] = IMAGE_DEFINITION
  project.instances.photo = { id: 'photo', definitionId: IMAGE_DEFINITION.id, data: createImageData('pic') }
  project.assets.pic = { id: 'pic', path: 'assets/pic.png', kind: 'image' }
  project.instances[project.rootIds[0]].childIds = ['view', 'photo']
  let script = 'first'
  const pic = new Uint8Array([1])
  const { host, panel, kernel } = await open(project, { pic }, req => {
    if (req.type !== 'workspace-links' || req.request.action !== 'program' || !req.request.instance || !req.request.overwrite)
      throw new Error('Missing comparison context')
    return { version: script, paths: ['app.js'], notices: [], edits: [], data: { html: '新稿', modules: { 'app.js': script } } }
  })
  expect(panel('photo', 'pic').comparisonKey!()).toBe(version(pic))
  const source = panel('view'), preview = await source.compare!({ path, overwrite: true })
  expect(preview).toMatchObject({ current: { data: { html: '<p>原文</p>' } }, incoming: { paths: ['app.js'] } })
  const apply = () => source.apply({ action: 'link', mode: 'manual', path, overwrite: true, expectedSourceVersion: preview.version })
  script = 'second'
  await expect(apply()).rejects.toThrow('来源在对比后又有变化')
  expect(host.operations).toHaveLength(0)
  script = 'first'
  await act(async () => { await kernel.edit([{ type: 'authoring.set', instanceId: 'view', path: ['records'], value: {
    p: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], baseline: '原文' }, overrides: { text: '手改' } },
  } }]) })
  expect(panel('view').comparisonKey!()).not.toBe(source.comparisonKey!())
  await expect(apply()).rejects.toThrow('网页程序已经改变')
})
