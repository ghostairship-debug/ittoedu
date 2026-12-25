import type { OfficeRequest } from '../../../shared/workbench/officeFiles'

type Create = OfficeRequest<'docx', 'create'>
type TableBlock = Extract<Create['blocks'][number], { type: 'table' }>
type ParagraphBlock = Extract<Create['blocks'][number], { type: 'paragraph' }>
type FlowBlock = Extract<Create['blocks'][number], { type: 'flow' }>
type LayoutTable = TableBlock & { flow?: true }
type LayoutBlock = ParagraphBlock | LayoutTable
const loadDocx = () => import('docx')
type Docx = Awaited<ReturnType<typeof loadDocx>>

const twips = (mm: number) => Math.round(mm * 1440 / 25.4)
const halfPoints = (points?: number) => points === undefined ? undefined : Math.round(points * 2)
const lines = (multiple?: number) => multiple === undefined ? undefined : Math.round(multiple * 240)
const headingScale = { title: 2, heading1: 1.55, heading2: 1.3, heading3: 1.15 }
const writingLine = twips(14)

function textWidthEm(text: string, space = .6) {
  let width = 0
  for (const char of text) width += char === ' ' ? space : /[!-~]/.test(char) ? .6 : 1
  return width
}

// Lay out just the path. Odd columns between stops hold the arrows and
// labels. Folding the return leg back under the outward leg keeps a loop's
// starting point unique. A branch leaves the path on its free side.
function flowTable(block: FlowBlock, size: number, width: number): LayoutTable {
  const { steps, labels, loop, bidirectional } = block
  const across = loop ? Math.max(2, Math.ceil(steps.length / 2)) : steps.length
  const right = 2 * (across - 1)
  const path = Array.from({ length: loop ? across * 2 : across }, (_, i) =>
    i < across ? { x: i * 2, y: 0 } : { x: right - 2 * (i - across), y: 2 })
  const cells: { x: number; y: number; text: string; node: boolean }[] = []
  function place(x: number, y: number, text: string, node = false) {
    cells.push({ x, y, text, node })
  }
  function connect(x: number, y: number, dx: number, dy: number, label = '') {
    const arrow = dx ? (dx > 0 ? '→' : '←') : (dy > 0 ? '↓' : '↑')
    const parts = bidirectional ? [dx ? '←─' : '↑', label, dx ? '─→' : '↓']
      : dx < 0 || dy < 0 ? [arrow, label] : [label, arrow]
    place(x + dx, y + dy, parts.filter(Boolean).join(dx ? ' ' : '\n'))
  }
  for (const [i, { x, y }] of path.entries()) {
    const step = steps[i]
    if (step === undefined) place(x, y, x ? '┘' : '└')
    else place(x, y, typeof step === 'string' ? step : step.text, true)
    const next = path[i + 1] ?? (loop ? path[0] : undefined)
    if (next) connect(x, y, (next.x - x) / 2, (next.y - y) / 2, labels?.[i])
    if (typeof step === 'object' && step.branch) {
      const dx = loop && x === right ? 1 : loop && !x ? -1 : 0
      const dy = dx ? 0 : loop && !y ? -1 : 1
      connect(x, y, dx, dy, step.branch.label)
      place(x + 2 * dx, y + 2 * dy, step.branch.text, true)
    }
  }
  const xs = cells.map(c => c.x), ys = cells.map(c => c.y)
  const left = Math.min(...xs), top = Math.min(...ys)
  const widths = Array<number>(Math.max(...xs) - left + 1).fill(0)
  const rows: TableBlock['rows'] = Array.from({ length: Math.max(...ys) - top + 1 }, () => widths.map(() => ''))
  // Measure the widest label in each shared column. Allow short, dense
  // sequences to use tighter margins before reducing the type size.
  const pointSize = (node: boolean) => size * (node ? 1.4 : 1.1)
  for (const { x, text, node } of cells) {
    const em = Math.max(...text.split(/\r\n?|\n/).map(line => textWidthEm(line, .3)))
    widths[x - left] = Math.max(widths[x - left], Math.max(node ? 2.1 : 1, em) * pointSize(node))
  }
  const required = widths.reduce((sum, value) => sum + value, 0)
  const paddingMm = required * 20 + twips(3) * widths.length <= width ? 1.5 : .7
  const padding = twips(paddingMm) * 2
  const scale = Math.max(.75, Math.min(1, (width - padding * widths.length) / (required * 20)))
  const columnWeights = widths.map(w => padding + w * 20 * scale)
  for (const { x, y, text, node } of cells) {
    rows[y - top][x - left] = {
      text, alignment: 'center', bold: true, fontSize: Math.floor(pointSize(node) * scale * 2) / 2, lineSpacing: 1,
      ...(node && { fill: '000000', color: 'FFFFFF' }),
    }
  }
  // Empty spaces in a diagram are not answer fields for fitOnePage.
  return { type: 'table', flow: true, rows, borders: 'none', columnWeights, paddingMm, minRowHeightsMm: rows.map(() => 0) }
}

// Word turns newlines in w:t into spaces. Keep the run styles on either side
// of a break, including when a CRLF pair straddles two runs.
function paragraphLines(block: ParagraphBlock) {
  const result: NonNullable<ParagraphBlock['runs']>[] = [[]]
  let endsWithCR = false
  for (const run of block.runs ?? [{ text: block.text ?? '' }]) {
    const text = endsWithCR && run.text.startsWith('\n') ? run.text.slice(1) : run.text
    if (run.text) endsWithCR = run.text.endsWith('\r')
    for (const [index, part] of text.split(/\r\n?|\n/).entries()) {
      if (index) result.push([])
      if (part || !run.text) result[result.length - 1].push({ ...run, text: part })
    }
  }
  return result
}

// Round boundaries, not individual columns. The grid, cell widths and table width
// must agree in Word's integer units for subsequent column resizing to work.
function columnWidths(block: TableBlock, width: number) {
  const count = block.rows.reduce((max, row) => Math.max(max, row.length), 0)
  const weights = Array.from({ length: count }, (_, i) => block.columnWeights?.[i] ?? 1)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  let used = 0, edge = 0
  return weights.map(weight => {
    used += weight
    const previous = edge
    edge = Math.round(width * used / total)
    return edge - previous
  })
}

function answerRow(block: TableBlock, row: number) {
  return block.minRowHeightsMm?.[row] === undefined &&
    block.rows[row].some(value => !(typeof value === 'string' ? value : value.text).trim())
}

// Tables have no paragraph spacing of their own. Leave 6 pt before
// adjoining text unless the author already separated it with a break.
function tableGap(previous: LayoutBlock | undefined, block: ParagraphBlock, firstLine: NonNullable<ParagraphBlock['runs']>) {
  return previous?.type === 'table' && !block.pageBreakBefore && firstLine.some(run => run.text.trim()) ? 120 : 0
}

// Estimate in twips only to distribute spare space. Word still wraps text and
// grows rows itself, even when the requested minimums already exceed the page.
function writingSpace(page: Create['page'], blocks: LayoutBlock[], width: number, height: number) {
  if (!page?.fitOnePage || blocks.some(b => b.type === 'paragraph' && b.pageBreakBefore)) return
  const body = page.fontSize ?? 11
  const lineHeight = (size: number, spacing?: number) => Math.ceil(size * 20 * 1.4 * (spacing ?? page.lineSpacing ?? 1))
  const textHeight = (text: string, available: number, size: number, spacing?: number) => {
    const em = textWidthEm(text)
    return Math.max(1, Math.ceil(em * size * 20 / Math.max(1, available))) * lineHeight(size, spacing)
  }
  const minimums: number[] = []
  const underlines = new Map<ParagraphBlock, number>()
  // Leave a line for Word's trailing paragraph after a table or a wrap.
  let remaining = height - lineHeight(body)
  for (const [i, block] of blocks.entries()) {
    const previous = blocks[i - 1]
    if (previous?.type === 'paragraph' && previous.writingLines) remaining -= block.type === 'table' ? lineHeight(body) : 120
    if (block.type === 'table') {
      const widths = columnWidths(block, width)
      const padding = 2 * twips(block.paddingMm ?? 2)
      for (const [r, row] of block.rows.entries()) {
        let content = twips(block.minRowHeightsMm?.[r] ?? 0)
        for (const [c, value] of row.entries()) {
          const cell = typeof value === 'string' ? { text: value } : value
          const measured = cell.text.split(/\r\n?|\n/).reduce((sum, text) =>
            sum + textHeight(text, widths[c] - padding, cell.fontSize ?? body, cell.lineSpacing) + (cell.spaceAfter ?? 0) * 20, 0)
          content = Math.max(content, measured)
        }
        remaining -= padding + 15 // allow for a shared 0.75 pt rule
        if (answerRow(block, r)) minimums.push(content)
        else remaining -= content
      }
      continue
    }
    const size = block.fontSize ?? body * (block.heading ? headingScale[block.heading] : 1)
    const parts = paragraphLines(block)
    remaining -= tableGap(previous, block, parts[0])
    for (const runs of parts) {
      const text = runs.map(run => run.text).join('')
      const largest = runs.reduce((max, run) => Math.max(max, run.fontSize ?? size), 0) || size
      const measured = textHeight(text, width, largest, block.lineSpacing)
      if (!block.heading && !block.writingLines && parts.length === 1 && /^_{4,}$/.test(text.trim())) {
        underlines.set(block, measured)
        minimums.push(measured)
      } else remaining -= measured
    }
    remaining -= (block.spaceAfter ?? 4) * 20
    for (let line = 0; line < (block.writingLines ?? 0); line++) {
      minimums.push(writingLine)
      remaining -= 10 // 0.5 pt writing rule
    }
  }
  // Reserve taller rows first, then share the balance equally. A single
  // answer on an otherwise empty sheet needs at most two lines of space.
  minimums.sort((a, b) => a - b)
  while (minimums.length) {
    const share = Math.floor(remaining / minimums.length)
    const largest = minimums.pop()!
    if (share >= largest) return { target: Math.min(share, 2 * writingLine), underlines }
    remaining -= largest
  }
}

function composeTable(docx: Docx, block: LayoutTable, width: number, layout: 'print' | 'writing' | 'default', target = 0) {
  const { Table, TableBorders, TableCell, TableRow, Paragraph, TextRun, WidthType } = docx
  const writing = layout === 'writing'
  const fixed = layout !== 'default' || block.columnWeights !== undefined || block.paddingMm !== undefined ||
    block.minRowHeightsMm !== undefined || block.borders !== undefined
  const widths = fixed ? columnWidths(block, width) : undefined
  const padding = twips(block.paddingMm ?? 2)
  const customBorders = block.borders && block.borders !== 'grid'
  const cut = { style: docx.BorderStyle.DASHED, size: 6, color: '000000' }
  const rule = { style: docx.BorderStyle.SINGLE, size: 4, color: '000000' }
  const none = { style: docx.BorderStyle.NONE, size: 0, color: '000000' }
  return new Table({
    width: widths ? { size: width, type: WidthType.DXA } : { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: widths, layout: widths && docx.TableLayoutType.FIXED, alignment: widths && 'center',
    margins: fixed ? { top: padding, right: padding, bottom: padding, left: padding } : undefined,
    borders: customBorders ? TableBorders.NONE : undefined,
    rows: block.rows.map((row, r) => {
      const minimum = writing ? Math.max(writingLine, target)
        : target && answerRow(block, r) ? target : twips(block.minRowHeightsMm?.[r] ?? 0)
      return new TableRow({
        cantSplit: block.flow,
        height: minimum ? { value: minimum, rule: docx.HeightRule.ATLEAST } : undefined,
        children: row.map((value, c) => {
          const cell = typeof value === 'string' ? { text: value } : value
          // Set physical cell edges as well as suppressing the table grid, so the
          // editable view and inspect can identify the same line as the printer.
          const horizontal = block.borders === 'rows', vertical = block.borders === 'columns'
          return new TableCell({
            width: widths && { size: widths[c], type: WidthType.DXA },
            verticalAlign: writing ? 'bottom' : block.flow ? 'center' : undefined,
            shading: cell.fill ? { fill: cell.fill } : undefined,
            borders: writing ? { top: r ? rule : none, bottom: rule, left: none, right: none } : customBorders ? {
              top: horizontal && r > 0 ? cut : none, bottom: horizontal && r < block.rows.length - 1 ? cut : none,
              left: vertical && c > 0 ? cut : none, right: vertical && c < row.length - 1 ? cut : none,
            } : undefined,
            // Newlines inside w:t print as spaces. Preserve every line, including blank answer lines.
            children: cell.text.split(/\r\n?|\n/).map(text => new Paragraph({
              alignment: cell.alignment,
              keepNext: block.flow && r < block.rows.length - 1,
              spacing: cell.spaceAfter !== undefined || cell.lineSpacing !== undefined
                ? { after: Math.round((cell.spaceAfter ?? 0) * 20), line: lines(cell.lineSpacing) } : undefined,
              children: [new TextRun({ text, size: halfPoints(cell.fontSize), bold: cell.bold, italics: cell.italic, color: cell.color })],
            })),
          })
        }),
      })
    }),
  })
}

export async function createDocx(request: Create): Promise<Uint8Array> {
  const docx = await loadDocx()
  const { Document, HeadingLevel, Packer, Paragraph, TextRun, sectionPageSizeDefaults, sectionMarginDefaults } = docx
  const { page } = request
  const margin = page ? twips(page.marginMm ?? 12) : sectionMarginDefaults.LEFT
  const width = (page?.orientation === 'landscape' ? sectionPageSizeDefaults.HEIGHT : sectionPageSizeDefaults.WIDTH) - 2 * margin
  const height = (page?.orientation === 'landscape' ? sectionPageSizeDefaults.WIDTH : sectionPageSizeDefaults.HEIGHT) - 2 * margin
  const bodySize = page?.fontSize ?? 11
  const layout: LayoutBlock[] = []
  for (const part of request.blocks) {
    const block = part.type === 'flow' ? flowTable(part, bodySize, width) : part
    const previous = layout[layout.length - 1]
    if (previous?.type === 'table' && block.type === 'table' && (previous.flow || part.type === 'flow')) {
      layout.push({ type: 'paragraph', text: '', fontSize: 2 })
    }
    layout.push(block)
  }
  const fit = writingSpace(page, layout, width, height)
  const headings = { title: HeadingLevel.TITLE, heading1: HeadingLevel.HEADING_1, heading2: HeadingLevel.HEADING_2, heading3: HeadingLevel.HEADING_3 }
  const blocks = []
  for (const [index, block] of layout.entries()) {
    const previous = layout[index - 1]
    const followsLines = previous?.type === 'paragraph' && !!previous.writingLines
    if (block.type === 'table') {
      // Without a paragraph between them, Word can join the answer area to the next data table.
      if (followsLines) blocks.push(new Paragraph(''))
      blocks.push(composeTable(docx, block, width, page ? 'print' : 'default', fit?.target))
      continue
    }
    const parts = paragraphLines(block)
    const underline = fit?.underlines.get(block)
    const before = (followsLines ? 120 : tableGap(previous, block, parts[0])) + (fit && underline ? Math.max(0, fit.target - underline) : 0)
    for (const [line, runs] of parts.entries()) blocks.push(new Paragraph({
      heading: block.heading ? headings[block.heading] : undefined,
      alignment: block.alignment, pageBreakBefore: line === 0 ? block.pageBreakBefore : undefined,
      keepNext: block.writingLines || (page && block.heading) ? true : undefined,
      spacing: {
        before: line === 0 && before ? before : undefined,
        after: line === parts.length - 1 ? Math.round((block.spaceAfter ?? (page ? 4 : 8)) * 20) : 0,
        line: lines(block.lineSpacing),
      },
      children: runs.map(run => new TextRun({
        text: run.text, bold: run.bold ?? block.bold, italics: run.italic ?? block.italic,
        color: run.color ?? block.color, size: halfPoints(run.fontSize ?? block.fontSize),
      })),
    }))
    if (block.writingLines) {
      const rows = Array.from({ length: block.writingLines }, () => [''])
      blocks.push(composeTable(docx, { type: 'table', rows, paddingMm: 0, borders: 'none' }, width, 'writing', fit?.target))
    }
  }
  const heading = (scale: number) => ({ run: { color: '000000', bold: true, size: halfPoints(bodySize * scale) } })
  return new Uint8Array(await Packer.toBuffer(new Document({
    title: request.title, creator: '果铃',
    styles: { default: {
      document: { run: { font: 'Arial', size: halfPoints(bodySize) }, paragraph: { spacing: { line: page ? lines(page.lineSpacing ?? 1) : 280 } } },
      ...(page && { title: heading(headingScale.title), heading1: heading(headingScale.heading1), heading2: heading(headingScale.heading2), heading3: heading(headingScale.heading3) }),
    } },
    sections: [{
      properties: page && { page: {
        size: { orientation: page.orientation },
        margin: { top: margin, right: margin, bottom: margin, left: margin },
      } },
      children: blocks,
    }],
  })))
}
