// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'
import { page } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('chooses a surviving page after removing the active one and keeps selection valid through undo and redo', async () => {
  const h = await mountGlxWorkspace()
  const selection = () => h.ref.current!.glxSelection!()
  await act(async () => { await h.human([{ op: 'page.add', page: page('notes', '讲义') }]) })
  const before = h.snapshot()
  expect(selection()).toEqual({ pageId: 'start', blockIds: [] })
  await act(async () => { await h.change([{ op: 'page.remove', pageId: 'start' }]) })
  expect(selection()).toEqual({ pageId: 'notes', blockIds: [] })
  expect(screen.getByTitle('讲义')).toHaveAttribute('aria-current', 'page')
  expect(h.owner.read().undoDepth).toBe(2)
  fireEvent.click(screen.getByTitle('撤销'))
  await waitFor(() => expect(h.snapshot().deck).toEqual(before.deck))
  expect(before.deck.pages.map(p => p.id)).toContain(selection()?.pageId)
  fireEvent.click(screen.getByTitle('重做'))
  await waitFor(() => expect(h.snapshot().deck.pages.map(p => p.id)).toEqual(['notes']))
  expect(selection()).toEqual({ pageId: 'notes', blockIds: [] })
})
