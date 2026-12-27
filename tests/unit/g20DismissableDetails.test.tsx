import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useDismissableDetails } from '../../src/renderer/ui/useDismissableDetails'

afterEach(cleanup)

function Menu() {
  const ref = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(ref)
  return <><button type="button">外面</button><details ref={ref} data-testid="menu"><summary>更多</summary><button type="button">搜索历史</button></details></>
}

it('closes a details menu on a press outside it or Escape, and keeps it open for presses inside', () => {
  render(<Menu />)
  const menu = screen.getByTestId('menu') as HTMLDetailsElement
  menu.open = true
  fireEvent.pointerDown(screen.getByRole('button', { name: '搜索历史' }))
  expect(menu.open).toBe(true)
  fireEvent.pointerDown(screen.getByRole('button', { name: '外面' }))
  expect(menu.open).toBe(false)
  menu.open = true
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(menu.open).toBe(false)
})

it('keeps focus outside for a layout menu and only consumes Escape while the menu is visible', () => {
  render(<Menu />)
  const menu = screen.getByTestId('menu') as HTMLDetailsElement
  const outside = screen.getByRole('button', { name: '外面' })
  outside.focus()
  menu.open = true
  menu.hidden = true
  expect(fireEvent.keyDown(outside, { key: 'Escape' })).toBe(true)
  menu.hidden = false
  expect(fireEvent.keyDown(outside, { key: 'Escape' })).toBe(false)
  expect(menu.open).toBe(false)
  expect(outside).toHaveFocus()
  expect(fireEvent.keyDown(outside, { key: 'Escape' })).toBe(true)
})
