type Position = { x: number; y: number }
export interface SvgPathPoint extends Position {
  kind: 'node' | 'control'
  anchors: Position[]
  axis?: 'x' | 'y'
  /** Absolute coordinates in the path's own space. Always edits the original d. */
  move(x: number, y: number): string
}

type Operand = { start: number; end: number; value: number }
type Coordinate = { value: number; origin?: number; source?: Operand; relative: Operand[] }
type Node = { x: Coordinate; y: Coordinate }
const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
const position = (node: Node): Position => ({ x: node.x.value, y: node.y.value })

function move(d: string, node: Node, x: number, y: number, axis?: 'x' | 'y'): string {
  const edits: Operand[] = []
  function change({ source, value, origin = 0, relative }: Coordinate, next: number) {
    if (!source || value === next) return
    edits.push({ ...source, value: next - origin })
    // The next relative segment (including m after a close) uses this coordinate
    // as its origin. Keep its explicit controls and endpoint in place.
    for (const arg of relative) edits.push({ ...arg, value: (value + arg.value) - next })
  }
  if (axis !== 'y') change(node.x, x)
  if (axis !== 'x') change(node.y, y)
  let result = '', cursor = 0
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (!Number.isFinite(edit.value)) return d
    result += d.slice(cursor, edit.start)
    // Compact numbers can be separated by just a minus sign or a second dot.
    const text = String(edit.value)
    if (/[\d.]$/.test(result) && /[+.-]/.test(d[edit.start]) && text[0] !== '-') result += ' '
    result += text
    cursor = edit.end
    if (d[cursor] === '.') result += ' '
  }
  return result + d.slice(cursor)
}

/** Read explicit SVG coordinates with source offsets. Keep shorthand commands,
 * implicit repetitions, separators and untouched numeric spelling intact. */
export function svgPathPoints(d: string): SvgPathPoint[] {
  const points: SvgPathPoint[] = []
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/y
  const flag = /[01]/y
  let cursor = 0, command = ''
  const skip = () => { while (cursor < d.length && /[ \t\r\n]/.test(d[cursor])) cursor++ }
  let start: Node = { x: { value: 0, relative: [] }, y: { value: 0, relative: [] } }
  let previous = start
  skip()
  while (cursor < d.length) {
    const implicit = !/[A-Za-z]/.test(d[cursor])
    if (!implicit) command = d[cursor++]
    const op = command.toUpperCase(), size = arity[op]
    if (size === undefined || (!points.length && op !== 'M')) return []
    const args: Operand[] = []
    for (let i = 0; i < size; i++) {
      skip()
      if ((i || implicit) && d[cursor] === ',') { cursor++; skip() }
      const token = op === 'A' && (i === 3 || i === 4) ? flag : number
      token.lastIndex = cursor
      const match = token.exec(d)
      if (!match || !Number.isFinite(+match[0])) return []
      args.push({ start: cursor, end: token.lastIndex, value: +match[0] })
      cursor = token.lastIndex
    }
    skip()
    if (op === 'Z') {
      previous = start
      command = ''
      continue
    }
    const relative = command !== op
    function coordinate(index: number, axis: 'x' | 'y'): Coordinate {
      const source = args[index], base = relative ? previous[axis] : undefined
      base?.relative.push(source)
      return { value: source.value + (base?.value ?? 0), origin: base?.value, source, relative: [] }
    }
    const pair = (index: number): Node => ({ x: coordinate(index, 'x'), y: coordinate(index + 1, 'y') })
    const end = op === 'H' ? { ...previous, x: coordinate(0, 'x') }
      : op === 'V' ? { ...previous, y: coordinate(0, 'y') } : pair(size - 2)
    function add(node: Node, anchors: Node[], axis?: 'x' | 'y') {
      points.push({
        ...position(node), kind: anchors.length ? 'control' : 'node', anchors: anchors.map(position), axis,
        move: (x, y) => move(d, node, x, y, axis),
      })
    }
    if (op === 'Q') add(pair(0), [previous, end])
    if (op === 'C') add(pair(0), [previous])
    if (op === 'C' || op === 'S') add(pair(size - 4), [end])
    add(end, [], op === 'H' ? 'x' : op === 'V' ? 'y' : undefined)
    if (op === 'M') {
      start = end
      command = relative ? 'l' : 'L'
    }
    previous = end
  }
  return points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)) ? points : []
}
