// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { GlxWorkspace } from '../../src/renderer/glx/GlxWorkspace'
import * as inline from '../../src/renderer/glx/useGlxInline'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentHostEvent, DocumentSnapshot } from '../../src/shared/workbench/document'
import { glxObservationFixture } from '../helpers/glxObservationFixture'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function historyWorkspace(drafts: DocumentSnapshot[]) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('desktopAPI', { glx: async () => 'about:blank' })
  let snapshot = drafts[0]
  let emit: (event: DocumentHostEvent) => void
  const api: Partial<DocumentHostAPI> = {
    read: async () => snapshot, subscribe(listener) { emit = listener; return () => {} },
    async dispatch({ operationId, documentId }) {
      const beforeRevision = snapshot.revision
      snapshot = drafts[beforeRevision + 1]
      emit({ type: 'changed', snapshot, operationId })
      return { status: 'applied', operationId, documentId, beforeRevision, revision: snapshot.revision, persistence: 'recoverable' }
    },
  }
  const ref = createRef<LessonDocumentEditorHandle>()
  const { container } = render(<GlxWorkspace ref={ref} active documentId={snapshot.documentId}
    api={api as DocumentHostAPI} onDirtyChange={() => {}} />)
  const undo = await screen.findByTitle('撤销')
  return { container, ref, undo }
}

it('keeps the assistant page references aligned with the rail when undo removes selected pages', async () => {
  const { container, ref, undo } = await historyWorkspace([['a', 'b', 'c', 'd'], ['a', 'b', 'd'], ['a', 'b']].map((ids, revision) => ({
    ...glxObservationFixture('讲义', ids).snapshot, revision, undoDepth: 2 - revision,
  })))
  const rail = (id: string) => container.querySelector<HTMLButtonElement>(`.glx-rail-page[data-page-id="${id}"]`)!
  fireEvent.click(rail('b'))
  fireEvent.click(rail('d'), { shiftKey: true })
  expect(ref.current?.glxSelectedPages?.()).toEqual(['b', 'c', 'd'])
  await act(async () => { fireEvent.click(undo) })
  expect(rail('c')).toBeNull()
  expect(ref.current?.glxSelectedPages?.()).toEqual(['b', 'd'])
  await act(async () => { fireEvent.click(undo) })
  expect(rail('a')).toHaveAttribute('aria-current', 'page')
  expect(rail('b')).toHaveAttribute('aria-pressed', 'false')
  expect(ref.current?.glxSelectedPages?.()).toEqual([])
})

it('stops referencing and copying a layer when undo removes it from the current scene', async () => {
  const { container, ref, undo } = await historyWorkspace([true, false].map((visible, revision) => ({
    ...glxObservationFixture('分步', ['start'], project => {
      project.files['card.html'] = '<h1>第二步</h1>'
      project.canvas.blocks.push({ id: 'card', path: 'card.html', pageId: 'start', shared: true,
        frame: { x: 0, y: 0, w: 100, h: 50, z: 1 } })
      project.canvas.states.push({ id: 'step', pageId: 'start', name: '开场', initial: true, visibleBlockIds: visible ? ['card'] : [] })
    }).snapshot, revision, undoDepth: 1 - revision,
  })))
  const layer = () => container.querySelector<HTMLButtonElement>('[data-layer-id="card"] button')!
  const copy = () => {
    const setData = vi.fn()
    fireEvent.copy(container.querySelector('.glx-surface-viewport')!, { clipboardData: { setData } })
    return setData
  }
  fireEvent.click(layer())
  expect(ref.current?.glxSelection?.()?.blockIds).toEqual(['card'])
  expect(copy()).toHaveBeenCalled()
  await act(async () => { fireEvent.click(undo) })
  expect(layer()).toBeDisabled()
  expect(ref.current?.glxSelection?.()?.blockIds).toEqual([])
  expect(copy()).not.toHaveBeenCalled()
})

it.each([
  { order: 'event first', fallback: false, newer: false },
  { order: 'reply first', fallback: true, newer: false },
  { order: 'newer event', fallback: false, newer: true },
  { order: 'newer read', fallback: true, newer: true },
])('GLX history applies the latest model and keeps only the matching selection ($order)', async ({ fallback, newer }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('desktopAPI', { glx: async () => 'about:blank' })
  const scroll = Element.prototype.scrollIntoView
  if (!scroll) Element.prototype.scrollIntoView = vi.fn()
  const model = createGlxModel({ title: '画展', files: {
    'index.html': Buffer.from('<h1>首页</h1>'), 'card.html': Buffer.from('<button>选票</button>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [], blocks: [
      { id: 'card', pageId: 'start', path: 'card.html', frame: { x: 10, y: 20, w: 100, h: 50, z: 1 } },
    ] })),
  } })
  let snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'one', revision: 1, sequence: 1, model,
    binding: { kind: 'untitled', suggestedName: '画展.glx' }, dirty: true, saving: false,
    recoverable: true, undoDepth: 1, redoDepth: 0 }
  const head = () => {
    const { model, ...facts } = snapshot
    return { ...facts, sequence: snapshot.sequence!, kind: model.kind }
  }
  let emit: (event: DocumentHostEvent) => void
  function advance(revision: number, operationId: string, text: string) {
    const assets = { 'index.html': Buffer.from(text) }
    snapshot = { ...snapshot, revision, sequence: revision, undoDepth: revision === 2 ? 0 : 1, redoDepth: revision === 2 ? 1 : 0,
      model: { ...model, resources: { ...model.resources, assets: { ...model.resources.assets, ...assets } } } }
    if (!fallback) emit({ type: 'updated', operationId, baseRevision: revision - 1,
      baseSequence: revision - 1, head: head(), model: { kind: 'source', documentKind: 'text', edits: [], resources: { assets, components: {} } } })
  }
  const read = vi.fn(async () => snapshot)
  const api: Partial<DocumentHostAPI> = {
    read, readHead: async () => head(), subscribe(listener) { emit = listener; return () => {} },
    async dispatch({ operationId }) {
      advance(2, operationId, '<h1>撤销后</h1>')
      if (newer) advance(3, 'later', '<h1>新修改</h1>')
      return { status: 'applied', operationId, documentId: 'doc', beforeRevision: 1, revision: 2, persistence: 'recoverable' }
    },
  }
  const hit = vi.spyOn(inline, 'useGlxInline')
  const ref = createRef<LessonDocumentEditorHandle>()
  try {
    render(<GlxWorkspace ref={ref} active documentId="doc" api={api as DocumentHostAPI} onDirtyChange={() => {}} />)
    const undo = await screen.findByTitle('撤销')
    act(() => hit.mock.calls.at(-1)![0].onHit!({ path: 'card.html', blockId: 'card', revision: 1, hit: {
      type: 'glx.edit.hit', request: 1, path: [], box: [], display: 'block', translate: '', inverse: [1, 0, 0, 1],
      rect: { x: 0, y: 0, width: 100, height: 50 },
    } }))
    expect(ref.current?.glxSelection?.()?.blockIds).toEqual(['card'])
    read.mockClear()
    await act(async () => { fireEvent.click(undo) })
    expect(ref.current?.glxProject?.()?.files['index.html']).toBe(newer ? '<h1>新修改</h1>' : '<h1>撤销后</h1>')
    expect(ref.current?.glxSelection?.()?.blockIds).toEqual(newer ? [] : ['card'])
    expect(read).toHaveBeenCalledTimes(fallback ? 1 : 0)
  } finally {
    if (!scroll) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  }
})
