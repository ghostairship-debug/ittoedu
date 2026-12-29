import { DismissibleError } from '../../ui/DismissibleError'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowBigRight, ArrowDown, ArrowUp, Bold, Circle,
  ClipboardPaste, Copy, CopyPlus, Crop, Check, ImagePlus, PanelBottomClose, PanelRightClose, Eraser, ExternalLink, Group, Hand, Image, Italic, Layers, List, ListOrdered,
  ListX, Minus, MousePointer2, Paintbrush, PanelsTopLeft, Play, Plus, Presentation, RectangleHorizontal,
  Redo2, Scan, Scissors, Search, SlidersHorizontal, Square, SquareDashedMousePointer,
  SquareRoundCorner, Table2, TableCellsMerge, TableCellsSplit, TableColumnsSplit, TableRowsSplit, type LucideIcon, TextCursorInput, Trash2, Triangle, Underline, Undo2, Ungroup, X,
} from 'lucide-react'
import type { EditorSession, SelectionPane, SlideEditor } from '@web-ppt/editor'
import { queryElementFill, type Selection, type SlideId, type TextPosition } from '@web-ppt/edit-core'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { PptxPreviewSnapshot } from '../../../shared/workbench/officePreview'
import type { OfficeEditorHandle } from './officeEditorHandle'
import { PptxFilePreview } from './PptxFilePreview'
import { PptxObjectPanel } from './PptxObjectPanel'
import { PptxTableTools } from './PptxTableTools'
import { localOfficeProjection } from './localOfficeProjection'
import type { PptxObjectEdit } from '../../../shared/workbench/officeFiles'
import { arrangePptxObjects, copyPptxObjects, deletePptxObjects, editPptxTable, formatPptxObjectText, formatPptxTable, insertPptxShape, pastePptxObjects, pptxClipboardNeedsTableProjection, pptxFocus, pptxObjectSelection, pptxOriginSelection, pptxSelectionIds, queryPptxObjectRunProps, queryPptxTableSelection, restorePptxSelection, selectAllPptxObjects, selectPptxContextTarget } from './pptxCanvasCommands'
import type { PptxTableAction, PptxTextFormat } from './pptxCanvasCommands'
import { QuickBarButton, QuickBarPopoverButton } from '../../editing/quickbar/SelectionQuickBar'
import { unionBoxes } from '../../editing/quickbar/placeQuickBar'
import { OfficeSelectionTools, type OfficeSelection } from './OfficeSelectionTools'
import { OfficeFieldButton } from './OfficeFieldLinks'
import { pptxTableCellsLabel } from '../../workbench/officeFocus'
import './pptxFileEditor.css'
import { registerRegionShapes } from './pptxRegionShapes'
import { colorHex, PptxDesignTools, PptxMotionTools } from './PptxDesignTools'
import { OfficeRibbon, RibbonButton, RibbonGroup, RibbonRow, RibbonSaveActions } from './OfficeRibbon'
import './pptxRibbon.css'
import { PptxPageLabel } from './PptxPageLabel'
import { FitRow } from '../../ui/FitRow'
import { centerPptxViewport, fitPptxViewport, usePptxPan } from './pptxViewport'

type ShapeKind = 'shape' | 'table'
type CanvasSelection = ReturnType<typeof pptxFocus> & { shapeKind?: ShapeKind }
type PropertyTarget = { part: string; shapeId: string; shapeKind?: ShapeKind }
type InspectedSlide = NonNullable<PptxPreviewSnapshot['inspection']>['slides'][number]

function shapeKind(kind?: string): ShapeKind | undefined {
  return kind === 'shape' || kind === 'table' ? kind : undefined
}

function inspectedObject(slide: InspectedSlide | undefined, id: string, kind?: ShapeKind) {
  const matches = slide?.shapes.filter(shape => shape.shapeId === id) ?? []
  if (matches.length < 2) return matches[0]
  const typed = matches.filter(shape => shape.kind === kind)
  return typed.length === 1 ? typed[0] : undefined
}

export interface PptxFileEditorProps {
  snapshot: PptxPreviewSnapshot
  revealField?: { id: string; handled(): void }
  initialSlidePart?: string
  initialSelection?: CanvasSelection
  /** Continue a canvas double-click inside the selected, editable text shape. */
  initialText?: boolean
  isDisplayedSlide?(part: string): boolean
  onDiscardLocalChanges?(): Promise<void>
  name: string
  active?: boolean
  retrySaveAs?: boolean
  autoSave?: boolean
  onAutoSaveChange?(enabled: boolean): void
  onSave?(): Promise<boolean>
  onSaveAs?(): Promise<boolean>
  onCommit(binding: FileArtifactBinding, bytes: Uint8Array): Promise<PptxPreviewSnapshot>
  onEdit?(edits: PptxObjectEdit[], chartText?: 'linked'): Promise<void>
  onUndo(): Promise<void>
  onRedo(): Promise<void>
  onReload(): Promise<unknown>
  onDirtyChange(dirty: boolean): void
  onOpenExternal?(): Promise<void> | void
  onImportGlx?(): Promise<void> | void
  onFocusChange?(focus: ReturnType<typeof pptxFocus>, shapeKind?: ShapeKind): void
}
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
const sameBinding = (a: FileArtifactBinding, b: FileArtifactBinding) => a.path === b.path && a.bindingVersion === b.bindingVersion && a.fileVersion === b.fileVersion
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function fieldTarget(editor: EditorSession['editor'], snapshot: PptxPreviewSnapshot, id: string) {
  const matches = snapshot.inspection?.workspaceFields?.filter(field => field.id === id)
  if (matches?.length !== 1 || matches[0].duplicateId) return
  const { paragraphId, tableCell } = matches[0]
  const address = /^(.+)#([^#:]+):\d+$/.exec(paragraphId)
  if (!address) return
  const slides = editor.doc.slideOrder.filter(slide => editor.doc.slides[slide]?.origin?.part === address[1])
  if (slides.length !== 1) return
  const selection = pptxOriginSelection(editor, slides[0], [address[2]], tableCell && [tableCell], tableCell ? 'table' : 'shape')
  if (tableCell ? selection.kind !== 'table' : selection.kind !== 'elements' || selection.ids.length !== 1) return
  return { slide: slides[0], selection }
}

function capturePptxText(known: Extract<Selection, { kind: 'text' }>, paragraphs: readonly { runs: readonly { text: string; field?: string }[] }[]) {
  const order = (a: TextPosition, b: TextPosition) => a.p - b.p || a.r - b.r || a.off - b.off
  const [start, end] = order(known.anchor, known.focus) <= 0 ? [known.anchor, known.focus] : [known.focus, known.anchor]
  const valid = (point: TextPosition) => {
    const runs = paragraphs[point.p]?.runs
    return runs && point.off >= 0 && (point.r === runs.length ? point.off === 0
      : point.r >= 0 && point.r < runs.length && point.off <= runs[point.r]!.text.length)
  }
  if (!valid(start) || !valid(end)) return undefined
  const selectedParagraphs = paragraphs.slice(start.p, end.p + 1)
  if (selectedParagraphs.some(paragraph => paragraph.runs.some(run => Boolean(run.field)))) return undefined
  const rendered = selectedParagraphs.map(paragraph => paragraph.runs.map(run => run.text))
  const spans: Array<{ paragraph: number; run: number; from: number; to: number; prefix: string; suffix: string }> = []
  const selected = rendered.map((runs, index) => {
    const paragraph = start.p + index
    return runs.map((text, run) => {
      if (paragraph === start.p && run < start.r || paragraph === end.p && run > end.r) return ''
      const from = paragraph === start.p && run === start.r ? start.off : 0
      const to = paragraph === end.p && run === end.r ? end.off : text.length
      if (from === to) return ''
      spans.push({ paragraph, run, from, to, prefix: text.slice(0, from), suffix: text.slice(to) })
      return text.slice(from, to)
    }).join('')
  }).join('\n')
  return spans.length ? { spans, selected, rendered, firstParagraph: start.p } : undefined
}

/** One editable projection, one existing physical writer and one user-visible history. */
export const PptxFileEditor = forwardRef<OfficeEditorHandle, PptxFileEditorProps>(function PptxFileEditor(props, ref) {
  const latest = useRef(props); latest.current = props
  const root = useRef<HTMLDivElement>(null), viewport = useRef<HTMLDivElement>(null), surface = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const unregisterSelectionUi = useRef<(() => void) | null>(null)
  const registerSelectionUi = useCallback((node: HTMLSpanElement | null) => {
    unregisterSelectionUi.current?.()
    const tools = node?.closest<HTMLElement>('[data-selection-quick-bar]')
    unregisterSelectionUi.current = tools ? view.current?.registerTextUi(tools) ?? null : null
  }, [])
  const objectPane = useRef<HTMLDivElement>(null), selectionPane = useRef<SelectionPane | null>(null)
  const session = useRef<EditorSession | null>(null), view = useRef<SlideEditor | null>(null)
  const source = useRef(props.snapshot)
  const submitted = useRef<Uint8Array | null>(null), pending = useRef<Promise<boolean> | null>(null)
  const composing = useRef(false), pointerDown = useRef(false), sequence = useRef(0), alive = useRef(true)
  const rememberedPart = useRef(props.initialSelection?.part ?? props.initialSlidePart), rememberedIndex = useRef(props.initialSelection?.page ?? 0)
  const handledReveal = useRef<PptxFileEditorProps['revealField']>(undefined)
  const rememberedSelection = useRef<CanvasSelection | null>(props.initialSelection ?? null), deferredSnapshot = useRef(false)
  const enterText = useRef(props.initialText)
  const unwatch = useRef<(() => void) | null>(null)
  const [ready, setReady] = useState(0), [slides, setSlides] = useState<SlideId[]>([])
  const mountVersion = useRef(0)
  const [page, setPage] = useState<SlideId | null>(null), [selection, setSelection] = useState<Selection>({ kind: 'none' })
  const [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false), [playing, setPlaying] = useState(false)
  const pageVersions = useRef(new Map<SlideId, number>())
  const [zoom, setZoom] = useState(0)
  const pan = usePptxPan(viewport, ready > 0 && props.active !== false && !playing)
  const zoomRef = useRef(zoom); zoomRef.current = zoom
  const lastFit = useRef<{ viewport: HTMLElement; ready: number; width: number; height: number; zoom: number } | null>(null)
  const resizeCanvas = useRef<(() => void) | null>(null)
  const [converting, setConverting] = useState(false)
  useEffect(() => registerRegionShapes(surface.current, () => session.current?.editor, () => view.current?.slideId), [ready, playing])
  useEffect(() => { resizeCanvas.current?.() }, [zoom])
  const [playbackIndex, setPlaybackIndex] = useState(0)
  const returningFromPlayback = useRef(false)
  const [error, setError] = useState<string | null>(null), [openError, setOpenError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [discard, setDiscard] = useState<'confirm' | 'reloading' | null>(null)
  const [propertyTarget, setPropertyTarget] = useState<PropertyTarget | null>(null)
  const propertyProjection = useRef<PropertyTarget & { slide: InspectedSlide; object: InspectedSlide['shapes'][number] } | null>(null)
  const [propertyDirty, setPropertyDirty] = useState(false), propertyDraft = useRef(false)
  const [showObjects, setShowObjects] = useState(false), [clipboardBusy, setClipboardBusy] = useState(false)
  const [timingOpen, setTimingOpen] = useState(false)
  const timingPanel = useCallback((node: HTMLDivElement | null) => setTimingOpen(!!node), [])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const historyPending = useRef<Promise<boolean> | null>(null)
  const canLoadSnapshot = () => {
    if (pointerDown.current || composing.current || pending.current || historyPending.current) return false
    if (!propertyDraft.current && !session.current?.editor.isDirty()) return true
    setError(previous => previous ?? '原件已由其他操作更新，当前人工草稿仍保留，未覆盖新版本。请先保留或处理当前修改。')
    return false
  }
  const resumeDeferredSnapshot = () => {
    if (!alive.current || !deferredSnapshot.current || !canLoadSnapshot()) return
    deferredSnapshot.current = false
    setReload(n => n + 1)
  }
  const reportDirty = () => {
    const value = Boolean(session.current?.editor.isDirty()) || composing.current || propertyDraft.current
    if (alive.current) setDirty(value)
    latest.current.onDirtyChange(value)
    resumeDeferredSnapshot()
  }
  const propertyDirtyChanged = useCallback((value: boolean) => {
    propertyDraft.current = value; setPropertyDirty(value); reportDirty()
  }, [])
  const publishFocus = () => {
    const current = session.current?.editor, slide = view.current?.slideId
    if (!current || !slide) return
    const focus = pptxFocus(current, slide)
    const sourceSlide = latest.current.snapshot.inspection?.slides.find(item => item.part === focus.part)
    const ambiguous = focus.shapeIds.length === 1 && !inspectedObject(sourceSlide, focus.shapeIds[0])
    const ids = ambiguous ? pptxSelectionIds(current, slide) : []
    const kind = ids.length === 1 ? shapeKind(current.doc.elements[ids[0]]?.src.kind) : undefined
    rememberedPart.current = focus.part; rememberedIndex.current = focus.page; rememberedSelection.current = { ...focus, shapeKind: kind }
    if (kind) latest.current.onFocusChange?.(focus, kind)
    else latest.current.onFocusChange?.(focus)
  }
  async function flush(fromHistory = false): Promise<boolean> {
    if (discard === 'reloading') return false
    if (discard === 'confirm') setDiscard(null)
    if (!fromHistory && historyPending.current && !await historyPending.current) return false
    if (propertyDraft.current) { setError('请先应用或取消属性中的输入。'); return false }
    if (pending.current) { if (!await pending.current) return false }
    const current = session.current
    if (!current || current.disposed) return !latest.current.snapshot.editingError
    if (composing.current || pointerDown.current) {
      setError('请完成当前输入或拖动后再保存。'); return false
    }
    if (!current.editor.isDirty()) {
      resumeDeferredSnapshot()
      return true
    }
    const expected = source.current.binding, version = sequence.current, confirm = current.editor.captureSavepoint()
    const work = (async () => {
      setSaving(true); setError(null)
      try {
        if (!current.editor.doc.package || current.editor.doc.meta.readonly) throw new Error('当前文件缺少可保全原件的编辑上下文；原件未修改。')
        const { serializePptxCanvas } = await import('./serializePptxCanvas')
        const result = await serializePptxCanvas(current.editor.doc)
        try {
          if (version !== sequence.current || composing.current || pointerDown.current) {
            throw new Error('保存准备期间内容发生变化，当前草稿已保留，请完成输入后保存。')
          }
          submitted.current = result.bytes
          const saved = await latest.current.onCommit(expected, result.bytes)
          // Main may have merged other Excel readouts into this save. Keep
          // the submitted bytes as the identity of the actual canvas.
          source.current = saved
          confirm(); reportDirty(); publishFocus()
          // The canvas stays editable while onCommit is pending. A savepoint
          // acknowledges only its captured prefix, not any later input.
          return !current.editor.isDirty() && !composing.current && !pointerDown.current && !propertyDraft.current
        } finally {
          // Serialization may adopt this result as the active package; the session owns it.
          // Dispose only a detached result.
          if (result.package !== current.editor.doc.package) (await import('@web-ppt/edit-core/opc')).disposeOpcPackage(result.package)
        }
      } catch (reason) {
        if (alive.current) setError(message(reason))
        reportDirty(); return false
      } finally {
        pending.current = null
        if (alive.current) {
          setSaving(false)
          resumeDeferredSnapshot()
        }
      }
    })()
    pending.current = work
    return work
  }
  const flushRef = useRef(flush); flushRef.current = flush
  useImperativeHandle(ref, () => ({ flush: () => flushRef.current() }), [])
  const history = (action: 'undo' | 'redo') => {
    if (historyPending.current) return historyPending.current
    const work = Promise.resolve().then(async () => {
      if (!await flush(true)) return false
      try { await latest.current[action === 'undo' ? 'onUndo' : 'onRedo'](); return true }
      catch (reason) { setError(message(reason)); return false }
    })
    historyPending.current = work
    void work.finally(() => {
      if (historyPending.current === work) historyPending.current = null
      resumeDeferredSnapshot()
    })
    return work
  }
  const historyRef = useRef(history); historyRef.current = history
  const objectClipboardRef = useRef({ clipboard, duplicateObjects }); objectClipboardRef.current = { clipboard, duplicateObjects }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false; unwatch.current?.()
      selectionPane.current?.destroy(); view.current?.destroy(); session.current?.dispose()
      latest.current.onDirtyChange(false)
    }
  }, [])

  useEffect(() => {
    if (session.current && sameBytes(submitted.current ?? source.current.bytes, props.snapshot.bytes)) {
      source.current = props.snapshot; deferredSnapshot.current = false; return
    }
    if (!canLoadSnapshot()) {
      deferredSnapshot.current = true
      return
    }
    let cancelled = false
    deferredSnapshot.current = false
    // History replaces the slide view asynchronously. Keep the keyboard on
    // its stable host until the new view mounts, unless focus moves elsewhere.
    if (view.current?.element === document.activeElement) surface.current?.focus({ preventScroll: true })
    unwatch.current?.(); selectionPane.current?.destroy(); selectionPane.current = null; view.current?.destroy(); view.current = null
    session.current?.dispose(); session.current = null
    propertyProjection.current = null
    setReady(0); setOpenError(null); setError(null); setPropertyTarget(null); setContextMenu(null)
    void (async () => {
      try {
        const { openEditor } = await import('@web-ppt/editor')
        const opened = await openEditor(Uint8Array.from(props.snapshot.bytes), { historyLimit: 0 })
        if (cancelled) { opened.dispose(); return }
        if (!opened.editor.doc.package || opened.editor.doc.meta.readonly) { opened.dispose(); throw new Error('此文稿暂不能保全原件编辑，可继续查看原件。') }
        // Initial and incremental canvas rendering both receive local-only copies.
        const toSlide = opened.editor.toSlide.bind(opened.editor), renderedElement = opened.editor.renderedElement.bind(opened.editor)
        opened.editor.toSlide = (...args) => localOfficeProjection(toSlide(...args))
        opened.editor.renderedElement = (...args) => localOfficeProjection(renderedElement(...args))
        // The SDK gives each subscriber its own invalidation sets. A new parent
        // (or a removed group) changes the children's coordinate space. Rebuild
        // the slide SVG instead of moving the old DOM into that coordinate space.
        const subscribe = opened.editor.subscribe.bind(opened.editor)
        opened.editor.subscribe = notify => subscribe(change => {
          for (const id of change.reorderedElements) {
            const element = opened.editor.doc.elements[id]
            if (change.renderElements.has(id) && (!element || change.reorderedElements.has(element.parent))) {
              for (const slide of change.dirtySlides) change.renderSlides.add(slide)
              break
            }
          }
          notify(change)
        })
        session.current = opened; source.current = props.snapshot
        submitted.current = null; sequence.current = 0; pageVersions.current.clear()
        const doc = opened.editor.doc
        const chosen = doc.slideOrder.find(id => doc.slides[id]?.origin?.part === rememberedPart.current)
          ?? doc.slideOrder[Math.min(rememberedIndex.current, doc.slideOrder.length - 1)] ?? null
        const previous = rememberedSelection.current
        if (chosen && previous && previous.part === doc.slides[chosen]?.origin?.part)
          restorePptxSelection(opened.editor, chosen, previous.shapeIds, previous.tableCells, previous.shapeKind)
        setSlides([...doc.slideOrder]); setPage(chosen); setSelection(opened.editor.selection); reportDirty()
        unwatch.current = opened.editor.subscribe(change => {
          setSelection(change.selection)
          if (change.source !== 'selection') {
            sequence.current++
            for (const id of change.dirtySlides) pageVersions.current.set(id, sequence.current)
            for (const id of change.removedSlides) pageVersions.current.delete(id)
            if (change.createdSlides.size || change.removedSlides.size || change.movedSlides.size)
              setSlides([...opened.editor.doc.slideOrder])
            reportDirty()
          }
          publishFocus()
          // SDK listeners update their DOM/text selection after the model notification.
          queueMicrotask(() => { if (alive.current && session.current === opened) setSelection({ ...opened.editor.selection }) })
        })
        // A fast reopen may be batched with setReady(0). A new editor must
        // always remount its slide view, even when React never paints the gap.
        setReady(++mountVersion.current)
      } catch (reason) { if (!cancelled) setOpenError(message(reason)) }
    })()
    return () => { cancelled = true }
  }, [props.snapshot.bytes, reload])

  useEffect(() => {
    const current = session.current, container = surface.current, available = viewport.current
    if (!ready || !current || !container || !available || props.active === false || playing) return
    const initial = current.editor.doc.slideOrder.find(id => current.editor.doc.slides[id]?.origin?.part === rememberedPart.current)
      ?? current.editor.doc.slideOrder[Math.min(rememberedIndex.current, current.editor.doc.slideOrder.length - 1)]
    // Canvas shortcuts and returning from playback can both bypass the page rail.
    const showPage = (id: SlideId) => {
      const part = current.editor.doc.slides[id]?.origin?.part
      if (!propertyDraft.current) setPropertyTarget(target => target?.part === part ? target : null)
      setPage(id)
    }
    const mounted = current.mount(container, {
      mode: 'edit', slideId: initial, textMode: 'auto',
      onSlideChange: id => {
        showPage(id); rememberedIndex.current = current.editor.doc.slideOrder.indexOf(id)
        rememberedPart.current = current.editor.doc.slides[id]?.origin?.part; publishFocus()
      },
      onLinkFollow: () => { setError('链接已保留。可在播放或外部应用中访问。'); return true },
      onContextRequest: request => showContextMenu(request.screen.x, request.screen.y, request.targetId),
      onError: reason => setError(message(reason)),
    })
    view.current = mounted
    showPage(mounted.slideId)
    const unregister = toolbar.current ? mounted.registerTextUi(toolbar.current) : () => {}
    const fit = () => {
      if (latest.current.active === false) return
      const { clientWidth: width, clientHeight: height } = available
      const zoom = zoomRef.current, previous = lastFit.current
      const scale = fitPptxViewport(available, container, current.editor.doc.meta, zoom)
      mounted.setZoom(scale)
      // The scroll container survives tab switches. Both remount and the first
      // resize notification must leave its native pan alone at the same size.
      if (previous?.viewport !== available || previous.ready !== ready || previous.zoom !== zoom
        || previous.width !== width || previous.height !== height) {
        centerPptxViewport(available)
        lastFit.current = { viewport: available, ready, width, height, zoom }
      }
    }
    resizeCanvas.current = fit
    const observer = new ResizeObserver(fit); observer.observe(available); fit(); publishFocus()
    if (document.activeElement === container || returningFromPlayback.current && document.activeElement === document.body) {
      mounted.element.focus({ preventScroll: true })
    }
    returningFromPlayback.current = false
    if (enterText.current) {
      enterText.current = false
      // The SDK starts its own text editor on double-click. Forward the opening
      // gesture only to the object already resolved by part and shape identity.
      const selection = current.editor.selection
      const id = selection.kind === 'elements' && selection.ids.length === 1 ? selection.ids[0] : undefined
      if (id && current.editor.doc.elements[id]?.src.kind === 'shape' && current.editor.doc.elements[id].meta.ph?.type !== 'pic') {
        const node = container.querySelector('[data-edit-id="' + CSS.escape(id) + '"]')
        node?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }))
        const field = document.activeElement
        if (field instanceof HTMLElement && field.isContentEditable && container.contains(field))
          window.getSelection()?.selectAllChildren(field)
      }
    }
    return () => { resizeCanvas.current = null; unregister(); observer.disconnect(); mounted.destroy(); if (view.current === mounted) view.current = null }
  }, [ready, props.active, playing])

  useEffect(() => {
    const current = session.current, container = objectPane.current, slideId = view.current?.slideId
    if (!showObjects || !ready || !current || !container || !slideId || playing || props.active === false) return
    const pane = current.mountSelectionPane(container, { slideId, ariaLabel: '幻灯片对象', onError: reason => setError(message(reason)) })
    selectionPane.current = pane
    return () => { pane.destroy(); if (selectionPane.current === pane) selectionPane.current = null }
  }, [showObjects, ready, playing, props.active])
  useEffect(() => {
    if (page && selectionPane.current && !selectionPane.current.destroyed) selectionPane.current.setSlide(page)
  }, [page])
  useEffect(() => { selectionPane.current?.setMode(propertyDirty ? 'view' : 'edit') }, [propertyDirty, showObjects, ready])

  useEffect(() => {
    if (!contextMenu) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.('.pptx-editor__context-menu')) setContextMenu(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [contextMenu])

  useEffect(() => {
    const element = root.current
    if (!element) return
    // SDK text editing on the slide belongs to presentation history.
    const nativeHistory = (target: EventTarget | null) => target instanceof Element && !surface.current?.contains(target)
      && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null)
        const field = event.target
        if (!event.isComposing && event.keyCode !== 229 && !composing.current && field instanceof HTMLElement
          && field === document.activeElement && field.matches('[contenteditable="true"]') && surface.current?.contains(field)) {
          // The SDK consumes Escape at the text field and removes it. Run after
          // that handler on the same target, before the next key is dispatched.
          field.addEventListener('keydown', completed => {
            if (completed === event && !field.isConnected && document.activeElement === document.body) focusCanvas()
          }, { once: true })
        }
      }
      if (event.isComposing || !(event.ctrlKey || event.metaKey) || props.active === false) return
      const key = event.key.toLowerCase()
      if (key === 's' || key === 'z' || key === 'y') {
        if (key !== 's' && nativeHistory(event.target)) return
        event.preventDefault(); event.stopImmediatePropagation()
        if (key === 's') void (latest.current.onSave?.() ?? flushRef.current())
        else void historyRef.current(key === 'y' || event.shiftKey ? 'redo' : 'undo')
      } else if (!event.altKey && !event.shiftKey && ['c', 'x', 'd'].includes(key)
        && session.current && view.current?.element.contains(event.target as Node)
        && !(event.target as Element).closest('input, textarea, select, button, [contenteditable="true"]')
        && pptxClipboardNeedsTableProjection(session.current.editor, view.current.slideId)) {
        event.preventDefault(); event.stopImmediatePropagation()
        if (key === 'd') objectClipboardRef.current.duplicateObjects()
        else void objectClipboardRef.current.clipboard(key === 'x' ? 'cut' : 'copy')
      } else if (!event.altKey && (event.code === 'BracketLeft' || event.code === 'BracketRight')
        && session.current?.editor.selection.kind === 'elements' && view.current?.element.contains(event.target as Node)
        && !(event.target as Element).closest('input, textarea, select, button, [contenteditable="true"]')) {
        // 0.5's native layer shortcut splits a consecutive multiselection. Route
        // only this object shortcut through the same public SetZ commands as UI.
        event.preventDefault(); event.stopImmediatePropagation()
        const forward = event.code === 'BracketRight'
        canvas((editor, slideId) => arrangePptxObjects(editor, slideId, forward ? event.shiftKey ? 'front' : 'forward' : event.shiftKey ? 'back' : 'backward'))
      }
    }
    const beforeinput = (event: Event) => {
      const input = event as InputEvent
      if (input.inputType === 'historyUndo' || input.inputType === 'historyRedo') {
        if (nativeHistory(event.target)) return
        event.preventDefault(); event.stopImmediatePropagation()
        void historyRef.current(input.inputType === 'historyUndo' ? 'undo' : 'redo')
      }
    }
    // SDK compositionend may synchronously replace its text editor node.
    // Observe the native capture phase while the event target still belongs
    // to this surface, before React's delegated composition handlers run.
    const compositionStart = (event: Event) => {
      if (surface.current?.contains(event.target as Node)) { composing.current = true; reportDirty() }
    }
    const compositionEnd = (event: Event) => {
      if (surface.current?.contains(event.target as Node)) { composing.current = false; reportDirty() }
    }
    const endPointer = () => { if (pointerDown.current) { pointerDown.current = false; reportDirty() } }
    element.addEventListener('keydown', keydown, true); element.addEventListener('beforeinput', beforeinput, true)
    element.addEventListener('compositionstart', compositionStart, true); element.addEventListener('compositionend', compositionEnd, true)
    window.addEventListener('pointerup', endPointer); window.addEventListener('pointercancel', endPointer)
    return () => {
      element.removeEventListener('keydown', keydown, true); element.removeEventListener('beforeinput', beforeinput, true)
      element.removeEventListener('compositionstart', compositionStart, true); element.removeEventListener('compositionend', compositionEnd, true)
      window.removeEventListener('pointerup', endPointer); window.removeEventListener('pointercancel', endPointer)
    }
  }, [props.active])

  function canvas(action: (editor: EditorSession['editor'], slideId: SlideId) => unknown) {
    const current = session.current, slideId = view.current?.slideId
    if (!current || !slideId || playing || propertyDraft.current) return
    if (composing.current || pointerDown.current) { setError('请先完成当前输入或拖动。'); return }
    try { action(current.editor, slideId); setError(null); publishFocus() } catch (reason) { setError(message(reason)) }
  }
  function duplicateObjects() {
    canvas((editor, slideId) => {
      const payload = copyPptxObjects(editor, slideId), selection = editor.selection
      if (payload) pastePptxObjects(editor, slideId, payload, selection.kind === 'elements' ? selection.enteredGroup : null)
    })
  }
  function formatText(format: PptxTextFormat) {
    canvas((editor, slideId) => {
      if (editor.selection.kind === 'elements') return formatPptxObjectText(editor, slideId, format)
      if (format.kind === 'clear') return view.current?.clearFormat()
      return format.kind === 'run' ? view.current?.setRunProps(format.props) : view.current?.setParaProps(format.props)
    })
  }
  async function clipboard(action: 'copy' | 'cut' | 'paste') {
    const current = session.current, mounted = view.current, slideId = mounted?.slideId
    if (!current || !mounted || !slideId || propertyDraft.current || composing.current || pointerDown.current || playing || clipboardBusy) return
    const version = sequence.current, ids = pptxObjectSelection(current.editor, slideId)
    const origin = document.activeElement
    const ownedFocus = origin === document.body || root.current?.contains(origin)
    const chosen = current.editor.selection, enteredGroup = chosen.kind === 'elements' ? chosen.enteredGroup : null
    setClipboardBusy(true)
    try {
      if (action === 'paste') {
        if (!navigator.clipboard?.readText) throw new Error('请聚焦画布后按 Ctrl+V 粘贴。')
        const text = await navigator.clipboard.readText()
        let payload: ReturnType<typeof copyPptxObjects>
        try { payload = JSON.parse(text) } catch { throw new Error('剪贴板中没有演示对象；文字或图片请在画布中按 Ctrl+V 粘贴。') }
        if (!payload || payload.format !== 'web-ppt-elements') throw new Error('剪贴板中没有演示对象；文字或图片请在画布中按 Ctrl+V 粘贴。')
        const currentSelection = current.editor.selection
        if (session.current !== current || view.current !== mounted || mounted.slideId !== slideId || sequence.current !== version
          || (currentSelection.kind === 'elements' ? currentSelection.enteredGroup : null) !== enteredGroup) {
          throw new Error('等待剪贴板期间编辑目标已改变，请重新粘贴。')
        }
        pastePptxObjects(current.editor, slideId, payload, enteredGroup)
      } else {
        const payload = copyPptxObjects(current.editor, slideId)
        if (!payload) return
        if (!navigator.clipboard?.writeText) throw new Error('请聚焦画布后按 Ctrl+C 复制或 Ctrl+X 剪切。')
        await navigator.clipboard.writeText(JSON.stringify(payload))
        if (action === 'cut') {
          if (session.current !== current || view.current !== mounted || mounted.slideId !== slideId || sequence.current !== version
            || JSON.stringify(pptxObjectSelection(current.editor, slideId)) !== JSON.stringify(ids)) {
            throw new Error('等待剪贴板期间选区或内容已改变；对象已复制，尚未剪切。')
          }
          deletePptxObjects(current.editor, slideId)
        }
      }
      if (alive.current && latest.current.active !== false && session.current === current && view.current === mounted && mounted.slideId === slideId) {
        setError(null)
        // Disabling the initiating toolbar button can release its focus to the body.
        if (ownedFocus && (document.activeElement === origin || document.activeElement === document.body)) {
          publishFocus()
          mounted.element.focus({ preventScroll: true })
        }
      }
    } catch (reason) { if (alive.current) setError(message(reason)) }
    finally { if (alive.current) setClipboardBusy(false) }
  }
  function showContextMenu(x: number, y: number, targetId: string | null) {
    const editor = session.current?.editor, slideId = view.current?.slideId, box = root.current?.getBoundingClientRect()
    if (!editor || !slideId || !box || playing || propertyDraft.current || composing.current) return
    selectPptxContextTarget(editor, slideId, targetId)
    setContextMenu({ x: Math.max(0, Math.min(x - box.left, box.width - 190)), y: Math.max(0, Math.min(y - box.top, box.height - 360)) })
  }
  function focusCanvas() {
    if (latest.current.active === false) return
    const canvas = view.current?.element ?? surface.current
    canvas?.focus({ preventScroll: true })
  }
  function revealCurrentPage() {
    const rail = root.current?.querySelector('.pptx-editor__pages ol')
    const current = rail?.querySelector('[aria-current="page"]')
    if (!rail || !current) return
    const bounds = rail.getBoundingClientRect(), item = current.getBoundingClientRect()
    if (item.top < bounds.top) rail.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) rail.scrollTop += item.bottom - bounds.bottom
  }
  function navigate(id: SlideId, target?: Selection) {
    if (composing.current || propertyDraft.current) { setError('请先完成当前输入。'); return }
    setPropertyTarget(null); setContextMenu(null)
    try {
      view.current?.setSlide(id)
      if (target) session.current?.editor.select(target)
      setPage(id); publishFocus()
      if (document.activeElement?.closest('.pptx-editor__pages')) focusCanvas()
    }
    catch (reason) { setError(message(reason)) }
  }
  useEffect(() => {
    const request = props.revealField, current = session.current
    if (!request || request === handledReveal.current || props.active === false || playing || saving || dirty || propertyDirty) return
    if (!ready || !current || !view.current || deferredSnapshot.current) return
    const reveal = () => {
      if (handledReveal.current === request || current.editor.isDirty() || composing.current || pointerDown.current || propertyDraft.current || pending.current) return
      handledReveal.current = request
      try {
        const target = fieldTarget(current.editor, props.snapshot, request.id)
        if (!target) { setError('当前文稿无法唯一定位此关联字段，请刷新文件关联。'); return }
        setError(null)
        navigate(target.slide, target.selection)
        // A previously panned or enlarged slide can leave the target off screen.
        if (zoomRef.current) setZoom(0)
        else if (viewport.current) centerPptxViewport(viewport.current)
        if (target.slide === page) revealCurrentPage()
      } catch (reason) { setError(message(reason)) }
      finally { request.handled() }
    }
    if (!pointerDown.current) { reveal(); return }
    window.addEventListener('pointerup', reveal)
    window.addEventListener('pointercancel', reveal)
    return () => {
      window.removeEventListener('pointerup', reveal)
      window.removeEventListener('pointercancel', reveal)
    }
  }, [props.revealField, props.active, props.snapshot, ready, playing, saving, dirty, propertyDirty])
  function changeSlide(action: 'add' | 'duplicate' | 'delete' | 'up' | 'down') {
    const editor = session.current?.editor
    if (!editor || !page) return
    try {
      const index = editor.doc.slideOrder.indexOf(page)
      if (action === 'add') {
        const layoutId = editor.doc.slides[page]?.layoutId ?? editor.doc.layoutOrder[0]
        if (!layoutId) throw new Error('此文稿没有可用于新增页的版式；可以复制当前页。')
        const result = editor.exec({ type: 'AddSlide', layoutId, at: { after: page } })
        const created = [...result.createdSlides][0]; if (created) navigate(created)
      } else if (action === 'duplicate') {
        const result = editor.exec({ type: 'DuplicateSlide', id: page })
        const created = [...result.createdSlides][0]; if (created) navigate(created)
      } else if (action === 'delete') {
        if (editor.doc.slideOrder.length <= 1) throw new Error('请至少保留一张幻灯片。')
        const part = editor.doc.slides[page]?.origin?.part
        if (part && props.isDisplayedSlide?.(part))
          throw new Error('工程中有视图正在展示这一页。请先在属性中切换这些视图的展示页，再删除。')
        editor.exec({ type: 'RemoveSlide', id: page })
        navigate(editor.doc.slideOrder[Math.min(index, editor.doc.slideOrder.length - 1)]!)
        setError(null)
      } else {
        const order = editor.doc.slideOrder
        const after = action === 'up' ? (index > 1 ? order[index - 2]! : null) : order[index + 1]
        if (action === 'up' && index === 0 || action === 'down' && !after) return
        editor.exec({ type: 'MoveSlide', id: page, at: { after: after ?? null } })
      }
    } catch (reason) { setError(message(reason)) }
  }
  const selectedIds = session.current && page ? pptxSelectionIds(session.current.editor, page, selection) : []
  const objectIds = selection.kind === 'elements' ? selectedIds : []
  const single = selectedIds.length === 1 ? session.current?.editor.doc.elements[selectedIds[0]] : undefined
  const livePropertySlide = props.snapshot.inspection?.slides.find(slide => slide.part === propertyTarget?.part)
  const livePropertyObject = propertyTarget && inspectedObject(livePropertySlide, propertyTarget.shapeId, propertyTarget.shapeKind)
  if (propertyTarget && !propertyDraft.current && livePropertySlide && livePropertyObject) {
    propertyProjection.current = { ...propertyTarget, slide: livePropertySlide, object: livePropertyObject }
  }
  // A refreshed file may remove this object or page. Its dirty panel must stay
  // mounted until Apply/Cancel, otherwise its cleanup would silently drop input.
  const retainedProperty = propertyTarget && propertyProjection.current?.part === propertyTarget.part
    && propertyProjection.current.shapeId === propertyTarget.shapeId && propertyProjection.current.shapeKind === propertyTarget.shapeKind
    ? propertyProjection.current : null
  const propertySlide = propertyDraft.current ? retainedProperty?.slide : livePropertySlide ?? retainedProperty?.slide
  const propertyObject = propertyDraft.current ? retainedProperty?.object : livePropertyObject ?? retainedProperty?.object
  const canEdit = Boolean(ready && !playing && !propertyDirty)
  const runProps = canEdit ? view.current?.queryRunProps() ?? (session.current && page ? queryPptxObjectRunProps(session.current.editor, page) : null) : null
  const fontSize = runProps?.size.value ? Math.round(runProps.size.value * .75 * 10) / 10 : ''
  const fontSizes = [...new Set([10,12,14,16,18,20,24,28,32,40,48,60,72, ...(fontSize ? [fontSize] : [])])].sort((a,b) => a - b)
  const rgb = runProps?.color.value?.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)?.slice(1, 4)
  const textColor = runProps?.color.value?.match(/^#?([a-f\d]{6})$/i)?.[1]
    ?? rgb?.map(value => Number(value).toString(16).padStart(2, '0')).join('') ?? '000000'
  const tableHasCell = selection.kind === 'table' && selection.cells.length > 0 || selection.kind === 'text' && Boolean(selection.cell)
  const tableProperties = session.current && page ? queryPptxTableSelection(session.current.editor, page) : null
  const index = page ? slides.indexOf(page) : 0
  // Follow keyboard navigation and slide reordering. Typing or rendering a
  // thumbnail must leave a manually scrolled rail and the canvas focus alone.
  useLayoutEffect(() => { if (page && !playing) revealCurrentPage() }, [page, index, playing])
  const button = (label: ReactNode, title: string, action: () => void, disabled = false) =>
    <button type="button" title={title} aria-label={title} disabled={!canEdit || disabled} onClick={action}>{label}</button>
  const scales = [25, 50, 75, 100, 125, 150, 200, 300]
  const changeZoom = (direction: 1 | -1) => {
    const current = (view.current?.zoom ?? 1) * 100
    const next = direction > 0 ? scales.find(value => value > current) : [...scales].reverse().find(value => value < current)
    if (next) setZoom(next / 100)
  }
  const arrangement = (value: string) => canvas((editor, slideId) => arrangePptxObjects(editor, slideId, value))
  const tableAction = (value: PptxTableAction) => canvas((editor, slideId) => editPptxTable(editor, slideId, value))
  function measureSelection() {
    const root = surface.current
    if (!root) return null
    const text = window.getSelection()
    if (selection.kind === 'text' && text?.rangeCount && !text.isCollapsed && root.contains(text.anchorNode)) {
      return text.getRangeAt(0).getBoundingClientRect()
    }
    if (!selectedIds.length) return null
    return unionBoxes(Array.from(root.querySelectorAll('[data-edit-id]'))
      .filter(node => selectedIds.includes(node.getAttribute('data-edit-id') ?? ''))
      .map(node => node.getBoundingClientRect())) ?? root.getBoundingClientRect()
  }
  const editor = session.current?.editor
  const focus = editor && page ? pptxFocus(editor, page, tableProperties) : null
  const selectedObject = focus?.shapeIds.length === 1 ? inspectedObject(props.snapshot.inspection?.slides.find(slide => slide.part === focus.part),
    focus.shapeIds[0], shapeKind(single?.src.kind)) : undefined
  const textSelection = selection.kind === 'text' && (selection.anchor.p !== selection.focus.p
    || selection.anchor.r !== selection.focus.r || selection.anchor.off !== selection.focus.off) ? selection : null
  const textObject = textSelection && editor?.effectiveElement(textSelection.id)
  const editableText = textSelection && !textSelection.cell && textObject?.kind === 'shape' && textObject.text
    ? capturePptxText(textSelection, textObject.text.paragraphs) : undefined
  const tableSelection = selection.kind === 'table' || selection.kind === 'text' && Boolean(selection.cell)
  const tableCells = tableSelection ? focus?.tableCells : undefined
  // Clicking an empty table can select the object before a cell receives
  // focus. The range preview names the first target and shows every offset.
  const rangeCells = tableCells?.length ? tableCells
    : single?.src.kind === 'table' && selection.kind === 'elements' ? [{ row: 0, column: 0 }] : undefined
  const selectionLabel = tableCells ? pptxTableCellsLabel(tableCells) + (textSelection ? ' · 所选文字' : '')
    : textSelection ? '所选文字' : tableSelection ? '表格选区'
    : selectedIds.length === 1 ? selectedObject?.name || '所选对象' : `${selectedIds.length} 个对象`
  const hasObjectReference = Boolean(focus?.shapeIds.length && focus.shapeIds.length === selectedIds.length)
  const officeSelection: OfficeSelection | null = focus && focus.page >= 0 && selectedIds.length > 0 ? {
      scope: hasObjectReference ? 'object' : 'page', focus: hasObjectReference ? focus : { page: focus.page, part: focus.part },
      label: `第 ${focus.page + 1} 页 · ${selectionLabel}`,
      text: editableText?.selected,
      readText: textSelection ? () => {
        const native = window.getSelection()
        return native?.anchorNode && surface.current?.contains(native.anchorNode) ? native.toString() : undefined
      } : undefined,
      // A substring inside a cell is narrower than a tableCell edit.
      editScope: focus.part && hasObjectReference && (!tableSelection || tableCells) && (!textSelection || editableText)
        ? { format: 'pptx', page: focus.page, part: focus.part, shapeIds: focus.shapeIds,
          ...(tableCells ? { tableCells } : {}), ...(editableText ? { text: editableText.spans } : {}) }
        : undefined,
      readEditVersion: () => sequence.current,
      validatePrepared: binding => {
        if (source.current.binding.fileVersion !== binding.fileVersion || source.current.binding.bindingVersion !== binding.bindingVersion)
          throw new Error('画布和草稿版本不一致，请重新选择。')
        const slide = source.current.inspection?.slides.find(value => value.part === focus.part && value.index === focus.page)
        if (!slide || !focus.shapeIds.every(id => inspectedObject(slide, id))) {
          throw new Error('所选对象在草稿中无法唯一定位，请重新选择。')
        }
        if (tableCells) {
          const table = slide.shapes.find(shape => shape.shapeId === focus.shapeIds[0])
          if (!table?.editable.includes('tableCell') || !tableCells.every(({ row, column }) => table.cells?.[row]?.[column] !== undefined))
            throw new Error('所选单元格在草稿中找不到，请重新选择。')
        }
        if (editableText) {
          const object = slide.shapes.find(shape => shape.shapeId === focus.shapeIds[0])
          const matches = editableText.rendered.every((renderedRuns, paragraph) => {
            const runs = object?.runs[editableText.firstParagraph + paragraph]
            return runs?.length === renderedRuns.length && runs.every((item, index) => item.text === renderedRuns[index])
          })
          if (!object?.editable.includes('runText') || !matches) {
            throw new Error('所选文字无法对应到原件中的文字片段，请重新选择。')
          }
        }
      } } : null
  const hasUnsavedChanges = dirty || props.snapshot.draftDirty
  async function importGlx() {
    if (converting || !props.onImportGlx || !canEdit) return
    const captured = session.current
    setConverting(true); setError(null)
    try {
      if (!await flushRef.current() || !alive.current || session.current !== captured || latest.current.active === false) return
      await latest.current.onImportGlx?.()
    } catch (reason) { if (alive.current) setError(message(reason)) }
    finally { if (alive.current) setConverting(false) }
  }
  async function toggleProperties(openSelected = false) {
    if (propertyTarget && !openSelected) { setPropertyTarget(null); return }
    const current = session.current, slideId = view.current?.slideId
    if (!current || !slideId) return
    const ids = pptxSelectionIds(current.editor, slideId)
    if (!await flushRef.current()) return
    if (session.current !== current || view.current?.slideId !== slideId || JSON.stringify(pptxSelectionIds(current.editor, slideId)) !== JSON.stringify(ids)) {
      setError('保存期间选区已改变，请重新打开精细属性。'); return
    }
    const slide = current.editor.doc.slides[slideId]
    const origin = ids.length === 1 ? current.editor.doc.elements[ids[0]]?.meta.origin : undefined
    if (!slide?.origin?.part || !origin || origin.part !== slide.origin.part) { setError('请选择当前页中可编辑的对象。'); return }
    const shapeId = String(origin.spid), kind = shapeKind(current.editor.doc.elements[ids[0]]?.src.kind)
    const inspected = latest.current.snapshot.inspection?.slides.find(item => item.part === origin.part)
    if (inspected && !inspectedObject(inspected, shapeId, kind)) {
      setError('原件中无法唯一定位这个对象，无法应用精细属性。'); return
    }
    setPropertyTarget({ part: slide.origin.part, shapeId, shapeKind: kind })
  }
  async function togglePlayback() {
    if (playing) { returningFromPlayback.current = true; setPlaying(false) }
    else if (await flushRef.current()) { setPlaybackIndex(rememberedIndex.current); setPlaying(true) }
  }
  function groupObjects() {
    canvas((editor, slideId) => editor.exec({ type: 'Group', ids: pptxObjectSelection(editor, slideId) }))
  }
  function ungroupObjects() {
    canvas((editor, slideId) => {
      const [id] = pptxObjectSelection(editor, slideId)
      if (id) editor.exec({ type: 'Ungroup', id })
    })
  }
  function formatParagraph(value: string) {
    formatText(value === 'clear' ? { kind: 'clear' } : { kind: 'paragraph', props: value === 'bullet'
      ? { bullet: { kind: 'char', char: '•' } } : value === 'number'
        ? { bullet: { kind: 'autoNum', type: 'arabicPeriod' } } : value === 'noBullet'
          ? { bullet: { kind: 'none' } } : { align: value as 'left' | 'center' | 'right' | 'justify' } })
  }
  const fontControls = <>
    <select aria-label="字体" value={runProps?.font.value ?? ''} disabled={!canEdit || !runProps} onChange={event => formatText({ kind: 'run', props: { font: event.target.value } })}>
      <option value="">{runProps?.font.mixed ? '混合字体' : '字体'}</option>
      {[...new Set(['Microsoft YaHei','SimSun','Arial','Calibri','Times New Roman', ...(runProps?.font.value ? [runProps.font.value] : [])])].map(font => <option key={font} value={font}>{font === 'Microsoft YaHei' ? '微软雅黑' : font === 'SimSun' ? '宋体' : font}</option>)}
    </select>
    <select aria-label="字号" title="字号（磅）" value={fontSize} disabled={!canEdit || !runProps} onChange={event => {
      const size = Number(event.target.value) / .75; if (size) formatText({ kind: 'run', props: { size } })
    }}><option value="">{runProps?.size.mixed ? '混合字号' : '字号'}</option>{fontSizes.map(n => <option key={n} value={n}>{n}</option>)}</select>
  </>
  const fontColor = <label className="pptx-editor__color">字色<input type="color" aria-label="文字颜色" value={'#' + textColor} disabled={!canEdit || !runProps}
    onChange={event => formatText({ kind: 'run', props: { color: event.target.value } })} /></label>
  const objectArrangement = <select aria-label="排列对象" value="" disabled={!canEdit || !objectIds.length} onChange={event => arrangement(event.target.value)}>
    <option value="">排列</option>
    <optgroup label="层级"><option value="front">置于顶层</option><option value="forward">上移一层</option><option value="backward">下移一层</option><option value="back">置于底层</option></optgroup>
    <optgroup label="对齐" disabled={objectIds.length < 2}><option value="left">左对齐</option><option value="center">水平居中</option><option value="right">右对齐</option><option value="top">顶部对齐</option><option value="middle">垂直居中</option><option value="bottom">底部对齐</option></optgroup>
    <optgroup label="分布" disabled={objectIds.length < 3}><option value="horizontal">水平分布</option><option value="vertical">垂直分布</option></optgroup>
    <optgroup label="旋转"><option value="rotate">旋转 15 度</option><option value="flipH">水平翻转</option><option value="flipV">垂直翻转</option></optgroup>
  </select>
  const shapeSelection = objectIds.length > 0 && objectIds.every(id => editor?.doc.elements[id]?.src.kind === 'shape')
  const fill = editor && shapeSelection ? queryElementFill(editor.doc, objectIds) : null
  const contextLabel = single?.src.kind === 'image' ? '图片' : single?.src.kind === 'table' ? '表格' : shapeSelection ? '形状' : null
  function contextTools(ribbon: boolean) {
    const command = (icon: LucideIcon, caption: string, label: string, action: () => void, disabled = false) =>
      ribbon ? <RibbonButton icon={icon} label={label} caption={single?.src.kind === 'table' ? undefined : caption}
        onClick={action} disabled={!canEdit || disabled} /> : button(caption, label, action, disabled)
    return <>
      {canEdit && single?.src.kind === 'image' && <div className="pptx-editor__tools" role="group" aria-label="图片工具">
        <span>图片</span>{command(Crop, '裁剪', '裁剪选中图片', () => canvas(() => view.current?.startImageCrop()))}
        {command(Check, '完成裁剪', '完成图片裁剪', () => view.current?.endImageCrop())}
        {command(ImagePlus, '替换图片', '替换选中图片', () => { void view.current?.chooseReplacementImage().catch(reason => setError(message(reason))) })}
      </div>}
      {canEdit && shapeSelection && <div className="pptx-editor__tools" role="group" aria-label="形状工具">
        <span>形状</span><label className="pptx-editor__color">{fill?.mixed ? '混合填充' : '填充'}<input type="color" aria-label="形状填充颜色"
          value={colorHex(fill?.value?.type === 'solid' ? fill.value.color : undefined)}
          onChange={event => { const color = event.target.value; canvas((editor, slideId) => editor.exec(...pptxObjectSelection(editor, slideId).map(id => ({ type: 'SetFill' as const, id, fill: { type: 'solid' as const, color } })))) }} /></label>
        {command(Eraser, '无填充', '清除形状填充', () => canvas((editor, slideId) => editor.exec(...pptxObjectSelection(editor, slideId).map(id => ({ type: 'SetFill' as const, id, fill: { type: 'none' as const } })))))}
      </div>}
      {canEdit && single?.src.kind === 'table' && <div className="pptx-editor__tools" role="group" aria-label="表格工具">
        <span>表格</span>{command(TableRowsSplit, '添加行', '表格添加行', () => tableAction('addRow'))}{command(TableColumnsSplit, '添加列', '表格添加列', () => tableAction('addColumn'))}
        {command(PanelBottomClose, '删除行', '删除所选单元格所在行', () => tableAction('removeRow'), !tableHasCell)}
        {command(PanelRightClose, '删除列', '删除所选单元格所在列', () => tableAction('removeColumn'), !tableHasCell)}
        {command(TableCellsMerge, '合并', '合并所选单元格', () => tableAction('merge'), selection.kind !== 'table' || selection.cells.length < 2)}
        {command(TableCellsSplit, '拆分', '拆分所选单元格', () => tableAction('split'), !tableHasCell)}
      </div>}
      {canEdit && tableProperties && <PptxTableTools key={tableProperties.id} selection={tableProperties}
        onFormat={format => canvas((editor, slideId) => formatPptxTable(editor, slideId, format))} />}
    </>
  }
  const design = ready && editor && page && !playing ? {
    editor, page, disabled: !canEdit, currentView: () => view.current, canvas, onError: (reason: unknown) => setError(message(reason)),
  } : null
  const fieldSpan = editableText?.rendered.length === 1 ? editableText.spans[0] : undefined
  const actions = <>
    {!playing && <OfficeFieldButton disabled={!canEdit || saving} table={focus?.part && focus.shapeIds.length === 1 && rangeCells ? {
      label: '第 ' + (focus.page + 1) + ' 页 · ' + (selectedObject?.name || '表格 #' + focus.shapeIds[0]),
      target: { format: 'pptx', part: focus.part, shapeId: focus.shapeIds[0],
        row: Math.min(...rangeCells.map(cell => cell.row)), column: Math.min(...rangeCells.map(cell => cell.column)) },
    } : undefined} target={focus?.shapeIds.length === 1 && !tableSelection
      ? { slide: focus.page, shapeId: focus.shapeIds[0], paragraph: fieldSpan?.paragraph ?? 0,
        start: fieldSpan ? editableText!.rendered[0].slice(0, fieldSpan.run).join('').length + fieldSpan.from : 0,
        text: fieldSpan ? editableText!.selected : '' } : undefined} />}
    {props.onAutoSaveChange && <label className="office-autosave-toggle"><input type="checkbox" role="switch" checked={props.autoSave ?? false}
      onChange={event => props.onAutoSaveChange?.(event.target.checked)} />{props.autoSave && props.retrySaveAs ? '自动保存已暂停' : '自动保存'}</label>}
    <RibbonSaveActions busy={!ready || propertyDirty || saving} dirty retrySaveAs={props.retrySaveAs}
      onSave={() => { void (props.onSave?.() ?? flushRef.current()) }} onSaveAs={props.onSaveAs} />
    <RibbonButton icon={Undo2} label="撤销" title="撤销（Ctrl+Z）" disabled={!canEdit || saving || !dirty && !props.snapshot.history?.undoDepth}
      onClick={() => void history('undo')} />
    <RibbonButton icon={Redo2} label="重做" title="重做（Ctrl+Y）" disabled={!canEdit || saving || !props.snapshot.history?.redoDepth}
      onClick={() => void history('redo')} />
    {playing ? <button type="button" className="pptx-editor__play" title="返回编辑（Esc）" disabled={saving || !ready} onClick={() => void togglePlayback()}>
      <Square size={14} />返回编辑
    </button> : <RibbonButton icon={Play} label="播放" disabled={saving || !ready}
      className="pptx-editor__play" onClick={() => void togglePlayback()} />}
  </>
  const objectTools = <>
    <RibbonGroup label="排列">
      <RibbonRow>{objectArrangement}</RibbonRow>
      <RibbonRow>
        <RibbonButton icon={Group} label="组合选中对象" disabled={!canEdit || objectIds.length < 2} onClick={groupObjects} />
        <RibbonButton icon={Ungroup} label="解组" disabled={!canEdit || objectIds.length !== 1 || single?.src.kind !== 'group'} onClick={ungroupObjects} />
        <RibbonButton icon={SquareDashedMousePointer} label="全选本页对象（Ctrl+A）" disabled={!canEdit} onClick={() => canvas(selectAllPptxObjects)} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="编辑">
      <RibbonButton icon={Search} label="查找或替换文字" caption="查找" disabled={!canEdit} onClick={() => view.current?.openTextSearch()} />
      <RibbonButton icon={Layers} label="对象选择窗格" caption="对象" aria-pressed={showObjects} disabled={!canEdit} onClick={() => setShowObjects(value => !value)} />
      {props.onEdit && <RibbonButton icon={SlidersHorizontal} label={propertyTarget ? '收起属性' : '精细属性'} caption="属性" aria-pressed={Boolean(propertyTarget)}
        disabled={!canEdit || !propertyTarget && selectedIds.length !== 1} onClick={() => void toggleProperties()} />}
    </RibbonGroup>
  </>
  const home = <>
    <RibbonGroup label="画布">
      <RibbonRow>
        <RibbonButton icon={MousePointer2} label="选择对象" disabled={!ready || playing} aria-pressed={!pan.hand}
          title="选择对象（Shift 多选，页内空白处框选）" onClick={() => pan.setHand(false)} />
      </RibbonRow>
      <RibbonRow>
        <RibbonButton icon={Hand} label="平移画布" disabled={!ready || playing} aria-pressed={pan.hand}
          title="平移画布（也可按住空格拖动）" onClick={() => pan.setHand(true)} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="剪贴板">
      <RibbonButton icon={ClipboardPaste} label="粘贴对象（Ctrl+V）" caption="粘贴" disabled={!canEdit || clipboardBusy} onClick={() => void clipboard('paste')} />
      <div className="office-ribbon__stack">
        <RibbonRow><RibbonButton icon={Scissors} label="剪切对象（Ctrl+X）" disabled={!canEdit || !objectIds.length || clipboardBusy} onClick={() => void clipboard('cut')} /></RibbonRow>
        <RibbonRow><RibbonButton icon={Copy} label="复制对象（Ctrl+C）" disabled={!canEdit || !objectIds.length || clipboardBusy} onClick={() => void clipboard('copy')} /></RibbonRow>
      </div>
    </RibbonGroup>
    <RibbonGroup label="字体">
      <RibbonRow>{fontControls}</RibbonRow>
      <RibbonRow>
        {(['b','i','u'] as const).map((flag, at) => <RibbonButton key={flag} icon={[Bold, Italic, Underline][at]} label={['文字加粗','文字斜体','文字下划线'][at]}
          disabled={!canEdit || !runProps} aria-pressed={runProps?.[flag].mixed ? 'mixed' : Boolean(runProps?.[flag].value)}
          onClick={() => formatText({ kind: 'run', props: { [flag]: !runProps?.[flag].value } })} />)}
        {fontColor}
        <RibbonButton icon={Paintbrush} label="复制文字与对象格式" disabled={!canEdit || selectedIds.length !== 1}
          onClick={() => canvas(() => view.current?.startFormatPainter())} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="段落">
      <RibbonRow>
        {([['left', AlignLeft, '左对齐'], ['center', AlignCenter, '居中'], ['right', AlignRight, '右对齐'], ['justify', AlignJustify, '两端对齐']] as const)
          .map(([value, icon, label]) => <RibbonButton key={value} icon={icon} label={label} disabled={!canEdit || !runProps} onClick={() => formatParagraph(value)} />)}
      </RibbonRow>
      <RibbonRow>
        {([['bullet', List, '项目符号'], ['number', ListOrdered, '编号'], ['noBullet', ListX, '取消列表'], ['clear', Eraser, '清除字符格式']] as const)
          .map(([value, icon, label]) => <RibbonButton key={value} icon={icon} label={label} disabled={!canEdit || !runProps} onClick={() => formatParagraph(value)} />)}
      </RibbonRow>
    </RibbonGroup>
    {objectTools}
  </>
  const insert = <>
    <RibbonGroup label="内容">
      <RibbonButton icon={TextCursorInput} label="插入文本框" caption="文本框" disabled={!canEdit}
        onClick={() => canvas((editor, slideId) => insertPptxShape(editor, slideId, 'rect', true))} />
      <RibbonButton icon={Image} label="插入图片" caption="图片" disabled={!canEdit}
        onClick={() => { void view.current?.chooseImage().catch(reason => setError(message(reason))) }} />
      <RibbonButton icon={Table2} label="插入表格" caption="表格" disabled={!canEdit}
        onClick={() => canvas(() => view.current?.insertTable(3, 3))} />
    </RibbonGroup>
    <RibbonGroup label="插入形状">
      {([['rect', RectangleHorizontal, '矩形'], ['roundRect', SquareRoundCorner, '圆角矩形'], ['ellipse', Circle, '椭圆'],
        ['triangle', Triangle, '三角形'], ['rightArrow', ArrowBigRight, '箭头'], ['line', Minus, '直线']] as const)
        .map(([preset, icon, caption]) => <RibbonButton key={preset} icon={icon} label={'插入' + caption} caption={caption} disabled={!canEdit}
          onClick={() => canvas((editor, slideId) => insertPptxShape(editor, slideId, preset))} />)}
    </RibbonGroup>
  </>
  const show = <>
    <RibbonGroup label="放映">
      <RibbonButton icon={Presentation} label="从当前页播放" caption="从当前页" disabled={saving || !canEdit} onClick={() => void togglePlayback()} />
    </RibbonGroup>
    {design && <PptxMotionTools key={design.page} {...design} timingPanel={timingPanel} />}
    {props.onImportGlx && <RibbonGroup label="转换">
      <RibbonButton icon={PanelsTopLeft} label={converting ? '正在转换…' : '从原件创建工程'} caption={converting ? '正在转换…' : '从原件创建工程'}
        disabled={!canEdit || saving || converting} title="用当前演示文稿创建 GLX 工程，包含未保存的修改并保留 PPT 原件" onClick={() => void importGlx()} />
    </RibbonGroup>}
  </>
  return <div className="pptx-editor" ref={root} aria-label="PPT 原件编辑器" inert={discard === 'reloading' || undefined}>
    <div className="pptx-editor__head" ref={toolbar} data-playing={playing || undefined}>
      <OfficeRibbon label="演示文稿功能区" header={actions} tabs={[
        { label: '开始', content: home, className: 'pptx-editor__toolbar', toolbarLabel: '演示文稿编辑工具' },
        { label: '插入', content: insert, className: 'pptx-editor__toolbar' },
        { label: '设计', content: design && <PptxDesignTools key={design.page} {...design} />, className: 'pptx-editor__toolbar' },
        { label: '放映', content: show, className: 'pptx-editor__toolbar' },
        ...(contextLabel && canEdit ? [{ label: contextLabel, className: 'pptx-editor__toolbar', content: <>
          <RibbonGroup label={contextLabel + '格式'}>{contextTools(true)}</RibbonGroup>
          {single?.src.kind !== 'table' && objectTools}
        </> }] : []),
      ]} />
    </div>
    <DismissibleError className="pptx-editor__notice" message={error} onDismiss={() => { setError(null); setDiscard(null) }}>
      {props.onDiscardLocalChanges && dirty && !saving && (discard
        ? <span className="embedded-office__discard">
          仅放弃这份 PPT 尚未写入工程的修改，其他内容保留。
          <button type="button" onClick={() => {
            setDiscard('reloading')
            void props.onDiscardLocalChanges!().catch(reason => { setError(message(reason)); setDiscard(null) })
          }}>确认放弃并重载</button>
          <button type="button" onClick={() => setDiscard(null)}>继续编辑</button>
        </span>
        : <button type="button" onClick={() => setDiscard('confirm')}>放弃本次 PPT 修改…</button>)}
    </DismissibleError>
    {props.snapshot.history?.notice && <div className="pptx-editor__notice" role="status">{props.snapshot.history.notice}</div>}
    {openError ? <><DismissibleError className="pptx-editor__notice" message={openError} />
      <PptxFilePreview bytes={props.snapshot.bytes} name={props.name} active={props.active}
        onOpenExternal={props.onOpenExternal} onImportGlx={props.onImportGlx}
        onReload={async () => { await props.onReload(); setReload(n => n + 1) }} /></>
      : playing ? <PptxFilePreview bytes={source.current.bytes} name={props.name} active={props.active} initialSlide={playbackIndex} startPlaying editorPlayback
        onExitPlayback={() => { if (!saving && ready) void togglePlayback() }}
        onPageChange={at => {
          setPlaybackIndex(at)
          rememberedIndex.current = at
          const editor = session.current?.editor, slideId = editor?.doc.slideOrder[at]
          rememberedPart.current = slideId ? editor?.doc.slides[slideId]?.origin?.part : undefined
          // The edit canvas is unmounted during playback. Reference the displayed page without its old object selection.
          latest.current.onFocusChange?.({ page: at, part: rememberedPart.current, shapeIds: [] })
        }}
        onOpenExternal={props.onOpenExternal} onImportGlx={props.onImportGlx} />
      : <div className="pptx-editor__body">
        <aside className="pptx-editor__pages" aria-label="幻灯片页面栏">
          <div className="pptx-editor__page-actions">
            {button(<Plus />, '新增幻灯片', () => changeSlide('add'))}
            {button(<CopyPlus />, '复制幻灯片', () => changeSlide('duplicate'))}
            {button(<Trash2 />, '删除幻灯片', () => changeSlide('delete'), slides.length < 2)}
          </div>
          <ol>{slides.map((id, at) => <li key={id}>
            <button type="button" className={page === id ? 'is-active' : ''} aria-current={page === id ? 'page' : undefined}
              aria-label={'幻灯片 ' + (at + 1)} onClick={() => navigate(id)}>
              <span className="pptx-editor__page-number">{at + 1}</span>
              {session.current && <PptxPageLabel editor={session.current.editor} id={id} index={at} revision={pageVersions.current.get(id) ?? 0} />}
            </button>
          </li>)}</ol>
          <div className="pptx-editor__page-actions">
            {button(<ArrowUp />, '上移幻灯片', () => changeSlide('up'), index <= 0)}
            {button(<ArrowDown />, '下移幻灯片', () => changeSlide('down'), index >= slides.length - 1)}
          </div>
        </aside>
        <div className="pptx-editor__viewport" ref={viewport} data-zoomed={zoom > 0} {...pan.events}>
          {!ready && <p role="status">正在打开可编辑文稿…</p>}
          <div ref={surface} className="pptx-editor__surface" data-testid="pptx-edit-surface" tabIndex={-1} inert={propertyDirty || undefined}
            onPointerDownCapture={() => { pointerDown.current = true }}
            onContextMenu={event => {
              const target = event.target as Element
              if (target.closest('[contenteditable="true"]')) return
              event.preventDefault()
              showContextMenu(event.clientX, event.clientY, target.closest<HTMLElement>('[data-edit-id]')?.dataset.editId ?? null)
            }} />
        </div>
        <div className="pptx-editor__inspector">
        {showObjects && <aside className="pptx-editor__objects" aria-label="对象选择窗格" inert={propertyDirty || undefined}>
          <div className="pptx-editor__objects-heading"><strong>本页对象</strong><button type="button" aria-label="关闭对象选择窗格" onClick={() => setShowObjects(false)}><X /></button></div>
          <div ref={objectPane} className="pptx-editor__object-list" />
        </aside>}
        {propertyTarget && propertySlide && propertyObject && props.onEdit && <PptxObjectPanel
          key={[propertyTarget.part, propertyTarget.shapeId, propertyTarget.shapeKind].join(':')} object={propertyObject} slide={propertySlide}
          disabled={saving || !ready} onDirtyChange={propertyDirtyChanged}
          onApply={async (edits, chartText) => {
            if (session.current?.editor.isDirty()) throw new Error('画布中有尚未保存的修改，请先保存再应用精细属性。')
            if (!sameBinding(source.current.binding, latest.current.snapshot.binding)) throw new Error('属性输入基于旧版本，未覆盖新内容。请取消输入并重新选择对象。')
            await latest.current.onEdit!(edits, chartText)
          }} />}
        </div>
      </div>}
    <OfficeSelectionTools active={props.active !== false && !playing} focusEditor={focusCanvas}
      viewport={() => viewport.current} measure={measureSelection} aboveOffset={32} selectionKey={JSON.stringify([page, selection])} placementKey={sequence.current + '/' + zoom}
      suspended={!canEdit || Boolean(contextMenu) || composing.current || timingOpen}
      selection={officeSelection}>
      {props.onEdit && selectedObject?.chart?.series.some(series => series.values.length) &&
        <QuickBarButton label="编辑图表数据" text="编辑数据" icon={<Table2 size={14} />}
          pressed={propertyObject === selectedObject} onClick={() => void toggleProperties(propertyObject !== selectedObject)} />}
      {runProps && (['b','i','u'] as const).map((flag, at) => <QuickBarButton key={flag} label={['加粗','斜体','下划线'][at]}
        icon={<span className={'pptx-editor__format-' + flag}>{['B','I','U'][at]}</span>}
        pressed={runProps[flag].mixed ? 'mixed' : Boolean(runProps[flag].value)}
        onClick={() => formatText({ kind: 'run', props: { [flag]: !runProps[flag].value } })} />)}
      {objectIds.length > 0 && <>
        <QuickBarButton label="创建对象副本（Ctrl+D）" icon={<CopyPlus size={14} />} onClick={duplicateObjects} />
        <QuickBarButton label="删除选中对象" icon={<Trash2 size={14} />} danger onClick={() => canvas(deletePptxObjects)} />
      </>}
      <QuickBarPopoverButton label="更多对象与文字操作" text="更多">{() => <div className="pptx-selection-more">
      <div className="pptx-editor__tools" role="group" aria-label="对象与文字工具">
        {button('复制', '复制对象（Ctrl+C）', () => { void clipboard('copy') }, !objectIds.length || clipboardBusy)}
        {button('剪切', '剪切对象（Ctrl+X）', () => { void clipboard('cut') }, !objectIds.length || clipboardBusy)}
        <span className="pptx-editor__divider" />
        {button('组合', '组合选中对象', groupObjects, objectIds.length < 2)}
        {button('解组', '解组', ungroupObjects, objectIds.length !== 1 || single?.src.kind !== 'group')}
        {objectArrangement}
        <span className="pptx-editor__divider" />
        {fontControls}
        {fontColor}
        <select aria-label="段落格式" value="" disabled={!canEdit || !runProps} onChange={event => formatParagraph(event.target.value)}><option value="">段落</option><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option><option value="justify">两端对齐</option><option value="bullet">项目符号</option><option value="number">编号</option><option value="noBullet">取消列表</option><option value="clear">清除字符格式</option></select>
        {button('格式刷', '复制文字与对象格式', () => canvas(() => view.current?.startFormatPainter()), selectedIds.length !== 1)}
      </div>
      {contextTools(false)}
      </div>}</QuickBarPopoverButton>
      <span ref={registerSelectionUi} />
    </OfficeSelectionTools>
    <footer className="pptx-editor__foot">
    <FitRow className="pptx-editor__footer">
      <strong title={props.name}>{props.name}</strong>
      <span className="pptx-editor__status" role="status">{saving ? '正在处理…' : hasUnsavedChanges ? '未保存' : '已保存'}</span>
      <span>{slides.length ? '第 ' + ((playing ? playbackIndex : index) + 1) + ' / ' + slides.length + ' 页' : ''}</span>
      {!playing && ready > 0 && <span title="双击文字编辑 · Shift 多选 · 页内空白处框选 · Ctrl+D 创建副本">
        {selectedIds.length ? '已选 ' + selectedIds.length + ' 个对象' : '双击文字编辑'} · 空格拖动画布
      </span>}
      <span className="pptx-editor__spacer" />
      {!playing && ready > 0 && <div className="pptx-editor__zoom">
        <button type="button" aria-label="缩小" title="缩小" disabled={zoom === .25} onClick={() => changeZoom(-1)}><Minus /></button>
        <select aria-label="幻灯片缩放" value={zoom} onChange={event => setZoom(Number(event.target.value))}>
          <option value={0}>适应窗口</option>
          {scales.map(value => <option value={value/100} key={value}>{value}%</option>)}
        </select>
        <button type="button" aria-label="放大" title="放大" disabled={zoom === 3} onClick={() => changeZoom(1)}><Plus /></button>
        <button type="button" aria-label="适应窗口并居中" title="适应窗口并居中" onClick={() => {
          if (zoom) setZoom(0)
          else if (viewport.current) centerPptxViewport(viewport.current)
        }}><Scan /></button>
      </div>}
      {props.onOpenExternal && <button type="button" title="外部打开" aria-label="外部打开" onClick={() => { void props.onOpenExternal?.() }}><ExternalLink /></button>}
    </FitRow>
    </footer>
    {contextMenu && <div className="pptx-editor__context-menu" role="menu" aria-label="对象快捷操作" style={{ left: contextMenu.x, top: contextMenu.y }}>
      {[
        ['复制', () => { void clipboard('copy') }, !objectIds.length || clipboardBusy],
        ['剪切', () => { void clipboard('cut') }, !objectIds.length || clipboardBusy],
        ['粘贴', () => { void clipboard('paste') }, clipboardBusy],
        ['创建副本', duplicateObjects, !objectIds.length],
        ['删除', () => canvas(deletePptxObjects), !objectIds.length],
        ['置于顶层', () => arrangement('front'), !objectIds.length],
        ['置于底层', () => arrangement('back'), !objectIds.length],
        ['全选本页对象', () => canvas(selectAllPptxObjects), false],
      ].map(([label, action, disabled]) => <button key={String(label)} type="button" role="menuitem" disabled={!canEdit || Boolean(disabled)}
        onClick={() => { setContextMenu(null); (action as () => void)() }}>{String(label)}</button>)}
    </div>}
  </div>
})
