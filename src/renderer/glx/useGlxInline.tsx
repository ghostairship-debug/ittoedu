import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { directPlacementCount } from '../../core/v2/glxSourceUsage'
import type { ProjectData } from '../../core/v2/guolingProject'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import type { GlxSurfaceEmpty, GlxSurfaceProps, OpenPoint } from './GlxSurface'
import { moveHits, replaceHitImage, type EditorHit } from './glxSourceEditing'
import { checkMembers, distinctMembers, enclosedMembers, sameBox, selectedFields, selectionHint, type InlineMember } from './glxInlineSelection'
import { Sparkles } from 'lucide-react'
import { QuickBarButton, QuickBarLabel } from '../editing/quickbar/SelectionQuickBar'
import { unionBoxes } from '../editing/quickbar/placeQuickBar'
import { bytesToDataUrl } from '../export/base64'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import { inlineCommitTarget, prepareInlineEdit, textConflict } from './glxInlineEdit'
import { useGlxRecordPicker } from './useGlxRecordPicker'
import { useGlxTable } from './useGlxTable'
import { GlxInlineActions, GlxInlineBar } from './GlxInlineBar'
import { programMedia } from './glxProgramMedia'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { connectedReading } from './GlxBindingsHtml'
import { GlxProgramInstruction } from './GlxProgramInstruction'
import { canvasDelta, canvasRecord } from '../../shared/html/v2/glxCanvasRows'
import { programInterior, programReference } from './glxProgramPoint'
import { GlxInlineGeometry } from './GlxInlineGeometry'
import { useGlxInlineHover } from './useGlxInlineHover'
import { useGlxLocatorSelection } from './GlxLocatorLayer'
import { previewGlxGeometry } from './glxGeometryPreview'
import { rememberLiveCaption, rememberLivePatches } from './glxLiveFramePatch'
import { blankHit, canPickRecord, canWriteFrame, effectiveTextField, inlinePlacement, requestInlineHit, restoreInlineSelection,
  type GlxInlineHit, type InlinePlacement } from './glxInlineTarget'
import { GlxInlineInput, type InlineDraft } from './GlxInlineInput'
import { pickGestureTarget, type PptPicker } from './glxGesturePick'
import { GlxPassageEditor, passageDraft, type PassageDraft } from './GlxPassageEditor'
import { GlxPassageBack, passageMark, type PassageMark } from './GlxPassageBack'
import { rebasePassage } from './glxPassageSource'
import { reconcilePassageExtras } from '../../shared/html/v2/glxPassage'
import './glxInline.css'

export type { GlxInlineHit } from './glxInlineTarget'
type Options = {
  active: boolean; readOnly?: boolean; pageId?: string; revision?: number; project?: ProjectData
  sourcePath?: string
  onCommit(path: string, source: string, expectedRevision: number, placement: { pageId: string; blockId?: string; path: string }): Promise<void>
  onLocateSource?(path: string, range: { from: number; to: number }, blockId?: string): void
  onError(message: string): void; onDirtyChange(dirty: boolean): void
  onHit?(value?: GlxInlineHit): void; onOpen: GlxSurfaceProps['onOpen']
  onAsk?(target: GlxInlineHit): void
  onBindings?(seed: GlxBindingSeed): void
  onBehavior?(target: GlxInlineHit, mode: 'action' | 'animation'): void
  onSelectWhole?(target: GlxInlineHit): void
}
type Outline = InlineMember & { dx: number; dy: number; selected?: boolean; instruction?: boolean; group?: InlineMember[] }
const explain = (e: unknown) => e instanceof Error ? e.message : '原件修改未提交。'
const outdated = '画面或原稿已经变化，请重新定位。'

function writable(p: InlinePlacement, options: Options) {
  return options.active && !options.readOnly && options.revision === p.revision &&
    options.project?.files[p.path] === p.source && canWriteFrame(p.frame)
}

export function useGlxInline(options: Options) {
  const latest = useRef(options), gesture = useRef<AbortController | null>(null)
  latest.current = options
  const picker = useGlxRecordPicker(options)
  const table = useGlxTable(options)
  const current = useRef<InlineDraft | null>(null), pending = useRef<Promise<boolean> | null>(null)
  const article = useRef<PassageDraft | null>(null)
  const [body, showBody] = useState<PassageDraft>()
  const [bookmark,remember] = useState<PassageMark>()
  const [draft, setDraft] = useState<InlineDraft>(), [outline, setOutline] = useState<Outline>()
  const [marquee, setMarquee] = useState<{ placement: InlinePlacement; rect: EditorHit['rect'] }>()
  const [busy, setBusy] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const moved = useRef<{ placement: InlinePlacement; hit: EditorHit; group?: InlineMember[]
    program?: InlineDraft['program'] & { value: string } } | null>(null)
  const restoring = useRef<AbortController | null>(null)
  const beforeSource = useRef<InlineMember | null>(null)
  const hover = useGlxInlineHover(options.active && !options.readOnly && !draft && !body && !picker.editing && !table.editing && !busy, options.project, options.revision)
  useGlxLocatorSelection(outline)
  const clearSelection = useCallback(() => {
    moved.current = null
    beforeSource.current = null
    restoring.current?.abort()
    setMarquee(undefined)
    setOutline(undefined)
    latest.current.onHit?.(undefined)
  }, [])

  const close = useCallback(() => {
    article.current = null
    showBody(undefined)
    current.current = null
    setDraft(undefined)
    latest.current.onDirtyChange(false)
  }, [])

  // Blur, Save and switching to play can all request the very same edit.
  const submit = useCallback((work: () => Promise<void>) => {
    if (pending.current) return pending.current
    setBusy(true)
    const result = Promise.resolve().then(work).then(() => true, e => {
      latest.current.onError(explain(e) + (current.current || article.current ? ' 输入已保留。' : ''))
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    pending.current = result
    return result
  }, [])

  const flush = useCallback((): Promise<boolean> => {
    const tabular = table.flush()
    if (tabular) return tabular
    const picked = picker.flush()
    if (picked) return picked
    if (pending.current) return pending.current
    if (article.current) {
      const { session, placement: p, hit } = article.current
      if (session.composing) { latest.current.onError('请先完成输入法选字。'); return Promise.resolve(false) }
      const next = session.pendingSource ?? reconcilePassageExtras(session.noteSource,session.source)
      const mark = passageMark(article.current,next,latest.current.pageId)
      if (next === p.source) { remember(mark); close(); return Promise.resolve(true) }
      return submit(async () => {
        const {active,readOnly,revision,project,onCommit}=latest.current
        const source=project?.files[p.path]
        if (!active || readOnly || revision===undefined || typeof source!=='string' || !project) throw new Error(outdated)
        const placement=inlineCommitTarget(p,latest.current)
        const updated=rebasePassage(p.source,source,next,session.article,hit,{ path:p.path, files:project.files })
        if (updated===undefined) throw textConflict(p.source,source,session.article.before.length,p.source.length-session.article.after.length)
        if (updated!==source) await onCommit(p.path,updated,revision,placement)
        remember(updated===next ? mark : undefined)
        close()
      })
    }
    const edit = current.current
    if (!edit) return Promise.resolve(true)
    if (edit.composing) {
      latest.current.onError('请先完成输入法选字。')
      return Promise.resolve(false)
    }
    if (edit.value === edit.field.value && !edit.runs.length && !edit.boxStyle) { close(); return Promise.resolve(true) }
    if (edit.formatIssue) { latest.current.onError(edit.formatIssue); return Promise.resolve(false) }
    return submit(async () => {
      const { placement: p, hit } = edit
      const verified = canWriteFrame(p.frame) ? await requestInlineHit(p, new AbortController().signal, hit.request) : undefined
      const result = prepareInlineEdit(edit, latest.current, verified)
      const { path, source, revision, placement } = result
      // A program can use this number in totals, timers or other controls.
      // Let the frame load the new source so its variables also change.
      const recalculate = edit.field.linkedNumber && edit.value !== edit.field.value
      if (!recalculate && 'format' in result && result.format && p.source === latest.current.project?.files[path])
        rememberLivePatches(p.frame, p.source, source, [{ kind: 'caption-format', format: result.format }],
          [{ kind: 'caption-format', format: { ...result.format, reverse: true } }])
      if (!recalculate && verified?.live && edit.field.override !== undefined && path === p.path && p.source === latest.current.project?.files[path])
        rememberLiveCaption(p.frame, p.source, source, verified.live, edit.value, edit.field.replace(edit.value))
      if (verified && edit.program) moved.current = { placement: path === p.path ? { ...p, source } : p,
        hit: verified, program: { ...edit.program, value: edit.value } }
      try { await latest.current.onCommit(path, source, revision, placement) }
      catch (error) { moved.current = null; throw error }
      close()
    })
  }, [close, submit, picker.flush, table.flush])

  useLayoutEffect(() => {
    setMarquee(undefined)
    setOutline(undefined)
    // The same live frame moves to the source view and back. Re-hit the
    // original element without focusing the canvas or reusing a stale rect.
    if (options.sourcePath && outline?.selected && outline.placement.path === options.sourcePath)
      beforeSource.current = outline
    const previous = beforeSource.current
    if (!options.sourcePath) beforeSource.current = null
    const after: typeof moved.current = moved.current ?? (options.active && previous &&
      previous.placement.pageId === options.pageId && previous.placement.revision === options.revision ? previous : null)
    moved.current = null
    if (after && options.active && !options.readOnly && options.revision !== undefined &&
        options.project?.files[after.placement.path] === after.placement.source) {
      const p = { ...after.placement, revision: options.revision }
      const controller = new AbortController()
      restoring.current = controller
      restoreInlineSelection(p, after.hit, controller.signal, hit => {
        if (!writable(p, latest.current)) return
        if (after.program) {
          if (JSON.stringify(after.hit.observedText) !== JSON.stringify(hit.observedText)) return
          const result = effectiveTextField(p.path, p.source, latest.current.project!.files, hit)
          if (result.path !== after.program.path || result.record !== after.program.record ||
              result.key !== after.program.key || result.field?.value !== after.program.value) return
        }
        if (after.group) {
          const others = after.group.slice(1).map(member => ({ ...member,
            placement: { ...member.placement, revision: p.revision, source: p.source } }))
          void Promise.all(others.map(m => requestInlineHit(m.placement, controller.signal))).then(hits => {
            if (!controller.signal.aborted && writable(p, latest.current) &&
                hits.every((next, i) => next && sameBox(next, others[i].hit))) {
              selectMembers([{ placement: p, hit }, ...others.map((m, i) => ({ ...m, hit: hits[i]! }))])
            }
          }).catch(() => { /* A successful edit must never be retried while restoring its selection. */ })
        } else selectHit(p, hit)
      }, !!after.program)
    }
    return () => { gesture.current?.abort(); restoring.current?.abort() }
  }, [options.active, options.pageId, options.revision, options.readOnly, options.sourcePath])
  useLayoutEffect(() => { latest.current.onHit?.(undefined) }, [options.active, options.pageId])

  function selectHit(p: InlinePlacement, hit: EditorHit) {
    const placement = { ...p, candidate: hit.candidate ?? p.candidate }
    setOutline({ placement, hit, dx: 0, dy: 0, selected: true })
    latest.current.onHit?.({ path: p.path, blockId: p.blockId, revision: p.revision, hit,
      ...programReference(p, hit, latest.current.project) })
  }

  function selectMembers(items: InlineMember[]) {
    const [first] = items
    if (!first) return clearSelection()
    if (items.length === 1 && (first.fields?.length ?? 0) < 2) return selectHit(first.placement, first.hit)
    setOutline({ ...first, group: items, dx: 0, dy: 0, selected: true })
    latest.current.onHit?.(undefined)
  }

  function editText(p: InlinePlacement, hit: EditorHit, selectAll = false) {
    if (!writable(p, latest.current)) { latest.current.onError(outdated); return }
    try {
      const { project, onBindings } = latest.current
      const reading = project && onBindings && connectedReading(project, p.path, hit)
      if (reading?.redirect && onBindings) return onBindings({ ...reading.seed, blockId: p.blockId })
      const { field, path, record, key, issue } = effectiveTextField(p.path, p.source, latest.current.project!.files, hit)
      if (!field) {
        if (!canPickRecord(hit)) return
        clearSelection()
        picker.open(p, hit, hit.observedText?.shared
          ? '这段文字在多处使用，暂时无法只改这里。修改记录会影响它的全部引用。' : issue)
        return
      }
      setOutline(undefined)
      const program = path === p.path && !field.program ? undefined : { path, record, key }
      const baseSource = latest.current.project!.files[path]
      current.current = { placement: p, field, hit, program, selectAll, value: field.value, runs: [], composing: false,
        baseSource: typeof baseSource === 'string' ? baseSource : undefined }
      setDraft(current.current)
    } catch (error) { latest.current.onError(explain(error)) }
  }

  function image(p: InlinePlacement, hit: EditorHit, all = false) {
    return submit(async () => {
      const asset = await window.desktopAPI.selectImage()
      if (!asset) return
      if (!writable(p, latest.current)) throw new Error(outdated)
      const verified = await requestInlineHit(p, new AbortController().signal)
      if (!verified || !writable(p, latest.current) || verified.imageIndex !== hit.imageIndex ||
          verified.liveSrc !== hit.liveSrc || verified.live?.selector !== hit.live?.selector ||
          !all && JSON.stringify(verified.rendition) !== JSON.stringify(hit.rendition) ||
          verified.list?.key !== hit.list?.key) throw new Error(outdated)
      const url = bytesToDataUrl(Uint8Array.from(asset.bytes), asset.mimeType)
      const next = replaceHitImage(p.source, inspectHtmlSource(p.source), verified, url, all)
      await latest.current.onCommit(p.path, next, p.revision, inlineCommitTarget(p, latest.current))
    })
  }

  function changeGeometry(placement: InlinePlacement, original: EditorHit, change: (checked: EditorHit[]) => string,
    dx = 0, dy = 0, group?: InlineMember[]) {
    void submit(async () => {
      if (!writable(placement, latest.current)) throw new Error(outdated)
      const items = group ?? [{ placement, hit: original }]
      const checked = await checkMembers(items, new AbortController().signal)
      if (!writable(placement, latest.current)) throw new Error(outdated)
      const source = change(checked)
      if (source === placement.source) return
      const shifted = items.map(({ placement: p }, i) => ({ hit: checked[i], placement: { ...p, source,
        x: p.x + dx / p.frame.clientWidth, y: p.y + dy / p.frame.clientHeight } }))
      moved.current = { ...shifted[0], group: group && shifted }
      try { await latest.current.onCommit(placement.path, source, placement.revision, inlineCommitTarget(placement, latest.current)) }
      catch (error) { moved.current = null; throw error }
    }).finally(() => setOutline(o => o?.hit.request === original.request ? undefined : o))
  }
  function move(p: InlinePlacement, hit: EditorHit, dx: number, dy: number, group?: InlineMember[]) {
    changeGeometry(p, hit, checked => moveHits(p.source, checked, dx, dy), dx, dy, group)
  }

  function start(event: MouseEvent<HTMLDivElement>, path: string, point: OpenPoint, empty?: GlxSurfaceEmpty) {
    const { project, revision, active, readOnly } = options
    const source = project?.files[path]
    if (!active || readOnly || revision === undefined || typeof source !== 'string' || !/\.html?$/i.test(path)) return false
    if (current.current || article.current || pending.current || picker.editing || table.editing) { void flush(); return true }
    hover.onOriginalLeave()
    restoring.current?.abort()
    const viewport: HTMLDivElement = event.currentTarget
    const owner = inlinePlacement(viewport, point.blockId, event, path, source, revision)
    if (!owner) return true
    const p = owner
    p.pageId = options.pageId
    if (outline?.selected && p.frame === outline.placement.frame && outline.placement.candidate !== undefined &&
      Math.abs(p.x - outline.placement.x) * p.frame.clientWidth < 4 &&
      Math.abs(p.y - outline.placement.y) * p.frame.clientHeight < 4) p.candidate = outline.placement.candidate
    if (!canWriteFrame(p.frame)) return true
    event.preventDefault()
    gesture.current?.abort()
    const action = new AbortController(), { signal } = action
    gesture.current = action
    const startX = event.clientX, startY = event.clientY
    const additive = event.ctrlKey || event.metaKey
    const selected = outline?.selected && !outline.instruction && outline.placement.frame === p.frame
      ? outline.group ?? [{ placement: outline.placement, hit: outline.hit }] : []
    let last = { clientX: startX, clientY: startY }, finished = false, hit: EditorHit | undefined
    let boxing = false, group: InlineMember[] | undefined
    let previewing = false
    function preview(delta?: { dx: number; dy: number }) {
      if (!hit || !delta && !previewing) return
      for (const item of group ?? [{ placement: p, hit }]) previewGlxGeometry(item.placement.frame, item.hit, delta)
      previewing = !!delta
    }
    signal.addEventListener('abort', () => preview(), { once: true })
    setMarquee(undefined)

    function cancel() {
      action.abort()
      setMarquee(undefined)
      setOutline(undefined)
      latest.current.onHit?.(undefined)
    }
    function fail(e: unknown) {
      if (!signal.aborted) { cancel(); latest.current.onError(explain(e)) }
    }
    function draw() {
      if (signal.aborted || (!hit && !boxing)) return
      const x = last.clientX - startX, y = last.clientY - startY
      const moved = Math.hypot(x, y) >= 3
      const local = surfaceLocalPoint(p.frame, last)
      const dx = moved ? (local.x - p.x) * p.frame.clientWidth : 0
      const dy = moved ? (local.y - p.y) * p.frame.clientHeight : 0
      if (boxing) {
        if (!moved) {
          if (finished) { cancel(); empty?.(last, true) }
          return
        }
        const rect = { x: p.x * p.frame.clientWidth + Math.min(0, dx), y: p.y * p.frame.clientHeight + Math.min(0, dy),
          width: Math.abs(dx), height: Math.abs(dy) }
        setMarquee({ placement: p, rect })
        if (!finished) return
        void enclosedMembers(p, rect, signal).then(items => {
          if (signal.aborted) return
          if (!writable(p, latest.current)) return cancel()
          action.abort()
          setMarquee(undefined)
          if (items.length) selectMembers(additive ? distinctMembers([...selected, ...items]) : items)
          else { clearSelection(); empty?.(last, true) }
        }).catch(fail)
        return
      }
      if (!hit) return
      if (hit.passage && !moved && !group && !additive) {
        if (!finished) return
        const next = passageDraft(p,hit,moved ? last : undefined, project!.files)
        if (next) {
          action.abort()
          clearSelection()
          article.current = next
          showBody(next)
          return
        }
      }
      if ((hit.canvasRow && !group && !additive || moved && event.altKey) &&
        programInterior(hit, p.x * p.frame.clientWidth, p.y * p.frame.clientHeight, p.sx, p.sy)) {
        setOutline({ placement: p, hit, dx, dy, selected: finished, instruction: true })
        if (finished) {
          action.abort()
          latest.current.onHit?.({ path, blockId: p.blockId, revision: p.revision, hit,
            hint: programReference(p, hit, project, dx, dy)?.hint })
        }
        return
      }
      if (moved && hit.liveBox?.movable === false) {
        if (finished) { action.abort(); selectHit(p, hit) }
        return
      }
      preview(moved && !finished ? { dx, dy } : undefined)
      setOutline({ placement: p, hit, dx, dy, group })
      if (!finished) return
      action.abort()
      if (!moved && additive) {
        const item = hit
        const rest = selected.filter(member => !sameBox(member.hit, item))
        selectMembers(rest.length === selected.length ? distinctMembers([...rest, { placement: p, hit }]) : rest)
      } else if (!moved) selectMembers(group ?? [{ placement: p, hit }])
      else move(p, hit, dx, dy, group)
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
        if (empty) {
          boxing = true
          clearSelection()
          draw()
        } else { cancel(); latest.current.onOpen(path, point) }
        return
      }
      if (empty) {
        hit = result
        if (selected.length > 1 && selected.some(member => sameBox(member.hit, result))) {
          group = [{ placement: p, hit: result }, ...selected.filter(member => !sameBox(member.hit, result))]
        }
        draw()
        return
      }
      selectHit(p, result)
      action.abort()
      if (result.text) editText(p, result)
      else if (['td', 'th'].includes(result.path.at(-1)?.name ?? '')) {
        if (table.open(p, result)) clearSelection()
      } else latest.current.onOpen(path, point)
    }).catch(fail)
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
    if (body && options.project) return createPortal(
      <GlxPassageEditor project={options.project} draft={body} onDirty={options.onDirtyChange}
        onError={options.onError} onSubmit={flush} onCancel={close} busy={busy}/>, body.placement.host,
    )
    if (draft) {
      const { host } = draft.placement
      const detached = !host.isConnected || !!host.closest('[hidden]')
      return createPortal(<GlxInlineInput draft={draft} busy={busy} detached={detached}
        onDirty={options.onDirtyChange} onSubmit={() => void flush()} onCancel={close}
        onError={options.onError} />, detached ? document.body : host)
    }
    if (marquee) {
      const { placement, rect } = marquee
      return createPortal(<div className="glx-inline-outline" data-moving="true" style={{
        left: placement.left + rect.x, top: placement.top + rect.y, width: rect.width, height: rect.height,
      }}/>, placement.host)
    }
    if (!outline) return hover.hover
    const { hit, placement, dx, dy } = outline, { rect } = hit
    const { path, blockId, revision } = placement, target = { path, blockId, hit, revision }
    const project = options.project
    if (outline.group) {
      const group = outline.group
      const fields = selectedFields(group)
      const bounds = unionBoxes(fields.map(({ rect }) => ({
        left: rect.x, top: rect.y, width: rect.width, height: rect.height })))!
      return createPortal(<>
        <div ref={anchor} style={{ position: 'absolute', pointerEvents: 'none', ...bounds,
          left: placement.left + bounds.left + dx, top: placement.top + bounds.top + dy }}>
          {fields.map(({ rect }, i) => <div key={i} className="glx-inline-outline" data-selected={!!outline.selected}
            data-moving={!!(dx || dy)} style={{ left: rect.x - bounds.left,
              top: rect.y - bounds.top, width: rect.width, height: rect.height }}/>)}
        </div>
        {outline.selected && !busy && options.onAsk && <GlxInlineBar anchor={anchor} label="网页多选工具" hit={hit}>
          <QuickBarLabel>已选 {fields.length} 项</QuickBarLabel>
          <QuickBarButton label="引用到 AI" text="AI" icon={<Sparkles size={14} />} onClick={() => {
            if (!writable(placement, latest.current)) return options.onError(outdated)
            options.onAsk?.({ ...target, hint: selectionHint(fields) })
          }} />
        </GlxInlineBar>}
        {outline.selected && !busy && <GlxInlineGeometry placement={placement} hit={hit} anchor={anchor}
          onMove={(x,y) => move(placement, hit, x, y, group)} onCancel={clearSelection} onError={options.onError} />}
      </>, placement.host)
    }
    if (outline.instruction) return createPortal(<GlxProgramInstruction key={hit.request} placement={placement} hit={hit}
      dx={dx} dy={dy} ready={outline.selected && !busy} files={project?.files} onCancel={clearSelection}
      onApply={together => void submit(async () => {
        // The next animation frame may put a different object under the
        // pointer. Resolve the painted source and axes captured on press
        // against that same project revision, never against the next frame.
        const files = latest.current.project?.files, box = hit.canvasRow
        if (!files || !box || !writable(placement, latest.current)) throw new Error(outdated)
        const delta = canvasDelta(box, dx, dy)
        const next = delta && canvasRecord(path, files, box)?.move(delta.dx, delta.dy, together)
        if (!next) throw new Error(outdated)
        await latest.current.onCommit(next.path, next.source, revision, inlineCommitTarget(placement, latest.current))
        clearSelection()
      })} onAsk={() => {
        if (!writable(placement, latest.current)) { options.onError(outdated); return }
        options.onAsk?.({ ...target, hint: programReference(placement, hit, project, dx, dy)?.hint })
        clearSelection()
      }} />, placement.host)
    const sharedCount = project ? directPlacementCount(project, path) : 0
    const open = () => options.onOpen(path, { blockId, x: placement.x, y: placement.y,
      width: placement.frame.clientWidth, height: placement.frame.clientHeight })
    return createPortal(<>
      <div ref={anchor} className="glx-inline-outline" data-moving={!!(dx || dy)} data-selected={!!outline.selected}
        style={{ left: placement.left + rect.x + dx, top: placement.top + rect.y + dy,
          width: rect.width, height: rect.height }} />
      {outline.selected && !busy && <GlxInlineGeometry placement={placement} hit={hit} anchor={anchor}
        onMove={(x,y) => move(placement, hit, x, y)} onCancel={clearSelection}
        onResize={source => changeGeometry(placement, hit, () => source)} onError={options.onError} />}
      {outline.selected && !busy && <GlxInlineActions anchor={anchor} hit={hit} placement={placement}
        project={project} onBindings={options.onBindings}
        sharedCount={sharedCount} onText={() => editText(placement, hit)} onImage={all => void image(placement, hit, all)}
        onMedia={file => void submit(async () => {
          const checked = await requestInlineHit(placement, new AbortController().signal)
          const now = latest.current
          if (!checked || !now.project || !writable(placement, now) ||
              JSON.stringify(checked.path) !== JSON.stringify(hit.path)) throw new Error(outdated)
          const field = programMedia(now.project, placement.path, placement.source, checked)
          if (!field) throw new Error(outdated)
          await now.onCommit(placement.path, field.replace(file), placement.revision, inlineCommitTarget(placement, now))
        })}
        onTable={() => {
          if (!writable(placement, latest.current)) return options.onError(outdated)
          if (table.open(placement, hit)) clearSelection()
        }}
        onCandidate={index => void submit(async () => {
          const next = { ...placement, candidate: index }
          const picked = await requestInlineHit(next, new AbortController().signal)
          if (!picked || !writable(next, latest.current)) throw new Error(outdated)
          selectHit(next, picked)
        })}
        onOpen={open} onSelectWhole={options.onSelectWhole && (() => { clearSelection(); options.onSelectWhole?.(target) })}
        onAsk={options.onAsk && (() => options.onAsk?.({ ...target, ...programReference(placement, hit, project) }))}
        onBehavior={options.onBehavior && (mode => options.onBehavior?.(target, mode))} />}
    </>, placement.host)
  }
  function pickTarget(accept: (hit: EditorHit) => void, frame?: HTMLIFrameElement | null, role?: 'trigger' | 'appearance',
    leave?: () => void, pptPicker?:PptPicker) {
    const owner = frame ?? outline?.placement.frame
    return pickGestureTarget(owner, options.revision, accept, options.onError, role, leave && ((path, point) => {
      leave()
      latest.current.onOpen(path, point)
    }), pptPicker)
  }
  const back = bookmark && !draft && !body && !picker.editing && !table.editing && !busy && options.active && !options.readOnly && options.revision!==undefined &&
    options.pageId===bookmark.pageId && options.project?.files[bookmark.placement.path]===bookmark.placement.source &&
    <GlxPassageBack mark={bookmark} revision={options.revision} files={options.project.files} onError={options.onError} escape={!outline}
      onObject={(placement,hit)=>{if (writable(placement,latest.current)) selectHit(placement,hit)}}
      onResume={next => {
        if (current.current || article.current || pending.current || !writable(next.placement,latest.current)) return
        clearSelection()
        article.current=next
        showBody(next)
      }}/>
  function selectObject({ placement, hit }: InlineMember, text = false) {
    if (!writable(placement, latest.current) || placement.pageId !== latest.current.pageId) return latest.current.onError(outdated)
    hover.onOriginalLeave()
    clearSelection()
    selectHit(placement, hit)
    if (text) editText(placement, hit, true)
  }
  const selectionCount = outline?.selected ? outline.group?.reduce((n, item) => n + (item.fields?.length ?? 1), 0) ?? 1 : draft ? 1 : 0
  return { surface, overlay: <>{overlay()}{back}{picker.overlay}{table.overlay}</>, editing: !!draft || !!body || picker.editing || table.editing, flush, clearSelection, pickTarget, selectObject, selectionCount }
}
