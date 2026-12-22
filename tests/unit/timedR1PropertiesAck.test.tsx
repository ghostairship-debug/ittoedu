// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxInspector, type GlxInspectorProps } from '../../src/renderer/glx/GlxInspector'

afterEach(cleanup)

function inspector() {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '选区确认', files: {
    'index.html': Buffer.from('<p>首页</p>'), 'card.html': Buffer.from('<p>共享原件</p>'),
  } })))
  session.edit({ operationId: 'initial', expectedRevision: 0, operations: ['first', 'second'].map((id, i) => ({
    op: 'block.place', block: { id, path: 'card.html', pageId: 'start', shared: true,
      frame: { x: 30 + 500 * i, y: 40, w: 300, h: 150, z: i + 1 } },
  })) })
  const onError = vi.fn()
  let settle!: (error?: Error) => void
  const onEdit = vi.fn<GlxInspectorProps['onEdit']>(async operations => {
    const expectedRevision = session.revision
    await new Promise<void>((resolve, reject) => { settle = error => error ? reject(error) : resolve() })
    session.edit({ expectedRevision, operationId: 'resize-' + expectedRevision, operations })
  })
  const show = (id: string) => <GlxInspector project={session.snapshot()} selected={[id]} pageId="start" onEdit={onEdit}
    onError={onError} onSelect={vi.fn()} onOpen={vi.fn()} onCamera={vi.fn()} onState={vi.fn()} />
  const view = render(show('first'))
  const select = (id: string) => view.rerender(show(id))
  const width = () => screen.getByRole('spinbutton', { name: '对象宽' })
  const apply = () => fireEvent.click(screen.getByRole('button', { name: '应用位置和尺寸' }))
  return { session, onEdit, onError, select, width, apply, settle: (error?: Error) => act(async () => settle(error)) }
}

it('waits for acknowledgement and resizes only the captured block after selection changes', async () => {
  const h = inspector()
  const before = h.session.snapshot(), depth = h.session.undoDepth
  fireEvent.change(h.width(), { target: { value: '410' } })
  h.apply()
  expect(h.width()).toBeDisabled()
  h.apply()
  expect(h.onEdit).toHaveBeenCalledExactlyOnceWith([{ op: 'block.resize', blockId: 'first', w: 410, h: 150 }])
  expect(h.session.undoDepth).toBe(depth)
  h.select('second')
  expect(h.width()).toHaveDisplayValue('300')
  await h.settle()
  expect(h.onError).not.toHaveBeenCalled()
  expect(h.width()).toBeEnabled()
  expect(h.session.snapshot().canvas.blocks.map(block => [block.id, block.frame.w])).toEqual([['first', 410], ['second', 300]])
  expect(h.session.undoDepth).toBe(depth + 1)
  h.session.undo()
  expect(h.session.snapshot()).toEqual(before)
})

it('retains rejected dimensions for correction, then commits position and size together once', async () => {
  const h = inspector()
  const depth = h.session.undoDepth
  fireEvent.change(h.width(), { target: { value: '410' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: '对象X' }), { target: { value: '50' } })
  h.apply()
  await h.settle(new Error('写入被拒绝'))
  expect(h.onError).toHaveBeenCalledWith('写入被拒绝')
  expect(h.width()).toHaveDisplayValue('410')
  expect(h.session.undoDepth).toBe(depth)
  fireEvent.change(h.width(), { target: { value: '411' } })
  h.apply()
  await h.settle()
  expect(h.session.snapshot().canvas.blocks[0]?.frame).toMatchObject({ x: 50, w: 411, y: 40, h: 150 })
  expect(h.session.undoDepth).toBe(depth + 1)
})
