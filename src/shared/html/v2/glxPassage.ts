import { readerMathFields } from '../../document/readerMath'
import { renderDocumentMath } from '../../document/render'
import { applyHtmlSourceEdit } from '../htmlSourceEdits'
import { escapeHtmlAttribute, escapeHtmlText } from '../htmlSourceEscaping'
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

// A reader annotation is plain HTML. Its trigger and popover move together as one inline group.
export function readerNotes(source: string) {
  if (!source.includes('reading-note')) return []
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const tags = new Map(tokens.filter(t => t.kind === 'start-tag').map(t => [t.span.start, t]))
  return elements.flatMap((root, i) => {
    if (root.name !== 'span' || !attribute(tags.get(root.startTag.start), 'class')?.split(/\s+/).includes('reading-note')) return []
    const button = elements[i + 1], note = elements[i + 2]
    if (button?.parent !== i || button.name !== 'button' || note?.parent !== i || note.name !== 'span' ||
        !note.id || attribute(tags.get(button.startTag.start), 'popovertarget') !== note.id ||
        !root.endTag || !button.endTag || !note.endTag || source.slice(root.content.start, button.full.start).trim() ||
        source.slice(button.full.end, note.full.start).trim() || source.slice(note.full.end, root.content.end).trim()) return []
    const raw = source.slice(button.content.start, button.content.end)
    const message = source.slice(note.content.start, note.content.end)
    if (raw.includes('<') || message.includes('<')) return []
    return [{ from: root.full.start, to: root.full.end, quote: decodeHtmlEntities(raw), text: decodeHtmlEntities(message),
      term: button.content, body: note.content }]
  })
}

export function writeReaderNote(range: Passage, text: string | null, previous?: ReturnType<typeof readerNotes>[number], term?: string) {
  const { source, from, to } = range
  if (text !== null && !text.trim()) throw new Error('请填写读者注释。')
  if (previous) {
    const note = readerNotes(source).find(n => n.from === previous.from && n.to === previous.to &&
      n.quote === previous.quote && n.text === previous.text)
    if (!note) throw new Error('注释已变化，请重新选择。')
    const raw = source.slice(note.term.start, note.term.end)
    if (text === null) return source.slice(0, note.from) + raw + source.slice(note.to)
    const quote = term ?? note.quote
    if (!quote.trim()) throw new Error('请填写注释词语。')
    let fragment = source.slice(note.from, note.term.start) + (quote === note.quote ? raw : escapeHtmlText(quote)) +
      source.slice(note.term.end, note.body.start) + escapeHtmlText(text) + source.slice(note.body.end, note.to)
    if (quote !== note.quote) {
      const updated = applyHtmlSourceEdit(fragment, { type: 'attributes', target: { kind: 'element', from: 0, to: fragment.length },
        patch: { 'aria-label': quote } })
      if (!updated.ok) throw new Error(updated.message)
      fragment = updated.source
    }
    return source.slice(0, note.from) + fragment + source.slice(note.to)
  }
  checkRange(range, true)
  const quote = selectedPassage(range)
  if (text === null || !quote.trim()) throw new Error('请先选中要注释的词语。')
  const ids = new Set(indexHtmlElements(source).elements.map(n => n.id))
  let i = 1
  while (ids.has('reading-note-' + i)) i++
  const id = 'reading-note-' + i
  const fragment = '<span class="reading-note" role="group" aria-label="' + escapeHtmlAttribute(quote, '"') +
    '"><button type="button" popovertarget="' + id +
    '" style="font:inherit;color:inherit;background:none;padding:0;border:0;text-decoration:underline dotted;cursor:help">' +
    source.slice(from, to) + '</button><span popover="auto" id="' + id +
    '" style="max-width:min(30em,80vw);padding:1em;border:1px solid;border-radius:.5em;white-space:pre-wrap;overflow-wrap:anywhere">' +
    escapeHtmlText(text) + '</span></span>'
  return source.slice(0, from) + fragment + source.slice(to)
}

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

export type PassageBlank = {
  answers: string[]; tolerance?: number; minimum?: number; maximum?: number
  correct: string; incorrect: string; feedbackId?: string
}

export function blankFeedbackTargets({ source, from, to }: Passage) {
  const { tokens } = scanHtmlSource(source)
  const { elements } = indexHtmlElements(source, tokens)
  const duplicate = new Set<string>(), ids = new Set<string>()
  for (const { id } of elements) if (id) {
    if (ids.has(id)) duplicate.add(id)
    ids.add(id)
  }
  const result: { id: string; label: string; insertAt?: number }[] = []
  let n = 1
  for (const el of elements) {
    if (!['p', 'span', 'div', 'output', 'aside', 'small'].includes(el.name) || el.id && duplicate.has(el.id) ||
      el.full.start <= from && el.full.end >= to) continue
    const text = source.slice(el.content.start, el.content.end)
    if (text.includes('<') || !el.id && !text.trim() && el.name !== 'output') continue
    const label = decodeHtmlEntities(text).trim().slice(0, 40)
    if (el.id) result.push({ id: el.id, label })
    else if (el.id == null && !/\bid\s*=/i.test(source.slice(el.startTag.start, el.startTag.end))) {
      while (ids.has('feedback-' + n)) n++
      result.push({ id: 'feedback-' + n++, label, insertAt: el.startTag.start + 1 + el.name.length })
    }
  }
  return result
}

function answerScript(id: string, answers: PassageBlank) {
  const { minimum, maximum, feedbackId } = answers
  const bounded = minimum !== undefined || maximum !== undefined
  const options = bounded || feedbackId ? '\n  const options = ' + literal({ minimum, maximum, feedbackId }) : ''
  const feedback = feedbackId ? `
  let previous
  function display(message) {
    const target = document.getElementById(options.feedbackId)
    if (!target || target.childElementCount) return
    if (!previous || previous.target !== target || previous.message !== target.textContent)
      previous = { target, text: target.textContent, hidden: target.hidden }
    previous.message = message
    target.textContent = message
    target.hidden = false
  }` : ''
  return `(() => {
  const field = document.getElementById(${literal(id)})
  const answers = ${literal(answers.answers)}
  const tolerance = ${literal(answers.tolerance ?? null)}
  const correct = ${literal(answers.correct)}
  const incorrect = ${literal(answers.incorrect)}${options}
  if (!field) return
  const input = field.querySelector("input")
  const feedback = field.querySelector("output")
  const check = field.querySelector("button")
  input.inputMode = ${bounded ? '"decimal"' : 'tolerance === null ? "text" : "decimal"'}${feedback}
  function submit() {
    const value = input.value.trim()
    if (!value) {
      feedback.textContent = "请先填写答案。"
      input.focus()
      return
    }
    ${bounded ? `const actual = Number(value)
    const result = Number.isFinite(actual) && actual >= (options.minimum ?? -Infinity) && actual <= (options.maximum ?? Infinity)` : `const result = answers.some(answer => {
      if (tolerance === null) return value === answer
      const actual = Number(value), expected = Number(answer)
      if (tolerance === 0) return actual === expected
      return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance + Number.EPSILON * Math.max(Math.abs(actual), Math.abs(expected))
    })`}
    feedback.textContent = result ? correct : incorrect${feedbackId ? '\n    display(feedback.textContent)' : ''}
    check.textContent = result ? "再答一次" : "重试"
    input.setAttribute("aria-invalid", String(!result))
    field.dispatchEvent(new CustomEvent("answer", { bubbles: true, detail: { correct: result, value } }))
  }
  function reset() {
    feedback.textContent = ""${feedbackId ? `
    if (previous && previous.target.textContent === previous.message && !previous.target.childElementCount) {
      previous.target.textContent = previous.text
      previous.target.hidden = previous.hidden
    }
    previous = undefined` : ''}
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
  const scripts = tokens.filter(t => t.rawKind === 'script')
  const handlers = scripts.filter(t =>
    source.slice(t.span.start, t.span.end).includes('const field = document.getElementById(' + literal(id) + ')'))
  if (!handlers.length) {
    const local = scripts.filter(t => t.span.start >= root.content.start && t.span.end <= root.content.end)
    if (local.length === 1 && ['input', 'button', 'output'].every(name => elements.some(el =>
      el.name === name && el.full.start >= root.content.start && el.full.end <= root.content.end)))
      return { root, custom: local[0].span }
  }
  if (handlers.length === 1) {
    const span = handlers[0].span
    const code = source.slice(span.start, span.end).trim().replaceAll('\r\n', '\n')
    try {
      const [answers, tolerance, correct, incorrect] = code.split('\n').slice(2, 6).map(line => JSON.parse(line.slice(line.indexOf(' = ') + 3)))
      if (!Array.isArray(answers) || answers.some(answer => typeof answer !== 'string') ||
        tolerance !== null && !Number.isFinite(tolerance) || typeof correct !== 'string' || typeof incorrect !== 'string')
        throw new Error('已自定义判题。')
      const optionsLine = code.split('\n')[6]?.trim()
      const options = optionsLine?.startsWith('const options = ') ? JSON.parse(optionsLine.slice('const options = '.length)) : {}
      const value: PassageBlank = { answers, ...(tolerance !== null && { tolerance }), correct, incorrect,
        ...('minimum' in options && { minimum: options.minimum }), ...('maximum' in options && { maximum: options.maximum }),
        ...(options.feedbackId && { feedbackId: options.feedbackId }) }
      if (answerScript(id, value) === code) return { root, span, value }
    } catch { /* Retain custom code. */ }
    if (span.start >= root.content.start && span.end <= root.content.end) return { root, custom: span }
  }
  return { root }
}

export function writePassageBlank(range: Passage, blank: PassageBlank, rebuild = false) {
  const { source, from, to } = range
  const current = passageBlank(range)
  const answers = [...new Set(blank.answers.map(item => item.trim()).filter(Boolean))]
  const bounded = blank.minimum !== undefined || blank.maximum !== undefined
  if (bounded && ((blank.minimum !== undefined && !Number.isFinite(blank.minimum)) ||
      (blank.maximum !== undefined && !Number.isFinite(blank.maximum)) ||
      (blank.minimum ?? -Infinity) > (blank.maximum ?? Infinity)))
    throw new Error('请填写有效的数值范围，下限不能高于上限。')
  const target = blank.feedbackId ? blankFeedbackTargets(range).find(target => target.id === blank.feedbackId) : undefined
  if (blank.feedbackId && !target)
    throw new Error('反馈位置已变化，请重新选择。')
  function replace(start: number, end: number, fragment: string) {
    const next = source.slice(0, start) + fragment + source.slice(end)
    if (!target?.insertAt) return next
    const offset = target.insertAt + (target.insertAt > start ? next.length - source.length : 0)
    return next.slice(0, offset) + ' id="' + target.id + '"' + next.slice(offset)
  }
  if (!answers.length && !bounded) throw new Error('请至少填写一个答案。')
  if (blank.tolerance !== undefined && (!Number.isFinite(blank.tolerance) || blank.tolerance < 0 ||
    answers.some(answer => !Number.isFinite(Number(answer))))) throw new Error('请填写数值答案和非负容差。')
  if (!blank.correct.trim() || !blank.incorrect.trim()) throw new Error('请补全正确和错误反馈。')
  const value = { ...blank, answers }
  if (current) {
    const span = current.span ?? (rebuild && current.custom)
    if (!span) throw new Error('此处由原程序判断，请在源码中调整。')
    return replace(span.start, span.end, '\n' + answerScript(current.root.id!, value) + '\n')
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
  return replace(from, to, markup)
}
