// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { GlxSurface } from '../../src/renderer/glx/GlxSurface'
import { createNamedSelectionFixture } from '../helpers/g20NamedSelectionFixture'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function canvas(selected: string[], stateId: string | null = 'a', preview = false) {
  const onSelect = vi.fn(), onEdit = vi.fn(async () => {}), onOpen = vi.fn()
  const project = modelToProjectData(createNamedSelectionFixture())
  const view = render(<GlxSurface project={project} pageId="start" stateId={stateId} preview={preview}
    selected={selected} onSelect={onSelect} onEdit={onEdit} onOpen={onOpen}
    renderFile={path => <input aria-label={path} />} onError={reason => { throw Error(reason) }} />)
  const viewport = screen.getByRole('region', { name: '自由画布' })
  return { ...view, viewport, onSelect, onEdit, onOpen }
}

it('selects only visible blocks in the active GLX state and releases selection on Escape', () => {
  const { viewport, onSelect } = canvas([])
  fireEvent.keyDown(viewport, { key: 'a', ctrlKey: true })
  expect(onSelect).toHaveBeenCalledWith(['first', 'common'])
  fireEvent.keyDown(viewport, { key: 'Escape' })
  expect(onSelect).toHaveBeenLastCalledWith([])
  expect(screen.getByLabelText('second.html')).not.toBeVisible()
})

it('sends keyboard movement only to selected visible owners and keeps nested input out of frame commands', async () => {
  const { viewport, onEdit } = canvas(['first', 'second', 'common'])
  const field = screen.getByLabelText('first.html')
  for (const key of ['ArrowRight', 'Backspace', 'Delete']) fireEvent.keyDown(field, { key })
  fireEvent.keyDown(viewport, { key: 'ArrowRight', isComposing: true })
  expect(onEdit).not.toHaveBeenCalled()
  fireEvent.keyDown(viewport, { key: 'ArrowRight', shiftKey: true })
  await waitFor(() => expect(onEdit).toHaveBeenCalledWith([
    { op: 'block.move', blockId: 'first', x: 110, y: 100 },
    { op: 'block.move', blockId: 'common', x: 710, y: 100 },
  ]))
  expect(onEdit).toHaveBeenCalledTimes(1)
})

it('opens only the chosen original without editing and ignores hidden or absent selections', () => {
  const { viewport, onEdit, onOpen } = canvas(['first', 'second'])
  fireEvent.keyDown(viewport, { key: 'Enter' })
  expect(onOpen).toHaveBeenCalledWith('first.html')
  expect(onEdit).not.toHaveBeenCalled()
})

it.each([{ ids: ['second'] }, { ids: ['missing'] }, { ids: [] }])('never promotes a hidden, missing or empty selection to the page (%s)', ({ ids }) => {
  const { viewport, onEdit, onOpen } = canvas(ids)
  for (const key of ['ArrowRight', 'Delete', 'Enter']) fireEvent.keyDown(viewport, { key })
  expect(onEdit).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})

it('shows state B in playback and leaves commands inactive', () => {
  const { viewport, onEdit } = canvas(['second'], 'b', true)
  expect(screen.getByLabelText('second.html')).toBeVisible()
  expect(screen.getByLabelText('first.html')).not.toBeVisible()
  fireEvent.keyDown(viewport, { key: 'Delete' })
  expect(onEdit).not.toHaveBeenCalled()
})
