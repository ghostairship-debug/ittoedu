import type { Surface } from './courseRoutes'
import type { CourseInput } from './coursePage'
import { escapeHtmlAttribute as attr } from '../../../shared/html/htmlSourceEscaping'

type Direction = 'trail' | 'folio' | 'studio'

const base = `
.c-top,.c-nav{
  position:relative;z-index:3;flex:none;min-width:0;gap:clamp(10px,1.65vw,29px);
  padding-block:8px;font-size:clamp(16px,1.28vw,23px);color:var(--ink)
}
.c-top{border-bottom:1px solid var(--line)}
.c-top strong{font:700 1.09em/1.45 var(--display)}
.c-top [data-act=restart]{font-size:.9em;border:none;color:var(--muted);padding-inline:.2em}
.c-nav{min-height:66px;background:color-mix(in srgb,var(--paper) 90%,transparent)}
.c-nav button,.c-top button,.dn-sheet button{border-radius:var(--radius);font-weight:650}
.c-nav [data-act=next]{padding:.48em 1.35em;font-weight:750}
.c-nav [data-act=next]:hover{filter:brightness(1.06)}
.dn-open{background:var(--paper);color:var(--accent);display:inline-flex;gap:.48em;align-items:center}
.dn-open svg{width:1.3em;height:1.3em}
.dn-sheet{
  padding:0;color:var(--ink);background:var(--paper);width:min(90vw,58em);
  border:1px solid var(--line);border-radius:var(--radius);max-height:86svh;overscroll-behavior:contain;
  font:500 clamp(17px,1.45vw,28px)/1.55 var(--face);overflow-wrap:anywhere;box-shadow:0 24px 70px #081e3040
}
.dn-sheet::backdrop{background:#051120aa;backdrop-filter:blur(5px)}
.dn-head{padding:.8em 1.35em;display:flex;position:sticky;top:0;align-items:center;z-index:2;
  justify-content:space-between;background:var(--paper);border-bottom:1px solid var(--line)}
.dn-head h2{font:700 1.42em var(--display)}
.dn-leaves{padding:1.2em 1.45em;display:grid;gap:1em}
.dn-leaves p{white-space:pre-line}
.dn-leaves .dn-response{font-size:.94em;color:var(--accent);border-left:.18em solid;padding-left:.6em}
.dn-response[data-revisit]{color:var(--wrong)}
.dn-leaves>.dn-row{display:grid;gap:.55em;align-content:start;min-width:0}
.dn-row>button{color:var(--accent);text-align:left;justify-self:start;border:none;padding:0}
.dn-rail{flex:1;display:flex;align-items:center;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}
@media(max-width:800px){
 .c-top,.c-nav{font-size:15px;gap:9px;padding-inline:3.5vw}
 .c-nav{position:sticky;bottom:0;padding-bottom:max(.6em,env(safe-area-inset-bottom));background:var(--paper)}
 .c-nav button,.c-nav [data-act=next]{padding-inline:.48em;min-width:0}
 .dn-sheet{width:95vw}
 .dn-leaves,.dn-head{padding:.8em}
 .dn-open{padding-inline:.5em}
}
@media(prefers-reduced-motion:no-preference){
 .dn-sheet[open]{animation:dn-open .22s ease-out}
 @keyframes dn-open{from{opacity:0;transform:translateY(14px)}}
 .c-nav button,.dn-open{transition:background .2s,transform .18s}
 .c-nav button:active,.dn-open:active{transform:scale(.96)}
}
`

const common = `
  const topBar = document.querySelector('.c-top')
  const dock = document.querySelector('.c-nav')
  const sheet = document.querySelector('.dn-sheet')
  const leaves = sheet.querySelector('.dn-leaves')
  const chapters = JSON.parse(sheet.dataset.titles)
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const visited = new Set()
  const make = (tag, value, cls) => {
    const node = document.createElement(tag)
    if (value) node.textContent = value
    if (cls) node.className = cls
    return node
  }
  const open = sheet.querySelector('.dn-open')
  topBar.insertBefore(open,topBar.querySelector('[data-act=restart]'))
  sheet.querySelector('.dn-head button').onclick = () => sheet.close()
  const returnTo = i => { sheet.close(); courseGo(i) }
  function responses(row,i) {
    for (const a of readAnswers(pages[i])) {
      const line = make('p',a.label,'dn-response')
      if (a.correct === false) line.dataset.revisit = ''
      row.append(line)
    }
  }
  function show() {
    leaves.replaceChildren()
    render()
    sheet.showModal()
    sheet.scrollTop = 0
  }
  open.onclick = show
  const center = (strip,item) => {
    if (!item) return
    const delta = item.getBoundingClientRect().left - strip.getBoundingClientRect().left
    strip.scrollTo({left:strip.scrollLeft + delta + (item.offsetWidth-strip.clientWidth)/2,
      behavior:motion.matches ? 'instant' : 'smooth'})
  }
  const rail = make('div','','dn-rail')
  dock.insertBefore(rail,next)
`
const updates = `
  function enter() {
    visited.add(courseAt)
    sync(true)
  }
  document.addEventListener('course-enter',enter)
  for (const name of ['course-answer','course-step']) document.addEventListener(name,() => sync(false))
  enter()
`

const trail = {
  name:'闯关地图', icon:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16',
  css:`
.c-top .dn-open,.c-nav button{border-radius:2em}
.c-nav [data-act=next]{box-shadow:inset 0 -4px #071b311f,0 3px 0 var(--deep)}
.dn-rail{max-width:40em;justify-content:safe center;gap:6px;padding:4px 2px;scrollbar-width:none}
.dn-rail .dn-dot{position:relative;flex:1 0 44px;border:none;max-width:82px;background:transparent;
  display:grid;place-items:center;padding:0}
.dn-dot::before{content:'';position:absolute;inset:47% -8% auto;border-top:4px dotted var(--line);z-index:-1}
.dn-dot:first-child::before{left:50%}.dn-dot:last-child::before{right:50%}
.dn-dot i{display:grid;place-items:center;width:34px;height:34px;border:2px solid var(--line);background:var(--paper);
  border-radius:100%;font:800 .9em/1 var(--face);color:var(--muted)}
.dn-dot:hover i,.dn-dot[data-visited] i{background:var(--wash);color:var(--accent);border-color:currentColor}
.dn-dot[aria-current] i{color:var(--paper);width:42px;height:42px;background:var(--accent2);box-shadow:0 3px var(--deep)}
.dn-dot[data-mark]::after{content:attr(data-mark);position:absolute;right:calc(50% - 26px);top:0;
 font-size:.8em;line-height:1.4;width:1.4em;color:var(--paper);background:var(--accent);border-radius:100%}
.dn-dot[data-mark="?"]::after{background:var(--wrong)}
.dn-leaves{grid-template-columns:repeat(auto-fit,minmax(min(100%,12em),1fr));background:var(--soft)}
.dn-leaves .dn-row{padding:1em;border:2px dashed var(--line);border-radius:1em;background:var(--paper)}
.dn-leaves .dn-row[data-here]{border:2px solid var(--accent);box-shadow:0 4px var(--accent)}
.dn-leaves .dn-row>button{font-size:1.05em;color:var(--ink);line-height:1.6}
.dn-row small{color:var(--muted);font-weight:700}
`,
  script:`
  const stops = pages.map((page,i) => {
    const b = make('button','','dn-dot')
    b.append(make('i',String(i+1)))
    b.onclick = () => courseGo(i)
    rail.append(b)
    return b
  })
  function mark(page) {
    const answers = readAnswers(page)
    if (!answers.length) return ''
    if (answers.some(a => a.correct === false)) return '?'
    if (answers.some(a => a.partial) || answers.length < page.querySelectorAll('.c-activity').length || step(page)) return '…'
    return answers.every(a => a.correct === true) ? '★' : '✓'
  }
  const status = {'?':'再试一次','…':'继续挑战','★':'答对了','✓':'已记录'}
  function render() {
    pages.forEach((page,i) => {
      const row = make('div','','dn-row')
      row.toggleAttribute('data-here',i===courseAt)
      const b = make('button',title(page))
      b.onclick = () => returnTo(i)
      row.append(make('small','第 '+(i+1)+' 站　'+(status[mark(page)]|| (visited.has(i)?'看过了':'去看看'))),b)
      responses(row,i)
      leaves.append(row)
    })
  }
  function sync(entering) {
    stops.forEach((b,i) => {
      const state = mark(pages[i])
      const reward = state === '★' && b.dataset.mark !== state
      if (state) b.dataset.mark = state
      else delete b.dataset.mark
      b.title = (i+1)+' · '+title(pages[i]) + (state ? ' · '+status[state] : '')
      b.setAttribute('aria-label',b.title)
      b.toggleAttribute('data-visited',visited.has(i))
      if (i === courseAt) b.setAttribute('aria-current','step')
      else b.removeAttribute('aria-current')
      if (!motion.matches && (reward || entering && i===courseAt))
        b.firstChild.animate([{transform:'scale(.78) rotate(-18deg)'},{transform:'scale(1.1) rotate(6deg)'},{transform:'none'}],{duration:360})
    })
    if (!step(pages[courseAt]) && courseAt < pages.length-1) next.textContent='下一站 →'
    if (entering) center(rail,stops[courseAt])
  }
`
}

const folio = {
  name:'摘录对读', icon:'M12 6C8 3 5 4 2 4v15q6-2 10 1 4-3 10-1V4q-6-1-10 2v14',
  css:`
.c-nav{gap:1.1em}
.dn-rail{gap:.6em;scrollbar-width:thin}
.dn-rail button{flex:none;border:none;border-left:1px solid var(--line);border-radius:0;
  max-width:10em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 .8em;
  color:var(--muted);font:600 1em var(--display);letter-spacing:.04em}
.dn-rail [aria-current]{color:var(--accent);background:var(--wash);box-shadow:inset 0 -3px var(--accent)}
.dn-rail [data-tag]::before{content:'◆';font-size:.75em;color:var(--accent);margin-right:.4em}
.dn-leaves{grid-template-columns:repeat(auto-fit,minmax(min(100%,18em),1fr));gap:1.5em}
.dn-row{font-family:var(--display);line-height:1.8}
.dn-row:not(:first-child){padding-left:1.2em;border-left:1px solid var(--line)}
.dn-row h3{margin:0;font-size:1.1em}
.dn-row button:last-child{font:600 .93em var(--face);border-bottom:1px solid var(--line)}
.dn-row small{color:var(--muted);font-family:var(--face)}
.dn-row .dn-response{font-family:var(--face)}
@media(max-width:800px){.c-nav{gap:.25em}.dn-row:not(:first-child){padding:0;border:0}.dn-rail button{max-width:8em}}
`,
  script:`
  // Capture a visible reading only. Never move a live exercise into a copied
  // tree or expose future steps in the comparison panel.
  const clips = new Map()
  function reading() {
    const source = pages[courseAt].querySelector('.c-scene')
    if (!source) return ''
    const picked = window.getSelection()
    if (picked && !picked.isCollapsed && source.contains(picked.anchorNode) && source.contains(picked.focusNode))
      return picked.toString().trim()
    const out = []
    const walk = document.createTreeWalker(source,NodeFilter.SHOW_TEXT)
    let last
    for(let n=walk.nextNode();n;n=walk.nextNode()) {
      const owner=n.parentElement
      if(owner.closest('.c-tools,.c-steps,.c-activity,button:not(.c-phrase),style,script,svg,[hidden],[aria-hidden=true]') || !owner.getClientRects().length) continue
      const block = owner.closest('p,blockquote,li,section,td,div')
      if (last && (block!==last || n.previousSibling?.tagName==='BR')) out.push('\\n')
      last=block
      out.push(n.data)
    }
    return out.join('').trim()
  }
  const tabs = pages.map((page,i) => {
    const b = make('button')
    b.onclick = () => courseGo(i)
    rail.append(b)
    return b
  })
  function sync() {
    tabs.forEach((b,i) => {
      const name = chapters[i] || title(pages[i])
      b.title = title(pages[i])
      b.textContent = name
      b.toggleAttribute('data-tag',clips.has(i))
      if (i===courseAt) b.setAttribute('aria-current','step')
      else b.removeAttribute('aria-current')
    })
    center(rail,tabs[courseAt])
  }
  let candidate
  open.onpointerdown = () => {candidate = reading()}
  open.onclick = () => {candidate ||= reading(); show()}
  sheet.addEventListener('close',() => { candidate = '' })
  function render() {
    function page(i,copy,current) {
      const row=make('div','','dn-row')
      const note=make('small',current?'本页 · 可先在正文选取片段再摘录':'已摘录')
      row.append(note,make('h3',title(pages[i])))
      if(copy) row.append(make('p',copy))
      else if(current) note.textContent = '本页 · 暂无可摘录的正文'
      responses(row,i)
      if (!current) {
        const visit=make('button','回到原处 ↗')
        visit.onclick=()=>returnTo(i)
        row.append(visit)
      }
      if (copy || clips.has(i)) {
        const pin=make('button',clips.has(i)?'取消摘录':'摘录本页')
        pin.onclick=()=>{
          if (clips.has(i)) clips.delete(i)
          else clips.set(i,copy)
          sync()
          leaves.replaceChildren()
          render()
        }
        row.append(pin)
      }
      leaves.append(row)
    }
    page(courseAt,clips.get(courseAt)||candidate,true)
    for(const [i,copy] of clips) if(i!==courseAt) page(i,copy,false)
  }
`
}

const studio = {
  name:'实验手记', icon:'M6 3h14v18H6zM3 7h5M3 12h5M3 17h5M11 8h6M11 12h5',
  css:`
.dn-rail{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:1em;row-gap:.38em;
  max-width:45em;align-content:center;overflow:hidden}
.dn-rail strong{font-size:.9em;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dn-rail output{color:var(--accent);font-size:.86em;font-variant-numeric:tabular-nums;letter-spacing:.12em}
.dn-meter{grid-column:1/-1;display:flex;gap:4px}
.dn-meter i{background:var(--line);height:.32em;flex:1}
.dn-meter i[data-seen]{background:var(--muted)}
.dn-meter i[data-here]{background:var(--accent);box-shadow:0 0 11px color-mix(in srgb,var(--accent) 65%,transparent)}
.dn-sheet{width:min(94vw,46em)}
.dn-leaves{gap:.9em}
.dn-row:not(:last-child){border-bottom:1px solid var(--line);padding-bottom:.9em}
.dn-row textarea{resize:vertical;width:100%;font:inherit;min-height:3em;
 border:1px solid var(--line);border-radius:var(--radius);color:var(--ink);background:var(--soft);padding:.6em}
.dn-row textarea::placeholder{color:var(--muted)}
.dn-row h3{margin:0;font-size:1.1em}
@media(max-width:600px){.dn-rail{display:flex;flex-direction:column;gap:.35em}.dn-meter{width:100%}.dn-rail strong{display:none}}
`,
  script:`
  const notes = new Map()
  const indicator = make('output')
  const label = make('strong')
  const meter = make('div','','dn-meter')
  pages.forEach(() => meter.append(make('i')))
  rail.append(label,indicator,meter)
  const count = n => String(n).padStart(2,'0')
  function sync(entering) {
    if (!entering) return
    label.textContent = chapters[courseAt] || title(pages[courseAt])
    indicator.textContent = count(courseAt+1)+' / '+count(pages.length)
    Array.from(meter.children).forEach((item,i)=>{
      item.toggleAttribute('data-seen',visited.has(i))
      item.toggleAttribute('data-here',i===courseAt)
    })
    if (!motion.matches) meter.children[courseAt].animate(
      [{transform:'scaleX(.05)'},{transform:'scaleX(1)'}],{duration:410,easing:'ease-out'})
  }
  function render() {
    for(const i of [courseAt,...Array.from(visited).reverse().filter(n=>n!==courseAt)]) {
      const row=make('div','','dn-row')
      const heading=count(i+1)+'　'+title(pages[i])
      if (i===courseAt) row.append(make('h3',heading))
      else {
        const go=make('button',heading+' ↗')
        go.onclick = () => returnTo(i)
        row.append(go)
      }
      responses(row,i)
      const note=notes.get(i) || make('textarea')
      note.rows = 2
      note.setAttribute('aria-label',heading+' 随堂记录')
      note.placeholder = '写下观察、数据或判断…'
      notes.set(i,note)
      row.append(note)
      leaves.append(row)
    }
  }
`
}

const modes = {trail,folio,studio}

export function duetNav(kind: Direction, input?: Pick<CourseInput,'pages'>): Surface {
  const {name,icon,script,css} = modes[kind]
  const titles = kind==='trail' ? [] : input?.pages.map(p=>p.chapter?.trim()) ?? []
  return {
    html: `<dialog class="dn-sheet" data-titles="${attr(JSON.stringify(titles),'"')}" aria-label="${name}">
      <button class="dn-open" type="button"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${icon}"/></svg>${name}</button>
      <header class="dn-head"><h2>${name}</h2><button type="button">回到课堂</button></header>
      <div class="dn-leaves"></div>
    </dialog>`,
    css:base+css,
    script:';(() => {\n'+common+script+updates+'})()',
  }
}
