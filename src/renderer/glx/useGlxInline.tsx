import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import type { GlxSurfaceEmpty, GlxSurfaceProps, OpenPoint } from './GlxSurface'
import { moveHit, replaceHitImage, type EditorHit } from './glxSourceEditing'
import { bytesToDataUrl } from '../export/base64'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import { formatInlineSource } from './glxInlineFormat'
import { GlxInlineActions } from './GlxInlineBar'
import { GlxInlineGeometry } from './GlxInlineGeometry'
import { useGlxInlineHover } from './useGlxInlineHover'
import { blankHit, canWriteFrame, inlineField, inlinePlacement, requestInlineHit, restoreInlineSelection,
  type GlxInlineHit, type InlinePlacement } from './glxInlineTarget'
import { GlxInlineInput, type InlineDraft } from './GlxInlineInput'
import { pickGestureTarget } from './glxGesturePick'
import './glxInline.css'

export type { GlxInlineHit } from './glxInlineTarget'
type Options = {
  active: boolean; readOnly?: boolean; pageId?: string; revision?: number; project?: ProjectData
  onCommit(path: string, source: string, expectedRevision: number): Promise<void>
  onError(message: string): void; onDirtyChange(dirty: boolean): void
  onHit?(value?: GlxInlineHit): void; onOpen: GlxSurfaceProps['onOpen']
  onAsk?(target: GlxInlineHit): void
  onBehavior?(target: GlxInlineHit, mode: 'action' | 'animation'): void
  onSelectWhole?(target: GlxInlineHit): void
}
type Outline = { placement: InlinePlacement; hit: EditorHit; dx: number; dy: number; selected?: boolean }
const explain = (e: unknown) => e instanceof Error ? e.message : '原件修改未提交。'
const outdated = '画面或原稿已经变化，请重新定位。'

function writable(p: InlinePlacement, options: Options) {
  return options.active && !options.readOnly && options.revision === p.revision &&
    options.project?.files[p.path] === p.source && canWriteFrame(p.frame)
}

export function useGlxInline(options: Options) {
  const latest = useRef(options), gesture = useRef<AbortController | null>(null)
  latest.current = options
  const current = useRef<InlineDraft | null>(null), pending = useRef<Promise<boolean> | null>(null)
  const [draft, setDraft] = useState<InlineDraft>(), [outline, setOutline] = useState<Outline>()
  const [busy, setBusy] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const moved = useRef<{ placement: InlinePlacement; hit: EditorHit } | null>(null)
  const restoring = useRef<AbortController | null>(null)
  const hover = useGlxInlineHover(options.active && !options.readOnly && !draft && !busy, options.project, options.revision)
  const clearSelection = useCallback(() => {
    moved.current = null
    restoring.current?.abort()
    setOutline(undefined)
    latest.current.onHit?.(undefined)
  }, [])

  const close = useCallback(() => {
    current.current = null
    setDraft(undefined)
    latest.current.onDirtyChange(false)
  }, [])

  // Blur, Save and switching to play can all request the very same edit.
  const submit = useCallback((work: () => Promise<void>) => {
    if (pending.current) return pending.current
    setBusy(true)
    const result = work().then(() => true, e => {
      latest.current.onError(explain(e) + (current.current ? ' 输入已保留。' : ''))
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    pending.current = result
    return result
  }, [])

  const flush = useCallback((): Promise<boolean> => {
    if (pending.current) return pending.current
    const edit = current.current
    if (!edit) return Promise.resolve(true)
    if (edit.composing) {
      latest.current.onError('请先完成输入法选字。')
      return Promise.resolve(false)
    }
    if (edit.value === edit.field.value && !edit.runs.length) { close(); return Promise.resolve(true) }
    if (edit.formatIssue) { latest.current.onError(edit.formatIssue); return Promise.resolve(false) }
    return submit(async () => {
      const { placement: p, field, hit } = edit
      if (!writable(p, latest.current)) throw new Error(outdated)
      const verified = await requestInlineHit(p, new AbortController().signal, hit.request)
      if (!verified || !writable(p, latest.current) || verified.text !== field.value ||
          verified.list?.key !== hit.list?.key || verified.origin !== hit.origin) throw new Error(outdated)
      const next = inlineField(p.source, verified)
      if (!next || next.from !== field.from || next.to !== field.to) throw new Error(outdated)
      await latest.current.onCommit(p.path, formatInlineSource(p.source, verified, next, edit.value, edit.runs), p.revision)
      close()
    })
  }, [close, submit])

  useLayoutEffect(() => {
    setOutline(undefined)
    const after = moved.current
    moved.current = null
    if (after && options.active && !options.readOnly && options.revision !== undefined &&
        options.project?.files[after.placement.path] === after.placement.source) {
      const p = { ...after.placement, revision: options.revision }
      const controller = new AbortController()
      restoring.current = controller
      restoreInlineSelection(p, after.hit, controller.signal, hit => {
        if (writable(p, latest.current)) selectHit(p, hit)
      })
    }
    return () => { gesture.current?.abort(); restoring.current?.abort() }
  }, [options.active, options.pageId, options.revision, options.readOnly])
  useLayoutEffect(() => { latest.current.onHit?.(undefined) }, [options.active, options.pageId])

  function selectHit(p: InlinePlacement, hit: EditorHit) {
    const placement = { ...p, candidate: hit.candidate ?? p.candidate }
    setOutline({ placement, hit, dx: 0, dy: 0, selected: true })
    latest.current.onHit?.({ path: p.path, blockId: p.blockId, revision: p.revision, hit })
  }

  function editText(p: InlinePlacement, hit: EditorHit) {
    if (!writable(p, latest.current)) { latest.current.onError(outdated); return }
    try {
      const field = inlineField(p.source, hit)
      if (!field) {
        latest.current.onError('无法唯一确定这处文字的来源，请从选区工具条查看原件。')
        return
      }
      setOutline(undefined)
      current.current = { placement: p, field, hit, value: field.value, runs: [], composing: false }
      setDraft(current.current)
    } catch (error) { latest.current.onError(explain(error)) }
  }

  function image(p: InlinePlacement, hit: EditorHit) {
    return submit(async () => {
      const asset = await window.desktopAPI.selectImage()
      if (!asset) return
      if (!writable(p, latest.current)) throw new Error(outdated)
      const verified = await requestInlineHit(p, new AbortController().signal)
      if (!verified || !writable(p, latest.current) || verified.imageIndex !== hit.imageIndex ||
          verified.list?.key !== hit.list?.key) throw new Error(outdated)
      const url = bytesToDataUrl(Uint8Array.from(asset.bytes), asset.mimeType)
      const next = replaceHitImage(p.source, inspectHtmlSource(p.source), verified, url)
      await latest.current.onCommit(p.path, next, p.revision)
    })
  }

  function changeGeometry(placement: InlinePlacement, original: EditorHit, change: (checked: EditorHit) => string, dx = 0, dy = 0) {
    void submit(async () => {
      if (!writable(placement, latest.current)) throw new Error(outdated)
      const check = await requestInlineHit(placement, new AbortController().signal)
      if (!check || !writable(placement, latest.current) ||
          JSON.stringify(check.box) !== JSON.stringify(original.box) || check.list?.key !== original.list?.key ||
          check.translate !== original.translate) throw new Error(outdated)
      const source = change(check)
      if (source === placement.source) return
      moved.current = { hit: check, placement: { ...placement, source,
        x: placement.x + dx / placement.frame.clientWidth, y: placement.y + dy / placement.frame.clientHeight } }
      try { await latest.current.onCommit(placement.path, source, placement.revision) }
      catch (error) { moved.current = null; throw error }
    }).finally(() => setOutline(o => o?.hit.request === original.request ? undefined : o))
  }
  function move(p: InlinePlacement, hit: EditorHit, dx: number, dy: number) {
    changeGeometry(p, hit, check => moveHit(p.source, inspectHtmlSource(p.source), check, dx, dy), dx, dy)
  }

  function start(event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint, empty?: GlxSurfaceEmpty) {
    const { project, revision, active, readOnly } = options
    const source = project?.files[path]
    if (!active || readOnly || revision === undefined || typeof source !== 'string' || !/\.html?$/i.test(path)) return false
    if (current.current || pending.current) { void flush(); return true }
    hover.onOriginalLeave()
    restoring.current?.abort()
    const viewport: HTMLDivElement = event.currentTarget
    const owner = inlinePlacement(viewport, point.blockId, event, path, source, revision)
    if (!owner) return true
    const p = owner
    if (outline?.selected && p.frame === outline.placement.frame && outline.placement.candidate !== undefined &&
      Math.abs(p.x - outline.placement.x) * p.frame.clientWidth < 4 &&
      Math.abs(p.y - outline.placement.y) * p.frame.clientHeight < 4) p.candidate = outline.placement.candidate
    if (!canWriteFrame(p.frame)) return true
    event.preventDefault()
    gesture.current?.abort()
    const action = new AbortController(), { signal } = action
    gesture.current = action
    const startX = event.clientX, startY = event.clientY
    let last = { clientX: startX, clientY: startY }, finished = false, hit: EditorHit | undefined

    function cancel() {
      action.abort()
      setOutline(undefined)
      latest.current.onHit?.(undefined)
    }
    function draw() {
      if (!hit || signal.aborted) return
      const x = last.clientX - startX, y = last.clientY - startY
      const moved = Math.hypot(x, y) >= 3
      const local = surfaceLocalPoint(p.frame, last)
      const dx = moved ? (local.x - p.x) * p.frame.clientWidth : 0
      const dy = moved ? (local.y - p.y) * p.frame.clientHeight : 0
      setOutline({ placement: p, hit, dx, dy })
      if (!finished) return
      action.abort()
      if (!moved) { selectHit(p, hit); return }
      move(p, hit, dx, dy)
    }
    if (empty) {
      const { pointerId } = event as ReactPointerEvent<HTMLDivElement>
      viewport.focus({ preventScroll: true })
      viewport.setPointerCapture(pointerId)
      const track = (e: PointerEvent) => {
        if (e.pointerId !== pointerId || finished) return
        last = e
        finished = e.type === 'pointerup'
        draw()
      }
      const stop = (e: PointerEvent) => { if (!finished && e.pointerId === pointerId) cancel() }
      viewport.addEventListener('pointermove', track, { signal })
      viewport.addEventListener('pointerup', track, { signal })
      viewport.addEventListener('pointercancel', stop, { signal })
      viewport.addEventListener('lostpointercapture', stop, { signal })
      viewport.addEventListener('keydown', e => { if (e.key === 'Escape') cancel() }, { signal })
    }
    void requestInlineHit(p, signal).then(result => {
      if (signal.aborted || !writable(p, latest.current)) return
      if (!result || blankHit(p.frame, result)) {
        cancel()
        if (empty) empty(last, finished)
        else latest.current.onOpen(path, point)
        return
      }
      if (empty) { hit = result; draw(); return }
      selectHit(p, result)
      action.abort()
      if (result.text) editText(p, result)
      else latest.current.onOpen(path, point)
    }).catch(e => {
      if (!signal.aborted) { cancel(); latest.current.onError(explain(e)) }
    })
    return true
  }

  const surface = {
    onOriginalHover: hover.onOriginalHover, onOriginalLeave: hover.onOriginalLeave,
    onOriginalWheel: (event: WheelEvent, path: string, point: OpenPoint, fallback?: () => void) => {
      const consumed = hover.onOriginalWheel(event, path, point, fallback)
      if (consumed && outline) clearSelection()
      return consumed
    },
    onOriginalPointer: (event: ReactPointerEvent<HTMLDivElement>, path: string, point: OpenPoint, empty: GlxSurfaceEmpty) =>
      start(event, path, point, empty),
    onOriginalDoubleClick: (event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint) =>
      start(event, path, point),
  }
  function overlay() {
    if (!options.active) return null
    if (draft) {
      const { host } = draft.placement
      const detached = !host.isConnected || !!host.closest('[hidden]')
      return createPortal(<GlxInlineInput draft={draft} busy={busy} detached={detached}
        onDirty={options.onDirtyChange} onSubmit={() => void flush()} onCancel={close}
        onError={options.onError} />, detached ? document.body : host)
    }
    if (!outline) return hover.hover
    const { hit, placement, dx, dy } = outline, { rect } = hit
    const { path, blockId, revision } = placement, target = { path, blockId, hit, revision }
    const project = options.project
    const sharedCount = project ? [...project.canvas.blocks, ...project.deck.pages].filter(r => r.path === path).length : 0
    const open = () => options.onOpen(path, { blockId, x: placement.x, y: placement.y,
      width: placement.frame.clientWidth, height: placement.frame.clientHeight })
    return createPortal(<>
      <div ref={anchor} className="glx-inline-outline" data-moving={!!(dx || dy)}
        style={{ left: placement.left + rect.x + dx, top: placement.top + rect.y + dy,
          width: rect.width, height: rect.height }} />
      {outline.selected && !busy && <GlxInlineGeometry placement={placement} hit={hit} anchor={anchor}
        onMove={(x,y) => move(placement, hit, x, y)} onCancel={clearSelection}
        onResize={source => changeGeometry(placement, hit, () => source)} onError={options.onError} />}
      {outline.selected && !busy && <GlxInlineActions anchor={anchor} hit={hit} placement={placement}
        sharedCount={sharedCount} onText={() => editText(placement, hit)} onImage={() => void image(placement, hit)}
        onCandidate={index => void submit(async () => {
          const next = { ...placement, candidate: index }
          const picked = await requestInlineHit(next, new AbortController().signal)
          if (!picked || !writable(next, latest.current)) throw new Error(outdated)
          selectHit(next, picked)
        })}
        onOpen={open} onSelectWhole={options.onSelectWhole && (() => { clearSelection(); options.onSelectWhole?.(target) })}
        onAsk={options.onAsk && (() => options.onAsk?.(target))}
        onBehavior={options.onBehavior && (mode => options.onBehavior?.(target, mode))} />}
    </>, placement.host)
  }
  function pickTarget(accept: (hit: EditorHit) => void, frame?: HTMLIFrameElement | null) {
    const owner = frame ?? outline?.placement.frame
    return pickGestureTarget(owner, options.revision, accept, options.onError)
  }
  return { surface, overlay: overlay(), editing: !!draft, flush, clearSelection, pickTarget }
}
