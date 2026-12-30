import { Fragment, Schema, type Node as ProseMirrorNode, type Slice } from 'prosemirror-model'
import { TextSelection, type EditorState, type Transaction } from 'prosemirror-state'
import { ReplaceStep } from 'prosemirror-transform'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { tableNodes } from 'prosemirror-tables'
import type { DocxTableCellProperties } from '../../../shared/workbench/docxAdvancedEditing'
import type { DocxParagraphStyle, DocxTextStyle, OfficeContentInspection, OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { createDocxListCounter, docxParagraphPropertyKeys, docxTextStyleKeys } from '../../../shared/workbench/docxFormatting'
import { readWordHtmlColor, readWordHtmlFontFamily, readWordHtmlFontSize, readWordHtmlHighlight, readWordHtmlHyperlink, readWordHtmlParagraph, wordHighlightColors } from './wordHtmlFormatting'

export type WordInspection = Extract<OfficeContentInspection, { format: 'docx' }>
export type WordEdit = Extract<OfficeEditContent, { format: 'docx' }>['edits'][number]
/** The indicated, validated pure split inherits the original OOXML pPr. */
export const wordParagraphSplitMeta = 'word-preserved-paragraph-split'
export const wordHtmlPasteMeta = 'word-controlled-html-paste'
const flags = ['bold', 'italic', 'underline', 'strike'] as const
const valueKeys = ['fontFamily', 'fontSize', 'color', 'highlight', 'verticalAlign'] as const
const resetTextValues = { fontFamily: 'Arial', fontSize: 11, color: 'auto', highlight: 'none', verticalAlign: 'baseline' } as const
function paragraphCSS(style: DocxParagraphStyle) {
  return [`text-align:${style.alignment === 'both' ? 'justify' : style.alignment ?? 'left'}`,
    style.indentLeft !== undefined ? `margin-left:${style.indentLeft}pt` : style.list && style.list !== 'none' ? `margin-left:${((style.listLevel ?? 0) + 1) * 36}pt` : '',
    style.indentRight !== undefined ? `margin-right:${style.indentRight}pt` : '',
    style.firstLineIndent !== undefined ? `text-indent:${style.firstLineIndent}pt` : '',
    style.spaceBefore !== undefined ? `margin-top:${style.spaceBefore}pt` : '',
    style.spaceAfter !== undefined ? `margin-bottom:${style.spaceAfter}pt` : '',
    style.lineSpacing !== undefined ? `line-height:${style.lineSpacing}` : '',
    style.pageBreakBefore ? 'break-before:page' : '', style.keepNext ? 'break-after:avoid' : '',
  ].filter(Boolean).join(';')
}
function textMarks(style: DocxTextStyle) {
  return [...flags.filter(key => style[key]).map(key => wordEditorSchema.marks[key].create()),
    ...valueKeys.filter(key => style[key] !== undefined).map(key => wordEditorSchema.marks[key].create({ value: style[key] }))]
}
function marksStyle(marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[]): DocxTextStyle {
  return Object.fromEntries([...flags.map(key => [key, marks.some(mark => mark.type.name === key)]),
    ...valueKeys.flatMap(key => { const mark = marks.find(item => item.type.name === key); return mark ? [[key, mark.attrs.value]] : [] })]) as DocxTextStyle
}
const paragraphAttrs = { index: { default: 0 }, style: { default: {} }, numbering: { default: null }, images: { default: [] }, equations: { default: [] }, outlineLevel: { default: null }, sectionBreakAfter: { default: null }, paginationSafe: { default: false }, editable: { default: true }, structureEditable: { default: true }, structureEditableAfterUnlink: { default: false }, notice: { default: null } }
function cellBorderCSS(border: NonNullable<DocxTableCellProperties['border']>) {
  if (border.style === 'none') return 'none'
  const color = /^[0-9a-fA-F]{6}$/.test(border.color) ? `#${border.color}` : 'currentColor'
  return `${border.width}pt ${border.style === 'dashed' ? 'dashed' : 'solid'} ${color}`
}
const wordTableNodes = tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: {
  hiddenParagraphsBefore: { default: 0 },
  fill: { default: null, setDOMAttr: (value, attrs) => { if (value && /^[0-9a-fA-F]{6}$/.test(String(value))) attrs.style = `${attrs.style ?? ''};background-color:#${value}` } },
  verticalAlign: { default: null, setDOMAttr: (value, attrs) => { if (value) attrs.style = `${attrs.style ?? ''};vertical-align:${value === 'center' ? 'middle' : value}` } },
  border: { default: null, setDOMAttr: (value, attrs) => { if (value) attrs.style = `${attrs.style ?? ''};border:${cellBorderCSS(value as NonNullable<DocxTableCellProperties['border']>)}` } },
  borders: { default: null, setDOMAttr: (value, attrs) => {
    if (value) for (const [side, border] of Object.entries(value as NonNullable<DocxTableCellProperties['borders']>)) {
      if (border) attrs.style = `${attrs.style ?? ''};border-${side}:${cellBorderCSS(border)}`
    }
  } },
} })

/** A projection of an existing DOCX. It is never serialized as a new Office package. */
export const wordEditorSchema = new Schema({
  nodes: {
    doc: { content: 'block*' }, text: { group: 'inline' },
    paragraph: { group: 'block', content: 'text*', attrs: paragraphAttrs,
      parseDOM: ['p', 'div', 'h1', 'h2', 'h3'].map(tag => ({ tag, getAttrs: element => tag === 'div' && (element as HTMLElement).querySelector('p,div,h1,h2,h3,ul,ol,table,blockquote,section,article') ? false : readWordHtmlParagraph(element as HTMLElement) })),
      toDOM(node) {
        const style = node.attrs.style as DocxParagraphStyle, heading = style.heading
        const tag = heading === 'Title' || heading === 'Heading1' ? 'h1' : heading === 'Heading2' ? 'h2' : heading === 'Heading3' ? 'h3' : 'p'
        return [tag, { class: `office-word-paragraph${style.list && style.list !== 'none' ? ` office-word-list-${style.list}` : ''}${style.pageBreakBefore ? ' office-word-page-break' : ''}`, role: 'textbox', 'aria-label': `第 ${node.attrs.index + 1} 段`, 'aria-multiline': 'true',
          'aria-readonly': node.attrs.editable === false ? 'true' : 'false', 'data-paragraph-index': node.attrs.index,
          ...(node.attrs.sectionBreakAfter ? { 'data-section-break': `分节 · ${node.attrs.sectionBreakAfter === 'continuous' ? '连续' : node.attrs.sectionBreakAfter === 'nextPage' ? '下一页' : '原件设置'}` } : {}),
          ...(node.attrs.editable === false ? { contenteditable: 'false', title: node.attrs.notice ?? '原件结构保留' } : {}),
          style: paragraphCSS(style) }, 0]
      },
    },
    ...wordTableNodes,
    table: { ...wordTableNodes.table, attrs: { tableIndex: { default: -1 }, columnSizing: { default: null } } },
    table_row: { ...wordTableNodes.table_row, attrs: { hiddenParagraphsAfter: { default: 0 }, height: { default: null }, heightRule: { default: null } },
      // Allow overflowing text to stay editable. Native Word layout handles exact-height clipping.
      toDOM: node => node.attrs.height ? ['tr', { style: `height:${node.attrs.height}mm`, 'data-height-rule': node.attrs.heightRule }, 0] : ['tr', 0] },
    container: { group: 'block', content: 'paragraph*', isolating: true, attrs: { notice: { default: '' } },
      toDOM: node => ['section', { class: 'office-word-preserved' }, ['small', { contenteditable: 'false' }, node.attrs.notice], ['div', 0]] },
  },
  marks: {
    bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: element => (element as HTMLElement).style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: value => /^(bold(er)?|[5-9]\d{2})$/.test(value as string) && null }], toDOM: () => ['strong', 0] },
    italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
    underline: { parseDOM: [{ tag: 'u' }, { style: 'text-decoration', getAttrs: value => (value as string).includes('underline') && null }], toDOM: () => ['u', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { style: 'text-decoration', getAttrs: value => (value as string).includes('line-through') && null }], toDOM: () => ['s', 0] },
    fontFamily: { attrs: { value: {} }, parseDOM: [{ style: 'font-family', getAttrs: value => readWordHtmlFontFamily(String(value)) }], toDOM: mark => ['span', { style: `font-family:${JSON.stringify(String(mark.attrs.value))}` }, 0] },
    fontSize: { attrs: { value: {} }, parseDOM: [{ style: 'font-size', getAttrs: value => readWordHtmlFontSize(String(value)) }], toDOM: mark => ['span', { style: `font-size:${mark.attrs.value}pt` }, 0] },
    color: { attrs: { value: {} }, parseDOM: [{ style: 'color', getAttrs: value => { const color = readWordHtmlColor(String(value)); return color ? { value: color } : false } }, { tag: 'font[color]', getAttrs: element => { const color = readWordHtmlColor((element as HTMLElement).getAttribute('color') ?? ''); return color ? { value: color } : false } }], toDOM: mark => ['span', { style: `color:${mark.attrs.value === 'auto' ? 'inherit' : `#${mark.attrs.value}`}` }, 0] },
    highlight: { attrs: { value: {} }, parseDOM: [{ style: 'background-color', getAttrs: value => readWordHtmlHighlight(String(value)) }, { tag: 'mark', getAttrs: element => (element as HTMLElement).style.backgroundColor ? readWordHtmlHighlight((element as HTMLElement).style.backgroundColor) : { value: 'yellow' } }], toDOM: mark => ['span', { style: `background-color:${wordHighlightColors[mark.attrs.value] ?? 'transparent'}` }, 0] },
    verticalAlign: { attrs: { value: {} }, parseDOM: [{ tag: 'sup', getAttrs: () => ({ value: 'superscript' }) }, { tag: 'sub', getAttrs: () => ({ value: 'subscript' }) }], toDOM: mark => [mark.attrs.value === 'superscript' ? 'sup' : mark.attrs.value === 'subscript' ? 'sub' : 'span', 0] },
    hyperlink: { attrs: { href: {} }, inclusive: false, parseDOM: ['a[href]', 'span[data-hyperlink]'].map(tag => ({ tag, getAttrs: element => { const node = element as HTMLElement, href = readWordHtmlHyperlink(node.getAttribute('href') ?? node.getAttribute('data-hyperlink')); return href ? { href } : false } })), toDOM: mark => ['span', { class: 'office-word-hyperlink', title: mark.attrs.href, 'data-hyperlink': mark.attrs.href }, 0] },
  },
})

export function toWordEditorDocument(inspection: WordInspection): ProseMirrorNode {
  const paragraphs = new Map(inspection.paragraphs.map(item => [item.index, item]))
  const outline = new Map(inspection.outline?.map(entry => [entry.index, entry.level]))
  const sectionEnds = new Map(inspection.sections?.slice(0, -1).flatMap((section, index) => section.endParagraph === undefined ? [] : [[section.endParagraph, inspection.sections![index + 1].startType ?? 'nextPage'] as const]))
  const paragraph = (index: number) => {
    const value = paragraphs.get(index)
    if (!value) throw new Error(`Word 段落投影不存在：${index}`)
    const runs = value.runs ?? [{ text: value.text, style: value.style ?? {} }]
    return wordEditorSchema.nodes.paragraph.create({ index, numbering: value.numbering ?? null, style: Object.fromEntries(docxParagraphPropertyKeys.filter(key => value.style?.[key] !== undefined).map(key => [key, value.style![key]])),
      images: value.images ?? [], equations: value.equations ?? [], outlineLevel: outline.get(index) ?? null, sectionBreakAfter: sectionEnds.get(index) ?? null, paginationSafe: value.paginationSafe === true, editable: value.editable !== false, structureEditable: value.structureEditable === true, structureEditableAfterUnlink: value.structureEditableAfterUnlink === true, notice: value.notice ?? null },
    runs.filter(run => run.text.length).map(run => wordEditorSchema.text(run.text, [...textMarks(run.style), ...('hyperlink' in run && run.hyperlink ? [wordEditorSchema.marks.hyperlink.create({ href: run.hyperlink })] : [])])))
  }
  const blocks = (inspection.body ?? inspection.paragraphs.map(item => ({ type: 'paragraph' as const, index: item.index }))).map(block => {
    if (block.type === 'paragraph') return paragraph(block.index)
    if (block.type === 'table' && block.simple) return wordEditorSchema.nodes.table.create({ tableIndex: block.index, columnSizing: block.columnSizing ?? null }, block.rows.map((row, rowIndex) => {
      let hidden = 0, gridColumn = 0
      const cells: ProseMirrorNode[] = []
      row.forEach((cell, columnIndex) => {
        const properties = block.cellProperties?.[rowIndex]?.[columnIndex]
        const span = properties?.colspan ?? 1, widths = block.columnSizing?.widths.slice(gridColumn, gridColumn + span)
        gridColumn += span
        if (properties?.skip) { hidden += cell.length; return }
        cells.push(wordEditorSchema.nodes.table_cell.create({ colspan: properties?.colspan ?? 1, rowspan: properties?.rowspan ?? 1,
          colwidth: widths?.length === span ? widths.map(width => width * 96 / 25.4) : null,
          hiddenParagraphsBefore: hidden, fill: properties?.fill ?? null, verticalAlign: properties?.verticalAlign ?? null,
          border: properties?.border ?? null, borders: properties?.borders ?? null }, cell.map(paragraph)))
        hidden = 0
      })
      const rowStyle = block.cellProperties?.[rowIndex]?.[0]
      return wordEditorSchema.nodes.table_row.create({ hiddenParagraphsAfter: hidden, height: rowStyle?.height ?? null, heightRule: rowStyle?.heightRule ?? null }, cells)
    }))
    return wordEditorSchema.nodes.container.create({ notice: block.type === 'table' ? '复杂表格保留在原件中；下方显示可编辑文字。' : block.notice }, block.paragraphs.map(paragraph))
  })
  return wordEditorSchema.nodes.doc.create(null, blocks)
}

// While inline edits are still queued, a removed link no longer appears in
// the editor. Only the file owner knows if its wrapper can be safely removed.
export function canRestructureWordParagraph(node: ProseMirrorNode) {
  return (node.attrs.structureEditable || node.attrs.structureEditableAfterUnlink) &&
    !node.rangeHasMark(0, node.content.size, wordEditorSchema.marks.hyperlink)
}

type WordParagraph = { node: ProseMirrorNode; index: number; pos: number; from: number; to: number; parent: string }
// ProseMirror documents are immutable. Selection, outline, search and the image/format
// tools can share the same projection. Do not retain a full index for each undo step.
const paragraphIndex = new WeakMap<ProseMirrorNode, WeakRef<WordParagraph[]>>()
export function wordParagraphs(doc: ProseMirrorNode) {
  const cached = paragraphIndex.get(doc)?.deref()
  if (cached) return cached
  const result: WordParagraph[] = []
  let hidden = 0
  const visit = (parent: ProseMirrorNode, contentStart: number, path: string) => parent.forEach((node, offset, index) => {
    const pos = contentStart + offset
    hidden += Number(node.attrs.hiddenParagraphsBefore ?? 0)
    if (node.type === wordEditorSchema.nodes.paragraph) {
      result.push({ node, index: result.length + hidden, pos, from: pos + 1, to: pos + node.nodeSize - 1, parent: path })
    } else visit(node, pos + 1, path ? path + '/' + index : String(index))
    hidden += Number(node.attrs.hiddenParagraphsAfter ?? 0)
  })
  visit(doc, 0, '')
  paragraphIndex.set(doc, new WeakRef(result))
  return result
}

/** Keep counters out of paragraph text and style edits. A split copies the list identity,
 * so both splitting and joining can derive the current numbers from document order. */
export function wordListDecorations() {
  let previous: ProseMirrorNode | undefined, decorations = DecorationSet.empty
  return ({ doc }: EditorState) => {
    if (doc === previous) return decorations
    const nextListNumber = createDocxListCounter(), markers: Decoration[] = []
    for (const { node, pos } of wordParagraphs(doc)) {
      const style = node.attrs.style as DocxParagraphStyle
      if (!style.list || style.list === 'none') continue
      const numbering = node.attrs.numbering as WordInspection['paragraphs'][number]['numbering'] | null
      const level = style.listLevel ?? 0
      const ordinal = nextListNumber(numbering?.level === level ? numbering
        : { numId: numbering?.numId ?? style.list, level, start: 1 }, style.list === 'decimal')
      if (style.list !== 'decimal') continue
      markers.push(Decoration.node(pos, pos + node.nodeSize, { 'data-word-number': String(ordinal) }))
    }
    decorations = DecorationSet.create(doc, markers)
    previous = doc
    return decorations
  }
}

export function wordSelectedParagraphs(state: EditorState) {
  const paragraphs = wordParagraphs(state.doc)
  const ranges = state.selection.ranges
  if (ranges.length !== 1) return paragraphs.filter(paragraph => ranges.some(range => range.$from.pos <= paragraph.to && range.$to.pos >= paragraph.from))
  const { $from, $to } = ranges[0]
  let lo = 0, hi = paragraphs.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (paragraphs[mid].to < $from.pos) lo = mid + 1
    else hi = mid
  }
  let end = lo
  while (end < paragraphs.length && paragraphs[end].from <= $to.pos) end++
  return paragraphs.slice(lo, end)
}
/** Structural commands need both endpoints. Paragraph formatting includes a
 * selected paragraph mark, but not the following paragraph at offset zero. */
export function wordFormattingParagraphs(state: EditorState) {
  const paragraphs = wordSelectedParagraphs(state)
  return !state.selection.empty && state.selection.ranges.length === 1 && paragraphs.at(-1)?.from === state.selection.to
    ? paragraphs.slice(0, -1) : paragraphs
}
export function wordFormatting(state: EditorState): DocxTextStyle {
  const samples: ProseMirrorNode[] = []
  if (!state.selection.empty) for (const range of state.selection.ranges) state.doc.nodesBetween(range.$from.pos, range.$to.pos, node => { if (node.isText) samples.push(node) })
  const marks = state.storedMarks ?? state.selection.$from.marks()
  const styles = samples.length ? samples.map(node => marksStyle(node.marks)) : [marksStyle(marks)]
  return Object.fromEntries(docxTextStyleKeys.filter(key => styles[0][key] !== undefined && styles.every(style => style[key] === styles[0][key])).map(key => [key, styles[0][key]])) as DocxTextStyle
}
function inlineRuns(node: ProseMirrorNode | Fragment) {
  const runs: Array<{ text: string; style: DocxTextStyle }> = []
  node.forEach(child => {
    if (!child.isText) throw new Error('此次粘贴包含未支持的对象；请只粘贴正文、段落或文字格式。')
    if (/[\r\n\t]/.test(child.text ?? '')) throw new Error('制表结构尚未应用；请粘贴分段文字或在表格单元格内编辑。')
    runs.push({ text: child.text ?? '', style: marksStyle(child.marks) })
  })
  return runs
}
function replacementParagraphs(content: Fragment): Extract<WordEdit, { type: 'replaceRange' }>['paragraphs'] {
  if (!content.size || content.firstChild?.isInline) return [{ runs: inlineRuns(content) }]
  const result: Extract<WordEdit, { type: 'replaceRange' }>['paragraphs'] = []
  content.forEach(node => {
    if (node.type !== wordEditorSchema.nodes.paragraph) throw new Error('此次操作会改变原件表格或复杂对象的结构，尚未应用。')
    result.push({ runs: inlineRuns(node), style: node.attrs.style })
  })
  return result
}
function skeleton(node: ProseMirrorNode): unknown {
  if (node.type === wordEditorSchema.nodes.paragraph) return null
  const children: unknown[] = []; node.forEach(child => { if (child.type !== wordEditorSchema.nodes.paragraph) children.push(skeleton(child)) })
  return [node.type.name, node.attrs, children]
}

/** HTML adopts supported source paragraph properties only where no original prefix/tail remains. */
export function wordHtmlPasteTransaction(state: EditorState, slice: Slice): Transaction {
  if (!(state.selection instanceof TextSelection)) throw new Error('请把光标或文字选区放入同一正文区域，再粘贴富文本。')
  const source: Array<{ style?: DocxParagraphStyle }> = []
  if (slice.content.firstChild?.isInline) source.push({})
  else slice.content.forEach(node => {
    if (node.type !== wordEditorSchema.nodes.paragraph) throw new Error('此次粘贴包含表格或复杂对象，尚未应用；请粘贴段落文字。')
    source.push({ style: node.attrs.style })
  })
  if (!source.length || !slice.content.textBetween(0, slice.content.size).length) throw new Error('此次粘贴没有可编辑的正文文字，当前文稿保持不变。')
  const paragraphs = wordParagraphs(state.doc), from = state.selection.from, to = state.selection.to
  const firstOrdinal = paragraphs.findIndex(paragraph => from >= paragraph.from && from <= paragraph.to), lastOrdinal = paragraphs.findIndex(paragraph => to >= paragraph.from && to <= paragraph.to)
  const first = paragraphs[firstOrdinal], last = paragraphs[lastOrdinal]
  if (!first || !last) throw new Error('请先选择可编辑的正文文字，再粘贴富文本。')
  const transaction = state.tr.replaceSelection(slice), next = wordParagraphs(transaction.doc)
  if (transaction.steps.length !== 1 || transaction.steps[0].toJSON().stepType !== 'replace' || next.length !== paragraphs.length - (lastOrdinal - firstOrdinal) + source.length - 1) throw new Error('此次粘贴无法安全映射到原件段落，尚未应用。')
  let firstStyle = first.node.attrs.style as DocxParagraphStyle
  source.forEach((paragraph, index) => {
    const base = index === 0 ? first.node.attrs.style : index === source.length - 1 ? last.node.attrs.style : firstStyle
    const retained = index === 0 && from > first.from || index === source.length - 1 && to < last.to
    const style = retained ? base : { ...base, ...paragraph.style }
    if (index === 0) firstStyle = style
    const target = next[firstOrdinal + index]
    if (JSON.stringify(target.node.attrs.style) !== JSON.stringify(style)) transaction.setNodeMarkup(target.pos, undefined, { ...target.node.attrs, style })
  })
  return transaction.setMeta(wordHtmlPasteMeta, 0).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView()
}
function paragraphDifference(previous: DocxParagraphStyle, next: DocxParagraphStyle): DocxParagraphStyle {
  return Object.fromEntries(docxParagraphPropertyKeys.filter(key => next[key] !== undefined && next[key] !== previous[key]).map(key => [key, next[key]])) as DocxParagraphStyle
}
function hyperlinkOf(node: ProseMirrorNode | null) {
  const href = node?.marks.find(mark => mark.type.name === 'hyperlink')?.attrs.href
  // Clipboard URLs are checked on import. Compare the actual Word mark here,
  // including a mailto link with a subject and no prefilled recipient.
  return typeof href === 'string' ? href : null
}
function replacementHyperlinks(content: Fragment) {
  const paragraphs: Array<Array<{ from: number; to: number; url: string | null }>> = []
  const collect = (fragment: Fragment) => {
    const ranges: Array<{ from: number; to: number; url: string | null }> = []; let offset = 0
    fragment.forEach(node => {
      const text = node.text ?? '', url = hyperlinkOf(node), last = ranges[ranges.length - 1]
      if (text.length) { if (last?.url === url) last.to += text.length; else ranges.push({ from: offset, to: offset + text.length, url }) }
      offset += text.length
    })
    paragraphs.push(ranges)
  }
  if (!content.size || content.firstChild?.isInline) collect(content)
  else content.forEach(node => collect(node.content))
  return paragraphs
}
function appendReplacement(edits: WordEdit[], edit: Extract<WordEdit, { type: 'replaceRange' }>, content: Fragment, original: ProseMirrorNode, htmlPaste = false) {
  edits.push(edit)
  if (!content.size) return
  // The OOXML writer inserts runs beside the character on the right, inside
  // its link. PM can replace that link or insert plain text at its boundary.
  const inherited = htmlPaste ? undefined : hyperlinkOf(original.childAfter(edit.start.offset).node)
  for (const [index, ranges] of replacementHyperlinks(content).entries()) for (const range of ranges) {
    if (range.url === inherited) continue
    const offset = index === 0 ? edit.start.offset : 0
    edits.push({ type: 'hyperlink', index: edit.start.paragraph + index, from: offset + range.from, to: offset + range.to, url: range.url })
  }
}

/** Translate each PM step against its own before-document, keeping sequential OOXML indices exact. */
export function wordTransactionEdits(transaction: Transaction): WordEdit[] {
  const edits: WordEdit[] = []
  let prefix: { paragraphs: WordParagraph[]; ordinal: number; end: number } | undefined
  transaction.steps.forEach((step, stepIndex) => {
    const before = transaction.docs[stepIndex]
    // Replace All walks backwards. A closed text slice inside one paragraph
    // leaves the structure and every position before the edited range intact.
    if (step instanceof ReplaceStep && !step.slice.openStart && !step.slice.openEnd
      && (!step.slice.size || step.slice.content.firstChild?.isText)
      && transaction.getMeta(wordHtmlPasteMeta) !== stepIndex && transaction.getMeta(wordParagraphSplitMeta) !== stepIndex) {
      if (!prefix || step.to > prefix.end) {
        const paragraphs = wordParagraphs(before)
        prefix = { paragraphs, ordinal: paragraphs.length - 1, end: before.content.size }
      }
      while (prefix.ordinal >= 0 && prefix.paragraphs[prefix.ordinal].from > step.from) prefix.ordinal--
      const paragraph = prefix.paragraphs[prefix.ordinal]
      if (paragraph && step.to <= paragraph.to) {
        if (!paragraph.node.attrs.editable) throw new Error('此范围包含只读的域、修订或复杂文字结构，尚未应用。')
        const position = (pos: number) => ({ paragraph: paragraph.index, offset: pos - paragraph.from })
        appendReplacement(edits, { type: 'replaceRange', start: position(step.from), end: position(step.to), paragraphs: [{ runs: inlineRuns(step.slice.content) }] }, step.slice.content, paragraph.node)
        prefix.end = step.from
        return
      }
    }
    prefix = undefined
    const after = transaction.docs[stepIndex + 1] ?? transaction.doc, data = step.toJSON()
    const oldParagraphs = wordParagraphs(before), newParagraphs = wordParagraphs(after)
    if (JSON.stringify(skeleton(before)) !== JSON.stringify(skeleton(after))) throw new Error('原件表格和复杂对象的结构尚未改变；可继续编辑其中的文字。')
    if (data.stepType === 'addMark' || data.stepType === 'removeMark') {
      const flag = data.mark?.type as typeof docxTextStyleKeys[number]
      if (!docxTextStyleKeys.includes(flag)) throw new Error('此文字格式尚未支持。')
      const style: DocxTextStyle = flags.includes(flag as typeof flags[number]) ? { [flag]: data.stepType === 'addMark' }
        : { [flag]: data.stepType === 'addMark' ? data.mark.attrs.value : resetTextValues[flag as typeof valueKeys[number]] }
      for (const paragraph of oldParagraphs) {
        const from = Math.max(data.from, paragraph.from), to = Math.min(data.to, paragraph.to)
        if (to <= from) continue
        if (!paragraph.node.attrs.editable) throw new Error(paragraph.node.attrs.notice ?? '此原件结构暂不可编辑。')
        edits.push({ type: 'textStyle', index: paragraph.index, from: from - paragraph.from, to: to - paragraph.from, style })
      }
      return
    }
    if (data.stepType === 'replaceAround' && oldParagraphs.length === newParagraphs.length && oldParagraphs.every((paragraph, index) => paragraph.node.content.eq(newParagraphs[index].node.content))) {
      for (const [ordinal, paragraph] of oldParagraphs.entries()) {
        const previous = paragraph.node.attrs.style as DocxParagraphStyle, next = newParagraphs[ordinal].node.attrs.style as DocxParagraphStyle
        const style: DocxParagraphStyle = {}
        if (previous.heading !== next.heading) style.heading = next.heading ?? 'Normal'
        if (previous.alignment !== next.alignment) style.alignment = next.alignment ?? 'left'
        for (const key of docxParagraphPropertyKeys.filter(key => key !== 'heading' && key !== 'alignment')) if (previous[key] !== next[key] && next[key] !== undefined) Object.assign(style, { [key]: next[key] })
        if (Object.keys(style).length) edits.push({ type: 'paragraphStyle', index: paragraph.index, style })
      }
      return
    }
    if (data.stepType !== 'replace') throw new Error('此次结构操作尚未支持，当前输入仍保留。')
    const content = Fragment.fromJSON(wordEditorSchema, data.slice?.content ?? [])
    const paragraphs = replacementParagraphs(content)
    const candidates = (position: number) => oldParagraphs.filter(paragraph => position >= paragraph.pos && position <= paragraph.to + 1)
      .map(paragraph => ({ ...paragraph, offset: Math.max(0, Math.min(paragraph.node.content.size, position - paragraph.from)) }))
    let matched = false
    for (const start of candidates(data.from)) for (const end of candidates(data.to)) {
      const firstOrdinal = oldParagraphs.findIndex(paragraph => paragraph.pos === start.pos), lastOrdinal = oldParagraphs.findIndex(paragraph => paragraph.pos === end.pos)
      if (matched || start.index > end.index || oldParagraphs.length - (lastOrdinal - firstOrdinal) + paragraphs.length - 1 !== newParagraphs.length) continue
      const texts = paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join(''))
      texts[0] = start.node.textContent.slice(0, start.offset) + texts[0]
      texts[texts.length - 1] += end.node.textContent.slice(end.offset)
      const expected = [...oldParagraphs.slice(0, firstOrdinal).map(paragraph => paragraph.node.textContent), ...texts, ...oldParagraphs.slice(lastOrdinal + 1).map(paragraph => paragraph.node.textContent)]
      if (!expected.every((text, index) => text === newParagraphs[index].node.textContent)) continue
      const selected = oldParagraphs.slice(firstOrdinal, lastOrdinal + 1)
      if (selected.some(paragraph => !paragraph.node.attrs.editable)) throw new Error('此范围包含只读的域、修订或复杂文字结构，尚未应用。')
      if ((start.index !== end.index || paragraphs.length > 1) && (start.parent !== end.parent || selected.some(paragraph => !canRestructureWordParagraph(paragraph.node)))) throw new Error('此范围含受保护结构或跨越表格单元格；可修改段内文字，不能直接合并或拆分。')
      let replacement = paragraphs
      const htmlPaste = transaction.getMeta(wordHtmlPasteMeta) === stepIndex
      if (htmlPaste) {
        const final = wordParagraphs(transaction.doc)
        if (final.length !== newParagraphs.length || final.some((paragraph, index) => paragraph.node.textContent !== newParagraphs[index].node.textContent)) throw new Error('粘贴事务含其他文字变更，尚未应用。')
        const firstStyle = final[firstOrdinal].node.attrs.style as DocxParagraphStyle
        replacement = paragraphs.map((paragraph, index) => {
          const inherited = index === 0 ? start.node.attrs.style : index === paragraphs.length - 1 ? end.node.attrs.style : firstStyle
          const style = paragraphDifference(inherited, final[firstOrdinal + index].node.attrs.style)
          return { runs: paragraph.runs.map(run => ({ ...run, style: { color: 'auto', highlight: 'none', ...run.style } })), ...(Object.keys(style).length ? { style } : {}) }
        })
      }
      const listSplit = transaction.getMeta(wordParagraphSplitMeta) === stepIndex
      if (listSplit) {
        if (data.from !== data.to || start.index !== end.index || paragraphs.length !== 2 || paragraphs.some(paragraph => paragraph.runs.length || JSON.stringify(paragraph.style) !== JSON.stringify(start.node.attrs.style))) {
          throw new Error('列表续写无法安全映射到原件段落，尚未应用。')
        }
      }
      // Plain text and list splits inherit pPr in the range writer. Reapplying the
      // displayed list kind would assign a new numId and discard the original start.
      if (listSplit || (!htmlPaste && transaction.getMeta('paste'))) {
        replacement = paragraphs.map(paragraph => ({ runs: paragraph.runs }))
      }
      appendReplacement(edits, { type: 'replaceRange', start: { paragraph: start.index, offset: start.offset }, end: { paragraph: end.index, offset: end.offset }, paragraphs: replacement }, content, start.node, htmlPaste)
      matched = true
    }
    if (!matched) throw new Error('此次编辑无法安全映射到原件段落，尚未应用。')
  })
  return edits
}
