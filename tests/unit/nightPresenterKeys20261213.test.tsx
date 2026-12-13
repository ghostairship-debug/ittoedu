import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PresenterSettingsEditor } from '@/renderer/ui/PresenterSettingsEditor'

afterEach(cleanup)

const control = { key: 'Control', code: 'ControlLeft', ctrlKey: true }
const shift = { key: 'Shift', code: 'ShiftLeft', shiftKey: true }

function startRecording() {
  const onChange = vi.fn()
  render(<PresenterSettingsEditor
    value={{ enabled: true, strategy: 'scene-navigation', additionalBindings: [] }}
    onChange={onChange}
  />)
  fireEvent.click(screen.getByRole('button', { name: '测试或添加翻页笔按键' }))
  return onChange
}

it('records Ctrl+B from the entire hardware sequence, without saving Control on release', () => {
  const change = startRecording()
  fireEvent.keyDown(window, control)
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyDown(window, { key: 'b', code: 'KeyB', ctrlKey: true })
  fireEvent.keyUp(window, { key: 'b', code: 'KeyB', ctrlKey: true })
  fireEvent.keyUp(window, { ...control, ctrlKey: false })
  expect(screen.getByRole('status')).toHaveTextContent('Ctrl + b')
  fireEvent.click(screen.getByRole('button', { name: '保存为前进键' }))
  expect(change).toHaveBeenCalledWith(expect.objectContaining({
    additionalBindings: [expect.objectContaining({ key: 'b', ctrlKey: true, command: 'next' })],
  }))
})

it('keeps listening through successive modifiers and preserves the final modifier flags', () => {
  const change = startRecording()
  fireEvent.keyDown(window, control)
  fireEvent.keyDown(window, { ...shift, ctrlKey: true })
  fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown', ctrlKey: true, shiftKey: true })
  fireEvent.keyUp(window, { key: 'PageDown', code: 'PageDown', ctrlKey: true, shiftKey: true })
  fireEvent.keyUp(window, { ...shift, ctrlKey: true, shiftKey: false })
  fireEvent.keyUp(window, { ...control, ctrlKey: false })
  fireEvent.click(screen.getByRole('button', { name: '保存为后退键' }))
  expect(change).toHaveBeenCalledWith(expect.objectContaining({
    additionalBindings: [expect.objectContaining({ key: 'PageDown', ctrlKey: true, shiftKey: true, command: 'previous' })],
  }))
})

it('keeps the keydown signature of a standalone modifier when released', () => {
  const change = startRecording()
  fireEvent.keyDown(window, shift)
  fireEvent.keyDown(window, { ...shift, repeat: true })
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.keyUp(window, { ...shift, shiftKey: false })
  fireEvent.click(screen.getByRole('button', { name: '保存为前进键' }))
  expect(change).toHaveBeenCalledWith(expect.objectContaining({
    additionalBindings: [expect.objectContaining({ key: 'Shift', shiftKey: true })],
  }))
})

it('discards a held modifier on Escape and leaves the next recording clean', () => {
  const change = startRecording()
  fireEvent.keyDown(window, control)
  fireEvent.keyDown(window, { key: 'Escape', ctrlKey: true })
  fireEvent.keyUp(window, { ...control, ctrlKey: false })
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '测试或添加翻页笔按键' }))
  fireEvent.keyDown(window, shift)
  fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true })
  expect(screen.getByRole('status')).toHaveTextContent('下一场景')
  expect(change).not.toHaveBeenCalled()
})
