import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { pane, report } from '../helpers/htmlSelectionPane'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function selection() {
  const source = '<style>.other{rotate:25deg;scale:2}</style><p id="title">Hello</p><p class="other">Hello</p>'
  const test = await pane(false, source)
  const geometry = { ...report.geometry,
    linear: { originX: 50, originY: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    sourceOffset: { current: { x: 0, y: 0 }, widthDelta: { x: 0, y: 0 }, heightDelta: { x: 0, y: 0 } } }
  await test.receive({ event: 'targets', intent: 'select', targets: [{ ...report, geometry }] })
  const current = () => {
    const { model } = test.session.read()
    if (model.kind !== 'text') throw new Error('HTML expected')
    return model.source
  }
  return { ...test, current, source }
}

it('commits held arrows once in document pixels and restores the source with one undo', async () => {
  const { session, current, view, source, restore } = await selection()
  try {
    const pane = view.container.querySelector('.html-preview-pane')!
    fireEvent.keyDown(pane, { key: 'ArrowRight' })
    fireEvent.keyDown(pane, { key: 'ArrowRight', repeat: true })
    fireEvent.keyDown(pane, { key: 'ArrowRight', repeat: true, shiftKey: true })
    expect(current()).toBe(source)
    fireEvent.keyUp(pane, { key: 'ArrowRight' })
    await waitFor(() => expect(session.read().undoDepth).toBe(1))
    expect(current()).toContain('translate: 6px 0px')
    await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'undo', actor: 'human',
      baseRevision: 1, mutation: { type: 'undo' } })
    expect(current()).toBe(source)
  } finally { restore() }
})

it('follows the reflowed text box during resize without writing its parent displacement into the source', async () => {
  const { view, posted, session, current, restore } = await selection()
  try {
    const right = view.getByRole('button', { name: '缩放 HTML 对象 e' })
    const outline = view.getByLabelText('HTML 对象选框')
    const top = parseFloat(outline.style.top)
    Object.defineProperty(right, 'setPointerCapture', { value: vi.fn() })
    posted.mockImplementation((...args: unknown[]) => {
      if ((args[0] as { type: string }).type !== 'html-preview.authoring-preview') return
      const port = (args[2] as MessagePort[] | undefined)?.[0]
      port?.postMessage({ frame: { ...report.geometry.frame, width: 120 }, parentToInstance: [2, 0, 0, 2, 0, -12] })
    })
    fireEvent.pointerDown(right, { pointerId: 1, button: 0, clientX: 320, clientY: 110 })
    fireEvent.pointerMove(right, { pointerId: 1, clientX: 360, clientY: 110 })
    await waitFor(() => expect(parseFloat(outline.style.top)).toBeLessThan(top))
    expect(session.read().undoDepth).toBe(0)
    fireEvent.pointerUp(right, { pointerId: 1, button: 0, clientX: 380, clientY: 110 })
    await waitFor(() => expect(session.read().undoDepth).toBe(1))
    expect(current()).toContain('width: 130px')
    expect(current()).not.toContain('translate:')
  } finally { restore() }
})

it('turns a selected field twice around its own center, preserving peers and native HTML', async () => {
  const { view, current, session, restore } = await selection()
  try {
    const turn = view.getByRole('button', { name: '旋转 HTML 对象' })
    Object.defineProperty(turn, 'setPointerCapture', { value: vi.fn() })
    // The page is translated by (100,50) and the parent is scaled by 2.
    // The selected frame center in client coordinates is (220,110).
    for (let i = 1; i <= 2; i++) {
      fireEvent.pointerDown(turn, { pointerId: i, button: 0, clientX: 350, clientY: 110 })
      fireEvent.pointerUp(turn, { pointerId: i, button: 0, clientX: 220, clientY: 240, shiftKey: true })
      await waitFor(() => expect(session.read().undoDepth).toBe(i))
      expect(current()).toContain('rotate: ' + 90 * i + 'deg')
      expect(current()).not.toContain('translate:')
    }
    expect(current()).toContain('<p class="other">Hello</p>')
    expect(readHtmlAuthoringRecords(current())).toEqual({})
  } finally { restore() }
})

it('keeps the opposite edge of a resized image fixed and preserves the existing scale variable and duplicate', async () => {
  const source = '<body><img src="map.png"><img id="map" src="map.png" style="--zoom:1;scale:var(--zoom)"></body>'
  const { view, receive, session, restore } = await pane(false, source)
  try {
    await receive({ event: 'targets', intent: 'select', targets: [{ ...report, kind: 'image', handle: 'map',
      rawText: 'map.png', attributeName: 'src', domPath: [...report.domPath.slice(0, 2), { name: 'img', index: 1 }],
      authoring: { authorKey: 'map', record: { kind: 'image', overrides: {},
        binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1, attributes: { id: 'map' } }], baseline: 'map.png' } } },
      geometry: { ...report.geometry, linear: { originX: 50, originY: 10, rotation: 0, scaleX: 1, scaleY: 1 } },
    }] })
    const right = view.getByRole('button', { name: '缩放 HTML 对象 e' })
    Object.defineProperty(right, 'setPointerCapture', { value: vi.fn() })
    fireEvent.pointerDown(right, { pointerId: 2, button: 0, clientX: 320, clientY: 110 })
    fireEvent.pointerUp(right, { pointerId: 2, button: 0, clientX: 420, clientY: 110 })
    await waitFor(() => expect(session.read().undoDepth).toBe(1))
    const { model } = session.read()
    if (model.kind !== 'text') throw new Error('HTML expected')
    expect(model.source).toContain('<img src="map.png">')
    expect(model.source).toContain('scale: calc(var(--zoom) * 1.5)')
    expect(model.source).toContain('translate: 25px 0px')
  } finally { restore() }
})
