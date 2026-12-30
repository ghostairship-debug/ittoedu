import type { z } from 'zod'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'
import type { labSchema } from './courseLab'
import { meterSurface } from './courseMeter'
import { plotMarkup, plotScript, plotStyle } from './coursePlot'
import { comparator } from './courseComparator'
import { vessels } from './courseVessels'
import { landscape } from './courseLandscape'
import { press } from './coursePress'
import { fieldNotes } from './courseFieldNotes'
import { forecastScript } from './courseForecast'

type Lab = z.infer<typeof labSchema>

// A declared scale belongs to the whole experiment. Parentheses in object
// names can describe the apparatus. Keep those notes in the source table.
function headingsFor(lab: Lab) {
  const declared=lab.valueUnit?.trim() || (Array.isArray(lab.scene) ? '℃' : '')
  return lab.series.map(({label})=>{
    if (!declared || /[／/][^（）()]+$/.test(label)) return label
    const note=label.match(/[（(]([^（）()]+)[）)]\s*$/)?.[1]?.trim()
    if(note===declared) return label
    if(note && /^(°[CF]|[℃℉K]|摄氏度|华氏度)$/.test(note)) return label
    return label+' / '+declared
  })
}

// A shared scale and a signed difference require paired, comparable readings.
export function canRecord(lab: Lab) {
  const unit = (label:string) => label.match(/[／/（(]\s*([^／/（）()]+)[）)]?$/)?.[1]?.trim()
  const labels=headingsFor(lab)
  return lab.series.length === 2 && lab.values.length > 1 &&
    lab.values.every((v,i) => !i || v > lab.values[i-1]!) &&
    lab.series.every(s => s.values.length === lab.values.length) &&
    unit(labels[0]!) === unit(labels[1]!)
}

export function isCelsius(lab: Lab) {
  return headingsFor(lab).every(h=>/(?:℃|°C|摄氏度)[）)]?$/.test(h.trim()))
}

export function observationPages() {
  return [
    {title:'两条线，怎样变？',main:'从起点看起，找一找两条线什么时候靠得最近。'},
    {title:'同一刻，相差多少？',main:'拖动图上的游标，读出同一刻的两个数。'},
    {title:'截取一段证据',main:'在图上点两次定起终点，拖动 A 或 B 换段。'},
    {title:'用证据判断'},
  ]
}

// A visual choice changes the finish without changing the experiment.
const finishes = {
  field:'',
  studio:'body[data-preset=instrument]{--display:var(--face);background:linear-gradient(140deg,#27364d,#101929)}.r-case{background:linear-gradient(145deg,#486182,#1a2e47)}body[data-preset=instrument] .c-deck{background:#fafafa}',
  press:'body[data-preset=instrument]{background:#292923}.r-case{background:linear-gradient(155deg,#565650,#24231f)}body[data-preset=instrument] .c-heading h1{border-bottom:3px double;padding-bottom:.15em}',
  chalk:'body[data-preset=instrument]{--display:"KaiTi",cursive;background:radial-gradient(ellipse at 20% 30%,#315a4d,#14382f)}.r-case{background:linear-gradient(150deg,#35614e,#163731);border-color:#53381d}.r-index{font-family:var(--display)}',
}

export function recorderSurface(
  lab: Lab, guided: boolean, theme: keyof typeof finishes = 'field',
  junior?: {html: string; css: string; script: string},
) {
  const meter = meterSurface(!!junior)
  const setting = lab.scene
  const axis=lab.axisUnit?.trim() && !/[／/（(]/.test(lab.axis) ? lab.axis+' / '+lab.axisUnit.trim() : lab.axis
  const headings=[axis,...headingsFor(lab)]
  const celsius=isCelsius(lab)
  const art = !guided || junior ? null : Array.isArray(setting) && celsius ? vessels(setting.map(lid=>lid==='covered'))
    : setting==='landscape' ? landscape() : setting==='press' ? press() : comparator()
  const source = '<table><thead><tr>'+headings.map(k=>'<th>'+text(k)+'</th>').join('')+'</tr></thead><tbody>\n'
    +lab.values.map((v,i)=>'<tr><th>'+v+'</th>'+lab.series.map(s=>'<td>'+s.values[i]+'</td>').join('')+'</tr>').join('\n')
    +'\n</tbody></table>'
  return {
    html:`<aside class="r-case" aria-label="双轨记录仪"${guided ? ' data-guided' : ''}${lab.forecast ? ' data-forecast' : ''}>
      <div class="r-rack">${meter.html}</div>
      <div class="r-window"><div class="instrument-plot">${plotMarkup()}</div></div>
      <div class="r-console">
        <button class="r-play" aria-label="逐点播放">▶</button>
        <div class="r-knob"><button aria-label="上一个读数">−</button><div><small></small><output></output></div><button aria-label="下一个读数">＋</button></div>
        <button class="r-pin" data-pin="A">记 A</button><button class="r-pin" data-pin="B">记 B</button>
        <button class="r-clear" aria-label="清空标记">清空</button>
      </div>
    </aside>
    <section class="r-notes" aria-label="课堂证据">
      ${art || junior ? '<div class="r-scene" aria-hidden="true">'+(art?.html ?? '')+'</div>' : ''}
      <div class="r-work"></div>
      <div class="r-receipt"></div>
    </section>
    <dialog class="r-archive">
      <header><strong>实验记录簿</strong><button>关闭</button></header>
      <div class="r-stubs"></div>
      <h3>原始读数</h3>
      ${source}
    </dialog>${junior?.html ?? ''}`,
    css:[recorderStyle,meter.css,plotStyle,finishes[theme],guided ? fieldNotes : lab.forecast ? forecastDock : '',art?.css,junior?.css].join('\n'),
    script:';(() => {\n'+[meter.script,plotScript,art?.script,recorderScript,junior?.script].filter(Boolean).join('\n;')+'\n})();',
  }
}


// A custom lesson can replace the teaching sequence while keeping an
// explicitly requested prediction. Dock it in the instrument, independent
// of which slide is visible, until the teacher dismisses the comparison.
const forecastDock = `
.r-case>.r-notes{display:grid;grid-template-columns:1fr auto;align-items:center;gap:1em;background:#fff7de;padding:.55em .8em;border-radius:.32em;flex:none}
.r-case:has(>.r-notes) .r-rack,.r-case:has(>.r-notes) :is(.r-pin,.r-clear){display:none}
.r-case>.r-notes .r-receipt{margin:0;padding:0;border:0;display:grid}
.r-case>.r-notes .r-action{background:#125853;color:#fff4d5}
.r-case>.r-notes .r-sliders label{display:grid;grid-template-columns:1fr auto;align-items:center;margin-top:.2em}
.r-case>.r-notes .r-sliders input{grid-column:1/-1;width:100%;margin:0;min-height:24px;accent-color:currentColor}
.r-case>.r-notes .r-sliders output{font-weight:bold}
.r-case>.r-notes .r-compare :is(td,th){padding:.15em}
@media(max-width:600px){
 .r-case>.r-notes{display:block}
 .r-case>.r-notes .r-receipt{display:flex}
}
`

const recorderStyle = `
body[data-preset=instrument]{
  --body:#153f48;--paper:#f9f5e7;--ink:#152f35;--muted:#50635c;--line:#a6aca1;
  --accent:#00675f;--wash:#dbeae2;--right:#04634c;--wrong:#aa4024;--c-orange:#c64928;
  --face:"Microsoft YaHei",sans-serif;--display:"STZhongsong","SimSun",serif;
  --edge:clamp(18px,3vw,58px);--air:clamp(12px,1.8vw,36px);
  color:var(--ink);min-height:100svh;padding:0 var(--edge);
  display:grid;grid-template-columns:minmax(0,1.62fr) minmax(0,1fr);
  gap:0 var(--air);grid-template-rows:auto minmax(0,1fr) auto;
  font-size:clamp(17px,min(1.53vw,2.6svh),34px);
  background:radial-gradient(ellipse at 45% -12%,#27555a,transparent 60%),
   repeating-linear-gradient(108deg,#061d1e19 0 1px,transparent 1px 4px),#10333b;
}
body[data-preset=instrument]:has(.c-chapters){grid-template-rows:auto auto minmax(0,1fr) auto}
body[data-preset=instrument]>.c-chapters{grid-column:1/-1;padding:0 0 .5em;--muted:#d6e4da}
body[data-preset=instrument]>.c-chapters button[aria-current]{color:#003f41}
body[data-preset=instrument] :is(.c-top,.c-nav){color:#f5edda;grid-column:1/-1;padding:.65em 0;border:none;gap:1em}
body[data-preset=instrument] .c-top strong{font:700 clamp(24px,2.34vw,46px)/1.3 var(--display);letter-spacing:.04em}
body[data-preset=instrument] .c-top strong::before{content:'';display:inline-block;width:1em;height:.85em;vertical-align:-.03em;margin-right:.55em;background:#efa453;clip-path:polygon(0 46%,18% 46%,29% 4%,51% 79%,64% 24%,75% 46%,100% 46%,100% 58%,68% 58%,65% 51%,51% 100%,30% 31%,25% 58%,0 58%)}
body[data-preset=instrument] .c-top button{border:1px solid #e0e7d160;background:#08272c42;color:#fff4df;padding:.3em .85em}
body[data-preset=instrument] .c-nav{justify-content:space-between}
body[data-preset=instrument] .c-nav button[data-act=next]:hover{color:#1c2929;background:#ffc75c}
body[data-preset=instrument] .c-nav button{color:#fff3d9;border-color:#d6ddd365}
body[data-preset=instrument] .c-nav button[data-act=next]{background:#f6b24d;color:#1d2929;border:0;box-shadow:inset 0 1px #ffe5a3,0 3px #935124;font-weight:700;min-width:7.4em}
body[data-preset=instrument] .c-top button:hover,body[data-preset=instrument] .c-nav button:hover{filter:brightness(1.15);background-color:#38646c}
.r-case{
 display:flex;flex-direction:column;min-width:0;position:relative;gap:clamp(10px,1.8svh,20px);padding:clamp(15px,1.64vw,38px);
 background:linear-gradient(155deg,#345e61,#16474e 34%,#0f373e 97%);
 border:2px solid #081c25;box-shadow:inset 0 0 0 1px #a6c8bd55,inset 0 3px 4px #e9fff93b,inset 0 -6px 7px #0003,0 8px 13px -6px #001013c0;
 border-radius:20px;
}
.r-case:before,.r-case:after{content:'';position:absolute;left:8px;right:8px;top:7px;height:10px;background:radial-gradient(circle at 5px 5px,#a1aba3 1px,#445454 2px,#90a8a1 3px,#122326 4px,transparent 5px) 0 0/10px 10px no-repeat,radial-gradient(circle at 5px 5px,#a1aba3 1px,#445454 2px,#90a8a1 3px,#122326 4px,transparent 5px) 100% 0/10px 10px no-repeat;pointer-events:none}
.r-case:after{top:auto;bottom:7px}
.r-window{flex:1;display:flex;min-height:225px;border:2px solid #00171d;border-radius:6px;box-shadow:0 1px #d4ead379,inset 0 2px 5px #0007;background:#fff4d9;overflow:hidden}
.instrument-plot{flex:1;min-width:0;position:relative}
.r-covered .r-rack{position:relative}.r-covered .r-rack:after{content:"先在图上读数，再揭开表盘核对";position:absolute;inset:0;background:#15383d;color:#fcf2d0;border:2px dashed #eecf8d;display:grid;place-items:center;z-index:2}.r-work tbody tr{cursor:pointer}.r-console,.r-knob{display:flex;gap:.65em;align-items:stretch}
body[data-stageview=touch] .r-covered .r-rack:after{content:"先读曲线，再揭开核对";background:#daefff;color:#143b5a;border:2px dashed #2b5b71;border-radius:1em}
.r-console{align-items:center;justify-content:center;padding:.38em 0 .2em}
.r-console button{min-height:2.65em;flex:none;padding:.4em .82em;border-radius:.35em;font-size:.95em;line-height:1.25;font-weight:700;border:1px solid #171c17;
 color:#183940;background:linear-gradient(#fff8de,#dfd6bb);box-shadow:inset 0 2px #fff9,0 3px #96896c,0 6px 7px #001a21}
.r-console button:hover{filter:brightness(1.08);color:#112e2f}
.r-console button:active{transform:translateY(3px);box-shadow:0 1px 2px #0007}
.r-console .r-play{background:linear-gradient(#ffab52,#ea6f2f);box-shadow:inset 0 2px #ffcf92,0 3px #994116,0 6px 6px #031b23;color:#321d17}
.r-console .r-pin[aria-pressed=true]{background:#ffcb68;box-shadow:inset 1px 3px 3px #a75c2388,0 1px #e6b578}
.r-knob{flex:1;min-width:0;display:flex;align-items:center;gap:.3em;padding:.22em;background:#092329;box-shadow:0 1px #6b918a,inset 0 2px 5px #0009;border-radius:7px}
.r-knob div{flex:1;display:flex;align-items:center;gap:.6em;justify-content:center;flex-wrap:wrap;min-width:0;color:#d4ded3}
.r-knob output{font:bold 1.68em/1.2 Consolas,monospace;color:#ffe0a1;letter-spacing:.04em}
.r-knob button,.r-console .r-clear{color:#f3efdd;background:linear-gradient(#355359,#16373f);border-color:#0c2125;box-shadow:inset 0 1px #87a5a2,0 2px #091e23}
.r-knob button{min-height:2.25em;min-width:2.25em;padding:0}
body[data-preset=instrument] .c-deck{
 position:relative;display:flex;flex-direction:column;gap:.9em;
 margin:.38em .2em .38em 0;padding:clamp(20px,2.35vw,44px);border-radius:3px;
 background:repeating-linear-gradient(0deg,#2d746409 0 1px,transparent 1px 1.75em),linear-gradient(110deg,#fffdf1,#f8f1dc);
 box-shadow:0 3px 1px #c7bda0,2px 5px #e6dac1,0 10px 9px #03181877;
}
body[data-preset=instrument] .c-deck:before{content:'';position:absolute;top:-.55em;left:calc(50% - 2.2em);width:4.4em;height:1.03em;border:1px solid #2f3831;border-radius:.2em;background:linear-gradient(#5a5446,#c9b794 24%,#ebe0bd 34%,#a1967d 51%,#5c5443 84%,#9a8d77);box-shadow:0 4px 4px #39250f38}
body[data-preset=instrument] .c-deck>.slide.active{flex:none;gap:.65em}
body[data-preset=instrument] .c-heading{max-width:none;display:block}
body[data-preset=instrument] .c-heading h1{font-size:clamp(25px,min(2.35vw,4.65svh),52px);color:#173e41}
body[data-preset=instrument] .c-kicker{display:block;color:#a4472c;font:700 .76em var(--face);letter-spacing:.12em;margin:0 0 .65em}
body[data-preset=instrument] .c-body{display:flex;flex-direction:column;align-items:stretch;gap:.65em}
body[data-preset=instrument] .c-scene{font-weight:600}
body[data-preset=instrument] .c-task{padding:0;border:none;font-size:.98em}
.r-notes{display:flex;flex-direction:column;gap:.85em;flex:1}
.r-work:empty,.r-receipt:empty{display:none}
.r-receipt{margin-top:auto;border-top:1px dashed #9c916c;padding-top:.7em}
.r-notes p{margin:.2em 0}
.r-notes strong{color:#00605b}
.r-notes button,.r-archive button{border-color:#84988d;background:#fffcf0;padding:.38em .7em;font-weight:600;margin:.23em .3em .13em 0}
.r-notes button[aria-pressed=true]{background:#1f5552;color:white}
.r-notes table,.r-archive table{width:100%;border-collapse:collapse;text-align:center;font-variant-numeric:tabular-nums}
.r-notes td,.r-notes th,.r-archive td,.r-archive th{border-bottom:1px solid #473b2626;padding:.26em .3em}
.r-notes th,.r-archive th{font-size:.87em}
.r-notes .r-current,.r-archive .r-current{background:#f5dc98}
.r-num{font:bold 1.2em Consolas,monospace}
.r-color0{color:#006d73}.r-color1{color:#b63c22}
.r-archive{max-height:88svh;width:min(94vw,900px);color:#163838;background:#fff9e9;border:0;padding:1.45em;box-shadow:0 20px 60px #0006}
.r-archive::backdrop{background:#051d25bd}
.r-archive header{display:flex;align-items:center;justify-content:space-between;font:700 1.22em var(--display)}
.r-archive tbody tr{cursor:pointer}.r-archive tbody tr:hover{background:#ffebbf}
.r-stubs{display:grid;gap:.8em;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr))}
.r-stubs>div{border-top:2px dotted #7d8572;padding:.4em;background:#ebe6d3}
.r-stubs p{font-size:.92em;margin:.3em 0}
.r-stubs button{font-size:.87em}
.r-note-lines{display:grid;gap:.66em;font-variant-numeric:tabular-nums}
.r-note-lines p{display:flex;gap:.45em;justify-content:space-between;align-items:baseline;flex-wrap:wrap}
.r-note-lines .r-num{font-family:inherit;font-weight:700;font-size:1.13em}
.r-scale{height:.53em;border-radius:2px;background:repeating-linear-gradient(90deg,#6b57352e 0 1px,transparent 1px 5%),#6b573511}
.r-scale i{display:block;height:100%;border-radius:inherit;background:currentColor;transform-origin:left}
@media(prefers-reduced-motion:no-preference){
 @keyframes r-draw{from{transform:scaleX(0)}}
 .r-scale i{animation:r-draw .5s cubic-bezier(.24,.73,.24,1) both}
}
.r-claim{font:700 1.16em/1.56 var(--display);text-wrap:pretty}.r-verdict{border-left:4px solid #b6512d;padding-left:.6em}
.r-verdict.good{border-color:var(--accent)}
.r-index{display:flex;gap:.8em;align-items:center;margin:auto}
.r-index button{background:none;border:0!important;padding:.4em;color:#aec2bc!important;font-size:.96em}
.r-index button[aria-current]{color:#ffcb6c!important;border-bottom:2px solid!important;border-radius:0}
@media(min-width:901px) and (max-height:820px){
 body[data-preset=instrument] .c-deck{padding:1.15em 1.28em .9em;gap:.56em}
 .r-notes{gap:.5em}.r-notes td,.r-notes th{padding:.14em}
}
@media(min-width:901px) and (max-height:665px){
 body[data-preset=instrument]{font-size:16px;--edge:2vw}
 body[data-preset=instrument] :is(.c-top,.c-nav){font-size:15px;padding:.33em 0}
 body[data-preset=instrument] .c-deck{padding:.95em 1em .65em;gap:.3em}
 body[data-preset=instrument] .c-deck>.slide.active{gap:.4em}
 .r-case{gap:8px;padding:14px}.r-window{min-height:177px}
 .r-console{padding:0}.r-notes table{font-size:.93em}
 .r-receipt{padding-top:.38em}
 .r-notes button{font-size:.92em;min-height:36px;padding:.3em .45em}
 .r-notes .r-receipt button{margin-right:.18em}
 .r-notes .r-verdict{line-height:1.4}
}
@media(max-width:900px){
 body[data-preset=instrument]{display:flex;--edge:3vw;font-size:17px}
 .r-case{padding:14px;gap:10px;border-radius:12px}
 .r-console{gap:5px}.r-console button{font-size:15px;padding:.4em .55em}
 .r-knob{gap:3px}.r-knob button{min-width:1.8em}
 .r-knob div{gap:0}.r-knob small{font-size:11px}.r-knob output{font-size:1.32em}
 .r-window{flex:none;min-height:0;height:clamp(168px,26svh,275px)}
 body[data-preset=instrument] .c-deck{margin-top:1.1em;padding:1.25em}
 .r-index{display:none}
 body[data-preset=instrument] .c-top{flex-wrap:wrap;gap:.45em}
 body[data-preset=instrument] .c-top strong{font-size:21px;flex-basis:45%}
 body[data-preset=instrument] .c-top button{padding:.22em .42em;font-size:14px}
 body[data-preset=instrument] .c-nav{position:sticky;bottom:0;z-index:4;background:#10333b}
}
@media(max-width:460px){.r-knob div{flex-direction:column}.r-knob small{max-width:6em;overflow:hidden;white-space:nowrap}.r-console .r-clear{font-size:13px;padding:.22em}.r-console button{padding:.4em .42em}}
@media(prefers-reduced-motion:no-preference){
 @keyframes r-spool{from{opacity:.2;transform:translateY(-12px);clip-path:inset(0 0 90% 0)}to{opacity:1;transform:none;clip-path:inset(0)}}
 .r-stubs>div:first-child{animation:r-spool .4s ease-out}
}
`

const recorderScript = `
let onObservation
const $ = s => document.querySelector(s)
const rack = $('.r-case'), notes = $('.r-notes'), work = $('.r-work'), ticket = $('.r-receipt')
const book = $('.r-archive'), grid = book.querySelector('table'), guided = rack.hasAttribute('data-guided')
const keys = Array.from(grid.tHead.rows[0].cells, cell => cell.textContent.trim())
const raw = Array.from(grid.tBodies[0].rows)
const [ticks,...series] = keys.map((_,j)=>raw.map(row=>Number(row.cells[j].textContent.trim())))
const labels = keys.slice(1)
${forecastScript}
function limits(count){
  const domain=series.flatMap(col=>col.slice(0,count))
  const low = Math.min(...domain), high = Math.max(...domain)
  const unit = 10**Math.floor(Math.log10((high-low || Math.abs(high) || 1)/4))
  const pitch = [1,2,2.5,5,10].find(v => v*unit >= (high-low)/4)*unit
  const base = Math.floor(low/pitch)*pitch
  const top = Math.max(base+4*pitch,Math.ceil(high/pitch)*pitch)
  return [base,top]
}
const fmt = n => String(Number(n.toPrecision(10)))
const diff = (v,u)=>Number((v-u).toPrecision(12))
const tag = name => name.replace(/[（(／/][^（(／/]+$/,'').trim() || name
const suffix = name => name.match(/[（(／/]([^（(／/）)]+)[）)]?$/)?.[1]?.trim() || ''
// Keep apparatus notes on the instrument and the source sheet. When
// object names are already distinct, use their short form in sentences.
const names=labels.map(tag)
const shortNames=names.map(tag)
const pairName = j => shortNames[0]===shortNames[1]?names[j]:shortNames[j]
const val = i => fmt(ticks[i])+suffix(keys[0])
const now = $('.r-knob output'), play = $('.r-play'), saveA = $('[data-pin=A]'), saveB = $('[data-pin=B]')
const prev = $('.r-knob button:first-child'), nextTick = $('.r-knob button:last-child')
const append = (el,name,str,cls) => {
  const item = document.createElement(name)
  if (cls) item.className=cls
  if(str!=null) item.textContent=str
  el.append(item)
  return item
}
const btn = (el,name,cmd) => {const b=append(el,'button',name);b.onclick=cmd;return b}
const scene=$('.r-scene')
const timeOfDay=/^(?:时刻|时间|钟点|当地时间)/.test(keys[0]) && /^(时|点|h)$/.test(suffix(keys[0])) && ticks[0]>=0 && ticks[last]<=24
const saved = []
let reason=['',''],proof
let cursor=0,a=null,b=null,answer, timer, hideMeters=false,aligned=false
const steps = ['观察','读数','取证','判断']
const buttons=[]
const opening=pages[0].querySelector('.c-heading h1')
const openingTitle=opening.textContent
const badge = btn($('.c-top'),'记录簿',showBook)
badge.className='r-ledger'
$('.c-top').insertBefore(badge,$('.c-top [data-act=restart]'))
$('.r-knob small').textContent=keys[0]
$('.c-deck').append(notes)
if (guided) {
  for(let i=0;i<4;i++) pages[i].querySelector('.c-kicker').textContent='实验手记　/　'+steps[i]
  if (mode==='quest') {
    // Use the instrument's live result. Moving either mark revokes a stale verdict.
    pages[2].courseComplete=()=>!!compare(a,b)
    pages[3].courseComplete=()=>!!proof && answer===compare(a,b)?.truth
  } else if (!document.querySelector('.c-chapters') && mode!=='linear' && mode!=='deck') {
    const nav=append($('.c-nav'),'nav',null,'r-index')
    nav.setAttribute('aria-label','实验环节')
    $('.c-nav').insertBefore(nav,next)
    for (const [i,name] of steps.entries())buttons.push(btn(nav,name,()=>courseGo(i)))
  }
} else pages.forEach((p,i)=>p.querySelector('.c-kicker').textContent='实验手记　/　'+String(i+1).padStart(2,'0'))
function compare(A,B){
  if(A==null||B==null||A===B)return
  const start=Math.min(A,B), end=Math.max(A,B)
  const delta=series.map(col=>diff(col[end],col[start]))
  const word=delta.every(v=>v<=0)?'下降':delta.every(v=>v>=0)?'上升':'变化'
  const mag=delta.map(Math.abs)
  const subject=(start+end)%2
  return {start,end,delta,word,mag,subject,truth:mag[subject]>mag[1-subject]}
}
function describe(c) {
  return series.map((col,j)=>pairName(j)+'从 '+fmt(col[c.start])+' 到 '+fmt(col[c.end])+'，'+(c.delta[j]===0?'没有变化':(c.delta[j]>0?'上升 ':'下降 ')+fmt(c.mag[j])+suffix(labels[j]))).join('。')+'。'
}
function interval(c){return val(c.start)+' → '+val(c.end)}
function claim(c){
  const action = c.word==='下降'?'降得更多':c.word==='上升'?'增加得更多':'变化更大'
  return '“'+pairName(c.subject)+'比'+pairName(1-c.subject)+action+'。”'
}
function explanation(c){
  const gap=Math.abs(diff(c.mag[0],c.mag[1]))
  const relation=!gap?'两组变化一样大。':pairName(c.mag[0]>c.mag[1]?0:1)+(c.word==='下降'?'多降了 ':c.word==='上升'?'多增加了 ':'的变化多了 ')+fmt(gap)+suffix(labels[0])+'。'
  return describe(c)+relation
}
function receipt(el,c,peak=Math.max(...c.mag)){
  if(el===ticket)endpoints(el,c)
  else append(el,'strong',interval(c))
  const lines=append(el,'div',null,'r-note-lines')
  for(const [j,col] of series.entries()){
    const line=append(lines,'div',null,'r-color'+j)
    const row=append(line,'p')
    const u=col[c.start],v=col[c.end]
    const name=c.delta[j]===0?'不变':v>u?'上升':'下降'
    append(row,'b',pairName(j)+' · '+name)
    const small=Math.min(u,v)
    const formula=fmt(Math.max(u,v))+' − '+(small<0?'('+fmt(small)+')':fmt(small))+' = '+fmt(c.mag[j])
    append(row,'span',formula+suffix(labels[j]),'r-num')
    const ink=append(append(line,'div',null,'r-scale'),'i')
    ink.style.width=(peak?100*c.mag[j]/peak:0)+'%'
  }
}
function storeInterval() {
  const c=compare(a,b)
  if (!c) return
  if(!saved.some(m=>m.a===a&&m.b===b&&m.answer===answer&&m.proof===proof&&m.reason.every((v,i)=>v===reason[i]))){
    saved.unshift({a,b,answer,proof,reason:reason.slice()})
    badge.textContent='记录簿 · '+saved.length
  }
  showBook()
}
function showBook(){
  stop()
  if(masked){courseGo(0);return}
  const box=book.querySelector('.r-stubs')
  box.replaceChildren()
  if (!saved.length) append(box,'p','点一行读数可以移动游标。在取证或判断时，按「存入记录簿」就能留下证据。')
  // Distances on different slips are read side by side.
  const peak=saved.reduce((n,item)=>Math.max(n,...compare(item.a,item.b).mag),0)
  saved.forEach((item,k)=>{
    const c=compare(item.a,item.b), stub=append(box,'div')
    receipt(stub,c,peak)
    if(item.answer!=null)append(stub,'p',claim(c)+'　'+(item.answer?'同意':'不同意')+' · '+(item.answer!==c.truth?'再想一想':item.proof==='checked'?'证据正确':item.proof?'已讲评':'待举证'))
    btn(stub,'回到这段',()=>{
      challenge=null;a=item.a;b=item.b;answer=item.answer;reason=item.reason.slice();proof=item.proof;book.close()
      if(guided)courseGo(answer==null?2:3)
      seek(item.b)
      updateWork()
    })
    btn(stub,'移除',()=>{saved.splice(k,1);badge.textContent='记录簿'+(saved.length?' · '+saved.length:'');showBook()})
  })
  if(!book.open)book.showModal()
}
book.querySelector('button').onclick=()=>book.close()
book.onclick=e=>{if(e.target===book)book.close()}
function locate(row,i){
  row.tabIndex=0
  row.onclick=()=>{seek(i);if(book.open)book.close()}
  row.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();row.click()}}
}
raw.forEach(locate)
function endpoints(el,c){
  const row=append(el,'div',null,'r-endpoints')
  for(const i of [c.start,c.end]){
    if(row.children.length)append(row,'span',' → ')
    const chip=btn(row,(a===i?'A':'B')+' · '+val(i),()=>seek(i))
    chip.dataset.point=i
  }
  const replay=btn(row,'回放这段',()=>{if(timer){stop();return}
    read(c.start)
    replay.textContent='停止回放'
    notes.classList.add('r-running')
    play.textContent='Ⅱ';play.setAttribute('aria-label','暂停')
    timer=setInterval(()=>{read(cursor+1);if(cursor>=c.end)stop()},Math.max(120,Math.min(1020,3900/(c.end-c.start))))
  })
  replay.className='r-replay'
}
function alignButton(el){
  if(masked)return
  if(aligned)append(el,'p',(onObservation?'上方数字':'表盘')+'显示实测值。曲线从 0 起算，负数表示减少。')
  const toggle=btn(el,aligned?'还原曲线':'把起点对齐',()=>{
    stop();aligned=!aligned
    read(cursor)
    updateWork()
  })
  toggle.setAttribute('aria-pressed',String(aligned))
}
// A follow-up must have a witness in the actual readings. Keep the span
// fixed and accept every solution, including on an uneven sampling grid.
let challenge
const spanOf=c=>diff(ticks[c.end],ticks[c.start])
const gapOf=c=>diff(c.mag[0],c.mag[1])
function findChallenge(base){
  const span=spanOf(base), gap=gapOf(base)
  let alternative
  for(let i=0,j=1;i<ticks.length-1;i++){
    j=Math.max(i+1,j)
    while(j<ticks.length && diff(ticks[j],ticks[i])<span)j++
    if(j===ticks.length)break
    if(diff(ticks[j],ticks[i])!==span)continue
    const other=gapOf(compare(i,j))
    if(other*gap<0)return {span,reverse:Math.sign(other)}
    if(Math.abs(other)!==Math.abs(gap))alternative={span,gap:Math.abs(other)}
  }
  return alternative
}
function investigate(c,checked=false){
  const {span,reverse,gap}=challenge
  const unit=suffix(keys[0]), size=fmt(span)+unit
  const goal=reverse?'这次让'+pairName(reverse>0?0:1)+'的变化更大。':
    gap===0?'两组变化一样大。':'两组各自的变化量相差 '+fmt(gap)+suffix(labels[0])+'。'
  append(work,'strong','换段挑战')
  append(work,'p','再找一段，间隔仍是 '+size+'。'+goal,'r-claim')
  if(!c)append(work,'p','在图上用 A 和 B 标出两个不同的位置。')
  else {
    const matches=spanOf(c)===span && (reverse?Math.sign(gapOf(c))===reverse:Math.abs(gapOf(c))===gap)
    append(work,'p',interval(c)+'　间隔 '+fmt(spanOf(c))+unit)
    if(checked){
      const feedback=append(work,'div',null,'r-verdict'+(matches?' good':''))
      feedback.setAttribute('role','status')
      append(feedback,'strong',matches?'✓ 找到了':'再试一次')
      append(feedback,'p',matches?explanation(c):spanOf(c)!==span?'先让两个标记相隔 '+size+'。':'间隔对了。再比较两条线各自的起点和终点。')
    }
    if(checked&&matches)btn(ticket,'存入记录簿',storeInterval)
    else btn(ticket,'验证这段',()=>{work.replaceChildren();ticket.replaceChildren();investigate(c,true)})
  }
  btn(ticket,'回到判断',()=>{challenge=null;updateWork()})
}
function askProof(c){
  append(work,'strong','判断有了，把两组变化量填出来。')
  const form=append(work,'form',null,'r-reasons')
  const fields=labels.map((name,j)=>{
    const row=append(form,'label',null,'r-color'+j)
    append(row,'b',pairName(j))
    const input=append(row,'input')
    input.inputMode='decimal'
    input.autocomplete='off'
    input.value=reason[j]
    input.oninput=()=>{reason[j]=input.value;input.removeAttribute('aria-invalid');hint.textContent=''}
    append(row,'span',suffix(name))
    return input
  })
  const hint=append(work,'p',null,'r-hint')
  hint.setAttribute('role','status')
  function check(e){
    e.preventDefault()
    const j=fields.findIndex((el,i)=>!el.value.trim() || Number(el.value)!==Number(fmt(c.mag[i])))
    if(j===-1){proof='checked';updateWork();return}
    const el=fields[j]
    const endpoint=el.value.trim() && Number(el.value)===series[j][c.end]
    hint.textContent=pairName(j)+(endpoint?'填的是终点读数。':'再算一次。')+'看看起点和终点相差多少。'
    el.setAttribute('aria-invalid','true')
    el.select()
  }
  form.onsubmit=check
  append(form,'button','核对证据','r-action').type='submit'
  btn(ticket,'回看算式',()=>courseGo(2))
  btn(ticket,'展开讲评',()=>{proof='teacher';updateWork()})
}
const timed=/时间|时刻|日期|天数|小时|分钟/.test(tag(keys[0])) || /^(秒|分|时|日|天|周|月|年|分钟|小时|h|min|s)$/.test(suffix(keys[0]))
function limitOfSamples(c){
  const change=c.delta.every(v=>v>0)?'上升':c.delta.every(v=>v<0)?'下降':null
  return change ? '两组读数都'+change+'了。中间没有记录，无法判断哪组先开始'+change+'。'
    : '只有两端的实测值，连线不能告诉我们中间每一点的读数。'
}
function verdict(c){
  endpoints(work,c)
  append(work,'p',claim(c),'r-claim')
  const group=append(work,'div',null,'r-opinion')
  for(const yes of [true,false]){
    const choice=btn(group,yes?'同意':'不同意',()=>{
      stop();answer=yes
      updateWork()
      work.querySelector('.r-opinion button[aria-pressed=true]')?.focus({preventScroll:true})
    })
    choice.setAttribute('aria-pressed',String(answer===yes))
  }
  if(answer==null){append(ticket,'p','先作判断，再比较这段里两组各变了多少。');return}
  const good=answer===c.truth
  if(good && !proof)return askProof(c)
  const feedback=append(work,'div',null,'r-verdict'+(good?' good':''))
  feedback.setAttribute('role','status')
  append(feedback,'strong',good?(proof==='checked'?'✓ 判断和证据都正确':'判断正确 · 讲评'):'再比一比')
  append(feedback,'p',good?explanation(c):'两组都从 '+val(c.start)+' 看到 '+val(c.end)+'。各自的起点和终点相差多少？')
  if(!good)btn(feedback,'再看计算',()=>courseGo(2))
  else {
    const bars=append(feedback,'div',null,'r-proof')
    const peak=Math.max(...c.mag)
    for(const [j,d] of c.mag.entries()){
      const row=append(bars,'div',null,'r-color'+j)
      append(row,'b',pairName(j))
      append(append(row,'div',null,'r-scale'),'i').style.width=(peak?d/peak*100:0)+'%'
      append(row,'span',fmt(d)+suffix(labels[j]))
    }
  }
  if(good && timed){
    const part=compare(c.start,c.start+1)
    append(work,'p',interval(part)+'　'+limitOfSamples(part),'r-limit')
  }
  if(!good)alignButton(ticket)
  if(!masked)btn(ticket,'存入记录簿',storeInterval)
  const task=good && !masked && findChallenge(c)
  if(task)btn(ticket,'换段挑战',()=>{challenge=task;clear()})
  else btn(ticket,'换一段判断',()=>{clear();courseGo(2)})
}
function inferFromSamples(){
  const start=Math.min(cursor,limit()-1), end=start+1
  const c=compare(start,end)
  stop()
  const box=append(work,'div',null,'r-boundary')
  append(box,'strong',interval(c))
  append(box,'p',limitOfSamples(c))
  btn(box,'用这两次取证',()=>{
    a=start;b=end;resetJudgment();aligned=false;courseGo(2)
    ticket.querySelector('.r-replay')?.click()
  })
}
function observation(){
  const strip=append(work,'div',null,'r-strip')
  const stride=Math.max(1,Math.ceil(last/7))
  for(let i=0;i<=last;i++){
    if(i!==last && (i%stride || last-i<stride*.55))continue
    const tick=btn(strip,fmt(ticks[i]),()=>seek(i))
    tick.dataset.point=i
    tick.setAttribute('aria-label','定位到 '+val(i))
  }
  const caption=append(work,'p',null,'r-caption')
  append(caption,'span',keys[0])
  append(caption,'b',null,'r-counter')
  btn(ticket,'播放变化',()=>{if(timer)stop();else{read(0);toggle()}}).className='r-action r-watch'
  if(last>=2)btn(ticket,'预测末点',beginForecast)
}
function updateWork(){
  const c=compare(a,b), stage=guided?courseAt:-1
  work.replaceChildren();ticket.replaceChildren()
  if(guided)buttons.forEach((node,i)=>i===courseAt?node.setAttribute('aria-current','step'):node.removeAttribute('aria-current'))
  if(guided){
    if(stage===0){
      opening.textContent=masked?'补上最后一笔':guesses?'和实测比一比':openingTitle
    }
    const first = masked ? '读已知点 →' : onObservation && !guesses ? '去看曲线 →' : '动手读数 →'
    if(mode==='quest')document.dispatchEvent(new Event('course-answer'))
    else next.textContent=[first,'选一段比较 →','作出判断 →',masked?'回到预测':'翻看记录簿'][stage]
    notes.dataset.stage=stage
    rack.dataset.stage=stage
    notes.dataset.mode=masked?'forecast':guesses&&stage===0?'review':'lesson'
    scene.hidden=stage>2 || hideMeters
    notes.classList.toggle('has-evidence',stage===2 && !!c)
    badge.hidden=masked && !stage
    badge.textContent=masked?'回到预测':'记录簿'+(saved.length?' · '+saved.length:'')
    raw[last].hidden=masked
  }
  if(!guided && rack.hasAttribute('data-forecast')){
    badge.hidden=masked
    raw[last].hidden=masked
    if(masked || guesses){
      if(notes.parentElement!==rack)rack.prepend(notes)
      if(masked)forecastPanel()
      else forecastReview()
      showCursor()
      return
    }
    if(notes.parentElement===rack)$('.c-deck').append(notes)
  }
  if(stage===0){
    if(masked)forecastPanel()
    else if(guesses)forecastReview()
    else observation()
  } else if(stage===1){
    append(work,'strong',tag(keys[0])+'　'+val(cursor),'r-clock')
    for (const [j,col] of series.entries()){
      const line=append(work,'p',null,'r-color'+j)
      append(line,'span',pairName(j)+'　')
      append(line,'b',hideMeters?'？':fmt(col[cursor])+suffix(labels[j]),'r-num')
    }
    if(!hideMeters) {
      const v0=series[0][cursor],v1=series[1][cursor]
      const compareRead=btn(ticket,'比较这个点',()=>{
        compareRead.replaceWith(document.createTextNode(v0===v1?'这一点的两组读数相同。':pairName(v0>v1?0:1)+'的读数更高，相差 '+fmt(Math.abs(diff(v0,v1)))+suffix(labels[0])+'。'))
      })
    }
    if(!hideMeters && timed){
      const question=btn(ticket,'能判断先后吗？',()=>{question.remove();inferFromSamples()})
    }
    const meterName = onObservation ? '读数' : '表盘'
    btn(ticket,hideMeters?'揭开'+meterName:'遮住'+meterName+'，试读曲线',()=>{
      stop();hideMeters=!hideMeters
      rack.classList.toggle('r-covered',hideMeters)
      $('.r-rack').setAttribute('aria-hidden',String(hideMeters))
      read(cursor);updateWork()
    })
  } else if(stage===3 && challenge)investigate(c)
  else if(!c){
    const prompt=a!=null&&a===b?'两个标记在同一处。请把其中一个移到别处。':
      a==null&&b==null?'在曲线上选点，用下方的 A 和 B 留下标记。':
      '已记 '+(a==null?'B · '+val(b):'A · '+val(a))+'，请再选一处。'
    if(!guided||stage===3||a!=null||b!=null)append(ticket,'p',prompt)
    if(stage===3)btn(ticket,'回去取证',()=>courseGo(2))
  } else if(stage===3)verdict(c)
  else {
    receipt(ticket,c)
    alignButton(ticket)
    if(!masked)btn(ticket,'存入记录簿',storeInterval)
    if(a>b)append(ticket,'small','按横轴由小到大比较')
  }
  showCursor()
}
function showCursor(){
  for(const node of notes.querySelectorAll('[data-point]'))node.setAttribute('aria-pressed',String(Number(node.dataset.point)===cursor))
  const counter=work.querySelector('.r-counter')
  if(counter)counter.textContent='第 '+(cursor+1)+' 次　/　共 '+ticks.length+' 次'
  raw.forEach((r,i)=>r.classList.toggle('r-current',i===cursor))
}
function selectReading(i,A,B) {
  stop()
  const changed=a!==A || b!==B
  if(changed){
    a=A;b=B;resetJudgment()
    if(!compare(a,b))aligned=false
  }
  read(i)
  if(changed)updateWork()
}
function mark(which){seek(cursor,which)}
function clear(){selectReading(cursor,null,null)}
document.addEventListener('labselect',({detail})=>{
  if(!detail)return
  const {i=cursor,a:A=a,b:B=b}=detail
  const valid=n=>Number.isInteger(n) && n>=0 && n<=limit()
  if(!valid(i) || (A!==null && !valid(A)) || (B!==null && !valid(B)))return
  if(i!==cursor || A!==a || B!==b)selectReading(i,A,B)
})
let reported
function reportReading(){
  const count=limit()+1
  const key=[courseAt,cursor,a,b,count].join(',')
  if(reported===key)return
  reported=key
  document.dispatchEvent(new CustomEvent('labchange',{detail:{
    i:cursor,a,b,x:ticks.slice(0,count),series:series.map(col=>col.slice(0,count))
  }}))
}
function stop(){
  clearInterval(timer);timer=null
  const replay=$('.r-replay')
  if(replay)replay.textContent='回放这段'
  notes.classList.remove('r-running')
  const watch=$('.r-watch');if(watch)watch.textContent='播放变化'
  play.textContent='▶';play.setAttribute('aria-label','逐点播放')
  onObservation?.()
}
function toggle(){
  if(timer)return stop()
  if(cursor===limit())read(0)
  const watch=$('.r-watch');if(watch)watch.textContent='暂停'
  play.textContent='Ⅱ';play.setAttribute('aria-label','暂停')
  timer=setInterval(()=>{read(cursor+1);if(cursor===limit())stop()},1060)
  onObservation?.()
}
function seek(i,pin){
  i=Math.min(i,limit())
  selectReading(i,pin==='A'?i:a,pin==='B'?i:b)
}
function resetJudgment(){answer=proof=undefined;reason=['','']}
function read(i){
  cursor=Math.min(limit(),Math.max(0,i))
  now.textContent=fmt(ticks[cursor])
  prev.disabled=!cursor;nextTick.disabled=cursor===limit()
  for(const [el,n,letter] of [[saveA,a,'A'],[saveB,b,'B']]){
    el.setAttribute('aria-pressed',String(n!=null))
    el.textContent=n==null?'记 '+letter:letter+' · '+fmt(ticks[n])
  }
  const values=series.map(col=>col[cursor])
  const [base,top]=masked ? visibleScale : fullScale
  setMeters(labels,values,base,top)
  if(scene && typeof illustrate==='function')illustrate(values,base,top,(ticks[cursor]-ticks[0])/(ticks[last]-ticks[0]),timeOfDay?ticks[cursor]:undefined)
  renderPlot(cursor,a,b,aligned,masked,(!guided || courseAt===0) && guesses?.some(Number.isFinite)?guesses:null)
  showCursor()
  if(guided&&courseAt===1){
    const clock=work.querySelector('.r-clock')
    if(clock && clock.textContent!==tag(keys[0])+'　'+val(cursor))updateWork()
    work.querySelectorAll('.r-num').forEach((node,j)=>node.textContent=hideMeters?'？':fmt(series[j][cursor])+suffix(labels[j]))
  }
  onObservation?.()
  // The author's listener may be in a later script tag. Publish the latest selection.
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',reportReading,{once:true})
  else queueMicrotask(reportReading)
}
const visibleScale=limits(last)
const fullScale=limits(last+1)
const renderPlot = makePlot(ticks,series,keys[0],seek,suffix(labels[0]))
if(guided){
  const sheet=$('.plot-sheet')
  let tap
  sheet.addEventListener('pointerdown',e=>{
    tap=e.isPrimary && !e.button && courseAt===2 && !e.target.closest('[data-handle]') ? e : null
  })
  sheet.addEventListener('pointerup',e=>{
    if(tap?.pointerId!==e.pointerId || Math.hypot(e.clientX-tap.clientX,e.clientY-tap.clientY)>6)return
    tap=null
    if(a==null && cursor!==b)mark('A')
    else if(b==null && cursor!==a)mark('B')
  })
}
play.onclick=toggle;prev.onclick=()=>seek(cursor-1);nextTick.onclick=()=>seek(cursor+1)
saveA.onclick=()=>mark('A');saveB.onclick=()=>mark('B');$('.r-clear').onclick=clear
document.addEventListener('course-enter',()=>{
  stop();challenge=null;hideMeters=false;aligned=false;rack.classList.remove('r-covered');$('.r-rack').removeAttribute('aria-hidden');read(cursor);updateWork()
})
if(mode==='quest'){
  document.addEventListener('course-map',stop)
}else if(guided){
  window.courseNextRoute=()=>{
    if(courseAt!==pages.length-1)return false
    if(masked)courseGo(0);else if(answer!=null)storeInterval();else showBook()
    return true
  }
}
read(masked?last-1:0);updateWork()
`
