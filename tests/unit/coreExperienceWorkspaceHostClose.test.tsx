import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import App from '../../src/renderer/App'
import { closeDocumentFlow } from '../../src/main/workbench/documentCloseFlow'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { ElementAiCard } from '../../src/renderer/workbench/elementCards/ElementAiCard'
import { executionFixture } from '../helpers/elementCardFixture'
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

function cardCloseFixture() {
  const f = executionFixture()
  type Prepare = (ids: string[], finalize?: boolean) => Promise<{ ready: boolean }>
  let preserve!: Prepare, save!: Prepare
  let discard!: (ids?: string[]) => Promise<boolean>
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: {
    lesson: {}, workspaceFiles: {}, lessonFiles: {}, documents: { subscribe: () => () => {} }, execution: f.execution,
    setDirtyState: async () => {},
    onRequestPreserveAndClose(handler: Prepare) { preserve = handler; return () => {} },
    onRequestSaveAndClose(handler: Prepare) { save = handler; return () => {} },
    onRequestDiscardAndClose(handler: typeof discard) { discard = handler; return () => {} },
  } })
  render(<App />)
  elementCards.setWorkspace('workspace')
  const open = (documentId: string, index = 0) => elementCards.openHtmlLocation('标题', { documentId, epoch: 'epoch', revision: 1,
    htmlFocus: { page: { index, count: 2, title: '练习' } } }, { left: 40, top: 80 })
  const close = (documentId: string, choice?: 'discard' | 'discardOnly') => closeDocumentFlow({
    discardOnly: choice === 'discardOnly',
    read: async () => ({ documentId, epoch: 'epoch', revision: 1, dirty: !!choice,
      binding: { kind: 'file', path: '/' + documentId + '.html', version: 'v1', bindingVersion: 1 } }),
    hasTaskReferences: () => false, chooseDirty: async () => choice ? 'discard' : 'cancel', save: async () => null,
    prepareRenderer: async (mode, finalize) => mode === 'discard' ? discard([documentId])
      : (await (mode === 'preserve' ? preserve : save)([documentId], finalize)).ready,
    closeIfIdle: async (_, discardDirty) => {
      expect(discardDirty).toBe(!!choice)
      elementCards.forgetDocument(documentId)
      return true
    },
  })
  return { f, open, close, save, discard }
}

it('keeps an unfolded HTML card draft when closing its tab, without saving other tabs or sending', async () => {
  const { f, open, close } = cardCloseFixture()
  try {
    const first = open('first'), second = open('second')
    elementCards.setDraft(first, '把标题加粗')
    elementCards.setDraft(second, '保留第二页的说明')
    await act(async () => { expect(await close('first')).toBe(true) })
    expect(f.api.draft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: '把标题加粗', documents: [expect.objectContaining({ documentId: 'first', revision: 1 })],
    }))
    expect(elementCards.view(second)?.draft).toBe('保留第二页的说明')
    f.api.draft.mockRejectedValueOnce(new Error('草稿写入失败'))
    await act(async () => { expect(await close('second')).toBe(false) })
    expect(elementCards.view(second)?.draft).toBe('保留第二页的说明')
    expect(f.api.send).not.toHaveBeenCalled()
  } finally {
    elementCards.forgetDocument('first')
    elementCards.forgetDocument('second')
    elementCards.setWorkspace(null)
  }
})

it.each(['tab', 'window'])('discards page changes but keeps the revised card draft when closing the %s, even after a failed close', async scope => {
  const { f, open, close, discard } = cardCloseFixture()
  // Main sends no document IDs when the whole window is closing.
  const discardChanges = () => scope === 'window' ? discard() : close('page', 'discard')
  try {
    const key = open('page')
    elementCards.setDraft(key, '旧要求')
    elementCards.dismiss(key)
    await elementCards.flushDrafts(['page'])
    const { conversationId } = f.api.draft.mock.calls[0]![0]
    elementCards.reveal(key)
    elementCards.setDraft(key, '新要求')
    f.api.draft.mockRejectedValueOnce(new Error('草稿写入失败'))
    await act(async () => { expect(await discardChanges()).toBe(false) })
    expect(elementCards.view(key)?.draft).toBe('新要求')
    await act(async () => { expect(await discardChanges()).toBe(true) })
    expect((await f.api.conversation('workspace', conversationId))?.inputDraft).toBe('新要求')
    expect(f.api.send).not.toHaveBeenCalled()
    if (scope === 'window') expect(inputOwners.preserveAll).not.toHaveBeenCalled()
  } finally {
    elementCards.forgetDocument('page')
    elementCards.setWorkspace(null)
  }
})

it('still releases explicitly discarded failed inputs without retrying preservation', async () => {
  const { f, open, close } = cardCloseFixture()
  try {
    elementCards.setDraft(open('failed'), '无法保全的输入')
    await act(async () => { expect(await close('failed', 'discardOnly')).toBe(true) })
    expect(inputOwners.preserveAll).not.toHaveBeenCalled()
    expect(f.api.draft).not.toHaveBeenCalled()
  } finally {
    elementCards.forgetDocument('failed')
    elementCards.setWorkspace(null)
  }
})

it.each(['editor', 'other card'])('keeps typing in a visible HTML card while the %s finishes closing', async waiting => {
  const { f, open, save } = cardCloseFixture()
  const id = 'late-input'
  const other = waiting === 'other card' ? open(id) : undefined
  const key = open(id, 1)
  if (other) {
    await elementCards.flushDrafts()
    elementCards.setDraft(other, '保留另一张卡')
  }
  elementCards.setDraft(key, '早先输入')
  const view = render(<ElementAiCard cardKey={key} onClose={() => {}} />)
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  const write = f.api.draft.getMockImplementation()!
  if (waiting === 'editor') inputOwners.preserveAll.mockImplementationOnce(async () => { await paused; return true })
  else f.api.draft.mockImplementationOnce(async input => { await paused; return write(input) })
  try {
    let pending!: ReturnType<typeof save>
    await act(async () => { pending = save([id], true) })
    if (other) expect((await f.api.conversation('workspace', 'c2'))?.inputDraft).toBe('早先输入')
    const input = view.getByLabelText('AI 修改要求')
    expect(input).toBeEnabled()
    fireEvent.change(input, { target: { value: '关闭时刚输入' } })
    expect(elementCards.view(key)?.draft).toBe('关闭时刚输入')
    await act(async () => { release(); expect(await pending).toMatchObject({ ready: true }) })
    expect(f.api.draft.mock.calls.at(-1)?.[0].text).toBe('关闭时刚输入')
    expect(f.api.send).not.toHaveBeenCalled()
  } finally {
    release()
    view.unmount()
    elementCards.forgetDocument(id)
    elementCards.setWorkspace(null)
  }
})
