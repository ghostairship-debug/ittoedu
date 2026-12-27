import { escapeHtmlAttribute, escapeHtmlText as text } from '../htmlSourceEscaping'
import { indexHtmlElements, scanHtmlSource } from '../htmlSourceScanner'

export const exerciseKinds = {
  single: '单选', multiple: '多选', match: '匹配', group: '分类', order: '排序', range: '数值滑块',
}
export type Exercise = {
  kind: keyof typeof exerciseKinds
  prompt: string
  rows: { label: string; answer: string; correct: boolean }[]
  range: { min: string; max: string; step: string; lower: string; upper: string }
  correct: string
  incorrect: string
}

export function newExercise(): Exercise {
  return { kind: 'single', prompt: '', rows: [1, 2, 3].map(() => ({ label: '', answer: '', correct: false })),
    range: { min: '0', max: '100', step: '1', lower: '', upper: '' }, correct: '答对了！', incorrect: '再试一次。' }
}

const attr = (value: string) => escapeHtmlAttribute(value, '"')
const field = (question: Exercise) => {
  const { kind, prompt, correct, incorrect, range } = question
  const rows = question.rows.filter(row => row.label.trim() || row.answer.trim() || row.correct)
  if (!prompt.trim()) throw new Error('请填写题目。')
  if (!correct.trim() || !incorrect.trim()) throw new Error('请填写两种反馈。')
  const choice = kind === 'single' || kind === 'multiple'
  let controls: string
  if (kind === 'range') {
    const { min, max, step, lower, upper } = range
    const [a, b, delta, lo, hi] = [min, max, step, lower, upper].map(Number)
    if (Object.values(range).some(v => !v.trim() || !Number.isFinite(Number(v))) || a >= b || delta <= 0 ||
        lo < a || lo > hi || hi > b || Math.ceil((lo - a) / delta - 1e-9) > Math.floor((hi - a) / delta + 1e-9))
      throw new Error('请检查滑块范围和步长，确保至少能滑到一个正确的数值。')
    controls = '<label class="slider"><span>' + a + '</span><input type="range" name="value" min="' + a + '" max="' + b +
      '" step="' + delta + '" value="' + a + '" data-lower="' + lo + '" data-upper="' + hi +
      '" aria-label="选择数值"><span>' + b + '</span></label><output class="reading">' + a + '</output>'
  } else {
    if (rows.length < 2 || rows.some(row => !row.label.trim())) throw new Error('请至少填入两项。')
    if (new Set(rows.map(row => row.label.trim())).size !== rows.length) throw new Error('请为各项填写不同的内容。')
    const count = rows.filter(row => row.correct).length
    if (choice && (!count || kind === 'single' && count !== 1)) throw new Error('请标出正确选项。')
    const pairs = kind === 'match' || kind === 'group'
    const values = pairs ? [...new Set(rows.map(row => row.answer.trim()))].sort((a, b) => a.localeCompare(b))
      : rows.map((_, i) => String(i + 1))
    if (pairs && (values.includes('') || values.length < 2 || kind === 'match' && values.length < rows.length))
      throw new Error(kind === 'match' ? '请为每项填写不同的匹配答案。' : '请为每项指定类别，至少设两类。')
    const options = choice ? '' : '<option value="">请选择</option>' + values.map(v =>
      '<option value="' + attr(v) + '">' + text(v) + '</option>').join('')
    const items = rows.map((row, i) => {
      const label = '<span>' + text(row.label.trim()) + '</span>'
      const answer = kind === 'order' ? String(i + 1) : row.answer.trim()
      const control = choice ? '<input type="' + (kind === 'single' ? 'radio' : 'checkbox') +
        '" name="option" value="' + (i + 1) + '"' + (row.correct ? ' data-correct' : '') + '>' + label :
        label + '<select name="row-' + (i + 1) + '" data-answer="' + attr(answer) + '">' + options + '</select>'
      return '<label>' + control + '</label>'
    })
    // Present the items out of sequence without randomizing the saved document on reopen.
    if (kind === 'order') for (let i = 0; i + 1 < items.length; i += 2) [items[i], items[i + 1]] = [items[i + 1], items[i]]
    controls = items.join('\n')
  }
  return '<form class="exercise" data-kind="' + kind + '" data-correct="' + attr(correct) + '" data-incorrect="' +
    attr(incorrect) + '">\n<h2>' + text(prompt) + '</h2>\n' + controls + '\n<footer><button type="submit">核对</button> ' +
    '<button type="reset">重试</button><output class="feedback" aria-live="polite"></output></footer>\n</form>'
}

const styles = `
*{box-sizing:border-box}body{margin:0;font:18px/1.5 system-ui;color:#193c40}
.exercise{padding:18px;border:1px solid #bed7d1;border-radius:14px;background:#fff;display:grid;gap:9px}
h2{font-size:1.15em;margin:0 0 4px;white-space:pre-wrap;overflow-wrap:anywhere}
label,footer{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
label{cursor:pointer;padding:8px 12px;background:#f3f8f7;border-radius:7px}
label:focus-within{outline:2px solid #178779}label span{overflow-wrap:anywhere}
input{accent-color:#157568;margin:0;width:1.15em;height:1.15em}
input[type=range]{flex:1;min-width:80px}.reading{text-align:center;font-variant-numeric:tabular-nums}
button,select{font:inherit;background:white;border-radius:7px;border:1px solid #a4c9bf;padding:5px 12px;color:inherit;cursor:pointer}
select{margin-left:auto;max-width:100%}button[type=submit]{background:#146b5e;color:white}
footer{margin-top:6px}.feedback{flex:1;min-width:6em;overflow-wrap:anywhere}
`

// The reader needs only the form, including the answer attributes, and this
// native handler. No host, network, or serialized copy of the question.
const behavior = `
(() => {
  const form = document.querySelector("form.exercise")
  const slider = form.querySelector("input[type=range]")
  const feedback = form.querySelector(".feedback")
  function refresh() {
    feedback.textContent = ""
    if (slider) form.querySelector(".reading").textContent = slider.value
  }
  form.addEventListener("input", refresh)
  form.addEventListener("reset", () => {
    queueMicrotask(refresh)
    form.querySelector("input,select").focus()
  })
  form.addEventListener("submit", event => {
    event.preventDefault()
    const selects = [...form.querySelectorAll("select")]
    const options = [...form.querySelectorAll("input[name=option]")]
    let correct, value
    if (slider) {
      value = slider.valueAsNumber
      correct = value >= Number(slider.dataset.lower) && value <= Number(slider.dataset.upper)
    } else if (selects.length) {
      value = selects.map(item => item.value)
      if (value.includes("")) {
        feedback.textContent = "请完成所有选择。"
        return
      }
      correct = selects.every(item => item.value === item.dataset.answer)
    } else {
      value = options.filter(item => item.checked).map(item => item.value)
      if (!value.length) {
        feedback.textContent = "请先选择答案。"
        return
      }
      correct = options.every(item => item.checked === item.hasAttribute("data-correct"))
    }
    feedback.textContent = correct ? form.dataset.correct : form.dataset.incorrect
    form.dispatchEvent(new CustomEvent("answer", { bubbles:true, detail:{ correct, value } }))
  })
})()
`

export function exerciseHtml(question: Exercise) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>互动题</title><style>' + styles + '</style><body>\n' + field(question) + '\n<script>' + behavior + '</script></body></html>'
}

// The author sandbox blocks form submission before the original judge can
// receive its event. Keep the judge (including edits in older projects) and
// deliver just the local event, never a native form request.
export function exercisePreviewScript(source: string) {
  if (!source.includes('<form class="exercise"')) return ''
  const exercise = scanHtmlSource(source).tokens.find(token => token.kind === 'start-tag' && token.name === 'form' &&
    source.startsWith('<form class="exercise"', token.span.start))
  const kind = exercise?.attributes?.find(attribute => attribute.name === 'data-kind')?.decodedValue
  if (!kind || !Object.hasOwn(exerciseKinds, kind)) return ''
  return `;window.addEventListener("DOMContentLoaded", () => {
    const form = document.querySelector("form.exercise[data-kind=${kind}][data-correct][data-incorrect]")
    const submitter = form?.querySelector("footer button[type=submit]")
    if (!submitter || submitter.form !== form) return
    let checking = false
    window.addEventListener("click", event => {
      if (event.defaultPrevented || event.target.closest?.("button") !== submitter || submitter.disabled) return
      event.preventDefault()
      if (checking) return
      checking = true
      try {
        if (form.noValidate || submitter.formNoValidate || form.reportValidity())
          form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }))
      } finally { checking = false }
    })
  }, { once: true });`
}

// Read settings from the visible HTML itself. Keep edits outside this form,
// especially a hand-written judge. A customized form remains editable in source.
export function exerciseEditor(source: string) {
  if (!source.includes('<form class="exercise"')) return
  const { elements } = indexHtmlElements(source, scanHtmlSource(source).tokens)
  const forms = elements.filter(el => el.name === 'form' && source.startsWith('<form class="exercise"', el.full.start))
  if (forms.length !== 1) return
  const { start, end } = forms[0].full
  const template = document.createElement('template')
  template.innerHTML = source.slice(start, end)
  const form = template.content.querySelector('form')!
  const kind = form?.dataset.kind as Exercise['kind']
  if (!Object.hasOwn(exerciseKinds, kind)) return
  const value = newExercise()
  value.kind = kind
  value.prompt = form.querySelector('h2')?.textContent ?? ''
  value.correct = form.dataset.correct ?? ''
  value.incorrect = form.dataset.incorrect ?? ''
  const slider = form.querySelector<HTMLInputElement>('input[type=range]')
  if (slider) {
    value.range = { min: slider.min, max: slider.max, step: slider.step,
      lower: slider.dataset.lower ?? '', upper: slider.dataset.upper ?? '' }
  } else {
    value.rows = Array.from(form.querySelectorAll('label'), label => ({
      label: label.querySelector('span')?.textContent ?? '',
      answer: label.querySelector('select')?.dataset.answer ?? '',
      correct: !!label.querySelector('input[data-correct]'),
    }))
    if (kind === 'order') value.rows.sort((a, b) => Number(a.answer) - Number(b.answer))
  }
  let customized = false
  try {
    const original = document.createElement('template')
    original.innerHTML = field(value)
    customized = original.innerHTML !== template.innerHTML
  } catch { customized = true }
  return { value, customized, replace: (next: Exercise) => source.slice(0, start) + field(next) + source.slice(end) }
}
