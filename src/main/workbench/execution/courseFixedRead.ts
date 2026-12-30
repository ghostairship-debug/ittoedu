import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'
import type { CourseInput } from './coursePage'
import type { Surface } from './courseRoutes'

// A bound reader. The source stays in the lesson: only plain, visible extracts
// go to the margin. The answer opposite an extract is read live on every visit.
export function fixedRead(input:CourseInput):Surface {
  const leaves = input.pages.map(({chapter,title},i) =>
    '<button type="button"><i>' + String(i+1).padStart(2,'0') + '</i>' + text(chapter?.trim() || title) + '</button>')
  const html = `
<nav class="rd-leaves" aria-label="篇目">${leaves.join('')}</nav>
<dialog class="rd-notes" aria-label="摘录对读">
  <header><strong>摘录对读</strong><button type="button">合上</button></header>
  <section></section>
</dialog>
<div class="rd-kit">
  <button type="button" class="rd-keep" title="用鼠标选中原文可只摘一句">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 19 1-4L17 3q1-1 2 0l2 2q1 1 0 2L9 19l-5 1Zm11-14 4 4M5 15l4 4m4 2h10"/></svg>
    <span>摘下本页</span>
  </button>
  <button type="button" class="rd-open">摘录簿 <b>0</b></button>
  <span class="rd-tip" role="status">选中文句可单独摘录</span>
</div>
<svg class="rd-sprig" viewBox="0 0 229 90" aria-hidden="true">
  <defs>
    <g id="rd-fan">
      <path d="M0 0C-3-19-25-21-30-29Q-36-35-29-35Q-28-43-22-41Q-21-48-12-45Q-9-51-6-46L1-25L0-45Q4-53 12-45Q18-49 21-42Q25-44 27-38Q36-33 30-29C14-22 5-15 0 0" fill="currentColor"/>
      <path d="M0 0Q-9-23-29-33M0 0Q-9-25-21-40M0 0Q-5-26-12-42M0 0Q-1-28 7-44M0 0Q6-28 18-41M0 0Q10-24 26-35" stroke="#fff5c8" opacity=".74" fill="none" stroke-width=".85"/>
    </g>
  </defs>
  <g stroke="#826631" stroke-width="1.6" fill="none" stroke-linecap="round">
    <path d="M228 78Q151 32 48 64M173 54Q136 41 118 32M104 52Q81 55 74 42M153 51Q135 48 123 61M67 59L24 73"/>
  </g>
  <use href="#rd-fan" transform="translate(118 32) rotate(-37) scale(.65)" color="#cb8432"/>
  <use href="#rd-fan" transform="translate(123 61) rotate(-117) scale(.81)" color="#dca138"/>
  <use href="#rd-fan" transform="translate(74 42) rotate(-55) scale(.84)" color="#f0b137"/>
  <use href="#rd-fan" transform="translate(176 55) rotate(-10) scale(.92)" color="#899473"/>
  <use href="#rd-fan" transform="translate(31 70) rotate(-105) scale(.45)" color="#b35b2c"/>
</svg>`
  return {html,css,script}
}

const css = `
body[data-edition=read]{
  --paper:#fffaf0;--ink:#192e38;--accent:#a33523;--line:#c6b898;--wash:#f7e7c5;
  --right:#126046;--wrong:#a5301b;--muted:#615b4f;
  --face:"Microsoft YaHei","PingFang SC",sans-serif;
  --display:"STZhongsong","Songti SC","SimSun","Noto Serif CJK SC",serif;
  --tabs:clamp(146px,14.8vw,248px);--rim:clamp(9px,1.6svh,24px);--edge:3vw;
  display:grid;grid-template-columns:minmax(0,1fr) var(--tabs);
  grid-template-rows:auto minmax(0,1fr) auto;grid-template-areas:"title tabs" "paper tabs" "foot tabs";
  height:100svh;padding:var(--rim) var(--rim) calc(var(--rim) + 7px) 5vw;
  background:repeating-linear-gradient(90deg,#11273535 0 1px,transparent 1px 3px),
    repeating-linear-gradient(0deg,#fffbdd09 0 1px,transparent 1px 4px),#163e48;
  isolation:isolate;font-size:clamp(18px,min(1.55vw,2.92svh),30px)
}
body[data-edition=read]::before{
  content:"";position:absolute;inset:var(--rim) calc(var(--rim) + var(--tabs)) calc(var(--rim) + 7px) 1.1vw;z-index:-1;
  background:linear-gradient(90deg,#6f4b2117,#fff9eb00 2.8vw,#725a2a2b 3.15vw,#fff9eb25 4vw),
    radial-gradient(ellipse at 15% 16%,#fffeef 0%,transparent 57%),
    repeating-linear-gradient(43deg,#92642606 0 1px,transparent 1px 4px),#fbf4e4;
  box-shadow:inset 0 0 38px #713b191b,1px 2px #d5c5a4,2px 4px #f3ebd9,2px 5px #b29e78,3px 7px #f0e0c1,0 7px 20px #071f2ab0
}
body[data-edition=read]::after{
  content:"";position:absolute;top:4svh;bottom:4svh;left:1vw;width:2.4vw;pointer-events:none;
  background:radial-gradient(ellipse 6px 7px at calc(100% - 6px) 50%,#382415e3 42%,#55391866 75%,transparent 94%) 0 0/100% 16.667%,
    linear-gradient(transparent calc(50% - 2px),#dbbe84 calc(50% - 2px),#f7d9a8 50%,#896438 calc(50% + 2px),transparent calc(50% + 3px)) 0 0/90% 16.667% repeat-y,
    linear-gradient(90deg,transparent calc(100% - 8px),#c1965f calc(100% - 8px),#ffe4ab calc(100% - 6px),#735333 calc(100% - 4px),transparent calc(100% - 4px)) center /100% 83.333% no-repeat
}
.c-top{grid-area:title;min-width:0;padding:.7em 0;margin-inline:var(--edge);border-bottom:3px double var(--line);gap:.9em}
.c-top::before{content:"共讀";font:bold 1.01em/1.45 var(--display);background:var(--accent);color:var(--paper);border:1px solid var(--paper);outline:2px solid var(--accent);letter-spacing:.08em;padding:0 .16em;transform:rotate(-3deg);flex:none}
.c-top strong{font:700 1.12em/1.45 var(--display);letter-spacing:.06em;white-space:normal;overflow:visible}
.c-top button{border:0;font-size:.9em;color:var(--muted)}
.rd-sprig{width:min(16vw,220px);height:auto;margin:-.55em 0 -.38em;pointer-events:none}
.rd-leaves{grid-area:tabs;display:flex;flex-direction:column;gap:8px;overflow:auto;align-items:start;padding:.85em 0 1em;scrollbar-width:thin;scrollbar-color:#b7cfc7 transparent}
.rd-leaves button{
  display:flex;align-items:baseline;gap:.62em;text-align:left;line-height:1.45;flex:none;min-height:49px;
  width:94%;padding:.72em .68em .72em 1em;border:none;border-radius:0 6px 6px 0;
  background:linear-gradient(90deg,#10282e48,transparent 12%),#cedbd1;color:#173943;
  box-shadow:1px 3px 7px #02181f70;font-weight:600;font-size:clamp(15px,1.24vw,23px)
}
.rd-leaves i{font:italic 1.06em Georgia,serif;opacity:.86}
.rd-leaves button[data-seen] {background-color:#f4e8ca}
.rd-leaves button:hover{width:98%;background-color:#fff4cd}
.rd-leaves button[aria-current]{background-color:var(--accent);color:#fff6e4;width:100%;box-shadow:0 3px 10px #0823299c}
.rd-leaves button[data-result]::after{content:"✓";margin-left:auto;color:var(--right)}
.rd-leaves button[data-result=retry]::after{content:"↺";color:var(--wrong)}
.rd-leaves button[aria-current]::after{color:#fff6e4}
.rd-leaves button[data-pinned] i{text-decoration:underline 3px #d79327;text-underline-offset:5px}
.c-deck{grid-area:paper;overflow:auto;display:block;padding:3svh var(--edge);scrollbar-color:var(--line) transparent;scrollbar-width:thin}
.c-deck>.slide.active{min-height:100%;gap:2.4svh}
.c-heading{max-width:none;gap:.65em}
.c-heading h1{font-size:clamp(27px,min(3.22vw,5.5svh),62px);line-height:1.3}
.c-kicker{color:var(--accent);font:italic 1.38em/1 Georgia,serif;border-right:1px solid var(--accent);padding-right:.45em}
.c-body{gap:2.3vw}
.c-task{border:0;padding:0 0 0 1.7vw;position:relative}
.c-task:not(:only-child):before{content:"";position:absolute;left:0;inset-block:0;border-left:3px double var(--line)}
.c-scene,.c-scene blockquote{font:1.13em/1.84 var(--display);text-align:justify;letter-spacing:.025em}
.c-scene blockquote{border-inline-start:4px solid var(--accent);padding:.15em .1em .15em .85em;text-wrap:pretty}
.c-scene .c-tools,.c-scene .c-steps{font:.85em/1.6 var(--face);letter-spacing:normal;text-align:start}
.c-scene .c-parallel{grid-template-columns:repeat(auto-fit,minmax(min(100%,10em),1fr))}
.c-parallel blockquote{font-size:1em;border:none;padding:0}
.c-scene :is(cite,figcaption){text-align:end}
.c-body .c-option,.c-body .c-tile{padding:.39em .6em;gap:.45em;border-radius:.15em;border:1px solid var(--line);font-size:.97em}
.c-option:not([aria-pressed=true]) .c-index{font-family:Georgia,serif;border-radius:.15em}
.c-tools{flex-wrap:wrap}
.c-feedback{font-size:.94em}
.c-nav{grid-area:foot;justify-content:space-between;margin-inline:var(--edge);padding:.62em 0;border-top:3px double var(--line);gap:.66em;background:none}
.c-nav button,.rd-notes button{border-radius:2px}
.rd-kit{display:flex;gap:.55em;align-items:center;margin-right:auto;flex-wrap:wrap}
.rd-kit b{display:inline-block;font:700 1.15em Georgia;color:var(--accent);padding-left:.15em}
.rd-keep{color:var(--accent);display:inline-flex;gap:.36em;align-items:center}
.rd-keep svg{width:1.12em;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round}
.rd-tip{color:var(--muted);font-size:.85em}
.rd-notes{width:min(92vw,65em);max-height:85svh;padding:1.3em 1.6em;background:var(--paper);border:5px double var(--line);color:var(--ink)}
.rd-notes::backdrop{background:#0b252bcc}
.rd-notes header,.rd-notes footer{display:flex;align-items:center;justify-content:space-between;gap:.8em}
.rd-notes header{position:sticky;top:-1.3em;background:var(--paper);padding-block:.4em}
.rd-notes header strong{font:bold 1.45em/1.6 var(--display)}
.rd-notes section{display:grid;gap:1.5em;margin-top:1em;grid-template-columns:repeat(auto-fit,minmax(min(100%,19em),1fr))}
.rd-notes article{border-top:3px solid var(--accent);padding-top:.6em;min-width:0}
.rd-notes blockquote{margin-block:.7em;font:1.12em/1.75 var(--display);white-space:pre-line}
.rd-notes p{font-size:.95em;color:var(--right);margin:.55em 0}
.rd-notes p[data-wrong]{color:var(--wrong)}
.rd-notes footer{font-size:.9em}
.rd-notes footer button:first-child{background:var(--accent);color:var(--paper)}
::highlight(rd-ink){background:#f1c05abb;color:#1d2d33}
@media(prefers-reduced-motion:no-preference){
  @keyframes rd-leaf{from{opacity:.22;transform:perspective(1100px) rotateY(-9deg);filter:sepia(.52)}}
  @keyframes rd-ink{from{clip-path:inset(0 100% 0 0)}}
  @keyframes rd-stamp{from{opacity:.21;transform:scale(1.6) rotate(-9deg)}}
  .rd-leaves button{transition:width .24s,background-color .24s}
  .slide.active .c-body{animation:rd-leaf .45s cubic-bezier(.16,.76,.35,1) both;transform-origin:left}
  .slide.active .c-heading{animation:rd-ink .48s ease-out both}
  .c-top:before,.rd-notes[open] header strong,.rd-leaves button[data-result]::after{animation:rd-stamp .32s both}
}
@media(max-width:960px){.rd-tip{display:none}.rd-sprig{width:14vw}}
@media(max-width:800px){
  body[data-edition=read]{height:auto;display:flex;background:var(--paper);padding:0;--edge:4.5vw}
  body[data-edition=read]::before,body[data-edition=read]::after,.rd-sprig{display:none}
  .rd-leaves{flex-direction:row;padding:6px var(--edge);gap:6px}
  .rd-leaves button,.rd-leaves button:hover,.rd-leaves button[aria-current]{width:auto;max-width:85vw;border-radius:2px;min-height:42px;padding:.5em .8em}
  .c-deck{overflow:visible;padding-block:1.25em}
  .c-heading{flex-wrap:nowrap}
  .c-scene,.c-scene blockquote{font-size:1.07em}
  .c-task:not(:only-child){border-top:1px solid var(--line);padding:.8em 0 0}
  .c-task:not(:only-child):before{display:none}
  .c-nav{margin:0;padding:8px var(--edge);background:var(--paper);flex-wrap:wrap}
  .c-nav button,.c-nav [data-act=next]{font-size:14px;min-width:0;padding:.3em .48em}
  .rd-kit{display:contents}
  .rd-keep svg{display:none}
}
`

const script = `
;(() => {
  const tabs = Array.from(document.querySelectorAll('.rd-leaves button'))
  const deck = document.querySelector('.c-deck')
  const kit = document.querySelector('.rd-kit')
  const keep = kit.querySelector('.rd-keep'), open = kit.querySelector('.rd-open')
  const tip = kit.querySelector('.rd-tip'), hint = tip.textContent
  const book = document.querySelector('.rd-notes'), list = book.querySelector('section')
  const sprig = document.querySelector('.rd-sprig')
  const notes = []
  const ink = window.CSS?.highlights && window.Highlight ? new Highlight() : null
  if (ink) CSS.highlights.set('rd-ink',ink)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  document.querySelector('.c-top strong').after(sprig)
  back.after(kit)
  tabs.forEach((tab,i) => {
    tab.title = title(pages[i])
    tab.onclick = () => courseGo(i)
  })
  function sync() {
    open.querySelector('b').textContent = notes.length
    tabs.forEach((tab,i) => tab.toggleAttribute('data-pinned', notes.some(note => note.index === i)))
  }
  function enter() {
    const active = tabs[courseAt]
    for(const tab of tabs) tab.removeAttribute('aria-current')
    active.setAttribute('aria-current','step')
    active.dataset.seen = ''
    active.scrollIntoView({block:'nearest',inline:'nearest'})
    deck.scrollTop = 0
    tip.textContent = hint
    if (!reduced.matches) sprig.animate({transform:['rotate(1deg)','rotate(-1.7deg)','none']},{duration:850,easing:'ease-out'})
  }
  document.addEventListener('course-enter', enter)
  document.addEventListener('course-answer', e => {
    const page = e.target.closest('.slide')
    const tab = tabs[pages.indexOf(page)]
    if (!tab) return
    const answers = readAnswers(page)
    const complete = answers.length === page.querySelectorAll('.c-activity').length
    if (answers.some(a => a.correct === false)) tab.dataset.result = 'retry'
    else if (complete && answers.length && answers.every(a => a.correct === true)) tab.dataset.result = 'right'
    else delete tab.dataset.result
  })
  enter()
  function selection() {
    const s = window.getSelection()
    if (!s || !s.rangeCount || s.isCollapsed) return
    const range = s.getRangeAt(0)
    if (pages[courseAt].contains(range.commonAncestorContainer) && s.toString().trim()) return range
  }
  document.addEventListener('selectionchange',() => {
    keep.querySelector('span').textContent = selection() ? '摘下选句' : '摘下本页'
  })
  keep.onmousedown = e => e.preventDefault()
  keep.onclick = () => {
    const page = pages[courseAt], range = selection()?.cloneRange()
    const scene = page.querySelector('.c-scene')
    let quote = range ? String(getSelection()).trim() : scene?.innerText.trim()
    if (!range && scene) {
      for(const toolbar of scene.querySelectorAll('.c-tools,.c-reveal')) quote = quote.replace(toolbar.innerText,'').trim()
    }
    quote ||= title(page)
    if (notes.some(n => n.index === courseAt && n.quote === quote)) { open.click(); return }
    notes.push({index:courseAt,quote,range})
    if (range) { ink?.add(range); window.getSelection().removeAllRanges() }
    tip.textContent = '已收入摘录簿'
    sync()
    if (!reduced.matches) {
      const from = keep.getBoundingClientRect(), to = open.querySelector('b').getBoundingClientRect()
      open.querySelector('b').animate([
        {transform:'translate('+(from.left-to.left)+'px,-3px) scale(1.2)'},
        {transform:'translate('+(from.left-to.left)/2+'px,-24px) scale(1.35)'},
        {transform:'none'}],{duration:450,easing:'ease-out'})
    }
  }
  function fill() {
    list.replaceChildren()
    function add(parent,tag,content) {
      const node = document.createElement(tag)
      node.textContent = content
      parent.append(node)
      return node
    }
    if (!notes.length) add(list,'p','选中材料里的句子再摘录，或者直接摘下本页。回到这里可对读原文与作答。')
    notes.forEach((note,i) => {
      const page = pages[note.index]
      const row = add(list,'article','')
      add(row,'strong',title(page))
      if (note.quote !== title(page)) add(row,'blockquote',note.quote)
      for(const answer of readAnswers(page)) {
        const prefix = answer.correct === true ? '✓ ' : answer.correct === false ? '再想想 · ' : '作答 · '
        const line = add(row,'p',prefix + answer.label)
        line.toggleAttribute('data-wrong',answer.correct === false)
        if (answer.feedback) add(row,'div',answer.feedback)
      }
      const tools = add(row,'footer','')
      add(tools,'button','回到原处').onclick = () => {
        book.close()
        courseGo(note.index)
        const host = note.range?.startContainer.parentElement
        host?.scrollIntoView({block:'nearest'})
      }
      add(tools,'button','移除').onclick = () => {
        if(note.range) ink?.delete(note.range)
        notes.splice(i,1)
        tip.textContent = hint
        sync()
        fill()
      }
    })
  }
  open.onclick = () => { fill(); book.showModal() }
  book.querySelector('header button').onclick = () => book.close()
})()
`
