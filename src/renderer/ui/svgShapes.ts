export type Point = { x: number; y: number }
export type ShapeName = '矩形'|'圆形'|'三角形'|'菱形'|'括号'|'线段'|'折线'|'箭头'
export const filled = ['矩形','圆形','三角形','菱形'] as const
export const markerPaths = { triangle:'M0 0 L6 3 0 6 1 3Z', open:'M1 1 L5 3 1 5', circle:'M2 3a1 1 0 1 0 2 0a1 1 0 1 0-2 0' }
type Filled = typeof filled[number]

function shape(kind: Filled, x: number, y: number, w: number, h: number) {
  const cx = x+w/2, cy = y+h/2
  switch (kind) {
    case '矩形': return { name:'rect', attrs:{ x,y,width:w,height:h,rx:Math.min(8,w/2,h/2) } }
    case '圆形': return w === h ? { name:'circle', attrs:{ cx,cy,r:w/2 } } : { name:'ellipse', attrs:{ cx,cy,rx:w/2,ry:h/2 } }
    case '三角形': return { name:'polygon', attrs:{ points:`${cx},${y} ${x+w},${y+h} ${x},${y+h}` } }
    case '菱形': return { name:'polygon', attrs:{ points:`${cx},${y} ${x+w},${cy} ${cx},${y+h} ${x},${cy}` } }
  }
}

export function replaceShape(el: SVGGraphicsElement, bounds: DOMRect, kind: Filled) {
  const { name, attrs } = shape(kind, bounds.x, bounds.y, bounds.width, bounds.height)
  const next = el.ownerDocument.createElementNS(el.namespaceURI, name)
  for (const attr of el.attributes) if (!/^(?:x|y|width|height|cx|cy|rx|ry|r|points)$/.test(attr.name))
    next.setAttributeNS(attr.namespaceURI,attr.name,attr.value)
  for (const [key,value] of Object.entries(attrs)) next.setAttribute(key,String(value))
  while (el.firstChild) next.append(el.firstChild)
  el.replaceWith(next)
}

export function brace(w: number, h: number, curvature: number) {
  const left = 4, right = w-4, x = w/2, mid = h/2
  const r = (h-8) * curvature / 400
  return `M${right} 4 Q${x} 4 ${x} ${4+r} L${x} ${mid-r} Q${x} ${mid} ${left} ${mid} Q${x} ${mid} ${x} ${mid+r} L${x} ${h-4-r} Q${x} ${h-4} ${right} ${h-4}`
}

export function svgArtwork(kind: ShapeName, size?: { w:number; h:number; start?:Point; end?:Point }) {
  const w = size?.w ?? (kind === '圆形' ? 132 : kind === '菱形' || kind === '三角形' ? 160 : kind === '括号' ? 56 : 260)
  const h = size?.h ?? (kind === '圆形' ? 132 : kind === '线段' || kind === '箭头' ? 64 : 150)
  const stroke = 'fill="none" stroke="#218a7c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"'
  let drawing: string
  if (kind === '括号') drawing = `<path d="${brace(w,h,50)}" data-brace-curve="50" ${stroke}/>`
  else if (kind === '线段' || kind === '箭头' || kind === '折线') {
    const arrow = kind === '箭头'
    const a = size?.start ?? { x:arrow?8:6, y:kind === '折线' ? h-22 : h/2 }
    const b = size?.end ?? { x:w-(arrow?14:6), y:kind === '折线' ? 22 : h/2 }
    if (kind === '折线') {
      const mid = (a.x+b.x)/2
      drawing = `<polyline points="${a.x},${a.y} ${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}" ${stroke}/>`
    } else {
      const marker = arrow ? '<defs><marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">' +
        '<path d="'+markerPaths.triangle+'" fill="#218a7c"/></marker></defs>' : ''
      drawing = marker + `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" ${arrow?'marker-end="url(#arrow)" ':''}${stroke}/>`
    }
  } else {
    const { name, attrs } = shape(kind,3,3,w-6,h-6)
    drawing = '<'+name+' '+Object.entries(attrs).map(([key,value])=>key+'="'+value+'"').join(' ')+' fill="#218a7c"/>'
  }
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${drawing}</svg>`
  return { w,h,source }
}

/** Use a padded viewport for strokes, so the endpoints, not the block corners, follow the pointer. */
export function drawShape(kind: ShapeName, a: Point, b: Point) {
  const line = kind === '线段' || kind === '箭头' || kind === '折线'
  const margin = line ? 16 : 0
  const x = Math.min(a.x,b.x)-margin, y = Math.min(a.y,b.y)-margin
  const w = Math.max(12,Math.abs(b.x-a.x)+2*margin), h = Math.max(12,Math.abs(b.y-a.y)+2*margin)
  const { source } = svgArtwork(kind, { w,h,start:{ x:a.x-x, y:a.y-y },end:{ x:b.x-x, y:b.y-y } })
  return { source, frame:{ x,y,w,h } }
}
