import { readerMathFields } from '../../document/readerMath'
import { renderDocumentMath } from '../../document/render'
import { applyHtmlSourceEdit } from '../htmlSourceEdits'
import { escapeHtmlText } from '../htmlSourceEscaping'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlSourceToken } from '../htmlSourceScanner'

export type Passage = { source: string; from: number; to: number }
export type PassageNote = { from: number; to: number; quote: string; text: string; stale: boolean }
const noteStart = '<!--作者批注 '
const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
const noteComment = (quote: string, text: string, length: number, detached?: boolean) =>
  noteStart + literal({ quote, text, length, ...(detached && { detached: true }) }).replaceAll('-', '\\u002d') + '-->'

export function selectedPassage({ source, from, to }: Passage) {
  const text = source.slice(from, to)
  return scanHtmlSource(text).tokens.filter(t => t.kind === 'text')
    .map(t => decodeHtmlEntities(text.slice(t.span.start, t.span.end))).join('')
}

function checkRange({ source, from, to }: Passage, fill = false) {
  const { tokens } = scanHtmlSource(source)
  const text = tokens.some(t => t.kind === 'text' && from >= t.span.start && to <= t.span.end)
  const gap = from === to && tokens.some(t => t.kind === 'end-tag' && t.span.start === from)
  if (from > to || !(text || gap)) throw new Error('请将光标放在正文里，或只选同一段文字，保留原有格式和链接。')
  const { elements } = indexHtmlElements(source, tokens)
  if (elements.some(t => t.content.start <= from && t.content.end >= to &&
    (['math', 'pre', 'code', 'kbd', 'samp', 'svg', 'template'].includes(t.name) || fill && ['button', 'a', 'label'].includes(t.name))))
    throw new Error(fill ? '请选择控件和链接以外的正文。' : '请在可编辑的正文中插入公式。')
  if (Array.from(readerMathFields(source)).some(f => from < f.end && to > f.start))
    throw new Error('此处已有公式，请直接选中公式修改。')
}

// A standard HTML comment moves with its paragraph. Never recover a lost anchor
// by searching the entire manuscript for a possibly repeated quotation.
export function passageNotes(source: string): PassageNote[] {
  if (!source.includes(noteStart)) return []
  return scanHtmlSource(source).tokens.flatMap(({ kind, span }) => {
    if (kind !== 'comment' || !source.startsWith(noteStart, span.start)) return []
    try {
      const { quote, text, length, detached } = JSON.parse(source.slice(span.start + noteStart.length, span.end - 3))
      if (typeof quote !== 'string' || !quote || typeof text !== 'string' || !Number.isSafeInteger(length) || length < 1) return []
      const stale = detached === true || selectedPassage({ source, from: span.end, to: span.end + length }) !== quote
      return [{ from: span.start, to: span.end, quote, text, stale }]
    } catch { return [] }
  })
}

// A toolbar command may follow a cut and change notes explicitly. Restore only
// notes already missing *before* that command, including repeated identical ones.
export function reconcilePassageExtras(before: string, after: string, draft = after) {
  if (before === draft || !before.includes(noteStart)) return after
  const key = (note: PassageNote) => JSON.stringify([note.quote, note.text])
  const kept = new Map<string, number>()
  for (const note of passageNotes(draft)) kept.set(key(note), (kept.get(key(note)) ?? 0) + 1)
  let missing = ''
  for (const note of passageNotes(before)) {
    const n = kept.get(key(note)) ?? 0
    if (n) kept.set(key(note), n - 1)
    else missing += noteComment(note.quote, note.text, note.quote.length, true)
  }
  if (!missing) return after
  const end = scanHtmlSource(after).tokens.find(t => t.kind === 'end-tag' && (t.name === 'body' || t.name === 'html'))
  const at = end?.span.start ?? after.length
  return after.slice(0, at) + missing + after.slice(at)
}

export function writePassageNote(range: Passage, text: string | null, previous?: PassageNote, reattach = false) {
  let { source, from, to } = range
  let detached = false
  if (previous) {
    if (!passageNotes(source).some(note => note.from === previous.from && note.to === previous.to &&
      note.quote === previous.quote && note.text === previous.text)) throw new Error('该批注已变化，请重新选择。')
    const raw = source.slice(previous.from, previous.to)
    if (text !== null && !reattach) {
      from = previous.to
      const original = JSON.parse(raw.slice(noteStart.length, -3))
      to = from + original.length
      detached = original.detached === true
    }
    source = source.slice(0, previous.from) + source.slice(previous.to)
    if (text === null) return source
    const adjusted = (offset: number) => offset <= previous.from ? offset : Math.max(previous.from, offset - raw.length)
    from = adjusted(from)
    to = adjusted(to)
  }
  if (!text?.trim()) throw new Error('请填写批注。')
  const quote = previous && !reattach ? previous.quote : selectedPassage({ source, from, to })
  if (!quote.trim()) throw new Error('请先选中要批注的正文。')
  if (scanHtmlSource(source).tokens.some(t => t.span.start < from && from < t.span.end && t.kind !== 'text'))
    throw new Error('请重新选择正文。')
  const comment = noteComment(quote, text, to - from, detached)
  return source.slice(0, from) + comment + source.slice(from)
}

const attribute = (t: HtmlSourceToken | undefined, name: string) => t?.attributes?.find(a => a.name === name)?.decodedValue
export type PassageMath = { latex: string; display: boolean; description?: string; size?: number; color?: string; align?: string }

export function passageFormula({ source, from, to }: Passage) {
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  for (const field of readerMathFields(source)) {
    const holder = elements.find(node => node.name === 'span' && node.content.start === field.start && node.content.end === field.end)
    const tag = holder && tokens.find(t => t.span.start === holder.startTag.start)
    const wrapper = holder?.endTag && attribute(tag, 'role') === 'math' ? holder : undefined
    const start = wrapper?.full.start ?? field.start, end = wrapper?.full.end ?? field.end
    if (from < start || to > end || from === end) continue
    const style = wrapper && attribute(tag, 'style') || ''
    const size = /(?:^|;)\s*font-size:\s*([\d.]+)px/i.exec(style)?.[1]
    const color = /(?:^|;)\s*color:\s*(#[\da-f]{6})\b/i.exec(style)?.[1]
    const align = /(?:^|;)\s*text-align:\s*(center|left|right)\b/i.exec(style)?.[1]
    return { ...field, from: start, to: end, wrapper, description: wrapper && attribute(tag, 'aria-label'),
      ...(size && { size: Number(size) }), color, align }
  }
}

export function writePassageFormula(range: Passage, value: PassageMath) {
  const { source } = range
  const current = passageFormula(range)
  if (!current) checkRange(range)
  if (!value.latex.trim()) throw new Error('请填写公式。')
  renderDocumentMath(value.latex, value.display)
  const formula = (value.display ? '\\[' : '\\(') + escapeHtmlText(value.latex) + (value.display ? '\\]' : '\\)')
  const parsed = Array.from(readerMathFields(formula))
  if (parsed.length !== 1 || parsed[0].latex !== value.latex) throw new Error('公式内出现了结束标记，请核对 LaTeX。')
  const original = current?.wrapper
  let fragment = original ? source.slice(original.full.start, original.content.start) + formula +
    source.slice(original.content.end, original.full.end) : '<span role="math">' + formula + '</span>'
  const patch = (type: 'style' | 'attributes', changes: Record<string, string | null>) => {
    if (!Object.keys(changes).length) return
    const result = applyHtmlSourceEdit(fragment, { type, target: { kind: 'element', from: 0, to: fragment.length }, patch: changes })
    if (!result.ok) throw new Error(result.message)
    fragment = result.source
  }
  patch('attributes', { 'aria-label': value.description?.trim() || value.latex })
  const displayChanged = original ? value.display !== current?.display : value.display
  patch('style', {
    ...(displayChanged && { display: value.display ? 'flex' : null }),
    ...((displayChanged || value.align !== current?.align) && (value.display || original) &&
      { 'justify-content': !value.display ? null : value.align === 'left' ? 'flex-start' : value.align === 'right' ? 'flex-end' : 'center' }),
    ...(value.size !== current?.size && { 'font-size': value.size ? value.size + 'px' : null }),
    ...(value.color !== current?.color && { color: value.color || null }),
    ...(value.align !== current?.align && { 'text-align': value.align || null }),
  })
  return source.slice(0, current?.from ?? range.from) + fragment + source.slice(current?.to ?? range.to)
}

export type PassageBlank = { answers: string[]; tolerance?: number; correct: string; incorrect: string }

function answerScript(id: string, answers: PassageBlank) {
  return `(() => {
  const field = document.getElementById(${literal(id)})
  const answers = ${literal(answers.answers)}
  const tolerance = ${literal(answers.tolerance ?? null)}
  const correct = ${literal(answers.correct)}
  const incorrect = ${literal(answers.incorrect)}
  if (!field) return
  const input = field.querySelector("input")
  const feedback = field.querySelector("output")
  const check = field.querySelector("button")
  input.inputMode = tolerance === null ? "text" : "decimal"
  function submit() {
    const value = input.value.trim()
    if (!value) {
      feedback.textContent = "请先填写答案。"
      input.focus()
      return
    }
    const result = answers.some(answer => {
      if (tolerance === null) return value === answer
      const actual = Number(value), expected = Number(answer)
      if (tolerance === 0) return actual === expected
      return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance + Number.EPSILON * Math.max(Math.abs(actual), Math.abs(expected))
    })
    feedback.textContent = result ? correct : incorrect
    check.textContent = result ? "再答一次" : "重试"
    input.setAttribute("aria-invalid", String(!result))
    field.dispatchEvent(new CustomEvent("answer", { bubbles: true, detail: { correct: result, value } }))
  }
  function reset() {
    feedback.textContent = ""
    input.removeAttribute("aria-invalid")
    check.textContent = "核对"
  }
  input.addEventListener("input", reset)
  check.addEventListener("click", () => {
    if (!input.hasAttribute("aria-invalid")) return submit()
    input.value = ""
    reset()
    input.focus()
  })
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    submit()
  })
})()`
}

// Literal operands remain in the authored native handler. A manually rewritten
// judge is still runnable, but never replaced in order to change a feedback field.
export function passageBlank({ source, from, to }: Passage) {
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const root = elements.find(el => el.name === 'span' && el.id?.startsWith('blank-') && el.full.start <= from && el.full.end >= to && from < el.full.end)
  if (!root?.id || attribute(tokens.find(t => t.span.start === root.startTag.start), 'role') !== 'group') return
  const id = root.id
  const handlers = tokens.filter(t => t.rawKind === 'script' &&
    source.slice(t.span.start, t.span.end).includes('const field = document.getElementById(' + literal(id) + ')'))
  if (handlers.length === 1) {
    const span = handlers[0].span
    const code = source.slice(span.start, span.end).trim().replaceAll('\r\n', '\n')
    try {
      const [answers, tolerance, correct, incorrect] = code.split('\n').slice(2, 6).map(line => JSON.parse(line.slice(line.indexOf(' = ') + 3)))
      if (!Array.isArray(answers) || answers.some(answer => typeof answer !== 'string') ||
        tolerance !== null && !Number.isFinite(tolerance) || typeof correct !== 'string' || typeof incorrect !== 'string') return { root }
      const value: PassageBlank = { answers, ...(tolerance !== null && { tolerance }), correct, incorrect }
      if (answerScript(id, value) === code) return { root, span, value }
    } catch { /* Retain custom code. */ }
  }
  return { root }
}

export function writePassageBlank(range: Passage, blank: PassageBlank) {
  const { source, from, to } = range
  const current = passageBlank(range)
  const answers = [...new Set(blank.answers.map(item => item.trim()).filter(Boolean))]
  if (!answers.length) throw new Error('请至少填写一个答案。')
  if (blank.tolerance !== undefined && (!Number.isFinite(blank.tolerance) || blank.tolerance < 0 ||
    answers.some(answer => !Number.isFinite(Number(answer))))) throw new Error('请填写数值答案和非负容差。')
  if (!blank.correct.trim() || !blank.incorrect.trim()) throw new Error('请补全正确和错误反馈。')
  const value = { ...blank, answers }
  if (current) {
    if (!current.span) throw new Error('此处由原程序判断，请在源码中调整。')
    return source.slice(0, current.span.start) + '\n' + answerScript(current.root.id!, value) + '\n' + source.slice(current.span.end)
  }
  checkRange(range, true)
  const { tokens } = scanHtmlSource(source)
  const ids = new Set(tokens.map(t => attribute(t, 'id')))
  let n = 1
  while (ids.has('blank-' + n) || source.includes('const field = document.getElementById("blank-' + n + '")')) n++
  const id = 'blank-' + n
  // Keep the native handler with its controls so that deleting or cutting the
  // inline group also removes its answers from the manuscript.
  const markup = `<span role="group" aria-label="填空" id="${id}"><input type="text" aria-label="填写答案" autocomplete="off" size="12"> <button type="button">核对</button> <output aria-live="polite"></output><script>\n${answerScript(id, value)}\n</script></span>`
  return source.slice(0, from) + markup + source.slice(to)
}
