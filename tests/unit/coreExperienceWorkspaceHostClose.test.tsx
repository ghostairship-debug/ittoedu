import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import App from '../../src/renderer/App'
import type { LessonWorkspaceShellHandle, LessonWorkspaceShellProps } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'

const inputOwners = vi.hoisted(() => ({
  preserveDraft: vi.fn(async () => undefined),
  preserveAll: vi.fn(async (_mode?: 'save' | 'preserve', _ids?: readonly string[]) => true),
  hasDirtyInputs: vi.fn((_ids?: readonly string[]) => false),
}))

vi.mock('../../src/renderer/lessonWorkspace/LessonWorkspaceShell', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { LessonWorkspaceShell: forwardRef<LessonWorkspaceShellHandle, LessonWorkspaceShellProps>((props, ref) => {
    useImperativeHandle(ref, () => ({
      captureNavigationIdentity: () => '0',
      cancelNavigation() {},
      preserveAll: inputOwners.preserveAll, hasDirtyInputs: inputOwners.hasDirtyInputs, captureMediaDrafts: () => [],
      prepareOfficeFiles: async () => true,
      flushAll: async () => true, saveActiveDocument: async () => 'none', closeAll: async () => true,
      suspendForClose() {}, resumeAfterCloseCancelled() {}, openFile: async () => {}, focusDocument: async () => {},
    }))
    return <>{props.renderAssistant?.(null, undefined, async () => true, null)}</>
  }) }
})
vi.mock('../../src/renderer/workbench/ExecutionAssistant', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { ExecutionAssistant: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ preserveDraft: inputOwners.preserveDraft }))
    return null
  }) }
})
vi.mock('../../src/renderer/app/lessonDocumentPort', () => ({ createDesktopDocumentPort: () => ({}) }))
vi.mock('../../src/renderer/workbench/WorkspaceRecoveryPanel', () => ({ WorkspaceRecoveryPanel: () => null }))
vi.mock('../../src/renderer/lessonMaterials/LessonMaterialBrowser', () => ({ LessonMaterialBrowser: () => null }))

const previousDesktop = Object.getOwnPropertyDescriptor(window, 'desktopAPI')
afterEach(() => {
  cleanup(); vi.clearAllMocks()
  if (previousDesktop) Object.defineProperty(window, 'desktopAPI', previousDesktop)
  else Reflect.deleteProperty(window, 'desktopAPI')
})

it('returns a close preparation result through the actual outer Handle and forwards the document scope to its input owner', async () => {
  let closeRequest!: (ids?: readonly string[]) => Promise<{ ready: boolean; dirty: boolean }>
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: {
    lesson: {}, workspaceFiles: {}, lessonFiles: {}, documents: { subscribe: () => () => {} }, execution: {},
    setDirtyState: async () => {},
    onRequestPreserveAndClose(handler: typeof closeRequest) { closeRequest = handler; return () => {} },
  } })
  render(<App />)
  const ids = ['document-to-close']
  inputOwners.hasDirtyInputs.mockReturnValueOnce(true)
  await act(async () => { expect(await closeRequest(ids)).toEqual({ ready: true, dirty: true }) })
  expect(inputOwners.preserveAll).toHaveBeenNthCalledWith(1, 'preserve', ids, undefined)
  expect(inputOwners.hasDirtyInputs).toHaveBeenNthCalledWith(1, ids)
  expect(inputOwners.preserveDraft).not.toHaveBeenCalled()

  await act(async () => { expect(await closeRequest()).toEqual({ ready: true, dirty: false }) })
  expect(inputOwners.preserveAll).toHaveBeenNthCalledWith(2, 'preserve', undefined, undefined)
  expect(inputOwners.hasDirtyInputs).toHaveBeenNthCalledWith(2, undefined)
  expect(inputOwners.preserveDraft).toHaveBeenCalledOnce()
  expect(inputOwners.preserveDraft.mock.invocationCallOrder[0]).toBeLessThan(inputOwners.preserveAll.mock.invocationCallOrder[1])
  expect(document.querySelector('.workspace-host-error')).toBeNull()
})
