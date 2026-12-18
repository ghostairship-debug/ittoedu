import type { AnyNode } from 'acorn'
import type { ComponentCompilationInput } from '../../core/components/compilation/types'
import { programDataDeclarations } from '../../shared/html/programDataRows'
import { number, property, scripts, string, syntax } from '../../shared/html/programRouteSyntax'

// Serialized only into the editor's temporary module. Preserve the author's
// actual objects (including after sorting); never infer identity from a value.
function canvasRows(path: string) {
  const rows = new WeakMap<object, { path: string; group: string; id: string }>()
  type Paint = { inverse: DOMMatrix; x: number; y: number; w: number; h: number; row?: ReturnType<typeof rows.get>; movable: boolean }
  const paints: Paint[] = []
  let disabled = false
  let surface: HTMLCanvasElement | undefined
  function hit(event: Pick<MouseEvent, 'offsetX' | 'offsetY'>) {
    if (disabled || !surface || !surface.clientWidth || !surface.clientHeight) return
    const css = getComputedStyle(surface)
    const left = parseFloat(css.paddingLeft), top = parseFloat(css.paddingTop)
    const sx = (surface.clientWidth - left - parseFloat(css.paddingRight)) / surface.width
    const sy = (surface.clientHeight - top - parseFloat(css.paddingBottom)) / surface.height
    const point = new DOMPoint((event.offsetX - left) / sx, (event.offsetY - top) / sy)
    for (let i = paints.length - 1; i >= 0; i--) {
      const paint = paints[i], p = point.matrixTransform(paint.inverse)
      if (!(p.x >= paint.x && p.x < paint.x + paint.w && p.y >= paint.y && p.y < paint.y + paint.h)) continue
      if (!paint.row) return
      // The label can be the frontmost hit. Only expose a handle for a
      // single direct rectangle of that same object under the pointer.
      const boxes = paints.filter(box => box.row === paint.row && box.movable)
      if (boxes.length !== 1) return paint.row
      const { x, y, w, h, inverse } = boxes[0], local = point.matrixTransform(inverse)
      if (!(local.x >= x && local.x < x + w && local.y >= y && local.y < y + h)) return paint.row
      const m = new DOMMatrix().scale(sx, sy).multiply(inverse.inverse()).translate(x, y)
      return { ...paint.row, box: { x, y, w, h, matrix: [m.a, m.b, m.c, m.d, m.e + left + surface.clientLeft, m.f + top + surface.clientTop] } }
    }
  }
  return {
    mark(value: object, group: string, id: string) {
      rows.set(value, { path, group, id })
      return value
    },
    paint(ctx: CanvasRenderingContext2D, item: object, method: 'fillRect' | 'clearRect' | 'fillText', directXY: boolean, ...args: unknown[]) {
      const result = Reflect.apply(ctx[method], ctx, args)
      if (disabled) return result
      try {
        const canvas = ctx.canvas
        if (!surface) {
          surface = canvas
          Object.defineProperty(canvas, Symbol.for('guoling.canvasRowAt'), { value: hit, configurable: true })
        }
        const matrix = ctx.getTransform()
        if (canvas !== surface || ctx.globalCompositeOperation !== 'source-over' || ctx.filter !== 'none' ||
          ctx.shadowColor !== 'rgba(0, 0, 0, 0)') { disabled = true; return result }
        let [x, y, w, h] = args as number[]
        if (method === 'clearRect' && matrix.isIdentity && x === 0 && y === 0 && w === canvas.width && h === canvas.height) {
          paints.length = 0
          return result
        }
        if (method !== 'clearRect' && (!ctx.globalAlpha ||
          typeof ctx.fillStyle === 'string' && /^rgba\(.*?, 0\)$/.test(ctx.fillStyle))) return result
        if (method === 'fillText') {
          if (typeof args[0] !== 'string') { disabled = true; return result }
          const metrics = ctx.measureText(args[0])
          x = y - metrics.actualBoundingBoxLeft
          y = w - metrics.actualBoundingBoxAscent
          w = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
          h = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
        }
        if (paints.length >= 512 || ![x, y, w, h].every(Number.isFinite)) { disabled = true; return result }
        const row = method !== 'clearRect' && ctx.globalAlpha === 1 && typeof ctx.fillStyle === 'string' && ctx.fillStyle.startsWith('#')
          ? rows.get(item) : undefined
        paints.push({ inverse: matrix.inverse(), x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h), row,
          movable: directXY && w > 0 && h > 0 })
      } catch { disabled = true }
      return result
    },
  }
}

/** Limit observation to one directly used 2D context and simple paint calls.
 * Other drawing operations or escaping context references invalidate this
 * interpretation of the visible stack; leave those modules untouched. */
export function canvasRowModule(source: string, path: string) {
  if (!source.includes('fillRect') || !source.includes('getContext') || source.startsWith('#!') ||
    /\b(?:requestAnimationFrame|setInterval|__glxRows)\b/.test(source)) return source
  const ast = syntax(scripts(source, 'module').inputs)
  const contexts = ast.nodes.filter(n => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' &&
    property(n.callee.property, n.callee.computed) === 'getContext' && string(n.arguments[0]) === '2d')
  if (contexts.length !== 1) return source
  const declaration = ast.parent(contexts[0])
  if (declaration?.type !== 'VariableDeclarator' || declaration.id.type !== 'Identifier') return source
  const context = ast.ref(declaration.id)
  if (!context) return source
  const lists = programDataDeclarations(ast)
  const edits: { start: number; end: number; text: string }[] = []
  const used = new Set<typeof lists[number]>()
  const allowed = new Set(['save', 'restore', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'resetTransform', 'getTransform', 'measureText'])
  for (const node of ast.nodes) {
    if (node.type !== 'Identifier' || node === declaration.id || ast.ref(node) !== context) continue
    const member = ast.parent(node)
    if (member?.type !== 'MemberExpression' || member.object !== node || member.optional) return source
    const method = property(member.property, member.computed), call = ast.parent(member)
    if (!method) return source
    if (call?.type === 'AssignmentExpression' && call.left === member && ['fillStyle', 'font', 'textAlign', 'textBaseline', 'globalAlpha'].includes(method)) continue
    if (call?.type !== 'CallExpression' || call.callee !== member || call.optional) return source
    if (allowed.has(method)) continue
    if (!['fillRect', 'fillText', 'clearRect'].includes(method) || !call.arguments.length || member.start !== node.start || call.start !== node.start) return source
    let row = 'void 0'
    let directXY = false
    let loop: AnyNode | undefined = call
    while (loop && loop.type !== 'ForOfStatement') loop = ast.parent(loop)
    if (loop?.left.type === 'VariableDeclaration' && method !== 'clearRect') {
      const item = loop.left.declarations[0].id
      const binding = ast.ref(item)
      const listBinding = ast.ref(loop.right)
      const group = lists.find(list => listBinding === list.binding)
      const field = (arg: AnyNode) => arg.type === 'MemberExpression' && ast.ref(arg.object) === binding
      const direct = method === 'fillText' ? field(call.arguments[0])
        : call.arguments.some(field) && call.arguments.every(arg => field(arg) || number(arg) !== undefined)
      if (group && binding && item.type === 'Identifier' && direct) {
        row = item.name
        directXY = method === 'fillRect' && ['x', 'y'].every((key, i) => {
          const arg = call.arguments[i]
          return arg?.type === 'MemberExpression' && field(arg) && property(arg.property, arg.computed) === key
        })
        used.add(group)
      }
    }
    const open = /^\s*\(/.exec(source.slice(member.end, call.arguments[0].start))
    if (!open) return source
    edits.push({ start: node.start, end: member.end + open[0].length, text: `__glxRows.paint(${node.name},${row},"${method}",${directXY},` })
  }
  if (!used.size) return source
  for (const { model, nodes } of used) nodes.forEach((node, i) => {
    edits.push({ start: node.start, end: node.start, text: '__glxRows.mark(' },
      { start: node.end, end: node.end, text: `,${JSON.stringify(model.key)},${JSON.stringify(model.rows[i].id)})` })
  })
  for (const edit of edits.sort((a, b) => b.start - a.start))
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end)
  return `const __glxRows=(${canvasRows.toString()})(${JSON.stringify(path)});\n` + source
}

export function canvasRowInput(input: ComponentCompilationInput): ComponentCompilationInput {
  if (input.moduleEntries?.length !== 1) return input
  const path = input.moduleEntries[0], source = input.files[path]
  if (!source) return input
  const code = canvasRowModule(source, path)
  return code === source ? input : { ...input, files: { ...input.files, [path]: code } }
}
