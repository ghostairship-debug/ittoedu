import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { DesktopAPI } from '../../src/shared/ipcTypes'
import type { LessonDesktopRequest } from '../../src/shared/lessonDesktopContract'
import type { LessonWorkspace } from '../../src/shared/lessonWorkspace'
import type { DocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { useLessonWorkspaceController } from '../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { useEditorStore } from '../../src/renderer/store/editorStore'

const inputOwners = vi.hoisted(() => ({
  preserveAll: vi.fn(async (_mode?: 'save' | 'preserve', _ids?: readonly string[], _canFinalize?: () => boolean) => true),
  suspendForClose: vi.fn(), resumeAfterCloseCancelled: vi.fn(),
}))

// Keep App's actual composition, lifecycle and canonical course bridge. Only the
// expensive editor paint and outer shell chrome are outside this mount check.
vi.mock('../../src/renderer/app/LessonWorkspaceHost', async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import('react')
  return { LessonWorkspaceHost: forwardRef(({ children, onNewProject }: { children: ReactNode; onNewProject(): Promise<boolean> }, ref) => {
    const navigation = useRef(0)
    useImperativeHandle(ref, () => ({
      captureNavigationIdentity: () => String(navigation.current),
      cancelNavigation: () => { navigation.current++ },
      preserveAll: inputOwners.preserveAll, hasDirtyInputs: () => false,
      suspendForClose: inputOwners.suspendForClose, resumeAfterCloseCancelled: inputOwners.resumeAfterCloseCancelled,
      flushAll: async () => true, prepareOfficeFiles: async () => true,
      showProject() {}, detachLesson() {},
    }), [])
    return <><button onClick={() => void onNewProject()}>新建测试课件</button>{children}</>
  }) }
})
vi.mock('../../src/renderer/ui/Workspace', () => ({ Workspace: () => <div data-testid="course-paint" /> }))
vi.mock('../../src/renderer/ui/ScenePanel', () => ({ ScenePanel: () => null }))
vi.mock('../../src/renderer/ui/BottomSceneNavigator', () => ({ CourseBottomNavigation: () => null }))
vi.mock('../../src/renderer/ui/RightSidebar', () => ({ RightSidebar: () => null }))
vi.mock('../../src/renderer/ui/TopToolbar', () => ({ TopToolbar: () => null }))
vi.mock('../../src/renderer/export/loadPlayerBundle', () => ({ loadPlayerBundle: () => '/* not exercised by entry tests */' }))
vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({ loadCompiledPlayerBundle: () => '/* not exercised by entry tests */' }))
import App from '../../src/renderer/App'

afterEach(() => { cleanup(); vi.clearAllMocks(); useEditorStore.getState().courseBridge.dispose(); localStorage.clear(); Reflect.deleteProperty(window, 'desktopAPI') })

describe('G20 default workspace entry has no embedded CLI dependency', () => {
  it('passes the final close attempt to the scoped input owner and invalidates it on cancellation', async () => {
    const host = await createCourseDocumentHost()
    let save!: Parameters<DesktopAPI['onRequestSaveAndClose']>[0]
    let resume!: Parameters<NonNullable<DesktopAPI['onRequestResumeClose']>>[0]
    const desktop = {
      documents: host.api,
      listRecentProjects: async () => [], setDirtyState: async () => {}, onRequestSave: () => () => {},
      onRequestSaveAndClose: handler => { save = handler; return () => {} },
      onRequestResumeClose: handler => { resume = handler; return () => {} },
      loadComponentCatalog: async () => ({ sources: [], packages: [], issues: [] }),
    } satisfies Partial<DesktopAPI>
    Object.defineProperty(window, 'desktopAPI', { configurable: true, value: desktop })
    render(<App />)
    await screen.findByTestId('course-paint')
    const ids = ['other-file']
    await act(async () => { expect(await save(ids)).toMatchObject({ ready: true }) })
    expect(inputOwners.preserveAll).toHaveBeenNthCalledWith(1, 'save', ids, undefined)
    expect(inputOwners.suspendForClose).not.toHaveBeenCalled()
    inputOwners.preserveAll.mockImplementationOnce(async (_mode, _ids, canFinalize) => canFinalize?.() === true)
    await act(async () => { expect(await save(ids, true)).toMatchObject({ ready: true }) })
    expect(inputOwners.preserveAll).toHaveBeenNthCalledWith(2, 'save', ids, expect.any(Function))

    let complete!: (ready: boolean) => void
    inputOwners.preserveAll.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    await act(async () => {
      const closing = save(ids, true)
      const canFinalize = inputOwners.preserveAll.mock.calls[2]?.[2]
      expect(canFinalize?.()).toBe(true)
      resume(ids)
      expect(canFinalize?.()).toBe(false)
      complete(true)
      expect(await closing).toMatchObject({ ready: false })
    })
    expect(inputOwners.resumeAfterCloseCancelled).toHaveBeenCalledExactlyOnceWith(ids)
    expect(inputOwners.suspendForClose).not.toHaveBeenCalled()
  })

  it('mounts the actual App and creates a canonical course without probing or starting an old agent', async () => {
    const host = await createCourseDocumentHost()
    const original = host.read()
    const localAgent = vi.fn(async () => ({ enabled: true }))
    const lesson = vi.fn(async () => { throw new Error('File creation must not create a legacy conversation') })
    const desktop = {
      documents: host.api, localAgent, lesson,
      listRecentProjects: async () => [], setDirtyState: async () => {},
      onRequestSave: () => () => {}, onRequestSaveAndClose: () => () => {},
      loadComponentCatalog: async () => ({ sources: [], packages: [], issues: [] }),
    } satisfies Partial<DesktopAPI> & { localAgent: typeof localAgent }
    Object.defineProperty(window, 'desktopAPI', { configurable: true, value: desktop })
    render(<App />)
    // The metric-sensitive editor mounts once the bundled fonts have loaded.
    expect(await screen.findByTestId('course-paint')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新建测试课件' }))
    await waitFor(() => expect(useEditorStore.getState().courseView.documents).toHaveLength(2))
    const active = useEditorStore.getState().courseView.activeDocumentId
    if (!active) throw new Error('Expected the newly created course to be active')
    expect(active).not.toBe(original.documentId)
    expect(host.registry.get(active).read().model.kind).toBe('course-v10')
    expect(host.registry.get(original.documentId).read()).toEqual(original)
    expect(localAgent).not.toHaveBeenCalled()
    expect(lesson).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '创作助手' })).not.toBeInTheDocument()
  })

  it('opens a workspace and a registered course, then creates a new course without v1 conversation reads or writes', async () => {
    const host = await createCourseDocumentHost()
    await host.seedFile('/workspace/lesson/course.h5lesson', 'registered course')
    const lesson: LessonWorkspace = {
      identity: { schemaVersion: 1, lessonId: 'lesson-a', normalizedDirectory: '/workspace/lesson' },
      manifest: { schemaVersion: 1, lessonId: 'lesson-a', title: 'registered', documents: {}, coursePath: 'course.h5lesson' },
    }
    const operation = vi.fn(async (request: LessonDesktopRequest) => {
      switch (request.operation) {
        case 'recent-workspaces': return { recent: [] }
        case 'choose-workspace': return { directory: '/workspace' }
        case 'list-lessons': return { lessons: [lesson] }
        case 'list-projects': return { projects: [] }
        default: throw new Error(`Unexpected legacy operation: ${request.operation}`)
      }
    })
    const tabs: DocumentTabsController = {
      setDocumentVisible: vi.fn(),
      captureNavigationIdentity: () => '0',
      cancelNavigation: vi.fn(),
      showCurrentCourse: vi.fn(),
      isCourseActive: true, tabs: [], activeTab: 'course',
      createMarkdown: vi.fn(async () => {}), createText: vi.fn(async () => {}), createHtml: vi.fn(async () => {}), setActiveTab: vi.fn(), focusDocument: vi.fn(async () => {}),
      openTab: vi.fn(async () => {}), closeTab: vi.fn(async () => true), removeTab: vi.fn(),
      registerEditor: vi.fn(), editorRef: () => () => {}, mediaEditorRef: () => () => {},
      mediaFiles: async () => { throw new Error('Media is outside this workspace entry check') },
      reloadPptx: async () => { throw new Error('PPTX preview is outside this workspace entry check') },
      editPptx: vi.fn(), commitPptx: vi.fn(), officeEditorRef: () => vi.fn(), movePptxHistory: vi.fn(), reloadDocx: vi.fn(), cancelDocxPreview: vi.fn(), reloadOffice: vi.fn(), editOffice: vi.fn(), moveOfficeHistory: vi.fn(),
      updateMediaSnapshot: vi.fn(), updateDirty: vi.fn(), flushAll: vi.fn(async () => true),
      captureMediaDrafts: vi.fn(() => []), hasDirtyInputs: vi.fn(() => false), suspendForClose: vi.fn(), resumeAfterCloseCancelled: vi.fn(),
      saveActiveDocument: vi.fn(async (): Promise<'course'> => 'course'), drainAll: vi.fn(async () => true),
      prepareOfficeFiles: vi.fn(async () => true), captureOfficeForImport: vi.fn(async () => null),
      revealOfficeField: vi.fn(async () => {}),
      saveOffice: vi.fn(async () => true), saveOfficeAs: vi.fn(async () => true), setOfficeAutoSave: vi.fn(), resolveOfficeClose: vi.fn(async () => true),
      preserveAll: vi.fn(async () => true), closeAll: vi.fn(async () => true), disposeDocuments: vi.fn(async () => {}),
      activeDocumentTarget: () => undefined, selectionChanged: vi.fn(), sendContextualCommand: vi.fn(),
    }
    const { result } = renderHook(() => useLessonWorkspaceController({
      lessonOperation: operation, projectPath: null, tabs,
      onOpenProject: async path => { await host.documents.open(path); return true },
      onNewProject: async () => { await host.documents.create('slide'); return true },
    }))
    await act(async () => { await result.current.actions.openWorkspace() })
    expect(result.current.state.workspace).toBe('/workspace')
    await act(async () => { await result.current.actions.openFile({ kind: 'file', name: 'course.h5lesson', path: '/workspace/lesson/course.h5lesson' }) })
    expect(host.read().model).toMatchObject({ kind: 'course-v10', project: { title: 'registered course' } })
    expect(result.current.state.lesson).toEqual(lesson)
    expect(tabs.showCurrentCourse).toHaveBeenCalledWith(expect.any(Function))
    const opened = host.read().documentId
    await act(async () => { await result.current.actions.newStandaloneProject() })
    expect(host.read().documentId).not.toBe(opened)
    expect(host.registry.get(opened).read().model).toMatchObject({ project: { title: 'registered course' } })
    expect(operation.mock.calls.some(([request]) => request.operation.includes('conversation'))).toBe(false)
  })
})
