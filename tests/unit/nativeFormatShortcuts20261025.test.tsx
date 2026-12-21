import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { pane, report } from '../helpers/htmlSelectionPane'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })

const source = '<html><body><p id="title">Hello</p><p id="other">Hello</p></body></html>'
const keyboard = (element: HTMLElement, key: string, options = {}) => fireEvent.keyDown(element, { key, ctrlKey: true, ...options })

function read(test: Awaited<ReturnType<typeof pane>>) {
  const model = test.session.read().model
  if (model.kind !== 'text') throw new Error('Expected an HTML document')
  return new DOMParser().parseFromString(model.source, 'text/html')
}

it('formats only the selected text and defers to other inputs, rich editors, IME and unrelated key combinations', async () => {
  const test = await pane(false, source)
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [report] })
    const root = test.view.getByTitle('HTML 预览').closest<HTMLElement>('.html-preview-pane')!
    const input = document.createElement('input'), rich = document.createElement('div')
    rich.setAttribute('contenteditable', 'true')
    Object.defineProperty(rich, 'isContentEditable', { value: true })
    rich.className = 'ProseMirror'
    root.append(input, rich)
    expect(keyboard(input, 'i')).toBe(true)
    expect(keyboard(rich, 'u')).toBe(true)
    expect(keyboard(root, 'b', { isComposing: true })).toBe(true)
    expect(keyboard(root, 'i', { altKey: true })).toBe(true)
    expect(test.session.read().undoDepth).toBe(0)
    expect(keyboard(root, 'b')).toBe(false)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    expect(read(test).getElementById('title')!.style.fontWeight).toBe('700')
    expect(read(test).getElementById('other')!.style.cssText).toBe('')
  } finally { test.restore() }
})

it('routes a plain editor shortcut through the selected HTML field without inserting formatting tags', async () => {
  const test = await pane(false, source)
  try {
    await test.receive({ event: 'targets', intent: 'edit', targets: [report] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    expect(keyboard(input, 'i')).toBe(false)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    const saved = read(test)
    expect(saved.getElementById('title')!.style.fontStyle).toBe('italic')
    expect(saved.getElementById('title')!.innerHTML).toBe('Hello')
    expect(saved.getElementById('other')!.style.cssText).toBe('')
    expect(input.querySelector('b,strong,i,em,u')).toBeNull()
  } finally { test.restore() }
})

it.each(['Typed latest', 'Hello', '中文'])('settles %s received during a pending text commit before formatting the accepted value and reopening', async latest => {
  let release!: () => void, entered!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  const test = await pane(false, source, async () => { entered(); await pending })
  // A committed snapshot can arrive either before or after the edit receipt.
  const unsubscribe = test.session.subscribe(event => {
    if (latest !== 'Typed latest' && event.type === 'changed' && event.snapshot.model.kind === 'text') {
      test.textDrafts.reconcile(event.snapshot.model.source)
      test.updateCommitted()
    }
  })
  try {
    await test.receive({ event: 'targets', intent: 'edit', targets: [report] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    fireEvent.input(input, { target: { textContent: 'Typed' } })
    keyboard(input, 'b')
    await started
    if (latest === '中文') fireEvent.compositionStart(input)
    fireEvent.input(input, { target: { textContent: latest === '中文' ? 'zhong' : latest } })
    await act(async () => { release() })
    if (latest === '中文') {
      expect(read(test).getElementById('title')!.outerHTML).toBe('<p id="title">Typed</p>')
      expect(input.isConnected).toBe(true)
      fireEvent.compositionEnd(input, { target: { textContent: latest } })
    }
    await waitFor(() => expect(read(test).getElementById('title')!.style.fontWeight).toBe('700'))
    const driver = new TextDriver()
    const cold = driver.load(driver.serialize(test.session.read().model))
    if (cold.kind !== 'text') throw new Error('Expected HTML')
    const parsed = new DOMParser().parseFromString(cold.source, 'text/html')
    expect(parsed.getElementById('title')!.textContent).toBe(latest)
    expect(parsed.getElementById('title')!.style.fontWeight).toBe('700')
    expect(parsed.getElementById('other')!.outerHTML).toBe('<p id="other">Hello</p>')
    expect(test.textDrafts.read()).toEqual([])
  } finally { unsubscribe(); release(); test.restore() }
}, 10_000)

it('retains input as a draft if pagination retires the selected handle before its first edit returns', async () => {
  let release!: () => void, entered!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  const test = await pane(false, source, async () => { entered(); await pending })
  try {
    await test.receive({ event: 'targets', intent: 'edit', targets: [report] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    fireEvent.input(input, { target: { textContent: 'Typed' } })
    keyboard(input, 'b')
    await started
    fireEvent.input(input, { target: { textContent: 'Typed latest' } })
    await test.receive({ event: 'page', pageIndex: 1, perPageScroll: 0 })
    await act(async () => { release() })
    expect(read(test).getElementById('title')!.outerHTML).toBe('<p id="title">Typed</p>')
    expect(read(test).getElementById('other')!.outerHTML).toBe('<p id="other">Hello</p>')
    expect(test.textDrafts.read()).toMatchObject([{ value: 'Typed latest' }])
    expect(test.requests.filter(type => type === 'html-preview.edit')).toHaveLength(1)
  } finally { release(); test.restore() }
})
