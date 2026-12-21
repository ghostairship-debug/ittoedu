import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import type { DesktopAPI } from '../../src/shared/ipcTypes'
import type { LessonDesktopRequest } from '../../src/shared/lessonDesktopContract'
import type { LessonWorkspace } from '../../src/shared/lessonWorkspace'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { useLessonWorkspaceController } from '../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import App from '../../src/renderer/App'

const inputOwners = vi.hoisted(() => ({
  intercept: false,
  preserveAll: vi.fn(async (_mode?: 'save' | 'preserve', _ids?: readonly string[], _canFinalize?: () => boolean) => true),
  suspendForClose: vi.fn(), resumeAfterCloseCancelled: vi.fn(),
}))

vi.mock('../../src/renderer/app/LessonWorkspaceHost', async importOriginal => {
  const { forwardRef, useImperativeHandle } = await import('react')
  const actual = await importOriginal<typeof import('../../src/renderer/app/LessonWorkspaceHost')>()
  const Scene = forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({
      preserveAll: inputOwners.preserveAll, hasDirtyInputs: () => false,
      suspendForClose: inputOwners.suspendForClose, resumeAfterCloseCancelled: inputOwners.resumeAfterCloseCancelled,
    }), [])
    return <div data-testid="close-input-owner" />
  })
  return { LessonWorkspaceHost: forwardRef<import('../../src/renderer/lessonWorkspace/LessonWorkspaceShell').LessonWorkspaceShellHandle,
    import('../../src/renderer/app/LessonWorkspaceHost').LessonWorkspaceHostProps>((props, ref) =>
      inputOwners.intercept ? <Scene ref={ref} /> : <actual.LessonWorkspaceHost {...props} ref={ref} />) }
})

let root: string, h: ReturnType<typeof createMarkdownTestHost>
beforeEach(async () => {
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  root = await mkdtemp(path.join(tmpdir(), 'default-workspace-'))
  h = createMarkdownTestHost(root)
})
afterEach(async () => {
  cleanup(); vi.clearAllMocks(); localStorage.clear()
  inputOwners.intercept = false
  await closeTestDocuments(h.host)
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('G20 default workspace entry has no embedded CLI dependency', () => {
  it('passes the final close attempt to the scoped input owner and invalidates it on cancellation', async () => {
    inputOwners.intercept = true
    let save!: Parameters<DesktopAPI['onRequestSaveAndClose']>[0]
    let resume!: Parameters<NonNullable<DesktopAPI['onRequestResumeClose']>>[0]
    const desktop = {
      documents: h.documents, setDirtyState: async () => {},
      onRequestSaveAndClose: handler => { save = handler; return () => {} },
      onRequestResumeClose: handler => { resume = handler; return () => {} },
    } satisfies Partial<DesktopAPI>
    vi.stubGlobal('desktopAPI', desktop)
    render(<App />)
    await screen.findByTestId('close-input-owner')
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

  it('mounts the actual App and creates a GLX without probing or starting an old agent', async () => {
    const original = await h.host.createGlx(createGlxModel({ title: '原工程' }))
    const localAgent = vi.fn()
    const lesson = vi.fn(async (request: LessonDesktopRequest) => {
      if (request.operation === 'recent-workspaces') return { recent: [] }
      throw new Error('Unexpected lesson operation ' + request.operation)
    })
    const glx = vi.fn(async (request: GlxDesktopRequest) => {
      if (request.type === 'new') return h.host.createGlx(createGlxModel({ title: '新工程' }))
      if (request.type === 'preview') return 'about:blank'
      if (request.type === 'protection') return false
      throw new Error('Unexpected GLX operation ' + request.type)
    })
    vi.stubGlobal('desktopAPI', { documents: h.documents, lessonFiles: {}, workspaceFiles: vi.fn(), lesson,
      localAgent, glx, setDirtyState: async () => {} })
    render(<App />)
    const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
    fireEvent.click(home.getByRole('button', { name: '自然语言创作' }))
    fireEvent.click(home.getByRole('button', { name: '新建 果铃工程' }))
    expect(await screen.findByRole('tab', { name: /新工程\.glx/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByRole('button', { name: '插入原件' })).toBeEnabled()
    expect(glx).toHaveBeenCalledWith({ type: 'new' })
    expect((await h.documents.list()).filter(item => item.model.resources.glx)).toHaveLength(2)
    expect(h.host.registry.get(original.documentId).read()).toEqual(original)
    expect(localAgent).not.toHaveBeenCalled()
    expect(lesson.mock.calls.some(([request]) => request.operation.includes('conversation'))).toBe(false)
  })

  it('opens a registered GLX and creates another project without v1 conversation reads or writes', async () => {
    const registered = await h.host.createGlx(createGlxModel({ title: 'registered course' }))
    const glx = vi.fn(async (request: GlxDesktopRequest) => request.type === 'new'
      ? h.host.createGlx(createGlxModel({ title: 'new' })) : registered)
    vi.stubGlobal('desktopAPI', { glx })
    const lesson: LessonWorkspace = {
      identity: { schemaVersion: 1, lessonId: 'lesson-a', normalizedDirectory: '/workspace/lesson' },
      manifest: { schemaVersion: 1, lessonId: 'lesson-a', title: 'registered', documents: {}, coursePath: 'course.glx' },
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
    const port: RecoverableDocumentFilePort = { documents: h.documents, openDocument: vi.fn(), saveDocument: vi.fn(), watchDocument: () => () => {} }
    const { result } = renderHook(() => {
      const tabs = useDocumentTabsController({ documentPort: port })
      return { tabs, ...useLessonWorkspaceController({ lessonOperation: operation, tabs }) }
    })
    await act(async () => { await result.current.actions.openWorkspace() })
    expect(result.current.state.workspace).toBe('/workspace')
    await act(async () => { await result.current.actions.openFile({ kind: 'file', name: 'course.glx', path: '/workspace/lesson/course.glx' }) })
    expect(result.current.state.lesson).toEqual(lesson)
    expect(glx).toHaveBeenCalledExactlyOnceWith({ type: 'open', path: '/workspace/lesson/course.glx' })
    expect(result.current.tabs.activeTab).toBe(registered.documentId)
    await act(async () => { await result.current.actions.newStandaloneProject() })
    expect(result.current.tabs.activeTab).not.toBe(registered.documentId)
    expect(result.current.state.lesson).toBeNull()
    expect(modelToProjectData(h.host.registry.get(registered.documentId).read().model).manifest.title).toBe('registered course')
    expect(operation.mock.calls.some(([request]) => request.operation.includes('conversation'))).toBe(false)
  })
})
