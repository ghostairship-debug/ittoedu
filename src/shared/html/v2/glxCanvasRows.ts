import type { ProjectData } from '../../../core/v2/guolingProject'
import { referencedSources } from '../pageSources'
import { canvasDrawing, canvasDrawingRow } from '../programCanvasAreas'
import { applyProgramDataEdit, programDataDeclarations } from '../programDataRows'
import { property, scripts, syntax } from '../programRouteSyntax'

type Files = ProjectData['files']
type Address = { file: number; group: number; row: number }
type Rect = { x: number; y: number; w: number; h: number }
type Box = Address & Rect & { matrix: number[] }

// Runs only in the outer editing frame. Track the actual objects painted
// (including after a reorder), without evaluating any handler or getter.
export function canvasRowObserver() {
  const rows = new WeakMap<object, Address>()
  const surfaces = new WeakMap<HTMLCanvasElement, (Rect & { inverse: DOMMatrix; row?: Address; direct: boolean })[] | null>()
  return {
    mark(items: object[], file: number, group: number) {
      for (let row = 0; row < items.length; row++) rows.set(items[row], { file, group, row })
    },
    paint(ctx: CanvasRenderingContext2D, item: object, method: 'fillRect' | 'clearRect' | 'fillText', ...args: unknown[]) {
      const result = Reflect.apply(ctx[method], ctx, args)
      const canvas = ctx.canvas
      try {
        let [x, y, w, h] = args as number[]
        const matrix = ctx.getTransform()
        if (method === 'clearRect' && matrix.isIdentity && x === 0 && y === 0 && w === canvas.width && h === canvas.height) {
          surfaces.delete(canvas)
          return result
        }
        const stack = surfaces.get(canvas)
        if (stack === null) return result
        if (method !== 'clearRect' && (!ctx.globalAlpha ||
          typeof ctx.fillStyle === 'string' && /^rgba\(.*?, 0\)$/.test(ctx.fillStyle))) return result
        if (method === 'fillText') {
          if (typeof args[0] !== 'string') { surfaces.set(canvas, null); return result }
          const metrics = ctx.measureText(args[0])
          x = y - metrics.actualBoundingBoxLeft
          y = w - metrics.actualBoundingBoxAscent
          w = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
          h = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
        }
        if (ctx.globalCompositeOperation !== 'source-over' || ctx.filter !== 'none' || ctx.shadowColor !== 'rgba(0, 0, 0, 0)' ||
          (stack?.length ?? 0) >= 512 || ![x,y,w,h].every(Number.isFinite)) { surfaces.set(canvas, null); return result }
        const row = ctx.globalAlpha === 1 && typeof ctx.fillStyle === 'string' && ctx.fillStyle.startsWith('#') ? rows.get(item) : undefined
        const paints = stack ?? []
        paints.push({ inverse: matrix.inverse(), x: Math.min(x, x+w), y: Math.min(y, y+h), w: Math.abs(w), h: Math.abs(h),
          direct: method === 'fillRect' && w > 0 && h > 0, row })
        if (!stack) surfaces.set(canvas, paints)
      } catch { surfaces.set(canvas, null) }
      return result
    },
    lookup(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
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
      const contains = ({ x, y, w, h, inverse }: typeof stack[number]) => {
        const p = point.matrixTransform(inverse)
        return p.x >= x && p.x < x+w && p.y >= y && p.y < y+h
      }
      // A label may cover its own box. Other foreground paint blocks it.
      const row = stack.findLast(contains)?.row
      if (!row) return
      const boxes = stack.filter(paint => paint.direct && paint.row === row)
      if (boxes.length !== 1 || !contains(boxes[0])) return
      const { x, y, w, h, inverse } = boxes[0]
      const m = new DOMMatrix().translate(left, top).scale(sx, sy).multiply(inverse.inverse()).translate(x, y)
      return { ...row, x, y, w, h, matrix: [m.a, m.b, m.c, m.d, m.e, m.f] }
    },
  }
}

function sources(entry: string, files: Files) {
  const html = files[entry]
  if (typeof html !== 'string' || !/<script\b/i.test(html)) return []
  const linked = referencedSources(html, entry, name => typeof files[name] === 'string' ? files[name] : undefined)
  return [{ path: entry, text: html, kind: 'html' as const }, ...linked.files.filter(f => f.script && /\.[cm]?js$/i.test(f.path))
    .map(f => ({ ...f, kind: 'module' as const }))]
}

// Only instrument a complete, directly observed paint stack. A context
// escaping to other code or an unknown drawing operation loses that proof.
function plan({ text, kind }: ReturnType<typeof sources>[number], file: number) {
  if (!text.includes('fillRect') || !text.includes('getContext') || text.includes('__glxCanvas')) return
  const ast = syntax(scripts(text, kind).inputs), drawing = canvasDrawing(ast)
  if (!drawing) return
  const lists = programDataDeclarations(ast)
  const groups = new Set<number>()
  const edits: { start: number; end: number; text: string }[] = []
  const api = 'globalThis.__glxCanvas'
  const allowed = ['save','restore','translate','rotate','scale','transform','setTransform','resetTransform','getTransform','measureText']
  for (const node of ast.nodes) {
    if (node.type !== 'Identifier' || node === drawing.declaration.id || ast.ref(node) !== drawing.context) continue
    const member = ast.parent(node)
    if (member?.type !== 'MemberExpression' || member.object !== node || member.optional) return
    const method = property(member.property, member.computed), call = ast.parent(member)
    if (!method) return
    if (call?.type === 'AssignmentExpression' && call.left === member && ['fillStyle','font','textAlign','textBaseline','globalAlpha'].includes(method)) continue
    if (call?.type !== 'CallExpression' || call.callee !== member || call.optional) return
    if (allowed.includes(method)) continue
    if (!['fillRect','fillText','clearRect'].includes(method) || !call.arguments.length || ast.parent(call)?.type !== 'ExpressionStatement' ||
      ast.script(call).attribute || ast.bindingAt(call,'globalThis') !== undefined) return
    let item = 'void 0'
    const row = method === 'fillRect' && canvasDrawingRow(ast, call)
    if (row && row.item.type === 'Identifier') {
      const group = lists.findIndex(list => list.binding === row.binding)
      if (group >= 0) { groups.add(group); item = row.item.name }
    }
    const label = call.arguments[0]
    if (method === 'fillText' && label.type === 'MemberExpression' && label.object.type === 'Identifier' && ast.ref(label.object))
      item = label.object.name
    const offset = ast.script(call).offset
    const open = /^\s*\(/.exec(ast.script(call).code.slice(member.end, call.arguments[0].start))
    if (!open) return
    // Preserve the original arguments exactly once for the other source
    // observers. A nested reader may use this file without the outer bridge.
    edits.push({ start: offset + call.start, end: offset + member.end + open[0].length,
      text: 'void (' + api + '?.paint??((c,r,k,...a)=>c[k](...a)))(' + node.name + ',' + item + ',"' + method + '",' })
  }
  if (!groups.size) return
  for (const group of groups) {
    const { nodes, binding } = lists[group]
    const array = ast.parent(nodes[0]), owner = array && ast.parent(array), statement = owner && ast.parent(owner)
    if (array?.type !== 'ArrayExpression' || owner?.type !== 'VariableDeclarator' || owner.id.type !== 'Identifier' ||
      ast.ref(owner.id) !== binding || statement?.type !== 'VariableDeclaration' ||
      !['Program','BlockStatement','ExportNamedDeclaration'].includes(ast.parent(statement)?.type ?? '') ||
      ast.bindingAt(owner,'globalThis') !== undefined) return
    const script = ast.script(statement)
    // Register before any code can reorder the literal array.
    if (statement.declarations.at(-1) !== owner && ast.nodes.some(node => ast.script(node) === script &&
      node.start >= owner.end && node.end <= statement.end && ast.ref(node) === binding)) return
    const end = script.offset + statement.end
    edits.push({ start: end, end, text: ';' + api + '?.mark(' + owner.id.name + ',' + file + ',' + group + ');' })
  }
  return { edits, groups, lists }
}

export function observeCanvasRows(entry: string, files: Files) {
  let adopted: Files | undefined
  for (const [file, source] of sources(entry, files).entries()) {
    const observed = plan(source, file)
    if (!observed) continue
    let code = source.text
    for (const edit of observed.edits.sort((a,b) => b.start - a.start))
      code = code.slice(0, edit.start) + edit.text + code.slice(edit.end)
    adopted ??= { ...files }
    adopted[source.path] = code
  }
  return adopted
}

// The frame supplies only ordinals, never a path or a source range. Rebuild
// the same row mapping from the exact author revision before each edit.
export function canvasRecord(entry: string, files: Files, box: Box) {
  const source = sources(entry, files)[box.file]
  const observed = source && plan(source, box.file)
  if (!observed?.groups.has(box.group)) return
  const { model } = observed.lists[box.group], row = model.rows[box.row]
  if (!row) return
  const axis = (key: 'x' | 'y') => row.offsets?.[key] ?? row.fields.find(f => f.key === key && !f.source && !f.reading && f.value === box[key])
  const x = axis('x'), y = axis('y')
  if (typeof x?.value !== 'number' || typeof y?.value !== 'number') return
  const area = x.area && y.area && x.area.group === y.area.group ? { group: x.area.group,
    x: x.area.origin - x.value, y: y.area.origin - y.value, w: x.area.size, h: y.area.size } : undefined
  return { title: row.title, area, move(dx: number, dy: number, together: boolean) {
    const next = applyProgramDataEdit(source.text, { kind: 'move', group: model.key, id: row.id,
      dx, dy, moveArea: together ? area?.group : undefined }, source.kind)
    if (next) return { path: source.path, source: next }
  } }
}

export function canvasDelta(box: Box, dx: number, dy: number) {
  const [a,b,c,d] = box.matrix, det = a*d-b*c
  if (det) return { dx: Math.round((d*dx-c*dy)/det), dy: Math.round((a*dy-b*dx)/det) }
}
