import { escapeHtmlAttribute, escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'

export function activityMarkup(page: {
  main?: string
  compare?: string
  choices?: { html: string, correct?: boolean, feedback?: string }[]
  order?: string[]
}, predict: boolean, parallel = false): { scene: string, task: string } {
  const { main = '', compare, choices, order } = page
  const scene = compare && parallel ? `<div class="c-parallel"><div>${main}</div><div>${compare}</div></div>
    <div class="c-tools" role="group" aria-label="选择对读内容">
      <button type="button" aria-pressed="false">只读一</button>
      <button type="button" aria-pressed="true">对读</button>
      <button type="button" aria-pressed="false">只读二</button>
    </div>` : compare ? `<div class="c-compare">
    <div class="c-pair">
      <div class="c-before">${main}</div>
      <div class="c-after">${compare}</div>
      <div class="c-divider" aria-hidden="true"></div>
    </div>
    <div class="c-tools">
      <button type="button" data-split="100">看全图一</button>
      <input type="range" min="0" max="100" value="50" aria-label="拖动或按左右键对比两图">
      <button type="button" data-split="0">看全图二</button>
    </div>
  </div>` : main

  const reset = '<button type="button" class="c-reset" disabled>重来</button>'
  const review = '<output class="c-feedback" aria-live="polite" aria-atomic="true" hidden><strong></strong><span></span></output>'
  let task = ''
  if (choices?.length) {
    const options = choices.map(({ html, correct, feedback }, i) =>
      `<button type="button" class="c-option" aria-pressed="false" data-correct="${correct === true}" data-feedback="${escapeHtmlAttribute(feedback ?? '', '"')}">`
      + `<span class="c-index">${String.fromCharCode(65 + i)}</span><span class="c-label">${html}</span></button>`)
    task = `<div class="c-activity"${predict ? ' data-predict' : ''}>
      <div class="c-items">${options.join('\n')}</div>
      <div class="c-tools"><span>${predict ? '先选一个，记下最初的猜想' : '单选 · 可改选'}</span>${reset}</div>
      ${review}
    </div>`
  }
  if (order?.length) {
    const tiles = order.map(text => '<button type="button" class="c-tile" aria-pressed="false">'
      + `<span class="c-index"></span><span class="c-label">${escapeHtmlText(text)}</span></button>`)
    task += `<div class="c-activity">
      <div class="c-order-progress" aria-live="polite"></div>
      <div class="c-items" hidden>${tiles.join('\n')}</div>
      <div class="c-tools">
        <button type="button" class="c-undo" disabled>撤回</button>${reset}
        <button type="button" class="c-check" disabled>检验顺序</button>
      </div>
      ${review}
    </div>`
  }
  return { scene, task }
}

const commonScript = `
const courseAnswers = new WeakMap()
function readAnswers(slide, onlyGuess) {
  return Array.from(slide.querySelectorAll(onlyGuess ? '[data-predict]' : '.c-activity'))
    .map(a => courseAnswers.get(a)).filter(Boolean)
}
const reduceActivity = window.matchMedia?.('(prefers-reduced-motion: reduce)')
function cue(node, frames, duration = 230) {
  for (const old of node.getAnimations?.() ?? []) if (old.id === 'course-response') old.cancel()
  if (frames && !reduceActivity?.matches) {
    node.animate?.(frames, {id:'course-response', duration, easing:'cubic-bezier(.24,.74,.24,1)'})
  }
}

`
const parallelScript = `
for (const spread of document.querySelectorAll('[data-frame=parallel] .c-parallel')) {
  const buttons = spread.nextElementSibling.querySelectorAll('button')
  buttons.forEach((button,i) => button.onclick = () => {
    spread.children[0].hidden = i === 2
    spread.children[1].hidden = i === 0
    for (const b of buttons) b.setAttribute('aria-pressed',String(b === button))
  })
}
`
const swipeScript = `
for (const compare of document.querySelectorAll('section.slide .c-compare')) {
  const pair = compare.querySelector('.c-pair')
  const handle = pair.querySelector('.c-divider')
  const range = compare.querySelector('.c-tools > input[type=range]')
  function split(value) {
    range.value = value
    const left = Number(range.value)
    pair.style.setProperty('--split', left + '%')
    handle.style.opacity = left === 0 || left === 100 ? '0' : '1'
    range.setAttribute('aria-valuetext', '图一 ' + left + '%，图二 ' + (100 - left) + '%')
  }
  let sweep
  function stopSweep() {
    if (sweep) cancelAnimationFrame(sweep)
    sweep = undefined
  }
  range.addEventListener('pointerdown', stopSweep)
  range.addEventListener('input', () => { stopSweep(); split(range.value) })
  for (const button of compare.querySelectorAll('[data-split]')) {
    button.addEventListener('click', () => {
      stopSweep()
      const from = Number(range.value), to = Number(button.dataset.split)
      if (from === to || reduceActivity?.matches || !window.requestAnimationFrame) return split(to)
      const start = performance.now()
      function move(now) {
        const t = Math.min(1, Math.max(0, now - start) / 300)
        split(Math.round(from + (to - from) * t * t * (3 - 2 * t)))
        sweep = t < 1 ? requestAnimationFrame(move) : undefined
      }
      sweep = requestAnimationFrame(move)
    })
  }
  handle.addEventListener('pointerdown', event => {
    stopSweep()
    handle.setPointerCapture(event.pointerId)
    range.focus({ preventScroll: true })
  })
  handle.addEventListener('pointermove', event => {
    if (!handle.hasPointerCapture(event.pointerId)) return
    const bounds = pair.getBoundingClientRect()
    split((event.clientX - bounds.left) * 100 / bounds.width)
  })
  split(50)
}

`
const taskScript = `
for (const activity of document.querySelectorAll('section.slide .c-activity')) {
  const slide = activity.closest('section.slide')
  const reset = activity.querySelector('.c-reset')
  const review = activity.querySelector('.c-feedback')
  const items = activity.querySelector('.c-items')
  const buttons = Array.from(items.children)
  const progress = activity.querySelector('.c-order-progress')
  function changed() {
    slide.dispatchEvent(new CustomEvent('course-answer',{bubbles:true}))
  }
  function clearReview() {
    const wasWrong = review.dataset.result === 'wrong'
    review.hidden = true
    delete review.dataset.result
    for (const button of buttons) delete button.dataset.result
    if (wasWrong) slide.dispatchEvent(new CustomEvent('course-clear', { bubbles: true }))
  }
  function show(title, detail) {
    review.hidden = false
    review.querySelector('strong').textContent = title
    review.querySelector('span').textContent = detail
    changed()
    review.scrollIntoView({block:'nearest'})
    cue(review, [{opacity:0, transform:'translateY(-.55em)'}, {opacity:1, transform:'none'}])
  }
  function grade(answer, item) {
    courseAnswers.set(activity, answer)
    review.dataset.result = answer.correct ? 'right' : 'wrong'
    if (item) item.dataset.result = review.dataset.result
    cue(item?.querySelector('.c-index') ?? progress, answer.correct
      ? {transform:['scale(.91)','scale(1.07)','scale(1)']}
      : {transform:['translateX(0)','translateX(-.23em)','translateX(.17em)','translateX(0)']})
    show(answer.correct ? '✓ 答对了' : '再想一想', answer.feedback)
    if (!answer.correct) slide.dispatchEvent(new CustomEvent('course-wrong', { bubbles: true }))
  }
  const check = activity.querySelector('.c-check')
  if (!check) {
    const graded = new Set(buttons.map(b => b.dataset.correct)).size > 1
    reset.addEventListener('click', () => {
      courseAnswers.delete(activity)
      clearReview()
      changed()
      reset.disabled = true
      for (const button of buttons) button.setAttribute('aria-pressed', 'false')
    })
    for (const option of buttons) option.addEventListener('click', () => {
      clearReview()
      reset.disabled = false
      for (const button of buttons) button.setAttribute('aria-pressed', String(button === option))
      const letter = option.querySelector('.c-index').textContent
      const body = option.querySelector('.c-label')
      const text = body.innerText?.trim() || body.querySelector('[aria-label]')?.getAttribute('aria-label')
        || body.querySelector('img')?.alt || body.querySelector('title')?.textContent || body.textContent.trim()
      const answer = { label: (letter + ' ' + text).trim(), feedback: option.dataset.feedback, correct: graded ? option.dataset.correct === 'true' : undefined }
      if (activity.hasAttribute('data-predict')) {
        if (!courseAnswers.get(activity)) courseAnswers.set(activity, answer)
        cue(option.querySelector('.c-index'), {transform:['scale(.8)','scale(1)']})
        show('已记下最初的猜想 ' + courseAnswers.get(activity).label[0], '现在选的是 ' + letter)
      } else if (graded) grade(answer, option)
      else {
        courseAnswers.set(activity,answer)
        show('已记录 ' + letter, answer.feedback)
      }
    })
    continue
  }

  const undo = activity.querySelector('.c-undo')
  const picked = []
  const label = button => button.querySelector('.c-label').textContent
  // Move the actual destination word. There is no flying copy to clean up on undo.
  function moveWord(from, to) {
    const start = from.getBoundingClientRect()
    cue(from)
    if (from.parentNode === progress) from.remove()
    else progress.append(to)
    refreshOrder()
    const end = to.getBoundingClientRect()
    const dx = start.left - end.left + (start.width - end.width) / 2
    const dy = start.top - end.top + (start.height - end.height) / 2
    cue(to, {transform:['translate(' + dx + 'px,' + dy + 'px)', 'translate(0,0)'], zIndex:['2','2']}, 310)
  }
  function refreshOrder() {
    courseAnswers.delete(activity)
    clearReview()
    cue(progress)
    delete progress.dataset.result
    if (!picked.length) progress.textContent = '按顺序逐个点选'
    for (const button of buttons) {
      const position = picked.indexOf(button) + 1
      button.disabled = !!position
      button.setAttribute('aria-pressed', String(!!position))
      button.querySelector('.c-index').textContent = position || ''
    }
    undo.disabled = reset.disabled = !picked.length
    check.disabled = picked.length !== buttons.length
    changed()
  }
  function restart() {
    picked.length = 0
    for (const button of buttons) cue(button.querySelector('.c-label'))
    const mixed = buttons.slice()
    for (let i = mixed.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[mixed[i], mixed[j]] = [mixed[j], mixed[i]]
    }
    if (mixed.every((item, i) => label(item) === label(buttons[i]))) mixed.push(mixed.shift())
    items.append(...mixed)
    items.hidden = false
    refreshOrder()
  }
  for (const button of buttons) button.addEventListener('click', () => {
    if (!picked.length) progress.replaceChildren()
    picked.push(button)
    const word = document.createElement('span')
    word.textContent = label(button)
    moveWord(button.querySelector('.c-label'), word)
  })
  undo.addEventListener('click', () => moveWord(progress.lastElementChild, picked.pop().querySelector('.c-label')))
  reset.addEventListener('click', restart)
  check.addEventListener('click', () => {
    const miss = picked.findIndex((item, i) => label(item) !== label(buttons[i]))
    progress.dataset.result = miss < 0 ? 'right' : 'wrong'
    grade({
      label: picked.map(label).join(' → '), correct: miss < 0,
      feedback: miss < 0 ? '顺序完全正确。' : '从第 ' + (miss + 1) + ' 步再想想，可以撤回重排。'
    }, picked[miss])
  })
  restart()
}
`

export function activityScript(tasks:boolean, swipe:boolean, parallel:boolean) {
  return commonScript + (swipe ? swipeScript : '') + (parallel ? parallelScript : '') + (tasks ? taskScript : '')
}

export const activityStyle = `
.c-activity,.c-items,.c-compare{display:grid;gap:.5em;min-width:0}
.c-activity [hidden]{display:none}
:where(.c-activity,.c-tools) button{
  cursor:pointer;color:var(--ink);background:var(--paper);font:inherit;
  border:1px solid var(--line);border-radius:.65em;min-height:44px
}
.c-option,.c-tile{
  display:grid;grid-template-columns:auto minmax(0,1fr);gap:.6em;align-items:center;
  text-align:left;line-height:1.38;padding:.47em .7em
}
.c-index{
  display:grid;place-items:center;min-width:1.65em;height:1.65em;border-radius:50%;
  font-size:.87em;font-weight:700;background:var(--wash);color:var(--accent)
}
.c-label :is(img,svg){max-width:100%;height:auto}
.c-activity [aria-pressed=true],.c-feedback{
  --tone:var(--accent);border-color:var(--tone);background:var(--wash)
}
.c-activity [data-result=right]{--tone:var(--right)}
.c-activity [data-result=wrong]{--tone:var(--wrong)}
.c-activity [aria-pressed=true] .c-index{background:var(--tone);color:var(--paper)}
.c-tools{display:flex;align-items:center;gap:.55em;color:var(--muted);font-size:.82em}
.c-tools button{padding:.32em .8em;white-space:nowrap}
.c-tools span{flex:1}
.c-tools .c-check{margin-left:auto;background:var(--accent);border-color:var(--accent);color:var(--paper)}
.c-tools button:disabled{opacity:.48;cursor:default}
.c-tile:disabled{cursor:default;opacity:1}
.c-tile .c-label{justify-self:start;max-width:100%}
.c-tile:disabled .c-label{opacity:.88}
.c-tile .c-label,.c-order-progress>span{position:relative;pointer-events:none}
.c-activity .c-feedback{animation:none}
.c-feedback{display:block;padding:.55em .8em;border-left:.2em solid var(--tone);line-height:1.5}
.c-feedback strong{color:var(--tone);margin-right:.55em}
.c-order-progress{
  display:flex;flex-wrap:wrap;align-items:center;gap:.35em;min-height:2.15em;
  font-size:.9em;color:var(--muted);counter-reset:position
}
.c-order-progress>span{
  counter-increment:position;max-width:100%;padding:.18em .46em;border-radius:.35em;
  background:var(--paper);border:1px solid var(--tone,var(--accent));color:var(--ink);z-index:1
}
.c-order-progress>span::before{content:counter(position) " · ";font-weight:bold;color:var(--tone,var(--accent))}
.c-pair{display:grid;grid-template-columns:minmax(0,1fr);align-items:center;position:relative;overflow:hidden}
.c-before,.c-after{grid-area:1 / 1;min-width:0}
.c-before{clip-path:inset(0 calc(100% - var(--split,50%)) 0 0)}
.c-after{clip-path:inset(0 0 0 var(--split,50%))}
.c-pair :is(img,svg){display:block;width:100%;height:auto;object-fit:contain}
.c-divider{
  position:absolute;inset:0 auto 0 var(--split,50%);width:44px;transform:translateX(-50%);
  cursor:ew-resize;touch-action:pan-y;user-select:none;display:grid;place-items:center
}
.c-divider::before{content:"";position:absolute;height:100%;width:3px;background:var(--accent);box-shadow:0 0 0 1px var(--paper)}
.c-divider::after{
  content:"↔";position:relative;width:1.7em;line-height:1.7;text-align:center;
  background:var(--accent);color:var(--paper);border:2px solid var(--paper);border-radius:50%
}
.c-compare input[type=range]{flex:1;min-width:0;margin:0;height:44px;accent-color:var(--accent);cursor:ew-resize}
@media(hover:hover){.c-activity button:enabled:hover,.c-tools button:enabled:hover{border-color:var(--accent)}}
@media(prefers-reduced-motion:no-preference){
  .c-activity button,.c-tools button{transition:background-color .14s,border-color .14s}
}
`
