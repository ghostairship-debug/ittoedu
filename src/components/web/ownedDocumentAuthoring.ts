import type { createDomAuthoring } from './authoringDom'
import type { ComponentAuthorGeometry, ComponentAuthorGeometryObservation, ComponentAuthorRecord, ComponentAuthorSpotInput, ComponentAuthorPointerInput } from '../../shared/contracts/component-platform/runtime'
import type { DomTextOverrideController } from '../../player/lightEdit/domTextOverrides'
import type { installHtmlBlobCapture } from './htmlBlobCapture'
import { createAuthoringFrameGeometry } from './authoringFrame'

export interface OwnedDocumentBlobCarriers {
  frames(): HTMLIFrameElement[]
  channel(frame: HTMLIFrameElement): string | undefined
  subscribe(listener: (frame: HTMLIFrameElement) => void): () => void
  dispose(): void
}

/** Only source-known frames receiving an HTML Blob created by this realm are owned. */
export function installOwnedDocumentBlobCarriers(win: Window & typeof globalThis, bootstraps: Record<string, string>, captureFactory: typeof installHtmlBlobCapture): OwnedDocumentBlobCarriers {
  const doc = win.document, capture = captureFactory(win), listeners = new Set<(frame: HTMLIFrameElement) => void>()
  const known = new Map<HTMLIFrameElement, { channel: string; entry: NonNullable<typeof capture>['entries'] extends Map<string, infer Entry> ? Entry : never; url: string }>()
  const navigation = new WeakMap<HTMLIFrameElement, number>()
  let ended = false, sequence = 0
  const changed = (frame: HTMLIFrameElement) => { for (const listener of listeners) listener(frame) }
  const retire = (frame: HTMLIFrameElement) => {
    const previous = known.get(frame)
    if (previous) { known.delete(frame); capture?.release(previous.entry, previous.url); changed(frame) }
  }
  const sourceBootstrap = (frame: HTMLIFrameElement) => {
    const key = frame.getAttribute('data-cw-author-key')
    if (!key || !Object.hasOwn(bootstraps, key) || frame.ownerDocument !== doc) return
    if ([...doc.querySelectorAll('iframe')].filter(value => value.getAttribute('data-cw-author-key') === key).length !== 1) return
    return bootstraps[key]
  }
  // Only the initial document prefix matters. Do not match a head-looking
  // string inside a comment or run an authored script before the bootstrap.
  const bootstrapAt = (html: string) => {
    let index = 0, insertion = 0
    const tagEnd = (start: number) => {
      let quote = ''
      for (let at = start; at < html.length; at++) {
        const char = html[at]!
        if (quote) { if (char === quote) quote = '' }
        else if (char === '"' || char === "'") quote = char
        else if (char === '>') return at + 1
      }
      return html.length
    }
    while (index < html.length) {
      while (/\s/.test(html[index] ?? '') && index < html.length) index++
      if (html.startsWith('<!--', index)) { const end = html.indexOf('-->', index + 4); if (end < 0) return insertion; index = end + 3; continue }
      if (/^<!doctype\b/i.test(html.slice(index))) { index = tagEnd(index); insertion = index; continue }
      const tag = /^<(html|head)(?=[\t\n\f\r />])/i.exec(html.slice(index))
      if (!tag) return insertion
      index = tagEnd(index); insertion = index
      if (tag[1]!.toLowerCase() === 'head') return index
    }
    return insertion
  }
  const assign = (frame: HTMLIFrameElement, value: string, apply: (url: string) => void) => {
    const ticket = (navigation.get(frame) ?? 0) + 1
    navigation.set(frame, ticket); retire(frame)
    const entry = capture?.entries.get(value), bootstrap = sourceBootstrap(frame)
    if (!entry || !bootstrap) { apply(value); return }
    void entry.source.then(html => {
      if (ended || entry.revoked || navigation.get(frame) !== ticket || sourceBootstrap(frame) !== bootstrap) return
      const activity = (win as Window & { __guolingRuntimeActivity?: { active: boolean; visible: boolean; playing: boolean } }).__guolingRuntimeActivity
      const channel = String(++sequence), script = `<script>(${bootstrap})(${JSON.stringify(channel)},${JSON.stringify(activity)});<\/script>`
      const at = bootstrapAt(html)
      const url = capture!.project(entry, html.slice(0, at) + script + html.slice(at))
      known.set(frame, { channel, entry, url }); apply(url); changed(frame)
    }).catch(() => { if (!ended && !entry.revoked && navigation.get(frame) === ticket) apply(value) })
  }
  const src = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'src')
  const srcdoc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'srcdoc')
  const nativeSet = win.Element.prototype.setAttribute
  const setSrc = src?.set && function(this: HTMLIFrameElement, value: string) { assign(this, String(value), url => src.set!.call(this, url)) }
  const setSrcdoc = srcdoc?.set && function(this: HTMLIFrameElement, value: string) {
    navigation.set(this, (navigation.get(this) ?? 0) + 1); retire(this); srcdoc.set!.call(this, value)
  }
  const setAttribute = function(this: Element, name: string, value: string) {
    if (this instanceof win.HTMLIFrameElement && name.toLowerCase() === 'src') assign(this, String(value), url => nativeSet.call(this, name, url))
    else {
      if (this instanceof win.HTMLIFrameElement && name.toLowerCase() === 'srcdoc') { navigation.set(this, (navigation.get(this) ?? 0) + 1); retire(this) }
      nativeSet.call(this, name, value)
    }
  }
  if (capture) {
    if (setSrc) Object.defineProperty(win.HTMLIFrameElement.prototype, 'src', { ...src, set: setSrc })
    if (setSrcdoc) Object.defineProperty(win.HTMLIFrameElement.prototype, 'srcdoc', { ...srcdoc, set: setSrcdoc })
    win.Element.prototype.setAttribute = setAttribute
  }
  const observer = new win.MutationObserver(() => { for (const frame of known.keys()) if (!frame.isConnected) {
    navigation.set(frame, (navigation.get(frame) ?? 0) + 1); retire(frame)
  } })
  observer.observe(doc, { childList: true, subtree: true })
  const dispose = () => {
    if (ended) return
    ended = true; observer.disconnect()
    for (const frame of [...known.keys()]) retire(frame)
    listeners.clear(); capture?.dispose()
    if (setSrc && Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'src')?.set === setSrc) Object.defineProperty(win.HTMLIFrameElement.prototype, 'src', src!)
    if (setSrcdoc && Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'srcdoc')?.set === setSrcdoc) Object.defineProperty(win.HTMLIFrameElement.prototype, 'srcdoc', srcdoc!)
    if (win.Element.prototype.setAttribute === setAttribute) win.Element.prototype.setAttribute = nativeSet
    win.removeEventListener('pagehide', dispose)
  }
  win.addEventListener('pagehide', dispose, { once: true })
  return { frames: () => [...known.keys()], channel: frame => known.get(frame)?.channel,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }, dispose }
}

/** Installed before authored listeners. Selection and geometry intent stay in
 * the existing trusted host; only an active content input extends text ranges. */
export function installAuthoringInputArbitration(doc: Document, options: {
  editing(event?: Event): boolean
  contentEditing?(point: { x: number; y: number }, event: Event): boolean
  select(point: { x: number; y: number }, event: Event, word?: boolean): void
  edit?(point: { x: number; y: number }, event: Event): void
  contextMenu?(point: { x: number; y: number }, event: Event): void
  gesture?(point: { x: number; y: number }, event: Event, phase: 'start' | 'update' | 'end' | 'cancel'): void
  extend?(point: { x: number; y: number }, event: Event): void
  hover?(point: { x: number; y: number }): void
}) {
  const win = doc.defaultView
  if (!win) return () => {}
  let pointerSelected = false
  let press: { pointerId?: number; mouse: boolean; content: boolean; point: { x: number; y: number }; event: Event } | undefined
  const finish = (event: Event, phase: 'end' | 'cancel', point = press?.point) => {
    const current = press
    if (!current || !point) return
    press = undefined
    if (current.content) { if (phase === 'end') options.extend?.(point, event) }
    else options.gesture?.(point, event, phase)
    if (current.pointerId !== undefined) try { doc.documentElement.releasePointerCapture(current.pointerId) } catch { /* Capture may already have been lost. */ }
  }
  const receive = (event: Event) => {
    if (!options.editing(event)) { finish(event, 'cancel'); pointerSelected = false; return }
    const pointer = event as PointerEvent, point = { x: pointer.clientX, y: pointer.clientY }
    const pointerMatches = press && (press.pointerId === undefined || pointer.pointerId === press.pointerId)
    if (event.type === 'pointermove' || event.type === 'mousemove') {
      if (press && (event.type === 'mousemove' ? press.mouse : pointerMatches)) {
        press.point = point
        if (press.content) options.extend?.(point, event)
        else options.gesture?.(point, event, 'update')
      } else if (!press && event.type === 'pointermove') options.hover?.(point)
    }
    if (event.type === 'pointerup' && pointerMatches || event.type === 'mouseup' && press?.mouse) finish(event, 'end', point)
    if ((event.type === 'pointercancel' || event.type === 'lostpointercapture') && pointerMatches) finish(event, 'cancel')
    if (event.type === 'keydown' && (event as KeyboardEvent).key === 'Escape') finish(event, 'cancel')
    if (event.type === 'dblclick') {
      if (pointer.button === 0) options.edit?.(point, event)
    }
    if (event.type === 'contextmenu') options.contextMenu?.(point, event)
    if (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'click') {
      if (pointer.button === 0 && (event.type === 'pointerdown' || !pointerSelected)) {
        finish(event, 'cancel')
        const content = options.contentEditing?.(point, event) === true
        options.select(point, event)
        pointerSelected = true
        if (event.type !== 'click') {
          press = { point, event, content, mouse: event.type === 'mousedown',
            ...(Number.isSafeInteger(pointer.pointerId) ? { pointerId: pointer.pointerId } : {}) }
          if (!content) options.gesture?.(point, event, 'start')
          if (press.pointerId !== undefined) try { doc.documentElement.setPointerCapture(press.pointerId) } catch { /* Mouse-only input has no pointer capture. */ }
        }
      }
      if (event.type === 'click') pointerSelected = false
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    // Preventing pointerdown keeps native editing focus outside this document.
    // A program may have focused itself earlier; return subsequent input to the
    // same parent workbench without executing a command supplied by the page.
    if (event.type === 'pointerdown' || event.type === 'mousedown' || event.type === 'keydown') {
      try { if (win.parent !== win) win.parent.focus() } catch { /* The host's next explicit input still owns focus. */ }
    }
  }
  const events = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
    'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'submit', 'dragstart']
  for (const name of events) win.addEventListener(name, receive, { capture: true, passive: false })
  const release = () => {
    if (press) finish(press.event, 'cancel')
    for (const name of events) win.removeEventListener(name, receive, true)
    win.removeEventListener('pagehide', release)
  }
  win.addEventListener('pagehide', release, { once: true })
  return release
}

/** UTF-16 caret intent is valid only for the exact painted text leaf. */
export function authoringCaretOffset(doc: Document, node: Node | undefined, x: number, y: number): number | undefined {
  if (node?.nodeType !== 3) return
  const position = doc.caretPositionFromPoint?.(x, y)
  const range = position ? undefined : (doc as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(x, y)
  const container = position?.offsetNode ?? range?.startContainer, offset = position?.offset ?? range?.startOffset
  if (container === node && Number.isSafeInteger(offset) && offset! >= 0 && offset! <= (node.textContent?.length ?? 0)) return offset
}

interface OwnedAuthorReport {
  handle: string
  kind: 'text' | 'image'
  domPath: []
  sectionOrder: null
  rawText: string
  displayText?: string
  layerPath?: ComponentAuthorSpotInput['layerPath']
  attributeName: 'src' | null
  scriptCreated: true
  authoring: { authorKey: string; record: ComponentAuthorRecord }
  bindingStatus: 'bound' | 'unresolved'
  geometry?: ComponentAuthorGeometryObservation
  textStyle?: ComponentAuthorSpotInput['textStyle']
  rect: { x: number; y: number; width: number; height: number }
}

/** Serialized into owned parser realms; the root only aggregates child owners. */
export function installOwnedDocumentAuthoring(token: string, documentPath: string, factory: typeof createDomAuthoring, options: {
  /** Same live chain remains re-editable after Undo removes its first identity. */
  pendingPath?: string
  records?(): Record<string, ComponentAuthorRecord>
  resources?(): Record<string, string>
  runtimeResources?(resources: Record<string, string>): Record<string, string>
  resolveResource?(reference: string, bindings: Readonly<Record<string, string>>): string | undefined
  matchesResource?(reference: string, liveUrl: string, bindings: Readonly<Record<string, string>>): boolean
  resourceReference?(liveUrl: string, bindings: Readonly<Record<string, string>>): string | undefined
  bindings?(): Readonly<Record<string, string>>
  activity?(): { active: boolean; visible: boolean; playing: boolean } | undefined
  refreshResources?(root: Document, resources: Record<string, string>, bindings: Readonly<Record<string, string>>): void
  observe?: boolean
  onChange?(): void
  onPointer?(point: ComponentAuthorPointerInput): void
  onDoubleClick?(point: ComponentAuthorPointerInput): void
  onSelection?(selection: { authorKey: string; anchor: number; focus: number; word?: boolean }): void
  onHover?(authorKey: string | undefined): void
  rootAdapter?(): ReturnType<typeof createDomAuthoring> | undefined
  caret?: typeof authoringCaretOffset
  input?: typeof installAuthoringInputArbitration
  channel?: string
  blobCarriers?(): OwnedDocumentBlobCarriers | undefined
  report?(authorKey: string, status: 'bound' | 'unmounted' | 'unresolved'): void
} = {}, frameFactory: typeof createAuthoringFrameGeometry = createAuthoringFrameGeometry) {
  type Matrix = ComponentAuthorGeometryObservation['parentToInstance']
  type State = { records: Record<string, ComponentAuthorRecord>; resources: Record<string, string>; bindings: Readonly<Record<string, string>>; observe: boolean }
  type Child = { reports: OwnedAuthorReport[]; width: number; height: number }
  const frameFacts = frameFactory()
  let state: State = { records: {}, resources: {}, bindings: {}, observe: options.observe === true }
  // Until the owner supplies a state, parser-projected resource identities remain authoritative.
  let stateReady = false
  const resourceUrls = () => options.runtimeResources?.(state.resources) ?? state.resources
  let ended = false, queued = false, consumer: ReturnType<typeof factory> | undefined, sequence = 0
  let selectingText: { node: Node; authorKey: string; anchor: number } | undefined
  let editingAuthorKey: string | undefined
  let pointerTarget: { authorKey?: string; caretOffset?: number; pointerId?: number; button?: number; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } | undefined
  const pointerFacts = (event: Event) => {
    const pointer = event as PointerEvent
    return { ...(Number.isSafeInteger(pointer.pointerId) ? { pointerId: pointer.pointerId } : {}), button: pointer.button,
      shiftKey: pointer.shiftKey, altKey: pointer.altKey, ctrlKey: pointer.ctrlKey, metaKey: pointer.metaKey }
  }
  const releaseInput = documentPath ? options.input?.(document, {
    editing: () => {
      const activity = options.activity?.() ?? (window as Window & { __guolingRuntimeActivity?: { active: boolean; visible: boolean; playing: boolean } }).__guolingRuntimeActivity
      return !ended && state.observe && activity?.active === true && activity.visible && !activity.playing
    },
    contentEditing: point => editingAuthorKey !== undefined && consumer?.hit(point.x, point.y)?.authorKey === editingAuthorKey,
    select: (point, event) => {
      const observed = consumer?.hit(point.x, point.y)
      const caretOffset = options.caret?.(document, observed?.node, point.x, point.y)
      pointerTarget = { authorKey: observed?.authorKey, ...(caretOffset === undefined ? {} : { caretOffset }), ...pointerFacts(event) }
      selectingText = observed && observed.authorKey === editingAuthorKey && caretOffset !== undefined ? { node: observed.node, authorKey: observed.authorKey, anchor: caretOffset } : undefined
      if (selectingText) selection({ authorKey: selectingText.authorKey, anchor: selectingText.anchor, focus: selectingText.anchor })
      else if (event.type === 'click') pointer({ ...point, ...pointerTarget })
    },
    edit: (point, event) => {
      const observed = consumer?.hit(point.x, point.y), caretOffset = options.caret?.(document, observed?.node, point.x, point.y)
      doubleClick({ ...point, authorKey: observed?.authorKey, ...(caretOffset === undefined ? {} : { caretOffset }), ...pointerFacts(event) })
      if (observed && caretOffset !== undefined) selection({ authorKey: observed.authorKey, anchor: caretOffset, focus: caretOffset, word: true })
    },
    contextMenu: (point, event) => {
      const observed = consumer?.hit(point.x, point.y)
      pointer({ ...point, authorKey: observed?.authorKey, ...pointerFacts(event), button: 2 })
    },
    gesture: (point, _event, phase) => { if (pointerTarget) pointer({ ...point, ...pointerTarget, phase }); if (phase === 'end' || phase === 'cancel') pointerTarget = undefined },
    extend: point => { if (selectingText) { const focus = options.caret?.(document, selectingText.node, point.x, point.y); if (focus !== undefined) selection({ authorKey: selectingText.authorKey, anchor: selectingText.anchor, focus }) } },
    hover: point => hover(consumer?.hit(point.x, point.y)?.authorKey),
  }) : undefined
  const initialPendingPath = options.pendingPath ?? (documentPath.includes('pending:') ? documentPath : undefined)
  const scope = documentPath ? { 'document:path': documentPath } : undefined
  const children = new Map<HTMLIFrameElement, Child>()
  const pending = new Map<number, { frame: HTMLIFrameElement; resolve(value?: string): void }>()
  const frames = () => [...new Set([...document.querySelectorAll<HTMLIFrameElement>('iframe[srcdoc]'), ...(options.blobCarriers?.()?.frames() ?? [])])]
  const parentMessage = (value: object) => parent.postMessage({ ...value, token, ...(options.channel ? { channel: options.channel } : {}) }, '*')
  const post = (frame: HTMLIFrameElement, value: object) => {
    const channel = options.blobCarriers?.()?.channel(frame)
    frame.contentWindow?.postMessage({ ...value, token, ...(channel ? { channel } : {}) }, '*')
  }
  const localRecords = () => Object.fromEntries(Object.entries(state.records).filter(([, record]) => (record.scope?.['document:path'] ?? '') === documentPath))
  const pageText = () => (window as Window & { __cwPageTextOverrides?: DomTextOverrideController }).__cwPageTextOverrides
  const multiply = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
  const point = (m: Matrix, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const inversePoint = (m: Matrix, x: number, y: number) => {
    const determinant = m[0] * m[3] - m[1] * m[2]
    return Math.abs(determinant) < 1e-10 ? undefined : { x: (m[3] * (x - m[4]) - m[2] * (y - m[5])) / determinant,
      y: (-m[1] * (x - m[4]) + m[0] * (y - m[5])) / determinant }
  }
  // Child coordinates are its viewport CSS pixels. Include border/padding,
  // individual transforms and ancestor zoom before composing the next realm.
  const frameMatrix = (frame: HTMLIFrameElement, child: Child): Matrix | undefined => {
    if (consumer && !consumer.visible(frame)) return
    return frameFacts.frameMatrix(frame, child)
  }
  const prune = () => {
    const current = frames()
    for (const frame of children.keys()) if (!current.includes(frame)) children.delete(frame)
    for (const [id, request] of pending) if (!current.includes(request.frame)) { request.resolve(); pending.delete(id) }
  }
  const reports = (): OwnedAuthorReport[] => {
    if (ended || !state.observe) return []
    prune()
    const result: OwnedAuthorReport[] = []
    for (const observed of consumer?.scan() ?? []) {
      const { node, authorKey, record, initialValue, bindingStatus, geometry, textStyle } = observed
      const rect = node.nodeType === 3 ? (() => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() })() : (node as Element).getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      result.push({ handle: `owned:${documentPath}:${authorKey}`, kind: record.kind, domPath: [], sectionOrder: null,
        rawText: initialValue, displayText: node.nodeType === 3 ? node.textContent ?? '' : (node as Element).getAttribute('alt') ?? (node as Element).getAttribute('aria-label') ?? '',
        attributeName: record.kind === 'image' && (node as Element).localName === 'img' ? 'src' : null, scriptCreated: true,
        authoring: { authorKey, record }, bindingStatus: documentPath.split('/').some(part => part.startsWith('ambiguous:')) ? 'unresolved' : bindingStatus,
        ...(observed.layerPath ? { layerPath: observed.layerPath } : {}),
        ...(geometry ? { geometry } : {}), ...(textStyle ? { textStyle } : {}),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } })
    }
    for (const [frame, child] of children) {
      const matrix = frameMatrix(frame, child)
      if (!matrix) continue
      for (const report of child.reports) {
        const rect = report.rect, corners = [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]]
          .map(([x, y]) => point(matrix, x!, y!))
        const xs = corners.map(value => value.x), ys = corners.map(value => value.y)
        result.push({ ...report, ...(report.geometry ? { geometry: { ...report.geometry, parentToInstance: multiply(matrix, report.geometry.parentToInstance) } } : {}),
          ...(report.textStyle ? { textStyle: frameFacts.transformTextStyle(report.textStyle, matrix) } : {}),
          rect: { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) } })
      }
    }
    return result
  }
  const publish = () => {
    if (ended) return
    if (documentPath) parentMessage({ type: 'guoling.authoring.observe', reports: reports(), width: innerWidth, height: innerHeight })
    else options.onChange?.()
  }
  const enqueue = () => {
    if (ended || queued) return
    queued = true; queueMicrotask(() => { queued = false; publish() })
  }
  const sendState = (frame: HTMLIFrameElement) => {
    if (!stateReady) return
    post(frame, { type: 'guoling.authoring.update', state })
    // Fragment carriers have no root parser bridge. Child parser bridges keep
    // this activity and propagate it through their existing load lifecycle.
    const activity = options.activity?.()
    if (activity) post(frame, { type: 'guoling.runtime.activity', value: activity })
  }
  const update = () => {
    if (ended) return
    if (!documentPath) {
      state = { records: options.records?.() ?? {}, resources: options.resources?.() ?? {}, bindings: options.bindings?.() ?? {}, observe: options.observe === true }
      stateReady = true
    }
    if (initialPendingPath) {
      const anchoredPath = initialPendingPath.replace(/(^|\/)pending:\d+:([^/]+)/g, '$1key:$2')
      documentPath = Object.values(state.records).some(record => record.scope?.['document:path'] === anchoredPath
        || record.scope?.['document:path']?.startsWith(anchoredPath + '/')) ? anchoredPath : initialPendingPath
      if (scope) scope['document:path'] = documentPath
    }
    if (documentPath && stateReady) options.refreshResources?.(document, resourceUrls(), state.bindings)
    consumer?.refresh()
    for (const frame of frames()) sendState(frame)
    enqueue()
  }
  const hit = async (x: number, y: number): Promise<string | undefined> => {
    if (ended || !state.observe) return
    const adapter = consumer ?? options.rootAdapter?.()
    const top = adapter ? adapter.paintedElementAt(x, y) : document.elementsFromPoint(x, y)[0]
    if (top instanceof HTMLIFrameElement && frames().includes(top)) {
      const child = children.get(top), matrix = child && frameMatrix(top, child), local = matrix && inversePoint(matrix, x, y)
      if (!local) return
      return new Promise(resolve => {
        const requestId = ++sequence; pending.set(requestId, { frame: top, resolve })
        post(top, { type: 'guoling.authoring.hit', requestId, ...local })
      })
    }
    return consumer?.hit(x, y)?.authorKey
  }
  // A marquee selects a painted run, not the label chosen by a button click.
  // Pass only points exposed through every ancestor, in child viewport pixels.
  type Sample = { x: number; y: number }
  const painted = async (authorKey: string, samples?: Sample[]): Promise<string | undefined> => {
    const adapter = consumer ?? options.rootAdapter?.()
    if (ended || !state.observe || !adapter) return
    for (const [frame, child] of children) {
      const field = child.reports.find(report => report.authoring.authorKey === authorKey)
      if (!field) continue
      const matrix = frameMatrix(frame, child)
      if (!matrix) return
      const points: Sample[] = []
      const add = (x: number, y: number) => {
        const point = inversePoint(matrix, x, y)
        if (point) points.push(point)
      }
      if (samples) {
        for (const { x, y } of samples) if (adapter.paintedElementAt(x, y) === frame) add(x, y)
      } else adapter.painted(frame, frameFacts.transformRect(field.rect, matrix), add)
      if (!points.length) return
      return new Promise(resolve => {
        const requestId = ++sequence; pending.set(requestId, { frame, resolve })
        post(frame, { type: 'guoling.authoring.hit', requestId, authorKey, points })
      })
    }
    return samples && adapter.paintedAt(authorKey, samples) ? authorKey : undefined
  }
  const reveal = async (authorKey: string): Promise<string | undefined> => {
    if (ended || !state.observe) return
    const frame = frames().find(frame => children.get(frame)?.reports.some(report => report.authoring.authorKey === authorKey))
    if (frame) {
      frame.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      return new Promise(resolve => {
        const requestId = ++sequence; pending.set(requestId, { frame, resolve })
        post(frame, { type: 'guoling.authoring.reveal', requestId, authorKey })
      })
    }
    const node = consumer?.withReadScope(() => consumer?.targets().find(node => consumer?.describe(node)?.authorKey === authorKey))
    const element = node instanceof Element ? node : node?.parentElement
    if (!element) return
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    publish()
    return authorKey
  }
  const preview = (authorKey: string, geometry: ComponentAuthorGeometry | null) => {
    consumer?.previewGeometry(authorKey, geometry)
    for (const frame of frames()) post(frame, { type: 'guoling.authoring.preview', authorKey, geometry })
    enqueue()
  }
  const input = (authorKey?: string) => { editingAuthorKey = authorKey; consumer?.suppressText(authorKey); for (const frame of frames()) post(frame, { type: 'guoling.authoring.input', authorKey }) }
  const pointer = (value: ComponentAuthorPointerInput) => {
    if (documentPath) parentMessage({ type: 'guoling.authoring.pointer', ...value })
    else options.onPointer?.(value)
  }
  const doubleClick = (value: ComponentAuthorPointerInput) => {
    if (documentPath) parentMessage({ type: 'guoling.authoring.double-click', ...value })
    else options.onDoubleClick?.(value)
  }
  const selection = (value: { authorKey: string; anchor: number; focus: number; word?: boolean }) => {
    if (documentPath) parentMessage({ type: 'guoling.authoring.selection', ...value }); else options.onSelection?.(value)
  }
  let hoveredKey: string | undefined
  const hover = (authorKey: string | undefined) => {
    if (hoveredKey === authorKey) return
    hoveredKey = authorKey
    if (documentPath) parentMessage({ type: 'guoling.authoring.hover', authorKey }); else options.onHover?.(authorKey)
  }
  const receive = (event: MessageEvent) => {
    const data = event.data
    if (ended || data?.token !== token) return
    if (documentPath && event.source === parent) {
      if (options.channel && data.channel !== options.channel) return
      if (data.type === 'guoling.authoring.update' && data.state) { state = data.state; stateReady = true; update() }
      else if (data.type === 'guoling.authoring.hit') {
        const result = Array.isArray(data.points) ? painted(data.authorKey, data.points) : hit(Number(data.x), Number(data.y))
        void result.then(authorKey => {
          if (!ended) parentMessage({ type: 'guoling.authoring.hit-result', requestId: data.requestId, authorKey })
        })
      }
      else if (data.type === 'guoling.authoring.reveal') void reveal(data.authorKey).then(authorKey => {
        if (!ended) parentMessage({ type: 'guoling.authoring.reveal-result', requestId: data.requestId, authorKey })
      })
      else if (data.type === 'guoling.authoring.preview') preview(data.authorKey, data.geometry)
      else if (data.type === 'guoling.authoring.input') input(typeof data.authorKey === 'string' ? data.authorKey : undefined)
      return
    }
    const frame = frames().find(frame => frame.contentWindow === event.source)
    if (!frame) return
    const channel = options.blobCarriers?.()?.channel(frame)
    if (channel && data.channel !== channel) return
    if (data.type === 'guoling.authoring.ready') sendState(frame)
    else if (data.type === 'guoling.authoring.observe' && Array.isArray(data.reports)) {
      children.set(frame, { reports: data.reports, width: data.width, height: data.height }); enqueue()
    } else if (data.type === 'guoling.authoring.hit-result' || data.type === 'guoling.authoring.reveal-result') {
      const request = pending.get(data.requestId)
      if (request?.frame === frame) { pending.delete(data.requestId); request.resolve(typeof data.authorKey === 'string' ? data.authorKey : undefined) }
    } else if (data.type === 'guoling.authoring.pointer' || data.type === 'guoling.authoring.double-click') {
      const child = children.get(frame), matrix = child && frameMatrix(frame, child)
      if (matrix) (data.type === 'guoling.authoring.pointer' ? pointer : doubleClick)({ ...point(matrix, Number(data.x), Number(data.y)), ...(typeof data.authorKey === 'string' ? { authorKey: data.authorKey } : {}),
        ...(['start', 'update', 'end', 'cancel'].includes(data.phase) ? { phase: data.phase } : {}),
        ...(Number.isSafeInteger(data.pointerId) ? { pointerId: data.pointerId } : {}),
        ...(typeof data.button === 'number' ? { button: data.button } : {}),
        shiftKey: data.shiftKey === true, altKey: data.altKey === true, ctrlKey: data.ctrlKey === true, metaKey: data.metaKey === true,
        ...(Number.isSafeInteger(data.caretOffset) && data.caretOffset >= 0 ? { caretOffset: data.caretOffset } : {}) })
    } else if (data.type === 'guoling.authoring.hover') {
      hover(typeof data.authorKey === 'string' ? data.authorKey : undefined)
    } else if (data.type === 'guoling.authoring.selection' && typeof data.authorKey === 'string'
      && Number.isSafeInteger(data.anchor) && data.anchor >= 0 && Number.isSafeInteger(data.focus) && data.focus >= 0) {
      selection({ authorKey: data.authorKey, anchor: data.anchor, focus: data.focus, ...(data.word === true ? { word: true } : {}) })
    } else if (data.type === 'guoling.authoring.status') {
      if (documentPath) parentMessage(data)
      else options.report?.(data.authorKey, data.status)
    }
  }
  const loaded = (event: Event) => {
    if (!(event.target instanceof HTMLIFrameElement) || !frames().includes(event.target)) return
    children.delete(event.target)
    for (const [id, request] of pending) if (request.frame === event.target) { request.resolve(); pending.delete(id) }
    sendState(event.target); enqueue()
  }
  const observer = new MutationObserver(records => {
    for (const record of records) if (record.type === 'attributes' && record.target instanceof HTMLIFrameElement && ['src', 'srcdoc'].includes(record.attributeName ?? '')) {
      children.delete(record.target)
      for (const [id, request] of pending) if (request.frame === record.target) { request.resolve(); pending.delete(id) }
    }
    prune(); enqueue()
  })
  const resize = new ResizeObserver(enqueue)
  // A saved transform can start a CSS transition. Its final position produces
  // neither a DOM mutation nor a resize, so refresh the editor's field bounds.
  const settled = (event: TransitionEvent) => {
    if (state.observe && !event.pseudoElement && /^(translate|rotate|scale|transform|width|height)$/.test(event.propertyName)) enqueue()
  }
  let releaseCarriers: (() => void) | undefined
  const ready = () => {
    if (ended) return
    if (documentPath) consumer = factory(document.documentElement, { records: localRecords, scope, inlineGraphics: true,
      originalText: node => pageText()?.originalText(node), claimText: (node, text) => pageText()?.setLocalText(node, text),
      resolveResource: reference => options.resolveResource?.(reference, state.bindings) ?? resourceUrls()[state.bindings[reference] ?? reference] ?? reference,
      matchesResource: (reference, liveUrl) => options.matchesResource?.(reference, liveUrl, state.bindings) ?? false,
      resourceReference: url => options.resourceReference ? options.resourceReference(url, state.bindings)
        : Object.entries(state.bindings).find(([, id]) => resourceUrls()[id] === url)?.[0]
          ?? Object.entries(resourceUrls()).find(([, value]) => value === url)?.[0],
      onChange: enqueue, report: (authorKey, status) => parentMessage({ type: 'guoling.authoring.status', authorKey, status }) })
    releaseCarriers = options.blobCarriers?.()?.subscribe(frame => {
      children.delete(frame)
      for (const [id, request] of pending) if (request.frame === frame) { request.resolve(); pending.delete(id) }
      if (frames().includes(frame)) sendState(frame)
      enqueue()
    })
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true })
    resize.observe(document.documentElement)
    document.fonts.addEventListener('loadingdone', enqueue)
    update()
    if (documentPath) parentMessage({ type: 'guoling.authoring.ready' })
  }
  const dblclick = (event: MouseEvent) => { if (state.observe) doubleClick({ x: event.clientX, y: event.clientY, authorKey: consumer?.hit(event.clientX, event.clientY)?.authorKey }) }
  const dispose = () => {
    if (ended) return
    ended = true; consumer?.dispose(); observer.disconnect(); resize.disconnect(); children.clear()
    releaseCarriers?.()
    releaseInput?.()
    for (const request of pending.values()) request.resolve()
    pending.clear(); window.removeEventListener('message', receive); window.removeEventListener('load', loaded, true)
    window.removeEventListener('scroll', enqueue, true); window.removeEventListener('resize', enqueue)
    window.removeEventListener('transitionend', settled, true)
    document.removeEventListener('DOMContentLoaded', ready); document.removeEventListener('dblclick', dblclick, true)
    document.fonts.removeEventListener('loadingdone', enqueue); window.removeEventListener('pagehide', dispose)
  }
  window.addEventListener('message', receive); window.addEventListener('load', loaded, true)
  window.addEventListener('scroll', enqueue, true); window.addEventListener('resize', enqueue)
  window.addEventListener('transitionend', settled, true)
  if (documentPath) document.addEventListener('dblclick', dblclick, true)
  window.addEventListener('pagehide', dispose, { once: true })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true }); else ready()
  return { update, reports, hit, painted, reveal, preview, input, dispose, pointer }
}
