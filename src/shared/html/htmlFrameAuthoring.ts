import { createDomAuthoring, domAuthoringFactorySource, type PreviewTranslations } from './preview/authoringDom'
import { installHtmlBlobCapture, type HtmlBlobCaptureEntry } from './preview/htmlBlobCapture'
import { installAuthoringInputArbitration, authoringCaretOffset } from './preview/ownedDocumentAuthoring'
import { createAuthoringFrameGeometry } from './preview/authoringFrame'
import type { ComponentAuthorRecord, ComponentAuthorScope } from './preview/contracts'
import type { HtmlPreviewRequest } from '../workbench/htmlPreview'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlSourceToken } from './htmlSourceScanner'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { mapSrcsetUrls } from './responsiveImage'
import { liveTarget, liveReactRecord } from './liveTarget'
import { syncReadAloud } from './syncReadAloud'
import { scopeLiveStyles, type FrameStyleChange } from './liveStyleScope'
import type { GeneratedFormat } from './generatedTextFormat'

type HtmlPreviewTargetReport = Extract<HtmlPreviewRequest, { type: 'html-preview.resolve-target' }>['targets'][number]

export type HtmlProjectionAddress = { selector: string; index?: number; frame?: string; restore?: boolean; guard?: import('./liveTarget').LiveTarget['guard'] }
type Projection = HtmlProjectionAddress & { before: string; after: string }

// The running program may still hold its original literals until a reload.
// Replay only a submitted edit, at one unambiguous address and original value.
// The same rules apply when a section or its entire child document is rebuilt.
export function createHtmlProjection(doc: Document, readRecord = liveReactRecord, syncSpeech = syncReadAloud) {
  const replaceText = (node: Text, value: string) => {
    syncSpeech(node, value)
    node.data = value
  }
  const changes = new Map<string, Projection>()
  const formats = new Map<string, GeneratedFormat>()
  const rememberFormat = (format: GeneratedFormat) => {
    const key = JSON.stringify([format.frame, format.selector, format.index, format.before])
    if (format.reverse) formats.delete(key)
    else formats.set(key, format)
  }
  function applyFormat(format: GeneratedFormat) {
    const matches = doc.querySelectorAll(format.selector)
    // An undo may arrive after switching to a different program panel.
    // Retire or re-arm just this word without restarting the program.
    if (!matches.length) {
      rememberFormat(format)
      return null
    }
    if (matches.length !== 1) return
    const parent = matches[0]!
    const children = Array.from(parent.childNodes).filter(n => n.nodeType !== 8)
    const svg = parent.namespaceURI === 'http://www.w3.org/2000/svg'
    const tag = svg ? 'tspan' : 'span'
    if (format.reverse) {
      // Never unwrap an authored child, a changed word or a new record.
      let index = 0, start = -1
      for (let offset = 0; offset < children.length; offset++) {
        if (index === format.index && format.pieces.every(({ text, style }, i) => {
          const node = children[offset + i]
          if (node?.textContent !== text) return false
          if (!style) return node.nodeType === 3
          return node.nodeType === 1 && (node as Element).localName === tag && node.childNodes.length === 1 &&
            node.firstChild?.nodeType === 3 && (node as Element).attributes.length === 1 && (node as Element).getAttribute('style') === style
        })) {
          if (start !== -1) return
          start = offset
        }
        if (children[offset]!.nodeType === 3 && ++index > format.index) break
      }
      if (start < 0) return
      const text = doc.createTextNode(format.before)
      children[start]!.before(text)
      for (const child of children.slice(start, start + format.pieces.length)) child.remove()
      rememberFormat(format)
      return text
    }
    const original = children.filter(n => n.nodeType === 3)[format.index]
    if (!original || original.nodeValue !== format.before) return
    let styled: Text | undefined
    const parts = format.pieces.map(piece => {
      const text = doc.createTextNode(piece.text)
      if (!piece.style) return text
      const span = svg ? doc.createElementNS('http://www.w3.org/2000/svg', 'tspan') : doc.createElement('span')
      span.setAttribute('style', piece.style)
      span.append(text)
      styled ??= text
      return span
    })
    if (!styled) return
    original.replaceWith(...parts)
    rememberFormat(format)
    return styled
  }
  const witnesses = new WeakSet<Node>()
  const find = ({ selector, index, guard }: HtmlProjectionAddress) => {
    if (guard && 'view' in guard) {
      const labels = doc.querySelectorAll(guard.view.selector)
      if (labels.length === 1) witnesses.add(labels[0])
      if (labels.length !== 1 || labels[0].textContent !== guard.view.text) return
    }
    const matches = doc.querySelectorAll(selector)
    if (matches.length !== 1) return
    const element = matches[0]!
    if (guard && 'react' in guard) {
      if (readRecord(element) !== guard.react) return
    } else if (guard && 'up' in guard) {
      let label: Element | null | undefined = element
      for (let i = 0; i < guard.up; i++) label = label?.parentElement
      for (const i of guard.path) label = label?.children[i]
      if (label) witnesses.add(label)
      if (label?.textContent !== guard.text) return
    }
    if (index === undefined) return element.localName === 'img' ? element as HTMLImageElement : undefined
    return Array.from(element.childNodes).filter((node): node is Text => node.nodeType === 3)[index]
  }
  const mounted = new WeakMap<Projection, Text | HTMLImageElement>()
  const keyOf = (address: HtmlProjectionAddress, original: string) =>
    JSON.stringify([address.frame, address.selector, address.index, address.guard, original])
  const displayed = (address: HtmlProjectionAddress, expected: string) => {
    for (const [key, item] of changes)
      if (item.after === expected && keyOf(address, item.before) === key) return item
  }
  const reader = () => (doc.getElementById('gl-live-text') as (Element & {
    glTake?: (selector: string, index: number, expected: string, guard: HtmlProjectionAddress['guard']) => string | undefined
  }) | null)?.glTake
  const restoring = (address: HtmlProjectionAddress, expected: string, value: string) => {
    const current = displayed(address, expected)
    return current?.after === expected && current.before === value
  }
  const legacyReader = () => !!doc.getElementById('gl-live-reader') && !reader()
  const remember = (address: HtmlProjectionAddress, expected: string, after: string, forward = false) => {
    // The cold-open reader owns existing records until their first edit.
    // Transfer just this record, so undo to its actual original can retire it.
    const before = displayed(address, expected)?.before ?? (!forward && address.index !== undefined
      ? reader()?.(address.selector, address.index, expected, address.guard) : undefined) ?? expected
    const key = keyOf(address, before)
    if (before === after) changes.delete(key)
    else {
      const change = { ...address, before, after }
      changes.set(key, change)
      const node = !forward && find(address)
      if (node) mounted.set(change, node)
    }
  }
  const apply = (change: Projection) => {
    const node = find(change)
    if (!node) return
    const owner = changes.get(keyOf(change, change.before)) ?? displayed(change, change.after)
    if (owner) mounted.set(owner, node)
    if (node.nodeType === 3 && node.nodeValue === change.before) replaceText(node as Text, change.after)
    if ('getAttribute' in node && node.getAttribute('src') === change.before) node.setAttribute('src', change.after)
  }
  function attributes() {
    const keys = new Set(['id', 'src'])
    if ([...changes.values()].some(c => c.guard && ('react' in c.guard || 'view' in c.guard))) {
      keys.add('class')
      keys.add('aria-selected')
      keys.add('aria-current')
    }
    for (const item of [...changes.values(), ...formats.values()])
      for (const m of item.selector.matchAll(/\[(data-[a-z-]+|aria-label)=/g)) keys.add(m[1])
    return [...keys]
  }
  function remount(records: MutationRecord[]) {
    // A clock replacing its own text must not re-query every edited label.
    const rebound = records.some(r => r.type === 'attributes' && r.attributeName !== 'src' ||
      witnesses.has(r.target) || r.target?.parentNode && witnesses.has(r.target.parentNode) ||
      Array.from(r.removedNodes).some(n => n.nodeType === 1)) ||
      [...changes.values()].some(item => item.guard && 'react' in item.guard)
    // Virtual lists can reuse a node and swap only its record key. Release
    // every old address before applying the new ones, including two-way swaps.
    if (rebound) for (const item of changes.values()) {
      const node = mounted.get(item)
      if (!node || node === find(item)) continue
      if (node.nodeType === 3 && node.nodeValue === item.after) replaceText(node as Text, item.before)
      if ('getAttribute' in node && node.getAttribute('src') === item.after) node.setAttribute('src', item.before)
      mounted.delete(item)
    }
    for (const item of changes.values()) {
      if (rebound || records.some(r => Array.from(r.addedNodes).some(n => n.nodeType === 1 || n.nodeValue === item.before)
        || r.type === 'characterData' && r.target.nodeValue === item.before
        || r.attributeName === 'src' && (r.target as Element).getAttribute('src') === item.before)) apply(item)
    }
    for (const format of formats.values()) {
      if (rebound || records.some(r => r.addedNodes.length || r.type === 'characterData' && r.target.nodeValue === format.before))
        applyFormat(format)
    }
  }
  const active = () => changes.size > 0 || formats.size > 0
  return { changes, find, remember, apply, replaceText, remount, attributes, legacyReader, restoring, active, applyFormat, formats, rememberFormat }
}

export type HtmlFrameSources = Record<string, { html: string; base: string; resources?: Record<string, string> }>
export type HtmlFrameTargetEvent = { event: 'targets' | 'edit-targets'; targets: HtmlPreviewTargetReport[]; intent?: 'select' | 'edit' }
  | { event: 'patch-mismatch'; handle: string }
  | { event: 'selection'; handle: string; anchor: number; focus: number; word?: boolean }
  | { event: 'gesture'; handle: string; phase: 'start' | 'update' | 'end' | 'cancel'; pointerId: number; x: number; y: number; shift: boolean; alt: boolean }
export interface HtmlFrameAuthoringBridge {
  readonly domFactory?: typeof createDomAuthoring
  setRecords(records: Record<string, ComponentAuthorRecord>): void
  setSources(sources: HtmlFrameSources): void
  setEditMode(enabled: boolean, locateOnly?: boolean): void
  setVisibility(active: boolean): void
  refresh(): void
  confirm(handles: string[], scanId?: string): void
  select(handle: string | null, editable: boolean, editing?: boolean): void
  previewGeometry(authorKey: string, geometry: ComponentAuthorRecord['overrides']['geometry'] | null): void
  isRemoteHandle(handle: string): boolean
  pickFrameAt?(frame: HTMLIFrameElement | null, x: number, y: number, intent: 'select' | 'edit'): boolean
  project?(address: HtmlProjectionAddress, expected: string, value: string, handle?: string): void
  projectFormat?(format: GeneratedFormat): void
  projectStyle?(style: FrameStyleChange, handle?: string, previewKey?: string): void
  onTargets(listener: (event: HtmlFrameTargetEvent) => void): () => void
  shadowRoot(host: Element): ShadowRoot | null | undefined
  resourceReference(value: string, relativeBase?: string): string | undefined
  resolveResource(value: string): string | undefined
  matchesResource(reference: string, live: string, relativeBase?: string): boolean
  controlState?(): { editMode: boolean; visible: boolean; locateOnly?: boolean }
  dispose(): void
}

/** Select only the static source ancestors needed to replay this target. */
export function neededHtmlFrameSources(scope: ComponentAuthorScope | undefined, available: HtmlFrameSources): HtmlFrameSources {
  let references: string[] = []
  try { const value = JSON.parse(scope?.['html:sources'] ?? '[]'); if (Array.isArray(value)) references = value.filter((item): item is string => typeof item === 'string') } catch { /* Previous local-only records use the frame path below. */ }
  if (!references.length && scope?.['html:frame']) references = Object.keys(available).filter(key => scope['html:frame']!.includes(`@${key}`))
  const entity = (value: string) => { try { return decodeURIComponent(value.split(/[?#]/, 1)[0]!) } catch { return value.split(/[?#]/, 1)[0]! } }
  return Object.fromEntries(references.flatMap(reference => {
    const key = Object.hasOwn(available, reference) ? reference : Object.keys(available).find(key => entity(key) === entity(reference))
    return key ? [[reference, available[key]!]] : []
  }))
}

/** The bridge runs with page privileges only. Its source is also embedded in saved HTML. */
export function installHtmlFrameAuthoring(factory: typeof createDomAuthoring, targetDocument: Document = document,
  inputFactory: typeof installAuthoringInputArbitration = installAuthoringInputArbitration, replaceExisting = false,
  captureFactory: typeof installHtmlBlobCapture = installHtmlBlobCapture,
  frameFactory: typeof createAuthoringFrameGeometry = createAuthoringFrameGeometry,
  caretFactory: typeof authoringCaretOffset = authoringCaretOffset,
  identify: typeof liveTarget = liveTarget, createProjection: typeof createHtmlProjection = createHtmlProjection,
  readRecord: typeof liveReactRecord = liveReactRecord, scopeStyles: typeof scopeLiveStyles = scopeLiveStyles,
  syncSpeech: typeof syncReadAloud = syncReadAloud): HtmlFrameAuthoringBridge {
  const win = targetDocument.defaultView as Window & typeof globalThis & { __cwHtmlFrameAuthoring?: HtmlFrameAuthoringBridge }
  const previous = win.__cwHtmlFrameAuthoring
  if (previous && !replaceExisting) return previous
  const initialControl = previous?.controlState?.()
  previous?.dispose()
  const doc = targetDocument, protocol = 'cw-html-frame-authoring', roots = new WeakMap<Element, ShadowRoot>()
  const projection = createProjection(doc, readRecord, syncSpeech)
  const listeners = new Set<(event: HtmlFrameTargetEvent) => void>()
  const frameGeometry = frameFactory()
  const children = new Map<HTMLIFrameElement, { route: string; source: string; sources: string[]; ready: boolean; aliasesSent?: boolean; token?: string; deltaState?: boolean; pickAt?: boolean; recordsVersion?: number; sourcesVersion?: number }>()
  let pickId = 0, pendingPick: { frame: HTMLIFrameElement; token: string; route: string } | undefined
  const remoteHandles = new Set<string>(), handles = new WeakMap<Node, string>(), nodes = new Map<string, Node>()
  const selectedRoots = new Map<EventTarget, () => void>()
  const navigation = new WeakMap<HTMLIFrameElement, number>()
  const frameSources = new WeakMap<HTMLIFrameElement, string>()
  const replayUrls = new Map<HTMLIFrameElement, { current?: string; retired: Set<string>; connected: boolean }>()
  let records: Record<string, ComponentAuthorRecord> = {}, sources: HtmlFrameSources = {}
  let recordsVersion = 0, sourcesVersion = 0
  let aliasesRead = false, aliasesInherited = false
  const urlAliases = new Map<string, string>(), aliasUrls = new Map<string, string>()
  const fileAliases = new Map<string, string>(), fileUrls = new Map<string, string>()
  let route = '', sourceChain: string[] = [], base = doc.baseURI, observe = false, editMode = initialControl?.editMode ?? false, visible = initialControl?.visible ?? true
  let locateOnly = initialControl?.locateOnly ?? false
  let adapter: ReturnType<typeof createDomAuthoring> | undefined, disposed = false, scanQueued = false, childrenDirty = false, serial = 0, selected: string | null = null
  let marker: HTMLDivElement | undefined, confirmationScan: string | undefined
  let editingHandle: string | null = null
  let cursorSheet: CSSStyleSheet | undefined, currentCursor = ''
  const cursor = (value: string) => {
    if (value === currentCursor || !('adoptedStyleSheets' in doc) || !win.CSSStyleSheet?.prototype.replaceSync) return
    if (!cursorSheet) { cursorSheet = new win.CSSStyleSheet(); doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, cursorSheet] }
    currentCursor = value; cursorSheet.replaceSync(value ? `html,body,body *{cursor:${value}!important}` : '')
  }
  const confirmed = new Set<string>()
  let selectingText: { node: Node; handle: string; anchor: number } | undefined
  let pointerTarget: { handle: string; pointerId: number } | undefined
  const pausedMedia = new Set<HTMLMediaElement>(), pausedAnimations = new Set<Animation>()
  const token = Math.random().toString(36).slice(2)
  const restore: Array<() => void> = []
  const absolute = (value: string, relativeBase = base) => { try { return new URL(value, relativeBase).href } catch { return value } }
  const fileKey = (value: string) => { const path = value.split(/[?#]/, 1)[0]!; try { return decodeURIComponent(path) } catch { return path } }
  const readAliases = () => {
    if (aliasesRead || aliasesInherited) return
    const element = doc.getElementById('course-data')
    // The bootstrap precedes the data script. Absence while parsing is not a
    // result: the first resource observation/child handshake reads it lazily.
    if (!element) { if (doc.readyState !== 'loading') aliasesRead = true; return }
    if (element.localName !== 'script' || element.getAttribute('type')?.trim().toLowerCase() !== 'application/json') { aliasesRead = true; return }
    try {
      // Export bootstrap retains the decoded payload on its existing data
      // element; avoid serializing a second full copy merely for author aliases.
      const decoded = (element as HTMLElement & { __courseDecodedPayload?: any }).__courseDecodedPayload
      if (!decoded && doc.getElementById('course-resource-pool')) return // file:// byte preparation may still be pending.
      const value = decoded ?? JSON.parse(element.textContent ?? '')
      aliasesRead = true
      if (!['compiled-course-v1', 'compiled-course-v2'].includes(value?.format) || !value.course?.assets || typeof value.course.assets !== 'object' || Array.isArray(value.course.assets)) return
      for (const id of Object.keys(value.course.assets).sort()) {
        const url = value.course.assets[id]?.url
        if (typeof url !== 'string') continue
        const data = /^data:((?:image|audio|video|font)\/[^,;]+|application\/(?:font-woff|vnd\.ms-fontobject))(?:;[^,]*)?;base64,/i.test(url)
        const projected = /^courseware-preview:\/\/[^/]+\/[^/]+\/_embedded\/asset-/i.test(url)
        if ((!data && !projected) || urlAliases.has(url)) continue
        const alias = `cw-resource:${id}`
        urlAliases.set(url, alias); aliasUrls.set(alias, url)
      }
    } catch { if (doc.readyState !== 'loading') aliasesRead = true /* An incomplete parser-owned script can be read on its first later observation. */ }
  }
  const resourceReference = (value: string, relativeBase = doc.baseURI) => {
    readAliases()
    const reference = entryReference(value, relativeBase), key = fileUrls.has(reference) ? reference : fileKey(reference)
    return urlAliases.get(value) ?? urlAliases.get(absolute(value, relativeBase)) ?? fileAliases.get(value) ?? (fileUrls.has(key) ? key : undefined)
  }
  const resolveResource = (value: string) => { readAliases(); return aliasUrls.get(value) ?? fileUrls.get(value) ?? fileUrls.get(fileKey(value)) }
  const matchesResource = (reference: string, live: string, relativeBase = doc.baseURI) => {
    const expected = resolveResource(reference)
    return expected !== undefined && (expected === live || expected === absolute(live, relativeBase)
      || fileUrls.has(fileKey(reference)) && fileKey(entryReference(live, relativeBase)) === fileKey(reference))
  }
  const entryReference = (value: string, relativeBase = doc.baseURI) => {
    try {
      const url = new URL(value, relativeBase), entry = new URL(base)
      if (url.protocol !== entry.protocol || url.host !== entry.host || !url.pathname.startsWith('/')) return url.href
      const directory = entry.pathname.split('/'); directory.pop(); const destination = url.pathname.split('/')
      while (directory.length && destination.length && directory[0] === destination[0]) { directory.shift(); destination.shift() }
      return `${'../'.repeat(directory.length)}${destination.join('/')}${url.search}${url.hash}`
    } catch { return value }
  }
  const registerResources = () => {
    fileAliases.clear(); fileUrls.clear()
    for (const source of Object.values(sources)) for (const key of Object.keys(source.resources ?? {}).sort()) {
      const value = source.resources![key]!
      fileUrls.set(key, value); if (!fileAliases.has(value)) fileAliases.set(value, key)
    }
  }
  const localRect = (node: Node) => {
    const bounds = node.nodeType === 1 ? (node as Element).getBoundingClientRect() : (() => {
      const range = doc.createRange(); range.selectNodeContents(node); const value = range.getBoundingClientRect(); range.detach(); return value
    })()
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
  }
  const allRoots = (): Array<Document | ShadowRoot> => {
    const result: Array<Document | ShadowRoot> = [doc]
    for (let i = 0; i < result.length; i++) for (const host of result[i]!.querySelectorAll('*')) {
      const shadow = roots.get(host) ?? host.shadowRoot
      if (shadow && !result.includes(shadow)) result.push(shadow)
    }
    return result
  }
  const allFrames = () => allRoots().flatMap(root => [...root.querySelectorAll<HTMLIFrameElement>('iframe')])
  const pauseActivity = () => {
    for (const root of allRoots()) {
      for (const media of root.querySelectorAll<HTMLMediaElement>('audio,video')) if (!media.paused) { pausedMedia.add(media); media.pause() }
      for (const animation of root.getAnimations?.() ?? []) if (animation.playState === 'running') { pausedAnimations.add(animation); animation.pause() }
    }
  }
  const activity = () => { if (!visible) pauseActivity() }
  const setVisible = (value: boolean) => {
    const previous = visible; visible = value
    adapter?.setActive(value)
    if (!value) cursor('')
    if (!value) adapter?.suppressText()
    else adapter?.suppressText(editingHandle ? nodes.get(editingHandle) : undefined)
    if (!visible) pauseActivity()
    else if (!previous) {
      for (const media of pausedMedia) if (media.isConnected) void media.play().catch(() => undefined)
      for (const animation of pausedAnimations) if (animation.playState === 'paused') animation.play()
      pausedMedia.clear(); pausedAnimations.clear()
      if (childrenDirty) { childrenDirty = false; syncChildren() }
      schedule()
    }
  }
  const framePath = (frame: HTMLIFrameElement) => {
    const identity = frameGeometry.frameIdentity(frame, true)
    if (identity) return identity
    const parts: string[] = []
    for (let node: Element | null = frame; node;) {
      const parent: Element | null = node.parentElement
      const container: ParentNode = parent ?? node.getRootNode() as ParentNode
      parts.unshift(`${node.localName}:${[...container.children].indexOf(node)}`)
      if (parent) node = parent
      else { const shadow = node.getRootNode() as ShadowRoot; node = shadow.host ?? null; if (node) parts.unshift('#shadow-root') }
    }
    return parts.join('/')
  }
  const isFrame = (node: unknown): node is HTMLIFrameElement => Boolean(node && typeof node === 'object' && (node as Element).localName === 'iframe')
  const isImage = (node: unknown): node is HTMLImageElement => Boolean(node && typeof node === 'object' && (node as Element).localName === 'img')
  const emit = (event: 'targets' | 'edit-targets', targets: HtmlPreviewTargetReport[], intent?: 'select' | 'edit') => {
    if (disposed || !targets.length && event !== 'targets') return
    if (route) win.parent.postMessage({ protocol, type: 'targets', event, targets, ...(intent ? { intent } : {}) }, '*')
    else for (const listener of listeners) listener({ event, targets, ...(intent ? { intent } : {}) })
  }
  const emitSelection = (selection: { handle: string; anchor: number; focus: number; word?: boolean }) => {
    if (disposed) return
    if (route) win.parent.postMessage({ protocol, type: 'selection', ...selection }, '*')
    else for (const listener of listeners) listener({ event: 'selection', ...selection })
  }
  const emitGesture = (gesture: Omit<Extract<HtmlFrameTargetEvent, { event: 'gesture' }>, 'event'>) => {
    if (disposed) return
    if (route) win.parent.postMessage({ protocol, type: 'gesture', ...gesture }, '*')
    else for (const listener of listeners) listener({ event: 'gesture', ...gesture })
  }
  const childState = (frame: HTMLIFrameElement) => {
    const persisted = frame.getAttribute('data-cw-frame-source')
    let source = frameSources.get(frame) ?? persisted ?? frame.getAttribute('src') ?? ''
    if (/^(?:blob:|about:|data:)/i.test(source) || frame.hasAttribute('srcdoc') && !frame.hasAttribute('data-cw-frame-source')) source = ''
    else if (source) source = entryReference(source, persisted ? base : doc.baseURI)
    const path = `${route}/${framePath(frame)}${source ? `@${source}` : ''}`
    return { route: path, source, sources: [...sourceChain, ...(source ? [source] : [])], ready: false }
  }
  const sendState = (frame: HTMLIFrameElement) => {
    const state = children.get(frame)
    if (!state?.ready || !frame.contentWindow) return
    let accessible = false
    try { accessible = Boolean(frame.contentDocument?.documentElement) } catch { /* Opaque sandbox remains opaque. */ }
    readAliases()
    const aliases = !state.aliasesSent && aliasUrls.size ? Object.fromEntries(aliasUrls) : undefined
    if (aliases) state.aliasesSent = true
    const changedRecords = !state.deltaState || state.recordsVersion !== recordsVersion, changedSources = !state.deltaState || state.sourcesVersion !== sourcesVersion
    state.recordsVersion = recordsVersion; state.sourcesVersion = sourcesVersion
    frame.contentWindow.postMessage({ protocol, type: 'state', route: state.route, base, sourcesChain: state.sources,
      ...(changedRecords ? { records } : {}), ...(changedSources ? { sources } : {}),
      observe: !accessible, editMode, visible, locateOnly, ...(aliases ? { aliases } : {}) }, '*')
  }
  const broadcast = (type: string, values: Record<string, unknown> = {}) => {
    for (const [frame, state] of children) if (state.ready) frame.contentWindow?.postMessage({ protocol, type, ...values }, '*')
  }
  const report = (node: Node, hit = false): HtmlPreviewTargetReport | undefined => {
    const value = adapter?.describe(node)
    if (!value) return undefined
    const bounds = localRect(node)
    if (!bounds.width || !bounds.height) return undefined
    let handle = handles.get(node)
    if (!handle) { handle = `html-frame-${token}-${++serial}`; handles.set(node, handle); nodes.set(handle, node) }
    const textStyle = adapter?.textStyle(node)
    const field = node.nodeType === 1 ? node as Element : node.parentElement
    const live = hit && field ? identify(field, node, readRecord) : undefined
    const geometry = adapter?.geometry(node)
    const owner = geometry?.control ? field?.closest('button,a[href],[role="button"],[role="link"],[data-cw-move-anchor]')
      : geometry?.textBlock ? field?.closest('button,div,p,blockquote,h1,h2,h3,h4,h5,h6')
        : field?.localName === 'tspan' ? field.closest('text') : field
    const liveBox = live && geometry && owner ? owner === field ? live : identify(owner, undefined, readRecord) : undefined
    return { handle, kind: value.record.kind, domPath: [], sectionOrder: null,
      rawText: isImage(node) ? node.getAttribute('src') ?? '' : node.nodeValue ?? '', attributeName: isImage(node) ? 'src' : null,
      rect: bounds, scriptCreated: true, authoring: { authorKey: value.authorKey, record: value.record }, bindingStatus: value.bindingStatus,
      geometry, ...(live && { live }), ...(liveBox && { liveBox }), ...(textStyle ? { textStyle } : {}) }
  }
  const draw = () => {
    marker?.remove(); marker = undefined
    if (!editMode || !visible) return
    const root = doc.createElement('div'); root.dataset.htmlPreviewEditMarkers = ''
    root.style.cssText = 'position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;'
    // Match the top-level preview. An outline needs only a visible, selectable
    // node. Defer source binding, geometry and transport until a real hit.
    const owner = adapter
    owner?.withReadScope(() => { for (const node of locateOnly ? owner.targets() : Array.from(confirmed, handle => nodes.get(handle))) {
      if (!node?.isConnected || selected && nodes.get(selected) === node) continue
      const bounds = localRect(node)
      if (!bounds.width || !bounds.height || bounds.x + bounds.width <= 0 || bounds.y + bounds.height <= 0
        || bounds.x >= win.innerWidth || bounds.y >= win.innerHeight || !owner.painted(node)) continue
      const element = doc.createElement('div')
      element.style.cssText = `position:absolute!important;pointer-events:none!important;box-sizing:border-box!important;left:${bounds.x}px!important;top:${bounds.y}px!important;width:${bounds.width}px!important;height:${bounds.height}px!important;border:1px dashed rgba(37,99,235,.55)!important;`
      root.append(element)
    } })
    if (root.childElementCount) { doc.documentElement.append(root); marker = root }
  }
  const scan = () => {
    scanQueued = false
    if (!adapter || !editMode || !visible || disposed) return
    attachEvents()
    if (locateOnly) { draw(); return }
    const targets = adapter.scan().flatMap(value => { const target = report(value.node); return target ? [target] : [] })
    for (let start = 0; start < targets.length; start += 64) emit('edit-targets', targets.slice(start, start + 64))
    draw()
  }
  const schedule = () => {
    if (scanQueued || disposed || !visible || !editMode || !adapter) return
    scanQueued = true; win.requestAnimationFrame(scan)
  }
  const previewMoves: PreviewTranslations = new WeakMap()
  const previewGeometry: HtmlFrameAuthoringBridge['previewGeometry'] = (authorKey, geometry) => {
    // The host draws the moving selection. A child only needs to repaint its
    // other hints on release or a real change (including layout and reflow).
    adapter?.previewGeometry(authorKey, geometry ?? null, locateOnly ? previewMoves : undefined)
    broadcast('preview', { authorKey, geometry })
    if (!locateOnly) draw()
    else if (!geometry) schedule()
  }
  const targetAt = (x: number, y: number, intent: 'select' | 'edit', pressed: boolean) => {
    if (!adapter) return
    const node = adapter.hit(x, y, intent)?.node
    const value = node && report(node, true)
    if (!value) return
    const offset = node && caretFactory(doc, node, x, y)
    if (pressed) selectingText = node && offset !== undefined ? { node, handle: value.handle, anchor: offset } : undefined
    if (offset !== undefined) value.selection = { anchor: offset, focus: offset, ...(intent === 'edit' ? { word: true } : {}) }
    return value
  }
  const clicked = (event: Event, point?: { x: number; y: number }, intent: 'select' | 'edit' = event.type === 'dblclick' ? 'edit' : 'select') => {
    const pointer = event as MouseEvent
    if (!adapter || !editMode || !visible || pointer.button !== 0) return
    const value = targetAt(point?.x ?? pointer.clientX, point?.y ?? pointer.clientY, intent, true)
    if (!value) {
      if (intent === 'select') { selected = null; emit('targets', [], 'select') }
      return
    }
    selected = value.handle; if (locateOnly) schedule(); else draw()
    emit('targets', [value], intent)
    event.preventDefault(); event.stopImmediatePropagation()
    if (value.geometry && value.authoring) return value.handle
  }
  // Accessible child documents keep the top preview's author target owner;
  // opaque children report through their existing local adapter and bridge.
  const releaseInput = inputFactory(doc, {
    editing: event => {
      if (event?.type === 'click' && !event.isTrusted && event.target === Reflect.get(win, Symbol.for('guoling.preview.turn'))) return false
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      return !disposed && (owner ? owner.editing(event) : editMode && visible)
    },
    select: (point, event) => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      return owner?.editing() ? owner.select(point, event) : clicked(event, point, 'select')
    },
    edit: (point, event) => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      if (owner?.editing()) owner.edit?.(point, event)
      else clicked(event, point, 'edit')
    },
    contentEditing: (point, event) => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      if (owner?.editing()) return owner.contentEditing?.(point, event) ?? false
      return Boolean(editingHandle && nodes.get(editingHandle) === adapter?.hit?.(point.x, point.y, 'edit')?.node)
    },
    gesture: (point, event, phase, dragHandle) => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      if (owner?.editing()) { owner.gesture?.(point, event, phase, dragHandle); return }
      if (phase === 'start') {
        pointerTarget = dragHandle && dragHandle === selected && nodes.get(dragHandle)?.isConnected
          ? { handle: dragHandle, pointerId: (event as PointerEvent).pointerId ?? 0 } : undefined
      }
      if (!pointerTarget) return
      emitGesture({ ...pointerTarget, phase, x: point.x, y: point.y,
        shift: (event as MouseEvent).shiftKey === true, alt: (event as MouseEvent).altKey === true })
      if (phase === 'end' || phase === 'cancel') pointerTarget = undefined
    },
    hover: point => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      if (owner?.editing()) { owner.hover?.(point); return }
      const node = adapter?.hit?.(point.x, point.y, editingHandle ? 'edit' : 'select')?.node, handle = node && handles.get(node)
      cursor(node && handle !== editingHandle && adapter?.geometry(node) ? 'move' : handle && handle === editingHandle ? 'text' : 'default')
    },
    extend: (point, event) => {
      const owner = (win as Window & { __cwHtmlPreviewInputOwner?: Parameters<typeof inputFactory>[1] }).__cwHtmlPreviewInputOwner
      if (owner?.editing()) owner.extend?.(point, event)
      else if (selectingText && editMode && visible) {
        const focus = caretFactory(doc, selectingText.node, point.x, point.y)
        if (focus !== undefined) emitSelection({ handle: selectingText.handle, anchor: selectingText.anchor, focus })
      }
    },
  })
  restore.push(releaseInput)
  function attachEvents(): void {
    const current = new Set<EventTarget>(adapter?.roots() ?? [])
    for (const [root, release] of selectedRoots) if (!current.has(root)) { release(); selectedRoots.delete(root) }
    for (const root of current) if (!selectedRoots.has(root)) {
      root.addEventListener('click', clicked, true); root.addEventListener('dblclick', clicked, true)
      for (const type of ['play', 'animationstart', 'transitionrun']) root.addEventListener(type, activity, true)
      selectedRoots.set(root, () => { root.removeEventListener('click', clicked, true); root.removeEventListener('dblclick', clicked, true)
        for (const type of ['play', 'animationstart', 'transitionrun']) root.removeEventListener(type, activity, true) })
    }
  }
  const configureAdapter = () => {
    adapter?.dispose(); adapter = undefined
    confirmed.clear(); selected = null; selectingText = undefined; draw()
    if (!observe || !doc.documentElement) { attachEvents(); return }
    adapter = factory(doc.documentElement, { records: () => records,
      scope: { 'html:frame': route, 'html:sources': JSON.stringify(sourceChain) }, shadowRoot: host => roots.get(host) ?? host.shadowRoot,
      resourceReference: value => resourceReference(value) ?? entryReference(value), resolveResource: value => resolveResource(value) ?? absolute(value),
      matchesResource: (value, live) => matchesResource(value, live) || absolute(value) === absolute(live, doc.baseURI), onChange: schedule })
    adapter.setActive(visible)
    attachEvents(); schedule()
  }
  // Serialized callbacks lose the launcher's keepNames closure, including
  // when a nested document is created later from a Blob.
  const sourceScript = () => `(()=>{const __name=fn=>fn;(${installHtmlFrameAuthoring.toString()})((${factory.toString()}),undefined,(${inputFactory.toString()}),true,(${captureFactory.toString()}),(${frameFactory.toString()}),(${caretFactory.toString()}),(${identify.toString()}),(${createProjection.toString()}),(${readRecord.toString()}),(${scopeStyles.toString()}),(${syncSpeech.toString()}));})();`
  // The portable bootstrap has no module loader; retain the shared srcset
  // candidate semantics here rather than splitting data URL commas.
  const mapSrcset = (srcset: string, resolve: (value: string) => string | undefined) => {
    let cursor = 0, copied = 0, result = ''
    while (cursor < srcset.length) {
      while (cursor < srcset.length && /[\s,]/.test(srcset[cursor]!)) cursor++
      const start = cursor
      while (cursor < srcset.length && !/\s/.test(srcset[cursor]!)) cursor++
      let end = cursor
      while (end > start && srcset[end - 1] === ',') end--
      if (end === start) continue
      result += srcset.slice(copied, start) + (resolve(srcset.slice(start, end)) ?? srcset.slice(start, end)); copied = end
      if (end < cursor) continue
      let depth = 0
      while (cursor < srcset.length) {
        const character = srcset[cursor++]
        if (character === '(') depth++
        else if (character === ')') depth--
        else if (character === ',' && depth === 0) break
      }
    }
    return result + srcset.slice(copied)
  }
  // This bridge also runs inside newly created Blobs without the host scanner.
  // A script before the author's <head> opens an implicit head and drops the
  // real tag's attributes. Consume only leading markup, including quoted '>'.
  const bootstrapOffset = (html: string) => {
    const leading = /\s+|<!--[\s\S]*?-->|<(?:!doctype|html|head)(?=[\s/>])(?:[^"'>]|"[^"]*"|'[^']*')*>/iy
    let at = 0
    while (leading.test(html)) at = leading.lastIndex
    return at
  }
  const decorate = (html: string, sourceBase = doc.baseURI, resources?: Record<string, string>) => {
    let at = bootstrapOffset(html)
    if (/^<script\b[^>]*\bid=["']cw-html-frame-bootstrap["']/i.test(html.slice(at, at + 1024))) return html
    let authoredBase = false
    if (/<base\b/i.test(html) || resources && Object.keys(resources).length) {
      const parsed = new win.DOMParser().parseFromString(html, 'text/html'), baseElement = parsed.querySelector('base[href]')
      let effectiveBase = sourceBase
      if (baseElement) {
        effectiveBase = absolute(baseElement.getAttribute('href')!, sourceBase)
        baseElement.setAttribute('href', effectiveBase); authoredBase = true
      }
      if (resources) {
        const reference = (value: string) => { const key = entryReference(value, effectiveBase); return resources[key] ?? resources[fileKey(key)] }
        const css = (value: string) => value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
          (original, double: string, single: string, bare: string) => { const next = reference(double ?? single ?? bare); return next ? `url("${next}")` : original })
          .replace(/(@import\s+)(["'])(.*?)\2/gi, (original, prefix: string, quote: string, value: string) => { const next = reference(value); return next ? `${prefix}${quote}${next}${quote}` : original })
        for (const element of parsed.querySelectorAll('link[rel~="stylesheet"],img,source,audio,video,track,input[type="image"]')) {
          for (const attribute of ['src', 'href', 'poster']) if (element.hasAttribute(attribute)) {
            const next = reference(element.getAttribute(attribute)!); if (next) {
              element.setAttribute(attribute, next)
              if (element.localName === 'link' && attribute === 'href') element.removeAttribute('integrity')
            }
          }
          // Only local candidates are rewritten; descriptors and data URLs retain their carriers.
          if (element.hasAttribute('srcset')) element.setAttribute('srcset', mapSrcset(element.getAttribute('srcset')!, reference))
        }
        for (const element of parsed.querySelectorAll('[style]')) element.setAttribute('style', css(element.getAttribute('style')!))
        for (const element of parsed.querySelectorAll('style')) element.textContent = css(element.textContent ?? '')
      }
      const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? ''
      html = doctype + parsed.documentElement.outerHTML
      at = bootstrapOffset(html)
    }
    const safeScript = sourceScript().replace(/<\/script/gi, '<\\/script')
    const escapedBase = sourceBase.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    const prefix = `<script id="cw-html-frame-bootstrap">${safeScript}</script>${authoredBase ? '' : `<base href="${escapedBase}">`}`
    return html.slice(0, at) + prefix + html.slice(at)
  }
  const blobCapture = captureFactory(win, decorate), blobs = blobCapture?.entries ?? new Map<string, HtmlBlobCaptureEntry>()
  const nativeCreate = blobCapture?.nativeCreate ?? win.URL.createObjectURL?.bind(win.URL), nativeRevoke = blobCapture?.nativeRevoke ?? win.URL.revokeObjectURL?.bind(win.URL)
  const releaseReplay = (frame: HTMLIFrameElement, includeCurrent: boolean) => {
    const owned = replayUrls.get(frame)
    if (!owned) return
    for (const url of owned.retired) nativeRevoke?.(url)
    owned.retired.clear()
    if (includeCurrent) {
      if (owned.current) nativeRevoke?.(owned.current)
      replayUrls.delete(frame)
    }
  }
  const retireReplay = (frame: HTMLIFrameElement, next?: string) => {
    let owned = replayUrls.get(frame)
    if (!owned && !next) return
    if (!owned) { owned = { retired: new Set(), connected: frame.isConnected }; replayUrls.set(frame, owned) }
    if (owned.current && owned.current !== next) owned.retired.add(owned.current)
    owned.current = next
  }
  const nativeSetAttribute = win.Element.prototype.setAttribute
  const srcDescriptor = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'src')
  const srcdocDescriptor = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'srcdoc')
  const setFrameSource = (frame: HTMLIFrameElement, value: string, apply: (url: string) => void) => {
    const ticket = (navigation.get(frame) ?? 0) + 1; navigation.set(frame, ticket)
    const blob = blobs.get(value), material = sources[entryReference(value)]
    if (!/^(?:blob:|about:|data:)/i.test(value)) frameSources.set(frame, value)
    const navigate = (url: string, replay = false) => {
      // Software srcdoc is a replay carrier, not a permanent override of the
      // author's subsequent src navigation. Authored srcdoc retains its semantics.
      const software = frame.hasAttribute('data-cw-frame-source')
      retireReplay(frame, replay ? url : undefined)
      apply(url)
      if (software) { frame.removeAttribute('srcdoc'); frame.removeAttribute('data-cw-frame-source') }
    }
    if (blob) {
      void blob.ready.then(url => { if (!disposed && !blob.revoked && navigation.get(frame) === ticket) navigate(url) })
    } else if (material && nativeCreate) {
      const url = nativeCreate(new win.Blob([decorate(material.html, absolute(material.base), material.resources)], { type: 'text/html' }))
      navigate(url, true)
    } else navigate(value)
  }
  if (srcDescriptor?.set) {
    Object.defineProperty(win.HTMLIFrameElement.prototype, 'src', { ...srcDescriptor, set(this: HTMLIFrameElement, value: string) { setFrameSource(this, String(value), url => srcDescriptor.set!.call(this, url)) } })
    restore.push(() => Object.defineProperty(win.HTMLIFrameElement.prototype, 'src', srcDescriptor))
  }
  if (srcdocDescriptor?.set) {
    Object.defineProperty(win.HTMLIFrameElement.prototype, 'srcdoc', { ...srcdocDescriptor, set(this: HTMLIFrameElement, value: string) {
      navigation.set(this, (navigation.get(this) ?? 0) + 1); retireReplay(this)
      srcdocDescriptor.set!.call(this, decorate(String(value)))
    } })
    restore.push(() => Object.defineProperty(win.HTMLIFrameElement.prototype, 'srcdoc', srcdocDescriptor))
  }
  win.Element.prototype.setAttribute = function (name, value) {
    if (isFrame(this) && name.toLowerCase() === 'src') { setFrameSource(this, String(value), url => nativeSetAttribute.call(this, name, url)); return }
    if (isFrame(this) && name.toLowerCase() === 'srcdoc') {
      navigation.set(this, (navigation.get(this) ?? 0) + 1); retireReplay(this)
      nativeSetAttribute.call(this, name, decorate(String(value))); return
    }
    nativeSetAttribute.call(this, name, value)
  }
  restore.push(() => { win.Element.prototype.setAttribute = nativeSetAttribute })
  const originalAttach = win.Element.prototype.attachShadow
  win.Element.prototype.attachShadow = function (init) { const shadow = originalAttach.call(this, init); roots.set(this, shadow); schedule(); return shadow }
  restore.push(() => { win.Element.prototype.attachShadow = originalAttach })
  const syncChildren = () => {
    const current = new Set(allFrames())
    for (const frame of children.keys()) if (!current.has(frame)) children.delete(frame)
    for (const [frame, owned] of replayUrls) {
      if (current.has(frame)) owned.connected = true
      else if (owned.connected) { navigation.set(frame, (navigation.get(frame) ?? 0) + 1); releaseReplay(frame, true) }
    }
    for (const frame of current) if (!children.has(frame)) {
      children.set(frame, childState(frame))
      frame.addEventListener('load', () => { if (!disposed && children.has(frame)) {
        releaseReplay(frame, false)
        const previous = children.get(frame)!
        children.set(frame, { ...childState(frame), token: previous.token, aliasesSent: previous.aliasesSent })
        frame.contentWindow?.postMessage({ protocol, type: 'hello-request' }, '*')
      } })
      frame.contentWindow?.postMessage({ protocol, type: 'hello-request' }, '*')
    }
  }
  const through = (path: string | undefined, child: string) => path === child || path?.startsWith(child + '/')
  // A descendant's history belongs to its route. A remount of this document
  // must never apply it to a local element with the same selector and value.
  let forwarded: ReturnType<typeof createProjection> | undefined
  const sheets = new Map<string, FrameStyleChange>()
  const forward = (change?: Projection, format?: GeneratedFormat, handle?: string, style?: FrameStyleChange, previewKey?: string) => {
    forwarded ??= createProjection(doc, readRecord, syncSpeech)
    if (change) forwarded.remember(change, change.before, change.after, true)
    if (format) forwarded.rememberFormat(format)
    if (style) {
      // A remounted frame starts with its original sheet, not the previous
      // intermediate drag. Undoing the last change retires the projection.
      const expected = sheets.get(style.frame)?.expected ?? style.expected
      if (style.css === expected) sheets.delete(style.frame)
      else sheets.set(style.frame, { ...style, expected })
    }
    for (const [frame, state] of children) if (state.ready && through(change?.frame ?? format?.frame ?? style?.frame, state.route))
      frame.contentWindow?.postMessage({ protocol, type: 'project', change, format, handle, style, previewKey }, '*')
  }
  const mismatch = (handle: string) => {
    if (route) win.parent.postMessage({ protocol, type: 'patch-mismatch', handle }, '*')
    else for (const listener of listeners) listener({ event: 'patch-mismatch', handle })
  }
  const message = (event: MessageEvent) => {
    const value = event.data
    if (disposed || value?.protocol !== protocol || typeof value.type !== 'string') return
    if (event.source === win.parent && win.parent !== win) {
      if (value.type === 'hello-request') { win.parent.postMessage({ protocol, type: 'hello', token, deltaState: true, pickAt: true }, '*'); return }
      if (value.type === 'pick') {
        if (!adapter || !editMode || !visible || !route || value.route !== route || value.token !== token
          || !Number.isSafeInteger(value.pickId) || !Number.isFinite(value.x) || !Number.isFinite(value.y)
          || (value.intent !== 'select' && value.intent !== 'edit')) return
        // Resolve an authoring target only. Never dispatch a click or start a drag in the work.
        const target = targetAt(value.x, value.y, value.intent, false)
        win.parent.postMessage({ protocol, type: 'targets', event: 'targets', targets: target ? [target] : [],
          intent: target ? value.intent : 'select', pickId: value.pickId }, '*')
        return
      }
      if (value.type === 'state') {
        const changed = route !== value.route || observe !== value.observe
        const changedRecords = Object.hasOwn(value, 'records'), changedSources = Object.hasOwn(value, 'sources')
        route = value.route; sourceChain = value.sourcesChain ?? []; base = value.base
        if (changedRecords) { records = value.records ?? {}; recordsVersion++ }
        if (changedSources) { sources = value.sources ?? {}; sourcesVersion++; registerResources() }
        if (value.aliases && typeof value.aliases === 'object' && !Array.isArray(value.aliases)) {
          aliasesInherited = true; aliasUrls.clear(); urlAliases.clear()
          for (const [alias, url] of Object.entries(value.aliases)) if (alias.startsWith('cw-resource:') && typeof url === 'string') {
            aliasUrls.set(alias, url); urlAliases.set(url, alias)
          }
          for (const state of children.values()) state.aliasesSent = false
        }
        observe = Boolean(value.observe)
        if (editMode !== Boolean(value.editMode) || locateOnly !== Boolean(value.locateOnly)) {
          confirmed.clear(); confirmationScan = undefined; selected = null
          selectingText = undefined; editingHandle = null; pointerTarget = undefined
        }
        locateOnly = Boolean(value.locateOnly)
        editMode = Boolean(value.editMode); setVisible(Boolean(value.visible))
        if (!editMode) cursor('')
        // A hidden or read-only child will not schedule another marker pass.
        if (!editMode || !visible) draw()
        if (changed) configureAdapter(); else if (changedRecords) adapter?.refresh()
        if (visible) schedule()
        if (visible) syncChildren(); else childrenDirty = true
        for (const frame of children.keys()) { const previous = children.get(frame)!; children.set(frame, { ...childState(frame), ready: previous.ready,
          aliasesSent: previous.aliasesSent, token: previous.token, deltaState: previous.deltaState, pickAt: previous.pickAt,
          recordsVersion: previous.recordsVersion, sourcesVersion: previous.sourcesVersion }); sendState(frame) }
        return
      }
      if (value.type === 'confirm') { applyConfirmation(value.handles, value.scanId); return }
      if (value.type === 'project') {
        const destination = value.change?.frame ?? value.format?.frame ?? value.style?.frame
        if (!route || typeof destination !== 'string') return
        if (destination.startsWith(route + '/')) {
          forward(value.change, value.format, value.handle, value.style, value.previewKey)
          return
        }
        if (value.style) {
          const { frame, expected, css }: FrameStyleChange = value.style
          if (frame !== route || typeof css !== 'string') return
          // Retire the temporary transform in the same task that applies this
          // frame's CSS. History and remounted frames never replay the key.
          if (typeof value.previewKey === 'string') adapter?.previewGeometry(value.previewKey, null)
          const old = doc.getElementById('gl-live-style')
          if (old && !(old instanceof win.HTMLStyleElement)) return mismatch(value.handle)
          const actual = old?.textContent ?? ''
          if (actual === css) return
          if (actual !== expected) return mismatch(value.handle)
          if (!css) old?.remove()
          else {
            const sheet = old ?? doc.createElement('style')
            sheet.id = 'gl-live-style'
            sheet.textContent = css
            if (!old) (doc.head ?? doc.documentElement).prepend(sheet)
            scopeStyles(sheet, readRecord)
          }
        } else if (value.format) {
          const format: GeneratedFormat = value.format
          if (!route || format.frame !== route) return
          const styled = projection.applyFormat(format)
          const target = styled && !value.replay && report(styled, true)
          if (target) emit('targets', [target], 'select')
        } else {
          const change: Projection = value.change
          if (!route || change?.frame !== route || typeof change.after !== 'string') return
          // A page may have repainted while the source edit was in flight.
          // Only an active, connected hit requires immediate confirmation.
          // History for an unmounted scene remains pending until it returns.
          const selected = nodes.get(value.handle)
          if (selected?.isConnected && (selected !== projection.find(change) || change.restore && projection.legacyReader()))
            return mismatch(value.handle)
          projection.remember(change, change.before, change.after)
          projection.apply(change)
          if (selected?.isConnected && (selected.nodeType === 3 ? selected.nodeValue : (selected as Element).getAttribute('src')) !== change.after)
            return mismatch(value.handle)
        }
        // Observe text and image writes only while there is an edit to replay.
        observer.observe(doc, { subtree: true, childList: true, ...(projection.active()
          ? { characterData: true, attributes: true, attributeFilter: projection.attributes() } : {}) })
        adapter?.refresh(); schedule()
        return
      }
      if (value.type === 'select') {
        selected = nodes.has(value.handle) ? value.handle : null
        editingHandle = selected && value.editing === true && value.editable ? selected : null
        adapter?.suppressText(editingHandle ? nodes.get(editingHandle) : undefined)
        if (locateOnly) schedule(); else draw()
        broadcast('select', { handle: value.handle, editable: value.editable, editing: value.editing === true }); return
      }
      if (value.type === 'preview') { previewGeometry(value.authorKey, value.geometry); return }
    }
    const frame = allFrames().find(frame => frame.contentWindow === event.source)
    if (!frame) return
    if (!children.has(frame)) children.set(frame, childState(frame))
    if (value.type === 'patch-mismatch' && remoteHandles.has(value.handle)) return mismatch(value.handle)
    if (value.type === 'hello') {
      const state = children.get(frame)!
      if (state.token !== value.token) { state.token = value.token; state.aliasesSent = false; state.deltaState = false; state.recordsVersion = undefined; state.sourcesVersion = undefined }
      state.deltaState = value.deltaState === true
      state.pickAt = value.pickAt === true
      state.ready = true; sendState(frame)
      for (const change of forwarded?.changes.values() ?? []) if (through(change.frame, state.route))
        frame.contentWindow?.postMessage({ protocol, type: 'project', change }, '*')
      for (const format of forwarded?.formats.values() ?? []) if (through(format.frame, state.route))
        frame.contentWindow?.postMessage({ protocol, type: 'project', format, replay: true }, '*')
      for (const style of sheets.values()) if (through(style.frame, state.route))
        frame.contentWindow?.postMessage({ protocol, type: 'project', style }, '*')
      return
    }
    if (value.type === 'selection' && typeof value.handle === 'string'
      && Number.isSafeInteger(value.anchor) && value.anchor >= 0 && Number.isSafeInteger(value.focus) && value.focus >= 0) {
      emitSelection({ handle: value.handle, anchor: value.anchor, focus: value.focus, ...(value.word === true ? { word: true } : {}) })
      return
    }
    if (value.type === 'gesture' && typeof value.handle === 'string' && ['start', 'update', 'end', 'cancel'].includes(value.phase)
      && Number.isSafeInteger(value.pointerId) && value.pointerId >= 0 && Number.isFinite(value.x) && Number.isFinite(value.y)) {
      const map = frameGeometry.frameMatrix(frame)
      if (!map) return
      emitGesture({ handle: value.handle, phase: value.phase, pointerId: value.pointerId,
        x: map[0] * value.x + map[2] * value.y + map[4], y: map[1] * value.x + map[3] * value.y + map[5],
        shift: value.shift === true, alt: value.alt === true })
      return
    }
    if (value.type === 'targets' && (value.event === 'targets' || value.event === 'edit-targets') && Array.isArray(value.targets)) {
      if (value.pickId !== undefined) {
        const state = children.get(frame)
        if (!pendingPick || pendingPick.frame !== frame || value.pickId !== pickId
          || !state?.ready || state.token !== pendingPick.token || state.route !== pendingPick.route) return
      }
      if (value.event === 'targets') pendingPick = undefined
      const map = frameGeometry.frameMatrix(frame)
      if (!map) return
      const targets = value.targets.slice(0, 64).map((target: HtmlPreviewTargetReport) => {
        remoteHandles.add(target.handle)
        const rect = frameGeometry.transformRect(target.rect, map)
        const geometry = target.geometry
        const parent = geometry?.parentToInstance
        const textStyle = frameGeometry.transformTextStyle(target.textStyle, map)
        return { ...target, rect, ...(textStyle ? { textStyle } : {}),
          ...(geometry && parent ? { geometry: { ...geometry, parentToInstance: frameGeometry.multiply(map, parent) } } : {}) }
      }) as HtmlPreviewTargetReport[]
      emit(value.event, targets, value.intent === 'edit' ? 'edit' : value.intent === 'select' ? 'select' : undefined)
    }
  }
  const applyConfirmation = (handles: string[], scanId?: string) => {
    if (locateOnly) {
      // A saved, older child may still send full scans.
      if (handles.length) broadcast('confirm', { handles, scanId })
      return
    }
    if (scanId !== undefined && scanId !== confirmationScan) { confirmed.clear(); confirmationScan = scanId }
    for (const handle of handles) if (nodes.has(handle)) confirmed.add(handle)
    draw(); broadcast('confirm', { handles, scanId })
  }
  win.addEventListener('message', message)
  const observer = new win.MutationObserver(changes => {
    if (route && projection.active()) {
      projection.remount(changes)
      if (!changes.some(change => change.type === 'childList')) return
    }
    const software = (node: Node) => node.nodeType === 1 && (node as Element).hasAttribute('data-html-preview-edit-markers')
    if (changes.every(change => software(change.target) || change.type === 'childList'
      && [...change.addedNodes, ...change.removedNodes].every(software))) return
    if (!visible) {
      childrenDirty = true
      for (const [frame, owned] of replayUrls) {
        if (frame.isConnected) owned.connected = true
        else if (owned.connected) { navigation.set(frame, (navigation.get(frame) ?? 0) + 1); releaseReplay(frame, true); children.delete(frame) }
      }
      return
    }
    syncChildren(); schedule()
  })
  observer.observe(doc, { subtree: true, childList: true })
  win.addEventListener('scroll', schedule, true)
  win.addEventListener('resize', schedule)
  const api: HtmlFrameAuthoringBridge = {
    domFactory: factory,
    setRecords(value) { records = value; recordsVersion++; adapter?.refresh(); for (const frame of children.keys()) sendState(frame); schedule() },
    setSources(value) { sources = value; sourcesVersion++; registerResources(); for (const frame of children.keys()) sendState(frame) },
    setEditMode(value, local = false) { if (editMode !== value || locateOnly !== local) { confirmed.clear(); confirmationScan = undefined; selectingText = undefined; editingHandle = null; pointerTarget = undefined; pendingPick = undefined }
      locateOnly = local
      editMode = value; if (!value) { adapter?.suppressText(); cursor('') }; for (const frame of children.keys()) sendState(frame); schedule(); draw() },
    setVisibility(value) { if (!value) pendingPick = undefined; setVisible(value); for (const frame of children.keys()) sendState(frame); draw() },
    refresh() { adapter?.refresh(); syncChildren(); for (const frame of children.keys()) sendState(frame); schedule() },
    confirm(handles, scanId) { applyConfirmation(handles, scanId) },
    select(handle, editable, editing = false) {
      selected = nodes.has(handle ?? '') ? handle : null; editingHandle = selected && editable && editing ? selected : null
      adapter?.suppressText(editingHandle ? nodes.get(editingHandle) : undefined); draw(); broadcast('select', { handle, editable, editing })
    },
    previewGeometry,
    isRemoteHandle(handle) { return remoteHandles.has(handle) },
    pickFrameAt(frame, x, y, intent) {
      pendingPick = undefined
      if (!frame || !editMode || !visible || disposed || !frame.contentWindow) return false
      const state = children.get(frame)
      if (!state?.ready || !state.pickAt || !state.token || frame.contentDocument?.documentElement) return false
      const local = frameGeometry.pointInFrame(frame, x, y)
      if (!local) return false
      pendingPick = { frame, token: state.token, route: state.route }
      frame.contentWindow.postMessage({ protocol, type: 'pick', token: state.token, route: state.route,
        ...local, intent, pickId: ++pickId }, '*')
      return true
    },
    projectFormat(format) { forward(undefined, format) },
    projectStyle(style, handle, previewKey) { forward(undefined, undefined, handle, style, previewKey) },
    project(address, expected, next, handle) { forward({ ...address, before: expected, after: next }, undefined, handle) },
    onTargets(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    shadowRoot(host) { return roots.get(host) ?? host.shadowRoot },
    resourceReference,
    resolveResource,
    matchesResource,
    controlState: () => ({ editMode, visible, ...(locateOnly && { locateOnly }) }),
    dispose() {
      if (cursorSheet) doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(sheet => sheet !== cursorSheet)
      if (disposed) return; disposed = true; observer.disconnect(); win.removeEventListener('message', message)
      win.removeEventListener('scroll', schedule, true); win.removeEventListener('resize', schedule)
      for (const release of selectedRoots.values()) release(); adapter?.dispose(); marker?.remove()
      blobCapture?.dispose()
      for (const frame of replayUrls.keys()) releaseReplay(frame, true)
      for (const release of restore.reverse()) release(); children.clear(); listeners.clear(); nodes.clear(); selectedRoots.clear()
      pausedMedia.clear(); pausedAnimations.clear(); confirmed.clear(); selectingText = undefined
      if (win.__cwHtmlFrameAuthoring === api) delete win.__cwHtmlFrameAuthoring
    },
  }
  win.__cwHtmlFrameAuthoring = api
  try {
    const stored = JSON.parse(doc.getElementById('cw-html-authoring-records')?.textContent ?? '{}')
    records = stored.records ?? {}; sources = stored.sources ?? {}; registerResources()
  } catch { /* Source validation reports malformed author data separately. */ }
  syncChildren()
  if (win.parent !== win) win.parent.postMessage({ protocol, type: 'hello', token, deltaState: true, pickAt: true }, '*')
  return api
}

export function htmlFrameAuthoringBootstrapSource(): string {
  return `(()=>{const __name=fn=>fn;(${installHtmlFrameAuthoring.toString()})(${domAuthoringFactorySource(false)},undefined,(${installAuthoringInputArbitration.toString()}),true,(${installHtmlBlobCapture.toString()}),(${createAuthoringFrameGeometry.toString()}),(${authoringCaretOffset.toString()}),(${liveTarget.toString()}),(${createHtmlProjection.toString()}),(${liveReactRecord.toString()}),(${scopeLiveStyles.toString()}),(${syncReadAloud.toString()}));})();`.replace(/<\/script/gi, '<\\/script')
}

export function htmlFrameBase(tokens: readonly HtmlSourceToken[]) {
  return tokens.find(token => token.kind === 'start-tag' && token.name === 'base'
    && token.attributes?.some(attribute => attribute.name === 'href'))?.attributes?.find(attribute => attribute.name === 'href')
}

export function relativeHtmlFrameReference(target: URL, parent: URL) {
  const from = parent.pathname.split('/').slice(0, -1), to = target.pathname.split('/')
  while (from.length && to.length > 1 && from[0] === to[0]) { from.shift(); to.shift() }
  const relative = '../'.repeat(from.length) + to.join('/')
  return (relative || './') + target.search + target.hash
}

/** A native srcdoc inherits the embedding page's base. Keep local CSS,
 * scripts, images and nested pages relative to the original child instead. */
export function inlineHtmlFrameSource(child: string, target: URL, parent: URL) {
  const tokens = scanHtmlSource(child).tokens, base = htmlFrameBase(tokens)
  const original = base?.decodedValue ?? ''
  if (/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(original.trim())) return child
  const href = relativeHtmlFrameReference(new URL(original || target.href, target), parent)
  if (base?.valueSpan) {
    const { start, end } = base.valueSpan
    const encoded = escapeHtmlAttribute(href, base.quote || '"')
    return child.slice(0, start) + (base.quote ? encoded : '"' + encoded + '"') + child.slice(end)
  }
  const head = tokens.find(token => token.kind === 'start-tag' && token.name === 'head')
  const document = tokens.find(token => token.kind === 'start-tag' && token.name === 'html')
  const at = head?.span.end ?? document?.span.end ?? /^\s*<!doctype[^>]*>/i.exec(child)?.[0].length ?? 0
  return child.slice(0, at) + '<base href="' + escapeHtmlAttribute(href, '"') + '">' + child.slice(at)
}

/** Inject the same ordinary DOM bridge before authored scripts, retaining source outside software additions. */
export function decorateHtmlFrameAuthoring(source: string, bootstrap = htmlFrameAuthoringBootstrapSource(), options: { sources?: HtmlFrameSources; base?: string; resources?: Record<string, string> } = {},
  changes?: Array<{ from: number; to: number; inserted: number }>, preparedTokens?: readonly import('./htmlSourceScanner').HtmlSourceToken[]): string {
  const marker = 'cw-html-frame-bootstrap'
  const tokens = preparedTokens ?? scanHtmlSource(source).tokens
  const installed = source.includes(marker) ? indexHtmlElements(source, tokens).elements
    .filter(element => element.name === 'script' && element.id === marker && element.endTag) : []
  const patches: Array<{ start: number; end: number; value: string }> = []
  // A saved bridge is software-owned. Refresh only its script body so the new
  // realm guard still precedes authored listeners, retaining its original tag.
  for (const element of installed) if (source.slice(element.content.start, element.content.end) !== bootstrap) {
    patches.push({ ...element.content, value: bootstrap })
  }
  const logicalRoot = 'https://cw-html-entry.invalid/'
  let logicalBase = new URL(options.base || '.', logicalRoot)
  const originalBase = htmlFrameBase(tokens)
  if (originalBase?.valueSpan) {
    const href = originalBase.decodedValue ?? decodeHtmlEntities(source.slice(originalBase.valueSpan.start, originalBase.valueSpan.end))
    try { logicalBase = new URL(href, logicalBase) } catch { /* Preserve an unusable authored base unchanged. */ }
  }
  const entryPath = (value: string) => {
    try { const url = new URL(value, logicalBase); return url.origin === new URL(logicalRoot).origin ? url.pathname.slice(1) + url.search + url.hash : url.href } catch { return value }
  }
  const resource = (value: string) => {
    const key = entryPath(value), path = key.split(/[?#]/, 1)[0]!
    let decoded = path; try { decoded = decodeURIComponent(path) } catch { /* Unusable escapes retain their authored reference. */ }
    return options.resources?.[key] ?? options.resources?.[decoded]
  }
  const css = (value: string) => value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
    (original, double: string, single: string, bare: string) => { const next = resource(double ?? single ?? bare); return next ? `url("${next}")` : original })
    .replace(/(@import\s+)(["'])(.*?)\2/gi, (original, prefix: string, quote: string, value: string) => { const next = resource(value); return next ? `${prefix}${quote}${next}${quote}` : original })
  if (options.resources) for (const token of tokens) {
    if (token.kind === 'raw-text' && token.rawKind === 'style') {
      const value = css(source.slice(token.span.start, token.span.end)); patches.push({ ...token.span, value }); continue
    }
    if (token.kind !== 'start-tag') continue
    for (const attribute of token.attributes ?? []) {
      if (!attribute.valueSpan) continue
      const original = attribute.decodedValue ?? decodeHtmlEntities(source.slice(attribute.valueSpan.start, attribute.valueSpan.end))
      let value: string | undefined
      if (attribute.name === 'style') value = css(original)
      else if (['img', 'source', 'audio', 'video', 'track', 'input'].includes(token.name ?? '')) {
        if (attribute.name === 'srcset') value = mapSrcsetUrls(original, resource)
        else if (['src', 'poster'].includes(attribute.name)) value = resource(original)
      } else if (token.name === 'link' && attribute.name === 'href'
        && token.attributes?.some(value => value.name === 'rel' && /(?:^|\s)stylesheet(?:\s|$)/i.test(value.decodedValue ?? ''))) value = resource(original)
      if (value === undefined || value === original) continue
      const quote = attribute.quote || '"', encoded = value.replace(/&/g, '&amp;').replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&#39;')
      patches.push(attribute.quote ? { ...attribute.valueSpan, value: encoded } : { start: attribute.span.start, end: attribute.valueSpan.end, value: `${attribute.rawName}="${encoded}"` })
      if (token.name === 'link' && attribute.name === 'href') {
        const integrity = token.attributes?.find(value => value.name === 'integrity')
        if (integrity) patches.push({ start: integrity.span.start, end: integrity.valueSpan ? integrity.valueSpan.end + (integrity.quote ? 1 : 0) : integrity.span.end, value: '' })
      }
    }
  }
  let frameIndex = -1
  for (const token of tokens) if (token.kind === 'start-tag' && token.name === 'iframe') {
    frameIndex++
    const attribute = token.attributes?.find(attribute => attribute.name === 'srcdoc')
    const software = token.attributes?.find(attribute => attribute.name === 'data-cw-frame-source')
    const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
    const name = token.attributes?.find(a => a.name === 'name')?.decodedValue
    const identity = id ? 'id:' + encodeURIComponent(id) : name ? 'name:' + encodeURIComponent(name) : undefined
    const existing = token.attributes?.find(a => a.name === 'data-cw-frame-key')
    if (!attribute?.valueSpan || software) {
      const src = token.attributes?.find(attribute => attribute.name === 'src')
      const reference = src?.decodedValue ?? (src?.valueSpan ? decodeHtmlEntities(source.slice(src.valueSpan.start, src.valueSpan.end)) : '')
      const key = reference && entryPath(reference), material = key && options.sources?.[key]
      if (!material) {
        // Two frames can load the same file and trade places before a click.
        // Stamp the original source position only in the instrumented preview.
        if (src && reference && !software && !existing && !/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(reference.trim())) {
          patches.push({ start: src.span.start, end: src.span.start,
            value: `data-cw-frame-key="${identity ?? 'frame:' + frameIndex}" ` })
        }
        continue
      }
      const child = decorateHtmlFrameAuthoring(material.html, bootstrap, { ...options, base: material.base, resources: material.resources })
      const withBase = inlineHtmlFrameSource(child, new URL(material.base, logicalRoot), logicalBase)
      const encoded = withBase.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      if (attribute?.valueSpan) patches.push({ start: attribute.span.start, end: attribute.valueSpan.end + (attribute.quote ? 1 : 0), value: `${attribute.rawName}="${encoded}"` })
      else patches.push({ start: token.span.end - (token.selfClosing ? 2 : 1), end: token.span.end - (token.selfClosing ? 2 : 1), value: ` srcdoc="${encoded}"` })
      if (!software) patches.push({ start: token.span.end - (token.selfClosing ? 2 : 1), end: token.span.end - (token.selfClosing ? 2 : 1),
        value: ` data-cw-frame-source="${key.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"` })
      continue
    }
    const original = attribute.decodedValue ?? decodeHtmlEntities(source.slice(attribute.valueSpan.start, attribute.valueSpan.end))
    const decorated = decorateHtmlFrameAuthoring(original, bootstrap, options)
    const key = identity ?? 'srcdoc:' + frameIndex
    if (existing && existing.decodedValue !== key) patches.push({ start: existing.span.start,
      end: existing.valueSpan ? existing.valueSpan.end + (existing.quote ? 1 : 0) : existing.span.end, value: `data-cw-frame-key="${key}"` })
    if (decorated === original && existing) continue
    const quote = attribute.quote || '"'
    const encoded = decorated.replace(/&/g, '&amp;').replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&#39;')
    const stamp = existing ? '' : `data-cw-frame-key="${key}" `
    patches.push({ start: attribute.span.start, end: attribute.valueSpan.end + (attribute.quote ? 1 : 0),
      value: `${stamp}${attribute.rawName}=${quote}${encoded}${quote}` })
  }
  const head = tokens.find(token => token.kind === 'start-tag' && token.name === 'head')
  const html = tokens.find(token => token.kind === 'start-tag' && token.name === 'html')
  const doctype = /^\s*<!doctype[^>]*>/i.exec(source)
  const at = head?.span.end ?? html?.span.end ?? doctype?.[0].length ?? 0
  if (!installed.length) patches.push({ start: at, end: at, value: `<script id="${marker}">${bootstrap}</script>` })
  for (const patch of patches.sort((a, b) => b.start - a.start)) {
    if (source.slice(patch.start, patch.end) === patch.value) continue
    source = source.slice(0, patch.start) + patch.value + source.slice(patch.end)
    changes?.push({ from: patch.start, to: patch.end, inserted: patch.value.length })
  }
  return source
}
