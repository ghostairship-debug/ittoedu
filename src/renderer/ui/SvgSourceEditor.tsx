import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { decodeSvg, encodeSvg } from '../composition/svgSource'
import { flowImageDimensions } from '../export/imageDimensions'
import './svgSourceEditor.css'

const ns = 'http://www.w3.org/2000/svg'
const kinds: Record<string, string> = { g:'组', use:'实例', path:'路径', text:'文字', image:'图片', rect:'矩形',
  circle:'圆', ellipse:'椭圆', line:'线', polyline:'折线', polygon:'多边形' }
const frameMarkup = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'">
<style>body,html{margin:0;width:100%;height:100%;overflow:hidden}</style><body></body>`

function visibleLayers(root: Element) {
  return Array.from(root.querySelectorAll<SVGGraphicsElement>(Object.keys(kinds).join(','))).filter(node =>
    node.namespaceURI === ns && !node.closest('defs, symbol, clipPath, mask, pattern, marker, foreignObject'))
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
type Move = { node: SVGGraphicsElement; index: number; x: number; y: number; inverse: DOMMatrix; original: string; value?: string }

export function SvgSourceEditor({ source, onApply, onClose }: {
  source: string; onApply(source: string): Promise<void>; onClose(): void
}) {
  const [draft, setDraft] = useState(source)
  const [index, select] = useState(-1)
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
  useLayoutEffect(() => {
    if (!frame) return
    rendered.current = []
    frame.body.replaceChildren()
    if (!model) return
    const root = frame.importNode(model.root, true) as unknown as SVGSVGElement
    frame.body.append(root)
    if (!root.hasAttribute('viewBox')) {
      const w = model.size?.width ?? root.width.baseVal.value, h = model.size?.height ?? root.height.baseVal.value
      if (w && h) root.setAttribute('viewBox', `0 0 ${w} ${h}`)
    }
    root.style.setProperty('width','100%','important')
    root.style.setProperty('height','100%','important')
    rendered.current = visibleLayers(root)
  }, [model, frame])
  useLayoutEffect(() => {
    const refresh = () => setBox(rendered.current[index]?.getBoundingClientRect())
    refresh()
    const observer = new ResizeObserver(refresh)
    if (preview.current) observer.observe(preview.current)
    return () => observer.disconnect()
  }, [index, model, frame])

  function edit(i: number, action: (node: Element) => void) {
    if (!model) return
    const node = model.layers[i]
    const next = node.cloneNode(true) as Element
    action(next)
    node.replaceWith(next)
    setDraft(serialize(model.doc))
    next.replaceWith(node)
    report('')
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !frame || busy) return
    const bounds = e.currentTarget.getBoundingClientRect()
    let hit = frame.elementFromPoint(e.clientX - bounds.left, e.clientY - bounds.top)
    const nodes = rendered.current
    while (hit && !nodes.includes(hit as SVGGraphicsElement)) hit = hit.parentElement
    if (!hit) { select(-1); return }
    const i = nodes[index]?.contains(hit) && !e.altKey ? index : nodes.indexOf(hit as SVGGraphicsElement)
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
    if (!m.value && Math.hypot(dx,dy) < 2) return
    const p = new DOMPoint(dx,dy,0,0).matrixTransform(m.inverse)
    m.value = `translate(${+p.x.toFixed(4)} ${+p.y.toFixed(4)}) ${m.original}`.trim()
    m.node.setAttribute('transform',m.value)
    setBox(m.node.getBoundingClientRect())
  }
  function end(cancel: boolean) {
    const m = move.current
    move.current = undefined
    if (!m?.value) return
    if (!cancel) edit(m.index, node => node.setAttribute('transform',m.value!))
    else {
      if (m.original) m.node.setAttribute('transform',m.original)
      else m.node.removeAttribute('transform')
      setBox(m.node.getBoundingClientRect())
    }
  }
  async function run(action: () => Promise<unknown>) {
    try { wait(true); report(''); await action() }
    catch (reason) { report(reason instanceof Error ? reason.message : String(reason)) }
    finally { wait(false) }
  }
  async function readSvg(input: File) {
    const next = decodeSvg(new Uint8Array(await input.arrayBuffer()))
    if (!parse(next)) throw new Error('文件无法解析为 SVG，已保留当前草稿。')
    if (draft !== source && !window.confirm('用所选文件替换当前 SVG 草稿？尚未应用的改动将丢失。')) return
    select(-1)
    setDraft(next)
  }
  return <section className="svg-source">
    <div className="svg-source-bar"><strong>编辑 SVG</strong><span>只更新当前图片，保留原件</span>
      <button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" disabled={busy || !model} onClick={() => void run(() => window.desktopAPI.exportBinary({
        suggestedName:'图形.svg',extension:'svg',bytes:encodeSvg(draft) }))}>取出 SVG</button>
      <input ref={file} type="file" hidden accept=".svg,image/svg+xml" onChange={event => {
        const input = event.target.files?.[0]
        event.target.value = ''
        if (input) void run(() => readSvg(input))
      }} />
      <button type="button" disabled={busy} onClick={() => file.current?.click()}>载入 SVG</button>
      <button type="button" className="primary-button" disabled={busy || !model || source === draft}
        onClick={() => void run(() => onApply(draft))}>应用到当前图片</button></div>
    <div className="svg-source-main">
      <div className="svg-source-mat">
      <div className="svg-source-stage" style={{aspectRatio:ratio, width:`min(100%, ${ratio * 100}cqh)`}} onPointerDown={start} onPointerMove={drag}
        onPointerUp={() => end(false)} onLostPointerCapture={() => end(true)}>
        <iframe ref={preview} title="SVG 图形预览" sandbox="allow-same-origin" srcDoc={frameMarkup}
          onLoad={e => ready(e.currentTarget.contentDocument ?? undefined)} />
        {box && <div className="svg-source-box" style={{left:box.x,top:box.y,width:box.width,height:box.height}} />}
      </div>
      </div>
      <div className="svg-source-side">
        <div className="svg-source-bar"><strong>{code ? 'SVG 源码' : '图层'}</strong>
          <button type="button" onClick={() => showCode(!code)}>{code ? '返回图层' : '编辑源码'}</button></div>
        {code ? <textarea aria-label="SVG 源码" disabled={busy} value={draft} spellCheck={false}
          onChange={e => { setDraft(e.target.value); select(-1); report('') }} /> : <>
          <div className="svg-source-list">{model?.layers.map((node,i) => {
            const label = node.id || node.getAttribute('href') || node.getAttribute('xlink:href') || node.querySelector(':scope > title')?.textContent || node.textContent?.trim()
            let depth = 0
            for (let p = node.parentElement; p && p !== model.root; p = p.parentElement) depth++
            return <button type="button" style={{paddingLeft:10+depth*14}} key={i} aria-pressed={index===i}
              onClick={() => select(i)}>{kinds[node.localName]} {label || i+1}</button>
          })}</div>
          {layer?.localName === 'text' && !layer.childElementCount && <label>文字<input disabled={busy} value={layer.textContent ?? ''}
            onChange={e => edit(index,node => { node.textContent = e.target.value })} /></label>}
          {layer && <label>变换<input value={layer.getAttribute('transform') ?? ''} disabled={busy}
            onChange={e => edit(index,node => e.target.value ? node.setAttribute('transform',e.target.value) : node.removeAttribute('transform'))} /></label>}
          <span>拖动图形可移动单层。先选组再拖动可整体移动，按住 Alt 可选组内图形。</span>
        </>}
      </div>
    </div>
    <div className="svg-source-bar"><span role="status">{error || (!model ? '无法解析 SVG，请检查源码。' : '预览不执行脚本，不加载外部文件。')}</span>
      <button type="button" disabled={busy || draft === source} onClick={() => { setDraft(source); select(-1); report('') }}>还原本次修改</button></div>
  </section>
}
