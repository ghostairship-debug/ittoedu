import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Pencil, Pin, PinOff, RefreshCw, X } from 'lucide-react'
import type { InputAttachmentReference } from '../../../shared/workbench/attachments'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { candidateSummary, comparisonSources, moveSummary, playbackLabel, regionSummary } from '../../../shared/workbench/visualRegion'
import { DismissibleError } from '../../ui/DismissibleError'
import { shortReferenceName } from '../ReferenceScopePicker'
import { VisualRegionButton, type VisualRegionHandle } from '../regions/VisualRegionButton'
import { observeRegions, regionNumber, regionVersion, RegionDraftModel, type RegionDestination, type RegionValue } from './regionDraftModel'
import { RegionDraftDrawing, type DrawingHandle } from './RegionDraftDrawing'
import './regionDraft.css'

export interface RegionDraftHandle extends DrawingHandle {
  open(updateId?: string): void
  close(): void
  reuse(attachments: readonly InputAttachmentReference[], originMessage: string): void
}
interface RegionDraftProps extends RegionDestination {
  documents: readonly ExecutionDocumentReference[]
  active?: boolean
  allowMediaEdit?: boolean
  canLocate?: boolean
  canCapture?: boolean
  shortcut?: boolean
  prefix?: ReactNode
  children?(trigger: ReactNode, pictures: ReactNode): ReactNode
  reference?: ExecutionDocumentReference
  onInsert(token: string): void
  onBusyChange?(busy: boolean): void
  onFocusInput?(): void
  inputRef?: RefObject<HTMLTextAreaElement | null>
}

function usePicture(value: Pick<RegionValue, 'attachmentId' | 'representationId'>, full: boolean) {
  const [src, setSrc] = useState('')
  const { attachmentId, representationId } = value
  useEffect(() => {
    const api = window.desktopAPI?.attachments
    if (!api) return
    let live = true, url: string | undefined
    const load = async () => {
      if (!full && api.readThumbnail) return api.readThumbnail(attachmentId, representationId)
      const read = await api.readRepresentation(attachmentId, representationId)
      return { bytes: read.bytes, mediaType: read.representation.mediaType }
    }
    void load().then(({ bytes, mediaType }) => {
      if (!live) return
      url = URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer], { type: mediaType }))
      setSrc(url)
    }).catch(() => setSrc(''))
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [full, attachmentId, representationId])
  return src
}

function Thumbnail({ value }: { value: RegionValue }) {
  const src = usePicture(value, false)
  return src ? <img alt="选中画面" src={src} /> : null
}

function ComparisonImage({ frame, source }: {
  frame: { attachmentId: string; representationId: string; seconds: number }; source: string
}) {
  const src = usePicture(frame, true)
  const label = source + ' · ' + frame.seconds + ' 秒'
  return <figure>{src ? <img src={src} alt={label} /> : <span>正在读取画面…</span>}
    <figcaption>{label}</figcaption></figure>
}

function Comparison({ value, base, model, stale }: {
  value: RegionValue; base: string; model: RegionDraftModel; stale: boolean
}) {
  const { id, comparison, replayView } = value.region
  const [start, setStart] = useState(String(comparison?.start ?? 0))
  const [end, setEnd] = useState(String(comparison?.end ?? 1))
  const replay = !!replayView && !stale && !!window.desktopAPI?.sampleRegionFrames
  const busy = model.pending.some(job => job.replayId && job.id === id)
  if (!replay && !comparison) return null
  const valid = !!start && !!end && +start >= 0 && +end >= +start && +end <= 3600
  const disabled = model.props.disabled || busy
  return <div className="region-draft__comparison">
    {replay && <details>
      <summary>{comparison ? '调整复演时段' : '补充时段对照'}</summary>
      <small>保留上方主图和笔迹。另从头复演同版网页，按 25 帧/秒取首尾画面，不重放现场操作。</small>
      <div className="region-draft__tools">
        <label>起点 <input type="number" min={0} max={3600} step="any" value={start} disabled={disabled}
          onChange={e => setStart(e.target.value)} /> 秒</label>
        <label>终点 <input type="number" min={0} max={3600} step="any" value={end} disabled={disabled}
          onChange={e => setEnd(e.target.value)} /> 秒</label>
        {busy ? <button type="button" onClick={() => model.cancelReplay(id)}>取消复演</button>
          : <button type="button" disabled={disabled || !valid || !base}
            onClick={() => void model.replay(value, base, +start, +end)}>{comparison ? '更新对照' : '加入对照'}</button>}
      </div>
      {!valid && <small>请填写 0–3600 秒内的时段，终点需等于或晚于起点。</small>}
    </details>}
    {busy && <span role="status">正在复演网页…</span>}
    {comparison && <>
      <div className="region-draft__tools">
        <strong>{comparisonSources[comparison.source]} · {comparison.start}–{comparison.end} 秒</strong>
        {!!comparison.frames.length && <button type="button" disabled={disabled} onClick={() => model.clearComparison(id)}>只留主图</button>}
      </div>
      <div className="region-draft__samples">
        {comparison.frames.map(frame => <ComparisonImage key={frame.attachmentId} frame={frame}
          source={{ playback: '复演', trial: '同次试播', timeline: '同组预演' }[comparison.source]} />)}
      </div>
      {comparison.warnings?.map(warning => <small key={warning}>{warning}</small>)}
    </>}
  </div>
}

function RegionPreview({ value, stale, model, bar, drawing, close, cancel, update }: {
  value: RegionValue; stale: boolean; model: RegionDraftModel; bar: RefObject<HTMLDivElement | null>
  drawing: RefObject<DrawingHandle | null>; close(): void; cancel(): void; update?(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const src = usePicture(value.drawing ?? value, true)
  // Leave the composer usable while drawing. Float above it or beside high, detached cards.
  useLayoutEffect(() => {
    const el = dialog.current!
    const place = () => {
      const bounds = bar.current!.getBoundingClientRect()
      const side = bounds.top < 320 && Math.max(bounds.left, innerWidth - bounds.right) > 320
      el.style.maxHeight = (side ? innerHeight : Math.max(180, bounds.top)) - 24 + 'px'
      el.style.maxWidth = (side ? Math.max(bounds.left, innerWidth - bounds.right) : innerWidth) - 24 + 'px'
      el.style.left = side && bounds.left < innerWidth - bounds.right ? bounds.right + 12 + 'px' : '12px'
      el.style.right = side && bounds.left >= innerWidth - bounds.right ? innerWidth - bounds.left + 12 + 'px' : '12px'
    }
    place()
    el.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [bar])
  const r = value.region
  return createPortal(<dialog ref={dialog} open tabIndex={-1} className="region-draft__preview" aria-label="回看选区"
    onClick={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
    }}>
    <header><strong>{regionNumber(r.number)} {r.pageName ?? r.file ?? '画面选区'}</strong>
      <button type="button" onClick={close}>关闭</button></header>
    {src ? <RegionDraftDrawing ref={drawing} value={value} model={model} src={src} cancel={cancel} /> : <span>当前无法预览图片</span>}
    <small>{regionSummary(r)} · {new Date(r.capturedAt).toLocaleString()}</small>
    <Comparison value={value} base={src} model={model} stale={stale} />
    {r.originMessage && <small title={r.originMessage}>从历史消息再次引用</small>}
    {stale && <span>原画面已变化或暂不可用，仅作画面参考。</span>}
    {r.candidates.map((item, index) => <div className="region-draft__candidate" key={index}>
      <span>{item.text || candidateSummary(item)}</span>
      <button type="button" disabled={model.props.disabled} onClick={() => model.exclude(r.id, index)}>排除</button>
    </div>)}
    {update && <button type="button" disabled={model.props.disabled}
      onClick={update}>在当前画面重新选取</button>}
  </dialog>, document.body)
}

export const RegionDraft = forwardRef<RegionDraftHandle, RegionDraftProps>(function RegionDraft(props, ref) {
  const { owner, shortcut, documents, text, disabled, report, active = true, canReceiveImage = true } = props
  const tool = useRef<VisualRegionHandle>(null)
  const drawing = useRef<DrawingHandle>(null)
  const bar = useRef<HTMLDivElement>(null)
  const canCapture = props.canCapture !== false && !!window.desktopAPI?.captureAuthoringObservation
  const model = useMemo(() => new RegionDraftModel(props, () => tool.current?.close()), [owner, props.workspaceId])
  const [preview, setPreview] = useState<string>()
  const [notice, setNotice] = useState('')
  model.sync(props)
  useSyncExternalStore(observeRegions, regionVersion)
  useLayoutEffect(() => active ? model.mount() : undefined, [model, active])
  const slots = model.slots
  const pending = !!model.pending.length
  const visible = slots.find(item => item.id === preview)?.ref
  const stale = (value: RegionValue) => !!value.region.originMessage || !documents.some(doc =>
    doc.documentId === value.region.documentId && doc.revision === value.region.revision &&
    (!value.region.replayView || doc.epoch === value.region.replayView.epoch))
  // A saved reference can be restored by switching conversations without a capture event.
  const ids = slots.map(slot => slot.id + ':' + slot.number).join('|')
  useLayoutEffect(() => {
    const el = bar.current
    if (!el) return
    el.scrollLeft = el.scrollWidth
    el.scrollTop = el.scrollHeight
  }, [slots.at(-1)?.id])
  useLayoutEffect(() => { if (active) model.notify() }, [active, disabled, ids])
  useLayoutEffect(() => { props.onBusyChange?.(pending) }, [pending, props.onBusyChange])
  useLayoutEffect(() => { if (disabled) tool.current?.close() }, [disabled])
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 4000); return () => clearTimeout(timer) } }, [notice])
  useImperativeHandle(ref, () => ({
    open: id => tool.current?.open(id),
    close: () => { tool.current?.close(); setPreview(undefined) },
    flushDrawing: () => drawing.current?.flushDrawing(),
    reuse: (refs, originMessage) => { model.reuse(refs, originMessage); props.onFocusInput?.() },
  }), [model, props.onFocusInput])
  if (!active) return null
  const missing = model.missing
  const locate = (mark: string) => {
    const input = props.inputRef?.current
    if (!input) return
    const start = input.value.indexOf(mark, input.selectionEnd)
    const offset = start < 0 ? input.value.indexOf(mark) : start
    if (offset < 0) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(offset, offset + mark.length)
  }
  const remove = (id?: string, token?: string) => {
    model.remove(id); model.close()
    if (token && text.includes(token)) locate(token)
    else props.onFocusInput?.()
  }
  const peers = canReceiveImage && !disabled ? model.peers : []
  const show = async (id?: string, retake?: string) => {
    if (id && id === preview) return
    try {
      const saving = drawing.current?.flushDrawing()
      if (saving) await saving
      setPreview(id)
      if (retake) tool.current?.open(retake)
      else if (!id) props.onFocusInput?.()
    } catch (reason) { report(reason instanceof Error ? reason.message : '笔迹未能合成，请重试。') }
  }
  const update = canCapture && canReceiveImage ? (id: string) => void show(undefined, id) : undefined
  const trigger = <div className={(shortcut ? 'execution-assistant__plus ' : '') + 'region-draft__trigger'}>
      {props.prefix}
      {canCapture && <VisualRegionButton ref={tool} documents={documents}
        shortcut={shortcut} draftKey={owner} allowMediaEdit={props.allowMediaEdit} disabled={!!disabled}
        canReceiveImage={canReceiveImage} canLocate={!!props.canLocate}
        report={report} onCapture={request => model.capture(request)} onFinish={props.onFocusInput} />}
      {!!peers.length && <details className="region-draft__transfer">
        <summary aria-label="移到这里" title="从其他输入区移到这里">移到这里<ChevronDown size={12} /></summary>
        {peers.flatMap(other => other.slots.map(item => <button key={item.id} type="button" onClick={e => {
          e.currentTarget.closest('details')?.removeAttribute('open')
          const change = model.moveHere(other, item.id)
          if (change) setNotice('已移入 ' + change)
        }}>{other.props.label} · {regionNumber(item.number)} {item.ref?.region.pageName || (item.pending ? '收图中' : '选区')}</button>))}
      </details>}
    </div>
  const pictures = (slots.length > 0 || missing.length > 0 || notice) && <div className="region-draft__bar" aria-label="本条画面选区">
      {!!slots.length && <div ref={bar} className="region-draft__pictures">
      {slots.map(({ id, number, ref: value, pinned, pending: loading }) => {
        const r = value?.region
        const token = regionNumber(number)
        const page = r?.pageName || (r?.page !== undefined ? '第' + (r.page + 1) + '页' : undefined)
        const hit = r?.candidates.find(candidate => candidate.role === 'hit')
        const target = hit?.text || (hit && candidateSummary(hit))
        const replay = r && playbackLabel(r)
        const move = r?.moveTarget && moveSummary(r.moveTarget)
        const label = [move, replay, r?.file, page, r?.sheet, target].filter(Boolean).join(' · ') || '画面选区'
        const sameDocument = r?.documentId && props.reference?.documentId === r.documentId
        const showPage = page && !(sameDocument && r?.page !== undefined && props.reference?.htmlFocus?.page?.index === r.page)
        const caption = move ?? replay ?? (!shortcut ? label : [
          !sameDocument && r?.file && shortReferenceName(r.file, 7), showPage && page, r?.sheet, target,
        ].filter(Boolean).join(' · '))
        const referenceOnly = value && stale(value)
        const source = token + ' ' + label + (referenceOnly ? ' · 仅作画面参考' : '')
        const pinLabel = (pinned ? '取消固定 ' : '固定引用 ') + token
        return <div key={id} className="region-draft__chip" role="group" aria-label={'选区 ' + source} data-pinned={pinned}>
          <button type="button" title={'插入编号 ' + token} disabled={disabled} onClick={() => props.onInsert(token)}>{token}</button>
          <button type="button" className="region-draft__thumb" title={'回看 ' + source} disabled={!value}
            onClick={() => void show(id)}>
            {value && !loading && <Thumbnail key={value.attachmentId} value={value} />}
            {loading ? <span>{model.pending.some(job => job.id === id && job.replayId) ? '正在复演…' : '正在生成截图…'}</span>
              : caption && <span style={replay || move ? { maxWidth: 'none' } : undefined}>{caption}</span>}
          </button>
          {!!r?.comparison?.frames.length && <small>{r.comparison.frames.length + 1} 图</small>}
          {referenceOnly && <small title="仅作画面参考">仅参考</small>}
          <button type="button" disabled={!value || disabled || loading} title={'标绘 ' + token} aria-label={'标绘 ' + token}
            aria-pressed={id === preview} onClick={() => void show(id)}><Pencil size={13}/></button>
          <button type="button" title={pinLabel} aria-label={pinLabel}
            aria-pressed={pinned} disabled={disabled} onClick={() => model.pin(id, !pinned)}>
            {pinned ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          {update && <button type="button" disabled={disabled || loading} title={'更新截图 ' + token} aria-label={'更新截图 ' + token} onClick={() => update(id)}><RefreshCw size={13} /></button>}
          <button type="button" disabled={disabled} aria-label={'移除选区 ' + token} title={'移除选区 ' + token} onClick={() => remove(id, token)}><X size={14} /></button>
        </div>
      })}
      </div>}
      {!!slots.length && <button type="button" className="region-draft__clear" disabled={disabled} onClick={() => remove()}>清空选区</button>}
      {notice && <span>{notice}</span>}
      {!!missing.length && <div className="region-draft__missing-list">
        {missing.map(mark => <button key={mark} type="button" className="region-draft__missing" title="在输入中找到缺少的编号"
          onClick={() => locate(mark)}>{mark} 缺少选区</button>)}
      </div>}
    </div>
  return <>
    {props.children ? props.children(trigger, pictures) : <>{trigger}{pictures}</>}
    {!!slots.length && !canReceiveImage && <DismissibleError className="region-draft__warning"
      message="当前助手不能接收截图。请切换助手，或移除截图后发送。"/>}
    {visible && <RegionPreview key={visible.region.id + visible.attachmentId} bar={bar} drawing={drawing}
      model={model} value={visible} stale={stale(visible)} close={() => void show()} cancel={() => setPreview(undefined)}
      update={update && (() => update(visible.region.id))} />}
  </>
})
