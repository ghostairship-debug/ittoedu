import { DismissibleError } from '../../ui/DismissibleError'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type PointerEvent } from 'react'
import { Copy, X } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import { elementAttributeLabels, elementAttributeNames, elementTextNode, htmlElementCommand } from '../../../shared/html/htmlElementProperties'
import { prepareExecutionContentOutput } from '../../../core/tools/ToolTargets'
import { captureSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import { TextAiButton } from '../../workbench/elementCards/ElementTextCards'
import { htmlFieldAddress, htmlFieldCard, HtmlLocationAiButton } from './HtmlTargetAiButton'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import { beginElementDrag, inspectHtmlAt, probeLabel, probeSelector, resolveHtmlProbe } from './htmlRegionTargets'
import { htmlPickedOrigin, lineAt } from './htmlSourceClues'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import './htmlElementInspector.css'

const CssAnimationFields = lazy(() => import('./CssAnimationFields'))

type Hit = Awaited<ReturnType<typeof inspectHtmlAt>>[number]
interface InspectorProps {
  initial?: Hit['probe'][]
  frame: RefObject<HTMLIFrameElement | null>
  view?: { left: number; top: number; scale: number }
  committed: DocumentSnapshot
  analysis: HtmlSourceAnalysis
  lease: HtmlPreviewLease
  select(address: HtmlSourceAddress | null): void
  onTextTarget?(target: HtmlSelectedTarget | null): void
  onProbe?(probe: Hit['probe'] | null): void
  reveal?(address: HtmlSourceAddress): void
  continueWithAi?(revision: number, probe: Hit['probe']): void
  close(): void
}

const groups = [
  ['外观', { color: '文字颜色', 'background-color': '背景颜色', 'border-radius': '圆角', border: '边框', opacity: '不透明度' }],
  ['尺寸与布局', { width: '宽度', height: '高度', margin: '外边距', padding: '内边距', gap: '间隔', display: '布局',
    'justify-content': '主轴对齐', 'align-items': '交叉对齐', 'object-fit': '填充方式' }],
  ['排版', { 'font-size': '字号', 'font-weight': '字重', 'line-height': '行高', 'text-align': '对齐' }],
  ['矢量', { fill: '填色', stroke: '描边', 'stroke-width': '描边宽度' }],
] as const

export async function prepareHtmlSourceCard(committed: DocumentSnapshot, analysis: HtmlSourceAnalysis, address: HtmlSourceAddress, label: string) {
  const snapshot = await workbenchSelection.prepare(committed.documentId)
  if (snapshot.documentId !== committed.documentId || snapshot.epoch !== committed.epoch || snapshot.revision !== committed.revision ||
    snapshot.model.kind !== 'text' || snapshot.model.source !== analysis.source) throw new Error('源码已改变，请重新拾取。')
  const { from, to } = address
  const target = { kind: 'markdown-range' as const, from, to }
  const output = prepareExecutionContentOutput(snapshot, target)
  return { label, target, content: analysis.source.slice(from, to), capture: captureSelection(snapshot, [target], label, analysis.source),
    contentOutput: output && address.kind === 'element' ? { ...output, htmlElement: true as const } : output }
}

function SourceAction({ committed, analysis, reveal, address, label, applyFirst, busy, textTarget }: Pick<InspectorProps, 'committed' | 'analysis' | 'reveal'>
  & { address: HtmlSourceAddress; label: string; applyFirst?: () => void; busy: boolean; textTarget?: HtmlSelectedTarget }) {
  const { from, to } = address
  const line = useMemo(() => lineAt(analysis.source, from), [analysis, from])
  return <div className="html-inspector__actions">
    {reveal && <button type="button" disabled={busy} onClick={() => reveal(address)}>定位源码 · 第 {line} 行</button>}
    {applyFirst ? <button type="button" disabled={busy} onClick={applyFirst}
      title="应用当前修改并打开 AI 修改卡，填写要求后再发送">应用并交给 AI</button>
      : <TextAiButton documentId={committed.documentId} selectionIdentity={JSON.stringify([committed.documentId, committed.epoch, committed.revision, from, to])}
        start={async () => {
          const source = await prepareHtmlSourceCard(committed, analysis, address, label)
          if (!textTarget) return source
          const pickedText = htmlFieldCard(committed, htmlFieldAddress(committed, textTarget))
          return { ...source, label: pickedText.label + ' · ' + label }
        }} />}
  </div>
}

function applyElement(committed: DocumentSnapshot, lease: HtmlPreviewLease, command: ReturnType<typeof htmlElementCommand>) {
  return window.desktopAPI.workspaceFiles!({ type: 'html-preview.edit-source', operationId: crypto.randomUUID(),
    documentId: committed.documentId, epoch: committed.epoch, baseRevision: committed.revision,
    bindingVersion: lease.bindingVersion, leaseId: lease.leaseId, loadId: lease.loadId, command })
}

function ElementProperties({ frame, hit, analysis, committed, lease, reveal, close, select, continueWithAi, onPending, onTextTarget }: Omit<InspectorProps, 'view'>
  & { hit: Hit; onPending(value: boolean): void }) {
  const { probe, node } = hit
  const label = probeLabel(probe)
  const computed = Object.fromEntries(probe.styles)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [status, setStatus] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [clue, setClue] = useState<number | null>(null)
  const { title, linked, clues } = useMemo(() => htmlPickedOrigin(analysis, probe, node), [analysis, probe, node])
  const selectedClue = clue !== null ? clues[clue] : undefined
  const address = selectedClue?.address ?? node?.address
  const text = !probe.renderedLocation && node?.children.length === 1 && probe.directText ? elementTextNode(node) : undefined
  const change = (key: string, value: string) => { setError(''); setEdits(old => ({ ...old, [key]: value })) }
  const copy = async () => {
    const { x, y, width, height } = probe.rect
    const location = { element: label, path: probeSelector(probe), viewport: [x, y, width, height].map(Math.round),
      text: probe.directText, revision: committed.revision, source: node?.address, related: clues.map(item => ({ label: item.label, ...item.address })) }
    try { await navigator.clipboard.writeText(JSON.stringify(location)); setStatus('已复制位置，可粘贴到对话中') }
    catch { setError('复制失败，可在下方选择元素路径。') }
  }
  const [motionPending, setMotionPending] = useState(false)
  const hasEdits = Object.keys(edits).length > 0
  const [textTarget, setTextTarget] = useState<HtmlSelectedTarget>()
  useEffect(() => {
    const report = probe.textTarget, span = node && elementTextNode(node)?.address
    if (!span || !report || selectedClue || hasEdits) return
    let live = true
    void window.desktopAPI.workspaceFiles!({ type: 'html-preview.resolve-target', leaseId: lease.leaseId, loadId: lease.loadId,
      revision: committed.revision, targets: [report] }).then(response => {
      const resolved = response.targets[0]
      if (!live || resolved?.status !== 'editable' || resolved.locator.revision !== committed.revision
        || resolved.locator.valueSpan?.start !== span.from || resolved.locator.valueSpan?.end !== span.to
        || !(report.authoring ?? resolved.locator.authoring)) return
      const target = { report, resolved }
      setTextTarget(target); onTextTarget?.(target)
    }).catch(() => { /* Source editing remains available without a confirmed text field. */ })
    return () => { live = false; setTextTarget(undefined); onTextTarget?.(null) }
  }, [probe, node, selectedClue, hasEdits, lease.leaseId, lease.loadId, committed.revision, onTextTarget])
  useEffect(() => { onPending(hasEdits || motionPending || busy); return () => onPending(false) }, [hasEdits, motionPending, busy, onPending])
  const apply = async (openAi = false) => {
    if (busy || !node?.address) return
    setBusy(true); setError('')
    try {
      const style: Record<string, string | null> = {}, attrs: Record<string, string | null> = {}
      let nextText: string | undefined
      for (const [key, raw] of Object.entries(edits)) {
        if (key === 'text') {
          if (text?.address && raw !== text.value) nextText = raw
        } else if (Object.hasOwn(elementAttributeLabels, key)) {
          if (raw !== (node.attributes[key] ?? '')) attrs[key] = raw || null
        } else {
          const value = raw.trim()
          if (value && !CSS.supports(key, value)) throw new Error(key + ' 属性值无效，尺寸请带单位。')
          style[key] = value || null
        }
      }
      const changed = nextText !== undefined || Object.keys(attrs).length || Object.keys(style).length
      const outcome = changed ? await applyElement(committed, lease, htmlElementCommand(node, { text: nextText, attributes: attrs, style }))
        : { status: 'unchanged' as const, revision: committed.revision }
      if (outcome.status === 'rejected') setError(outcome.message ?? '文档已改变，属性未写入。请重新拾取。')
      else if (openAi && continueWithAi) continueWithAi(outcome.revision, probe)
      else if (outcome.status === 'unchanged') setStatus('没有需要应用的修改')
      else close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const svg = probe.path.some(step => step.name === 'svg')
  return <>
    <div className="html-inspector__heading">
      <strong title={label}>{label}</strong>
      <span>{Math.round(probe.rect.width)} × {Math.round(probe.rect.height)}</span>
      <button type="button" title="复制元素定位" aria-label="复制元素定位" onClick={() => void copy()}><Copy size={14} /></button>
      <button type="button" aria-label="关闭元素面板" onClick={close}><X size={15} /></button>
    </div>
    {title && <strong className="html-inspector__identity">{title}</strong>}
    {!!linked.length && <div className="html-inspector__origins" aria-label="元素来源">
      {linked.map((item, index) => {
        const line = lineAt(analysis.source, item.address.from)
        return <button key={index} type="button" title={item.preview} disabled={busy || hasEdits}
          onClick={() => {
            if (reveal) reveal(item.address)
            else { setClue(index); select(item.address) }
          }}>
          <strong>{item.label}</strong><small>第 {line} 行 ↗</small>
          <span>{item.preview}</span>
        </button>
      })}
    </div>}
    {linked.length ? <details><summary>元素路径</summary><code>{probeSelector(probe)}</code></details>
      : <code title={probeSelector(probe)}>{probeSelector(probe)}</code>}
    {probe.animation && <Suspense fallback={null}>
      <CssAnimationFields frame={frame} loadId={lease.loadId} analysis={analysis} observation={probe.animation} committed={committed}
        disabled={busy || hasEdits} onPending={setMotionPending} close={close} />
    </Suspense>}
    {!node && !title && !probe.animation && <p>已选中画面位置，也可选择下方的相关源码。</p>}
    {!!clues.length && <label className="html-inspector__clues">修改范围
      <select value={clue ?? ''} disabled={busy} onChange={event => {
        const index = event.currentTarget.value === '' ? null : Number(event.currentTarget.value)
        setClue(index)
        select(index === null ? node?.address ?? null : clues[index].address)
      }}>
        <option value="">{node ? '当前元素' : '选择可能相关的源码'}</option>
        {clues.map((item, index) => <option key={index} value={index}>{item.label} · {item.preview.slice(0, 80)}</option>)}
      </select>
    </label>}
    {selectedClue && <p>仅选中{selectedClue.label}片段，修改可能影响其他元素。<code>{selectedClue.preview}</code></p>}
    {address ? <SourceAction committed={committed} analysis={analysis} reveal={reveal} address={address} busy={busy || motionPending}
      textTarget={!selectedClue && !hasEdits ? textTarget : undefined}
      applyFirst={hasEdits && !selectedClue && continueWithAi ? () => void apply(true) : undefined}
      label={selectedClue ? label + ' 相关' + selectedClue.label : label + ' 元素源码'} />
      : <HtmlLocationAiButton committed={committed} disabled={busy || motionPending} probe={probe}
        candidates={clues.slice(0, 4).map(item => item.label + ' · 第 ' + lineAt(analysis.source, item.address.from) + ' 行')} />}
    {node && !selectedClue && <fieldset disabled={busy || motionPending}>
      {text && <label>文字<textarea aria-label="文字" rows={2} value={edits.text ?? text.value} onChange={event => change('text', event.target.value)} /></label>}
      {groups.map(([name, fields]) => name === '矢量' && !svg ? null : <details key={name} open={name === '外观' || name === '矢量'}>
        <summary>{name}</summary>
        <div className="html-inspector__grid">
          {Object.entries(fields).map(([key, title]) => <label key={key}>{title}
            <input placeholder={node.name === 'use' && name === '矢量' ? node.attributes[key] : computed[key]}
              aria-label={title} value={edits[key] ?? ''} title={node.name === 'use' && name === '矢量' ? '当前引用的属性' : key + ' · ' + computed[key]}
              onChange={event => change(key, event.target.value)} />
          </label>)}
        </div>
      </details>)}
      <details open={['a', 'input', 'img', 'textarea'].includes(node.name)}><summary>元素属性</summary>
        {elementAttributeNames(node.name)
          .map(key => <label key={key}>{elementAttributeLabels[key]}<input aria-label={elementAttributeLabels[key]} value={edits[key] ?? node.attributes[key] ?? ''}
            onChange={event => change(key, event.target.value)} /></label>)}
      </details>
      <p>灰字为当前显示值。输入后清空可移除行内样式。</p>
      <div className="html-inspector__actions html-inspector__footer">
        <button type="button" onClick={() => { setEdits({}); setError(''); setStatus('') }}>重置</button>
        <button type="button" disabled={!hasEdits} onClick={() => void apply()}>应用到元素</button>
      </div>
    </fieldset>}
    {error ? <DismissibleError message={error} onDismiss={() => setError('')} /> : status && <p role="status">{status}</p>}
  </>
}

type Drag = {
  id: number; x: number; y: number; delta: { x: number; y: number }
  target?: Awaited<ReturnType<typeof beginElementDrag>>; ended?: boolean; moving?: boolean
}

/** This surface intercepts only an explicit pick. The untrusted page cannot open a card or request a write. */
export function HtmlElementInspector({ frame, initial, view = { left: 0, top: 0, scale: 1 }, ...props }: InspectorProps) {
  // Inside a generated button the glyph is editable independently, while
  // inspection starts with the key-bearing control and its complete hit area.
  const primary = (hits: Hit[]) => {
    const location = hits.findIndex(({ probe }) => probe.renderedLocation)
    if (location >= 0) return location
    const first = hits[0]?.probe
    const owner = first?.markup && hits.findIndex(({ probe }) => probe.receiver && probe.markup
      && probe.path.length === first.path.length - first.markup!.depth && probe.markup.script === first.markup!.script)
    return owner !== undefined && owner > 0 ? owner : 0
  }
  const [hits, setHits] = useState<Hit[]>(() => initial?.map(probe => ({ probe, node: resolveHtmlProbe(props.analysis, probe) })) ?? [])
  const [index, setIndex] = useState(() => primary(hits))
  const probe = hits[index]?.probe, { onProbe } = props
  useLayoutEffect(() => {
    onProbe?.(probe ?? null)
    return () => onProbe?.(null)
  }, [onProbe, probe])
  // Whichever glyph in the same control was picked, place the panel on
  // the same side. Keep the actual point for large drawings and containers.
  const leftOfControl = (hit?: Hit) => !!hit && hit.probe.rect.x + hit.probe.rect.width / 2 > (frame.current?.clientWidth ?? 0) / 2
  const [left, setLeft] = useState(() => leftOfControl(hits[index]))
  const [error, setError] = useState('')
  const serial = useRef(0), drag = useRef<Drag | null>(null), suppressClick = useRef(false)
  const [moving, setMoving] = useState<Hit['probe']['rect']>()
  const [pendingProperties, setPendingProperties] = useState(false)
  const cancel = () => { drag.current?.target?.clear(); drag.current = null; setMoving(undefined) }
  useEffect(() => () => { serial.current++; drag.current?.target?.clear(); drag.current = null }, [])
  const pick = async (x: number, y: number) => {
    const iframe = frame.current
    if (!iframe) return
    const current = ++serial.current, box = iframe.getBoundingClientRect()
    const results = await inspectHtmlAt(iframe, [{ x, y }], true)
    if (serial.current !== current) return
    const next = primary(results)
    setHits(results); setIndex(next)
    setLeft(results[next]?.probe.receiver ? leftOfControl(results[next]) : x > box.left + box.width / 2)
    props.select(results[next]?.node?.address ?? null)
    setError(results.length ? '' : '这里没有可定位的元素，请重新拾取。')
  }
  const hit = hits[index]
  const origin = hits[primary(hits)]?.probe
  const whole = origin?.markup ? hits.findIndex(({ probe }) => !probe.behind && probe.path.length === origin.path.length - origin.markup!.depth - 1)
    : hits.findIndex(({ probe }) => !probe.behind && probe.path.at(-1)?.name === 'svg')
  const choose = (i: number) => { setIndex(i); props.select(hits[i].node?.address ?? null) }
  const update = async (current: Drag) => {
    const { target, delta } = current
    if (!target) return
    const { rect } = target.probe
    setMoving({ ...rect, x: rect.x + delta.x, y: rect.y + delta.y })
    target.preview(delta)
    if (!current.ended) return
    try {
      if (!delta.x && !delta.y) return
      const command = htmlElementCommand(target.node, { style: target.style(delta) })
      const outcome = await applyElement(props.committed, props.lease, command)
      if (outcome.status === 'rejected') setError(outcome.message ?? '文档已变化，请重新拾取。')
      else props.close()
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { if (drag.current === current) cancel() }
  }
  const move = (event: PointerEvent<HTMLDivElement>, end = false) => {
    const current = drag.current, iframe = frame.current
    if (!current || current.id !== event.pointerId || current.ended || !iframe) return
    const dx = event.clientX - current.x, dy = event.clientY - current.y
    if (!current.moving && Math.hypot(dx, dy) < 4) { if (end) drag.current = null; return }
    current.delta = { x: dx / view.scale, y: dy / view.scale }
    current.ended = end
    if (current.moving) { void update(current); return }
    current.moving = true; suppressClick.current = true; setError('')
    if (pendingProperties) { cancel(); setError('请先应用或重置当前属性，再拖动元素。'); return }
    // A quick drop can precede the asynchronous hit report. Keep the final
    // pointer sample, and only commit if this same gesture is still current.
    void beginElementDrag(iframe, current, hit?.node).then(target => {
      if (drag.current !== current) return
      if (!target) { cancel(); setError('这里没有可拖动的静态元素，请单击查看属性或选择上层容器。'); return }
      current.target = target
      return update(current)
    }).catch(() => { if (drag.current === current) { cancel(); setError('未能定位元素，请重新拾取。') } })
  }
  const outline = moving ?? hit?.probe.rect
  return <div className="html-inspector" data-attached={initial ? '' : undefined} onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault(); event.stopPropagation()
      if (drag.current) cancel()
      else props.close()
    }
  }}>
    <div className="html-inspector__picker" tabIndex={0} ref={el => { if (el && !hits.length) el.focus({ preventScroll: true }) }}
      onWheel={event => {
        const iframe = frame.current
        if (!iframe || drag.current || pendingProperties || event.buttons || event.ctrlKey || event.metaKey || event.altKey) return
        const box = iframe.getBoundingClientRect()
        const x = (event.clientX - box.left) / view.scale, y = (event.clientY - box.top) / view.scale
        if (x < 0 || y < 0 || x >= iframe.clientWidth || y >= iframe.clientHeight) return
        const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? iframe.clientHeight : 1 / view.scale
        const horizontal = event.shiftKey && !event.deltaX
        iframe.contentWindow?.postMessage({ type: 'html-preview.scroll', loadId: props.lease.loadId, x, y,
          dx: (horizontal ? event.deltaY : event.deltaX) * unit, dy: horizontal ? 0 : event.deltaY * unit }, '*')
        event.stopPropagation()
      }}
      data-dragging={moving ? '' : undefined}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return
        event.currentTarget.setPointerCapture(event.pointerId)
        suppressClick.current = false
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, delta: { x: 0, y: 0 } }
      }}
      onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
      onLostPointerCapture={event => { if (drag.current?.id === event.pointerId && !drag.current.ended) cancel() }}
      onPointerCancel={cancel}
      onClick={event => { if (!suppressClick.current) void pick(event.clientX, event.clientY) }} aria-label="从预览拾取元素">
      {!error && !hit && !moving && <span role="status">拖动元素或图组，单击查看属性，按 Esc 退出</span>}
      {outline && <div className="html-inspector__outline" style={{ left: view.left + outline.x * view.scale, top: view.top + outline.y * view.scale,
        width: Math.max(1, outline.width * view.scale), height: Math.max(1, outline.height * view.scale) }} />}
    </div>
    <DismissibleError className="html-inspector__error" message={error} onDismiss={() => setError('')} />
    {hit && <aside aria-label="元素属性与定位" hidden={!!moving} style={left ? { left: 10 } : { right: 10 }}>
      {hits.length > 1 && <nav aria-label="元素层级">
        {whole >= 0 && <button type="button" aria-pressed={index === whole} onClick={() => choose(whole)}>选回整图</button>}
        {hits.map(({ probe, node }, i) => <button key={i} type="button" aria-pressed={i === index}
          onClick={() => choose(i)}>{probe.behind ? '下层 · ' : probe.receiver ? '控件 · ' : ''}{probeLabel(probe)}{probe.animation && ' · ' + probe.animation.name}</button>)}
      </nav>}
      <ElementProperties frame={frame} key={serial.current + ':' + index} {...props} hit={hit} onPending={setPendingProperties} />
    </aside>}
  </div>
}
