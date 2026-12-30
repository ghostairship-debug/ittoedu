// The rail points to actual lesson sections. A pinned document is the same
// DOM node, including any input, diagram and revealed observations.
export const dossierSurface = {
  html: `
<nav class="d-shelf" aria-label="查阅材料">
  <strong>案卷材料</strong><div class="d-index"></div>
</nav>
<div class="d-clips">
  <button type="button" class="d-pin" aria-pressed="false">
    <svg width="20" height="26" viewBox="0 0 20 26" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17 9v9a7 7 0 0 1-14 0V6a5 5 0 0 1 10 0v11a3 3 0 0 1-6 0V6"/></svg>
    <span>夹入证据</span>
  </button>
  <div class="d-picks" aria-label="证据夹"></div>
  <span class="d-hint" role="status"></span>
</div>`,
  css: `
body[data-nav=dossier]{
  --brass:#f2cd86;--desk:#163e39;--edge:3.8vw;
  display:grid;grid-template-columns:clamp(210px,21vw,355px) minmax(0,1fr);
  grid-template-rows:auto 1fr auto;column-gap:2.4vw;padding:0 var(--edge);
  background:radial-gradient(ellipse at 29% 40%,#305c4a88,transparent 72%),
    repeating-linear-gradient(90deg,#f0edd607 0 1px,transparent 1px 4px),
    repeating-linear-gradient(0deg,#f0edd604 0 2px,transparent 2px 4px),var(--desk);
}
body[data-nav=dossier]::before{display:none}
[data-nav=dossier] .c-top{
  padding:1.6svh 0;grid-column:1/-1;grid-row:1;
  color:#fff0cd;border-bottom:1px solid #edd7a768;margin-bottom:2.3svh
}
[data-nav=dossier] .c-top strong{text-align:center;font:700 clamp(20px,1.8vw,32px)/1.5 var(--display)}
[data-nav=dossier] .c-top button{color:var(--brass);font:inherit;letter-spacing:.05em}
.d-shelf{grid-column:1;grid-row:2;min-width:0;align-self:start}
.d-shelf>strong{display:block;color:var(--brass);letter-spacing:.2em;margin:.2em 0 .9em;font-size:.84em}
.d-index{display:grid;gap:1.85svh}
.d-file{
  position:relative;display:flex;align-items:center;gap:.7em;
  text-align:left;width:100%;min-width:0;padding:.55em;
  background:linear-gradient(102deg,#fffcdf,#e6dbbd);
  box-shadow:0 4px 6px #03140d61,0 2px #ada180;transform:rotate(-1.6deg);
  border:none;color:#233f36;border-radius:1px;font:600 clamp(16px,1.45vw,25px)/1.4 var(--display)
}
.d-file:nth-child(even){transform:rotate(1.1deg);background:linear-gradient(104deg,#e8eede,#d0dbc7)}
.d-file::before{
  content:"";position:absolute;background:#f8e2afaa;
  width:24%;height:11px;top:-5px;right:10%;transform:rotate(-4deg);
  clip-path:polygon(0% 0%,100% 0,96% 33%,100% 56%,96% 100%,3% 100%,0 58%,4% 40%)
}
.d-file[aria-current=true]{transform:translateX(.55em);box-shadow:inset -6px 0 #b73a20,0 6px 12px #03140d75;background:#fff6dc}
.d-file:focus-visible,.d-pin:focus-visible,.d-picks button:focus-visible{outline-color:var(--brass)}
.d-file[aria-current=true]::after{
  content:"";position:absolute;right:-.55em;top:40%;border-left:.58em solid #b73a20;border-block:.42em solid transparent
}
.d-thumb{
  width:30%;aspect-ratio:1.39;object-fit:cover;flex:none;
  background:repeating-linear-gradient(#84795280 0 1px,transparent 1px .5em),#f5eacf;
  border:3px solid #fffced;box-shadow:0 1px 4px #42361952
}
.d-file.d-verdict{background:#9b341f;color:#ffefcb;font-size:1em;padding:.75em;justify-content:center;box-shadow:inset 0 0 0 3px #9b341f,inset 0 0 0 4px #efc48e,0 5px 8px #03140d55}
.d-verdict::before{display:none}
[data-nav=dossier] .c-deck{
  grid-column:2;grid-row:2;gap:1.5vw;align-items:stretch;min-width:0;padding:0
}
[data-nav=dossier] .c-deck>.slide:is(.active,.d-paired){
  flex:1 1 0;min-width:0;width:auto;display:flex;flex-direction:column;
  background:linear-gradient(110deg,#fffcf305,transparent 75%),var(--paper);
  padding:clamp(15px,1.55vw,35px);gap:1.6svh;border:1px solid #7158314a;
  box-shadow:0 3px 0 -1px #e6daba,0 6px 0 -2px #bba887,3px 11px 24px #0e211f63
}
.d-paired{order:-1;align-self:stretch;position:relative}
.d-paired::after{
  content:"";position:absolute;right:6%;top:-12px;width:17px;height:52px;border-radius:12px;
  border:3px solid #be904b;box-shadow:inset 1px -1px #ccb97d,1px 1px 1px #54451d77;transform:rotate(-7deg)
}
[data-nav=dossier] :is(.c-feedback,.c-step){scroll-margin-bottom:max(100px,13svh)}
.d-paired .c-heading:before{content:"夹存";display:block;color:var(--accent);white-space:nowrap;border:1px solid;padding:.2em;transform:rotate(-6deg);font-weight:bold;font-size:.8em}
[data-nav=dossier] .c-heading{max-width:100%;gap:.6em}
[data-nav=dossier] .c-heading h1{font-size:clamp(25px,min(2.6vw,4.5svh),42px);line-height:1.3;background:none}
[data-nav=dossier] .c-kicker{display:none}
[data-nav=dossier] .c-body{gap:2vw;min-width:0}
[data-nav=dossier] .c-task{padding:.4em 0 .4em 1.6vw}
[data-nav=dossier] .c-body :where(svg,img){height:auto;max-height:40svh}
[data-nav=dossier] .c-scene blockquote{font-size:1.15em}
[data-nav=dossier] .c-deck:has(.d-paired) .c-body{display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:.45em;font-size:clamp(17px,1.38vw,27px)}
[data-nav=dossier] .c-deck:has(.d-paired) .c-task{border:0;border-top:1px solid var(--line);padding:.5em 0 0}
.d-paired:has(.c-scene) .c-task{display:none}
[data-nav=dossier] .c-deck:has(.d-paired) :is(.c-activity,.c-items,.c-scene,.c-task,.c-steps){gap:.35em}
[data-nav=dossier] .c-deck:has(.d-paired) .c-option{padding:.34em .5em}
[data-nav=dossier] .d-paired:has(.c-scene) .c-body{justify-content:flex-start}
[data-nav=dossier] .c-deck:has(.d-paired) :where(svg,img){max-height:28svh}
[data-nav=dossier] .c-nav{
  grid-column:1/-1;grid-row:3;display:flex;align-items:center;
  gap:1em;background:var(--desk);padding:1.6svh 0;border-top:1px solid #edd7a768;
  margin-top:2.8svh;color:var(--brass);position:sticky;bottom:0;z-index:4
}
[data-nav=dossier] .c-nav [data-act=back]{color:var(--brass)}
[data-nav=dossier] .c-nav [data-act=next]{color:#143731;background:var(--brass);box-shadow:none;border-radius:2px}
[data-nav=dossier] :is(.c-progress,.c-count){display:none}
.d-clips,.d-pin,.d-picks{display:flex;gap:.7em;align-items:center}
.d-clips{flex:1;min-width:0}
.d-pin{flex:none;color:var(--brass);border:1px solid #ecc57788;padding:.3em .7em}
.d-pin[aria-pressed=true]{background:#e5c59322;color:#fff4cf}
.d-picks{overflow:auto;gap:.45em;padding:.36em .2em}
.d-picks button{
  position:relative;white-space:nowrap;max-width:14em;
  text-overflow:ellipsis;overflow:hidden;background:#fcf1d0;color:#203529;
  border:0;border-radius:1px;box-shadow:1px 2px 2px #03140d63
}
.d-picks [aria-pressed=true]{background:#ab4325;color:#fff3d4}
.d-hint{font-size:.92em;color:#fff0ccbd}
.d-picks:not(:empty)+.d-hint{display:none}
@media(prefers-reduced-motion:no-preference){
  .d-file{transition:transform .23s ease-out}
  .d-file:hover{transform:rotate(-.35deg) translateX(.55em)}
  @keyframes d-lay{from{opacity:.4;transform:translate(-.9em,.36em) rotate(-2deg)}}
  @keyframes d-snap{from{transform:rotate(-17deg) translateY(-1.5em);opacity:0}}
  .d-paired::after{animation:d-snap .28s .1s cubic-bezier(.23,.98,.56,1.38) backwards}
  @keyframes d-clip{from{transform:translateY(.5em) rotate(7deg);opacity:.1}}
  [data-nav=dossier] .c-deck>.slide:is(.active,.d-paired){animation:d-lay .26s ease-out}
  .d-picks button{animation:d-clip .28s ease-out}
}
@media(max-width:850px){
  body[data-nav=dossier]{display:flex;--edge:3vw}
  [data-nav=dossier] .c-top{gap:0;margin-bottom:0;padding:.35em 0}
  [data-nav=dossier] .c-top strong{font-size:1em}
  [data-nav=dossier] .c-top button{padding-inline:.3em}
  .d-shelf{width:100%}
  .d-shelf>strong{display:none}
  .d-index{display:flex;overflow:auto;gap:.55em;padding:.7em .3em}
  .d-file{width:auto;min-width:6.7em;padding:.32em .5em;font-size:15px;text-wrap:balance}
  .d-thumb{display:none}
  .d-file[aria-current=true]{transform:none}
  .d-file[aria-current=true]::after{display:none}
  .d-file.d-verdict{font-size:15px;padding:.45em}
  [data-nav=dossier] .c-deck{gap:1em;flex-direction:column}
  [data-nav=dossier] .c-deck>.slide:is(.active,.d-paired){padding:.75em;gap:.5em}
  [data-nav=dossier] .c-deck:has(.d-paired) :is(.c-body,.c-scene){gap:.23em}
  [data-nav=dossier] .d-paired blockquote{font-size:1em;letter-spacing:0}
  [data-nav=dossier] .c-body{gap:.6em}
  [data-nav=dossier] .c-task{padding:.5em 0 0;border:0;border-top:1px solid var(--line)}
  [data-nav=dossier] .c-scene,.d-paired .c-body{gap:.4em}
  [data-nav=dossier] .c-heading h1{font-size:1.26em}
  [data-nav=dossier] .c-nav{flex-wrap:wrap;gap:.15em .5em;padding:.4em 0 .7em;justify-content:space-between;margin-top:1em}
  .d-clips{order:-1;flex:0 0 100%;gap:.6em}
  .d-pin{gap:.3em}
  [data-nav=dossier] :is(.c-feedback,.c-step){scroll-margin-bottom:135px}
}
`,
  script: `
;(() => {
  const shelf = document.querySelector('.d-index')
  const picks = document.querySelector('.d-picks')
  const pin = document.querySelector('.d-pin')
  const home = document.querySelector('[data-act=home]')
  const verdict = pages.length-1
  const history = [], saved = new Map()
  let beside, previous = courseAt, returning = false
  next.before(document.querySelector('.d-clips'))

  const files = pages.map((page,i) => {
    const b = document.createElement('button')
    b.className = 'd-file'
    if (i === verdict) b.classList.add('d-verdict')
    else {
      // The preview is inert. Never clone IDs, inputs, scripts or live events.
      const media = page.querySelector('.c-scene > :is(svg,img), .c-scene figure > :is(svg,img)')
      const thumb = document.createElement(media ? 'img' : 'span')
      thumb.className = 'd-thumb'
      if (media) {
        thumb.alt = ''
        thumb.src = media.src || 'data:image/svg+xml,' +
          encodeURIComponent(new XMLSerializer().serializeToString(media))
      }
      b.append(thumb)
    }
    b.append(title(page))
    b.onclick = () => courseGo(i)
    shelf.append(b)
    return b
  })
  function display() {
    const end = courseAt === verdict
    const left = beside !== courseAt && saved.has(beside) ? beside : undefined
    for (const [i,page] of pages.entries()) {
      files[i].setAttribute('aria-current',String(i===courseAt))
      page.classList.toggle('d-paired', i===left)
      // A pinned exhibit is read-only. Only the selected exhibit owns the cursor.
      page.inert = i === left
    }
    for (const [i,b] of saved) {
      b.setAttribute('aria-pressed',String(i===left))
      b.title = title(pages[i]) + (i===left ? ' · 收起对照' : ' · 与当前材料对照')
      b.disabled = i===courseAt
    }
    document.querySelector('.d-hint').textContent = end ? '可回到材料，夹入证据再作判断' : '把证据夹好，换一份材料对照'
    pin.hidden = end
    pin.setAttribute('aria-pressed',String(saved.has(courseAt)))
    pin.querySelector('span').textContent = saved.has(courseAt) ? '移出证据夹' : '夹入证据'
    next.textContent = step(pages[courseAt]) ? '展开下一步' : end ? '回看作答' : '提出判断'
    back.textContent = '← 返回'
    back.disabled = !history.length
  }
  pin.onclick = () => {
    const i = courseAt
    if (saved.has(i)) {
      saved.get(i).remove()
      saved.delete(i)
      if (beside === i) beside = undefined
    } else {
      const tab = document.createElement('button')
      tab.textContent = title(pages[i])
      tab.onclick = () => {
        beside = beside === i ? undefined : i
        display()
        pages[courseAt].querySelector('.c-feedback:not([hidden])')?.scrollIntoView({block:'nearest'})
      }
      picks.append(tab)
      saved.set(i,tab)
      beside = i
      picks.scrollLeft = picks.scrollWidth
    }
    display()
  }
  if (home) {
    home.textContent = '调查桌'
    home.onclick = () => {
      beside = undefined
      courseGo(courseAt === verdict ? history.findLast(i => i !== verdict) ?? 0 : courseAt)
      files[courseAt].focus({preventScroll:true})
    }
  }
  window.courseNextRoute = () => {
    if (courseAt !== verdict) courseGo(verdict)
    else {
      showRecord(false)
      if (saved.size) {
        const summary = document.createElement('p')
        summary.textContent = '我的证据夹 · ' + [...saved.keys()].map(i => title(pages[i])).join('、')
        panel.querySelector('article').prepend(summary)
      }
    }
    return true
  }
  window.courseBackRoute = () => {
    if (history.length) {
      returning = true
      courseGo(history.pop())
      returning = false
    }
    return true
  }
  document.addEventListener('course-enter',() => {
    if (!returning && courseAt !== previous) history.push(previous)
    previous = courseAt
    display()
    const file = files[courseAt]
    if (shelf.scrollWidth > shelf.clientWidth)
      shelf.scrollLeft += file.getBoundingClientRect().left - shelf.getBoundingClientRect().left - 8
  })
  document.addEventListener('course-step',display)
  display()
})()
`,
}
