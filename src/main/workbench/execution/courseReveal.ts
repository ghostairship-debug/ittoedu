// Navigation alone reveals a step. The review strip filters the steps already
// revealed in this group, leaving their nodes and interactive state in place.
export const revealStyle = `
.c-steps>.c-step[data-folded]{display:none}
.c-steps>.c-step{min-width:0;scroll-margin-top:4em}
.c-reveal{
  display:flex;align-items:center;gap:.55em;min-width:0;order:-1;
  color:var(--muted);font:500 clamp(15px,.86em,22px)/1.35 var(--face);letter-spacing:0;white-space:nowrap
}
.c-reveal-list{position:relative;display:flex;min-width:0;overflow-x:auto;scrollbar-width:thin;overscroll-behavior-x:contain}
.c-reveal button{
  position:relative;flex:none;min-width:max(42px,2.7em);min-height:max(42px,2.5em);padding:.25em .55em;
  background:none;border:0;color:var(--ink);font:inherit;font-variant-numeric:tabular-nums;
  white-space:nowrap;outline-offset:-3px
}
.c-reveal button:hover,.c-reveal button[aria-pressed=true]{color:var(--accent)}
.c-reveal button[aria-pressed=true]{font-weight:800}
.c-reveal-list button+button{margin-left:.85em}
.c-reveal-list button+button::before{
  content:"";position:absolute;top:calc(50% - .25em);right:100%;width:.85em;height:.5em;
  clip-path:polygon(0 42%,76% 36%,56% 0,73% 0,100% 50%,66% 100%,53% 100%,75% 60%,0 64%);
  background:var(--accent);opacity:.75;transform-origin:left
}
.c-reveal .c-reveal-pen{
  position:absolute;inset:2%;width:96%;height:96%;pointer-events:none;
  fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round
}
.c-reveal [aria-pressed=false] .c-reveal-pen{display:none}
.c-steps[data-unfolded]{counter-reset:course-step}
.c-steps[data-unfolded]>.c-step{
  position:relative;counter-increment:course-step;margin-inline-start:1.65em
}
.c-steps[data-unfolded]>.c-step::before{
  content:counter(course-step);position:absolute;inset-inline-end:calc(100% + .65em);
  color:var(--accent);font-weight:700;font-variant-numeric:tabular-nums
}
@media(prefers-reduced-motion:no-preference){
  @keyframes reveal-link{from{transform:scaleX(0)}}
  @keyframes reveal-circle{from{stroke-dashoffset:1}}
  @keyframes reveal-note{from{opacity:.25;transform:translateY(.3em)}}
  .c-reveal-list button:last-child[aria-pressed=true]::before{animation:reveal-link .18s ease-out}
  .c-reveal-pen path{stroke-dasharray:1;animation:reveal-circle .48s .08s ease-in-out backwards}
  .c-steps:not([data-unfolded])>.c-step{animation:reveal-note .32s ease-out}
}
`

export const revealScript = `
;(() => {
  for (const group of document.querySelectorAll('.slide .c-steps')) {
    const strip = document.createElement('div')
    strip.className = 'c-reveal'
    strip.setAttribute('role','group')
    strip.setAttribute('aria-label','回看已展开的步骤')
    const list = document.createElement('div')
    list.className = 'c-reveal-list'
    strip.append('回看',list)
    let selected
    function button(label, item) {
      const b = document.createElement('button')
      b.type = 'button'
      b.innerHTML = '<svg class="c-reveal-pen" aria-hidden="true" viewBox="0 0 50 46" preserveAspectRatio="none">' +
        '<path pathLength="1" d="M37 6C22 -1 3 10 4 25S26 48 40 36S43 1 19 6Q9 8 5 17"/></svg>'
      b.prepend(label)
      b.onclick = () => {
        if (item?.hidden) return
        selected = item
        paint(opened())
        strip.scrollIntoView({block:'nearest'})
      }
      return b
    }
    const all = button('全部',null)
    strip.append(all)
    const opened = () => Array.from(group.querySelectorAll(':scope > .c-step:not([hidden])'))
    function paint(items) {
      if (selected !== null && !items.includes(selected)) selected = items.at(-1)
      group.toggleAttribute('data-unfolded',items.length > 1 && selected === null)
      all.setAttribute('aria-pressed',String(selected === null))
      items.forEach((item,i) => {
        item.toggleAttribute('data-folded',!!selected && item !== selected)
        const b = list.children[i]
        if (b) b.setAttribute('aria-pressed',String(item === selected))
      })
      const active = list.querySelector('[aria-pressed=true]')
      if (active) list.scrollLeft = active.offsetLeft - (list.clientWidth - active.offsetWidth)/2
    }
    const controls = new WeakMap()
    function sync() {
      const items = opened()
      if (items.length < 2) {
        strip.remove()
        list.replaceChildren()
        selected = items[0]
      } else {
        if (!strip.isConnected) group.append(strip)
        list.replaceChildren(...items.map((item,i) => {
          const b = controls.get(item) || button(String(i+1),item)
          controls.set(item,b)
          b.firstChild.data = String(i+1)
          if (item.getClientRects().length) {
            const clue = item.innerText.trim().split(/\\n/)[0].slice(0,24)
            b.title = '第 '+(i+1)+' 步' + (clue ? ' · '+clue : '')
          }
          b.setAttribute('aria-label',b.title || '第 '+(i+1)+' 步')
          return b
        }))
      }
      paint(items)
    }
    group.addEventListener('course-step',e => {
      selected = e.target
      sync()
    })
    group.closest('.slide')?.addEventListener('course-enter',sync)
    sync()
  }
})()
`
