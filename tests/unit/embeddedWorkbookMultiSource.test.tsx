import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { insertEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals() })

it('refreshes two separate GLX copies of the same workspace workbook and their views in one undo step', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel, workspaceId = 'spring', path = '报名.xlsx'
  const sheet = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '实报', rows: [[n]] }] })
  const [initial, changed] = await Promise.all([sheet(41), sheet(45)])
  let bytes = initial, reads = 0
  const subscribers = new Set<(change: WorkspaceFilesChange) => void>()
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && req.request.action === 'read' && req.request.path === path) {
      reads++
      return { path, name: path, bytes, version: resourceContentSha256(bytes) }
    }
    throw new Error('Unexpected operation: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener) }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook: projectEmbeddedWorkbook })
  const insert = () => insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { bytes, name: path, range: 'A1',
    workspaceLink: { path, mode: 'live', version: resourceContentSha256(bytes) } })
  const a = await insert(), b = await insert()
  const owner = (id: string) => host.model().project.instances[id].authoring!.workbook!.assetId
  const shared = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { assetId: owner(a), range: 'A1' })
  expect(owner(a)).not.toBe(owner(b))
  expect(owner(shared)).toBe(owner(a))
  const values = () => [a, shared, b].map(id => {
    const { html } = host.model().project.instances[id].data as { html: string }
    return new DOMParser().parseFromString(html, 'text/html').querySelector('td')?.textContent
  })
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><span /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  await waitFor(() => expect(reads).toBeGreaterThan(0))
  const before = host.first.read().undoDepth
  expect(values()).toEqual(['41', '41', '41'])
  await act(async () => {
    bytes = changed
    for (const emit of subscribers) emit({ workspaceId, changedPaths: [path] })
  })
  await waitFor(() => expect(values(), state().statusMessage ?? '').toEqual(['45', '45', '45']))
  const added = host.first.read().undoDepth - before
  await act(async () => { await state().courseBridge.undo() })
  expect({ added, restored: values() }).toEqual({ added: 1, restored: ['41', '41', '41'] })
  await act(async () => { await state().courseBridge.redo() })
  expect(values()).toEqual(['45', '45', '45'])
  await act(async () => {
    bytes = await sheet(49)
    for (const emit of subscribers) emit({ workspaceId, changedPaths: [path] })
  })
  await waitFor(() => expect(values()).toEqual(['49', '49', '49']))
  await act(async () => { await state().courseBridge.undo() })
  expect(values()).toEqual(['45', '45', '45'])
})
