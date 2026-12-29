import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkbenchSplitter } from '../../src/renderer/lessonWorkspace/view/WorkbenchSplitter'
import { WorkbenchSurfaceContext, type WorkbenchSurface } from '../../src/renderer/lessonWorkspace/view/WorkbenchSurface'
import { WorkspaceGrid } from '../../src/renderer/lessonWorkspace/view/WorkspaceGrid'
import { STORAGE_KEY, useWorkbenchLayoutPrefs, type WorkbenchLayoutController } from '../../src/renderer/lessonWorkspace/view/useWorkbenchLayoutPrefs'

afterEach(() => { cleanup(); localStorage.clear() })

let layout: WorkbenchLayoutController
function Harness({ setExpanded = vi.fn() }: { setExpanded?: (expanded: boolean) => void }) {
  layout = useWorkbenchLayoutPrefs()
  const surface = { mode: 'document', expanded: true, setExpanded } as unknown as WorkbenchSurface
  return <WorkbenchSurfaceContext.Provider value={surface}>
    <WorkspaceGrid layout={layout} mobilePane="workbench" selectPane={vi.fn()}
      resources="文件" content="编辑器" assistant={<textarea aria-label="对话草稿" />} />
  </WorkbenchSurfaceContext.Provider>
}

it('leaves desktop widths intact when the window has no space for an outward nudge', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ assistantDock: 'right', navWidth: 301, chatWidth: 486 }))
  render(<Harness />)
  act(() => layout.setAvailableWidth(1060))
  const nav = screen.getByRole('separator', { name: '调整资源区宽度' })
  const chat = screen.getByRole('separator', { name: '调整会话区宽度' })
  expect(layout.sizes).toMatchObject({ nav: 250, chat: 280 })
  fireEvent.keyDown(nav, { key: 'ArrowRight' })
  fireEvent.keyDown(chat, { key: 'ArrowLeft' })
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ navWidth: 301, chatWidth: 486 })
  expect(nav).toHaveAttribute('aria-valuemax', '250')
  expect(chat).toHaveAttribute('aria-valuemax', '280')
  act(() => layout.setAvailableWidth(1500))
  expect(layout.sizes).toMatchObject({ nav: 301, chat: 486 })
  fireEvent.keyDown(chat, { key: 'ArrowRight' })
  expect(layout.sizes.chat).toBe(470)
})

it('lets the left divider reclaim space borrowed by the right pane and resets only the chosen width', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ assistantDock: 'right', navWidth: 308, chatWidth: 476 }))
  render(<Harness />)
  act(() => layout.setAvailableWidth(1196))
  const nav = screen.getByRole('separator', { name: '调整资源区宽度' })
  const chat = screen.getByRole('separator', { name: '调整会话区宽度' })
  expect(layout.sizes).toMatchObject({ nav: 308, chat: 358 })
  fireEvent.keyDown(nav, { key: 'ArrowLeft' })
  expect(layout.sizes).toMatchObject({ nav: 292, chat: 374 })
  fireEvent.keyDown(nav, { key: 'ArrowRight' })
  expect(layout.sizes).toMatchObject({ nav: 308, chat: 358 })
  fireEvent.doubleClick(nav, { button: 0 })
  expect(layout.prefs).toMatchObject({ navWidth: 194, chatWidth: 476, assistantDock: 'right' })
  fireEvent.keyDown(chat, { key: 'Enter', keyCode: 229 })
  expect(layout.prefs.chatWidth).toBe(476)
  fireEvent.keyDown(chat, { key: 'Enter' })
  expect(layout.sizes).toMatchObject({ nav: 194, chat: 344, dock: 'right' })
})

it('ends the active drag at the last visible width when a window narrows into a drawer', () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ assistantDock: 'right', navWidth: 194 }))
  render(<Harness />)
  act(() => layout.setAvailableWidth(1400))
  const nav = screen.getByRole('separator', { name: '调整资源区宽度' })
  nav.setPointerCapture = vi.fn()
  const pointer = (name: string, x: number) => fireEvent(nav, Object.assign(
    new MouseEvent(name, { bubbles: true, button: 0, clientX: x }), { pointerId: 1, isPrimary: true }))
  pointer('pointerdown', 194)
  pointer('pointermove', 237)
  expect(layout.sizes.nav).toBe(237)
  act(() => layout.setAvailableWidth(876))
  expect(layout.sizes.drawer).toBe(true)
  pointer('pointermove', 132)
  pointer('pointerup', 132)
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).navWidth).toBe(237)
  act(() => layout.setAvailableWidth(1400))
  expect(layout.sizes.nav).toBe(237)
})

it('focuses the divider for keyboard adjustment on a click, keeping editor focus during a drag or cancellation', () => {
  const changed = vi.fn(), reset = vi.fn()
  render(<><textarea defaultValue="保留选区" />
    <WorkbenchSplitter orientation="vertical" label="会话宽度" value={414} min={280} max={640} direction={-1}
      onResizeDelta={changed} onReset={reset} /></>)
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox')
  editor.focus()
  editor.setSelectionRange(1, 3)
  const divider = screen.getByRole('separator')
  divider.setPointerCapture = vi.fn()
  const pointer = (name: string, x: number) => fireEvent(divider, Object.assign(
    new MouseEvent(name, { bubbles: true, button: 0, clientX: x }), { pointerId: 1, isPrimary: true }))
  pointer('pointerdown', 200)
  pointer('pointermove', 130)
  pointer('pointerup', 130)
  expect(changed).toHaveBeenCalledWith(70)
  expect(editor).toHaveFocus()
  expect([editor.selectionStart, editor.selectionEnd]).toEqual([1, 3])
  pointer('pointerdown', 130)
  pointer('pointercancel', 130)
  expect(editor).toHaveFocus()
  pointer('pointerdown', 130)
  pointer('pointerup', 130)
  expect(divider).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
  expect(changed).toHaveBeenLastCalledWith(16)
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
  expect(reset).toHaveBeenCalledOnce()
})

it('ignores secondary-button movement and stops resizing on lost pointer capture', () => {
  const changed = vi.fn()
  render(<WorkbenchSplitter orientation="vertical" label="资源宽度" value={230} min={180} max={440} onResizeDelta={changed} />)
  const element = screen.getByRole('separator')
  element.setPointerCapture = vi.fn()
  const pointer = (name: string, x: number, button = 0) => fireEvent(element, Object.assign(
    new MouseEvent(name, { bubbles: true, button, clientX: x }), { pointerId: 1, isPrimary: true }))
  pointer('pointerdown', 200, 2)
  pointer('pointermove', 250, 2)
  expect(changed).not.toHaveBeenCalled()
  pointer('pointerdown', 200)
  pointer('pointermove', 230)
  expect(changed).toHaveBeenCalledWith(30)
  pointer('lostpointercapture', 230)
  pointer('pointermove', 250)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(element).not.toHaveClass('is-dragging')
})

it('keeps the bottom composer open on an IME Escape and collapses on a regular Escape', () => {
  const setExpanded = vi.fn()
  render(<Harness setExpanded={setExpanded} />)
  const input = screen.getByRole('textbox', { name: '对话草稿' })
  expect(fireEvent.keyDown(input, { key: 'Escape', isComposing: true })).toBe(true)
  expect(fireEvent.keyDown(input, { key: 'Escape', keyCode: 229, isComposing: false })).toBe(true)
  expect(setExpanded).not.toHaveBeenCalled()
  expect(fireEvent.keyDown(input, { key: 'Escape', keyCode: 27 })).toBe(false)
  expect(setExpanded).toHaveBeenCalledExactlyOnceWith(false)
})

it('uses the default bottom height until explicitly adjusted and restores custom height after remount', () => {
  const first = render(<Harness />)
  const grip = screen.getByRole('button', { name: '收起对话' })
  const card = grip.parentElement!
  expect(card.style.height).toBe('')
  Object.defineProperty(card, 'offsetHeight', { value: 390 })
  Object.defineProperty(card.parentElement, 'clientHeight', { value: 800 })
  fireEvent.keyDown(grip, { key: 'ArrowUp' })
  expect(card.style.height).toBe('406px')
  first.unmount()
  render(<Harness />)
  expect(screen.getByRole('button', { name: '收起对话' }).parentElement!.style.height).toBe('406px')
  act(() => layout.resetLayout())
  expect(screen.getByRole('button', { name: '收起对话' }).parentElement!.style.height).toBe('')
})

it('resizes across the top edge without toggling on a plain click or taking the draft caret', () => {
  const setExpanded = vi.fn()
  render(<Harness setExpanded={setExpanded} />)
  const input = screen.getByRole('textbox', { name: '对话草稿' })
  input.focus()
  const edge = screen.getByTitle('拖动调整对话高度')
  const grip = screen.getByRole('button', { name: '收起对话' })
  const card = edge.parentElement!
  Object.defineProperty(card, 'offsetHeight', { value: 390 })
  Object.defineProperty(card.parentElement, 'clientHeight', { value: 800 })
  edge.setPointerCapture = grip.setPointerCapture = vi.fn()
  const pointer = (target: HTMLElement, name: string, y: number) => fireEvent(target, Object.assign(
    new MouseEvent(name, { bubbles: true, button: 0, clientY: y }), { pointerId: 1, isPrimary: true }))
  pointer(edge, 'pointerdown', 300)
  pointer(edge, 'pointerup', 300)
  expect(setExpanded).not.toHaveBeenCalled()
  pointer(edge, 'pointerdown', 300)
  pointer(edge, 'pointermove', 250)
  pointer(edge, 'pointerup', 250)
  expect(card.style.height).toBe('440px')
  expect(setExpanded).not.toHaveBeenCalledWith(false)
  pointer(grip, 'pointerdown', 250)
  pointer(grip, 'pointerup', 250)
  expect(setExpanded).toHaveBeenLastCalledWith(false)
  expect(input).toHaveFocus()
})
