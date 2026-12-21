// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BufferedInput } from '../../src/renderer/ui/properties/PropertyControls'

afterEach(cleanup)

it('keeps composition active after blur and commits only the final IME value', async () => {
  const write = vi.fn()
  render(<BufferedInput label="名称" value="甲" onCommit={write} />)
  const field = screen.getByRole('textbox')
  fireEvent.focus(field)
  fireEvent.compositionStart(field)
  fireEvent.change(field, { target: { value: '甲bing' } })
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.blur(field)
  expect(write).not.toHaveBeenCalled()
  await act(async () => { fireEvent.compositionEnd(field, { data: '丙', target: { value: '甲丙' } }) })
  expect(write).toHaveBeenCalledExactlyOnceWith('甲丙')
})

it('keeps the default trimming and Enter shortcut for ordinary properties', () => {
  const commit = vi.fn()
  render(<BufferedInput label="名称" value="原名" onCommit={commit} />)
  const field = screen.getByRole('textbox')
  fireEvent.change(field, { target: { value: ' 新名 ' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(commit).toHaveBeenCalledExactlyOnceWith('新名')
})
