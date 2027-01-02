// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'
import { LessonWorkspaceView, type LessonWorkspaceViewProps } from '../../src/renderer/lessonWorkspace/view/LessonWorkspaceView'
import { useWorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

it('exports only the active GLX canvas from Studio with current unsaved edits and no model', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const deliver = vi.fn(async (input: GlxDesktopRequest) =>
    input.type === 'deliver' ? { path: '作品.html' } : 'about:blank')
  vi.stubGlobal('desktopAPI', { glx: deliver })
  const editors = new Map<string, LessonDocumentEditorHandle | null>()
  const model = createGlxModel({ title: '画展' })
  let revision = 4
  const read = async (documentId: string): Promise<DocumentSnapshot> => ({
    documentId, epoch: documentId + '-epoch', model, revision,
    binding: { kind: 'untitled', suggestedName: '画展.glx' }, dirty: true, saving: false,
    recoverable: true, undoDepth: 0, redoDepth: 0,
  })
  const saveWithDialog = vi.fn(), onRun = vi.fn()
  function Assistant() {
    const surface = useWorkbenchSurface()!
    return surface.mode === 'studio' ? <WorkflowStudio workspaceId="studio-delivery" initialSection="board"
      route="尚未连接模型" disabledReason="请先连接对话模型。" draft="" onClose={vi.fn()} onRun={onRun} />
      : <button onClick={() => surface.openStudio('board')}>进入流程画布</button>
  }
  const props = {
    state: { workspace: 'C:/workspace', recent: [], treeVersion: 0, mobilePane: 'workbench' },
    actions: { backgroundOpen: vi.fn(), setMobilePane: vi.fn(), run: (fn: () => Promise<void>) => fn() },
    operation: async () => ({ entries: [] }),
    tabs: {
      activeTab: 'B', setDocumentVisible: vi.fn(), captureNavigationIdentity: () => '1',
      tabs: ['A', 'B'].map(id => ({ id, documentId: id, glx: true, name: '画展.glx', path: '', kind: 'document' })),
      editorRef: (id: string) => (value: LessonDocumentEditorHandle | null) => { editors.set(id, value) },
      activeDocumentTarget: () => ({ getEditor: () => editors.get('B') }), updateDirty: vi.fn(),
    },
    documentPort: { documents: { read, subscribe: () => () => {}, saveWithDialog } },
    renderAssistant: () => <Assistant />,
  } as unknown as LessonWorkspaceViewProps
  render(<LessonWorkspaceView {...props} />)
  await screen.findByRole('region', { name: '自由画布' })
  fireEvent.click(screen.getByText('进入流程画布'))
  expect(props.actions.backgroundOpen).toHaveBeenCalledOnce()
  revision++
  fireEvent.click(screen.getByRole('button', { name: '导出离线网页' }))
  const dialog = within(await screen.findByRole('dialog', { name: '导出离线网页 · 画展' }))
  expect(dialog.getByText(/含未保存修改/)).toBeVisible()
  expect(dialog.queryByText('可编辑工程')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: '导出网页' }))
  expect(await dialog.findByText('作品.html')).toBeVisible()
  expect(deliver.mock.calls.filter(([input]) => input.type === 'deliver')).toEqual([[
    { type: 'deliver', documentId: 'B', epoch: 'B-epoch', baseRevision: 5, request: { type: 'reader', profile: 'safe' } },
  ]])
  expect(onRun).not.toHaveBeenCalled()
  expect(saveWithDialog).not.toHaveBeenCalled()
})
