import type { ProjectData } from '../../../core/v2/guolingProject'
import type { AnyNode } from 'acorn'
import { linkedEditorScripts } from '../pageSources'
import { canvasContext, canvasDrawingRow, canvasOrigin } from '../programCanvasAreas'
import { applyProgramDataEdit, programDataDeclarations } from '../programDataRows'
import { number, property, scripts, syntax } from '../programRouteSyntax'
import type { CanvasBox } from './canvasBox'

export type { CanvasBox } from './canvasBox'
export { canvasRowObserver } from './canvasRowObserver'

type Files = ProjectData['files']
type Coordinate = { start: number; end: number; value: number; subtract: boolean }

function sources(entry: string, files: Files) {
  const html = files[entry]
  if (typeof html !== 'string' || !/<script\b/i.test(html)) return []
  return [{ path: entry, text: html, kind: 'html' as const }, ...linkedEditorScripts(entry, html, files)
    .map(f => ({ ...f, kind: 'module' as const }))]
}

// Only instrument a complete, directly observed paint stack. A context
// escaping to other code or an unknown drawing operation loses that proof.
function plan({ text, kind }: ReturnType<typeof sources>[number], file: number) {
  if (!text.includes('getContext') || text.includes('__glxCanvas')) return
  const { inputs, opaque } = scripts(text, kind, undefined, 'writers')
  if (opaque.length) return
  const ast = syntax(inputs), drawing = canvasContext(ast)
  if (!drawing) return
  const lists = programDataDeclarations(ast)
  const groups = new Set<number>()
  const calls: { method: string; points: Coordinate[] }[] = []
  let polyline: { next?: AnyNode; row: number } | undefined
  const edits: { start: number; end: number; text: string }[] = []
  const api = 'globalThis.__glxCanvas'
  const allowed = ['save','restore','translate','rotate','scale','transform','setTransform','resetTransform','getTransform','measureText',
    'createLinearGradient','createRadialGradient','createConicGradient','createPattern','getImageData','isPointInPath','isPointInStroke']
  const paints = ['fillRect','strokeRect','clearRect','fillText','strokeText','drawImage','beginPath','closePath','arc','ellipse',
    'rect','roundRect','moveTo','lineTo','bezierCurveTo','quadraticCurveTo','arcTo','fill','stroke']
  for (const node of ast.nodes) {
    if (node.type !== 'Identifier' || node === drawing.declaration.id || ast.ref(node) !== drawing.context) continue
    const member = ast.parent(node)
    if (member?.type !== 'MemberExpression' || member.object !== node || member.optional) return
    const method = property(member.property, member.computed), call = ast.parent(member)
    if (!method) return
    if (['fillStyle','strokeStyle','lineWidth','lineJoin','lineCap','miterLimit','font','textAlign','textBaseline',
      'globalAlpha','globalCompositeOperation','filter','shadowBlur','shadowColor','shadowOffsetX','shadowOffsetY','imageSmoothingEnabled'].includes(method)) continue
    if (method === 'canvas' && call?.type === 'MemberExpression' && ['width','height'].includes(property(call.property,call.computed) ?? '')) continue
    if (call?.type !== 'CallExpression' || call.callee !== member || call.optional) return
    if (allowed.includes(method)) continue
    if (!paints.includes(method) || call.arguments.some(arg => arg.type === 'SpreadElement') ||
      ast.script(call).attribute || ast.bindingAt(call,'globalThis') !== undefined) return
    let item = 'void 0', direct = 'void 0'
    const row = canvasDrawingRow(ast, call)
    const { offset, code } = ast.script(call)
    const label = call.arguments[0]
    if (row && row.item.type === 'Identifier') {
      const group = lists.findIndex(list => list.binding === row.binding)
      if (group >= 0) { groups.add(group); item = row.item.name }
    } else if (method.endsWith('Text') && label?.type === 'MemberExpression' && label.object.type === 'Identifier' &&
      ast.ref(label.object) && call.arguments.slice(1,3).some(arg => arg.type === 'BinaryExpression' &&
        arg.left.type === 'MemberExpression' && ast.ref(arg.left.object) === ast.ref(label.object))) {
      // pin.x + 70 here is the label's inset, not a second movable origin.
      item = label.object.name
    } else {
      // An immediate coordinate belongs to this call site, not a data
      // declaration. Keep the original animation, radius and image crop.
      const segment = ['moveTo','lineTo','quadraticCurveTo','bezierCurveTo'].includes(method)
      const index = segment ? 0 : canvasOrigin(call)
      const coordinate = (i: number) => {
        const arg = call.arguments[i]
        // Only shift an additive constant. A factor in time * speed must
        // continue to describe velocity, not the new screen position.
        const sum = arg?.type === 'BinaryExpression' && (arg.operator === '+' || arg.operator === '-') ? arg : undefined
        const base = sum ? number(sum.left) !== undefined ? sum.left : sum.right : arg
        const value = number(base)
        if (value !== undefined && Number.isFinite(value)) return {
          start:offset+base.start, end:offset+base.end, value, subtract:sum?.operator === '-' && base === sum.right,
        }
      }
      if (index !== undefined) {
        const size = method === 'bezierCurveTo' ? 6 : method === 'quadraticCurveTo' ? 4 : 2
        const points = Array.from({ length:size }, (_,i) => coordinate(index+i))
        if (points.every(p => p !== undefined)) {
          let row = calls.length
          if (segment) {
            // Join only adjacent commands in a single block. A branch or
            // loop can contribute different vertices on each execution.
            const statement = ast.parent(call), block = statement && ast.parent(statement)
            if (statement?.type === 'ExpressionStatement' && (block?.type === 'BlockStatement' || block?.type === 'Program') &&
              (method === 'moveTo' || polyline?.next === statement)) {
              if (method !== 'moveTo') row = polyline!.row
              polyline = { next:block.body[block.body.indexOf(statement)+1], row }
            } else row = -1
          }
          if (row >= 0) {
            direct = JSON.stringify({ file, group:lists.length, row })
            if (row === calls.length) calls.push({ method, points })
            else calls[row].points.push(...points)
          }
        }
      }
    }
    const open = /^\s*\(/.exec(code.slice(member.end, call.end))
    if (!open) return
    // Preserve the original arguments exactly once for the other source
    // observers. A nested reader may use this file without the outer bridge.
    edits.push({ start: offset + call.start, end: offset + member.end + open[0].length,
      text: 'void (' + api + '?.paint??((c,r,k,d,...a)=>c[k](...a)))(' + node.name + ',' + item + ',"' + method + '",' + direct + ',' })
  }
  if (!groups.size && !calls.length) return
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
  return { edits, groups, lists, calls }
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
export function canvasRecord(entry: string, files: Files, box: CanvasBox) {
  const source = sources(entry, files)[box.file]
  const observed = source && plan(source, box.file)
  if (!observed) return
  if (box.group === observed.lists.length) {
    const call = observed.calls[box.row]
    if (!call) return
    const { points, method } = call
    const title = method === 'drawImage' ? '图片' : method === 'arc' ? '圆弧' : method === 'ellipse' ? '椭圆'
      : method === 'moveTo' ? '路径' : method.endsWith('Text') ? '画布文字' : '矩形'
    return { title, area:undefined, move(dx: number, dy: number, _together: boolean) {
      let text = source.text
      for (let i = points.length-1; i >= 0; i--) {
        const arg = points[i], delta = i % 2 ? dy : dx
        const value = arg.value + (arg.subtract ? -delta : delta)
        if (!Number.isFinite(value)) return
        // Never turn "t-10" into "t--5" when crossing the origin.
        const numberText = value < 0 && text[arg.start-1] === '-' ? '(' + value + ')' : String(value)
        if (delta) text = text.slice(0,arg.start) + numberText + text.slice(arg.end)
      }
      return { path:source.path, source:text }
    } }
  }
  if (!observed.groups.has(box.group)) return
  const { model } = observed.lists[box.group], row = model.rows[box.row]
  if (!row) return
  const [ox, oy] = box.origin ?? [box.x, box.y]
  const axis = (key: 'x' | 'y') => row.offsets?.[key] ?? row.fields.find(f => f.key === key && !f.source && !f.reading && f.value === (key === 'x' ? ox : oy))
  const x = axis('x'), y = axis('y')
  if (typeof x?.value !== 'number' || typeof y?.value !== 'number') return
  const area = x.area && y.area && x.area.group === y.area.group ? { group: x.area.group,
    x: x.area.origin - x.value + ox - box.x, y: y.area.origin - y.value + oy - box.y, w: x.area.size, h: y.area.size } : undefined
  return { title: row.title, area, move(dx: number, dy: number, together: boolean) {
    const next = applyProgramDataEdit(source.text, { kind: 'move', group: model.key, id: row.id,
      dx, dy, moveArea: together ? area?.group : undefined }, source.kind)
    if (next) return { path: source.path, source: next }
  } }
}

export function canvasDelta(box: CanvasBox, dx: number, dy: number) {
  const [a,b,c,d] = box.matrix, det = a*d-b*c
  if (det) return { dx: Math.round((d*dx-c*dy)/det), dy: Math.round((a*dy-b*dx)/det) }
}
