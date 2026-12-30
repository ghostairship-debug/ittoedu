import { children, descendants, NS, replaceTextRange, textOf } from './officePackage'
import { rewriteAroundLinks } from './inlineLinks'

function* paragraphFragments(paragraph: Element) {
  for (const node of descendants(paragraph, NS.drawing, '*')) {
    if (node.localName === 'br') yield { run: node, text: '\n' }
    if (node.localName === 't') yield { run: node.parentNode as Element, text: node.textContent ?? '' }
  }
}

export function paragraphText(paragraph: Element): string {
  return Array.from(paragraphFragments(paragraph), fragment => fragment.text).join('')
}

interface RunSpan { run: Element; start: number; text: string }

function runChanges(spans: RunSpan[], text: string) {
  const original = spans.map(span => span.text)
  if (original.join('') === text) return []
  // Keep unchanged runs on both sides, including their styles and click actions.
  let first = 0, last = spans.length - 1
  while (first < last && text.startsWith(original[first])) {
    text = text.slice(original[first].length)
    first++
  }
  while (last > first && text.endsWith(original[last])) {
    text = text.slice(0, text.length - original[last].length)
    last--
  }
  // Inserting at the junction of two intact runs inherits the preceding
  // style. Never extend an existing hyperlink to newly typed text.
  if (first > 0 && first === last && text.endsWith(original[first]) && original[first]
    && !descendants(spans[first - 1].run, NS.drawing, 'hlinkClick').length) {
    return [{ ...spans[first - 1], next: original[first - 1] + text.slice(0, -original[first].length) }]
  }
  return spans.slice(first, last + 1).map((span, index) => ({ ...span, next: index === 0 ? text : '' }))
}

function applyRunChanges(changes: ReturnType<typeof runChanges>) {
  for (const { run, start, text, next } of changes) {
    if (text !== next) replaceTextRange(run, NS.drawing, start, text.length, next)
  }
}

function replaceRuns(runs: Element[], text: string): void {
  const spans = runs.map(run => ({ run, start: 0, text: textOf(run, NS.drawing) }))
  applyRunChanges(runChanges(spans, text))
}

function replaceLinkedRuns(runs: Element[], text: string) {
  return runs.length > 1 && rewriteAroundLinks(runs, NS.drawing, text, hasLink,
    (group, value) => replaceRuns(children(group, NS.drawing, 'r'), value))
}

/** Match the exact text exposed by inspection. Edit only overlapping run slices
 * so a match at a style boundary never inherits the preceding run's link. */
export function replacePptxPhrase(body: Element, paragraphs: Element[], from: string, to: string): boolean {
  if (!from) throw new Error('PPT 局部替换的原文不能为空')
  const fragments = paragraphs.flatMap((paragraph, i) =>
    i ? [{ run: body, text: '\n' }, ...paragraphFragments(paragraph)] : [...paragraphFragments(paragraph)])
  const original = fragments.map(fragment => fragment.text).join('')
  const start = original.indexOf(from)
  if (start < 0) throw new Error('PPT 目标中未找到原文，请重新读取并逐字指定')
  if (original.lastIndexOf(from) !== start) throw new Error('PPT 目标中的原文不唯一，请补充上下文或指定段落')
  to = to.replace(/\r\n/g, '\n')
  if (from === to) return false

  const lines = from.split('\n').map((): RunSpan[] => [])
  const replacements = to.split('\n')
  if (lines.length !== replacements.length) throw new Error('PPT 局部替换须保留换行数，调整段落请用整段文本修改')
  let cursor = 0, line = 0
  for (const { run, text } of fragments) {
    let left = Math.max(0, start - cursor)
    const right = Math.min(text.length, start + from.length - cursor)
    cursor += text.length
    if (left >= right) continue
    text.slice(left, right).split('\n').forEach((piece, i) => {
      if (i) line++
      if (piece) lines[line].push({ run, start: left, text: piece })
      left += piece.length + 1
    })
  }
  const changes = lines.map((spans, i) => {
    if (!spans.length && replacements[i]) throw new Error('PPT 局部替换不能在空白行插入文字，请用整段文本修改')
    return runChanges(spans, replacements[i])
  })
  if (changes.flat().some(({ run }) => run.localName !== 'r')) throw new Error('PPT 原文包含自动域，不能替换自动域内容')
  const end = start + from.length
  if (lines.length > 1 && (!start || original[start - 1] === '\n') && (end === original.length || original[end] === '\n')
    && lines.some(spans => spans.some(({ run }) => hasLink(run)))
    && moveIntactLines(paragraphs, replacements, original.slice(0, start).split('\n').length - 1)) return true
  // A literal newline inside a:t can put two slices in the same run.
  for (let i = lines.length - 1; i >= 0; i--) {
    const spans = lines[i]
    if (!changes[i].length) continue
    if (spans.length > 1 && spans.every(({ run }) => run.localName === 'r' && !textOf(run, NS.drawing).includes('\n'))) {
      const first = spans[0], last = spans.at(-1)!
      const prefix = textOf(first.run, NS.drawing).slice(0, first.start)
      const suffix = textOf(last.run, NS.drawing).slice(last.start + last.text.length)
      if (replaceLinkedRuns(spans.map(span => span.run), prefix + replacements[i] + suffix)) continue
    }
    applyRunChanges(changes[i].reverse())
  }
  return true
}

function replaceLine(paragraph: Element, runs: Element[], before: Element | null, text: string): void {
  if (!runs.length) {
    if (!text) return
    const run = paragraph.ownerDocument.createElementNS(NS.drawing, 'a:r')
    run.appendChild(paragraph.ownerDocument.createElementNS(NS.drawing, 'a:t'))
    paragraph.insertBefore(run, before)
    runs.push(run)
  }
  // Match only labels unique in both texts. Repeated labels can point to different slides.
  const original = runs.map(run => textOf(run, NS.drawing)).join('')
  if (original === text) return
  if (replaceLinkedRuns(runs, text)) return
  let start = 0
  for (let index = 1; index < runs.length - 1; index++) {
    if (index === start || !descendants(runs[index], NS.drawing, 'hlinkClick').length) continue
    const label = textOf(runs[index], NS.drawing)
    const at = text.indexOf(label)
    if (!label || at < 0 || at !== text.lastIndexOf(label) || original.indexOf(label) !== original.lastIndexOf(label)) continue
    replaceRuns(runs.slice(start, index), text.slice(0, at))
    start = index + 1
    text = text.slice(at + label.length)
  }
  replaceRuns(runs.slice(start), text)
}

function protectedContent(node: Element) {
  return node.namespaceURI !== NS.drawing || node.localName === 'extLst' || node.localName === 'ext' ||
    node.localName === 'fld' || node.localName.startsWith('hlink')
}

function copyFormatting(props: Element) {
  const copy = props.cloneNode(true) as Element
  for (const node of descendants(copy, '*', '*')) {
    if (protectedContent(node)) node.parentNode!.removeChild(node)
  }
  return copy
}

// Inherit formatting at the end of the paragraph. A new line owns no
// actions or fields until the writer explicitly binds the supplied text.
function formattedParagraph(previous: Element, text: string) {
  const doc = previous.ownerDocument
  const paragraph = doc.createElementNS(NS.drawing, 'a:p')
  const props = children(previous, NS.drawing, 'pPr')[0]
  if (props) paragraph.appendChild(copyFormatting(props))
  const last = children(previous, NS.drawing, 'r').at(-1)
  const style = last && children(last, NS.drawing, 'rPr')[0]
  if (style || text) {
    const run = paragraph.appendChild(doc.createElementNS(NS.drawing, 'a:r'))
    if (style) run.appendChild(copyFormatting(style))
    const value = run.appendChild(doc.createElementNS(NS.drawing, 'a:t'))
    // Keep ordinary text in its native form so a concurrent notes edit can
    // still match an unchanged line after another line was inserted above it.
    replaceTextRange(run, NS.drawing, 0, 0, text)
    if (!/^\s|\s$/.test(text)) value.removeAttribute('xml:space')
  }
  const end = children(previous, NS.drawing, 'endParaRPr')[0]
  if (end) paragraph.appendChild(copyFormatting(end))
  return paragraph
}

type ParagraphEdit = { first: number; end: number; line: number; limit: number }
type ParagraphMatch = { source: number; at: number; length: number }

function positionsOf(values: string[], start: number, end: number) {
  const positions = new Map<string, number[]>()
  for (let i = start; i < end; i++) {
    const group = positions.get(values[i])
    if (group) group.push(i)
    else positions.set(values[i], [i])
  }
  return positions
}

// A soft break occupies a line in the editor but stays inside its paragraph
// in the file. Both text edits and action labels need the same line spans.
function* intactParagraphs(original: string[], lines: string[], span: ParagraphEdit, allowRepeated: boolean) {
  const { first, end, line, limit } = span
  if (first === end || line === limit) return
  const before = positionsOf(original, first, end), after = positionsOf(lines, line, limit)
  for (const [text, indices] of before) {
    if (!text || !allowRepeated && indices.length > 1) continue
    const block = text.split('\n')
    const starts = after.get(block[0])
    if (!starts) continue
    const targets = block.length === 1 ? starts : starts.filter(at => at + block.length <= limit
      && block.every((part, n) => lines[at + n] === part))
    if (targets.length !== indices.length) continue
    yield { indices, targets, length: block.length }
  }
}

function splitEdits(original: string[], lines: string[], span: ParagraphEdit, allowRepeated: boolean, moves: Map<number, number>) {
  const matches: ParagraphMatch[] = []
  for (const { indices, targets, length } of intactParagraphs(original, lines, span, allowRepeated)) {
    indices.forEach((source, n) => matches.push({ source, at: targets[n], length }))
  }
  return gapsBetweenMatches(span, matches, moves)
}

function gapsBetweenMatches(span: ParagraphEdit, matches: ParagraphMatch[], moves: Map<number, number>) {
  let { first, end, line, limit } = span
  // An intact paragraph that changed position keeps its own runs and actions.
  // Reserve the original slots so gaps can still be edited in source coordinates.
  const slots = matches.map(match => match.source).sort((a, b) => a - b)
  matches.sort((a, b) => a.at - b.at)
  if (matches.some((match, i) => i > 0 && match.at < matches[i - 1].at + matches[i - 1].length)) return [span]
  const edits: ParagraphEdit[] = []
  for (const [n, match] of matches.entries()) {
    const i = slots[n]
    if (match.source !== i) moves.set(i, match.source)
    if (first < i || line < match.at) edits.push({ first, end: i, line, limit: match.at })
    first = i + 1
    line = match.at + match.length
  }
  if (first < end || line < limit) edits.push({ first, end, line, limit })
  return edits
}

// Keep intact paragraphs in their original XML slots before editing the gaps.
// An action can move across another action even when one of the labels repeats.
function actionMatches(hasAction: (index: number) => boolean, original: string[], lines: string[], span: ParagraphEdit, prefix: number): ParagraphMatch[] {
  const intact = [...intactParagraphs(original, lines, span, true)]
  // Some lessons have a button while others use the same label as plain
  // text. Both occurrences occupy a slot in the section permutation.
  const linked = intact.filter(({ indices }) => indices.some(hasAction))
  if (!linked.some(({ indices }) => indices.length > 1)) return []

  const unique = new Map<number, number>()
  for (const { indices, targets } of intact) if (indices.length === 1) unique.set(indices[0], targets[0])
  const matches = new Map<number, number>()
  for (const { indices: rows, targets, length } of linked) {
    if (rows.length === 1) {
      matches.set(targets[0], rows[0])
      continue
    }

    // Each button ends a section. An intact, unique heading can identify its
    // section through a new prompt or repeated subtitle, irrespective of row.
    const section = new Map<number, { owner: number; source: number }>()
    rows.forEach((end, index) => {
      // An unchanged opening title belongs to the whole menu.
      for (let i = index ? rows[index - 1] + 1 : prefix; i < end; i++) {
        const at = unique.get(i)
        if (at !== undefined) section.set(at, { owner: index, source: i })
      }
    })
    const headings = new Map<number, number>()
    const order = targets.map((end, index) => {
      const start = index ? targets[index - 1] + length : 0
      const anchors: [number, number][] = []
      let owner: number | undefined
      for (let at = start; at < end; at++) {
        const anchor = section.get(at)
        if (!anchor) continue
        // Swapping a room or a duration alone does not move the lesson.
        if (owner !== undefined && owner !== anchor.owner) return index
        owner = anchor.owner
        if (owner !== index) anchors.push([at, anchor.source])
      }
      for (const [at, source] of anchors) headings.set(at, source)
      return owner ?? index
    })
    // A partial shift can simply be renumbering. Change the order of the
    // repeated actions only when each original section has exactly one owner.
    const permutation = new Set(order).size === rows.length
    if (permutation) for (const [at, source] of headings) matches.set(at, source)
    targets.forEach((at, index) => matches.set(at, rows[permutation ? order[index] : index]))
  }
  return [...matches].map(([at, source]) => ({ at, source, length: original[source].split('\n').length }))
}

function paragraphEdits(original: string[], lines: string[], hasAction: (index: number) => boolean) {
  const moves = new Map<number, number>()
  const full = { first: 0, end: original.length, line: 0, limit: lines.length }
  // Preserve intact paragraphs on either side of the edit, including their
  // actions and bindings. A new line above a chart value must not inherit it.
  let { first, end, line, limit } = full
  while (first < end) {
    const block = original[first].split('\n')
    if (!block.every((value, i) => value === lines[line + i])) break
    first++
    line += block.length
  }
  const actions = actionMatches(hasAction, original, lines, full, first)
  while (!actions.length && first < end) {
    const block = original[end - 1].split('\n')
    const start = limit - block.length
    if (start < line || !block.every((value, i) => value === lines[start + i])) break
    end--
    limit = start
  }
  // Keep unique paragraphs first. Within each gap only pair repeated labels
  // if every occurrence survives in order, never across an intact question.
  const gaps = actions.length ? gapsBetweenMatches(full, actions, moves) : [{ first, end, line, limit }]
  const edits = gaps.flatMap(gap => splitEdits(original, lines, gap, false, moves))
    .flatMap(gap => splitEdits(original, lines, gap, true, moves))
  return { edits, moves }
}

function hasLink(node: Element) {
  return descendants(node, NS.drawing, '*').some(child => child.localName.startsWith('hlink'))
}

// A reorder inside a paragraph can look like a text replacement. Reuse the
// section matching on visible lines, keeping the original breaks and paragraph
// properties in place. Move all runs together, including any unlinked suffix.
function moveIntactLines(paragraphs: Element[], lines: string[], firstLine?: number) {
  const all: { paragraph: Element; runs: Element[]; before: Element | null }[] = []
  for (const paragraph of paragraphs) {
    let runs: Element[] = []
    for (const node of children(paragraph, NS.drawing, '*')) {
      if (node.localName === 'r' || node.localName === 'fld') runs.push(node)
      if (node.localName === 'br') {
        all.push({ paragraph, runs, before: node })
        runs = []
      }
    }
    all.push({ paragraph, runs, before: children(paragraph, NS.drawing, 'endParaRPr')[0] ?? null })
  }
  const rows = firstLine === undefined ? all : all.slice(firstLine, firstLine + lines.length)
  if (firstLine !== undefined && all.some(row => row.runs.some(run => textOf(run, NS.drawing).includes('\n')))) return false
  if (rows.length !== lines.length) return false
  const original = rows.map(row => row.runs.map(run => textOf(run, NS.drawing)).join(''))
  const { moves, edits } = paragraphEdits(original, lines, i => rows[i].runs.some(hasLink))
  const order = rows.map((_, i) => moves.get(i) ?? i)
  // In a same-size reorder, one deleted slot and one inserted slot leave
  // exactly one possible owner for a renamed line. Keep the other matches.
  if (edits.length === 2) {
    const removed = edits.find(e => e.end === e.first + 1 && e.limit === e.line)
    const added = edits.find(e => e.first === e.end && e.limit === e.line + 1)
    if (removed && added) order.splice(added.line, 0, ...order.splice(removed.first, 1))
  }
  if (order.every((source, i) => source === i)) return false
  const changed: number[] = []
  for (const [i, line] of lines.entries()) {
    const source = order[i]
    if (original[source] === line) continue
    if (rows[source].runs.some(run => run.localName === 'fld')) return false
    changed.push(i)
  }
  if (changed.length > 1 && changed.some(i => i !== order[i] || rows[i].runs.some(hasLink))) return false
  for (const [i, source] of order.entries()) {
    if (source === i) continue
    const { paragraph, before } = rows[i]
    for (const run of rows[source].runs) paragraph.insertBefore(run, before)
  }
  for (const i of changed) {
    const { paragraph, before } = rows[i]
    replaceLine(paragraph, rows[order[i]].runs, before, lines[i])
  }
  return true
}

export function replaceParagraphs(body: Element, paragraphs: Element[], text: string, singleParagraph: boolean): boolean {
  if (!paragraphs.length) throw new Error('PPT 目标没有可编辑文本段落')
  const original = paragraphs.map(paragraphText)
  text = text.replace(/\r\n/g, '\n')
  if (original.join('\n') === text) return false
  const lines = text.split('\n')
  const { edits, moves } = paragraphEdits(original, lines, i => hasLink(paragraphs[i]))
  const soft = original.some(value => value.includes('\n'))
  const changes = edits.map(edit => {
    const changed = paragraphs.slice(edit.first, edit.end), count = edit.limit - edit.line
    const keepBreaks = count === changed.reduce((total, p) => total + 1 + children(p, NS.drawing, 'br').length, 0)
    return { ...edit, changed, count, keepBreaks }
  })
  const ordered = moves.size ? paragraphs.map((p, i) => paragraphs[moves.get(i) ?? i]) : paragraphs
  function moveParagraphs() {
    // Work backwards so the next XML node is already in its final slot.
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (ordered[i] === paragraphs[i]) continue
      paragraphs[i] = ordered[i]
      body.insertBefore(paragraphs[i], paragraphs[i + 1] ?? null)
    }
  }

  // Move whole paragraphs with their formatting if the edited gaps still fit.
  // Otherwise resolve the full visible order across the original breaks.
  const aligned = changes.every(edit => edit.keepBreaks)
  if (soft && changes.length && moveIntactLines(aligned ? ordered : paragraphs, lines)) {
    if (aligned) moveParagraphs()
    return true
  }
  for (const { changed, count, keepBreaks } of changes) {
    if (changed.some(paragraph => descendants(paragraph, NS.drawing, 'fld').length)) throw new Error('目标含幻灯片自动域，不能用普通文本替换')
    if (!keepBreaks && singleParagraph && count > changed.length) throw new Error('段落局部修改不能增加段落；请修改整个文本形状')
    if (changed.slice(count).some(p => descendants(p, '*', '*').some(protectedContent)))
      throw new Error('要删除的段落含引用、链接或扩展内容，请先处理这些段落。')
  }
  moveParagraphs()
  for (const edit of changes.reverse()) {
    const { first, limit, keepBreaks } = edit
    let { end, line } = edit
    if (moves.size && soft && keepBreaks && moveIntactLines(paragraphs.slice(first, end), lines.slice(line, limit))) continue
    const retained = first + limit - line
    if (retained < end) {
      for (const extra of paragraphs.splice(retained, end - retained)) body.removeChild(extra)
      end = retained
    }
    for (let i = first; i < end; i++) {
      const paragraph = paragraphs[i]
      let runs: Element[] = []
      for (const node of children(paragraph, NS.drawing, '*')) {
        if (node.localName === 'r') runs.push(node)
        if (node.localName === 'br') {
          if (!keepBreaks) { paragraph.removeChild(node); continue }
          replaceLine(paragraph, runs, node, lines[line++])
          runs = []
        }
      }
      replaceLine(paragraph, runs, children(paragraph, NS.drawing, 'endParaRPr')[0] ?? null, lines[line++] ?? '')
    }
    while (line < limit) {
      const paragraph = formattedParagraph(paragraphs[end - 1] ?? paragraphs[0], lines[line++])
      body.insertBefore(paragraph, paragraphs[end] ?? null)
      paragraphs.splice(end++, 0, paragraph)
    }
  }
  return true
}
