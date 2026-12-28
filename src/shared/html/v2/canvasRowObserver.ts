import type { CanvasBox } from './canvasBox'

type Address = Pick<CanvasBox, 'file' | 'group' | 'row'>
type Rect = Pick<CanvasBox, 'x' | 'y' | 'w' | 'h' | 'origin'>
type Paint = Rect & {
  matrix: DOMMatrix; row?: Address; label?: boolean; test?: (x: number, y: number) => boolean
}

// Serialized into the editing frame. Store the paint order and the transform
// that was actually used. Neither lookup nor source discovery runs user code.
export function canvasRowObserver() {
  const rows = new WeakMap<object, Address>()
  const surfaces = new WeakMap<HTMLCanvasElement, Paint[]>()
  const paths = new WeakMap<CanvasRenderingContext2D, { path: Path2D; matrix?: DOMMatrix; shape?: Rect; row?: Address }>()
  let sample: CanvasRenderingContext2D | null | undefined
  const sampler = () => {
    if (!sample) {
      const pixel = document.createElement('canvas')
      pixel.width = pixel.height = 1
      sample = pixel.getContext('2d', { willReadFrequently: true })
    }
    return sample
  }
  const rectangle = (x: number, y: number, w: number, h: number): Rect => ({
    x: Math.min(x, x+w), y: Math.min(y, y+h), w: Math.abs(w), h: Math.abs(h),
    ...(w < 0 || h < 0 ? { origin: [x,y] } : {}),
  })
  const same = (a: DOMMatrix, b: DOMMatrix) =>
    a.a === b.a && a.b === b.b && a.c === b.c && a.d === b.d && a.e === b.e && a.f === b.f
  const belongsTo = (address: Address, candidate?: Address) =>
    candidate?.file === address.file && candidate.group === address.group && candidate.row === address.row

  function observe(ctx: CanvasRenderingContext2D, row: Address | undefined, method: string, args: number[]) {
    const canvas = ctx.canvas
    let [x, y, w, h] = args
    if (method === 'beginPath') { paths.set(ctx, { path: new Path2D() }); return }
    const matrix = ctx.getTransform()
    // Solid fillRect is also commonly used to start the next animation
    // frame. Forget old placements only when this covers the whole backing
    // store, including HiDPI canvases drawn in CSS coordinates.
    if ((method === 'clearRect' || method === 'fillRect' && ctx.globalAlpha === 1 && ctx.globalCompositeOperation === 'source-over'
      && ctx.filter === 'none' && typeof ctx.fillStyle === 'string' && ctx.fillStyle.startsWith('#')) &&
      !matrix.b && !matrix.c && x*matrix.a+matrix.e <= 0 && y*matrix.d+matrix.f <= 0 &&
      (x+w)*matrix.a+matrix.e >= canvas.width && (y+h)*matrix.d+matrix.f >= canvas.height) {
      surfaces.delete(canvas)
      return
    }
    if (['arc','ellipse','rect','roundRect','moveTo','lineTo','bezierCurveTo','quadraticCurveTo','arcTo','closePath'].includes(method)) {
      let path = paths.get(ctx)
      if (!path) paths.set(ctx, path = { path: new Path2D() })
      if (args.some(a => typeof a !== 'number' && typeof a !== 'boolean') || path.matrix && !same(path.matrix, matrix)) {
        paths.delete(ctx)
        return
      }
      Reflect.apply(path.path[method as 'arc'], path.path, args)
      if (method === 'closePath') return
      // Static adjacent segments share a source address. Other composite
      // paths still mask the exact ink in front of objects below them.
      if (!path.matrix) {
        path.matrix = matrix
        path.row = row
        if (method === 'moveTo' && row) path.shape = { x, y, w:0, h:0 }
        if (method === 'rect' || method === 'roundRect') path.shape = rectangle(x, y, w, h)
        if (method === 'arc' || method === 'ellipse') {
          const r = method === 'arc' ? w : h
          const angle = method === 'arc' ? 0 : args[4]
          const rx = Math.hypot(w * Math.cos(angle), r * Math.sin(angle))
          const ry = Math.hypot(w * Math.sin(angle), r * Math.cos(angle))
          path.shape = { x:x-rx, y:y-ry, w:rx*2, h:ry*2, origin:[x,y] }
        }
      } else if (path.shape && row && belongsTo(row, path.row) &&
        (method === 'lineTo' || method === 'quadraticCurveTo' || method === 'bezierCurveTo')) {
        for (let i=0; i<args.length; i+=2) {
          const r: Rect = path.shape
          const left = Math.min(args[i],r.x), top = Math.min(args[i+1],r.y)
          path.shape = { x:left, y:top, w:Math.max(args[i],r.x+r.w)-left, h:Math.max(args[i+1],r.y+r.h)-top }
        }
      } else path.shape = undefined
      return
    }
    const stroke = method.startsWith('stroke')
    const color = stroke ? ctx.strokeStyle : ctx.fillStyle
    if (method !== 'clearRect' && (!ctx.globalAlpha || method !== 'drawImage' &&
      typeof color === 'string' && /^rgba\(.*?, 0\)$/.test(color))) return
    if (ctx.globalCompositeOperation !== 'source-over' || ctx.filter !== 'none' || ctx.shadowColor !== 'rgba(0, 0, 0, 0)') {
      surfaces.delete(canvas)
      return
    }
    let rect: Rect, test: Paint['test']
    if (method === 'fill' || method === 'stroke' || method === 'strokeRect') {
      const path = paths.get(ctx)
      let ink: Path2D
      if (method === 'strokeRect') {
        ink = new Path2D()
        ink.rect(x,y,w,h)
        rect = rectangle(x,y,w,h)
      } else {
        if (!path || path.matrix && !same(path.matrix, matrix) || args[0] && typeof args[0] !== 'string') {
          surfaces.delete(canvas)
          return
        }
        ink = new Path2D(path.path)
        rect = path.shape ?? { x:0, y:0, w:0, h:0 }
        row = path.shape && path.row
      }
      const rule = String(args[0]) === 'evenodd' ? 'evenodd' : 'nonzero'
      const width = ctx.lineWidth, cap = ctx.lineCap, join = ctx.lineJoin
      if (stroke && (!rect.w || !rect.h)) rect = rectangle(rect.x-width/2, rect.y-width/2, rect.w+width, rect.h+width)
      test = (px, py) => {
        const c = sampler()
        if (!c) return true
        if (!stroke) return c.isPointInPath(ink, px, py, rule)
        c.lineWidth = width; c.lineCap = cap; c.lineJoin = join
        return c.isPointInStroke(ink, px, py)
      }
    } else if (method === 'drawImage') {
      const source = args[0] as unknown as HTMLImageElement
      const iw = source.naturalWidth ?? source.width, ih = source.naturalHeight ?? source.height
      const crop = args.length === 9 ? rectangle(args[1],args[2],args[3],args[4]) : rectangle(0,0,iw,ih)
      const start = args.length === 9 ? 5 : 1
      rect = rectangle(args[start], args[start+1], args[start+2] ?? iw, args[start+3] ?? ih)
      test = (px, py) => {
        if (px < rect.x || py < rect.y || px >= rect.x+rect.w || py >= rect.y+rect.h) return false
        const c = sampler()
        if (!c) return true
        try {
          c.clearRect(0,0,1,1)
          c.drawImage(source, Math.floor(crop.x + (px-rect.x)/rect.w*crop.w),
            Math.floor(crop.y + (py-rect.y)/rect.h*crop.h), 1,1,0,0,1,1)
          return c.getImageData(0,0,1,1).data[3] !== 0
        } catch { sample = undefined; return true }
      }
    } else if (method === 'fillText' || method === 'strokeText') {
      if (typeof args[0] !== 'string' && typeof args[0] !== 'number') { surfaces.delete(canvas); return }
      const m = ctx.measureText(String(args[0]))
      rect = { x:y-m.actualBoundingBoxLeft, y:w-m.actualBoundingBoxAscent, origin:[y,w],
        w:m.actualBoundingBoxLeft + m.actualBoundingBoxRight, h:m.actualBoundingBoxAscent + m.actualBoundingBoxDescent }
    } else rect = rectangle(x,y,w,h)
    let stack = surfaces.get(canvas)
    if (!stack) surfaces.set(canvas, stack = [])
    if (![rect.x,rect.y,rect.w,rect.h].every(Number.isFinite)) { stack.length = 0; return }
    if (stack.length >= 512) stack.splice(0, 256)
    stack.push({ ...rect, matrix, row, test, label: method.endsWith('Text') })
  }

  return {
    mark(items: object[], file: number, group: number) {
      for (let row = 0; row < items.length; row++) rows.set(items[row], { file, group, row })
    },
    paint(ctx: CanvasRenderingContext2D, item: object, method: keyof CanvasRenderingContext2D, direct: Address | undefined, ...args: number[]) {
      const result = Reflect.apply(ctx[method] as Function, ctx, args)
      try { observe(ctx, direct ?? rows.get(item), method, args) }
      catch { surfaces.delete(ctx.canvas); paths.delete(ctx) }
      return result
    },
    lookup(canvas: HTMLCanvasElement, clientX: number, clientY: number): CanvasBox | undefined {
      const stack = surfaces.get(canvas)
      if (!stack?.length || !canvas.offsetWidth || !canvas.offsetHeight) return
      const css = getComputedStyle(canvas), bounds = canvas.getBoundingClientRect()
      if (css.objectFit !== 'fill') return
      for (let el: HTMLElement | null = canvas; el; el = el.parentElement) {
        const style = getComputedStyle(el), m = new DOMMatrix(style.transform === 'none' ? undefined : style.transform)
        if (!m.is2D || m.b || m.c || m.a <= 0 || m.d <= 0 || style.rotate !== 'none' || style.scale.includes('-')) return
      }
      const zoomX = bounds.width / canvas.offsetWidth, zoomY = bounds.height / canvas.offsetHeight
      const left = bounds.left + (canvas.clientLeft + parseFloat(css.paddingLeft)) * zoomX
      const top = bounds.top + (canvas.clientTop + parseFloat(css.paddingTop)) * zoomY
      const sx = (canvas.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)) * zoomX / canvas.width
      const sy = (canvas.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) * zoomY / canvas.height
      const point = new DOMPoint((clientX-left)/sx, (clientY-top)/sy)
      if (!(point.x >= 0 && point.x < canvas.width && point.y >= 0 && point.y < canvas.height)) return
      const contains = ({ x, y, w, h, matrix, test }: Paint) => {
        const p = point.matrixTransform(matrix.inverse())
        return test ? test(p.x,p.y) : p.x >= x && p.x < x+w && p.y >= y && p.y < y+h
      }
      // A caption drawn over its own object shares the row. Repeated
      // placements of a single instruction have no per-instance position.
      const hit = stack.findLast(contains), row = hit?.row
      if (!hit || !row) return
      const owners = stack.filter(p => belongsTo(row, p.row))
      const boxes = owners.filter(p => !p.label)
      const box = boxes[0] ?? hit
      if ((!boxes.length && owners.length !== 1) || !contains(box) ||
        boxes.some(p => !same(p.matrix, box.matrix) || p.x !== box.x || p.y !== box.y || p.w !== box.w || p.h !== box.h)) return
      const { x, y, w, h, origin, matrix } = box
      if (!w || !h) return
      const m = new DOMMatrix().translate(left, top).scale(sx, sy).multiply(matrix).translate(x, y)
      return { ...row, x, y, w, h, origin, matrix: [m.a, m.b, m.c, m.d, m.e, m.f] }
    },
  }
}
