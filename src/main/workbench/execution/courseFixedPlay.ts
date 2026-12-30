import type { CourseInput } from './coursePage'
import type { Surface } from './courseRoutes'
import { escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'

const wheel = `<svg aria-hidden="true" viewBox="0 0 64 64" fill="none" stroke="#153954" stroke-width="6" stroke-linecap="round">
  <path d="M32 4v56M4 32h56M12 12l40 40M12 52l40-40"/><circle cx="32" cy="32" r="20" stroke-width="10"/>
  <circle cx="32" cy="32" r="20" stroke="#ffa846" stroke-width="6"/><circle cx="32" cy="32" r="5" fill="#fff" stroke-width="3"/>
</svg>`

const coast = `<svg class="fp-coast" viewBox="0 0 1440 172" preserveAspectRatio="none" aria-hidden="true">
  <path fill="#98debf" d="M0 20Q69 18 127 80Q181 65 245 120H0ZM1440 54Q1338 31 1277 105Q1200 70 1100 120H1440Z"/>
  <path fill="#58be9b" d="M0 52Q32 33 52 75Q86 62 126 115H0ZM1440 55Q1395 50 1380 71Q1341 61 1298 114H1440Z"/>
  <path fill="#dcf0a4" d="M0 73Q67 60 98 97Q149 77 217 112H0ZM1440 59Q1383 67 1350 93Q1288 74 1231 120H1440Z"/>
  <path fill="#61d8ce" stroke="#fff" stroke-width="4" d="M-2 101Q98 79 221 91T484 90T744 88T1004 93T1284 88T1442 92V182H-2Z"/>
  <path fill="#21b2b5" d="M0 124Q55 110 122 126T256 128T390 124T524 128T658 126T792 123T926 128T1060 126T1194 129T1328 128T1462 123V175H0Z"/>
  <path class="fp-ripple" fill="none" stroke="#b4fff1" stroke-width="5" stroke-linecap="round" d="M21 136h32m138 8h20m-11 13h43m110-37h26m103 26h43m-8 11h12m90-31h51m10 0h10m179 26h51m53-39h45m98 30h30m-12 9h36m89-44h42m92 38h24"/>
</svg>`

// A single moving boat floats above the current stop. Its face follows the
// latest submitted answer. Simply visiting a stop never earns a star.
const boat = `<svg class="fp-boat" aria-hidden="true" viewBox="0 0 150 133" stroke="#183c52" fill="#fff" stroke-linejoin="round" stroke-linecap="round" stroke-width="3.6">
  <ellipse cx="77" cy="118" rx="61" ry="7" fill="#138d9a" opacity=".45" stroke="none"/>
  <g class="fp-bob">
    <path d="M19 114L20 36M20 39L3 47L20 54" fill="#ffb52f"/>
    <g class="fp-cat">
      <path d="M40 88Q23 74 32 50L35 20Q38 13 44 16L63 30Q75 27 89 30L108 18Q115 14 118 21L120 51Q129 80 106 89L109 101H41Z" fill="#ffac44"/>
      <path d="M43 42l-2-16 12 9m48-1 10-8 1 15" fill="#fe7956" stroke="none"/>
      <path d="M48 91C26 70 59 72 64 50Q75 36 84 50C91 68 124 73 101 90Z" stroke="none"/>
      <path d="M54 26Q39 10 64 6T99 9Q112 13 95 28Z" fill="#fff"/>
      <path d="M53 24Q68 18 97 24L95 33Q76 28 55 34Z" fill="#2883b8"/>
      <path d="M69 14h10m-5-4v8" stroke-width="2.7"/>
      <path d="M44 62h7m47 0h7" stroke="#f87355" stroke-width="6"/>
      <path d="M71 62h7l-3.5 3Z" stroke-width="2" fill="#183c52"/>
      <g fill="none" stroke-width="4">
        <path class="fp-normal" d="M56 51v5m38-5v5M66 70q4 6 9 0q5 6 9 0"/>
        <path class="fp-smile" d="M50 56q6-12 12 0M88 56q6-12 12 0M65 70q9 21 20 0Z" fill="#f78172"/>
        <path class="fp-think" d="M51 51l10-4m28 8h10m-43-1v5m15 14q6-4 11 0"/>
      </g>
      <path d="M26 66l13 2m-14 8 12-2m77-6 13-4m-12 10 12 2" fill="none" stroke-width="2.4"/>
    </g>
    <path fill="#ec5840" d="M9 90Q86 93 143 81Q131 105 110 116H30Z"/>
    <path d="M12 94Q98 98 139 86L134 94Q71 105 20 102Z" stroke="none"/>
    <path d="M36 91q3-19 18-7q10 16-18 7zm56-4q2-18 18-6q10 16-18 6z"/>
    <circle cx="71" cy="101" r="13" fill="#fff"/><circle cx="71" cy="101" r="6" fill="#379eaf" stroke="#ee573d" stroke-width="6"/>
  </g>
</svg>`

const signs = {
  look:'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 0-6 0a3 3 0 1 0 6 0',
  compare:'M2 5h8v14H2ZM14 5h8v14h-8Z',
  choose:'M3 5l3 3 5-6M13 6h8M3 13l3 3 5-6M13 14h8M13 20h8',
  sequence:'M3 19h5v-5h5V9h5V4h3',
  reveal:'M3 10l9-6 9 6-9 6ZM3 15l9 6 9-6',
  finish:'M5 22V3l15 5-15 6',
  star:'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
}

function stops(input: CourseInput) {
  return input.pages.map((page,i) => {
    const sign = i === input.pages.length-1 ? 'finish' : page.order?.length ? 'sequence' : page.compare ? 'compare'
      : page.choices?.length ? 'choose' : page.steps?.length ? 'reveal' : 'look'
    const label = escapeHtmlText(page.title)
    return `<button type="button" class="fp-stop"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${signs[sign]}"/><path d="${signs.star}"/></svg><span>${label}</span></button>`
  }).join('')
}

const css = `
body[data-edition=play]{
  --face:"Microsoft YaHei UI","PingFang SC",sans-serif;--display:var(--face);
  --paper:#fffef6;--ink:#123a54;--accent:#076d7d;--wash:#d7f5ec;--muted:#406277;--line:#a8d1d4;
  --right:#076c53;--wrong:#ae3d24;--gold:#ffd548;--edge:max(4.5vw,(100vw - 1650px)/2);
  background:linear-gradient(#abe8ff,#e4f9ff 30%,#fff9df 95%);isolation:isolate;
  font-size:clamp(19px,min(1.8vw,3svh),32px);font-weight:550
}
.fp-sky{position:absolute;top:0;left:0;width:100%;height:clamp(160px,36svh,540px);z-index:-1}
.c-top{padding-block:1.3svh;gap:.7em}
.c-top strong{font-weight:800;font-size:1.14em}
.c-top>svg{width:2.35em;flex:none}
.c-top button,.c-nav button:not(.fp-stop),.c-reference button,.c-tools button{
  border:2px solid var(--ink);border-radius:100px;background:var(--paper);color:var(--ink);font-weight:700;box-shadow:0 3px var(--ink);
}
.c-top button:active,.c-nav button:enabled:active,.c-tools button:enabled:active{transform:translateY(2px);box-shadow:none}
.c-top .fp-pen{display:flex;align-items:center;gap:.35em}
.fp-pen svg{width:1.35em;height:1.35em}
.fp-pen[aria-pressed=true]{background:var(--gold)}
.fp-sheet{position:absolute;inset:0;z-index:5;width:100%;height:100%;pointer-events:none}
.fp-sheet[data-draw]{touch-action:none;pointer-events:auto;cursor:crosshair}
.c-deck{padding-block:1.7svh 4svh}
.c-deck>.slide.active{gap:2svh;position:relative}
.c-heading{max-width:100%;gap:.8em}
.c-heading h1{font-size:clamp(28px,min(3.5vw,5.5svh),64px);text-shadow:0 3px #fff}
.c-kicker{font-size:.84em;line-height:1.3;color:var(--ink);background:var(--gold);font-weight:850;
  padding:.45em .9em;border-radius:1.5em 1.4em 0 1.5em;transform:rotate(-4deg);border:2px solid var(--ink);box-shadow:0 3px var(--ink)}
.c-body{gap:3.3vw;align-content:center}
.c-scene{gap:.46em;font-size:1.12em;line-height:1.62}
.c-scene :where(strong,b){color:#93380d}
.c-body mark{background:linear-gradient(transparent 48%,#ffde74 48%);color:inherit}
.c-body :where(table){background:#fffef2;border-radius:18px}
.c-scene>svg,.c-scene>figure>svg,.c-scene>img,.c-scene>canvas{max-height:47svh}
.c-task{padding:0;border:none;gap:.55em}
.c-steps{gap:.42em}
.c-step{background:#fffdf1;box-shadow:0 3px 0 #ede4c6;border:none;padding:.45em .85em;border-radius:1em}
.c-items{gap:.57em}
.c-activity .c-option,.c-activity .c-tile{
  background:var(--paper);border:.105em solid var(--ink);border-radius:.88em;box-shadow:0 .16em var(--ink);
  padding:.42em .66em;gap:.54em;font-weight:700;
}
.c-label{min-width:0}
.c-index{background:#d0edff;color:var(--ink);font-size:.94em}
.c-activity .c-option:nth-child(2n) .c-index{background:#ffe4b5}
.c-activity .c-option:nth-child(3n) .c-index{background:#e1daf8}
.c-activity :is(.c-option,.c-tile)[aria-pressed=true]{background:#fff5b8;box-shadow:0 .16em var(--tone)}
.c-activity :is(.c-option,.c-tile)[aria-pressed=true] .c-index{color:white;background:var(--tone)}
.c-activity [data-result=right][aria-pressed=true]{background:#cef9dd;border-color:var(--right)}
.c-activity [data-result=wrong][aria-pressed=true]{background:#ffddce;border-color:var(--wrong)}
.c-feedback{background:var(--paper);color:var(--ink);border-radius:0 .6em .6em 0}
.c-feedback[data-result=wrong]{background:#ffe9d8}
.c-feedback[data-result=right]{background:#d4f6db}
.c-tools{flex-wrap:wrap}
.c-tools span{font-weight:600}
.c-tools button:is(.c-check,.c-submit){background:var(--accent);color:white}
.c-tools button:disabled{box-shadow:none}
.c-reference{border-radius:1.4em;border:3px solid var(--ink);box-shadow:0 .3em var(--ink)}
.c-reference article>div{display:grid;gap:.2em;padding:.65em;background:#e6f6f2;border-radius:.6em}
.c-reference article button{font-size:.82em;justify-self:start}
.c-nav{position:relative;isolation:isolate;border:0;min-height:6em;align-items:end;padding-bottom:1.15em;gap:2.7vw}
.c-nav [data-act=next]{background:var(--gold);color:var(--ink)}
.c-nav button:not(.fp-stop){font-size:1.07em;min-width:6.6em;padding:.48em 1em;max-width:12.5em}
.c-nav [data-act=back]:disabled{opacity:.7;box-shadow:none}
.fp-coast{position:absolute;z-index:-1;left:0;bottom:0;width:100%;height:7.8em;pointer-events:none}
.fp-trip{flex:1;min-width:0;position:relative}
.fp-strip{display:flex;align-items:center;justify-content:space-around;position:relative;gap:.42em;
  overflow-x:auto;scrollbar-width:none;padding:.25em .52em .4em}
.fp-strip::before{content:"";position:absolute;inset:45% 2% auto;border-top:4px dashed #fffbe4}
.fp-stop{flex:none;position:relative;width:2.3em;height:2.3em;min-width:38px;min-height:38px;padding:.38em;
  border-radius:100%;background:var(--paper);border:2px solid var(--ink);box-shadow:0 3px var(--ink);display:grid;place-items:center}
.fp-stop span{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.fp-stop svg{width:100%;height:100%;stroke:var(--ink);stroke-width:2.7;fill:none;stroke-linejoin:round;stroke-linecap:round}
.fp-stop:not([data-mood=win]) path+path,.fp-stop[data-mood=win] path:first-child{display:none}
.fp-stop[data-mood=win] path+path{fill:var(--gold)}
.fp-stop[data-mood=retry]{background:#ffd5ba}
.fp-stop[aria-current]{background:var(--gold);outline:3px solid white;outline-offset:2px}
.fp-boat{pointer-events:none;position:absolute;bottom:calc(100% - .35em);left:0;width:clamp(72px,6.8vw,120px);
  transform:translateX(-50%);overflow:visible}
.fp-trip:not([data-mood=win]) .fp-smile,.fp-trip:not([data-mood=retry]) .fp-think,.fp-trip[data-mood] .fp-normal{display:none}
@media(min-width:801px){
  .slide:is([data-frame=stage],[data-frame=focus]) .c-body{justify-items:center}
  .slide[data-frame=stage] .c-scene{font-size:1.27em;text-align:center;max-width:33em}
  .slide[data-frame=focus] .c-task{max-width:32em}
  .slide[data-frame=parallel] .c-parallel>div{background:var(--paper);border:0;border-radius:.9em;
    box-shadow:0 .2em #e7dcc4;padding:.75em}
  .slide[data-frame=parallel] .c-parallel>div+div{background:#fff4c8}
  .slide:has(.c-order-progress) .c-body{grid-template-columns:minmax(0,1fr) minmax(0,1.32fr)}
  .slide:has(.c-phrase) .c-scene{font-size:1.25em;line-height:1.85}
}
@media(max-width:800px){
  body[data-edition=play]{font-size:18px}
  .c-heading{gap:.65em}.c-heading h1{font-size:clamp(24px,6.2vw,36px);flex:1;min-width:55%}
  .c-top{gap:.36em;flex-wrap:wrap}.c-top strong{font-size:1em}
  .c-top button{padding:.32em .53em}
  .c-top>svg{width:1.8em}
  .c-body{align-content:stretch;justify-content:flex-start;gap:.8em}
  .c-scene{font-size:1.07em}
  .c-nav{gap:2vw;padding-inline:2.3vw;background:transparent}
  .c-nav button:not(.fp-stop){min-width:4em;padding:.5em .57em;max-width:7.5em;font-size:1em}
  .fp-boat{width:64px}
}
@media(hover:hover){.c-activity :is(.c-option,.c-tile):hover{transform:translateY(-2px);border-color:var(--accent)}}
@media(prefers-reduced-motion:no-preference){
  @keyframes fp-bob{0%,100%{transform:translateY(1px) rotate(1deg)}50%{transform:translateY(-4px) rotate(-2deg)}}
  @keyframes fp-ripple{to{transform:translateX(1.3em)}}
  @keyframes fp-jump{35%{transform:translateY(-12px) rotate(-6deg)}70%{transform:translateY(-8px) rotate(9deg)}}
  @keyframes fp-hop{from{opacity:.1;transform:translateY(.5em) rotate(-2deg)}}
  .fp-bob,.fp-cat{transform-origin:center}
  .fp-bob{animation:fp-bob 3.5s ease-in-out infinite}
  .fp-ripple{animation:fp-ripple 4s ease-in-out infinite alternate}
  .fp-boat{transition:left .46s cubic-bezier(.26,.7,.17,1)}
  .fp-trip[data-mood=win] .fp-cat{animation:fp-jump .66s ease-in-out}
  .c-deck>.slide.active .c-heading{animation:fp-hop .36s ease-out}
  .c-kicker,.fp-stop,.c-activity :is(.c-option,.c-tile){transition:background-color .2s,transform .2s}
}
`

const script = `
;(() => {
  const top = document.querySelector('.c-top')
  const tools = document.querySelector('.fp-tools')
  const trip = document.querySelector('.fp-trip'), strip = trip.querySelector('.fp-strip')
  const launch = trip.querySelector('.fp-boat')
  const stops = Array.from(strip.querySelectorAll('.fp-stop'))
  top.prepend(tools.firstElementChild)
  action('restart').before(...tools.children)
  tools.remove()
  next.before(trip)
  back.before(document.querySelector('.fp-coast'))
  stops.forEach((b,i) => {
    const p = pages[i]
    p.querySelector('.c-kicker').textContent = p.querySelector('.c-order-progress') ? '排一排' :
      p.querySelector('.c-compare,.c-parallel') ? '比一比' :
      p.querySelector('[data-pick=inline]') ? '找一找' :
      p.querySelector('.c-activity') ? '选一选' : p.querySelector('.c-steps') ? '想一想' : '看一看'
    b.title = title(p)
    b.onclick = () => courseGo(i)
  })
  function dock() {
    const b = stops[courseAt]
    const x = b.offsetLeft + b.offsetWidth/2 - strip.scrollLeft
    launch.hidden = x < 0 || x > strip.clientWidth
    launch.style.left = x+'px'
  }
  function response() {
    const page = pages[courseAt], answers = readAnswers(page)
    const done = answers.length && answers.length === page.querySelectorAll('.c-activity').length
    const mood = answers.some(a => a.correct === false) ? 'retry' :
      done && !step(page) && answers.every(a => a.correct === true) ? 'win' : ''
    for (const el of [trip,stops[courseAt]]) {
      if (mood) el.dataset.mood = mood
      else delete el.dataset.mood
    }
  }
  function enter() {
    stops.forEach((b,i) => {
      if (courseAt === i) b.setAttribute('aria-current','step')
      else b.removeAttribute('aria-current')
    })
    const b = stops[courseAt]
    strip.scrollLeft = b.offsetLeft + (b.offsetWidth - strip.clientWidth)/2
    dock()
    response()
  }
  strip.addEventListener('scroll',dock)
  window.addEventListener('resize',enter)
  document.addEventListener('course-enter',enter)
  document.addEventListener('course-answer',response)
  document.addEventListener('course-step',response)
  enter()

  // Draw directly on this stop's example. Leave no stale marks over a
  // changed answer or reveal. Page navigation preserves other stops' ink.
  const pen = top.querySelector('.fp-pen'), undo = top.querySelector('.fp-undo')
  const ns = 'http://www.w3.org/2000/svg'
  const sheet = () => pages[courseAt].querySelector('.fp-sheet')
  function endPen(clear) {
    pen.setAttribute('aria-pressed','false')
    pen.lastElementChild.textContent='画一画'
    undo.hidden = true
    if (clear) sheet()?.remove()
    else sheet()?.removeAttribute('data-draw')
  }
  function board() {
    const svg = document.createElementNS(ns,'svg')
    svg.setAttribute('class','fp-sheet')
    svg.setAttribute('aria-hidden','true')
    svg.setAttribute('viewBox','0 0 1000 1000')
    svg.setAttribute('preserveAspectRatio','none')
    let line
    function point(e) {
      const box = svg.getBoundingClientRect()
      return Math.round((e.clientX-box.left)*1000/box.width)+','+Math.round((e.clientY-box.top)*1000/box.height)
    }
    svg.onpointerdown = e => {
      if (!e.isPrimary) return
      svg.setPointerCapture(e.pointerId)
      line = document.createElementNS(ns,'path')
      line.setAttribute('d','M'+point(e)+'l0,0')
      line.setAttribute('style','stroke:#e64b31;stroke-width:5;stroke-linecap:round;stroke-linejoin:round;fill:none;opacity:.85;vector-effect:non-scaling-stroke')
      svg.append(line)
      undo.disabled=false
    }
    svg.onpointermove = e => {
      if (e.isPrimary && svg.hasPointerCapture(e.pointerId) && line) line.setAttribute('d',line.getAttribute('d')+'L'+point(e))
    }
    pages[courseAt].append(svg)
    return svg
  }
  pen.onclick = () => {
    const svg = sheet() || board()
    if (svg.hasAttribute('data-draw')) return endPen(false)
    svg.setAttribute('data-draw','')
    pen.setAttribute('aria-pressed','true')
    pen.lastElementChild.textContent='完成'
    undo.hidden=false
    undo.disabled=!svg.childElementCount
  }
  undo.onclick = () => {
    const svg = sheet()
    svg.lastElementChild?.remove()
    undo.disabled=!svg.childElementCount
  }
  document.addEventListener('course-enter',() => endPen(false))
  document.addEventListener('course-answer',() => endPen(true))
  document.addEventListener('course-step',() => endPen(true))
  window.addEventListener('resize',() => {
    for (const s of document.querySelectorAll('.fp-sheet')) s.remove()
    endPen(false)
  })
})()
`

export function fixedPlay(input:CourseInput): Surface {
  const html = `<svg class="fp-sky" aria-hidden="true" viewBox="0 0 1440 288" preserveAspectRatio="none">
    <g fill="#ffffff" opacity=".75">
      <path d="M0 123Q20 92 63 97C92 28 187 55 193 95Q253 81 281 124L0 139Z"/>
      <path d="M1440 192C1428 140 1382 132 1348 148C1331 67 1219 67 1190 139Q1157 128 1136 157Q1078 151 1050 194Z"/>
    </g>
    <g fill="none" stroke="#3d94ae" opacity=".6" stroke-width="4" stroke-linecap="round">
      <path d="M990 66q15-5 25 7q4-17 24-20M1086 101q13-2 20 8q6-12 20-12M956 112q12-1 19 8q4-16 18-16"/>
    </g></svg>
    <div class="fp-tools">${wheel}<button type="button" class="fp-undo" hidden>撤一笔</button>
      <button type="button" class="fp-pen" aria-pressed="false"><svg aria-hidden="true" viewBox="0 0 24 24" stroke="#173952" stroke-width="1.8" stroke-linejoin="round">
      <path d="M3 15L15 3L21 9L9 21L2 22Z" fill="#ffcc4f"/><path d="M3 15L9 21L2 22Z" fill="#ffe3c4"/><path d="M13 5L19 11L22 8Q24 6 18 2Q17 1 13 5Z" fill="#ff8167"/>
      </svg><span>画一画</span></button></div>
    ${coast}
    <nav class="fp-trip" aria-label="航线选讲"><div class="fp-strip">${stops(input)}</div>${boat}</nav>`
  return {html,css,script}
}
