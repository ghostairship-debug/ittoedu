import type { Surface } from './courseRoutes'

const base = `
body[data-course]{--edge:max(4vw,(100vw - 1720px)/2);font-size:clamp(18px,min(1.77vw,3.04svh),32px)}
.c-deck{padding-block:2svh;isolation:isolate}
.c-deck>.slide.active{gap:2svh;min-width:0}
.c-deck .c-heading{max-width:none;gap:.72em;padding-block:.12em;flex-wrap:nowrap}
.c-heading>h1{font-size:clamp(30px,min(3.4vw,5.6svh),70px);min-width:0;line-height:1.28}
.c-heading .c-kicker{font:700 .83em/1.3 var(--face);font-variant-numeric:tabular-nums;color:var(--accent)}
.c-deck .c-body{line-height:1.6;gap:clamp(24px,3vw,60px)}
.c-deck .c-scene{font-size:1.14em;text-wrap:pretty}
.c-deck .c-scene:only-child{width:min(100%,43em)}
.c-deck .c-scene blockquote{font:1.19em/1.83 var(--display);text-align:start;margin:0}
.c-deck .c-scene:has(.c-parallel) blockquote{font-size:1em}
.c-deck .c-scene>:is(table,.c-chart){font-size:.9em}
.c-scene>table th{background:var(--wash);color:var(--accent)}
.c-scene>table td{font-variant-numeric:tabular-nums}
.c-scene>table tr:hover td{background:var(--wash)}
.c-scene>:is(ul,ol),.c-task>:is(ul,ol){margin-block:.15em;padding-inline-start:1.32em}
.c-scene ::marker{color:var(--accent)}
.c-task .c-tools{flex-wrap:wrap}
.c-activity .c-feedback{line-height:1.44;padding:.45em .68em;color:var(--ink);background:color-mix(in srgb,var(--tone) 9%,var(--paper))}
.c-activity .c-option,.c-activity .c-tile{border-radius:var(--radius);gap:.62em;padding:.42em .63em}
.c-activity .c-label{min-width:0;text-wrap:pretty}
.c-heading .m-focus{flex:none;margin-inline-start:auto;display:grid;place-items:center;padding:.34em;min-width:44px;min-height:44px;border-color:transparent;color:var(--accent)}
.m-focus svg{width:1.15em;height:1.15em;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.m-focus[aria-pressed=true]{background:var(--wash)}
.c-deck>.slide.m-full .c-body{display:grid;grid-template-columns:minmax(0,1fr)}
.c-deck>.slide.m-full .c-scene{width:min(100%,46em);margin:auto;font-size:1.29em;text-align:start}
.c-deck>.slide.m-full .c-task{display:none}
@media(min-width:801px) and (min-height:520px){
  body[data-course]{height:100svh}
  .c-top,.c-nav{flex-shrink:0}
  .c-deck{min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--muted) transparent}
  .c-deck>.slide.active{min-height:100%;height:fit-content}
  .c-deck .c-body{flex:1 0 auto}
  .c-deck.m-tight{padding-block:1svh}
  .m-tight .slide.active{gap:.7svh}
  .m-tight .c-heading>h1{font-size:clamp(26px,4.5svh,54px)}
  .m-tight .c-heading .m-seal{max-width:2.45em;max-height:2.45em}
  .m-tight .c-scene{font-size:1em}
  .m-tight .c-scene blockquote{font-size:1.1em;line-height:1.62}
  .m-tight .c-body{line-height:1.45}
  .m-tight .c-activity,.m-tight .c-items{gap:.28em}
  .m-tight .c-option{padding-block:.25em}
  .m-tight :is(.c-scene,.c-task,.c-steps){gap:.4em}
  .m-tight .c-scene>:is(svg,img){max-height:41svh}
}
@media(max-width:800px){
  body[data-course]{--edge:4.8vw;font-size:clamp(17px,4.4vw,21px)}
  .c-heading>h1{font-size:clamp(24px,6vw,36px)}
  .c-heading .c-kicker{display:none}
  .c-deck .c-heading{gap:.35em}
  .c-deck .c-heading .m-seal{max-height:2em;max-width:2em}
  .c-deck .c-body{gap:.9em}
  .c-deck .c-scene{font-size:1.08em;max-width:100%}
  .c-deck .c-task{width:100%;border:0;padding:0}
  .c-deck .c-scene:has(>table){overflow:auto}
}
`

const headings = {
  pennant:`
.c-heading .c-kicker{display:none}
.c-heading{justify-content:center;position:relative}
.c-heading h1{text-align:center;font-weight:900;letter-spacing:.025em}
@media(min-width:801px){
  .c-heading:has(.m-focus){padding-inline:3.3em}
  .c-heading .m-focus{position:absolute;right:0}
}
`,
  rule:`
.c-heading{border-bottom:1px solid var(--line)}
.c-heading .c-kicker{display:inline-block;order:-1;border-right:2px solid;padding:.1em .7em .1em 0;font-size:1.05em}
.c-heading .m-seal{order:-2}
.c-heading h1{padding:.23em 0;letter-spacing:.02em}
@media(max-width:800px){.c-heading .c-kicker{display:none}}
`,
}

const bodies = {
  stage:`
.c-deck .c-task{padding:0;border-left:none}
.c-deck .c-scene{font-weight:600}
@media(min-width:801px){
  .c-deck>.slide:not(.m-full) .c-body:not(:has(.c-compare,.c-chart,.c-order-progress,table)){
    display:flex;flex-direction:column;align-items:stretch;justify-content:center;gap:2svh;
    width:min(100%,51em);margin-inline:auto;text-align:center
  }
  .c-body .c-scene{justify-content:center}
  .c-deck .c-scene>:is(img,svg){max-height:34svh}
  .c-task .c-items:has(.c-option){display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11em),1fr));align-items:stretch}
  .c-task .c-tools{width:100%}
  .c-task .c-tools,.c-task .c-feedback{text-align:start}
  .c-deck .c-body:has(.c-order-progress) .c-items:not([hidden]){display:flex;flex-wrap:wrap}
  .c-body:has(.c-order-progress) .c-tile{flex:1 1 9em}
  .c-deck .c-scene:not(:has(svg,img,table,.c-chart,.c-steps)){font-size:1.32em}
  .m-tight .c-scene:not(:has(svg,img,table,.c-chart,.c-steps)){font-size:1.12em}
}
`,
  spread:`
@media(min-width:801px){
  .c-deck .c-task{padding:.45em 0 .45em 2.1vw;border-left:1px solid var(--line)}
  .c-deck .c-task:only-child{border-left:none;padding:0}
  .c-deck .c-body:has(.c-chart,table){grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)}
  .c-deck .c-body:has(.c-parallel){grid-template-columns:minmax(0,2.2fr) minmax(0,1fr)}
  .c-body:has(.c-parallel) .c-scene{font-size:1.04em}
  .c-deck .c-body:has(.c-steps:not(:has(.c-step:not([hidden]))):only-child) .c-task:not(:has(.c-activity)){border-color:transparent}
}
`,
}

const treatments = {
  press:`
.c-activity .c-option,.c-activity .c-tile{font-weight:650;border:1.5px solid var(--line);box-shadow:0 .13em 0 var(--line)}
.c-activity .c-option[aria-pressed=true],.c-activity .c-tile[aria-pressed=true]{box-shadow:0 .13em 0 var(--tone);border-color:var(--tone)}
@media(prefers-reduced-motion:no-preference){
  .c-activity .c-option{transition:translate .18s ease-out,background-color .2s,border-color .2s}
  .c-activity .c-option:active{translate:0 .13em}
}
`,
  line:`
.c-activity .c-option{border-width:0 0 1px;border-radius:0;padding:.54em .3em;line-height:1.52}
.c-activity .c-option:not([aria-pressed=true]){background:transparent}
.c-activity .c-index{border-radius:.15em;font-family:var(--display)}
.c-deck .c-scene{font-family:var(--display);line-height:1.82}
.c-scene>.c-steps,.c-scene>.c-tools{font-family:var(--face)}
.c-step{border-left-width:.12em;border-color:var(--accent)}
`,
}

const lens = `
;(() => {
  const deck = document.querySelector('.c-deck')
  const focus = document.createElement('button')
  focus.type = 'button'
  focus.className = 'm-focus'
  focus.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg>'
  const path = focus.querySelector('path')
  function fit(reset) {
    if (reset) deck.classList.remove('m-tight')
    if (deck.scrollHeight > deck.clientHeight + 2) deck.classList.add('m-tight')
  }
  function present(expanded) {
    const slide = pages[courseAt]
    slide.classList.toggle('m-full',expanded)
    focus.title = expanded ? '回到任务' : '放大材料'
    focus.setAttribute('aria-label',focus.title)
    focus.setAttribute('aria-pressed',String(expanded))
    path.setAttribute('d',expanded ? 'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5' : 'M3 9V3h6m6 0h6v6M3 15v6h6m12-6v6h-6')
    deck.scrollTop=0
    fit(true)
  }
  function enter() {
    const slide = pages[courseAt]
    const task = slide.querySelector('.c-task')
    if (task && slide.querySelector('.c-scene')) slide.querySelector('.c-heading').append(focus)
    else focus.remove()
    present(false)
  }
  focus.onclick=()=>present(!pages[courseAt].classList.contains('m-full'))
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape' && pages[courseAt].classList.contains('m-full') && !document.querySelector('dialog[open]')) present(false)
  })
  document.addEventListener('course-answer',e=>{
    if (e.target.classList.contains('m-full')) present(false)
    fit(false)
  })
  document.addEventListener('course-step',e=>{
    if (e.target.closest('.c-task') && pages[courseAt].classList.contains('m-full')) present(false)
    fit(false)
  })
  document.addEventListener('course-enter',enter)
  window.addEventListener('resize',()=>fit(true))
  enter()
})()`

export function spread(config:{
  heading:keyof typeof headings
  body:keyof typeof bodies
  options:keyof typeof treatments
}): Surface {
  const css = base + headings[config.heading] + bodies[config.body] + treatments[config.options]
  return {html:'',css,script:lens}
}
