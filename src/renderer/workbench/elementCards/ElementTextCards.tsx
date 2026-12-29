import { DismissibleError } from '../../ui/DismissibleError'
import { Sparkles } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { QuickBarButton } from '../../editing/quickbar/SelectionQuickBar'
import type { ExecutionSelectionTarget } from '../../../shared/workbench/executionDesktop'
import { workbenchSelection } from '../SelectionContextController'
import { ElementAiCard } from './ElementAiCard'
import { elementCards, keptCurrentText, useVisibleCards, type AnyElementCardView, type ElementCardView, type TextCardStart } from './elementCardController'
import './elementCards.css'
import { selectElementCardField } from './elementCardSelection'
import { canvasCardLayout } from './canvasCardLayout'

/** What a text card starts from: the selected range, a name for it, and what the range holds now. */
export type { TextCardStart }

export type CardTargetView = NonNullable<ReturnType<typeof workbenchSelection.targetView>> & {
  retainCard?(target: ExecutionSelectionTarget): (() => void) | undefined
}

export { textCardLabel } from './elementCardController'

const textAnchors = new Map<string, { documentId: string; node: HTMLElement; target: string; selectionIdentity: string; stable?: boolean; focusFrom?: Element }>()
const anchorChanged = 'guoling:text-card-anchor-changed'
let rebindKey: string | null = null
const rebindListeners = new Set<() => void>()
const subscribeRebind = (listener: () => void) => { rebindListeners.add(listener); return () => { rebindListeners.delete(listener) } }
const requestedRebind = () => rebindKey
function setRebind(key: string | null) {
  if (rebindKey === key) return
  rebindKey = key
  for (const listener of rebindListeners) listener()
}
function attachAnchor(key: string, node: HTMLElement | null, target?: ExecutionSelectionTarget, selectionIdentity?: string, stable = false, documentId = '') {
  if (node && target && selectionIdentity) textAnchors.set(key, { documentId, node, target: JSON.stringify(target), selectionIdentity, stable })
  else textAnchors.delete(key)
  window.dispatchEvent(new Event(anchorChanged))
}
function locateTarget(card: ElementCardView): { node: HTMLElement | null; rect: DOMRect | null } {
  const target = card.target, registered = workbenchSelection.targetView(card.documentId)
  if (registered) {
    if (card.epoch !== undefined && card.revision !== undefined && registered.matches?.(card.epoch, card.revision) === false)
      return { node: null, rect: null }
    const measured = registered.rect(target, card.group)
    if (measured || target.kind === 'html-author-field') return { node: registered.root(), rect: measured }
  }
  const anchor = [...document.querySelectorAll<HTMLElement>('[data-element-card-anchor]')].find(node => node.dataset.elementCardAnchor === card.key)
  if (anchor) return { node: anchor, rect: anchor.getBoundingClientRect() }
  const linked = textAnchors.get(card.key)
  if (linked && !linked.node.isConnected) { textAnchors.delete(card.key); return { node: null, rect: null } }
  return { node: linked?.node ?? null, rect: linked?.node.isConnected ? linked.node.getBoundingClientRect() : null }
}
export function cardPosition(card: ElementCardView, node: HTMLElement | null, rect: DOMRect | null, width: number, height: number) {
  const viewportWidth = window.innerWidth, viewportHeight = window.innerHeight
  let clip = { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight }
  let hidden = false
  for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor)
    if (style.display === 'none' || style.visibility === 'hidden') hidden = true
    if (/(auto|scroll|hidden|clip)/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) {
      const box = ancestor.getBoundingClientRect()
      clip = { left: Math.max(clip.left, box.left), top: Math.max(clip.top, box.top), right: Math.min(clip.right, box.right), bottom: Math.min(clip.bottom, box.bottom) }
    }
  }
  const visible = Boolean(rect && node?.isConnected && !hidden && rect.width > 0 && rect.height > 0
    && rect.bottom > clip.top && rect.top < clip.bottom && rect.right > clip.left && rect.left < clip.right)
  if (!visible || !rect) return null
  const below = rect.bottom + 8
  // Leave room for the result badge above the text. A short window can
  // fit the card beside the selection even if neither vertical gap is tall enough.
  const above = rect.top - height - 22
  const fitsBelow = below + height <= viewportHeight - 8
  let left = rect.left
  if (!fitsBelow && above < 8) {
    if (rect.left >= width + 16) left = rect.left - width - 8
    else if (rect.right + width + 16 <= viewportWidth) left = rect.right + 8
  }
  const top = fitsBelow || above < 8 ? below : above
  return { left: Math.max(8, Math.min(left, viewportWidth - width - 8)), top: Math.max(8, Math.min(top, viewportHeight - height - 8)),
    target: { left: Math.max(rect.left, clip.left), top: Math.max(rect.top, clip.top), width: Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left), height: Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top) } }
}

/** An editor that replaces its selection popover on commit can anchor the card to a persistent control. */
export function openTextCard(value: TextCardStart, anchor: HTMLElement | null, selectionIdentity: string,
  stable = true, rect = anchor?.getBoundingClientRect()) {
  const documentId = value.capture.documentId
  const position = { left: rect?.left ?? 24, top: (rect?.bottom ?? 24) + 8 }
  const requested = rebindKey ? elementCards.view(rebindKey) : null
  let key: string
  if (requested?.kind === 'text') {
    elementCards.rebindText(requested.key, { documentId, ...value, anchor: position })
    key = requested.key
    setRebind(null)
  } else {
    if (rebindKey) setRebind(null)
    const same = elementCards.texts().find(card => card.documentId === documentId && card.textLost === null
      && elementCards.matchesTextCapture(card.key, value.capture, value.contentOutput?.htmlElement))
    key = same?.key ?? elementCards.openText({ documentId, ...value, anchor: position })
    if (same) elementCards.revealText(key, position)
  }
  attachAnchor(key, anchor, value.target, selectionIdentity, stable, documentId)
  return key
}

/**
 * The quick bar's "AI 修改" for selected text in a Markdown, text or HTML document: it opens a text card
 * under the bar. The card stays until it is closed, so follow-ups and undo keep working while the AI changes the
 * text; selecting text again later opens a new card.
 */
export function TextAiButton({ documentId, selectionIdentity, start, disabledReason }: {
  documentId: string; selectionIdentity: string; start(): Promise<TextCardStart>; disabledReason?: string | null
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const latestIdentity = useRef(selectionIdentity); latestIdentity.current = selectionIdentity
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const node = anchor.current
    for (const [key, linked] of textAnchors) if (linked.node === node && linked.selectionIdentity !== selectionIdentity) attachAnchor(key, null)
  }, [selectionIdentity])
  useEffect(() => {
    const node = anchor.current
    return () => {
      if (!node) return
      for (const [key, linked] of textAnchors) if (linked.node === node && !linked.stable) attachAnchor(key, null)
    }
  }, [])
  return <span ref={anchor} className="selection-quick-bar__anchor">
    <QuickBarButton label="AI 修改" text="AI 修改" icon={<Sparkles size={14} />} disabled={Boolean(disabledReason)} onClick={() => {
      setError('')
      const openingIdentity = selectionIdentity
      const requestedKey = rebindKey
      const selection = window.getSelection()
      const selectedNode = selection?.rangeCount ? selection.getRangeAt(0).commonAncestorContainer : null
      const selectedElement = selectedNode instanceof HTMLElement ? selectedNode : selectedNode?.parentElement
      const root = workbenchSelection.targetView(documentId)?.root()
      const textAnchor = root && selectedElement && root.contains(selectedElement)
        ? selectedElement.closest<HTMLElement>('.ProseMirror p,.ProseMirror h1,.ProseMirror h2,[data-block-id],.cm-line') : null
      const rect = anchor.current?.getBoundingClientRect()
      void start().then(value => {
        if (latestIdentity.current !== openingIdentity || value.capture.documentId !== documentId || requestedKey !== rebindKey) throw new Error('选区已变化，请重新选中文字再试。')
        // Finishing an inline HTML edit unmounts the quick bar. The preview stays registered.
        const html = value.target.kind === 'html-author-field' ? root : null
        const owner = html ?? textAnchor
        const key = openTextCard(value, owner ?? anchor.current, openingIdentity, Boolean(owner), rect)
        const linked = textAnchors.get(key), focused = document.activeElement
        if (linked && html && focused && (focused === html.closest('.html-preview-pane') || focused === html || anchor.current?.contains(focused))) {
          linked.focusFrom = focused
          focused.addEventListener('blur', () => { delete linked.focusFrom }, { once: true })
        }
      }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
        .finally(() => { if (requestedKey && rebindKey === requestedKey) setRebind(null) })
    }} />
    {error && <><span role="alert" className="selection-quick-bar__notice" title={error}>{error}</span>
      <QuickBarButton label="关闭提示" text="×" onClick={() => setError('')} /></>}
  </span>
}

type CanvasPlacement = ReturnType<typeof canvasCardLayout>['panels'][string]

function TextCardPanel({ card, canvas }: { card: ElementCardView; canvas?: CanvasPlacement | null }) {
  const holder = useRef<HTMLDivElement>(null)
  const pendingRebind = useSyncExternalStore(subscribeRebind, requestedRebind, () => null) === card.key
  const [position, setPosition] = useState<ReturnType<typeof cardPosition>>(null)
  const targetView: CardTargetView | undefined = useSyncExternalStore(workbenchSelection.subscribe, () => workbenchSelection.targetView(card.documentId))
  const field = card.target.kind === 'html-author-field' ? card.target : undefined
  useEffect(() => {
    if (field) return targetView?.retainCard?.(field)
  }, [targetView, field?.authorKey, field?.field, field?.source?.from, field?.source?.to])
  const [detached, setDetached] = useState(false)
  const [selectionError, setSelectionError] = useState('')
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (pendingRebind || event.composedPath().includes(holder.current!) || (event.target as HTMLElement)?.closest?.('.element-text-card,.element-text-card-drafts,.selection-quick-bar,.region-draft__bar,.region-draft__trigger,.region-draft__preview,.visual-region-dialog,.visual-region-menu')) return
      // Only cancelling a selection in the original editor ends idle interaction; navigation merely hides it.
      const owner = locateTarget(card).node?.closest('.workspace,.document-editor,.ProseMirror,.cm-editor')
      if (owner?.contains(event.target as Node) && !(canvas !== undefined && (card.draft.trim() || card.attachments.length || card.regionBusy))) elementCards.dismiss(card.key)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [card.key, card.target, pendingRebind, canvas !== undefined, Boolean(card.draft.trim() || card.attachments.length || card.regionBusy)])
  useEffect(() => {
    if (canvas !== undefined) return
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    let observed: HTMLElement | null = null
    function update() {
      const target = locateTarget(card)
      if (target.node !== observed) { if (observed) resize?.unobserve(observed); observed = target.node; if (observed) resize?.observe(observed) }
      const box = holder.current?.getBoundingClientRect()
      const next = cardPosition(card, target.node, target.rect, box?.width || 320, box?.height || 300)
      // A live selection can scroll outside its clipping ancestor while the
      // author is still drafting. Do not expose another tab's hidden card.
      setDetached(!target.node && !target.rect || !next && Boolean(target.node?.isConnected
        && target.rect?.width && target.rect.height && getComputedStyle(target.node).visibility === 'visible'))
      setPosition(current => JSON.stringify(current) === JSON.stringify(next) ? current : next)
    }
    const observer = new MutationObserver(update); observer.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('scroll', update, true); window.addEventListener('resize', update); window.addEventListener(anchorChanged, update)
    update()
    return () => { observer.disconnect(); resize?.disconnect(); document.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); window.removeEventListener(anchorChanged, update) }
  }, [card.key, card.epoch, card.revision, JSON.stringify(card.target), card.textLost, pendingRebind, targetView, canvas !== undefined])
  const htmlText = card.kind === 'text' && card.target.kind === 'html-author-field' && card.target.field === 'text'
  const latest = card.entries.length > card.textStart ? card.entries.at(-1) : undefined
  const completed = htmlText
    ? card.entries.slice(card.textStart).some(entry => entry.change?.state === 'applied' && !entry.change.unavailable)
    : card.entries.some(entry => ['completed', 'partial'].includes(entry.state) && !keptCurrentText(card, entry))
  // Editing the field can retire its preview anchor while the original request is still in flight.
  const preview = htmlText && !position ? targetView?.root() : null
  const missingField = preview?.isConnected
  const recovering = missingField && (latest?.state === 'partial' || latest?.state === 'failed'
    || latest?.state === 'completed' && Boolean(card.draft.trim()))
  const waiting = missingField && latest?.state === 'running' && !card.question && !card.approval
  const selectResult = () => {
    setSelectionError('')
    void selectElementCardField(card)
      .catch(error => setSelectionError(error instanceof Error ? error.message : '结果暂不可定位，请重新选择。'))
  }
  const fallback = card.anchor && (pendingRebind || recovering || waiting || detached && (card.draft.trim() || card.attachments.length || card.regionBusy)) ? { ...card.anchor } : null
  if (fallback) {
    const { width, height } = holder.current?.getBoundingClientRect() ?? { width: 320, height: 300 }
    if (preview && (recovering || waiting || pendingRebind)) {
      // Leave the original side of the preview free for selecting the edited text again.
      const frame = preview.getBoundingClientRect()
      fallback.left = fallback.left < frame.left + frame.width / 2 ? frame.right - (width || 320) - 8 : frame.left + 8
      fallback.top = frame.top + 8
    }
    if (pendingRebind) {
      const quickBar = document.querySelector('[data-selection-quick-bar]')?.getBoundingClientRect()
      if (quickBar && quickBar.bottom > fallback.top && quickBar.top < fallback.top + height)
        fallback.top = quickBar.bottom + 8
    }
    fallback.left = Math.max(8, Math.min(fallback.left, window.innerWidth - width - 8))
    fallback.top = Math.max(8, Math.min(fallback.top, window.innerHeight - height - 8))
  }
  const placement = canvas === undefined ? position ?? fallback : canvas
  const highlight = canvas === undefined ? position : canvas
  const linked = textAnchors.get(card.key)
  useLayoutEffect(() => {
    // The frame can report its rectangle after the panel has mounted hidden.
    if (!position || !linked?.focusFrom) return
    const from = linked.focusFrom
    delete linked.focusFrom
    if (document.activeElement === from)
      holder.current?.querySelector<HTMLTextAreaElement>('.element-ai-card__form > textarea')?.focus({ preventScroll: true })
  }, [linked, position])
  function close() {
    if (pendingRebind) setRebind(null)
    if (card.kind !== 'text') return elementCards.dismiss(card.key, true)
    const panel = holder.current
    const editor = card.target.kind === 'html-author-field' && panel?.contains(document.activeElement)
      ? targetView?.root()?.closest<HTMLElement>('.html-preview-pane') : null
    void elementCards.closeText(card.key).then(() => {
      if (editor?.isConnected && (document.activeElement === document.body || panel?.contains(document.activeElement)))
        editor.focus({ preventScroll: true })
    }).catch(() => undefined)
  }
  return <>
    {completed && highlight && <>
      <span className="element-card-result-highlight" aria-hidden="true" style={highlight.target} />
      <button type="button" className="element-card-result-select" aria-label={`选中 AI 修改结果：${card.label}`} style={{ left: highlight.target.left, top: highlight.target.top }} onClick={selectResult}>AI</button>
    </>}
    <div ref={holder} className="element-text-card" data-element-card-key={card.key} data-canvas={canvas !== undefined || undefined}
      style={canvas === null ? { visibility: 'hidden', left: 0, top: 0 } : placement ? { left: placement.left, top: placement.top, width: canvas?.width, maxHeight: canvas?.maxHeight }
      : card.question?.question.compareText ? { right: 12, bottom: 12 } : { display: 'none' }}
      role="dialog" aria-label={`AI 修改：${card.label}`}>
      <DismissibleError message={selectionError} onDismiss={() => setSelectionError('')} />
      {pendingRebind ? <div className="element-text-card__binding" role="status">请重新选中文字，再点“AI 修改”保留当前输入。</div>
        : card.textLost ? <div className="element-text-card__binding" role="status">原文字已改变，请重新选择要修改的文字。</div>
        : recovering ? <div className="element-text-card__binding" role="status">
          {latest.change?.state === 'none' && !latest.change.unavailable ? '本次未修改选区。' : '原选区暂时无法定位。'}点“重选”后重新选择当前文字。
        </div>
        : waiting ? <div className="element-text-card__binding" role="status">原选区暂时无法定位。任务仍在进行，可在此停止。</div>
        : fallback && <div className="element-text-card__binding" role="status">原选区暂不在视图中，修改要求已保留。</div>}
      <ElementAiCard cardKey={card.key} capture={card.kind === 'element' ? () => elementCards.captureCurrent(card.key) : undefined}
        onRebind={card.kind === 'text' ? () => setRebind(card.key) : undefined}
        onClose={close} />
    </div>
  </>
}

/** A preview hit can outlive the quick bar that opened it. Keep the short task
 * in the document layer, so editing or rerendering the page cannot close it. */
function HtmlLocationPanel({ card }: { card: AnyElementCardView }) {
  const holder = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = holder.current!
    const place = () => {
      const { width, height } = node.getBoundingClientRect()
      node.style.left = Math.max(8, Math.min(card.anchor?.left ?? 24, window.innerWidth - width - 8)) + 'px'
      node.style.top = Math.max(8, Math.min(card.anchor?.top ?? 24, window.innerHeight - height - 8)) + 'px'
    }
    place()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    resize?.observe(node)
    window.addEventListener('resize', place)
    return () => { resize?.disconnect(); window.removeEventListener('resize', place) }
  }, [card.anchor])
  const close = () => { void elementCards.closeTransient(card.key).catch(() => undefined) }
  return <div ref={holder} className="element-text-card" data-element-card-key={card.key}
    role="dialog" aria-label={`AI 修改：${card.label}`} onKeyDownCapture={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || card.busy) return
      event.stopPropagation()
      elementCards.dismiss(card.key)
    }}>
    <ElementAiCard cardKey={card.key} onClose={close} />
  </div>
}

function cardDraftButton(card: AnyElementCardView, restore: () => void) {
  return <button key={card.key} type="button" aria-label={`恢复 AI 草稿：${card.label}`}
    title={[card.label, card.draft].filter(Boolean).join(' · ')} onClick={restore}>
    <span>{card.label}</span><small>{card.draft ||
      (card.question || card.approval ? '等待你的确认' : card.regionBusy ? '正在准备选区' : card.attachments.length
        ? `${card.attachments.length} 个选区` : card.busy ? 'AI 任务进行中' : '查看任务结果')}</small>
  </button>
}

function courseCard(card: ElementCardView) {
  return card.target.kind === 'course-instance' || card.target.kind === 'course-surface'
}

// All open panels share the same canvas. Fitting a draft to the available space
// must not dismiss the underlying conversation or reset selection permissions.
function CanvasCards({ cards, viewport }: { cards: ElementCardView[]; viewport: HTMLElement }) {
  const [layout, setLayout] = useState<ReturnType<typeof canvasCardLayout>>({ panels: {} })
  const preferred = useRef('')
  const restoring = useRef('')
  const signature = JSON.stringify(cards.map(card => [card.key, card.dismissed]))
  useLayoutEffect(() => {
    const nodes = new Map([...document.querySelectorAll<HTMLElement>('.element-text-card[data-canvas]')]
      .map(node => [node.dataset.elementCardKey, node]))
    function update(event?: Event | ResizeObserverEntry[] | MutationRecord[]) {
      const requested = event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : undefined
      const active = document.activeElement?.closest<HTMLElement>('[data-element-card-key]')?.dataset.elementCardKey
      if (requested && requested !== restoring.current) restoring.current = ''
      preferred.current = requested ?? (restoring.current || active || preferred.current)
      const items = cards.map(card => ({
        key: card.key, dismissed: card.dismissed,
        rect: workbenchSelection.targetView(card.documentId)?.rect(card.target, card.group) ?? null,
        height: nodes.get(card.key)?.getBoundingClientRect().height || 250,
      })).sort((a, b) => Number(b.key === preferred.current) - Number(a.key === preferred.current))
      const selection = viewport.querySelector('.glx-inline-outline, .glx-surface-selection')
      const tools = viewport.parentElement?.querySelector('.glx-surface-floating')
      const next = canvasCardLayout(viewport.getBoundingClientRect(), items, selection?.getBoundingClientRect(), tools?.getBoundingClientRect())
      setLayout(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    resize?.observe(viewport)
    for (const node of nodes.values()) resize?.observe(node)
    const mutations = new MutationObserver(update)
    mutations.observe(viewport.parentElement ?? viewport, { subtree: true, attributes: true,
      attributeFilter: ['style', 'hidden', 'data-selected'], childList: true })
    window.addEventListener(anchorChanged, update)
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    update()
    return () => {
      resize?.disconnect(); mutations.disconnect()
      window.removeEventListener(anchorChanged, update)
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
    }
  }, [viewport, signature])
  useLayoutEffect(() => {
    const key = restoring.current
    if (!key || !layout.panels[key]) return
    const panel = [...document.querySelectorAll<HTMLElement>('[data-element-card-key]')].find(node => node.dataset.elementCardKey === key)
    if (!panel) return
    restoring.current = ''
    panel.querySelector('textarea')?.focus({ preventScroll: true })
  }, [layout])
  const restore = (card: ElementCardView) => {
    // A different page has no local rectangle until select has navigated back to it.
    const view = workbenchSelection.targetView(card.documentId)
    if (!view?.select(card.target, card.group)) return
    restoring.current = card.key
    elementCards.reveal(card.key)
    window.dispatchEvent(new CustomEvent(anchorChanged, { detail: card.key }))
  }
  return <>
    {cards.filter(card => !card.dismissed).map(card =>
      <TextCardPanel key={card.key} card={card} canvas={layout.panels[card.key] ?? null} />)}
    {layout.strip && <div className="element-text-card-drafts" data-canvas aria-label="已收起的修改要求" style={layout.strip}>
      {cards.filter(card => !layout.panels[card.key]).map(card => cardDraftButton(card, () => restore(card)))}
    </div>}
  </>
}

/** Floats visible text cards; folded unsent cards remain in their original lifetime. */
export function ElementTextCardLayer() {
  const cards = useVisibleCards()
  const html = elementCards.htmlLocations()
  const surfaceId = cards.find(courseCard)?.documentId
  const viewport = useSyncExternalStore(workbenchSelection.subscribe,
    () => surfaceId ? workbenchSelection.targetView(surfaceId)?.root() : undefined)
  useEffect(() => {
    const prune = () => {
      let changed = false
      for (const [key, anchor] of textAnchors) if (!elementCards.view(key) || !anchor.node.isConnected) {
        textAnchors.delete(key); changed = true
      }
      if (changed) window.dispatchEvent(new Event(anchorChanged))
    }
    const close = workbenchSelection.subscribeDocumentClosed(documentId => {
      for (const [key, anchor] of textAnchors) if (anchor.documentId === documentId) textAnchors.delete(key)
      if (rebindKey && elementCards.view(rebindKey)?.documentId === documentId) setRebind(null)
      window.dispatchEvent(new Event(anchorChanged))
    })
    const stop = elementCards.subscribe(prune)
    return () => { stop(); close() }
  }, [])
  const canvas = viewport?.matches('.glx-surface-viewport') ? viewport : null
  const ordinary = cards.filter(card => !courseCard(card) || viewport && !canvas)
  const drafts = [...ordinary, ...html].filter(card => card.dismissed)
  return createPortal(<>
    {canvas && <CanvasCards cards={cards.filter(courseCard)} viewport={canvas} />}
    {html.filter(card => !card.dismissed).map(card => <HtmlLocationPanel key={card.key} card={card} />)}
    {ordinary.filter(card => !card.dismissed).map(card => <TextCardPanel key={card.key} card={card} />)}
    {drafts.length > 0 && <div className="element-text-card-drafts" aria-label="已收起的修改要求">
      {drafts.map(card => cardDraftButton(card, () => elementCards.reveal(card.key)))}
    </div>}
  </>, document.body)
}
