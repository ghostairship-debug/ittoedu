// Runs inside the activity loop, sharing its answer store and review lifecycle.
export const pickScript = `
  if (activity.dataset.pick) {
    const single = activity.dataset.pick === 'check'
    const submit = activity.querySelector('.c-submit')
    const status = activity.querySelector('.c-tools > span')
    const pressed = b => b.getAttribute('aria-pressed') === 'true'
    const key = b => b.dataset.correct === 'true'
    const graded = buttons.some(key)
    const minimum = Number(activity.dataset.minCorrect)

    // Resolve the entire set before moving any buttons. Never rewrite the
    // scene's HTML or put a second control inside an author's widget.
    function circleWords(scene) {
      if (!scene) return false
      const walk = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT)
      const skip = 'a,button,input,textarea,select,label,details,script,style,svg,math,canvas,video,audio,'
        + '[hidden],[inert],[aria-hidden=true],[contenteditable],[tabindex],[role=button],[aria-pressed],'
        + '[aria-checked],[onclick],[onpointerdown],.c-tools,.c-compare'
      const nodes = []
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.parentElement.closest(skip)) nodes.push(n)
      }
      const runs = new Map()
      for (const button of buttons) {
        const term = button.querySelector('.c-label').textContent.trim()
        if (!term) return false
        const hits = nodes.filter(n => n.data.includes(term))
        if (hits.length !== 1) return false
        const node = hits[0], start = node.data.indexOf(term), end = start + term.length
        const run = runs.get(node) ?? []
        if (start !== node.data.lastIndexOf(term) || run.some(r => r.start < end && r.end > start)) return false
        run.push({start,end,button})
        runs.set(node,run)
      }
      for (const [node,run] of runs) {
        // Direct children of the scene form separate rows in its flex layout.
        const line = node.parentElement === scene ? document.createElement('span') : document.createDocumentFragment()
        let from = 0
        for (const {start,end,button} of run.sort((a,b) => a.start-b.start)) {
          button.className = 'c-phrase'
          button.textContent = node.data.slice(start,end)
          line.append(node.data.slice(from,start),button)
          from = end
        }
        line.append(node.data.slice(from))
        node.replaceWith(line)
      }
      items.hidden = true
      return true
    }
    const inline = activity.dataset.pick === 'inline' && circleWords(slide.querySelector('.c-scene'))
    const name = b => inline ? '「' + b.textContent + '」' : b.querySelector('.c-index').textContent
    const prompt = single ? '单选 · 可改选' : inline ? '点原文圈选 · 再点取消' : '多选 · 再点取消'
    status.textContent = prompt
    status.setAttribute('aria-live','polite')
    function edit() {
      courseAnswers.delete(activity)
      clearReview()
      const selected = buttons.filter(pressed)
      reset.disabled = submit.disabled = !selected.length
      status.textContent = selected.length ? (single ? '已选 ' + name(selected[0]) :
        (inline ? '已圈 ' : '已选 ') + selected.length + ' 项 · 再点取消') : prompt
      changed()
    }
    for (const button of buttons) button.addEventListener('click', () => {
      if (single && pressed(button)) return
      if (single) for (const b of buttons) b.setAttribute('aria-pressed','false')
      button.setAttribute('aria-pressed',String(!pressed(button)))
      cue(inline ? button : button.querySelector('.c-index'), {transform:['scale(.91)','scale(1.07)','none']})
      edit()
    })
    reset.addEventListener('click', () => {
      for (const b of buttons) b.setAttribute('aria-pressed','false')
      edit()
    })
    submit.addEventListener('click', () => {
      const selected = buttons.filter(pressed)
      const extra = selected.find(b => !key(b))
      const missing = !single && (minimum ? selected.length < minimum : buttons.some(b => key(b) && !pressed(b)))
      // Correct spans can be independent evidence. Without a required count,
      // acknowledge each selected span without asserting the task is complete.
      const partial = !extra && missing && !minimum && activity.dataset.pick === 'inline'
      const label = selected.map(b => inline ? name(b) : (name(b) + ' ' + optionText(b)).trim()).join('、')
      const feedback = graded && extra ? '再看看' + name(extra) + '。' + (extra.dataset.feedback || '它符合题目中的条件吗？')
        : missing && !partial ? (minimum ? '还差 ' + (minimum-selected.length) + ' 项。' : '已选的都符合条件，还有遗漏。再找一找。')
        : [...new Set(selected.map(b => b.dataset.feedback).filter(Boolean))].join(' ')
      const answer = {label,feedback,correct:graded ? !extra && !missing : undefined}
      submit.disabled = true
      if (partial) {
        courseAnswers.set(activity,{label,feedback,partial:true})
        show('已找到 ' + selected.length + ' 处依据',feedback || '说说它们能说明什么。')
      } else if (!graded) {
        courseAnswers.set(activity,answer)
        show('已记录',feedback || selected.map(name).join('、'))
      } else {
        if (answer.correct) for (const b of selected) b.dataset.result = 'right'
        grade(answer,extra ?? (missing ? undefined : selected[0]))
      }
    })
    continue
  }
`

export const pickStyle = `
.c-activity[data-pick] .c-tools{flex-wrap:wrap}
.c-activity[data-pick] .c-tools>span{flex:1 1 7em}
.c-activity .c-tools .c-submit{background:var(--accent);border-color:var(--accent);color:var(--paper)}
.c-scene .c-phrase{
  --tone:var(--accent);position:relative;display:inline-block;vertical-align:baseline;
  font:inherit;letter-spacing:inherit;color:inherit;max-width:100%;min-height:1.5em;
  margin:0 .07em;padding:0 .1em;border:0;border-radius:.26em;background:transparent;
  text-decoration:underline dotted var(--tone) .07em;text-underline-offset:.2em
}
.c-phrase::after{
  content:"";position:absolute;inset:.04em -.08em;pointer-events:none;transform:rotate(-2deg);
  border:.085em solid var(--tone);border-radius:49% 58% 44% 53% / 51% 43% 56% 49%;
  clip-path:inset(0 100% 0 0)
}
.c-phrase[data-result=right]{--tone:var(--right)}
.c-phrase[data-result=wrong]{--tone:var(--wrong)}
.c-scene .c-phrase[aria-pressed=true]{text-decoration:none;background:color-mix(in srgb,var(--tone) 13%,transparent)}
.c-phrase[aria-pressed=true]::after{clip-path:inset(0)}
@media(hover:hover){.c-scene .c-phrase:hover{background:color-mix(in srgb,var(--tone) 19%,transparent)}}
@media(prefers-reduced-motion:no-preference){
  .c-phrase{transition:background-color .18s}
  .c-phrase::after{transition:clip-path .22s ease-out,border-color .16s}
}
`
