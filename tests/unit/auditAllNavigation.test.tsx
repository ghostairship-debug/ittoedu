import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import { useLessonWorkspaceController } from '../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function snapshot(documentId: string): DocumentSnapshot {
  return { documentId, epoch: 'one', model: createGlxModel({ title: documentId }),
    binding: { kind: 'untitled', suggestedName: documentId + '.glx' }, revision: 0,
    dirty: true, saving: false, undoDepth: 0, redoDepth: 0, recoverable: true }
}

it.each(['open', 'create'] as const)('CA177 late GLX %s attaches its tab without stealing later navigation', async action => {
  const gate = deferred(), started = deferred()
  const glx = vi.fn(async () => { started.resolve(); await gate.promise; return snapshot('late') })
  vi.stubGlobal('desktopAPI', { glx })
  const lessonOperation = async () => ({ recent: [] })
  const { result } = renderHook(() => {
    const tabs = useDocumentTabsController({ documentPort: {} as RecoverableDocumentFilePort })
    const workspace = useLessonWorkspaceController({ lessonOperation, tabs })
    return { tabs, workspace }
  })
  act(() => { result.current.tabs.attachGlx(snapshot('previous'), true) })
  let opening!: Promise<void | boolean>
  act(() => { opening = action === 'open' ? result.current.workspace.actions.openFile({ path: 'late.glx', name: 'late.glx', kind: 'file' })
    : result.current.workspace.actions.newStandaloneProject() })
  await started.promise
  act(() => { result.current.tabs.setActiveTab('previous') })
  await act(async () => { gate.resolve(); await opening })
  expect(result.current.tabs.activeTab).toBe('previous')
  expect(result.current.tabs.tabs.map(t => t.id)).toEqual(['previous', 'late'])
})

it('CA177 focus read and close ACK preserve the current tab chosen during their waits', async () => {
  const closeGate = deferred(), readGate = deferred()
  const read = vi.fn(async (id: string) => { await readGate.promise; return snapshot(id) })
  const port = { documents: { subscribe: () => () => {}, read } } as unknown as RecoverableDocumentFilePort
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: port }))
  act(() => {
    result.current.attachGlx(snapshot('a'), true)
    result.current.attachGlx(snapshot('b'), false)
    result.current.registerEditor('a', { session: { documentId: 'a', subscribe: () => () => {} },
      close: async () => { await closeGate.promise; return true } } as unknown as Parameters<typeof result.current.registerEditor>[1])
  })
  const closing = result.current.closeTab(result.current.tabs[0])
  act(() => { result.current.setActiveTab('b') })
  await act(async () => { closeGate.resolve(); expect(await closing).toBe(true) })
  expect(result.current.activeTab).toBe('b')
  expect(result.current.tabs.some(tab => tab.id === 'a')).toBe(false)
  const focusing = result.current.focusDocument('c')
  expect(read).toHaveBeenCalledWith('c')
  act(() => { result.current.setActiveTab('b') })
  await act(async () => { readGate.resolve(); expect(await focusing).toBe(false) })
  expect(result.current.activeTab).toBe('b')
})

it('CA134 a directory resolve from the previous workspace cannot navigate the new workspace', async () => {
  const gate = deferred(), started = deferred(), onDirectory = vi.fn(), requests: WorkspaceFilesRequest[] = []
  const files = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
    requests.push(request)
    if (request.type === 'root') return { workspaceId: request.directory, rootEntryId: 'root', resolvedPath: request.directory }
    if (request.type === 'watch') return { workspaceId: request.workspaceId, watching: true }
    if (request.type === 'list') return { entries: request.workspaceId === 'A' ? [{ status: 'accessible', entryId: 'folder', name: 'old-folder', kind: 'directory' }] : [] }
    if (request.type === 'resolve') { started.resolve(); await gate.promise; return { workspaceId: 'A', entryId: 'folder', kind: 'directory', resolvedPath: 'A/old-folder' } }
    throw new Error(`Unexpected ${request.type}`)
  }, { subscribe: () => () => {} }) as WorkspaceFilesAPI
  const view = render(<WorkspaceFilesTree directory="A" files={files} onDirectory={onDirectory} onFile={() => {}} />)
  fireEvent.doubleClick(await screen.findByRole('button', { name: 'old-folder' })); await started.promise
  view.rerender(<WorkspaceFilesTree directory="B" files={files} onDirectory={onDirectory} onFile={() => {}} />)
  await waitFor(() => expect(requests.some(request => request.type === 'watch' && request.workspaceId === 'B')).toBe(true))
  await act(async () => { gate.resolve(); await gate.promise })
  expect(onDirectory).not.toHaveBeenCalled()
  expect(requests.some(request => request.type === 'list' && request.directoryEntryId === 'folder')).toBe(false)
})
