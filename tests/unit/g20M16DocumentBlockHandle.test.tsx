import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DocumentBlockHandle, DOCUMENT_BLOCK_DRAG_MIME, documentBlockDragId } from '@/renderer/document/DocumentBlockHandle'
import type { MenuCommand } from '@/renderer/editing/commands/CommandMenu'

afterEach(cleanup)
const run = vi.fn()
const commands = vi.fn((_blockId: string): MenuCommand[] => [
  { id: 'insert-paragraph', label: '下方插入正文', group: '插入', run },
  { id: 'delete', label: '删除段落', group: '段落', run },
])

it('resolves actions for the current paragraph only when the handle opens its menu', async () => {
  const user = userEvent.setup()
  const view = render(<DocumentBlockHandle blockId={null} rect={null} commands={commands} />)
  expect(screen.queryByRole('button', { name: '段落操作' })).toBeNull()
  view.rerender(<DocumentBlockHandle blockId="p" rect={{ left: 100, top: 80, height: 25 }} commands={commands} />)
  expect(screen.queryByRole('button', { name: '插入段落' })).toBeNull()
  expect(commands).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '段落操作' }))
  expect(commands).toHaveBeenCalledWith('p')
  expect(within(screen.getByRole('menu', { name: '段落操作' })).getAllByRole('menuitem')).toHaveLength(2)
  fireEvent.click(screen.getByRole('menuitem', { name: '下方插入正文' }))
  expect(run).toHaveBeenCalledOnce()
  commands.mockClear()
  view.rerender(<DocumentBlockHandle blockId="next" rect={{ left: 120, top: 140, height: 25 }} commands={commands} />)
  const handle = screen.getByRole('button', { name: '段落操作' })
  expect(handle.parentElement?.style.top).toBe('140px')
  expect(commands).not.toHaveBeenCalled()
  handle.focus()
  await user.keyboard('{Enter}')
  expect(commands).toHaveBeenCalledWith('next')
  expect(within(screen.getByRole('menu', { name: '段落操作' })).getAllByRole('menuitem')).toHaveLength(2)
})

it('exports a narrow drag identity and honors disabled state', () => {
  const setData = vi.fn(), onDragStart = vi.fn()
  const view = render(<DocumentBlockHandle blockId="p" rect={{ left: 100, top: 80, height: 25 }} commands={commands} onDragStart={onDragStart} />)
  fireEvent.dragStart(screen.getByRole('button', { name: '段落操作' }), { dataTransfer: { setData, effectAllowed: '' } })
  expect(setData).toHaveBeenCalledWith(DOCUMENT_BLOCK_DRAG_MIME, 'p')
  expect(onDragStart).toHaveBeenCalledWith('p')
  expect(documentBlockDragId({ getData: () => 'p' })).toBe('p')
  view.rerender(<DocumentBlockHandle blockId="p" rect={{ left: 100, top: 80, height: 25 }} commands={commands} disabledReason="只读" />)
  expect(screen.getByRole('button', { name: '段落操作' }).getAttribute('draggable')).toBe('false')
})
