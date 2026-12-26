import type { Node as ProseMirrorNode } from 'prosemirror-model'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view'
import { planWordPages, wordPaginationSettings, type WordPageBlock, type WordPaginationInspection, type WordPaginationLayout } from './wordPaginationModel'

export type WordPaginationOptions = {
  read(): { enabled: boolean; version: string; inspection: WordPaginationInspection | null; suspended?: boolean }
  changed(layout: WordPaginationLayout): void
}
type PaginationState = { document: ProseMirrorNode; decorations: DecorationSet; layout: WordPaginationLayout }
export const wordPaginationKey = new PluginKey<PaginationState>('word-editing-pagination')
const refreshers = new WeakMap<EditorView, () => void>()
export function refreshWordPagination(view: EditorView | undefined) { if (view) refreshers.get(view)?.() }
const empty = (version: string, reason: string, status: 'waiting' | 'continuous' = 'continuous'): WordPaginationLayout => ({ status, reason, version, pages: [], spaces: [] })

function measure(view: EditorView, request: ReturnType<WordPaginationOptions['read']>): WordPaginationLayout {
  if (!request.enabled) return empty(request.version, '连续正文编辑；可随时开启分页编辑或查看版式预览。')
  const settings = wordPaginationSettings(request.inspection)
  if ('reason' in settings) return empty(request.version, settings.reason)
  if (view.dom.ownerDocument.fonts?.status === 'loading') return empty(request.version, '正在等待字体载入后计算分页。', 'waiting')
  const geometry = settings.geometry, rectangle = view.dom.getBoundingClientRect(), scale = rectangle.width / geometry.contentWidth
  if (!view.dom.isConnected || !Number.isFinite(scale) || scale <= 0 || rectangle.height === 0) return empty(request.version, '正在等待正文显示后计算分页。', 'waiting')
  const win = view.dom.ownerDocument.defaultView!
  const blocks: WordPageBlock[] = [], tops: number[] = []
  let reason: string | undefined, waiting = false
  view.state.doc.forEach((node, from) => {
    if (reason) return
    if (!['paragraph', 'table'].includes(node.type.name)) { reason = '文稿包含复杂原件容器，继续连续编辑；可使用版式预览。'; return }
    const safe = (value: ProseMirrorNode) => value.attrs.paginationSafe === true && value.attrs.editable !== false && !value.attrs.sectionBreakAfter
    if (node.type.name === 'paragraph' ? !safe(node) : (() => { let invalid = false; node.descendants(child => { if (child.type.name === 'paragraph' && (!safe(child) || child.attrs.style?.pageBreakBefore || child.attrs.style?.keepNext)) invalid = true }); return invalid })()) {
      reason = '正文含尚未确认分页布局的对象或结构，继续连续编辑；原件完整保留，可使用版式预览。'; return
    }
    if (node.type.name === 'table' && !request.inspection?.body?.some(block => block.type === 'table' && block.index === node.attrs.tableIndex && block.simple)) {
      reason = '此表格需要复杂布局，继续连续编辑；可使用版式预览。'; return
    }
    const dom = view.nodeDOM(from)
    if (!(dom instanceof view.dom.ownerDocument.defaultView!.HTMLElement)) { reason = '正在等待正文节点显示后计算分页。'; waiting = true; return }
    const box = dom.getBoundingClientRect(), style = win.getComputedStyle(dom)
    // Chrome's PM cursor workaround appends a source-less IMG after an inline
    // widget. It is editor chrome, not a document image awaiting decoding.
    const images = [...dom.querySelectorAll('img')].filter(image => !image.classList.contains('ProseMirror-separator'))
    if (!box.height) { reason = '正在等待正文尺寸稳定后计算分页。'; waiting = true; return }
    if (box.left < rectangle.left - scale || box.right > rectangle.right + scale || [...images, ...dom.querySelectorAll('table')].some(child => { const bounds = child.getBoundingClientRect(); return bounds.width / scale > geometry.contentWidth + 1 })) {
      reason = '有图片或表格超过一页正文宽度，继续连续编辑；可使用版式预览。'; return
    }
    for (const image of images) {
      if (!image.complete) { reason = '正在等待行内图片载入后计算分页。'; waiting = true; return }
      if (!image.naturalWidth) { reason = '行内图片暂未能完整显示，继续连续编辑。'; return }
    }
    blocks.push({ from, to: from + node.nodeSize, height: box.height / scale, before: Number.parseFloat(style.marginTop) || 0, after: Number.parseFloat(style.marginBottom) || 0,
      ...(node.type.name === 'paragraph' ? { breakBefore: node.attrs.style?.pageBreakBefore === true, keepNext: node.attrs.style?.keepNext === true } : {}) })
    tops.push((box.top - rectangle.top) / scale)
  })
  if (reason) return empty(request.version, reason, waiting ? 'waiting' : 'continuous')
  const existingSpaces = new Map(wordPaginationKey.getState(view.state)?.decorations.find().map(value => [value.from, Number(value.spec.wordPageSpace)] as const) ?? [])
  // Check one gap against the previous rendered edge. Summing fractional CSS
  // margins and page spacers from the first paragraph accumulates rounding
  // until adding the page spacers itself makes an otherwise valid layout fail.
  let bottom = 0, after = 0
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index], height = existingSpaces.get(block.from)
    const gap = height === undefined ? Math.max(after, block.before) : after + height + block.before
    if (Math.abs(tops[index] - bottom - gap) > 1) return empty(request.version, '当前正文间距无法稳定落在页内，继续连续编辑；可使用版式预览。')
    bottom = tops[index] + block.height; after = block.after
  }
  return planWordPages(blocks, geometry, request.version)
}

function gapDecorations(document: ProseMirrorNode, layout: WordPaginationLayout) {
  return DecorationSet.create(document, layout.spaces.map(space => Decoration.widget(space.pos, view => {
    const element = view.dom.ownerDocument.createElement('div')
    element.className = 'office-word-page-space'; element.contentEditable = 'false'; element.setAttribute('aria-hidden', 'true')
    element.dataset.wordPageSpace = String(space.page + 1); element.style.height = `${space.height}px`
    return element
  }, { key: `page:${space.page}:${space.height.toFixed(4)}`, wordPageSpace: space.height, side: -1, ignoreSelection: true, stopEvent: () => true })))
}

export function preserveWordCaretPosition(view: EditorView, change: () => void) {
  const viewport = view.dom.closest<HTMLElement>('.office-leaf-scroll')
  let anchor: number | undefined
  if (viewport && view.hasFocus()) {
    try { anchor = view.coordsAtPos(view.state.selection.head).top } catch { /* The DOM may be hidden. */ }
  }
  change()
  if (anchor !== undefined && viewport) {
    try { viewport.scrollTop += view.coordsAtPos(view.state.selection.head).top - anchor } catch { /* Selection remains owned by PM. */ }
  }
}

/** Page gaps are view decorations. Every transaction this plugin sends has no
 * document steps and cannot reach the Office writer or create History entries. */
export function wordPagination(options: WordPaginationOptions) {
  return new Plugin<PaginationState>({ key: wordPaginationKey,
    state: {
      init: (_, state) => ({ document: state.doc, decorations: DecorationSet.empty, layout: empty(options.read().version, '正在计算编辑分页。', 'waiting') }),
      apply(transaction, previous) {
        const next = transaction.getMeta(wordPaginationKey) as { document: ProseMirrorNode; layout: WordPaginationLayout } | undefined
        if (next?.document === transaction.doc) return { document: transaction.doc, layout: next.layout, decorations: gapDecorations(transaction.doc, next.layout) }
        if (!transaction.docChanged) return previous
        const boundaries = new Set<number>(); transaction.doc.forEach((_node, offset) => boundaries.add(offset))
        const mapped = previous.decorations.map(transaction.mapping, transaction.doc).find().filter(value => boundaries.has(value.from))
        return { document: transaction.doc, decorations: DecorationSet.create(transaction.doc, mapped), layout: { ...previous.layout, pending: true } }
      },
    },
    props: { decorations: state => wordPaginationKey.getState(state)?.decorations, attributes: { 'data-word-pagination-flow': 'true' } },
    view(view) {
      const win = view.dom.ownerDocument.defaultView!, document = view.dom.ownerDocument
      let frame: number | undefined, destroyed = false, pointerDown = false, composing = false, notified = ''
      const publish = () => {
        const state = wordPaginationKey.getState(view.state), request = options.read()
        if (!state) return
        const layout = state.layout.version === request.version ? state.layout : { ...state.layout, pending: true }
        const signature = JSON.stringify(layout)
        if (signature !== notified) { notified = signature; options.changed(layout) }
      }
      const run = () => {
        frame = undefined
        if (destroyed || view.isDestroyed) return
        const request = options.read(), source = view.state.doc
        if (pointerDown || composing || view.composing || request.suspended) { publish(); return }
        let layout: WordPaginationLayout
        try { layout = measure(view, request) }
        catch { layout = empty(request.version, '当前正文暂不能稳定分页，继续连续编辑；可使用版式预览。') }
        // The DOM may synchronously trigger a new snapshot while being measured.
        // A result is publishable only for the exact document/configuration read.
        const latest = options.read()
        if (source !== view.state.doc || latest.version !== request.version || latest.enabled !== request.enabled || latest.inspection !== request.inspection || latest.suspended || view.composing || composing || pointerDown) { schedule(); return }
        const previous = wordPaginationKey.getState(view.state)
        if (JSON.stringify(previous?.layout) === JSON.stringify(layout)) { publish(); return }
        preserveWordCaretPosition(view, () => view.dispatch(view.state.tr.setMeta(wordPaginationKey, { document: source, layout }).setMeta('addToHistory', false)))
        publish()
      }
      function schedule() { if (!destroyed && frame === undefined) frame = win.requestAnimationFrame(run) }
      const down = (event: Event) => { if ((event as MouseEvent).button === 0) pointerDown = true }
      const up = () => { pointerDown = false; schedule() }
      // Losing the window does not prove that an image-resize owner cancelled
      // its DOM preview. Wait for an actual release/cancel or buttons=0 move.
      const blur = () => { if (!pointerDown) schedule() }
      const move = (event: MouseEvent) => { if (pointerDown && event.buttons === 0) up() }
      const key = (event: KeyboardEvent) => { if (event.key === 'Escape') up() }
      const startComposition = () => { composing = true }
      const endComposition = () => { composing = false; schedule() }
      view.dom.addEventListener('pointerdown', down, true); view.dom.addEventListener('mousedown', down, true)
      view.dom.addEventListener('compositionstart', startComposition, true); view.dom.addEventListener('compositionend', endComposition, true)
      view.dom.addEventListener('load', schedule, true); view.dom.addEventListener('error', schedule, true)
      win.addEventListener('pointerup', up); win.addEventListener('pointercancel', up); win.addEventListener('mouseup', up); win.addEventListener('blur', blur)
      win.addEventListener('mousemove', move); win.addEventListener('keydown', key, true); win.addEventListener('resize', schedule)
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
      observer?.observe(view.dom)
      const fonts = document.fonts
      fonts?.addEventListener?.('loadingdone', schedule); void fonts?.ready.then(() => { if (!destroyed) schedule() })
      refreshers.set(view, schedule); schedule()
      return {
        update() { publish(); schedule() },
        destroy() {
          destroyed = true; if (frame !== undefined) win.cancelAnimationFrame(frame)
          refreshers.delete(view); observer?.disconnect(); fonts?.removeEventListener?.('loadingdone', schedule)
          view.dom.removeEventListener('pointerdown', down, true); view.dom.removeEventListener('mousedown', down, true)
          view.dom.removeEventListener('compositionstart', startComposition, true); view.dom.removeEventListener('compositionend', endComposition, true)
          view.dom.removeEventListener('load', schedule, true); view.dom.removeEventListener('error', schedule, true)
          win.removeEventListener('pointerup', up); win.removeEventListener('pointercancel', up); win.removeEventListener('mouseup', up); win.removeEventListener('blur', blur)
          win.removeEventListener('mousemove', move); win.removeEventListener('keydown', key, true); win.removeEventListener('resize', schedule)
        },
      }
    },
  })
}
