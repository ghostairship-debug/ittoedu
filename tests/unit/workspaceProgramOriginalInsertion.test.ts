import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { insertWorkspaceProgram } from '../../src/renderer/composition/embeddedProgram'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => { useEditorStore.getState().courseBridge.dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('inserts either a standalone or a linked web directory through the same undoable canvas command', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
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
  expect(draft.authoring?.programLink).toBeUndefined()
  expect(draft.authoring?.programOriginal).toMatchObject({ entry: '入口.html', version: 'snapshot' })
  expect(JSON.stringify(draft.data)).toContain('green')
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  const linked = await insert('live')
  const active = host.model().project.instances[linked]
  expect(active.authoring?.programLink).toMatchObject({ path, mode: 'live' })
  expect(active.authoring?.programOriginal).toEqual(draft.authoring?.programOriginal)
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
  await kernel.bridge.undo(host.first.documentId)
  expect(host.model().project.instances[linked]).toBeUndefined()
  expect(host.model().project.instances[embedded].authoring?.programOriginal).toEqual(draft.authoring?.programOriginal)
  await kernel.bridge.undo(host.first.documentId)
  expect(Object.keys(host.model().project.assets)).toHaveLength(0)
  await kernel.bridge.redo(host.first.documentId)
  expect(Object.keys(host.model().project.assets)).toHaveLength(2)
})
