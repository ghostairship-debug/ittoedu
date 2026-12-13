import type PptxGenJS from 'pptxgenjs'
import type { OfficeRequest } from '../../../shared/workbench/officeFiles'
import type { colors } from './pptxComposition'
import { emWidth, measure } from './pptxMeasure'

type Table = NonNullable<OfficeRequest<'pptx', 'create'>['slides'][number]['table']>
type PositionedTable = Table & { x: number; y: number; w: number; h: number }

// A single DrawingML table owns the text and the rules. All dimensions stay
// in points until addTable, whose column widths and row heights use inches.
export function addPptxTable(slide: PptxGenJS.Slide, table: PositionedTable, palette: ReturnType<typeof colors>) {
  const { x, y, w, h, rows, emphasis = [], columnWeights } = table
  const { ink, background, accent, fontFace } = palette
  const tint = (amount: number) => [0, 2, 4].map(i => {
    const channel = (hex: string) => parseInt(hex.slice(i, i + 2), 16)
    return Math.round(channel(ink) * amount + channel(background) * (1 - amount)).toString(16).padStart(2, '0')
  }).join('').toUpperCase()
  const muted = tint(.8), faint = tint(.29)
  const none: PptxGenJS.BorderProps = { type: 'none' }
  function rule(edge: number): PptxGenJS.BorderProps {
    if (edge === 0 || edge === rows.length) return { color: ink, pt: 2.3 }
    return edge === 1 ? { color: ink, pt: 1.6 } : { color: faint, pt: 1 }
  }

  const columns = Math.max(...rows.map(row => row.length))
  const weights = Array.from({ length: columns }, (_, i) => columnWeights?.[i] ?? 1)
  const longest = (text: string) => Math.max(...text.split(/\r?\n/).map(emWidth))
  if (!columnWeights && columns > 1) {
    // Keep peers at equal widths. A shorter row label can yield a little
    // space to the comparisons so a value and its unit stay together.
    const labels = Math.max(...rows.map(row => longest(row[0])))
    const values = Math.max(1, ...rows.flatMap(row => row.slice(1).map(longest)))
    weights[0] = Math.min(1.2, Math.max(.8, labels * .9 / values))
  }
  const total = weights.reduce((a, b) => a + b)
  const widths = weights.map(weight => w * weight / total)
  const lines = rows.map(row => Math.max(...row.map(text => text.split(/\r?\n/).length)))
  const heights = lines.map((count, row) => (row ? 1 : .9) + (count - 1) * .55)
  const unit = h / heights.reduce((a, b) => a + b)
  const base = Math.max(1, Math.min(26, Math.round(unit * .35)))
  const label = Math.max(1, Math.round(base * .9))
  const cells = rows.map((row, r) => {
    const data = widths.map((_, c) => row[c] ?? '')
    const height = unit * heights[r]
    const highlighted = emphasis.includes(r)
    const max = highlighted ? Math.round(base * 1.26) : r ? base : label
    // Align compared values to the same size even when their lengths differ.
    const fits = data.map((text, c) => {
      const limit = c || columns === 1 ? max : label
      const single = Math.min(limit, Math.floor((widths[c] - 6) / (1.04 * Math.max(1, longest(text)))))
      if (single >= Math.min(18, limit) && single * 1.45 * lines[r] <= height - 4) return single
      return measure(text, widths[c] - 6, height - 4, limit).size
    })
    const valueSize = Math.min(max, ...fits.slice(columns === 1 ? 0 : 1))
    return data.map((text, c): PptxGenJS.TableCell => {
      const parts = text.split(/\r?\n/)
      const options: PptxGenJS.TableCellProps = {
        align: c ? 'center' : 'left', valign: 'middle',
        border: [rule(r), none, rule(r + 1), none],
      }
      return { options, text: parts.map((part, i) => {
        const last = i === parts.length - 1
        const focus = highlighted && last && (c > 0 || columns === 1)
        return { text: part, options: {
          breakLine: !last, fontFace, bold: !r || !!c || focus,
          fontSize: c === 0 && columns > 1 ? fits[c] : focus ? valueSize : Math.min(base, valueSize),
          color: focus ? accent : r && c ? ink : muted,
        } }
      }) }
    })
  })
  slide.addTable(cells, {
    objectName: 'evidence-table', autoPage: false, margin: 0, fill: { color: background },
    x: x / 72, y: y / 72, w: w / 72, h: h / 72,
    colW: widths.map(width => width / 72), rowH: heights.map(weight => weight * unit / 72),
  })
}
