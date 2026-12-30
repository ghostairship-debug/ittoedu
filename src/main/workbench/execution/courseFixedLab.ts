import type { CourseInput } from './coursePage'
import type { Surface } from './courseRoutes'

// The illuminated ruler is a history of the experiment. It reflects actual
// answers, not just pages visited. Readings stay available during calculation.
const casing = `
body[data-edition=lab]{
  --face:"Segoe UI","Microsoft YaHei UI",sans-serif;--display:var(--face);
  --paper:#081f2c;--ink:#f2fcfb;--accent:#58efe3;--wash:#123e48;--line:#3b616e;
  --right:#67f0b2;--wrong:#ffa374;--muted:#b4cdda;--gold:#ffc55a;
  --edge:max(3.9vw,(100vw - 1680px)/2);font-variant-numeric:tabular-nums;
  background:
    radial-gradient(ellipse at 12% 32%,#00395488,transparent 55%),
    linear-gradient(90deg,#70c8e012 1px,transparent 1px) 0 0/36px 36px,
    linear-gradient(#70c8e012 1px,transparent 1px) 0 0/36px 36px,#081c2b
}
.c-top,.c-nav{gap:.85em;color:var(--ink);padding-block:.55em;background:#071825}
.c-top{border-bottom:1px solid #315261}
.c-top strong{font-weight:650;letter-spacing:.04em}
.c-top button,.c-nav button{border-radius:3px}
.c-top button{font-size:.9em;color:var(--muted)}
.fl-optic{order:-1;flex:none;width:3.1em;height:2.2em;overflow:visible}
.c-deck{padding-block:3svh}
.c-deck>.slide.active{gap:2.2svh}
.c-heading{max-width:100%;align-items:baseline;gap:1.35em}
.c-kicker{display:inline-flex;align-self:center;font:600 1.08em/1 Consolas,monospace;color:var(--accent);letter-spacing:.02em;position:relative}
.c-kicker:after{content:"";margin-left:.6em;width:5px;transform:skew(-15deg);background:currentColor;box-shadow:9px 0 #58efe34a}
.c-heading h1{font-size:clamp(27px,min(3.32vw,5.3svh),67px);font-weight:680;letter-spacing:.025em}
.c-heading:after{content:"";align-self:center;flex:1;min-width:0;height:9px;opacity:.8;
  background:repeating-linear-gradient(90deg,#91b4be 0 1px,transparent 1px 9px) right/100% 100%}
.c-scene{position:relative;line-height:1.62}
.c-scene :is(b,strong){color:var(--gold)}
.c-scene :is(sup,sub){line-height:0}
.c-scene>p:first-child{font-weight:550}
.c-scene>svg{background:#fbfdfb;color:#163743;border-radius:3px}
.c-scene>blockquote{font-size:1.3em;line-height:1.7;text-align:left}
.c-scene:only-child:not(:has(.c-chart,table,svg,canvas,img,.c-compare,.c-parallel)){
  font-size:1.22em;max-width:34em;margin:auto;
  padding:1em 0 1em 1.25em;border-left:4px solid var(--accent)
}
.c-scene:not(:has(.c-chart)) :is(td,th){padding:.4em .46em;line-height:1.4}
.c-scene:not(:has(.c-chart)) th{background:#0d4250;color:var(--accent)}
.c-scene:not(:has(.c-chart)) td{background:#0d2b3b}
.c-body table{overflow-wrap:normal}
.c-stage-scroller{overflow-x:auto}
.c-task{
  --paper:#f2f5ec;--ink:#0c2b36;--accent:#005e65;--wash:#d4eee5;--line:#adc2bd;
  --right:#07673e;--wrong:#b63810;--muted:#446068;
  color:var(--ink);background:linear-gradient(#fffefa,#edf1e7);
  padding:1.15em 1.25em;gap:.65em;position:relative;border:0;
  box-shadow:0 3px 0 #9eb5b5,0 18px 36px #010d155e;border-radius:3px
}
.c-task:after{content:"";position:absolute;inset:0 auto auto 0;width:2.3em;height:5px;background:#038a89;box-shadow:2.3em 0 #ffc358}
.c-task .c-option,.c-task .c-tile{border-radius:3px;background:#fff;color:var(--ink)}
.c-task .c-option[aria-pressed=true],.c-task .c-tile[aria-pressed=true]{border-color:var(--tone);box-shadow:inset .18em 0 var(--tone);background:color-mix(in srgb,var(--tone) 8%,white)}
.c-task .c-index{border-radius:3px;font-family:Consolas,monospace}
.c-task .c-feedback{background:color-mix(in srgb,var(--tone) 10%,white);padding:.5em .68em}
.c-tools{flex-wrap:wrap}
.c-step{background:var(--wash);padding:.55em .8em}
.c-nav{position:sticky;bottom:0;z-index:4;justify-content:space-between;box-shadow:0 -7px 18px #02101b55}
.c-nav [data-act=next]{background:var(--gold);color:#112936;font-weight:680;box-shadow:0 2px 0 #a77827}
.fl-dial{display:flex;align-items:center;gap:1em;flex:1;min-width:0;max-width:42em;margin:auto}
.fl-rail{flex:1;min-width:0;display:flex;position:relative;border-bottom:1px solid #486778}
.fl-rail button{
  flex:1;min-width:0;position:relative;padding:0;border:0;border-radius:0;height:2.3em;background:transparent;
  color:#8da4b3;font:600 .92em Consolas,monospace
}
.fl-rail button:after{content:"";position:absolute;inset:auto 0 0;height:5px;background:repeating-linear-gradient(90deg,currentColor 0 1px,transparent 1px 7px)}
.fl-rail button:not(:disabled):hover{background:#20434e}
.fl-rail button[data-verdict=ok]{color:var(--right)}
.fl-rail button[data-verdict=retry]{color:var(--wrong)}
.fl-rail button[aria-current]{color:var(--gold)}
.fl-rail i{position:absolute;left:0;bottom:-2px;width:var(--step);height:3px;background:var(--gold);box-shadow:0 0 9px #ffcf777a;pointer-events:none}
.fl-rail i:after{content:"";position:absolute;left:50%;bottom:2px;transform:translateX(-50%);border:6px solid transparent;border-bottom-color:var(--gold)}
.fl-dial output{flex:none;font:600 1em Consolas,monospace;color:var(--muted);white-space:nowrap}
.fl-dial output b{font-size:1.3em;color:var(--gold)}
.c-reference{box-shadow:0 18px 80px #01090fc9}
.c-reference article>div{padding:.75em 0;border-top:1px solid var(--line)}
.c-reference article p{margin:.32em 0}
@media(min-width:801px){
 .c-body{grid-template-columns:minmax(0,1.45fr) minmax(0,1fr);gap:3vw}
 .slide .c-body:has(.c-chart,table){grid-template-columns:minmax(0,1.65fr) minmax(0,1fr)}
 .slide .c-body:has(.c-chart,table) .c-task{font-size:.91em}
 .fl-await:not(:has(.c-step:not([hidden]))){visibility:hidden}
 .c-scene .c-chart svg{height:clamp(152px,25svh,340px)}
 .c-scene:has(.c-chart){gap:.36em}
 .c-body .c-task:only-child{padding:1.2em 1.5em}
 .c-deck:has(.c-chart) {padding-block:2svh}
}
@media(max-width:800px){
 .c-heading{gap:.65em;flex-wrap:nowrap}
 .c-heading h1{font-size:clamp(24px,6.3vw,33px)}
 .c-kicker{font-size:.93em}.c-heading:after,.fl-optic,.fl-rail{display:none}
 .fl-dial{justify-content:center}.c-top,.c-nav{gap:.42em}
 .c-nav button{max-width:44%;padding-inline:.48em}.c-task{padding:1em}
 .c-deck{padding-bottom:1.3em}
}
@media(prefers-reduced-motion:no-preference){
 @keyframes fl-light{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
 @keyframes fl-rise{from{opacity:.24;transform:translateY(.4em)}}
 .fl-optic path{stroke-dasharray:1;animation:fl-light .75s ease-in-out both}
 .fl-rail i{transition:transform .36s cubic-bezier(.2,.8,.2,1)}
 .slide.active .c-task{animation:fl-rise .34s .04s ease-out backwards}
}
`

const notebook = `
.fl-slot[aria-expanded=true]{background:#14394a;border-color:var(--accent);color:var(--accent)}
.fl-pocket{padding:.36em var(--edge);display:flex;align-items:center;gap:.7em;background:#0b303f;border-bottom:1px solid var(--line);font-size:.84em}
.fl-pocket button{font-size:.94em}
.fl-pocket .fl-sample{display:flex;text-align:left;align-items:center;gap:.7em;flex:1;min-width:0;overflow-wrap:anywhere;background:#082233}
.fl-sample b{flex:none;color:var(--accent);font:700 1.1em Consolas,monospace}
.fl-sample:nth-child(2) b{color:var(--gold)}
.fl-topline{display:flex;align-items:center;justify-content:space-between;gap:.7em;color:var(--muted);font-size:.82em}
.c-chart .cc-tools{flex-wrap:wrap}
.c-chart .fl-grab{color:var(--accent);border:1px solid currentColor;flex:none;border-radius:3px}
.fl-value{cursor:pointer;font-variant-numeric:tabular-nums}
.c-scene .fl-value:hover,.c-scene .fl-value:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}
.c-scene tr .fl-value[aria-pressed=true]{color:#071825;background:var(--accent)}
.c-scene tr .fl-value[data-trace=Ⅱ]{background:var(--gold)}
@media(max-width:800px){.fl-pocket{flex-wrap:wrap}.fl-pocket .fl-sample{flex-basis:100%}.fl-topline{flex-wrap:wrap}}
@media(prefers-reduced-motion:no-preference){.fl-sample{animation:fl-rise .22s ease-out both}}
`

const readout = `
  const pocket=document.querySelector('.fl-pocket')
  const samples=[]
  const slot=button('读数夹','fl-slot')
  slot.hidden=true
  header.insertBefore(slot,header.lastElementChild)
  function fold(open){
    pocket.hidden=!open
    slot.setAttribute('aria-expanded',String(open))
  }
  slot.onclick=()=>fold(pocket.hidden)
  function display(){
    slot.hidden=!samples.length
    slot.textContent='读数夹 · '+samples.length
    fold(!!samples.length)
    pocket.replaceChildren()
    for(const [i,reading] of samples.entries()){
      const item=button('','fl-sample')
      const letter=i?'Ⅱ':'Ⅰ'
      if(reading.cell){
        reading.cell.dataset.trace=letter
        reading.cell.setAttribute('aria-pressed','true')
      }
      item.append(document.createElement('b'),document.createElement('span'))
      item.firstChild.textContent=letter
      item.lastChild.textContent=reading.text
      item.title='回看 · '+title(pages[reading.index])
      item.onclick=()=>{
        if(courseAt!==reading.index){
          if(resumePage===null)resumePage=courseAt
          courseGo(reading.index)
        }
        reading.anchor.scrollIntoView({block:'nearest'})
      }
      pocket.append(item)
    }
    const clear=button('清空')
    clear.onclick=()=>{samples.splice(0).forEach(release);display()}
    pocket.append(clear)
  }
  function release(s){
    if(!s.cell)return
    delete s.cell.dataset.trace
    s.cell.setAttribute('aria-pressed','false')
  }
  function collect(reading){
    const hit=samples.findIndex(r=>r.anchor===reading.anchor && r.text===reading.text)
    if(hit!==-1)release(samples.splice(hit,1)[0])
    else{
      if(samples.length===2)release(samples.shift())
      samples.push(reading)
    }
    display()
  }
  for(const [index,page] of pages.entries()){
    const scene=page.querySelector('.c-scene')
    if(!scene)continue
    for(const table of scene.querySelectorAll('table')){
      if(table.closest('.c-chart,.c-compare,[contenteditable]') || table.querySelector('button,a,input,[onclick],table'))continue
      const values=Array.from(table.querySelectorAll('td')).filter(cell=>/[0-9]/.test(cell.textContent))
      if(!values.length)continue
      const head=table.rows[0]
      const box=document.createElement('div')
      box.className='c-stage-scroller'
      table.before(box)
      box.append(table)
      const clue=document.createElement('div')
      clue.className='fl-topline'
      clue.textContent='点表中数值夹取两笔读数，翻页可对照'
      box.after(clue)
      for(const cell of values){
        cell.classList.add('fl-value')
        cell.tabIndex=0
        cell.setAttribute('role','button')
        cell.setAttribute('aria-pressed','false')
        cell.onclick=()=>{
          const row=cell.parentElement
          const axis=row.querySelector('th') ?? row.cells[0]
          const labels=[head.cells[cell.cellIndex],axis].filter(v=>v && v!==cell && v.tagName==='TH')
          const text=[...new Set(labels),cell].map(v=>v.textContent.trim()).join(' · ')
          collect({cell,index,text,anchor:cell})
        }
        cell.onkeydown=e=>{
          if(e.key===' '||e.key==='Enter'){e.preventDefault();cell.click()}
        }
      }
    }
    for(const chart of scene.querySelectorAll('.c-chart')){
      const grab=button('夹取读数','fl-grab')
      grab.title='夹取当前一列，翻页对照'
      grab.onclick=()=>{
        const text=Array.from(chart.querySelectorAll('tbody tr'),row=>
          row.cells[0].textContent+' = '+row.cells[1].textContent).join(' · ')
        collect({text,index,anchor:chart})
      }
      chart.querySelector('.cc-tools').append(grab)
    }
  }
`

const controls = `
;(()=>{
  const header=document.querySelector('.c-top')
  for(const steps of document.querySelectorAll('.c-task>.c-steps:only-child')){
    if(steps.parentNode.childNodes.length===1)steps.parentNode.classList.add('fl-await')
  }
  header.prepend(document.querySelector('.fl-optic'))
  const button=(label,className='')=>{
    const b=document.createElement('button')
    b.type='button'
    b.className=className
    b.textContent=label
    return b
  }
  const dial=document.createElement('div')
  dial.className='fl-dial'
  dial.innerHTML='<nav class="fl-rail" aria-label="回看实验过程"></nav><output><b></b> / '+pages.length+'</output>'
  next.before(dial)
  const rail=dial.firstElementChild
  // Keep the scale legible even in a long course. Small screens use native back/next.
  if(pages.length>16)rail.hidden=true
  const cursor=document.createElement('i')
  rail.style.setProperty('--step',100/pages.length+'%')
  const stops=pages.map((page,i)=>{
    const b=button(String(i+1).padStart(2,'0'))
    b.disabled=true
    b.onclick=()=>{resumePage=null;courseGo(i)}
    rail.append(b)
    return b
  })
  rail.append(cursor)
  let resumePage=null
  const resumeButton=button('返回推演')
  resumeButton.hidden=true
  resumeButton.onclick=()=>{const target=resumePage;resumePage=null;courseGo(target)}
  header.insertBefore(resumeButton,header.lastElementChild)
  function reflect(){
    if(resumePage===courseAt)resumePage=null
    resumeButton.hidden=resumePage===null
    for(const [i,b] of stops.entries()){
      if(i===courseAt){
        b.disabled=false
        b.setAttribute('aria-current','step')
        b.title=title(pages[i])
        b.setAttribute('aria-label',b.title)
      }else b.removeAttribute('aria-current')
    }
    cursor.style.transform='translateX('+courseAt*100+'%)'
    dial.querySelector('b').textContent=courseAt+1
  }
  document.addEventListener('course-enter',reflect)
  document.addEventListener('course-answer',event=>{
    const i=pages.indexOf(event.target.closest('.slide'))
    if(i<0)return
    const answers=readAnswers(pages[i])
    stops[i].dataset.verdict=answers.some(a=>a.correct===false)?'retry':
      answers.length===pages[i].querySelectorAll('.c-activity').length && answers.every(a=>a.correct===true)?'ok':''
  })
  reflect()
`

export function fixedLab(input:CourseInput):Surface {
  const hasData=input.pages.some(p=>'chart' in p || /<table\b/i.test(p.main??''))
  const icon=`<svg class="fl-optic" viewBox="0 0 70 42" aria-hidden="true" fill="none" stroke-linecap="round">
    <polygon points="30,3 10,38 49,38" fill="#193e51" stroke="#9abacb" stroke-width="2"/>
    <path pathLength="1" d="M1 25L20 20L40 21" stroke="#ebfdff" stroke-width="3"/>
    <path pathLength="1" d="M40 21L68 10" stroke="#40ede2" stroke-width="2.8"/>
    <path pathLength="1" d="M40 21L68 22" stroke="#80bafc" stroke-width="2.8"/>
    <path pathLength="1" d="M40 21L68 34" stroke="#ffc458" stroke-width="2.8"/>
  </svg>`
  return {
    html:icon+(hasData?'<div class="fl-pocket" aria-label="保留读数" hidden></div>':''),
    css:casing+(hasData?notebook:''),
    script:controls+(hasData?readout:'')+'\n})()',
  }
}
