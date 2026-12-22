import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import type { GlxSurfaceEmpty, GlxSurfaceProps, OpenPoint } from './GlxSurface'
import { moveHit, type EditorHit } from './glxSourceEditing'
import { blankHit, canWriteFrame, inlineField, inlinePlacement, requestInlineHit,
  type GlxInlineHit, type InlinePlacement } from './glxInlineTarget'
import { GlxInlineInput, type InlineDraft } from './GlxInlineInput'
import './glxInline.css'

export type { GlxInlineHit } from './glxInlineTarget'
type Options = {
  active: boolean; readOnly?: boolean; pageId?: string; revision?: number; project?: ProjectData
  onCommit(path: string, source: string, expectedRevision: number): Promise<void>
  onError(message: string): void; onDirtyChange(dirty: boolean): void
  onHit?(value?: GlxInlineHit): void; onOpen: GlxSurfaceProps['onOpen']
}
type Outline = { placement: InlinePlacement; hit: EditorHit; dx: number; dy: number }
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

  const close = useCallback(() => {
    current.current = null
    setDraft(undefined)
    latest.current.onDirtyChange(false)
  }, [])

  // Blur, Save and switching to play can all request the very same edit.
  const submit = useCallback((work: () => Promise<void>) => {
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
    if (edit.value === edit.field.value) { close(); return Promise.resolve(true) }
    return submit(async () => {
      const { placement: p, field, hit } = edit
      if (!writable(p, latest.current)) throw new Error(outdated)
      const verified = await requestInlineHit(p, new AbortController().signal, hit.request)
      if (!verified || !writable(p, latest.current) || verified.text !== field.value ||
          verified.list?.key !== hit.list?.key || verified.origin !== hit.origin) throw new Error(outdated)
      const next = inlineField(p.source, verified)
      if (!next || next.from !== field.from || next.to !== field.to) throw new Error(outdated)
      await latest.current.onCommit(p.path, next.replace(edit.value), p.revision)
      close()
    })
  }, [close, submit])

  useLayoutEffect(() => {
    setOutline(undefined)
    return () => { gesture.current?.abort() }
  }, [options.active, options.pageId, options.revision, options.readOnly])
  useLayoutEffect(() => { latest.current.onHit?.(undefined) }, [options.active, options.pageId])

  function start(event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint, empty?: GlxSurfaceEmpty) {
    const { project, revision, active, readOnly } = options
    const source = project?.files[path]
    if (!active || readOnly || revision === undefined || typeof source !== 'string' || !/\.html?$/i.test(path)) return false
    if (current.current || pending.current) { void flush(); return true }
    const viewport: HTMLDivElement = event.currentTarget
    const owner = inlinePlacement(viewport, point.blockId, event, path, source, revision)
    if (!owner) return true
    const p = owner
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
      const dx = moved ? x / p.sx : 0, dy = moved ? y / p.sy : 0
      setOutline({ placement: p, hit, dx, dy })
      if (!finished) return
      action.abort()
      if (!moved) { latest.current.onHit?.({ path, blockId: point.blockId, hit, revision: p.revision }); return }
      const original = hit, placement = p
      void submit(async () => {
        if (!writable(placement, latest.current)) throw new Error(outdated)
        const check = await requestInlineHit(placement, new AbortController().signal)
        if (!check || !writable(placement, latest.current) ||
            JSON.stringify(check.box) !== JSON.stringify(original.box) || check.list?.key !== original.list?.key ||
            check.translate !== original.translate) throw new Error(outdated)
        const changed = moveHit(placement.source, inspectHtmlSource(placement.source), check, dx, dy)
        await latest.current.onCommit(placement.path, changed, placement.revision)
      }).finally(() => setOutline(undefined))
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
      setOutline(undefined)
      latest.current.onHit?.({ path, blockId: point.blockId, hit: result, revision })
      const field = inlineField(source, result)
      action.abort()
      if (!field) {
        if (result.text || result.list) latest.current.onError('无法唯一确定这处文字的来源，请在原件中核对。')
        latest.current.onOpen(path, point)
        return
      }
      current.current = { placement: p, field, hit: result, value: field.value, composing: false }
      setDraft(current.current)
    }).catch(e => {
      if (!signal.aborted) { cancel(); latest.current.onError(explain(e)) }
    })
    return true
  }

  const surface = {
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
        onDirty={options.onDirtyChange} onSubmit={() => void flush()} onCancel={close} />, detached ? document.body : host)
    }
    if (!outline) return null
    const { hit: { rect }, placement, dx, dy } = outline
    return createPortal(<div className="glx-inline-outline" data-moving={!!(dx || dy)}
      style={{ left: placement.left + rect.x + dx, top: placement.top + rect.y + dy,
        width: rect.width, height: rect.height }} />, placement.host)
  }
  return { surface, overlay: overlay(), editing: !!draft, flush }
}
