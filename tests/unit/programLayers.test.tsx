// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxInspector } from '../../src/renderer/glx/GlxInspector'

afterEach(cleanup)

const button = (name: string) => screen.getByRole('button', { name })

function openLayers() {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '降雨', files: {
    'index.html': Buffer.from('<h1>一场雨去了哪里</h1>'),
    'web/rain.html': Buffer.from('<button>蒸发</button>'), 'notes.txt': Buffer.from('备注'),
  } })))
  session.edit({ operationId: 'setup', expectedRevision: 0, operations: [
    { op: 'block.place', block: { id: 'first', pageId: 'start', path: 'web/rain.html', frame: { x: 10, y: 15, w: 300, h: 200, z: 1 } } },
    { op: 'block.place', block: { id: 'second', pageId: 'start', path: 'web/rain.html', frame: { x: 320, y: 70, w: 280, h: 190, z: 3 } } },
    { op: 'block.place', block: { id: 'note', pageId: 'start', path: 'notes.txt', frame: { x: 20, y: 25, w: 110, h: 40, z: 2 } } },
    { op: 'camera.add', camera: { id: 'zoom', blockId: 'second', pageId: 'start', name: '放大实验' } },
    { op: 'state.add', state: { id: 'initial', pageId: 'start', name: '只看文字', visibleBlockIds: ['note'] } },
  ] })
  const onOpen = vi.fn(), onError = vi.fn()
  function Inspector() {
    const [selection, select] = useState<string[]>([])
    const [cameraId, onCamera] = useState<string>()
    const [stateId, onState] = useState<string>()
    const [revision, setRevision] = useState(session.revision)
    return <GlxInspector project={session.snapshot()} pageId="start" selected={selection} onSelect={select}
      onOpen={onOpen} onError={onError} cameraId={cameraId} onCamera={onCamera} stateId={stateId} onState={onState}
      onEdit={async operations => {
        setRevision(session.edit({ operationId: 'layer-' + revision, expectedRevision: revision, operations }).revision)
      }} />
  }
  render(<Inspector />)
  return { session, onOpen, onError }
}

it('shows saved positions in layer order and opens the exact original without requiring a hit from the live page', () => {
  const { session, onOpen } = openLayers()
  fireEvent.click(button('1 · rain.html'))
  expect(screen.getByLabelText('对象X')).toHaveDisplayValue('320')
  expect(screen.getByLabelText('对象Y')).toHaveDisplayValue('70')
  expect(screen.getByLabelText('工程原件')).toHaveValue('web/rain.html')
  fireEvent.doubleClick(button('1 · rain.html'))
  expect(onOpen).toHaveBeenCalledWith('web/rain.html')
  fireEvent.click(button('3 · rain.html'))
  expect(screen.getByLabelText('对象X')).toHaveDisplayValue('10')
  expect(button('1 · rain.html')).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(button('2 · notes.txt'))
  fireEvent.click(button('打开原件'))
  expect(onOpen).toHaveBeenLastCalledWith('notes.txt')
  expect(session.undoDepth).toBe(1)
})

it('applies a move and resize to one shared reference without changing the other or the note', async () => {
  const { session, onError } = openLayers()
  const before = session.snapshot()
  fireEvent.click(button('1 · rain.html'))
  fireEvent.change(screen.getByLabelText('对象X'), { target: { value: '360' } })
  fireEvent.change(screen.getByLabelText('对象宽'), { target: { value: '310' } })
  fireEvent.click(button('应用位置和尺寸'))
  await waitFor(() => expect(session.undoDepth).toBe(2))
  expect(onError).not.toHaveBeenCalled()
  const next = session.snapshot()
  expect(next.canvas.blocks.find(b => b.id === 'second')?.frame).toEqual({ x: 360, y: 70, w: 310, h: 190, z: 3 })
  expect(next.canvas.blocks.filter(b => b.id !== 'second')).toEqual(before.canvas.blocks.filter(b => b.id !== 'second'))
  expect(next.files).toEqual(before.files)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(before)
})

it('does not address a hidden layer or its followed camera until the user shows it again', () => {
  const { session } = openLayers()
  fireEvent.click(button('1 · rain.html'))
  fireEvent.click(button('放大实验'))
  expect(button('放大实验')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(button('只看文字'))
  expect(button('1 · rain.html')).toBeDisabled()
  expect(button('3 · rain.html')).toBeDisabled()
  expect(button('2 · notes.txt')).toBeEnabled()
  expect(button('放大实验')).toBeDisabled()
  expect(screen.queryByLabelText('对象X')).toBeNull()
  fireEvent.click(button('显示全部'))
  expect(button('放大实验')).toBeEnabled()
  expect(button('1 · rain.html')).toBeEnabled()
  expect(session.undoDepth).toBe(1)
})
