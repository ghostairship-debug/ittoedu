import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock3, MousePointerClick, Play, Plus, Square, X } from 'lucide-react'
import { flattenHtmlSourceNodes, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import { writeGlxGesture } from '../../shared/html/v2/glxGesture'
import { useGlxAiFocus } from './useGlxAiFocus'
import { glxBehaviorAt } from './glxBehavior'
import { gestureMotionCss, motionFrames, motionReceivers, type Accent } from './glxBehaviorMotion'
import { gestureView, media, writeGestureDraft, type AnimationDraft, type GestureView } from './glxGestureDraft'
import type { GlxGestureOptions } from './GlxGestureEditor'
import { motionTargets } from './glxMotionApply'
import { useTimelinePreview, type TimelineSample } from './glxTimelinePreview'
import type { EditorHit } from './glxSourceEditing'

type Range = 'object' | 'stagger' | 'together' | 'series' | 'simultaneous'
type Row = { key: string; path: EditorHit['path']; imageIndex?: number }
const paragraph = (node: HtmlSourceNode) => node.name === 'p' || node.name === 'li'
const delayAt = (range: Range, index: number) => range === 'stagger' || range === 'series' ? +(index * .45).toFixed(3) : 0

// Use the author's own series groups. Never reconstruct data from painted
// bars or treat every child of an unlabeled drawing as a chart.
function seriesNames(node: HtmlSourceNode): string | undefined {
  const a = node.attributes
  const name = a['aria-label'] || node.children.find(child => child.name === 'title')?.children[0]?.value
  return a['data-series-name'] || a['data-series'] ||
    (node.name === 'g' || a.class?.split(/\s+/).includes('series') || a['aria-roledescription'] === 'series' ? name : undefined)
}

// Resolve real paragraphs and list items in the selected container. A selection
// in a single paragraph also offers its siblings, without splitting user text.
function targets(view: GestureView) {
  const current = view.available.get(view.key ?? '')?.node
  if (!current) return
  const keys = new Map(view.entries.map(e => [e.node, e.key]))
  const objects = motionTargets(view)
  const hits = new Map(objects.map(item => [item.key, item.hit]))
  if (!view.key || !hits.has(view.key)) return
  const parents = new Map<HtmlSourceNode, HtmlSourceNode>()
  for (const node of flattenHtmlSourceNodes(view.tree.roots)) for (const child of node.children) parents.set(child, node)
  function row(node: HtmlSourceNode): Row {
    const key = keys.get(node)!
    const { path, imageIndex } = hits.get(key)!
    return { key, path, imageIndex }
  }
  const eligible = (node: HtmlSourceNode) => hits.has(keys.get(node)!)
  const children = (node: HtmlSourceNode): HtmlSourceNode[] => paragraph(node) ? [node] : node.children.flatMap(children)
  let items = children(current)
  // Text often hits a span or bold run within a paragraph/list item.
  for (let node: HtmlSourceNode | undefined = current; node && items.length < 2; node = parents.get(node)) {
    if (paragraph(node)) items = (parents.get(node)?.children ?? view.tree.roots).filter(paragraph)
  }
  const paragraphs = items.length > 1 && items.every(eligible) ? items.map(row) : []
  const paragraphKeys = new Set(paragraphs.map(row => row.key))
  const containers = new Set<string>()
  for (const item of items) {
    for (let node = parents.get(item); node; node = parents.get(node)) {
      const key = keys.get(node)
      if (key) containers.add(key)
    }
  }
  function affected(selector: string) {
    // A trigger inside the list (e.g. an illustrated prompt) must stay visible.
    for (let node = view.available.get(selector)?.node; node; node = parents.get(node)) {
      const key = keys.get(node)
      if (key && paragraphKeys.has(key)) return paragraphs.filter(row => row.key !== key)
    }
    return paragraphs
  }
  let chart: HtmlSourceNode | undefined = current
  while (chart && chart.name !== 'svg' && chart.name !== 'figure' && !('data-chart' in chart.attributes))
    chart = parents.get(chart)
  const series = (node: HtmlSourceNode): HtmlSourceNode[] =>
    seriesNames(node) && eligible(node) ? [node] : node.children.flatMap(series)
  const groups = chart?.children.flatMap(series) ?? []
  const mediaRows = view.entries.filter(e => media(e.node.name) && eligible(e.node)).map(e => ({ ...row(e.node), label: e.label }))
  return { object: row(current), hits, containers, paragraphs, affected, allAffected:affected, skipped:0,
    mediaRows, series: groups.map(row), names: groups.map(seriesNames) }
}

// Use the ordinary "enter page" gesture so a hidden, preloaded offline frame
// starts on actual arrival. Each effect is independent editable CSS.
function compose(view: GestureView, rows: Row[], range: Range, accent: Accent, mediaKey: string, time: string) {
  const selector = mediaKey || view.key!
  if (mediaKey && (!time.trim() || !Number.isFinite(+time) || +time < 0)) throw new Error('请输入有效的媒体秒点。')
  const css: string[] = []
  let counter = 1
  const actions = rows.map(({ key }, index) => {
    while (view.source.includes('enterAction' + counter)) counter++
    const target = 'enterAction' + counter++
    css.push(gestureMotionCss(target, accent, delayAt(range, index)))
    return { kind: 'animate' as const, target, element: key === selector ? undefined : key, parallel: index > 0 }
  })
  return writeGestureDraft(view, { selector,
    trigger: mediaKey ? { kind: 'time', seconds: +time } : { kind: 'enter' }, branches: [{ actions }] }, undefined, css)
}

let message = 0
function currentPosition(host: Window, path: Row['path']) {
  const request = ++message
  return new Promise<number>((resolve, reject) => {
    function done(seconds?: number) {
      window.removeEventListener('message', receive)
      clearTimeout(timer)
      if (typeof seconds === 'number' && Number.isFinite(seconds)) resolve(+seconds.toFixed(3))
      else reject(new Error('当前画面没有找到该媒体，请直接输入秒点。'))
    }
    function receive(event: MessageEvent) {
      const data = event.data
      if (event.source === host && data?.type === 'glx.edit.mediaPosition' && data.request === request) done(data.seconds)
    }
    const timer = window.setTimeout(done, 1200)
    window.addEventListener('message', receive)
    host.postMessage({ type: 'glx.edit.readPosition', path, request }, '*')
  })
}

type Props = {
  source: string; hit: EditorHit; disabled: boolean
  getFrame?(): HTMLIFrameElement | null | undefined
  onPick?: GlxGestureOptions['onPick']
  onApply(create: () => { source: string; hit?: EditorHit }): void
  onError(message: string): void
}
type Controls = Props & { view: GestureView; available: NonNullable<ReturnType<typeof targets>> }
function EntryControls({ view, available, getFrame, disabled, onApply, onError }: Controls) {
  const [accent, choose] = useState<Accent>('淡入')
  const [range, group] = useState<Range>('object')
  const [mediaKey, selectMedia] = useState('')
  const [time, setTime] = useState('0')
  const [reading, setReading] = useState(false)
  const bySeries = range === 'series' || range === 'simultaneous'
  const scope = (bySeries ? available.series.length : available.paragraphs.length) ? range : 'object'
  const rows = useMemo(() => scope === 'object' ? [available.object]
    : bySeries ? available.series : available.paragraphs, [available, scope, bySeries])
  const samples = useMemo<TimelineSample[]>(() => rows.map(({ path, imageIndex }, index) => ({
    path, imageIndex, frames: motionFrames([[accent]]), kind: 'animation', duration: .45, delay: delayAt(scope, index),
    fill: 'backwards', easing: 'ease-in-out', direction: 'normal', iterations: 1,
  })), [rows, scope, accent])
  const preview = useTimelinePreview(samples, getFrame, .45 + (samples.at(-1)?.delay ?? 0), onError)
  const selected = available.mediaRows.find(row => row.key === mediaKey)
  const conflict = view.all.some(g => selected ? g.selector === selected.key && g.trigger.kind === 'time' && g.trigger.seconds === +time
    : g.selector === view.key && g.trigger.kind === 'enter')
  if (conflict && !available.mediaRows.length)
    return <small>已设置进入页面动作。打开时间轴调整动画，或在手势与条件中修改触发。</small>
  return <>
    {!!available.mediaRows.length && <select aria-label="入场时机" disabled={disabled || reading} value={selected?.key ?? ''}
      onChange={e => selectMedia(e.currentTarget.value)}>
      <option value="">进入页面</option>
      {available.mediaRows.map(row => <option key={row.key} value={row.key}>跟随 · {row.label}</option>)}
    </select>}
    {selected && <div className="glx-motion-row"><label>秒点<input aria-label="同步秒点" type="number" min="0" step=".01"
      value={time} onChange={e => setTime(e.currentTarget.value)} disabled={disabled || reading}/></label>
      {getFrame && <button type="button" disabled={disabled || reading} title="读取试运行停下的位置" onClick={async () => {
        const host = getFrame()?.contentWindow
        if (!host) return onError('未找到当前原件画面。')
        setReading(true)
        try { setTime(String(await currentPosition(host, selected.path))) }
        catch (reason) { onError((reason as Error).message) }
        finally { setReading(false) }
      }}><Clock3/>取当前点</button>}
    </div>}
    {conflict && <small>该时机已有动作，可在手势与条件中追加。</small>}
    {!!(available.paragraphs.length || available.series.length) && <select aria-label="入场范围" value={scope} disabled={disabled}
      onChange={e => group(e.currentTarget.value as Range)}>
      <option value="object">整个对象</option>
      {!!available.paragraphs.length && <>
        <option value="stagger">逐段进入 · {available.paragraphs.length} 段</option>
        <option value="together">各段同时 · {available.paragraphs.length} 段</option>
      </>}
      {!!available.series.length && <>
        <option value="series">逐个系列 · {available.series.length} 组</option>
        <option value="simultaneous">系列同时 · {available.series.length} 组</option>
      </>}
    </select>}
    {bySeries && <small>{available.names.join(scope === 'series' ? ' → ' : '、')}</small>}
    <div className="glx-motion-row">
      <select aria-label="入场效果" value={accent} onChange={e => choose(e.currentTarget.value as Accent)} disabled={disabled}>
        {['淡入', '浮起', '轻摆', '强调'].map(name => <option key={name}>{name}</option>)}
      </select>
      {preview.available && <button type="button" disabled={disabled} aria-label={preview.running ? '停止入场预演' : '预演入场'}
        title="预演入场，不执行互动" onClick={() => preview.running ? preview.stop() : preview.play()}>
        {preview.running ? <Square/> : <Play/>}</button>}
      <button type="button" disabled={disabled || reading || conflict} onClick={() => {
        preview.stop()
        onApply(() => compose(view, rows, scope, accent, selected?.key ?? '', time))
      }}><Plus/>添加入场</button>
    </div>
  </>
}

// The sequence lives on the actual trigger, but is discoverable and editable
// from its paragraphs too. Never rewrite conditional or custom click handlers.
function ParagraphReveal({ view, available, onPick, getFrame, disabled, onError, onApply }: Controls) {
  const [picking, mark] = useState(false)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const stop = () => { cancel.current?.(); cancel.current = undefined; mark(false) }
  useLayoutEffect(() => {
    stop()
    return () => cancel.current?.()
  }, [view, disabled])
  useLayoutEffect(() => {
    if (!picking) return
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); stop() }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [picking])
  const current = view.all.find(g => {
    if (g.selector === 'body' || g.trigger.kind !== 'click' || g.branches.length !== 1 || g.branches[0].when?.length) return false
    const actions = g.branches[0].actions
    return [available.affected(g.selector), available.allAffected(g.selector)].some(rows=>actions.length === rows.length && actions.every((a, i) =>
      a.kind === 'animate' && a.reveal && a.element === rows[i].key && !!a.nextClick === (i > 0)))
  })
  const stale = !!current && current.branches[0].actions.length !== available.affected(current.selector).length
  // Rebinding writes a new revision. Use the verified source relationship
  // while the canvas outline from the previous revision is no longer valid.
  useGlxAiFocus(current && view.key ? {
    kind: 'motion', source: view.available.get(view.key)?.label ?? view.key,
    triggerLabel: '单击 ' + (view.available.get(current.selector)?.label ?? current.selector),
    action: '逐次揭示 ' + current.branches[0].actions.length + ' 段', disabled: current.enabled === false,
  } : undefined)
  // The saved trigger still belongs to these paragraphs even if none of
  // them can receive a new animation in the displayed frame.
  if (!current && !available.paragraphs.length) return null
  const choices = view.entries.filter(({ key, node: { name, attributes: attrs } }) => {
    if (key === current?.selector) return true
    if (!available.hits.has(key) || available.containers.has(key) || name === 'script' || name === 'style' || view.custom.has(key)) return false
    if (['hidden', 'disabled', 'onclick', 'ondblclick', 'data-jump', 'data-camera', 'data-state'].some(k => k in attrs) ||
      attrs.href && attrs.href !== '#') return false
    return !view.all.some(g => g.selector === key && ['click', 'dblclick'].includes(g.trigger.kind))
  })
  function bind(selector?: string) {
    stop()
    if (stale) return
    if (!selector || !choices.some(entry => entry.key === selector) || !available.affected(selector).length) {
      onError('请选择同一原件中尚未绑定单击的图片、文字或控件。')
      return
    }
    onError('')
    if (selector === current?.selector) return
    onApply(() => {
      const origin = glxBehaviorAt(view.source, available.hits.get(selector)!)
      if (!origin || origin.issue || origin.fixed?.pageId || origin.outlet || origin.emphasis)
        throw new Error('这个对象已有单击动作或链接。请选择其他图片、文字或控件。')
      const actions: AnimationDraft[] = available.affected(selector).map((row, index) => {
        const old = current?.branches[0].actions.find(action => action.element === row.key)
        return { ...(old ?? { kind: 'animate', element: row.key, preset: '显现', reveal: true }), nextClick: index > 0 }
      })
      return writeGestureDraft(view, { ...current, selector, trigger: { kind: 'click' }, branches: [{ actions }] }, current)
    })
  }
  function pick() {
    if (picking) return stop()
    onError('')
    try {
      cancel.current = onPick?.(hit => bind(view.keyFor(hit)), getFrame?.(), 'trigger')
      if (cancel.current) mark(true)
    } catch (e) { onError((e as Error).message) }
  }
  return <section className="glx-reveal" aria-label="段落逐次揭示" data-picking={picking || undefined}>
    <div className="glx-motion-row">
      <strong>{picking ? '请点图片、文字或控件' : '逐次揭示 · ' + (current?.branches[0].actions.length ?? available.paragraphs.length) + ' 段'}</strong>
      {onPick && <button type="button" disabled={disabled || stale} aria-pressed={picking} onClick={pick}>
        <MousePointerClick/>{picking ? '取消点选' : current ? '改触发物' : '点触发物'}
      </button>}
    </div>
    <div className="glx-motion-row">
      <select aria-label="逐次揭示触发物" value={current?.selector ?? ''} disabled={disabled || stale} onChange={e => bind(e.currentTarget.value)}>
        <option value="" disabled>选图、文字或控件</option>
        {choices.map(entry => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
      </select>
      {current && <button type="button" disabled={disabled} aria-label="解除逐次揭示" title="解除逐次揭示"
        onClick={() => { stop(); onApply(() => ({ source: writeGlxGesture(view.source, null, current) })) }}><X/></button>}
    </div>
    <small>{stale ? '原有顺序包含当前未显示的段落。可解除后重新点选画面中的对象。' :
      available.skipped ? '仅选当前显示的段落，已略过 '+available.skipped+' 段。' :
      current?.enabled === false ? '已停用，可在手势与条件中启用。' :
      '每次单击显示一段。触发物所在段保留。'}</small>
  </section>
}

export function GlxBehaviorEntry(props: Props) {
  const [open, expand] = useState(false)
  const inspect = open || /<(?:p|li)\b/i.test(props.source)
  const view = useMemo(() => inspect ? gestureView(props.source, props.hit) : undefined, [inspect, props.source, props.hit])
  const source = useMemo(() => view && targets(view), [view])
  const frame = props.getFrame?.()
  const [seen, observe] = useState<{source:NonNullable<typeof source>; frame:HTMLIFrameElement; visible:Set<string>}>()
  // Sibling paragraphs in the source may be fallback content hidden by a
  // placed document. Ask the active frame once before offering a sequence.
  useLayoutEffect(() => {
    if (!source?.paragraphs.length || !frame) return
    let current = true
    void motionReceivers(frame,source.paragraphs).then(rows=>{
      if (!current) return
      const visible = new Set(source.paragraphs.filter((_,i)=>!rows[i].issue).map(row=>row.key))
      observe({source,frame,visible})
    },()=>{ /* A changing frame cannot provide paragraph targets yet. */ })
    return ()=>{current=false}
  },[source,frame])
  const visible = seen && seen.source===source && seen.frame===frame ? seen.visible : undefined
  const available = useMemo(()=>{
    if (!frame || !source?.paragraphs.length) return source
    const shown = (row:Row)=>visible?.has(row.key)
    const paragraphs = source.paragraphs.filter(shown)
    return {...source, paragraphs, skipped:source.paragraphs.length-paragraphs.length,
      affected:(selector:string)=>source.affected(selector).filter(shown)}
  },[source,frame,visible])
  return <>
    {view && available && source && source.paragraphs.length > 0 && (!frame || visible) &&
      <ParagraphReveal {...props} view={view} available={available}/>}
    <details className="glx-behavior-entry" open={open} onToggle={e => expand(e.currentTarget.open)}>
    <summary>{/<(?:video|audio)\b/i.test(props.source) ? '入场与媒体同步'
      : /data-series|<svg\b/i.test(props.source) ? '入场 · 对象与系列' : '进入页面 · 对象与段落'}</summary>
    {open && (view && available ? <EntryControls {...props} view={view} available={available}/>
      : <small>请在源码中确认对象位置。</small>)}
    </details>
  </>
}
