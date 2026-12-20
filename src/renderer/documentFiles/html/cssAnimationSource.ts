import { cssLanguage } from '@codemirror/lang-css'
import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'

type Point = { from: number; to: number; percent: number }
type Time = { from: number; to: number; unit: 's' | 'ms' }
type Observation = NonNullable<HtmlElementProbe['animation']>

/** Source coordinates come only from the committed document. The running
 * effect tells us which definition and which declared time to look for. */
export function cssAnimationSource(analysis: HtmlSourceAnalysis, observation: Observation) {
  const { name, offsets, selector, duration } = observation
  const definitions: Point[][] = [], times: (Time | undefined)[] = []
  for (const style of analysis.nodes) {
    if (style.name !== 'style' || !style.contentSpan) continue
    const { from: base, to } = style.contentSpan
    const css = analysis.source.slice(base, to)
    const text = (span: { from: number; to: number }) => css.slice(span.from, span.to)
    cssLanguage.parser.parse(css).iterate({ enter(cursor) {
      if (cursor.name === 'KeyframesStatement') {
        const id = cursor.node.getChild('KeyframeName')
        if (!id || text(id) !== name) return false
        const points: Point[] = []
        definitions.push(points)
        for (const part of cursor.node.getChild('KeyframeList')?.getChildren('KeyframeSelector') ?? []) {
          if (!part.getChild('NumberLiteral') || !text(part).endsWith('%')) continue
          const percent = Number(text(part).slice(0, -1))
          if (percent > 0 && percent < 100 && offsets.some(t => Math.abs(t * 100 - percent) < 0.00001))
            points.push({ from: base + part.from, to: base + part.to, percent })
        }
        return false
      }
      if (!selector || cursor.name !== 'RuleSet') return
      const block = cursor.node.getChild('Block')
      if (!block || css.slice(cursor.from, block.from).trim() !== selector) return false
      for (const decl of block.getChildren('Declaration')) {
        const key = decl.getChild('PropertyName')
        if (!key || !['animation', 'animation-duration'].includes(text(key).toLowerCase())) continue
        // In the shorthand the first time is the duration, the second is delay.
        const literal = decl.getChildren('NumberLiteral').find(n => /m?s$/i.test(text(n)))
        const unit = literal?.getChild('Unit')
        const suffix = unit && text(unit).toLowerCase()
        const unsupported = decl.getChild(',') || decl.getChildren('CallExpression').some(call =>
          !['cubic-bezier', 'steps', 'linear'].includes(text(call.getChild('Callee') ?? call)))
        times.push(!unsupported && literal && unit && (suffix === 'ms' || suffix === 's')
          && Math.abs(parseFloat(text(literal)) * (suffix === 'ms' ? 1 : 1000) - duration) < 0.00001
          ? { from: base + literal.from, to: base + unit.from, unit: suffix } : undefined)
      }
      return false
    } })
  }
  const points = definitions.length === 1 ? definitions[0].sort((a, b) => a.percent - b.percent) : []
  const time = times.length === 1 ? times[0] : undefined
  return { name, selector, time, duration, points }
}

export type CssMotion = ReturnType<typeof cssAnimationSource>

export function editCssAnimation(source: string, motion: CssMotion, seconds: string, positions: number[]) {
  const edits: { from: number; to: number; value: string }[] = []
  const { time, points } = motion
  if (time && Number(seconds) !== motion.duration / 1000) {
    if (!seconds.trim() || !Number.isFinite(Number(seconds) * 1000) || Number(seconds) < 0)
      throw new Error('请填写以秒为单位的非负时长。')
    edits.push({ ...time, value: String(time.unit === 'ms' ? Number(seconds) * 1000 : Number(seconds)) })
  }
  points.forEach((point, i) => {
    const next = positions[i]
    if (next === point.percent) return
    if (!(next > (positions[i - 1] ?? 0) && next < (positions[i + 1] ?? 100)))
      throw new Error('请将关键帧放在相邻两帧之间。')
    edits.push({ ...point, value: next + '%' })
  })
  for (const { from, to, value } of edits.sort((a, b) => b.from - a.from))
    source = source.slice(0, from) + value + source.slice(to)
  return source
}
