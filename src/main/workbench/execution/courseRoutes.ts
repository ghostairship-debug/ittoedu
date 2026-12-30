import type { Route } from './courseRecipes'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'

export type Surface = {html:string;css:string;script:string}

// One chapter declaration covers all following activities up to the next one.
export function chapterEntries(pages: {title:string;chapter?:string}[]) {
  const grouped = pages.some(p => p.chapter?.trim())
  const items: {index:number;name:string}[] = []
  let previous = ''
  for (const [i,page] of pages.entries()) {
    const name = page.chapter?.trim() || (!grouped || !i ? page.title : '')
    if (!name || grouped && name === previous) continue
    previous = name
    items.push({index:i,name})
  }
  return items
}

export function chapters(pages: {title:string;chapter?:string}[]) {
  const items = chapterEntries(pages).map(({index,name}) => '<button data-to="'+index+'">'+text(name)+'</button>')
  return '<nav aria-label="教学板块" class="c-chapters">'+items.join('')+'</nav>'
}

export function pathButtons(paths: Record<string,string> | undefined, pages: {title:string}[]) {
  if (!paths) return ''
  const buttons = Object.entries(paths).map(([label,to]) => {
    const title = pages.findIndex(p => p.title.trim() === to.trim())
    const index = title < 0 && /^\d+$/.test(to) ? Number(to)-1 : title
    if (!pages[index]) return '<span>'+text(label)+' · 找不到场景「'+text(to)+'」</span>'
    return '<button data-to="'+index+'">'+text(label)+'</button>'
  })
  return '<div class="c-paths">'+buttons.join('')+'</div>'
}

const chapterScript = `
const chapters = Array.from(document.querySelectorAll('.c-chapters button'))
const positions = new Map()
for (const b of chapters) b.onclick = () => {
  const at = b.hasAttribute('aria-current') ? undefined : positions.get(b)
  courseGo(at ?? +b.dataset.to)
}
function markChapter() {
  const here = chapters.findLast(b => +b.dataset.to <= courseAt)
  for (const b of chapters) {
    if (b === here) b.setAttribute('aria-current','step')
    else b.removeAttribute('aria-current')
  }
  if (here) {
    positions.set(here,courseAt)
    const list = here.parentElement
    if (list.scrollWidth > list.clientWidth) list.scrollLeft = here.offsetLeft-(list.clientWidth-here.offsetWidth)/2
  }
}
document.addEventListener('course-enter',markChapter)
markChapter()
`

const chapterStyle = `
.c-chapters{position:relative;display:flex;gap:clamp(4px,1vw,22px);padding:0 var(--edge);overflow-x:auto;scrollbar-width:thin}
.c-chapters button{flex:1 0 auto;font-weight:bold;padding:.44em 1em;border:0;border-radius:0;color:var(--muted);border-bottom:3px solid var(--line)}
.c-chapters button[aria-current]{color:var(--accent);border-color:currentColor;background:var(--wash)}
@media(prefers-reduced-motion:no-preference){
.c-chapters button{transition:color .18s,background-color .18s}
.c-chapters button[aria-current]{animation:course-note .28s ease-out}
}
@media(max-width:800px){.c-chapters button{font-size:16px;padding:.35em .65em}}
`

export const pressStyle = `
body[data-course]{
  --paper:#fffbef;--ink:#122e57;--muted:#365b77;--accent:#174db3;--line:#19355949;
  --wash:#c0dcff5e;--right:#086645;--wrong:#b14617;--c-orange:#ec6829;
  --face:'Trebuchet MS','Microsoft YaHei',sans-serif;--display:Georgia,'Microsoft YaHei',serif;
  background:radial-gradient(circle at 95% 95%,#ffe7b577,transparent 29%),var(--paper);
}
.c-top{color:#204270;font-weight:700}
.c-top strong{font-weight:bold;font-size:1.24em}
.c-top strong:before{content:"✳";color:var(--c-orange);font-size:1.26em;margin-right:.48em}
.c-top button{border:none}
.c-chapters{gap:3px;font-size:.93em}
.c-chapters button{position:relative;border-radius:14px 14px 0 0;background:#f6eed8;border:0;border-bottom:3px solid var(--accent)}
.c-chapters button[aria-current]{background:var(--accent);color:white;border-color:var(--accent)}
.c-chapters button[aria-current]:before{content:"";display:inline-block;background:#ffbf46;width:.48em;height:.48em;border-radius:50%;margin-right:.45em}
.c-heading{max-width:100%}
.c-heading h1{font-size:clamp(30px,min(3.55vw,5.9svh),66px);letter-spacing:-.022em}
.c-deck{padding-top:3svh}
.c-task{border:0;padding-left:1.4vw}
.c-task blockquote,.c-scene blockquote{font:600 1.37em/1.42 var(--display);text-align:left}
.c-option,.c-tile{border:1.5px solid #7e98ad;border-radius:12px;background:#fffefa;box-shadow:0 3px #263d7220}
.c-activity .c-feedback{border:0;border-radius:.45em}
.c-nav{border-top:1px solid var(--line)}
.c-nav button{border-radius:2em;border:1.5px solid var(--accent);font-weight:700}
.c-nav [data-act=next]{box-shadow:0 3px 0 #07265f}
.c-steps .c-step{border-color:var(--c-orange)}
@media(max-width:800px){.c-heading h1{font-size:26px}.c-deck{padding-top:1.4svh}.c-task{padding-left:0}}
`

const theatre = `
body[data-nav=story]{--paper:#091120;--ink:#fff8e5;--muted:#e3e8e9;--accent:#ffda8b;--line:#e7f0ff65;--wash:#fffcf116;--right:#b6fbc8;--wrong:#ffbd9c;isolation:isolate;background:#071321}
body[data-nav=story]::before,body[data-nav=story] .c-task:before{display:none}
body[data-nav=story] .c-top,body[data-nav=story] .c-nav{padding:1.1em var(--edge);background:none;border:0}
body[data-nav=story] .c-top strong{color:var(--ink);font-weight:400;letter-spacing:.23em}
body[data-nav=story] .c-top button,body[data-nav=story] .c-nav button{border:none;background:none;clip-path:none;color:var(--ink)}
body[data-nav=story] .c-nav [data-act=next]{color:var(--accent);font-weight:600;font-size:1.07em}
body[data-nav=story] .c-heading h1{font:500 clamp(30px,3vw,56px)/1.2 'STZhongsong','SimSun',serif;letter-spacing:.12em;text-shadow:0 2px 14px #0009;-webkit-text-stroke:0}
body[data-nav=story] .c-deck{padding-block:0}
body[data-nav=story] .slide.active .c-body{display:flex;flex-direction:column;gap:1em;animation:none;align-items:stretch;justify-content:flex-end}
body[data-nav=story] .c-task{padding:0;border:none;gap:.65em;max-width:56em;font-size:clamp(19px,min(2vw,3.2svh),34px);text-shadow:0 2px 8px #0008}
body[data-nav=story] .c-option{background:#0c182bdb}
body[data-nav=story] .c-paths button{border:1px solid var(--accent);border-radius:4px;padding:.55em 1.4em;color:var(--accent);background:#06162a9c}
body[data-nav=story] .c-paths button:hover,body[data-nav=story] .c-paths button:focus-visible{background:var(--accent);color:#05233d}
body[data-nav=story] .c-reference{background:#0e1b30;color:var(--ink);border:1px solid var(--line);box-shadow:none}
@media(prefers-reduced-motion:no-preference){
  @keyframes c-dawn{from{opacity:.08}to{opacity:1}}
  body[data-nav=story] .slide.active .c-scene{animation:c-dawn .65s ease-out}
  body[data-nav=story] .slide.active .c-task{animation:course-entry .5s .1s both}
}
@media(max-aspect-ratio:1/1){
  body[data-nav=story] .slide.active .c-body{justify-content:center}
  body[data-nav=story] .c-nav{position:relative}
}
`

const flowing = `
.c-nav{justify-content:space-between}
.c-top [data-act=restart]{font-size:.91em}
.c-nav button{max-width:64%;white-space:normal}
.c-kicker{display:none}
.c-paths{display:flex;gap:.72em;flex-wrap:wrap}
.c-paths:empty{display:none}
.c-paths button{font-weight:600;color:var(--accent)}
`

export function routeSurface(nav: Route, pages: {title:string;chapter?:string;paths?:Record<string,string>}[]): Surface {
  const tabs = nav === 'sections' || pages.some(p => p.chapter) && nav !== 'linear' && nav !== 'story'
  return {
    html: tabs ? chapters(pages) : '',
    css: (nav === 'deck' && !pages.some(p => p.paths) ? '' : flowing)
      + (tabs ? chapterStyle : '') + (nav === 'story' ? theatre : ''),
    script: tabs ? chapterScript : '',
  }
}
