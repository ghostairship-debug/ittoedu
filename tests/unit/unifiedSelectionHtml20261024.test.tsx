import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { pane, report } from '../helpers/htmlSelectionPane'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { applyProgramRouteEdit, inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { mountHtmlPreviewAgent } from '../../src/shared/html/preview/htmlPreviewAgent'
import { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { installHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { createNestedDomAuthoring } from '../../src/shared/html/preview/nestedAuthoringDom'
import { createAuthoringFrameGeometry } from '../../src/shared/html/preview/authoringFrame'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { ElementTextCardLayer } from '../../src/renderer/workbench/elementCards/ElementTextCards'
import { htmlFieldCard } from '../../src/renderer/documentFiles/html/HtmlTargetAiButton'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })

it('shares an HTML pin and text card without requesting another measurement on each reply', async () => {
  const source = '<html><body><p id="title">Hello</p></body></html>'
  const test = await pane(false, source)
  const from = source.indexOf('Hello')
  const target = { ...report.authoring, kind: 'html-author-field' as const, field: 'text' as const, source: { from, to: from + 5 } }
  const requests = () => test.posted.mock.calls.map(([message]) => message).filter(message => message.type === 'html-preview.card-targets')
  const layer = render(<ElementTextCardLayer />)
  try {
    act(() => workbenchSelection.setPinned([{ documentId: 'doc', epoch: 'epoch', revision: 0, selection: [target], writable: [] }]))
    expect(requests()).toMatchObject([{ authorKeys: ['title-key'] }])
    act(() => { elementCards.openText({ documentId: 'doc', anchor: { left: 0, top: 0 }, ...htmlFieldCard(test.session.read(), target) }) })
    expect(requests()).toHaveLength(2)
    expect(requests()[1].sourceText).toMatchObject({ key: 'title-key', record: { binding: { baseline: 'Hello' } } })
    for (let i = 0; i < 4; i++) await test.receive({ event: 'card-targets', targets: [report] })
    expect(test.view.container.querySelector('.native-selection-context__pinned')).toBeTruthy()
    expect(test.view.getByRole('dialog', { name: /AI 修改/ })).toBeVisible()
    expect(requests()).toHaveLength(2)
    layer.unmount()
    expect(requests()).toHaveLength(2)
    act(() => workbenchSelection.setPinned([]))
    expect(requests().at(-1).authorKeys).toEqual([])
  } finally {
    act(() => { elementCards.forgetDocument('doc'); workbenchSelection.setPinned([]) })
    test.restore()
  }
})

it('publishes the selected HTML image field, including its exact source among duplicate URLs', async () => {
  const source = '<html><body><img src="old.png"><img src="old.png"></body></html>'
  const test = await pane(false, source)
  const from = source.lastIndexOf('old.png')
  const image = { ...report, kind: 'image', handle: 'picture', rawText: 'old.png', attributeName: 'src',
    domPath: [...report.domPath.slice(0, 2), { name: 'img', index: 1 }],
    authoring: { authorKey: 'picture', record: { kind: 'image', binding: { kind: 'dom',
      path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1 }], baseline: 'old.png' }, overrides: {} } } }
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [image] })
    await waitFor(() => expect(workbenchSelection.getManual('doc')?.targets).toMatchObject([{
      kind: 'html-author-field', field: 'src', authorKey: 'picture', source: { from, to: from + 7, quote: '"' },
    }]))
  } finally { test.restore() }
})

it('retains a structure element while its caption locates the frame until the next canvas hit', async () => {
  const source = '<html><body><button data-mode="day">Hello</button></body></html>'
  const test = await pane(false, source)
  const caption = { ...report, domPath: [...report.domPath.slice(0, 2), { name: 'button', index: 0 }],
    authoring: { ...report.authoring, record: { ...report.authoring.record, binding: { ...report.authoring.record.binding,
      path: [{ tag: 'body', index: 1 }, { tag: 'button', index: 0, attributes: { 'data-mode': 'day' } }] } } } }
  try {
    const publish = test.locateElement(source.indexOf('<button'), source.indexOf('</body>'))
    expect(test.posted).toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.select-source', kind: null }), '*')
    await test.receive({ event: 'targets', targets: [caption] })
    await test.receive({ event: 'targets', intent: 'observe', targets: [caption] })
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
    expect(publish).not.toHaveBeenCalled()
    expect(workbenchSelection.getManual('doc')).toBeNull()
    await test.receive({ event: 'targets', intent: 'select', targets: [caption] })
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ source: expect.objectContaining({ kind: 'text' }) }))
    await test.receive({ event: 'targets', intent: 'edit', targets: [caption] })
    expect(test.view.getByRole('textbox', { name: '编辑此处文字' })).toBeTruthy()
  } finally { test.restore() }
})

it.each(['restore', 'new click', 'ambiguous'])('reconciles the live generated field after an external source edit (%s)', async scenario => {
  const source = '<button data-gate="east"></button><button data-gate="west"></button><script>const east = 20</script>'
  const test = await pane(false, source)
  const caption = (gate: string, handle: string) => ({ ...report, handle, scriptCreated: true,
    authoring: { authorKey: handle + '-key', record: { ...report.authoring.record, binding: { ...report.authoring.record.binding,
      path: [{ tag: 'button', index: 0, attributes: { 'data-gate': gate } }, { tag: 'strong', index: 0 }] } } } })
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [caption('east', 'original')] })
    await test.receive({ event: 'targets', intent: 'select', targets: [caption('west', 'latest')] })
    expect(workbenchSelection.getManual('doc')?.targets).toMatchObject([{ authorKey: 'latest-key' }])
    await test.session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'external', baseRevision: 0, actor: 'agent',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: source.replace('20', '19') } } })
    test.updateCommitted()
    expect(workbenchSelection.getManual('doc')).toBeNull()
    await test.reload()
    const east = caption('east', 'other'), west = caption('west', 'reloaded')
    await test.receive({ event: 'edit-targets', scanId: 'scan', targets: [east] })
    expect(test.view.queryByLabelText('HTML 对象选框')).toBeNull()
    if (scenario === 'new click') await test.receive({ event: 'targets', intent: 'select', targets: [east] })
    await test.receive({ event: 'edit-targets', scanId: 'scan', targets: scenario === 'ambiguous'
      ? [west, caption('west', 'duplicate')] : [west] })
    if (scenario === 'ambiguous') {
      expect(workbenchSelection.getManual('doc')).toBeNull()
      expect(test.view.queryByLabelText('HTML 对象选框')).toBeNull()
    } else {
      expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
      expect(workbenchSelection.getManual('doc')).toMatchObject({ revision: 1,
        targets: [{ authorKey: scenario === 'new click' ? 'other-key' : 'reloaded-key' }] })
    }
  } finally { test.restore() }
})

it('selects without input, edits only on explicit edit intent and Escape retains its frame and target', async () => {
  const test = await pane()
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [{ ...report, geometry: undefined }] })
    expect(test.view.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
    expect(test.view.getByRole('toolbar', { name: 'HTML 对象快捷工具条' })).toBeTruthy()
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
    expect(test.view.queryByLabelText('缩放 HTML 对象 se')).toBeNull()
    expect(test.posted.mock.calls.map(call => call[0]).at(-1)).toMatchObject({ type: 'html-preview.selection', handle: 'title', editing: false })
    await test.receive({ event: 'targets', intent: 'edit', targets: [{ ...report, geometry: undefined }] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    expect(test.posted.mock.calls.map(call => call[0]).at(-1)).toMatchObject({ type: 'html-preview.selection', handle: 'title', editing: true })
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    expect(test.view.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
    expect(test.posted.mock.calls.map(call => call[0]).at(-1)).toMatchObject({ type: 'html-preview.selection', handle: 'title', editing: false })
    expect(test.session.read().undoDepth).toBe(0)
  } finally { test.restore() }
})

it('edits the same page title from a click and the page panel alongside an independent theme cycle', async () => {
  const source = `<p id="title"></p><script>
    const pages = [{id:"a", title:"Hello"}, {id:"b", title:"Finish"}]
    let pos = 0
    function draw() { document.getElementById("title").textContent = pages[pos].title }
    function advance() { pos = (pos + 1) % pages.length; draw() }
    const themes = [{name:"Hello", color:"gray"}, {name:"Night", color:"black"}]
    let theme = 0
    function paint() { document.body.style.color = themes[theme].color }
    function switchTheme() { theme = (theme + 1) % themes.length; paint() }
    draw(); paint()
  </script>`
  const page = inspectProgramRoutes(source)!.pages[0]
  expect(page.id).toBe('a')
  const updated = source.replace('title:"Hello"', 'title:"Welcome"')
  expect(applyProgramRouteEdit(source, { kind: 'field', id: page.id, key: 'title', value: 'Welcome' })).toBe(updated)
  const test = await pane(false, source)
  try {
    Object.assign(window.desktopAPI, { documents: { dispatch: test.session.execute.bind(test.session) } })
    await test.receive({ event: 'targets', intent: 'edit', targets: [{ ...report, scriptCreated: true }] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    input.textContent = 'Welcome'
    fireEvent.input(input)
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    expect(test.session.read().model).toMatchObject({ source: updated })
  } finally { test.restore() }
})

it('retains unresolved dynamic input while keeping the program data unchanged', async () => {
  const source = '<p id="title"></p><script>const names = ["小米"]; title.textContent = names[0]</script>'
  const test = await pane(false, source)
  const generated = { ...report, rawText: '小米', scriptCreated: true, authoring: { ...report.authoring,
    record: { ...report.authoring.record, binding: { ...report.authoring.record.binding, baseline: '小米' } } } }
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [generated] })
    expect(test.view.queryByText(/需定位源码/)).toBeNull()
    await test.receive({ event: 'targets', intent: 'edit', targets: [generated] })
    const bar = test.view.getByRole('toolbar', { name: 'HTML 对象快捷工具条' })
    expect(bar).toHaveTextContent('需定位源码。未能确认位置时，输入会保留为草稿。')
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    input.textContent = '小满'
    fireEvent.input(input)
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    await waitFor(() => expect(test.view.getByText(/这处文字尚未应用/)).toBeTruthy())
    expect(input.textContent).toBe('小满')
    expect(test.session.read().undoDepth).toBe(0)
    const saved = test.session.read().model
    if (saved.kind !== 'text') throw new Error('text')
    expect(saved.source).toContain('const names = ["小米"]')
    expect(readHtmlAuthoringRecords(saved.source)).toEqual({})
  } finally { test.restore() }
})

it('uses the shared HTML quick bar and opens AI on the current text after pending input is committed', async () => {
  const test = await pane()
  const unregister = workbenchSelection.register('doc', async () => test.session.read())
  const opened = vi.spyOn(elementCards, 'openText').mockReturnValue('html-entry-ai')
  try {
    await test.receive({ event: 'targets', intent: 'edit', targets: [report] })
    const toolbar = test.view.getByRole('toolbar', { name: 'HTML 对象快捷工具条' })
    expect(toolbar.closest('[data-selection-quick-bar]')).toBeTruthy()
    expect(test.view.getByRole('button', { name: '加粗' })).toBeTruthy()
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    input.textContent = 'Current human text'
    fireEvent.input(input)
    fireEvent.click(test.view.getByRole('button', { name: 'AI 修改' }))
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    expect(opened.mock.calls[0]![0]).toMatchObject({ documentId: 'doc', content: 'Current human text',
      target: { kind: 'html-author-field', authorKey: 'title-key', field: 'text' } })
    expect(test.session.read().undoDepth).toBe(1)
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
  } finally { unregister(); test.restore() }
})

it('formats an independent HTML text box and retains its selected handle when committed props arrive after the style ACK', async () => {
  const test = await pane(true)
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [report] })
    const size = test.view.getByRole('spinbutton', { name: '字号' })
    size.focus()
    fireEvent.change(size, { target: { value: '3' } })
    expect(size).toHaveValue(3)
    fireEvent.change(size, { target: { value: '32' } })
    expect(test.session.read().undoDepth).toBe(0)
    fireEvent.keyDown(size, { key: 'Enter' })
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    const saved = test.session.read()
    if (saved.model.kind !== 'text') throw new Error('text')
    expect(new DOMParser().parseFromString(saved.model.source, 'text/html').querySelector('p')!.style.fontSize).toBe('32px')
    await act(async () => { test.updateCommitted() })
    expect(test.view.getByRole('button', { name: '编辑文字' })).toBeTruthy()
    fireEvent.click(test.view.getByRole('button', { name: '编辑文字' }))
    await waitFor(() => expect(test.view.getByRole('textbox', { name: '编辑此处文字' })).toBeTruthy())
    expect(test.view.queryByText(/需定位源码/)).toBeNull()
    expect(test.session.read().undoDepth).toBe(1)
  } finally { test.restore() }
})

it('moves the exact independent geometry through body pointer phases and commits once at the final point', async () => {
  const test = await pane()
  const gesture = (phase: string, x: number, y: number) => test.receive({ event: 'gesture', phase, handle: 'title', pointerId: 1, x, y, shift: false, alt: false })
  try {
    await test.receive({ event: 'targets', intent: 'select', targets: [report] })
    await gesture('start', 20, 40); await gesture('update', 22, 40); await gesture('end', 22, 40)
    expect(test.session.read().undoDepth).toBe(0)
    await gesture('start', 20, 40); await gesture('update', 40, 50); await gesture('end', 60, 60)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    expect(test.requests.filter(type => type === 'html-preview.edit')).toHaveLength(1)
    const saved = test.session.read().model
    if (saved.kind !== 'text') throw new Error('text')
    expect(new DOMParser().parseFromString(saved.source, 'text/html').querySelector('p')!.style.translate).toBe('20px 10px')
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
    expect(test.view.getAllByRole('toolbar', { name: 'HTML 对象快捷工具条' })).toHaveLength(1)
    await gesture('start', 60, 60); await gesture('update', 90, 90); await gesture('cancel', 100, 100)
    expect(test.session.read().undoDepth).toBe(1)
  } finally { test.restore() }
})

it('keeps a changed text target selected and immediately permits its own geometry without moving another owner', async () => {
  const test = await pane()
  try {
    await test.receive({ event: 'targets', intent: 'edit', targets: [report] })
    const input = test.view.getByRole('textbox', { name: '编辑此处文字' })
    input.textContent = 'Changed'
    fireEvent.input(input)
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    await waitFor(() => expect(test.session.read().undoDepth).toBe(1))
    expect(test.view.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
    expect(test.view.getByLabelText('HTML 对象选框')).toBeTruthy()
    const gesture = (phase: string, x: number, y: number) => test.receive({ event: 'gesture', phase, handle: 'title', pointerId: 1, x, y, shift: false, alt: false })
    await gesture('start', 20, 40); await gesture('end', 40, 60)
    await waitFor(() => expect(test.session.read().undoDepth).toBe(2))
    const saved = test.session.read().model
    if (saved.kind !== 'text') throw new Error('text')
    expect(saved.source).toContain('Changed')
    const native = new DOMParser().parseFromString(saved.source, 'text/html').querySelector('p')!
    expect(native.textContent).toBe('Changed')
    expect(native.style.translate).toBe('10px 10px')
    expect(readHtmlAuthoringRecords(saved.source)).toEqual({})
    expect(test.requests.filter(type => type === 'html-preview.edit')).toHaveLength(2)
  } finally { test.restore() }
})

it('maps nested author selection and the whole pointer lifecycle with the same affine frame facts', () => {
  const frame = document.createElement('iframe'); document.body.append(frame)
  const facts = createAuthoringFrameGeometry()
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, document, undefined, false, undefined,
    () => ({ ...facts, frameMatrix: () => [0, .5, -.5, 0, 100, 20] as [number, number, number, number, number, number] }))
  const observed: unknown[] = []; bridge.onTargets(event => observed.push(event))
  const receive = (body: object) => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
    data: { protocol: 'cw-html-frame-authoring', ...body } }))
  try {
    receive({ type: 'targets', event: 'targets', intent: 'edit', targets: [report] })
    receive({ type: 'gesture', handle: 'title', phase: 'start', pointerId: 9, x: 10, y: 20, shift: false, alt: true })
    receive({ type: 'gesture', handle: 'title', phase: 'end', pointerId: 9, x: 30, y: 40, shift: true, alt: false })
    expect(observed).toMatchObject([
      { event: 'targets', intent: 'edit', targets: [{ geometry: { parentToInstance: [0, 1, -1, 0, 100, 20] } }] },
      { event: 'gesture', phase: 'start', pointerId: 9, x: 90, y: 25, alt: true },
      { event: 'gesture', phase: 'end', pointerId: 9, x: 80, y: 35, shift: true },
    ])
  } finally { bridge.dispose() }
})

it('replays an already ended pointer after asynchronous source resolution without starting a second capture', async () => {
  const iframe = document.createElement('iframe'); document.body.append(iframe)
  const previous = window.desktopAPI, onGesture = vi.fn(), resolve: Array<(value: unknown) => void> = []
  Reflect.set(window, 'desktopAPI', { workspaceFiles: vi.fn(() => new Promise(done => resolve.push(done))) })
  const controller = new HtmlPreviewController(iframe, { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 1, url: 'about:blank' },
    { onTarget() {}, onReady() {}, onEditModeReady() {}, onPage() {}, onEditing() {}, onApplied() {}, onEditSettled() {}, onPatchMismatch() {}, onGesture })
  let seq = 0
  const send = (body: object) => window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
    data: { protocol: 1, leaseId: 'lease', loadId: 'load', seq: ++seq, ...body } }))
  try {
    controller.setEditMode(true)
    send({ event: 'targets', intent: 'select', targets: [report] })
    send({ event: 'gesture', phase: 'start', handle: 'title', pointerId: 7, x: 1, y: 2, shift: false, alt: false })
    send({ event: 'gesture', phase: 'end', handle: 'title', pointerId: 7, x: 21, y: 22, shift: false, alt: false })
    expect(onGesture).not.toHaveBeenCalled()
    resolve[0]!({ revision: 0, targets: [{ handle: 'title', status: 'editable', locator: { revision: 0 } }] })
    await act(async () => {})
    expect(onGesture.mock.calls.map(call => call[0].phase)).toEqual(['start', 'end'])
    expect(onGesture.mock.calls[1]![0]).toMatchObject({ x: 21, y: 22 })
  } finally { controller.dispose(); Reflect.set(window, 'desktopAPI', previous) }
})

it('keeps author clicks inert, suppresses source text only during content input, and restores normal run clicks', () => {
  document.body.innerHTML = '<p id="title">Hello</p><button>Business</button>'
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1); vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const originalRange = document.createRange.bind(document)
  vi.spyOn(document, 'createRange').mockImplementation(() => { const range = originalRange(); Object.defineProperty(range, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 100, 20) }); return range })
  const paragraph = document.querySelector('p')!, text = paragraph.firstChild!
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: text, offset: 1 }) })
  const sent = vi.spyOn(window, 'postMessage').mockImplementation(() => {}), business = vi.fn()
  const release = mountHtmlPreviewAgent(document), command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  const consumer = Reflect.get(window, '__cwHtmlAuthoringConsumer') as ReturnType<typeof createDomAuthoring>
  vi.spyOn(consumer, 'hit').mockImplementation(() => consumer.describe(text) ?? undefined)
  const suppress = vi.spyOn(Reflect.get(window, '__cwHtmlAuthoringConsumer') as { suppressText(node?: Node): void }, 'suppressText')
  document.querySelector('button')!.addEventListener('click', business)
  try {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'mode' })
    paragraph.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 1, clientY: 1, bubbles: true, cancelable: true }))
    const selected = sent.mock.calls.map(call => call[0]).findLast(value => value.event === 'targets')
    expect(selected).toMatchObject({ intent: 'select', targets: [{ rawText: 'Hello' }] })
    command({ type: 'html-preview.selection', loadId: 'load', handle: selected.targets[0].handle, editable: true, editing: false })
    expect(suppress).toHaveBeenLastCalledWith(undefined)
    paragraph.dispatchEvent(new MouseEvent('dblclick', { button: 0, clientX: 1, clientY: 1, bubbles: true, cancelable: true }))
    expect(sent.mock.calls.map(call => call[0]).findLast(value => value.event === 'targets')).toMatchObject({ intent: 'edit' })
    command({ type: 'html-preview.selection', loadId: 'load', handle: selected.targets[0].handle, editable: true, editing: true })
    expect(suppress).toHaveBeenLastCalledWith(text)
    command({ type: 'html-preview.selection', loadId: 'load', handle: selected.targets[0].handle, editable: true, editing: false })
    expect(suppress).toHaveBeenLastCalledWith(undefined)
    document.querySelector('button')!.click(); expect(business).not.toHaveBeenCalled()
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: false, requestId: 'run' })
    document.querySelector('button')!.click(); expect(business).toHaveBeenCalledOnce()
  } finally { release(); Reflect.deleteProperty(document, 'caretPositionFromPoint') }
})

it.each([false, true])('terminates an empty paint hit without re-entering the root document (nested=%s)', nested => {
  if (nested) document.body.append(document.createElement('iframe'))
  const frame = document.querySelector('iframe')
  if (frame) frame.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  let rootReads = 0, childReads = 0
  const factory: typeof createDomAuthoring = (root, options) => ({ ...createDomAuthoring(root, options, () => []),
    paintedElementAt() {
      if (root.ownerDocument === document) {
        if (++rootReads > 1) throw new Error('An empty hit re-entered the root')
        return frame ?? undefined
      }
      if (++childReads > 1) throw new Error('An empty hit revisited the child')
      return undefined
    },
    hit() { return undefined },
  })
  const adapter = createNestedDomAuthoring(document.documentElement, factory, { records: () => ({}) },
    () => ({ ...createAuthoringFrameGeometry(), frameMatrix: () => [1, 0, 0, 1, 0, 0] }))
  try {
    expect(adapter.documents()).toHaveLength(nested ? 2 : 1)
    expect(adapter.hit(20, 30)).toBeUndefined()
    expect(rootReads).toBe(1)
    expect(childReads).toBe(nested ? 1 : 0)
  } finally { adapter.dispose() }
})

it('edits the painted image when pointer capture retargets the second click and double click to the root', () => {
  document.body.innerHTML = '<img src="asset.png" width="100" height="60">'
  const image = document.querySelector('img')!, root = document.documentElement
  image.getBoundingClientRect = () => new DOMRect(10, 20, 100, 60)
  const elementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  const elementsFromPoint = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
  const setPointerCapture = Object.getOwnPropertyDescriptor(root, 'setPointerCapture')
  const releasePointerCapture = Object.getOwnPropertyDescriptor(root, 'releasePointerCapture')
  const adoptedStyleSheets = Object.getOwnPropertyDescriptor(document, 'adoptedStyleSheets')
  const replaceSync = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'replaceSync')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => image })
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [image, document.body, root] })
  // jsdom has no layout/capture or constructable-sheet implementation. Supply
  // only those browser facts while keeping the real paint reader and agent.
  Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, writable: true, value: [] })
  Object.defineProperty(CSSStyleSheet.prototype, 'replaceSync', { configurable: true, value() {} })
  const computedStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => computedStyle(element))
  const capture = vi.fn()
  Object.defineProperty(root, 'setPointerCapture', { configurable: true, value: capture })
  Object.defineProperty(root, 'releasePointerCapture', { configurable: true, value() {} })
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1); vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const sent = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const release = mountHtmlPreviewAgent(document)
  const command = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data }))
  const pointer = (target: Element, type: string) => {
    const event = new MouseEvent(type, { button: 0, clientX: 20, clientY: 30, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 7 })
    target.dispatchEvent(event)
  }
  try {
    command({ type: 'html-preview.init', leaseId: 'lease', loadId: 'load' })
    command({ type: 'html-preview.edit-mode', loadId: 'load', enabled: true, requestId: 'mode' })
    pointer(image, 'pointerdown'); pointer(root, 'pointerup'); pointer(root, 'click')
    expect(capture).toHaveBeenCalledWith(7)
    pointer(root, 'pointerdown'); pointer(root, 'pointerup'); pointer(root, 'click'); pointer(root, 'dblclick')
    const edits = sent.mock.calls.map(call => call[0]).filter(value => value.event === 'targets' && value.intent === 'edit')
    expect(edits).toMatchObject([{ targets: [{ kind: 'image', rawText: 'asset.png' }] }])
    expect(edits).toHaveLength(1)
  } finally {
    release()
    for (const [object, key, descriptor] of [[document, 'elementFromPoint', elementFromPoint], [document, 'elementsFromPoint', elementsFromPoint],
      [root, 'setPointerCapture', setPointerCapture], [root, 'releasePointerCapture', releasePointerCapture],
      [document, 'adoptedStyleSheets', adoptedStyleSheets], [CSSStyleSheet.prototype, 'replaceSync', replaceSync]] as const) {
      if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key)
    }
  }
})
