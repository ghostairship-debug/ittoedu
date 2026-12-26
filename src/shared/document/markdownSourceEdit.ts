import { parseDocumentMarkdown, serializeDocumentMarkdown, serializeMarkdownInline, type MarkdownDocument, type MarkdownOptions, type MarkdownParseResult } from './markdown'
import { documentTextSlots, type DocumentBlock, type FlowInline, type FlowTextContent } from './content'
import type { MarkdownBlockMap, MarkdownSourceMap, SlotMap } from './markdownSourceMap'
type Edit = { from: number; to: number; insert: string }
const stable = (value: unknown, omitFormulaIds = false): string => JSON.stringify(value, (key, item) => {
  if (omitFormulaIds && key === 'formulaId') return undefined
  return item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item
})
function comparable(block: DocumentBlock): unknown {
  const result: Record<string, unknown> = { ...block }
  if (block.type !== 'course-instance') delete result.id
  if (block.type === 'list') result.items = block.items.map(item => item.content)
  if (block.type === 'table') {
    result.columns = block.columns.map(({ header, textAlign }) => ({ header, textAlign }))
    result.rows = block.rows.map(row => block.columns.map(column => row.cells[column.id]))
  }
  if (block.type === 'section') result.blocks = block.blocks.map(comparable)
  if (block.type === 'course-instance' && block.blocks !== undefined) result.blocks = block.blocks.map(comparable)
  return result
}
export function sameMarkdownContent(a: MarkdownDocument, b: MarkdownDocument) {
  const left = a.content.blocks, right = b.content.blocks
  return left.length === right.length && left.every((block, i) =>
    block === right[i] || stable(comparable(block), true) === stable(comparable(right[i]!), true))
}
function atoms(content: FlowTextContent): FlowInline[] { return content.inlines.flatMap<FlowInline>(inline => inline.type === 'text' ? Array.from(inline.text, text => ({ ...inline, text })) : [inline]) }
const meta = (atom: FlowInline | undefined) => atom?.type === 'text' ? stable({ ...atom, text: '' }) : ''
function structureWithoutText(block: DocumentBlock): string {
  const copy = structuredClone(block)
  for (const slot of documentTextSlots(copy)) slot.content.inlines = []
  return stable(copy)
}
function slotEdit(source: string, slot: SlotMap | undefined, before: FlowTextContent, after: FlowTextContent, preferStandardFormatting?: boolean): Edit | null {
  if (!slot) return null
  const old = atoms(before), next = atoms(after), units = slot.units
  if (units.length !== old.length) return null
  let from = 0, oldEnd = old.length, newEnd = next.length
  while (from < oldEnd && from < newEnd && stable(old[from]) === stable(next[from])) from++
  while (oldEnd > from && newEnd > from && stable(old[oldEnd - 1]) === stable(next[newEnd - 1])) { oldEnd--; newEnd-- }
  if (from === oldEnd && from === newEnd) return null
  if (from > 0 && units[from]?.from === units[from - 1]?.from || oldEnd < units.length && oldEnd > 0 && units[oldEnd]?.from === units[oldEnd - 1]?.from) return null
  const start = units[from]?.from ?? units.at(-1)?.to ?? slot.from
  const end = oldEnd > from ? units[oldEnd - 1]?.to : start
  if (start === undefined || end === undefined) return null
  const inserted = next.slice(from, newEnd), removed = old.slice(from, oldEnd)
  const context = removed[0] ?? old[from - 1] ?? old[from]
  const inherited = context?.type === 'text' && removed.every(value => meta(value) === meta(context)) && inserted.every(value => meta(value) === meta(context))
  let insert = inherited && context.code ? inserted.map(value => value.type === 'text' ? value.text : '').join('')
    : serializeMarkdownInline({ inlines: inherited ? inserted.map(value => ({ type: 'text', text: value.type === 'text' ? value.text : '' })) : inserted }, preferStandardFormatting)
  if (insert.includes('\n')) {
    const lineStart = source.lastIndexOf('\n', start - 1) + 1
    const prefix = source.slice(lineStart, start).match(/^( {0,3}>[ \t]?|[ \t]*(?:[-+*]|\d+[.)])[ \t]+)/)?.[0]
    if (prefix) insert = insert.replace(/\n/g, '\n' + (prefix.includes('>') ? prefix : ' '.repeat(prefix.length)))
  }
  return { from: start, to: end, insert }
}
function blockSource(block: DocumentBlock, resources: MarkdownDocument['resources'], map: MarkdownSourceMap, preferStandardFormatting?: boolean) {
  if(block.type==='list') {
    const slots=map.blocks.find(value=>value.blockId===block.id)?.slots
    if(slots?.some(slot=>(slot.depth ?? 0)>0)) {
      let depth=0,ordered=block.ordered
      const ordinals = new Map<number, number>()
      const indents = new Map<number, string>([[0, '']])
      return block.items.map(item=>{const slot=slots.find(slot=>slot.key===`item:${item.id}`),previousDepth=depth;depth=slot?.depth ?? depth;ordered=slot?.ordered ?? ordered
        for(const level of ordinals.keys()) if(level>depth || depth>previousDepth && level>=depth) ordinals.delete(level)
        const ordinal=ordinals.get(depth) ?? slot?.ordinal ?? (depth===0 ? block.start ?? 1 : 1)
        if(ordered) ordinals.set(depth,ordinal+1); else ordinals.delete(depth)
        const marker=ordered ? `${ordinal}.`:'-',indent=indents.get(depth) ?? '  '.repeat(depth)
        indents.set(depth+1,indent+' '.repeat(marker.length+1))
        return `${indent}${marker} ${serializeMarkdownInline(item.content, preferStandardFormatting)}`}).join('\n')
    }
  }
  return serializeDocumentMarkdown({ content: { blocks: [block] }, resources }, 'file', preferStandardFormatting)
    .replace(/<!--cw:(?:item|row|column) [^\n]*?-->/g, '').replace(/\n$/, '')
}
function apply(source: string, edits: Edit[]) { for (const edit of edits.sort((a, b) => b.from - a.from || b.to - a.to)) source = source.slice(0, edit.from) + edit.insert + source.slice(edit.to); return source }
function codeSourceEdit(source: string, map: MarkdownBlockMap | undefined, before: DocumentBlock, after: DocumentBlock, options: MarkdownOptions): Edit | null {
  if (!map || before.type !== 'code' || after.type !== 'code' || before.language !== after.language) return null
  let body = map.from
  if (!map.rawSource) {
    // Patch the author's fenced body, leaving the opening line, language and
    // closing fence intact. An explicit block header isn't an ordinary fence.
    if (options.target !== 'file' || !options.preferStandardFormatting) return null
    const opening = /^ {0,3}(?:`{3,}|~{3,})([^\r\n]*)(\r\n?|\n)/.exec(source.slice(map.from, map.to))
    if (!opening || opening[1]!.trim() === 'cw-object-v1') return null
    body += opening[0].length
    if (!before.code && !/[\r\n]/.test(source[body]!)) {
      const newline = opening[2]!
      return { from: body, to: body, insert: after.code.replace(/\r\n?|\n/g, newline) + newline }
    }
  }
  let from = 0, oldEnd = before.code.length, newEnd = after.code.length
  while (from < oldEnd && from < newEnd && before.code[from] === after.code[from]) from++
  while (oldEnd > from && newEnd > from && before.code[oldEnd - 1] === after.code[newEnd - 1]) { oldEnd--; newEnd-- }
  const originalOffset = (normalized: number) => {
    let offset = body
    for (let n = 0; n < normalized; n++, offset++) if (source[offset] === '\r' && source[offset + 1] === '\n') offset++
    return offset
  }
  const newline = source.slice(map.from, map.to).match(/\r\n|\r|\n/)?.[0] ?? source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  return { from: originalOffset(from), to: originalOffset(oldEnd), insert: after.code.slice(from, newEnd).replace(/\r\n?|\n/g, newline) }
}
export function editMarkdownSource(source: string, before: MarkdownDocument, after: MarkdownDocument, map: MarkdownSourceMap, options: MarkdownOptions): string {
  return prepareMarkdownEdit(source, before, after, map, options).source
}

type PreparedEdit = { source: string; parsed?: Extract<MarkdownParseResult, { status: 'valid' }>; matches?: boolean }

/** Preserve every untouched source byte. Keep the accepted parse for the editor
 * so the same text need not be parsed and checked again on every keystroke. */
export function prepareMarkdownEdit(source: string, before: MarkdownDocument, after: MarkdownDocument, map: MarkdownSourceMap, options: MarkdownOptions): PreparedEdit {
  if (sameMarkdownContent(before, after)) return { source }
  const edits: Edit[] = [], oldBlocks = before.content.blocks, blocks = after.content.blocks
  const spansById = new Map(map.blocks.map(span => [span.blockId, span]))
  const oldById = new Map(oldBlocks.map((block, index) => [block.id, { block, index, span: spansById.get(block.id) }]))
  const nextById = new Map(blocks.map(block => [block.id, block]))
  let local = oldBlocks.length === blocks.length && oldBlocks.every((block, index) => block.id === blocks[index].id && block.type === blocks[index].type)
  if (local) for (let index = 0; index < blocks.length; index++) {
    const old = oldBlocks[index], next = blocks[index]
    if (stable(old) === stable(next)) continue
    const oldSlots = documentTextSlots(old), newSlots = documentTextSlots(next), blockMap = map.blocks.find(value => value.blockId === old.id)
    const codeEdit = codeSourceEdit(source, blockMap, old, next, options)
    if (codeEdit) { edits.push(codeEdit); continue }
    // Slot patches cover text only. Keep simultaneous heading/metadata/child
    // changes on the structural path even when a raw repair changes its model.
    if (structureWithoutText(old) !== structureWithoutText(next)) { local = false; break }
    const patches: Edit[] = []
    if (oldSlots.length !== newSlots.length || !oldSlots.length) { local = false; break }
    for (const slot of oldSlots) {
      const updated = newSlots.find(value => value.key === slot.key)
      if (!updated) { local = false; break }
      if (stable(slot.content) === stable(updated.content)) continue
      const edit = slotEdit(source, blockMap?.slots.find(value => value.key === slot.key), slot.content, updated.content, options.preferStandardFormatting)
      if (!edit) { local = false; break }; patches.push(edit)
    }
    edits.push(...patches)
  }
  // Repairing a raw fragment can turn it into several rendered blocks. Its source
  // edit is authoritative; the old code projection is not the expected new model.
  const repairingSource = oldBlocks.some(old => {
    const next = nextById.get(old.id), span = oldById.get(old.id)?.span
    return span?.rawSource && next && stable(old) !== stable(next) && codeSourceEdit(source, span, old, next, options)
  })
  const accept = (candidate: string): PreparedEdit | undefined => {
    const parsed = parseDocumentMarkdown(candidate, options)
    if (parsed.status !== 'valid') return
    if (repairingSource) return { source: candidate, parsed }
    if (sameMarkdownContent(parsed.document, after)) return { source: candidate, parsed, matches: true }
  }
  if (local) {
    const result = accept(apply(source, edits))
    if (result) return result
  }
  let first = 0, oldLast = oldBlocks.length, newLast = blocks.length
  while (first < oldLast && first < newLast && stable(oldBlocks[first]) === stable(blocks[first])) first++
  while (oldLast > first && newLast > first && stable(oldBlocks[oldLast - 1]) === stable(blocks[newLast - 1])) { oldLast--; newLast-- }
  const start = map.blocks[first]?.from ?? source.length
  const end = oldLast > first ? map.blocks[oldLast - 1].to : start
  const newline = source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  const pieces = blocks.slice(first, newLast).map(block => {
    const prior = oldById.get(block.id), index = prior?.index ?? -1, old = prior?.block, span = prior?.span
    if (old && span && stable(old) === stable(block)) return { index, text: source.slice(span.from, span.to) }
    const rawEdit = old && codeSourceEdit(source, span, old, block, options)
    if (rawEdit && span) return { index, text: source.slice(span.from, rawEdit.from) + rawEdit.insert + source.slice(rawEdit.to, span.to) }
    const ending = span ? source.slice(span.from, span.to).match(/(?:\r\n|\r|\n)+$/)?.[0] ?? '' : newline
    let text = blockSource(block, after.resources, map, options.preferStandardFormatting)
    let interstitial = ''
    if (block.type === 'list' && old && old.type !== 'list') {
      const consumed = map.blocks.slice(index, index + block.items.length)
      if (consumed.length === block.items.length && consumed.slice(1).every(value => !nextById.has(value.blockId))) {
        // Non-rendered definitions between paragraphs must survive when the paragraphs become one list.
        for (let i = 1; i < consumed.length; i++) {
          const gap = source.slice(consumed[i - 1].to, consumed[i].from)
          if (gap.trim()) interstitial += gap
        }
        // Markdown joins lists with equal delimiters even across blank lines. Change only the new list.
        const delimiter = (at: number) => {
          const span = map.blocks[at]
          return oldBlocks[at]?.type === 'list' && span ? /^ {0,3}(?:\d+([.)])|([-*+]))\s/.exec(source.slice(span.from, span.to))?.slice(1).find(Boolean) : undefined
        }
        const previous = delimiter(index - 1), following = delimiter(index + consumed.length)
        const available = (block.ordered ? ['.', ')'] : ['-', '*', '+']).filter(mark => mark !== following)
        const marker = available.find(mark => mark !== previous) ?? available[0]
        let item = 0
        text = text.replace(/^(?:(\d+)\.|-) (.*)$/gm, (_line, number, content) => {
          const span = consumed[item++], raw = source.slice(span.from, span.to)
          const preserve = options.preferStandardFormatting && oldById.get(span.blockId)?.block.type === 'paragraph' && !/[\r\n]/.test(raw)
          return (number ?? '') + marker + ' ' + (preserve ? raw : content)
        })
      }
    }
    return { index, text: text.replace(/\n/g, newline) + interstitial + ending }
  })
  let body = ''
  pieces.forEach((piece, index) => {
    const previous = pieces[index - 1]
    if (previous) {
      if (previous.index >= 0 && piece.index === previous.index + 1) body += source.slice(map.blocks[previous.index].to, map.blocks[piece.index].from)
      else { const count = body.match(/(?:\r\n|\r|\n)+$/)?.[0].match(/\r\n|\r|\n/g)?.length ?? 0; body += newline.repeat(Math.max(0, 2 - count)) }
    }
    body += piece.text
  })
  let insertion = body
  if (oldLast === first && body) {
    const beforeCount = source.slice(0, start).match(/(?:\r\n|\r|\n)+$/)?.[0].match(/\r\n|\r|\n/g)?.length ?? 0
    if (start > 0) insertion = newline.repeat(Math.max(0, 2 - beforeCount)) + insertion
    if (start < source.length) { const count = insertion.match(/(?:\r\n|\r|\n)+$/)?.[0].match(/\r\n|\r|\n/g)?.length ?? 0; insertion += newline.repeat(Math.max(0, 2 - count)) }
  }
  const candidate = source.slice(0, start) + insertion + source.slice(end)
  const result = accept(candidate)
  if (!result) {
    if (options.preferStandardFormatting) return prepareMarkdownEdit(source, before, after, map, { ...options, preferStandardFormatting: false })
    throw new Error('这次正文结构无法完整对应源文，输入仍保留；请撤销该步后重试。')
  }
  return result
}
