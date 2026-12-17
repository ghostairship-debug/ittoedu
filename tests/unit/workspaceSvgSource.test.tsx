import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { useDocumentTabsController, type DocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { useLessonWorkspaceController } from '../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController'
import { WorkspaceContentHost } from '../../src/renderer/lessonWorkspace/view/WorkspaceContentHost'
import { WorkspaceResources } from '../../src/renderer/lessonWorkspace/view/WorkspaceResources'
import { useWorkbenchLayoutPrefs } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'
import { WorkbenchSessionPortalProvider } from '../../src/renderer/workbench/WorkbenchSessionPortal'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import type { MediaFileSnapshot } from '../../src/shared/workbench/mediaFiles'
import { documentHostAPI } from '../helpers/documentHostAPI'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><text>旧</text></svg>'
function preview(filename: string): MediaFileSnapshot {
  return { binding: { path: filename, fileVersion: 'disk', bindingVersion: 1 },
    content: { kind: 'image', bytes: new TextEncoder().encode(svg), mimeType: 'image/svg+xml', editable: false, width: 20, height: 10 } }
}

it('opens SVG as a preview, edits the same file via its menu and keeps the live text draft on double click', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'workspace-svg-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const name = '导览.SVG', filename = path.join(directory, name)
  await writeFile(filename, svg)
  const documents = documentHostAPI(new DocumentHostService(path.join(directory, 'recovery')))
  const open = vi.spyOn(documents, 'open')
  const documentPort: RecoverableDocumentFilePort = { documents, openDocument: vi.fn(), saveDocument: vi.fn(), watchDocument: () => () => {} }
  const mediaFiles = vi.fn(async () => preview(filename))
  const operation = vi.fn(async () => ({ recent: [] }))
  const workspaceFiles = Object.assign(async (request: WorkspaceFilesRequest) => {
    if (request.type === 'root') return { workspaceId: 'ws', rootEntryId: 'root', resolvedPath: directory }
    if (request.type === 'watch') return { workspaceId: 'ws', watching: true }
    if (request.type === 'list') return { entries: [name, '图标.png', '页面.html'].map(name => ({ name, kind: 'file', status: 'accessible', entryId: name })) }
    if (request.type === 'resolve') return { resolvedPath: path.join(directory, request.entryId) }
    throw new Error(request.type)
  }, { subscribe: () => () => {} }) as unknown as WorkspaceFilesAPI
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview' }
    static revokeObjectURL() {}
  })
  let tabs!: DocumentTabsController
  function Harness() {
    tabs = useDocumentTabsController({ documentPort, mediaFiles })
    const { state, actions } = useLessonWorkspaceController({ tabs, lessonOperation: operation,
      projectPath: null, onNewProject: async () => true, onOpenProject: async () => true })
    const props = { state: { ...state, workspace: directory }, actions, tabs, workspaceFiles, operation, documentPort, projectPath: null, children: null }
    const layout = useWorkbenchLayoutPrefs()
    return <WorkbenchSessionPortalProvider>
      <WorkspaceResources props={props} layout={layout} />
      <WorkspaceContentHost props={props} layout={layout} />
    </WorkbenchSessionPortalProvider>
  }
  render(<Harness />)
  const row = await screen.findByRole('button', { name })
  const source = () => screen.queryByRole('menuitem', { name: '编辑 SVG 源码' })
  for (const name of ['图标.png', '页面.html']) {
    fireEvent.contextMenu(screen.getByRole('button', { name }))
    expect(source()).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu', { name: '文件菜单' }), { key: 'Escape' })
  }
  fireEvent.doubleClick(row)
  await waitFor(() => expect(tabs.tabs).toMatchObject([{ kind: 'media', path: filename }]))
  expect(open).not.toHaveBeenCalled()
  const previewId = tabs.activeTab
  open.mockRejectedValueOnce(new Error('读取失败'))
  fireEvent.contextMenu(row)
  fireEvent.click(source()!)
  await waitFor(() => expect(open).toHaveBeenCalledWith(filename))
  expect(tabs.tabs).toMatchObject([{ kind: 'media', id: previewId }])
  fireEvent.contextMenu(row)
  fireEvent.click(source()!)
  const box = await screen.findByRole('textbox', { name: '纯文本编辑' })
  const view = EditorView.findFromDOM(box)!
  expect(view.state.doc.toString()).toBe(svg)
  const documentId = tabs.activeTab
  expect(tabs.tabs).toMatchObject([{ id: documentId, documentId, kind: 'document', path: filename }])
  const from = svg.indexOf('旧')
  act(() => view.dispatch({ changes: { from, to: from + 1, insert: '新' } }))
  await waitFor(() => expect(tabs.tabs[0].dirty).toBe(true))
  await act(async () => { fireEvent.doubleClick(row) })
  expect(screen.getByRole('textbox', { name: '纯文本编辑' })).toBe(box)
  expect(view.state.doc.toString()).toBe(svg.replace('旧', '新'))
  expect(mediaFiles).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledTimes(2)
  expect(await readFile(filename, 'utf8')).toBe(svg)
  await act(async () => { await tabs.saveActiveDocument() })
  expect(await readFile(filename, 'utf8')).toBe(svg.replace('旧', '新'))
  expect(await documents.list()).toMatchObject([{ documentId, dirty: false }])
})

it('deduplicates recovered source and pending previews by the actual file binding', async () => {
  const item = { name: 'logo.svg', path: 'C:/web/logo.svg', lesson: null }
  const snapshot = { documentId: 'restored', model: { kind: 'text' }, dirty: true,
    binding: { kind: 'file', path: 'C:\\web\\logo.svg' } }
  const documentPort = { documents: { read: async () => snapshot, subscribe: () => () => {} } } as unknown as RecoverableDocumentFilePort
  const mediaFiles = vi.fn(async () => preview(item.path))
  const { result } = renderHook(() => useDocumentTabsController({ documentPort, mediaFiles }))
  await act(async () => { await result.current.openTab({ ...item, kind: 'media' }) })
  await act(async () => { await result.current.openTab({ name: 'other', path: 'other', kind: 'material', lesson: null }) })
  let finish!: (value: MediaFileSnapshot) => void
  mediaFiles.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await act(async () => {
    const pending = result.current.openTab({ ...item, path: 'alias/logo.svg', kind: 'media' })
    await result.current.focusDocument(snapshot.documentId)
    finish(preview(item.path))
    await pending
  })
  expect(result.current.tabs).toMatchObject([{ id: 'restored', kind: 'document', dirty: true }, { name: 'other' }])
  expect(result.current.activeTab).toBe('restored')
})
