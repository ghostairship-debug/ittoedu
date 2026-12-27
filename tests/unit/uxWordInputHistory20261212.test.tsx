import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'

afterEach(cleanup)

it('keeps native undo and redo in Word tool inputs while preserving file save and body history', async () => {
  const onUndo = vi.fn(), onRedo = vi.fn(), onSave = vi.fn(async () => true)
  render(<DocxFileEditor name="文稿.docx" snapshot={{
    binding: { path: '文稿.docx', fileVersion: 'one', bindingVersion: 1 }, bytes: new Uint8Array(),
    history: { undoDepth: 1, redoDepth: 1, entries: [] },
    inspection: { format: 'docx', tables: [], paragraphs: [{ index: 0, text: '文稿正文', editable: true }] },
  }} onEdit={vi.fn()} onUndo={onUndo} onRedo={onRedo} onSave={onSave} />)
  fireEvent.click(screen.getByRole('button', { name: '文档大纲' }))
  const filter = screen.getByLabelText('筛选大纲标题')
  filter.focus()
  fireEvent.change(filter, { target: { value: '主题' } })
  let nativeUndo = false
  await act(async () => { nativeUndo = fireEvent.keyDown(filter, { key: 'z', ctrlKey: true }) })
  expect(onUndo).not.toHaveBeenCalled()
  expect(nativeUndo).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '查找替换' }))
  const replace = screen.getByLabelText('替换为')
  replace.focus()
  fireEvent.change(replace, { target: { value: '新文字' } })
  expect(fireEvent.keyDown(replace, { key: 'y', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(replace, { key: 'Z', metaKey: true, shiftKey: true })).toBe(true)
  expect(fireEvent.keyDown(replace, { key: 's', ctrlKey: true })).toBe(false)
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onRedo).not.toHaveBeenCalled()

  const body = screen.getByLabelText('Word 正文输入区')
  await act(async () => { fireEvent.keyDown(body, { key: 'z', ctrlKey: true }) })
  await act(async () => { fireEvent.keyDown(body, { key: 'y', ctrlKey: true }) })
  expect(onUndo).toHaveBeenCalledTimes(1)
  expect(onRedo).toHaveBeenCalledTimes(1)
})
