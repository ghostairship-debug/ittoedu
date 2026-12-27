import { afterEach, expect, it, vi } from 'vitest'
import { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { createNestedDomAuthoring } from '../../src/shared/html/preview/nestedAuthoringDom'
import { installHtmlFrameAuthoring } from '../../src/shared/html/htmlFrameAuthoring'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'

const disposers: Array<() => void> = []
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})
const flush = async () => { for (let index = 0; index < 3; index++) await new Promise(resolve => setTimeout(resolve, 0)) }

it('keeps unchanged frame source and records out of mode, visibility and refresh messages', () => {
  document.body.innerHTML = '<iframe></iframe>'
  const frame = document.querySelector('iframe')!, sent = vi.spyOn(frame.contentWindow!, 'postMessage')
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  disposers.push(() => bridge.dispose())
  const sources = { 'child.html': { html: '<p>Keep program source</p>', base: 'child.html' } }
  bridge.setSources(sources)
  const hello = (token: string) => window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow!, data: { protocol: 'cw-html-frame-authoring', type: 'hello', token, deltaState: true },
  }))
  hello('first')
  const states = () => sent.mock.calls.map(call => call[0]).filter(value => value.type === 'state')
  expect(states().at(-1)).toMatchObject({ records: {}, sources })
  sent.mockClear()
  bridge.setEditMode(true, true); bridge.setVisibility(false); bridge.setVisibility(true); bridge.refresh()
  expect(states().length).toBeGreaterThan(0)
  for (const message of states()) {
    expect(message.locateOnly).toBe(true)
    expect(message).not.toHaveProperty('records')
    expect(message).not.toHaveProperty('sources')
  }
  bridge.setRecords({})
  expect(states().at(-1)).toHaveProperty('records')
  expect(states().at(-1)).not.toHaveProperty('sources')
  hello('next-realm')
  expect(states().at(-1)).toMatchObject({ records: {}, sources })
  window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow!, data: { protocol: 'cw-html-frame-authoring', type: 'hello', token: 'saved-older-realm' },
  }))
  bridge.setEditMode(false); bridge.setVisibility(false)
  // Persisted software bootstraps without delta support still consume full state.
  expect(states().at(-1)).toMatchObject({ records: {}, sources, editMode: false, visible: false })
})

it('draws child outlines locally and only resumes full binding for a source lookup', () => {
  document.body.innerHTML = '<iframe></iframe>'
  const child = document.querySelector('iframe')!.contentDocument!, view = child.defaultView as Window & typeof globalThis
  child.open(); child.write('<p>Visible</p>'); child.close()
  const node = child.querySelector('p')!.firstChild!
  const queued: FrameRequestCallback[] = []
  vi.spyOn(view, 'requestAnimationFrame').mockImplementation(fn => queued.push(fn))
  const measure = () => new view.DOMRect(10, 10, 120, 24)
  const makeRange = child.createRange.bind(child)
  vi.spyOn(child, 'createRange').mockImplementation(() => Object.assign(makeRange(), { getBoundingClientRect: measure }))
  const scan = vi.fn(() => [])
  const bridge = installHtmlFrameAuthoring((root, options) => ({
    ...createDomAuthoring(root, options), targets: () => [node as Text], painted: () => true, scan,
  }), child)
  disposers.push(() => bridge.dispose())
  const state = (locateOnly: boolean) => {
    view.dispatchEvent(new view.MessageEvent('message', { source: view.parent,
      data: { protocol: 'cw-html-frame-authoring', type: 'state', route: '/child', base: 'https://example.test/',
        observe: true, editMode: true, visible: true, locateOnly } }))
    for (const callback of queued.splice(0)) callback(0)
  }
  state(true)
  expect(child.querySelector('[data-html-preview-edit-markers]')?.childElementCount).toBe(1)
  expect(scan).not.toHaveBeenCalled()
  state(false)
  expect(scan).toHaveBeenCalledOnce()
})

it('picks visible opaque text through the frame transform without replaying an interaction', () => {
  document.body.innerHTML = '<iframe style="border:0;width:200px;height:100px;padding-right:8px"></iframe>'
  const frame = document.querySelector('iframe')!, child = frame.contentDocument!, view = child.defaultView as Window & typeof globalThis
  child.body.innerHTML = '<p style="color:black">A new friend starts</p>'
  const paragraph = child.querySelector('p')!
  // Expose the frame to the parent as opaque at half scale. Only the child can hit its text.
  Object.defineProperties(frame, {
    contentDocument: { value: null }, clientWidth: { value: 208 }, clientHeight: { value: 100 },
    getBoundingClientRect: { value: () => new DOMRect(100, 20, 104, 50) },
  })
  Object.defineProperties(child, {
    elementFromPoint: { value: () => paragraph },
    caretPositionFromPoint: { value: () => ({ offsetNode: paragraph.firstChild, offset: 6 }) },
  })
  const makeRange = child.createRange.bind(child)
  vi.spyOn(child, 'createRange').mockImplementation(() => Object.assign(makeRange(), {
    getBoundingClientRect: () => new view.DOMRect(10, 10, 120, 24),
  }))
  vi.spyOn(view, 'requestAnimationFrame').mockReturnValue(1)
  const interaction = vi.fn()
  for (const type of ['pointerdown', 'click', 'dblclick']) view.addEventListener(type, interaction, true)
  const toChild = vi.spyOn(view, 'postMessage').mockImplementation(() => {})
  const toParent = vi.spyOn(view.parent, 'postMessage').mockImplementation(() => {})
  const receive = (data: unknown) => view.dispatchEvent(new view.MessageEvent('message', { source: view.parent, data }))
  const reply = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { source: view, data }))
  const parentBridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  disposers.push(() => parentBridge.dispose())
  // jsdom has no browser paint stack. Resolve only this exact point to the real text node.
  const childBridge = installHtmlFrameAuthoring((root, options) => {
    const owner = createDomAuthoring(root, options)
    return { ...owner, hit: (x, y) => x === 32 && y === 18 ? owner.describe(paragraph.firstChild!) ?? undefined : undefined }
  }, child)
  disposers.push(() => childBridge.dispose())
  const selected = vi.fn()
  parentBridge.onTargets(selected)
  parentBridge.setEditMode(true, true)
  expect(parentBridge.pickFrameAt?.(frame, 116, 29, 'select')).toBe(false)
  const hello = toParent.mock.calls.find(call => call[0].type === 'hello')![0]
  reply(hello)
  const state = toChild.mock.calls.find(call => call[0].type === 'state')![0]
  receive(state)
  toParent.mockClear()
  expect(parentBridge.pickFrameAt?.(frame, 202, 29, 'select')).toBe(false) // frame padding
  expect(parentBridge.pickFrameAt?.(frame, 116, 29, 'select')).toBe(true)
  const pick = toChild.mock.calls.at(-1)![0]
  expect(pick).toMatchObject({ type: 'pick', token: hello.token, route: state.route, x: 32, y: 18, intent: 'select', pickId: expect.any(Number) })
  receive({ ...pick, token: 'previous-document' })
  receive({ ...pick, route: '/another-child' })
  expect(toParent).not.toHaveBeenCalled()
  receive(pick)
  expect(toParent).toHaveBeenCalledOnce()
  const result = toParent.mock.calls[0]![0]
  expect(result).toMatchObject({ type: 'targets', pickId: pick.pickId, intent: 'select', targets: [{
    rawText: 'A new friend starts', selection: { anchor: 6, focus: 6 },
  }] })
  reply({ ...result, pickId: pick.pickId - 1 })
  expect(selected).not.toHaveBeenCalled()
  reply(result)
  reply(result)
  expect(selected).toHaveBeenCalledOnce()
  expect(selected).toHaveBeenCalledWith(expect.objectContaining({ targets: [
    expect.objectContaining({ rect: { x: 105, y: 25, width: 60, height: 12 } }),
  ] }))
  toParent.mockClear()
  receive({ ...state, visible: false }); receive(pick)
  receive({ ...state, editMode: false }); receive(pick)
  expect(toParent).not.toHaveBeenCalled()
  expect(interaction).not.toHaveBeenCalled()
})

it('moves selected child text without rediscovering outlines and still observes real edits and release', async () => {
  document.body.innerHTML = '<iframe></iframe>'
  const child = document.querySelector('iframe')!.contentDocument!, view = child.defaultView as Window & typeof globalThis
  child.body.innerHTML = '<p>First</p><p>Second</p>'
  const first = child.querySelector('p')!, node = first.firstChild as Text
  const queued: FrameRequestCallback[] = []
  vi.spyOn(view, 'requestAnimationFrame').mockImplementation(fn => queued.push(fn))
  const paint = async () => { await flush(); for (const callback of queued.splice(0)) callback(0) }
  const makeRange = child.createRange.bind(child)
  vi.spyOn(child, 'createRange').mockImplementation(() => Object.assign(makeRange(), {
    getBoundingClientRect: () => new view.DOMRect(10, 10, 120, 24),
  }))
  const targets = vi.fn(() => Array.from(child.querySelectorAll('p'), p => p.firstChild as Text))
  const sent = vi.spyOn(view.parent, 'postMessage').mockImplementation(() => {})
  const bridge = installHtmlFrameAuthoring((root, options) => {
    const owner = createDomAuthoring(root, options)
    return { ...owner, targets, painted: () => true, hit: () => owner.describe(node) ?? undefined }
  }, child)
  disposers.push(() => bridge.dispose())
  const message = (value: Record<string, unknown>) => view.dispatchEvent(new view.MessageEvent('message', {
    source: view.parent, data: { protocol: 'cw-html-frame-authoring', ...value },
  }))
  const state = { type: 'state', route: '/child', base: 'https://example.test/', observe: true, editMode: true, visible: true, locateOnly: true }
  const outlines = () => child.querySelectorAll('[data-html-preview-edit-markers] > div').length
  message(state); await paint()
  expect(outlines()).toBe(2)
  first.click(); await paint()
  const { handle, authoring: { authorKey, record } } = sent.mock.calls.find(call => call[0].type === 'targets')![0].targets[0]
  expect(outlines()).toBe(1)
  const move = (x: number | null) => message({ type: 'preview', authorKey, geometry: x === null ? null : { translateX: x } })
  targets.mockClear()
  move(12); await paint()
  expect(first.style.translate).toContain('12px')
  expect(targets).not.toHaveBeenCalled()
  move(20); first.style.color = 'green'; await paint()
  expect(targets).toHaveBeenCalledOnce()
  move(null); await paint()
  expect(first.style.translate).toBe('')
  expect(first.style.color).toBe('green')
  message({ type: 'select', handle: null }); await paint()
  expect(outlines()).toBe(2)
  message({ type: 'select', handle }); await paint()
  expect(outlines()).toBe(1)
  move(30); await paint()
  message({ ...state, records: { [authorKey]: { ...record, overrides: { geometry: { translateX: 30 } } } } })
  move(null); await paint()
  expect(first.style.translate).toContain('30px')
  expect(first.style.color).toBe('green')
  message({ type: 'select', handle: null }); await paint()
  expect(outlines()).toBe(2)
})

it('retains software replay URL until its replacement loads, then releases removed and disposed frames', async () => {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  let serial = 0
  const create = vi.fn(() => `blob:software-replay-${++serial}`), revoke = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: create })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revoke })
  disposers.push(() => {
    if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate); else Reflect.deleteProperty(URL, 'createObjectURL')
    if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke); else Reflect.deleteProperty(URL, 'revokeObjectURL')
  })
  document.body.innerHTML = '<iframe></iframe><iframe></iframe>'
  const [frame, other] = [...document.querySelectorAll('iframe')]
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  disposers.push(() => bridge.dispose())
  bridge.setSources({ 'one.html': { html: '<p>One</p>', base: 'one.html' }, 'two.html': { html: '<p>Two</p>', base: 'two.html' } })
  frame!.src = 'one.html'
  const first = frame!.getAttribute('src')!
  frame!.src = 'two.html'
  const second = frame!.getAttribute('src')!
  expect(first).not.toBe(second)
  expect(revoke).not.toHaveBeenCalledWith(first)
  frame!.dispatchEvent(new Event('load'))
  expect(revoke).toHaveBeenCalledWith(first)
  expect(revoke).not.toHaveBeenCalledWith(second)
  bridge.setVisibility(false)
  frame!.remove()
  await flush()
  expect(revoke).toHaveBeenCalledWith(second)
  other!.src = 'one.html'
  const last = other!.getAttribute('src')!
  bridge.dispose()
  expect(revoke).toHaveBeenCalledWith(last)
})

it('coalesces hidden DOM observations and catches up once when activity returns', async () => {
  document.body.innerHTML = '<p>Original</p>'
  const records = vi.fn(() => ({})), changed = vi.fn()
  const adapter = createDomAuthoring(document.documentElement, { records, onChange: changed })
  disposers.push(() => adapter.dispose())
  const baseline = records.mock.calls.length
  adapter.setActive(false)
  window.dispatchEvent(new CustomEvent('__runtime.activity', { detail: { active: true, visible: true, playing: true } }))
  document.querySelector('p')!.firstChild!.nodeValue = 'First'
  await flush()
  document.querySelector('p')!.firstChild!.nodeValue = 'Second'
  await flush()
  expect(records).toHaveBeenCalledTimes(baseline)
  expect(changed).not.toHaveBeenCalled()
  adapter.setActive(true)
  await flush()
  expect(records).toHaveBeenCalledTimes(baseline + 1)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(adapter.describe(document.querySelector('p')!.firstChild!)?.initialValue).toBe('Second')
})

it('applies formal records while hidden and keeps them when returning in run mode', () => {
  document.body.innerHTML = '<iframe></iframe>'
  const frame = document.querySelector('iframe')!, child = frame.contentDocument!, view = child.defaultView as Window & typeof globalThis
  child.open(); child.write('<p id="title">Original</p>'); child.close()
  const scope = { 'html:frame': '/managed', 'html:sources': '[]' }
  const descriptor = createDomAuthoring(child.documentElement, { records: () => ({}), scope })
  const target = descriptor.describe(child.querySelector('#title')!.firstChild!)!
  descriptor.dispose()
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, child)
  disposers.push(() => bridge.dispose())
  const sendState = (records: Record<string, ComponentAuthorRecord>, visible: boolean) => view.dispatchEvent(new view.MessageEvent('message', {
    source: view.parent, data: { protocol: 'cw-html-frame-authoring', type: 'state', route: '/managed', base: 'https://example.test/entry.html',
      sourcesChain: [], records, sources: {}, observe: true, editMode: false, visible },
  }))
  sendState({}, false)
  const records = { [target.authorKey]: { ...target.record, overrides: { text: 'Accepted while hidden' } } }
  bridge.setRecords(records)
  expect(child.querySelector('#title')!.textContent).toBe('Accepted while hidden')
  sendState({ [target.authorKey]: { ...target.record, overrides: { text: 'Accepted from parent' } } }, false)
  expect(child.querySelector('#title')!.textContent).toBe('Accepted from parent')
  bridge.setVisibility(true)
  expect(child.querySelector('#title')!.textContent).toBe('Accepted from parent')
})

it('defers hidden nested-document discovery without stopping the authored document', async () => {
  const priorActivity = Object.getOwnPropertyDescriptor(window, '__guolingRuntimeActivity')
  Object.defineProperty(window, '__guolingRuntimeActivity', { configurable: true, value: { active: false, visible: false } })
  disposers.push(() => {
    if (priorActivity) Object.defineProperty(window, '__guolingRuntimeActivity', priorActivity)
    else Reflect.deleteProperty(window, '__guolingRuntimeActivity')
  })
  const documentsChanged = vi.fn(), changed = vi.fn()
  const adapter = createNestedDomAuthoring(document.documentElement, createDomAuthoring, { records: () => ({}), onChange: changed, onDocumentsChanged: documentsChanged })
  disposers.push(() => adapter.dispose())
  documentsChanged.mockClear()
  const frame = document.createElement('iframe'); document.body.append(frame)
  const child = frame.contentDocument!
  child.open(); child.write('<p>Still running</p>'); child.close()
  await flush()
  expect(documentsChanged).not.toHaveBeenCalled()
  expect(child.querySelector('p')!.textContent).toBe('Still running')
  adapter.setActive(false)
  window.dispatchEvent(new CustomEvent('__runtime.activity', { detail: { active: true, visible: true, playing: true } }))
  await flush()
  expect(documentsChanged).not.toHaveBeenCalled()
  adapter.setActive(true)
  await flush()
  expect(adapter.documents()).toContain(child)
  expect(documentsChanged).toHaveBeenCalledTimes(1)
})


it('keeps run-mode and adapter-free mutations out of the author-scan animation-frame queue', async () => {
  const scheduled = vi.spyOn(window, 'requestAnimationFrame')
  const bridge = installHtmlFrameAuthoring(createDomAuthoring, document)
  disposers.push(() => bridge.dispose())
  scheduled.mockClear()
  bridge.setRecords({}); bridge.refresh()
  document.body.append(document.createElement('p'))
  await flush()
  bridge.setEditMode(true) // Parent-only bridges delegate child targets; no local adapter exists.
  expect(scheduled).not.toHaveBeenCalled()
})
