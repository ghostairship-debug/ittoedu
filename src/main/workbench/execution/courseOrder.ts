// The original button order is the key. The two live groups hold the student's
// sequence and the remaining cards, with no second copy of either.
export const orderScript = `
  const undo = activity.querySelector('.c-undo')
  const label = button => button.querySelector('.c-label').textContent
  const meter = document.createElement('div')
  meter.className = 'c-order-meter'
  meter.innerHTML = '<strong></strong><i></i><span>依次点选，再点移出</span>'
  progress.before(meter)
  progress.setAttribute('role', 'group')
  progress.setAttribute('aria-label', '已排顺序')
  items.setAttribute('role', 'group')
  items.setAttribute('aria-label', '待排')

  function refreshOrder() {
    courseAnswers.delete(activity)
    clearReview()
    cue(progress)
    delete progress.dataset.result
    const n = progress.childElementCount
    meter.firstElementChild.textContent = n + ' / ' + buttons.length
    meter.style.setProperty('--filled', n / buttons.length)
    progress.hidden = undo.disabled = reset.disabled = !n
    items.hidden = n === buttons.length
    check.disabled = !items.hidden
    for (const [i, button] of Array.from(progress.children).entries()) {
      button.querySelector('.c-index').textContent = i + 1
    }
    changed()
  }

  function moveTile(tile) {
    // Start at the visible positions, even when the previous move is in flight.
    const before = !reduceActivity?.matches && buttons.map(b => b.getBoundingClientRect())
    const adding = tile.parentNode === items
    const focused = document.activeElement === tile
    if (adding) progress.append(tile)
    else items.prepend(tile)
    tile.setAttribute('aria-pressed', String(adding))
    const badge = tile.querySelector('.c-index')
    if (!adding) badge.textContent = ''
    refreshOrder()
    if (focused) tile.focus({preventScroll:true})
    for (const b of buttons) cue(b)
    if (!before) return
    buttons.forEach((b,i) => {
      const end = b.getBoundingClientRect()
      const x = before[i].left - end.left, y = before[i].top - end.top
      const from = 'translate(' + x + 'px,' + y + 'px)'
      if (b === tile) cue(b, {
        transform:[from, 'translate(' + x*.28 + 'px,' + (y*.28-5) + 'px) scale(1.025)', 'none'],
        zIndex:['2','2']
      }, 340)
      else if (x || y) cue(b, {transform:[from,'none']}, 290)
    })
    cue(badge, {transform:['scale(.6)','scale(1.14)','none']}, 340)
  }

  function restart() {
    const mixed = buttons.slice()
    for (let i = mixed.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[mixed[i], mixed[j]] = [mixed[j], mixed[i]]
    }
    if (mixed.every((item, i) => label(item) === label(buttons[i]))) mixed.push(mixed.shift())
    for (const tile of mixed) {
      cue(tile)
      tile.setAttribute('aria-pressed', 'false')
      const badge = tile.querySelector('.c-index')
      cue(badge)
      badge.textContent = ''
    }
    items.replaceChildren(...mixed)
    refreshOrder()
  }
  for (const button of buttons) button.addEventListener('click', () => moveTile(button))
  undo.addEventListener('click', () => moveTile(progress.lastElementChild))
  reset.addEventListener('click', restart)
  check.addEventListener('click', () => {
    const picked = Array.from(progress.children)
    const miss = picked.findIndex((item, i) => label(item) !== label(buttons[i]))
    progress.dataset.result = miss < 0 ? 'right' : 'wrong'
    if (miss < 0) for (const tile of picked) tile.dataset.result = 'right'
    grade({
      label: picked.map(label).join(' → '), correct: miss < 0,
      feedback: miss < 0 ? '顺序完全正确。' : '再看第 ' + (miss + 1) + ' 步，点卡片可移出重排。'
    }, picked[miss])
  })
  restart()
`

export const orderStyle = `
.c-activity:has(>.c-order-progress){grid-template-columns:minmax(0,1fr);gap:.45em}
.c-order-meter{display:flex;align-items:center;gap:.7em;font-size:.84em;color:var(--muted)}
.c-order-meter strong{font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--accent)}
.c-order-meter i{flex:1;height:.32em;border-radius:1em;background:var(--line)}
.c-order-meter i::before{
  content:"";display:block;height:100%;border-radius:inherit;background:var(--accent);
  transform-origin:left;transform:scaleX(var(--filled))
}
@media(prefers-reduced-motion:no-preference){.c-order-meter i::before{transition:transform .32s ease-out}}
.c-activity .c-order-progress,.c-activity .c-order-progress+.c-items{
  display:flex;flex-wrap:wrap;gap:.42em;min-width:0;align-items:center
}
.c-activity .c-tile{
  position:relative;max-width:100%;min-width:0;width:max-content;
  gap:.46em;padding:.33em .58em;overflow-wrap:anywhere
}
.c-tile .c-label{min-width:0}
.c-tile .c-index:empty::before{
  content:"";width:.82em;height:.82em;
  background:linear-gradient(currentColor,currentColor) center/100% 2px no-repeat,
    linear-gradient(currentColor,currentColor) center/2px 100% no-repeat
}
.c-order-progress .c-tile[data-result]{border-color:var(--tone);box-shadow:inset 0 0 0 1px var(--tone)}
.c-order-progress~.c-tools{flex-wrap:wrap}
`
