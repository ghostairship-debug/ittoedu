// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { closeDocumentFlow } from '../../src/main/workbench/documentCloseFlow'
import { DocumentProjection } from '../../src/renderer/documents/DocumentProjection'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const entry = 'index.html'
const change = (input: HTMLTextAreaElement, value: string) => fireEvent.change(input, { target: { value } })

it('publishes a registered input owner and prepares the live GLX revision before handing it to a selection', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  change(input, '未保存的内容')
  expect(h.owner.read().dirty).toBe(false)
  await act(async () => {
    const snapshot = await workbenchSelection.prepare(h.documentId)
    expect(snapshot).toMatchObject({ documentId: h.documentId, epoch: h.epoch, dirty: true, revision: 1 })
    expect(modelToProjectData(snapshot.model).files[entry]).toBe('未保存的内容')
  })
  expect(h.owner.read().undoDepth).toBe(1)
  expect(h.saveWithDialog).not.toHaveBeenCalled()
  expect(modelToProjectData(await readGlxModel(h.filename)).files[entry]).toBe('<p>保留人工内容</p>')
})

it('keeps IME dirty before acknowledgement and resumes the same input after cancelled discard', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  const editor = h.ref.current!
  fireEvent.compositionStart(input)
  change(input, '中文选字')
  expect(editor.session.getSnapshot().dirty).toBe(true)
  expect(h.owner.read().dirty).toBe(false)
  await act(async () => {
    expect(await editor.preserveDraft('preserve')).toBe(false)
    expect(await editor.flush()).toBe(false)
    expect(await editor.close()).toBe(false)
    editor.session.suspendForClose()
  })
  expect(h.saveWithDialog).not.toHaveBeenCalled()
  expect(h.closeWithDialog).not.toHaveBeenCalled()
  expect(h.owner.read().undoDepth).toBe(0)
  expect(input).toHaveValue('中文选字')
  expect(input.closest('.glx-workspace')).toHaveAttribute('inert')
  act(() => editor.session.resumeAfterCloseCancelled())
  expect(input.closest('.glx-workspace')).not.toHaveAttribute('inert')
  fireEvent.compositionEnd(input)
  change(input, '中文完成')
  await act(async () => { expect(await editor.preserveDraft('preserve')).toBe(true) })
  expect(h.owner.read().undoDepth).toBe(1)
  expect(h.snapshot().files[entry]).toBe('中文完成')
  expect(h.ref.current!.session.committedDocument?.epoch).toBe(h.epoch)
})

it('retains the exact input and refuses preservation, save and close on a concurrent edit of the same original', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  change(input, '当前输入')
  await act(async () => { await h.humanWrite(entry, '另一处手动修改') })
  expect(screen.getByText(/源文件已在其他地方改变/)).toBeInTheDocument()
  await act(async () => {
    expect(await h.ref.current!.preserveDraft('preserve')).toBe(false)
    expect(await h.ref.current!.flush()).toBe(false)
    expect(await h.ref.current!.close()).toBe(false)
  })
  expect(input).toHaveValue('当前输入')
  expect(h.saveWithDialog).not.toHaveBeenCalled()
  expect(h.closeWithDialog).not.toHaveBeenCalled()
  expect(h.owner.read().undoDepth).toBe(1)
  expect(h.snapshot().files[entry]).toBe('另一处手动修改')
  fireEvent.click(screen.getByRole('button', { name: '还原输入' }))
  expect(input).toHaveValue('另一处手动修改')
})

it('keeps unsent edits through an unrelated change and commits only to the original page', async () => {
  const h = await mountGlxWorkspace()
  const input = await h.open()
  change(input, '主文档续写')
  await act(async () => { await h.humanWrite('notes.html', '手工笔记') })
  expect(input).toHaveValue('主文档续写')
  await act(async () => { expect(await h.ref.current!.preserveDraft()).toBe(true) })
  expect(h.snapshot().files).toMatchObject({ [entry]: '主文档续写', 'notes.html': '手工笔记' })
  expect(h.owner.read().undoDepth).toBe(2)
})

it('Main refuses a failed preservation and suspends only the confirmed discard', async () => {
  const h = await mountGlxWorkspace()
  const saved = h.owner.read()
  const close = vi.fn(async () => true), save = vi.fn(async () => saved), prepare = vi.fn(async () => false)
  const ports = { read: async () => saved, hasTaskReferences: () => false,
    chooseDirty: async () => 'discard' as const, save, closeIfIdle: close, prepareRenderer: prepare }
  expect(await closeDocumentFlow(ports)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  prepare.mockResolvedValue(true)
  expect(await closeDocumentFlow({ ...ports, discardOnly: true })).toBe(true)
  expect(prepare.mock.calls.at(-1)).toEqual(['discard', true])
  expect(close).toHaveBeenCalledExactlyOnceWith(saved, true)
})

it('an explicit discard can release an unfinished draft, but a strict save cannot', async () => {
  const h = await mountGlxWorkspace()
  await h.host.tools.stop(h.runId)
  const input = await h.open()
  fireEvent.compositionStart(input)
  change(input, '候选字')
  const choose = vi.fn(async () => 'save' as 'save' | 'discard')
  const close = vi.fn((snapshot: Pick<typeof h.initial, 'epoch' | 'revision'>, discard: boolean) =>
    h.host.closeIdleDocument(h.documentId, snapshot, discard, () => false))
  const editor = h.ref.current!
  const save = vi.fn(async () => null)
  const ports = { read: async () => h.owner.read(), hasTaskReferences: () => false,
    chooseDirty: choose, save, closeIfIdle: close, discardOnly: true,
    rendererDirty: () => editor.session.getSnapshot().dirty,
    prepareRenderer: async (mode: 'save' | 'preserve' | 'discard') => {
      if (mode === 'discard') { editor.session.suspendForClose(); return true }
      return editor.preserveDraft(mode)
    } }
  expect(await closeDocumentFlow(ports)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(h.owner.read().undoDepth).toBe(0)
  choose.mockResolvedValue('discard')
  await act(async () => { expect(await closeDocumentFlow(ports)).toBe(true) })
  expect(close).toHaveBeenCalledOnce()
  expect(h.host.registry.list()).toEqual([])
})

it('saves the captured GLX revision, keeps later input dirty and cold opens the saved original', async () => {
  const h = await mountGlxWorkspace()
  await act(async () => { await h.humanWrite(entry, '保存前正文') })
  const captured = h.owner.read()
  let laterInput: Promise<unknown> | undefined, savedRevision: number | undefined
  await act(async () => {
    await h.host.saveToPath(h.documentId, undefined, false, progress => {
      if (progress.status === 'saving') laterInput = Promise.resolve(h.humanWrite(entry, '保存时的新输入'))
      if (progress.status === 'saved') savedRevision = progress.savedRevision
    })
    await laterInput
  })
  expect(savedRevision).toBe(captured.revision)
  expect(h.owner.read()).toMatchObject({ revision: captured.revision + 1, dirty: true })
  expect(h.snapshot().files[entry]).toBe('保存时的新输入')
  expect(modelToProjectData(await readGlxModel(h.filename)).files[entry]).toBe('保存前正文')
})

it('keeps the original epoch and an unacknowledged draft if Main closes before IME completion', async () => {
  const h = await mountGlxWorkspace()
  await h.host.tools.stop(h.runId)
  const input = await h.open()
  fireEvent.compositionStart(input)
  change(input, '未确认的输入')
  await act(async () => { await h.host.operate({ type: 'close', documentId: h.documentId, discardDirty: true }) })
  const editor = h.ref.current!
  expect(editor.session.getSnapshot().dirty).toBe(true)
  expect(editor.session.committedDocument).toMatchObject({ documentId: h.documentId, epoch: h.epoch })
  expect(input).toHaveValue('未确认的输入')
  fireEvent.compositionEnd(input)
  await act(async () => { expect(await editor.flush()).toBe(false) })
  expect(input).toHaveValue('未确认的输入')
  expect(h.saveWithDialog).not.toHaveBeenCalled()
})

it('the projection release owner retains a closed precommit even after releasing its gate', async () => {
  const h = await mountGlxWorkspace()
  await h.host.tools.stop(h.runId)
  const projection = await DocumentProjection.attach(h.api, h.documentId)
  const release = projection.reservePrecommit()
  try {
    expect(projection.canRelease()).toBe(false)
    await h.host.operate({ type: 'close', documentId: h.documentId, discardDirty: true })
    expect(projection.read()).toMatchObject({ pending: [], draft: null, error: { kind: 'closed' } })
    release()
    expect(projection.canRelease()).toBe(false)
  } finally { release(); projection.dispose() }
})
