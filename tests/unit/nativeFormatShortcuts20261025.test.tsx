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

it('formats a backward word selection even when focus moves into the size input and the text has no drag geometry', async () => {
  const original = source.replace('Hello', '前&amp;\r\n😃你&#x597D;！<a href="#other">保留链接</a>')
  const test = await pane(false, original)
  try {
    const rawText = '前&\n😃你好！'
    const target = { ...report, rawText, geometry: undefined, authoring: { ...report.authoring,
      record: { ...report.authoring.record, binding: { ...report.authoring.record.binding, baseline: rawText } } } }
    await test.receive({ event: 'targets', intent: 'edit', targets: [target] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    Object.defineProperty(input, 'contentEditable', { value: 'true', configurable: true })
    fireEvent.focusIn(input)
    window.getSelection()!.setBaseAndExtent(input.firstChild!, 7, input.firstChild!, 5)
    fireEvent(document, new Event('selectionchange'))
    expect(test.view.getByText('选中文字')).toBeTruthy()
    const size = test.view.getByRole('spinbutton', { name: '字号' })
    size.focus()
    fireEvent.change(size, { target: { value: '24' } })
    fireEvent.blur(size)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    const driver = new TextDriver(), cold = driver.load(driver.serialize(test.session.read().model))
    if (cold.kind !== 'text') throw new Error('Expected HTML')
    expect(cold.source).toBe(original.replace('你&#x597D;', '<span style="font-size: 24px;">你&#x597D;</span>'))
    const saved = read(test)
    expect(saved.querySelector('span')!.textContent).toBe('你好')
    expect(saved.getElementById('title')!.style.fontSize).toBe('')
    test.updateCommitted()
    await test.reload()
    const word = { ...report, handle: 'word', geometry: undefined, rawText: '你好',
      domPath: [...report.domPath, { name: 'span', index: 0 }], textStyle: { 'font-size': '24px' },
      authoring: { authorKey: 'word-key', record: { ...report.authoring.record, binding: { ...report.authoring.record.binding,
        path: [...report.authoring.record.binding.path, { tag: 'span', index: 0 }], baseline: '你好' } } } }
    await test.receive({ event: 'edit-targets', scanId: 'reloaded', targets: [word] })
    fireEvent.click(test.view.getByRole('button', { name: '加粗' }))
    await waitFor(() => expect(test.session.read().undoDepth).toBe(2))
    expect(read(test).querySelector('span')!.style.fontWeight).toBe('700')
    expect(read(test).querySelector('span')!.style.fontSize).toBe('24px')
    expect(read(test).querySelector('span span')).toBeNull()
    fireEvent.click(test.view.getByRole('button', { name: '文字颜色' }))
    fireEvent.click(test.view.getByRole('radio', { name: '红色' }))
    await waitFor(() => expect(test.session.read().undoDepth).toBe(3))
    const colored = read(test)
    expect(colored.querySelector('span')!.style.color).toBe('rgb(239, 68, 68)')
    expect(colored.querySelector('span')!.style.fontWeight).toBe('700')
    expect(colored.querySelector('p')!.style.color).toBe('')
  } finally { test.restore() }
})

it('limits an unmeasured run shortcut to that run and leaves the surrounding links alone', async () => {
  const test = await pane(false, source.replace('Hello', 'Hello<a href="#other">跳转</a>'))
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [{ ...report, geometry: undefined }] })
    const root = test.view.getByTitle('HTML 预览').closest<HTMLElement>('.html-preview-pane')!
    expect(keyboard(root, 'b')).toBe(false)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    const title = read(test).getElementById('title')!
    expect(title.style.fontWeight).toBe('')
    expect(title.firstElementChild!.textContent).toBe('Hello')
    expect(title.querySelector('span')!.style.fontWeight).toBe('700')
    expect(title.querySelector('a')!.outerHTML).toBe('<a href="#other">跳转</a>')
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
