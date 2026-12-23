import { svgPathPoints } from '../svgPathPoints'
import type { Declaration } from './glxMotionCss'
import { frameChanges, type Definition } from './glxMotionKeyframes'
import type { GlxMotionTrack, Replacement } from './glxMotionTypes'

function pathData(text?: string) {
  const d = text && /^path\(\s*(["'])([^"']+)\1\s*\)$/i.exec(text)?.[2]
  return d && svgPathPoints(d).length > 1 ? d : undefined
}

function validPath(d: string) {
  if (!/^[Mm]/.test(d.trim()) || svgPathPoints(d).length < 2 ||
    globalThis.CSS?.supports && !CSS.supports('offset-path', 'path("' + d + '")'))
    throw new Error('请填写由 M 起始、含终点的 SVG 路径。')
}

export function pathEffect(name: string, d: string) {
  validPath(d)
  const path = 'offset-path: path("' + d + '"); offset-anchor: 0px 0px; offset-rotate: 0deg;'
  return '<style>\n.' + name + ' { animation: ' + name + ' 1s ease-in-out forwards; }\n' +
    '@keyframes ' + name + ' { from { ' + path + ' offset-distance: 0%; } to { ' + path + ' offset-distance: 100%; } }\n</style>'
}

// A style-level path drives offset-distance keyframes. A path in keyframes
// is scoped to the effect itself. Keep edits with the existing owner.
export function motionCurve<Result>(source: string, def: Definition, style: Declaration | undefined,
  writeFrames: (edits: Replacement[], scope: 'one' | 'all') => Result,
  writeStyle: (d: string, scope: 'one' | 'all') => Result): GlxMotionTrack<Result>['curve'] {
  const keyed = def.stops.filter(s => s.fields.has('offset-path'))
  if (keyed.length) {
    const d = pathData(keyed[0].values['offset-path'])
    if (!d || keyed.some(s => pathData(s.values['offset-path']) !== d)) return
    const canvas = keyed.every(s => /^0(?:px)?\s+0(?:px)?$/.test(s.values['offset-anchor']) && s.values['offset-rotate'] === '0deg')
    return { d, canvas, write(next, scope = 'one') {
      validPath(next)
      const fields = new Map(keyed.map(s => {
        const span = s.fields.get('offset-path')!.value
        return [span.from, { ...span, value: source.slice(span.from, span.to).replace(d, next) }]
      }))
      return writeFrames([...fields.values()], scope)
    } }
  }
  if (style) {
    const d = pathData(style.parts[0]?.token?.literal)
    if (!d || !def.stops.some(s => s.fields.has('offset-distance'))) return
    return { d, canvas: false, write(next, scope = 'one') { validPath(next); return writeStyle(next, scope) } }
  }
  if (def.stops.some(s => [...s.fields.keys()].some(name =>
    /^(?:offset(?:-.+)?|translate|transform)$/.test(name)))) return
  return { canvas: true, write(d, scope = 'one') {
    validPath(d)
    const path = { 'offset-path': 'path("' + d + '")', 'offset-anchor': '0px 0px', 'offset-rotate': '0deg' }
    const first = def.stops.find(s => s.percent === 0), last = def.stops.find(s => s.percent === 100)
    if (first && last && first.block.from === last.block.from) {
      // Split a combined "from,to" once, instead of making two overlapping
      // selector removals. Keep authored declarations and any middle stop.
      const body = source.slice(first.block.from, first.block.to - 1)
      const shared = first.siblings.map(point => {
        const label = source.slice(point.from, point.to)
        if (point.from !== first.from && point.from !== last.from) return label + ' ' + body + '}'
        const values = { ...path, 'offset-distance': point.from === first.from ? '0%' : '100%' }
        return label + ' ' + body + (/[;{]\s*$/.test(body) ? ' ' : '; ') +
          Object.entries(values).map(([k, v]) => k + ': ' + v + ';').join(' ') + ' }'
      }).join(' ')
      return writeFrames([{ from: first.siblings[0].from, to: first.block.to, value: shared }], scope)
    }
    const edits = [0, 100].flatMap(percent => frameChanges(source, def, {
      percent, at: def.stops.find(s => s.percent === percent)?.percent,
      values: { ...path, 'offset-distance': percent + '%' },
    }))
    return writeFrames(edits, scope)
  } }
}
