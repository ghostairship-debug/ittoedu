import { afterEach, expect, it, vi } from 'vitest'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { insertWorkspaceProgram } from '../../src/renderer/composition/embeddedProgram'
import { deliverWorkspaceMediaDrop } from '../../src/renderer/lessonWorkspace/workspaceMediaDrop'
import { createCourseProjectContent } from '../../src/renderer/store/slices/courseLifecycleSlice'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => { useEditorStore.getState().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each(['slide', 'program', 'flow'] as const)('inserts standalone and linked web directories in the same %s without replacing its root', async kind => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  if (kind === 'program') await loadBuiltinComponentSource('guoling.html-program')
  const project = kind === 'program' ? createBlankProgramProject() : createCourseProjectContent(kind).project
  const root = project.rootIds[0]
  if (kind === 'program') project.instances[root].data = { html: '<button>原有程序</button>' }
  const host = await createV10StoreHost(project, undefined, false)
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const kernel = useEditorStore.getState().courseKernel
  const path = '课程/入口.html', directory = 'D:/课件', workspaceId = 'school'
  const html = '<link rel="stylesheet" href="style.css"><h1>春游</h1>'
  const css = new TextEncoder().encode('h1 { color: green }')
  const original = { entry: '入口.html', files: [
    { path: '入口.html', bytes: new TextEncoder().encode(html) }, { path: 'style.css', bytes: css },
  ] }
  const workspaceFiles = (async (request: WorkspaceFilesRequest) => {
    if (request.type === 'root') return { workspaceId, rootEntryId: 'root', resolvedPath: directory }
    if (request.type === 'resolve') return { workspaceId, entryId: request.entryId, kind: 'file', resolvedPath: directory + '/' + path }
    if (request.type !== 'workspace-links' || request.request.action !== 'program' || !request.request.instance)
      throw new Error('Unexpected workspace lookup')
    const prepared = await prepareWorkspaceProgram({ html, instance: request.request.instance,
      siblingFiles: new Map([['style.css', css]]), assetVersions: {} })
    return { ...prepared, original, paths: ['课程/style.css'], version: 'snapshot' }
  }) as WorkspaceFilesAPI
  vi.stubGlobal('desktopAPI', { workspaceFiles })
  const insert = (mode: 'embed' | 'live') => insertWorkspaceProgram(kernel, kernel.captureTarget(),
    { path, directory, workspaceId, mode })
  const embedded = await insert('embed')
  const draft = host.model().project.instances[embedded]
  expect(host.model().project.instances[root].childIds).toEqual([embedded])
  expect(host.model().project.entry?.rootInstanceId).toBe(root)
  expect(host.model().project.instances[root].data).toEqual(project.instances[root].data)
  if (kind === 'flow') expect(draft.flowPlacement).toBeUndefined()
  expect(draft.authoring?.programLink).toBeUndefined()
  expect(draft.authoring?.programOriginal).toMatchObject({ entry: '入口.html', version: 'snapshot' })
  expect(JSON.stringify(draft.data)).toContain('green')
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  const linked = await insert('live')
  const active = host.model().project.instances[linked]
  expect(active.authoring?.programLink).toMatchObject({ path, mode: 'live' })
  // The live link owns its adopted revision. Independent copies retain it in the source folder.
  expect({ ...active.authoring?.programOriginal, adopted: active.authoring?.programLink?.adopted }).toEqual(draft.authoring?.programOriginal)
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  await kernel.bridge.undo(host.first.documentId)
  expect(host.model().project.instances[linked]).toBeUndefined()
  expect(host.model().project.instances[embedded].authoring?.programOriginal).toEqual(draft.authoring?.programOriginal)
  await kernel.bridge.undo(host.first.documentId)
  expect(Object.keys(host.model().project.assets)).toHaveLength(0)
  await kernel.bridge.redo(host.first.documentId)
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  const saved = host.driver.load(host.driver.serialize(host.model()))
  if (saved.kind !== 'course-v10') throw new Error('Expected GLX')
  expect(saved.project.instances[root].childIds).toEqual([embedded])
  expect(saved.project.instances[embedded].authoring?.programOriginal).toEqual(draft.authoring?.programOriginal)

  if (kind === 'slide') return
  const captured = kernel.captureTarget(), location = { x: 510, y: 440 }
  const placeOriginal = vi.fn()
  const result = await deliverWorkspaceMediaDrop(JSON.stringify({ version: 1, workspaceId, entryIds: ['page'] }),
    { directory, files: workspaceFiles, placeOriginal },
    kind === 'program' ? { surface: 'program', ...location } : { surface: 'flow', destination: 'paper', ...location },
    { captured, documentId: captured.documentId, projectId: project.id, revision: captured.project.revision,
      locationId: root, surfaceId: captured.surfaceId, sessionGeneration: captured.activation! },
    () => { throw new Error('HTML should open the source picker') })
  expect(result).toEqual({ ok: true })
  expect(placeOriginal).toHaveBeenCalledWith(workspaceId, 'page', { target: captured, placement: {
    center: location, ...(kind === 'flow' && { destination: 'paper' }),
  } })
})
