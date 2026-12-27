import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlainTextDocumentEditor } from '../../src/renderer/documentFiles/PlainTextDocumentEditor'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('routes both redo aliases through the existing source editor history owner', () => {
  const undo = vi.fn(), redo = vi.fn()
  const view = render(<PlainTextDocumentEditor source="draft" revision={0} onDraft={() => {}} onUndo={undo} onRedo={redo} />)
  const input = view.getByRole('textbox', { name: '纯文本编辑' })
  input.focus()
  fireEvent.keyDown(input, { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: true })
  expect(redo).toHaveBeenCalledOnce()
  fireEvent.keyDown(input, { key: 'y', code: 'KeyY', keyCode: 89, ctrlKey: true })
  expect(redo).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(input, { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true })
  expect(undo).toHaveBeenCalledOnce()
})

it('intercepts browser history mutations without editing an unfocused draft', () => {
  const undo = vi.fn(), redo = vi.fn(), draft = vi.fn()
  const view = render(<><button>其他操作</button>
    <PlainTextDocumentEditor source="draft" revision={0} onDraft={draft} onUndo={undo} onRedo={redo} />
  </>)
  const input = view.getByRole('textbox', { name: '纯文本编辑' })
  const history = (inputType: string) => fireEvent(input,
    new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
  input.focus()
  expect(history('historyUndo')).toBe(false)
  expect(undo).toHaveBeenCalledOnce()
  expect(history('historyRedo')).toBe(false)
  expect(redo).toHaveBeenCalledOnce()
  view.getByRole('button', { name: '其他操作' }).focus()
  expect(history('historyUndo')).toBe(false)
  expect(undo).toHaveBeenCalledOnce()
  expect(draft).not.toHaveBeenCalled()
})
