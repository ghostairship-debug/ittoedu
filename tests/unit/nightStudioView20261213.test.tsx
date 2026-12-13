import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useStudioViewport } from '../../src/renderer/workbench/studio/StudioViewport'

afterEach(cleanup)

function Viewport({ onTap }: { onTap?: () => void }) {
  const view = useStudioViewport('board', 100, 100, onTap && { editing: () => false, onTap })
  // WorkflowStudio keeps editor shortcuts from bubbling to the rest of the workbench.
  return <section className="studio" tabIndex={-1} onKeyDown={event => event.stopPropagation()}>
    <section>
      <button type="button">导出</button>
      <div {...view.surface} data-testid="area" data-space={view.space}>
        <div data-testid="stage" style={view.style} tabIndex={-1}/>
        <div role="toolbar"><div popover="auto" style={{ display: 'block' }}><input type="number"/></div></div>
      </div>
    </section>
  </section>
}

it('resets a zoomed storyboard at the focused preview even inside WorkflowStudio', () => {
  const ui = render(<Viewport/>)
  const area = ui.getByTestId('area'), stage = ui.getByTestId('stage')
  area.focus()
  const start = stage.style.width
  fireEvent.wheel(area, { deltaY: -120 })
  expect(stage.style.width).not.toBe(start)
  fireEvent.keyDown(area, { key: '0' })
  expect(stage.style.width).toBe(start)
})

it('reserves space for keyboard-focused buttons and permits panning after a mouse click', () => {
  const ui = render(<Viewport onTap={vi.fn()}/>)
  const area = ui.getByTestId('area'), button = ui.getByRole('button', { name: '导出' })
  vi.spyOn(area, 'matches').mockImplementation(selector => selector === ':hover')
  const visible = vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible')
  button.focus()
  expect(fireEvent.keyDown(button, { code: 'Space', key: ' ' })).toBe(true)
  expect(area).toHaveAttribute('data-space', 'false')
  button.blur()
  visible.mockReturnValue(false)
  button.focus()
  // Chrome makes focus visible on Space itself even after mouse focus.
  visible.mockReturnValue(true)
  expect(fireEvent.keyDown(button, { code: 'Space', key: ' ' })).toBe(false)
  expect(area).toHaveAttribute('data-space', 'true')
})

it('keeps a space-pan from deselecting a layer when space is released before the mouse', () => {
  const onTap = vi.fn()
  const ui = render(<Viewport onTap={onTap}/>)
  const area = ui.getByTestId('area'), stage = ui.getByTestId('stage')
  area.setPointerCapture = vi.fn()
  const pointer = { pointerId: 1, isPrimary: true, button: 0 }
  stage.focus()
  fireEvent.keyDown(stage, { code: 'Space', key: ' ' })
  expect(area).toHaveAttribute('data-space', 'true')
  fireEvent.pointerDown(area, pointer)
  fireEvent.keyUp(area, { code: 'Space', key: ' ' })
  expect(area).toHaveAttribute('data-space', 'false')
  fireEvent.pointerUp(area, pointer)
  expect(onTap).not.toHaveBeenCalled()
  fireEvent.pointerDown(area, pointer)
  fireEvent.pointerUp(area, pointer)
  expect(onTap).toHaveBeenCalledOnce()
})

it('leaves the floating toolbar menu in control of its own scrolling and input', () => {
  const ui = render(<Viewport onTap={vi.fn()}/>)
  const area = ui.getByTestId('area'), stage = ui.getByTestId('stage'), input = ui.getByRole('spinbutton')
  fireEvent.wheel(area, { deltaY: -120 })
  const zoomed = stage.style.width
  input.focus()
  fireEvent.wheel(input, { deltaY: 120 })
  fireEvent.keyDown(input, { key: '0' })
  fireEvent.keyDown(input, { code: 'Space', key: ' ' })
  expect(stage.style.width).toBe(zoomed)
  expect(area).toHaveAttribute('data-space', 'false')
})
