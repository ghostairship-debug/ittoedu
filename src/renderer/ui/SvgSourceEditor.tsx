import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type Ref } from 'react'
import { decodeSvg, encodeSvg } from '../composition/svgSource'
import { flowImageDimensions } from '../export/imageDimensions'
import { bend, svgVertices, type Vertex } from './svgVertices'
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
  apply?: (node: Element) => void; point?: Vertex }

function paint(node: SVGElement, property: string, value: string) {
  const old = node.style.getPropertyValue(property) || node.getAttribute(property)
  if (node.style.getPropertyValue(property)) node.style.setProperty(property, value, node.style.getPropertyPriority(property))
  else node.setAttribute(property, value)
  // Match the colour of a single-use arrowhead without changing shared marker artwork.
  const marker = /^url\(#([^)]+)\)$/.exec(node.getAttribute('marker-end') ?? '')
  if (property === 'stroke' && old && marker) {
    const doc = node.ownerDocument
    const tip = doc.getElementById(marker[1])?.querySelector(':scope > path:only-child')
    const references = Array.from(doc.querySelectorAll('[marker-end]')).filter(el => el.getAttribute('marker-end') === marker[0])
    if (references.length === 1 && tip?.getAttribute('fill') === old) tip.setAttribute('fill', value)
  }
}

function read(node: SVGElement, name: string) {
  return node.style.getPropertyValue(name) || node.getAttribute(name) || ''
}
function swatch(value: string) {
  if (/^#[\da-f]{6}$/i.test(value)) return value
  if (/^#[\da-f]{3}$/i.test(value)) return '#' + value.slice(1).split('').map(c => c + c).join('')
  return '#218a7c'
}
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
export type SvgAction = { type: 'bind'; id: string; beforeId?: string } | { type: 'behavior' }

export function SvgSourceEditor({ source, onApply, onClose, scope, onImage, bindings, behavior, separate, actionLabel, filename, onDirty, onSave, flushRef, initialPath, resolvePreviewImage }: {
  source: string; onApply(source: string, action?: SvgAction): Promise<void>; onClose(): void
  scope?: ReactNode; onImage?(): void; bindings?: Map<string, string>; behavior?: boolean; separate?: boolean; actionLabel?: string; filename?: string
  onDirty?(dirty: boolean): void; onSave?(): Promise<unknown>
  flushRef?: Ref<{ flush(): Promise<boolean> }>
  initialPath?: number[]
  resolvePreviewImage?(href: string): string | undefined
}) {
  const [draft, setDraft] = useState(source)
  const [index, select] = useState(() => {
    if (!initialPath?.length) return 0
    const initial = parse(source)
    if (!initial) return -1
    let target: Element | undefined = initial.root
    for (const i of initialPath) target = target?.children[i]
    return initial.layers.findIndex(layer => layer === target)
  })
  const [handles, setHandles] = useState<{ x: number; y: number }[]>([])
  const [corner, choose] = useState(-1)
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [code, showCode] = useState(false)
  const [frame, ready] = useState<Document>()
  const [box, setBox] = useState<DOMRect>()
  const preview = useRef<HTMLIFrameElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const move = useRef<Move | undefined>(undefined)
  const rendered = useRef<SVGGraphicsElement[]>([])
  const model = useMemo(() => parse(draft), [draft])
  const ratio = model?.size ? model.size.width / model.size.height : 1
  const layer = model?.layers[index]
  const vertices = useMemo(() => layer ? svgVertices(layer) : [], [layer])
  const text = layer && ['text', 'tspan'].includes(layer.localName) && !layer.childElementCount
  const linked = layer?.id && bindings?.get(layer.id)
  const reference = (el: Element) => el.getAttribute('href') ?? el.getAttribute('xlink:href')
  const symbol = layer?.localName === 'use' && reference(layer)?.startsWith('#') ? reference(layer) : undefined
  const instances = symbol && model?.layers.filter(el => el.localName === 'use' && reference(el) === symbol)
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
    return run(() => onApply(draft))
  } }))
  function refresh() {
    const node = rendered.current[index]
    setBox(node?.getBoundingClientRect())
    const matrix = node?.getScreenCTM?.()
    setHandles(matrix ? svgVertices(node).map(p => new DOMPoint(p.x, p.y).matrixTransform(matrix)) : [])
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
  }, [model, frame, resolvePreviewImage])
  useLayoutEffect(() => {
    refresh()
    const observer = new ResizeObserver(refresh)
    if (preview.current) observer.observe(preview.current)
    return () => observer.disconnect()
  }, [index, model, frame, resolvePreviewImage])

  function update(i: number, action: (node: SVGGraphicsElement) => void) {
    if (!model) return draft
    const doc = model.doc.cloneNode(true) as Document
    const layer = visibleLayers(doc.documentElement)[i]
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
      const inverse = node.getScreenCTM()?.inverse()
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
    const p = new DOMPoint(dx,dy,0,0).matrixTransform(m.inverse)
    const { point } = m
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
    else if (model) {
      const previous = model.layers[m.index]
      for (const key of ['transform', 'd', 'points', 'x1', 'x2', 'y1', 'y2']) {
        const value = previous.getAttribute(key)
        if (value === null) m.node.removeAttribute(key)
        else m.node.setAttribute(key, value)
      }
      refresh()
    }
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
    const id = layer.id || 'reading-' + crypto.randomUUID()
    const next = layer.id ? draft : update(index, node => node.setAttribute('id', id))
    await onApply(next, { type: 'bind', id, ...(!layer.id && { beforeId: draft }) })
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
    if (event.key === 'Escape') { event.preventDefault(); if (!busy) onClose() }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && onSave) {
      event.preventDefault()
      if (!busy) void onSave()
    }
  }}>
    <div className="svg-source-bar"><strong title={filename}>编辑 SVG</strong>{scope ?? <span>只更新当前图片，保留原件</span>}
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
        onClick={() => void run(() => onApply(draft))}>{actionLabel ?? '应用到当前图片'}</button></div>
    <div className="svg-source-main">
      <div className="svg-source-mat">
      <div className="svg-source-stage" style={{aspectRatio:ratio, width:`min(100%, ${ratio * 100}cqh)`}} onPointerDown={start} onPointerMove={drag}
        onPointerUp={event => { drag(event); end(false) }} onLostPointerCapture={() => end(true)}>
        <iframe ref={preview} title="SVG 图形预览" sandbox="allow-same-origin" srcDoc={frameMarkup}
          onLoad={e => ready(e.currentTarget.contentDocument ?? undefined)} />
        {box && <div className="svg-source-box" style={{left:box.x,top:box.y,width:box.width,height:box.height}} />}
        {!code && handles.map((p, i) => <button type="button" key={i} data-vertex={i} disabled={busy}
          aria-label={'图形节点 ' + (i+1)} title="拖动节点，或用方向键微调" aria-pressed={corner === i}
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
            const label = node.id || node.getAttribute('href') || node.getAttribute('xlink:href') || node.querySelector(':scope > title')?.textContent || node.textContent?.trim()
            let depth = 0
            for (let p = node.parentElement; p && p !== model.root; p = p.parentElement) depth++
            return <button type="button" style={{paddingLeft:10+depth*14}} key={i} aria-pressed={index===i}
              onClick={() => { select(i); choose(-1) }}>{kinds[node.localName]} {label || i+1}
              {node.id && bindings?.has(node.id) && ' · ' + bindings.get(node.id)}</button>
          })}</div>
          {layer && <fieldset disabled={busy} className="svg-source-fields">
            <strong>{kinds[layer.localName]}属性</strong>
            {instances && <small>引用 {symbol}，共 {instances.length} 处。当前修改只作用于此实例。
              {instances.map((item, i) => <button key={i} type="button" onClick={() => select(model!.layers.indexOf(item))}>
                {item.id || '实例 ' + (i + 1)}</button>)}</small>}
            {text && <>
              <label>文字<input readOnly={!!linked} aria-label="图层文字" value={layer.textContent ?? ''}
                onChange={e => edit(index,node => { node.textContent = e.target.value })} /></label>
              {bindings && <button type="button" onClick={() => void run(bindLayer)}>
                {separate ? '建立副本并联动原格' : linked ? '查看原格 · ' + linked : draft === source ? '联动原格' : '应用并联动原格'}</button>}
              {number('字号', 'font-size', 16)}
            </>}
            {layer.localName !== 'image' && <>
              {(['fill','stroke'] as const).map(property => {
                if (property === 'fill' && layer.localName === 'line') return null
                const actual = read(layer, property) || (property === 'stroke' ? 'none' : '#000000')
                const label = property === 'fill' ? '填充' : '描边'
                return <div key={property} className="svg-paint">
                  <label>{label}<span className="svg-swatch" data-none={actual === 'none'} title={actual}>
                    <input type="color" aria-label={label} value={swatch(actual)}
                      onChange={e => edit(index, node => paint(node, property, e.target.value))} />
                  </span></label>
                  <button type="button" title={'移除' + label} aria-pressed={actual === 'none'}
                    onClick={() => edit(index, node => paint(node, property, actual === 'none' ? '#218a7c' : 'none'))}>无{label}</button>
                </div>
              })}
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
    </div>
    <div className="svg-source-bar"><span role={error ? 'alert' : 'status'}>{error || (!model ? '无法解析 SVG，请检查源码。' :
      code ? '预览不执行脚本，不加载外部文件。' : vertices.length ? '拖动节点调整形状，方向键微调，按 Shift 加速。' :
        '拖动图层可移动位置，按 Alt 选择组内图形。')}</span>
      {onImage && <button type="button" disabled={busy} onClick={onImage}>裁剪与换图</button>}
      {behavior && <button type="button" disabled={busy || !model} onClick={() => void run(() => onApply(draft, { type:'behavior' }))}>
        {draft === source ? '设置互动' : '应用并设置互动'}</button>}
      <button type="button" disabled={busy || draft === source} onClick={() => { setDraft(source); select(0); report('') }}>还原本次修改</button></div>
  </section>
}
