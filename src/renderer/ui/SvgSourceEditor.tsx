import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type Ref } from 'react'
import { Redo2, Sparkles, Undo2 } from 'lucide-react'
import { MediaAssistant } from '../editing/media/MediaAssistant'
import { svgMediaContext } from './svgMediaContext'
import { decodeSvg, encodeSvg } from '../composition/svgSource'
import { flowImageDimensions } from '../../shared/imageDimensions'
import { alignVertex, bend, svgVertices, type Vertex } from './svgVertices'
import { paint, read, SvgPaint, SvgStroke } from './SvgPaint'
import { brace, filled, replaceShape } from './svgShapes'
import { pathVertices, usePath, vertexMatrix } from './svgUsePath'
import './svgSourceEditor.css'

const ns = 'http://www.w3.org/2000/svg'
const kinds: Record<string, string> = { g:'组', a:'链接组', use:'实例', path:'路径', text:'文字', tspan:'文字片段', image:'图片', rect:'矩形',
  circle:'圆', ellipse:'椭圆', line:'线', polyline:'折线', polygon:'多边形' }
const frameMarkup = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'">
<style>body,html{margin:0;width:100%;height:100%;overflow:hidden}</style><body></body>`

function visibleLayers(root: Element) {
  return Array.from(root.querySelectorAll<SVGGraphicsElement>('*')).filter(node =>
    node.namespaceURI === ns && Object.hasOwn(kinds, node.localName) && !node.closest('defs, symbol, clipPath, mask, pattern, marker, foreignObject'))
}
function parse(source: string) {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (root.namespaceURI !== ns || root.localName !== 'svg' || doc.querySelector('parsererror')) return
  // The referenced symbol stays in defs. Only its visible use is a layer.
  const layers = visibleLayers(root)
  const size = flowImageDimensions(encodeSvg(source), 'image/svg+xml')
  return { doc, root, layers, size }
}
function serialize(node: Node) { return new XMLSerializer().serializeToString(node) }
type Move = { node: SVGGraphicsElement; index: number; x: number; y: number; inverse: DOMMatrix; original: string;
  apply?: (node: Element) => void; point?: Vertex; snap?: { x: number; y: number }[] }

function SizeField({ label, value, change }: { label: string; value: number; change(value: string): void }) {
  const [input, set] = useState<string>()
  return <label>{label}<input type="number" step="any" min="0" aria-label={label} value={input ?? value}
    onChange={e => {
      const n = e.currentTarget.valueAsNumber
      set(e.currentTarget.value)
      if (Number.isFinite(n) && n >= 0) change(String(n))
    }} onBlur={() => set(undefined)}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
}
export type SvgAction = { type: 'bind'; id: string; beforeId?: string } | { type: 'behavior' } |
  { type: 'page'; id: string; pageId: string }

export function SvgSourceEditor({ source, onApply, onClose, scope, onImage, bindings, behavior, separate, actionLabel,
  filename, onDirty, onSave, flushRef, initialPath, resolvePreviewImage, destinations }: {
  source: string; onApply(source: string, action?: SvgAction): Promise<void>; onClose(): void
  scope?: ReactNode; onImage?(): void; bindings?: Map<string, string>; behavior?: boolean; separate?: boolean; actionLabel?: string; filename?: string
  onDirty?(dirty: boolean): void; onSave?(): Promise<unknown>
  flushRef?: Ref<{ flush(): Promise<boolean> }>
  initialPath?: number[]
  resolvePreviewImage?(href: string): string | undefined
  destinations?: { pages: readonly { id: string; title?: string }[]; outlets?: readonly { id: string; pageId?: string }[] }
}) {
  const session = useId()
  const [assistant, setAssistant] = useState(true)
  const [history, setHistory] = useState({ drafts: [source], at: 0, revision: 0 })
  const draft = history.drafts[history.at]
  function setDraft(next: string) {
    if (next === draft) return
    const drafts = [...history.drafts.slice(Math.max(0, history.at - 29), history.at + 1), next]
    setHistory({ drafts, at: drafts.length - 1, revision: history.revision + 1 })
  }
  const [index, select] = useState(() => {
    if (!initialPath?.length) return 0
    const initial = parse(source)
    if (!initial) return -1
    let target: Element | undefined = initial.root
    for (const i of initialPath) target = target?.children[i]
    return initial.layers.findIndex(layer => layer === target)
  })
  const [handles, setHandles] = useState<{ x: number; y: number; anchors?: DOMPoint[] }[]>([])
  const [corner, choose] = useState(-1)
  const [sharedPath, setSharedPath] = useState<number>()
  const [pathIndex, setPathIndex] = useState(0)
  const [reset, resetPreview] = useState(0)
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [code, showCode] = useState(false)
  const [frame, ready] = useState<Document>()
  const [box, setBox] = useState<DOMRect>()
  const preview = useRef<HTMLIFrameElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const textInput = useRef<HTMLInputElement>(null)
  const move = useRef<Move | undefined>(undefined)
  const rendered = useRef<SVGGraphicsElement[]>([])
  const model = useMemo(() => parse(draft), [draft])
  const ratio = model?.size ? model.size.width / model.size.height : 1
  const layer = model?.layers[index]
  const parts = useMemo(() => layer && usePath(layer)?.paths, [layer])
  const part = parts?.[pathIndex] ? pathIndex : 0
  const vertices = useMemo(() => layer ? pathVertices(layer,sharedPath === index,part) : [], [layer,sharedPath,index,part])
  const controlStart = handles.findIndex(h => h.anchors)
  const text = layer && ['text', 'tspan'].includes(layer.localName) && !layer.childElementCount
  const linked = layer?.id && bindings?.get(layer.id)
  const layerExit = layer?.id && destinations?.outlets?.find(o => o.id === 'svg:' + layer.id)
  const reference = (el: Element) => el.getAttribute('href') ?? el.getAttribute('xlink:href')
  const symbol = layer?.localName === 'use' && reference(layer)?.startsWith('#') ? reference(layer) : undefined
  const instances = symbol && model?.layers.filter(el => el.localName === 'use' && reference(el) === symbol)
  const context = svgMediaContext({
    id: session, version: [history.revision, index, part, separate, code, linked].join(':'),
    label: layer ? 'SVG · ' + kinds[layer.localName] + ' ' + (layer.id || index + 1) : 'SVG · 请先选择图层',
    layer, linked: !!linked,
    preview: () => !busy && !move.current ? rendered.current[index] : undefined,
    edit(action) {
      if (busy || composing.current || move.current) throw new Error('当前操作还未完成，请稍后应用。')
      edit(index, action)
    },
  })
  function step(delta: number) {
    const at = history.at + delta
    if (busy || move.current || at < 0 || at >= history.drafts.length) return
    setHistory({ ...history, at, revision: history.revision + 1 })
    choose(-1); report('')
  }
  useLayoutEffect(() => setSharedPath(undefined),[index,symbol])
  useLayoutEffect(() => setPathIndex(0), [index])
  const dirty = useRef(onDirty)
  dirty.current = onDirty
  const composing = useRef(false)
  useLayoutEffect(() => {
    dirty.current?.(draft !== source)
  }, [draft !== source])
  useLayoutEffect(() => () => dirty.current?.(false), [])
  useImperativeHandle(flushRef, () => ({ async flush() {
    if (busy || composing.current || move.current) return false
    if (draft === source) return true
    if (!model) { report('无法解析 SVG，请检查源码。'); return false }
    return run(() => onApply(measuredDraft()))
  } }))
  function refresh() {
    const node = rendered.current[index]
    setBox(node?.getBoundingClientRect())
    const moving = move.current
    const matrix = node && vertices.length ? moving?.node === node && moving.point ? moving.inverse.inverse() : vertexMatrix(node,part) : null
    const project = (p: { x: number; y: number }) => new DOMPoint(p.x, p.y).matrixTransform(matrix!)
    setHandles(matrix ? svgVertices(usePath(node,part)?.path ?? node).map(p => {
      const { x, y } = project(p)
      return { x, y, anchors: p.anchors?.map(project) }
    }) : [])
  }
  useLayoutEffect(() => {
    if (!frame) return
    rendered.current = []
    frame.body.replaceChildren()
    if (!model) return
    const root = frame.importNode(model.root, true) as unknown as SVGSVGElement
    // Only the frame's clone can contain temporary URLs. Edits always use model.doc.
    if (resolvePreviewImage) for (const image of root.querySelectorAll('image')) {
      const href = image.getAttributeNode('href') ?? image.getAttributeNodeNS('http://www.w3.org/1999/xlink', 'href')
      if (!href) continue
      const url = resolvePreviewImage(href.value)
      if (url) href.value = url
    }
    frame.body.append(root)
    if (!root.hasAttribute('viewBox')) {
      const w = model.size?.width ?? root.width.baseVal.value, h = model.size?.height ?? root.height.baseVal.value
      if (w && h) root.setAttribute('viewBox', `0 0 ${w} ${h}`)
    }
    root.style.setProperty('width','100%','important')
    root.style.setProperty('height','100%','important')
    rendered.current = visibleLayers(root)
  }, [model, frame, resolvePreviewImage, reset])
  useLayoutEffect(() => {
    refresh()
    const observer = new ResizeObserver(refresh)
    if (preview.current) observer.observe(preview.current)
    return () => observer.disconnect()
  }, [index, model, frame, resolvePreviewImage, reset, part])

  // Raster image consumers cannot inspect SVG nodes. Measure the chosen
  // layer in the original viewport and refresh it after every graphic edit.
  function measure(i: number, node: Element) {
    const drawing = rendered.current[i]
    const root = frame?.body.firstElementChild?.getBoundingClientRect()
    if (!drawing || !root?.width || !root.height) throw new Error('请等待图形加载后再设置跳转。')
    const rect = drawing.getBoundingClientRect()
    const values = [root.width / root.height, (rect.x - root.x) / root.width, (rect.y - root.y) / root.height,
      Math.max(1, rect.width) / root.width, Math.max(1, rect.height) / root.height]
    node.setAttribute('data-glx-hit', values.map(value => +value.toFixed(6)).join(' '))
  }
  function measuredDraft() {
    if (draft === source || !model || !draft.includes('data-glx-hit')) return draft
    const doc = model.doc.cloneNode(true) as Document
    visibleLayers(doc.documentElement).forEach((el, i) => { if (el.hasAttribute('data-glx-hit')) measure(i, el) })
    return serialize(doc)
  }
  function update(i: number, action: (node: SVGGraphicsElement) => void, publishing = false) {
    if (!model) return draft
    const doc = model.doc.cloneNode(true) as Document
    const nodes = visibleLayers(doc.documentElement)
    if (publishing && draft !== source) nodes.forEach((el, j) => { if (el.hasAttribute('data-glx-hit')) measure(j, el) })
    const layer = nodes[i]
    action(layer)
    return serialize(doc)
  }
  function edit(i: number, action: (node: SVGGraphicsElement) => void) {
    if (!model) return
    setDraft(update(i, action))
    report('')
  }
  function addText() {
    if (!model) return
    const doc = model.doc.cloneNode(true) as Document
    const root = doc.documentElement
    const label = doc.createElementNS(ns, 'text')
    const [x, y, w, h] = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number) ??
      [0, 0, model.size?.width ?? 300, model.size?.height ?? 150]
    label.setAttribute('x', String(x + w / 2))
    label.setAttribute('y', String(y + h / 2))
    label.setAttribute('fill', '#172d3f')
    label.setAttribute('font-size', String(Math.max(1, Math.round(Math.min(w / 6, h / 4, 24)))))
    label.setAttribute('text-anchor', 'middle')
    label.setAttribute('dominant-baseline', 'central')
    label.textContent = '文字'
    root.append(label)
    select(model.layers.length)
    setDraft(serialize(doc))
    report('')
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !frame || busy) return
    const bounds = e.currentTarget.getBoundingClientRect()
    const nodes = rendered.current
    const point = vertices[Number((e.target as HTMLElement).dataset.vertex)]
    if (point && nodes[index]) {
      const node = nodes[index]
      const inverse = vertexMatrix(node,part)?.inverse()
      if (!inverse || !Number.isFinite(inverse.a)) return
      choose(vertices.indexOf(point))
      move.current = { index, node, inverse, x:e.clientX, y:e.clientY, point, original:'' }
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    choose(-1)
    let hit = frame.elementFromPoint(e.clientX - bounds.left, e.clientY - bounds.top)
    while (hit && !nodes.includes(hit as SVGGraphicsElement)) hit = hit.parentElement
    if (!hit) { select(-1); return }
    const group = !e.altKey && hit.closest<SVGGraphicsElement>('a,g[role="button"],g[onclick],g[data-jump]')
    const i = group && nodes.includes(group) ? nodes.indexOf(group)
      : nodes[index]?.contains(hit) && !e.altKey ? index : nodes.indexOf(hit as SVGGraphicsElement)
    const node = nodes[i]
    select(i)
    const parent = node.parentElement as unknown as SVGGraphicsElement
    const inverse = parent.getScreenCTM?.()?.inverse()
    if (!inverse || !Number.isFinite(inverse.a)) return
    move.current = { index:i, node, inverse, x:e.clientX, y:e.clientY, original:node.getAttribute('transform') ?? '' }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    const m = move.current
    if (!m) return
    const dx = e.clientX - m.x, dy = e.clientY - m.y
    if (!m.apply && Math.hypot(dx,dy) < 2) return
    let p = new DOMPoint(dx,dy,0,0).matrixTransform(m.inverse)
    const { point } = m
    if (point && e.shiftKey) {
      m.snap ??= rendered.current.flatMap<{ x: number; y: number }>(node => {
        const matrix = node === m.node ? m.inverse.inverse() : node.getScreenCTM()
        if (!matrix) return []
        const points = node === m.node ? vertices : svgVertices(node)
        if (points.length) return points.filter(v => !v.anchors && v !== point)
          .map(v => new DOMPoint(v.x, v.y).matrixTransform(matrix))
        const { left, right, top, bottom } = node.getBoundingClientRect()
        return [{ x:left, y:top }, { x:right, y:bottom }, { x:(left+right)/2, y:(top+bottom)/2 }]
      })
      const start = new DOMPoint(point.x, point.y).matrixTransform(m.inverse.inverse())
      const aligned = alignVertex({ x:start.x+dx, y:start.y+dy }, m.snap, 8)
      p = new DOMPoint(aligned.x-start.x, aligned.y-start.y, 0, 0).matrixTransform(m.inverse)
    }
    m.apply = point ? target => point.apply(target, +(point.x + p.x).toFixed(4), +(point.y + p.y).toFixed(4))
      : target => target.setAttribute('transform', `translate(${+p.x.toFixed(4)} ${+p.y.toFixed(4)}) ${m.original}`.trim())
    m.apply(m.node)
    refresh()
  }
  function end(cancel: boolean) {
    const m = move.current
    move.current = undefined
    if (!m?.apply) return
    if (!cancel) edit(m.index, m.apply)
    else resetPreview(value => value + 1)
  }
  async function run(action: () => Promise<unknown>) {
    try { wait(true); report(''); await action(); return true }
    catch (reason) { report(reason instanceof Error ? reason.message : String(reason)); return false }
    finally { wait(false) }
  }
  async function readSvg(input: File) {
    const next = decodeSvg(new Uint8Array(await input.arrayBuffer()))
    if (!parse(next)) throw new Error('文件无法解析为 SVG，已保留当前草稿。')
    if (draft !== source && !window.confirm('用所选文件替换当前 SVG 草稿？尚未应用的改动将丢失。')) return
    select(0)
    setDraft(next)
  }
  async function bindLayer() {
    if (!layer?.textContent?.trim()) throw new Error('请先输入要联动的文字。')
    const { selectionStart: start, selectionEnd: end } = textInput.current!
    if (!linked && start != null && end != null && start < end && (start || end < layer.textContent.length)) {
      const id = 'reading-' + crypto.randomUUID()
      const next = update(index, node => {
        const text = node.textContent!
        const spans = [text.slice(0, start), text.slice(start, end), text.slice(end)].flatMap((part, i) => {
          if (!part) return []
          const span = node.ownerDocument.createElementNS(ns, 'tspan')
          if (i === 1) span.id = id
          span.textContent = part
          return [span]
        })
        node.replaceChildren(...spans)
      }, true)
      return onApply(next, { type: 'bind', id, beforeId: measuredDraft() })
    }
    const id = layer.id || 'reading-' + crypto.randomUUID()
    const saved = measuredDraft()
    const next = layer.id ? saved : update(index, node => node.setAttribute('id', id), true)
    await onApply(next, { type: 'bind', id, ...(!layer.id && { beforeId: saved }) })
  }
  async function jump(pageId: string) {
    if (!layer || !model) return
    if (layer.id && model.layers.some(el => el !== layer && el.id === layer.id))
      throw new Error('图层标识重复，请先在 SVG 源码中为所选图层指定独立标识。')
    const id = layer.id || 'layer-' + crypto.randomUUID()
    const next = pageId ? update(index, node => { node.id = id; measure(index, node) }, true) : measuredDraft()
    return onApply(next, { type: 'page', id: 'svg:' + id, pageId })
  }
  function number(label: string, property: string, fallback: number) {
    const value = parseFloat(read(layer!, property))
    return <SizeField key={index + property} label={label} value={Number.isFinite(value) ? value : fallback}
      change={next => edit(index, node => {
        paint(node, property, next)
        if (property === 'rx' && read(node,'ry')) paint(node, 'ry', next)
      })} />
  }
  return <section className="svg-source" onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && /^[zy]$/i.test(event.key) && !(event.target as Element).closest('input,textarea')) {
      event.preventDefault()
      step(event.shiftKey || event.key.toLowerCase() === 'y' ? 1 : -1)
    }
    if (event.key === 'Escape') { event.preventDefault(); if (!busy) onClose() }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && onSave) {
      event.preventDefault()
      if (!busy) void onSave()
    }
  }}>
    <div className="svg-source-bar"><strong title={filename}>编辑 SVG</strong>{scope ?? <span>只更新当前图片，保留原件</span>}
      <button type="button" disabled={busy || !history.at} onClick={() => step(-1)} aria-label="撤销图形修改" title="撤销"><Undo2 size={15}/></button>
      <button type="button" disabled={busy || history.at === history.drafts.length - 1} onClick={() => step(1)} aria-label="重做图形修改" title="重做"><Redo2 size={15}/></button>
      <button type="button" aria-expanded={assistant} onClick={() => setAssistant(!assistant)}><Sparkles size={15}/>果铃 AI</button>
      <button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" disabled={busy || !model} onClick={() => void run(() => window.desktopAPI.exportBinary({
        suggestedName:filename ?? '图形.svg',extension:'svg',bytes:encodeSvg(draft) }))}>取出 SVG</button>
      <input ref={file} type="file" hidden accept=".svg,image/svg+xml" onChange={event => {
        const input = event.target.files?.[0]
        event.target.value = ''
        if (input) void run(() => readSvg(input))
      }} />
      <button type="button" disabled={busy} onClick={() => file.current?.click()}>载入 SVG</button>
      <button type="button" className="primary-button" disabled={busy || !model || source === draft}
        onClick={() => void run(() => onApply(measuredDraft()))}>{actionLabel ?? '应用到当前图片'}</button></div>
    <div className="svg-source-main" data-assistant={assistant}>
      <div className="svg-source-mat">
      <div className="svg-source-stage" style={{aspectRatio:ratio, width:`min(100%, ${ratio * 100}cqh)`}} onPointerDown={start} onPointerMove={drag}
        onPointerUp={event => { drag(event); end(false) }} onLostPointerCapture={() => end(true)}>
        <iframe ref={preview} title="SVG 图形预览" sandbox="allow-same-origin" srcDoc={frameMarkup}
          onLoad={e => ready(e.currentTarget.contentDocument ?? undefined)} />
        {box && <div className="svg-source-box" style={{left:box.x,top:box.y,width:box.width,height:box.height}} />}
        {!code && controlStart >= 0 && <svg className="svg-control-lines" aria-hidden="true">
          {handles.map((p, i) => p.anchors?.map((a, j) => <line key={i+'-'+j} x1={a.x} y1={a.y} x2={p.x} y2={p.y} />))}
        </svg>}
        {!code && handles.map((p, i) => <button type="button" key={i} data-vertex={i} data-control={p.anchors && true} disabled={busy}
          aria-label={p.anchors ? '曲线控制点 ' + (i+1-controlStart) : '图形节点 ' + (i+1)}
          title={p.anchors ? '拖动控制点调整曲率' : '拖动节点，或用方向键微调'} aria-pressed={corner === i}
          onFocus={() => choose(i)} style={{ left:p.x, top:p.y }}
          onKeyDown={event => {
            const amount = event.shiftKey ? 10 : 1
            const x = event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0
            const y = event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0
            const point = vertices[i]
            if ((x || y) && point) { event.preventDefault(); edit(index, node => point.apply(node, point.x + x, point.y + y)) }
          }} />)}
      </div>
      </div>
      <div className="svg-source-side">
        <div className="svg-source-bar"><strong>{code ? 'SVG 源码' : '图层'}</strong>
          {!code && <button type="button" disabled={!model || busy} onClick={addText}>添加文字</button>}
          <button type="button" onClick={() => showCode(!code)}>{code ? '返回图层' : '编辑源码'}</button></div>
        {code ? <textarea aria-label="SVG 源码" disabled={busy} value={draft} spellCheck={false}
          onChange={e => { setDraft(e.target.value); select(-1); report('') }} /> : <>
          <div className="svg-source-list">{model?.layers.map((node,i) => {
            const label = node.getAttribute('aria-label') || node.id || node.getAttribute('href') || node.getAttribute('xlink:href') || node.querySelector(':scope > title')?.textContent || node.textContent?.trim()
            let depth = 0
            for (let p = node.parentElement; p && p !== model.root; p = p.parentElement) depth++
            return <button type="button" style={{paddingLeft:10+depth*14}} key={i} aria-pressed={index===i}
              onClick={() => { select(i); choose(-1) }}>{kinds[node.localName]} {label || i+1}
              {node.id && bindings?.has(node.id) && ' · ' + bindings.get(node.id)}</button>
          })}</div>
          {layer && <fieldset disabled={busy} className="svg-source-fields">
            <strong>{kinds[layer.localName]}属性</strong>
            {destinations && <label title="应用当前修改并为此放置的所选图层设置跳转">图层跳转
              <select aria-label="图层跳转" style={{ minWidth: 0 }} value={layerExit && layerExit.pageId || ''}
                onChange={e => { const page = e.target.value; void run(() => jump(page)) }}>
                <option value="">不跳转</option>
                {destinations.pages.map((p, i) => <option key={p.id} value={p.id}>{i + 1} · {p.title || p.id}</option>)}
              </select></label>}
            {['rect','ellipse','circle','polygon'].includes(layer.localName) &&
              <label>形状<select aria-label="形状类型" value="" onChange={e => {
                const bounds = rendered.current[index]?.getBBox()
                if (!bounds) return
                choose(-1)
                edit(index,node => replaceShape(node,bounds,e.target.value as typeof filled[number]))
              }}>
                <option disabled value="">更改形状</option>
                {filled.map(kind => <option key={kind}>{kind}</option>)}
              </select></label>}
            {layer.localName === 'path' && layer.hasAttribute('data-brace-curve') && <label>括号曲率
              <input type="range" min="0" max="100" aria-label="括号曲率" value={layer.getAttribute('data-brace-curve')!}
                onChange={e => edit(index,node => {
                  const size = node.ownerSVGElement?.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
                  if (size?.length !== 4) return
                  node.setAttribute('data-brace-curve',e.target.value)
                  node.setAttribute('d',brace(size[2],size[3],+e.target.value))
                })} /></label>}
            {parts && parts.length > 1 && <label>实例内路径<select aria-label="实例内路径" style={{minWidth:0}} value={part}
              onChange={e => { setPathIndex(Number(e.target.value)); choose(-1) }}>
              {parts.map((path, i) => <option key={i} value={i}>
                {i + 1} · {path.getAttribute('aria-label') || path.querySelector('title')?.textContent || path.id ||
                  path.getAttribute('fill') || path.getAttribute('stroke') || '路径'}
              </option>)}
            </select></label>}
            {instances && !!vertices.length && <label>路径范围<select aria-label="路径修改范围" value={sharedPath===index?'all':'one'}
              onChange={e => setSharedPath(e.target.value==='all'?index:undefined)}>
              <option value="one">仅此实例</option>
              <option value="all">共用路径</option>
            </select></label>}
            {instances && <small>引用 {symbol}，共 {instances.length} 处。{sharedPath===index?'拖动节点会修改共用路径。':'当前修改只作用于此实例。'}
              {instances.map((item, i) => <button key={i} type="button" onClick={() => select(model!.layers.indexOf(item))}>
                {item.id || '实例 ' + (i + 1)}</button>)}</small>}
            {text && <>
              <label>文字<input ref={textInput} readOnly={!!linked} aria-label="图层文字" value={layer.textContent ?? ''}
                onChange={e => edit(index,node => { node.textContent = e.target.value })} /></label>
              {bindings && <button type="button" title="在图层文字中选中一段可只联动该片段" onClick={() => void run(bindLayer)}>
                {separate ? '建立副本并联动原格' : linked ? '查看原格 · ' + linked : draft === source ? '联动原格' : '应用并联动原格'}</button>}
              {number('字号', 'font-size', 16)}
            </>}
            {layer.localName !== 'image' && <>
              <SvgPaint layer={layer} edit={action => edit(index,action)} />
              <SvgStroke layer={layer} edit={action => edit(index,action)} />
              {number('线宽', 'stroke-width', 1)}
            </>}
            {layer.localName === 'rect' && number('圆角', 'rx', 0)}
            {!!vertices.length && ['line','polyline','polygon'].includes(layer.localName) && <div className="svg-bends">
              <button type="button" onClick={() => { choose(-1); edit(index, node => bend(node)) }}>添加折点</button>
              <button type="button" disabled={corner < 0 || (layer.localName === 'polygon'
                ? vertices.length < 4 : corner === 0 || corner >= vertices.length - 1)}
                onClick={() => { choose(-1); edit(index, node => bend(node, corner)) }}>删除折点</button>
            </div>}
            <details><summary>变换</summary><input aria-label="变换" value={layer.getAttribute('transform') ?? ''}
              onChange={e => edit(index,node => e.target.value ? node.setAttribute('transform',e.target.value) : node.removeAttribute('transform'))} /></details>
          </fieldset>}
        </>}
      </div>
      <aside hidden={!assistant} className="svg-source-assistant">
        <MediaAssistant context={context} suggestions={text && !linked ? ['精简这句文字', '增大字号并提高对比度']
          : ['建议更醒目的配色', '把当前图层向左移动 10 个单位']}/>
      </aside>
    </div>
    <div className="svg-source-bar"><span role={error ? 'alert' : 'status'}>{error || (!model ? '无法解析 SVG，请检查源码。' :
      code ? '预览不执行脚本，不加载外部文件。' : vertices.length ? '自由拖动节点，按住 Shift 拖动可对齐，方向键微调。' :
        '拖动图层可移动位置，按 Alt 选择组内图形。')}</span>
      {onImage && <button type="button" disabled={busy} onClick={onImage}>裁剪与换图</button>}
      {behavior && <button type="button" disabled={busy || !model} onClick={() => void run(() => onApply(measuredDraft(), { type:'behavior' }))}>
        {draft === source ? '整图互动' : '应用并设置整图互动'}</button>}
      <button type="button" disabled={busy || draft === source} onClick={() => { setDraft(source); select(0); report('') }}>还原本次修改</button></div>
  </section>
}
