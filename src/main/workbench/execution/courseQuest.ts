// Navigation for a whole course. The route is calculated from the rendered
// stations so the same artwork and animation work with any number of lessons.
const html = `
<section class="q-map" aria-label="任务地图">
  <header>
    <div><h1></h1><p></p></div>
    <output class="q-score" aria-live="polite"></output>
  </header>
  <div class="q-chart">
    <svg class="q-routes" aria-hidden="true"></svg>
    <div class="q-stations"></div>
    <svg class="q-ship" viewBox="0 0 80 58" aria-hidden="true">
      <path class="q-flame" d="M32 22 1 28 32 35Z" fill="#4efff5"/>
      <path d="M50 20 26 7H15L24 24V32L15 47H26L50 36Z" fill="#ff8244"/>
      <path d="M27 18Q60 12 73 28Q60 44 27 38L22 28Z" fill="#fff6d9"/>
      <path d="M26 35Q55 36 73 28Q60 44 27 38Z" fill="#85b9fe"/>
      <circle cx="51" cy="27" r="7" fill="#193d98" stroke="#fff" stroke-width="2"/>
      <circle cx="49" cy="25" r="2" fill="#a1efff"/>
      <path d="M40 28 18 26v4Z" fill="#fb6045"/>
    </svg>
  </div>
  <footer><button class="q-log">航行记录</button><button class="q-replay">重新开课</button></footer>
</section>`

const css = `
[data-nav=quest].q-map-open .c-deck{padding:0}
body[data-preset=instrument].q-map-open{display:block;padding:0}
body[data-preset=instrument].q-map-open .c-deck{margin:0;box-shadow:none}
body[data-preset=instrument].q-map-open :is(.r-case,.r-notes),
body[data-preset=instrument].q-map-open .c-deck:before,
[data-nav=quest].q-map-open .slide.active > :not(.q-map),
[data-nav=quest].q-map-open :is(.c-nav,.c-top,.c-lab),
[data-nav=quest] :is(.c-progress,.c-count,.c-kicker),
[data-nav=quest]:not(.q-map-open) .q-map{display:none}
[data-nav=quest] .c-nav{padding-inline:var(--edge);justify-content:space-between}
[data-nav=quest] .c-deck{padding-bottom:1.5svh}
[data-nav=quest] .c-nav [data-act=back]{display:none}
[data-nav=quest] .q-flight-log{color:var(--ink);border-color:var(--line)}
.q-map{
  --gold:#ffda72;--ink:#f5fbff;--accent:var(--gold);--wash:#76d3ff22;
  position:relative;display:flex;flex-direction:column;justify-content:space-between;
  flex:auto;min-height:100svh;padding:7svh 6vw 5svh;overflow:hidden;isolation:isolate;
  font-family:"Segoe UI","Microsoft YaHei",sans-serif;color:var(--ink);
  background:
    radial-gradient(ellipse at 29% 107%,#1e699c8a,transparent 64%),
    radial-gradient(ellipse at 91% 13%,#5541a455,transparent 47%),
    linear-gradient(158deg,#050f29,#0a2355 57%,#07143f);
}
.q-map::before,.q-map::after{content:"";position:absolute;pointer-events:none;z-index:-1}
.q-map::before{inset:-10%;
  background:
    radial-gradient(circle at 49% 27%,#fff 1px,transparent 1.8px) 0 0/213px 163px,
    radial-gradient(circle at 22% 47%,#fff9 1px,transparent 1.5px) 0 0/139px 163px,
    radial-gradient(circle at 50% 50%,#cbf7ff8c .65px,transparent 1.2px) 0 0/59px 73px,
    radial-gradient(circle at 51% 61%,#adc0ff9c .6px,transparent 1.3px) 0 0/107px 53px}
.q-map::after{
  width:156%;height:47%;left:-41%;bottom:-34%;border-radius:50%;
  background:linear-gradient(#144885,#0a234c 15%);border-top:2px solid #8ed6ff;
  box-shadow:0 -3px 11px #68eeffc7,0 -20px 88px #2873ff99,inset 0 12px 19px #44b5ff8c;
  transform:rotate(3deg)
}
.q-map header,.q-map footer{display:flex;align-items:center;gap:1em;justify-content:space-between}
.q-map h1{font-weight:850;font-size:clamp(34px,min(5vw,7.8svh),90px);line-height:1.18;letter-spacing:.04em}
.q-map p{margin-top:.55em;color:#bedeff;font-size:clamp(17px,1.6vw,26px)}
.q-score,.q-state{font-weight:750;color:var(--gold,#ffdb75);white-space:nowrap}
.q-score{font-size:clamp(24px,3vw,54px);font-variant-numeric:tabular-nums}
.q-map footer{justify-content:flex-end;font-size:clamp(16px,1.33vw,22px)}
.q-map footer button{border:1px solid #629edb84;color:#e1f0ff;background:#051943;border-radius:2em;padding:.42em 1.15em}
.q-map footer button:hover,.q-cleared .q-log{border-color:var(--gold);color:var(--gold)}
.q-chart{position:relative;margin:8svh -2vw}
.q-stations{display:flex;justify-content:center;align-items:flex-start;flex-wrap:wrap;row-gap:9svh}
.q-station{
  flex:0 0 min(var(--cell),25%);position:relative;display:flex;align-items:center;
  flex-direction:column;background:none!important;border:0;gap:.45em;padding:0 .35em;
  font-weight:700;font-size:clamp(17px,min(1.65vw,2.9svh),30px);color:var(--ink);
}
.q-station:nth-child(odd){transform:translateY(4svh)}
.q-station:nth-child(even){transform:translateY(-4svh)}
.q-station:is(:hover,:focus-visible),.q-station[data-won]{color:var(--gold)}
.q-station:focus-visible{outline-offset:2px;outline-width:2px;border-radius:50% 50% 14px 14px}
.q-orb{width:100%;max-width:min(21vw,31svh);position:relative;aspect-ratio:1.31;pointer-events:none}
.q-orb svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.q-station b{max-width:100%;line-height:1.3;text-wrap:balance}
.q-orb:after{
  content:"☆";display:grid;place-items:center;line-height:1;position:absolute;bottom:3%;right:18%;
  width:1.7em;aspect-ratio:1;color:#b8e7ff;background:#0b2150;
  border:1px solid #83befc;border-radius:50%;box-shadow:0 4px 12px #08154476
}
.q-station[data-won] .q-orb:after{content:"★";color:#653616;background:var(--gold);border-color:#fff3aa;box-shadow:0 0 18px #ffc135ac}
.q-station[data-read] .q-orb:after{content:"✓";color:#fff;background:#147582}
.q-routes{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.q-routes path{fill:none;stroke:#749ecd;stroke-width:2;stroke-dasharray:4 9;stroke-linecap:round}
.q-routes path[data-lit]{stroke:#ffe094;stroke-dasharray:none;filter:drop-shadow(0 0 5px #ff9508)}
.q-ship{position:absolute;top:0;left:0;width:clamp(54px,5.5vw,104px);pointer-events:none;overflow:visible}
.q-flame{transform-origin:32px 28px}
.q-cleared .q-map h1{color:var(--gold)}
.q-cleared .q-map::after{box-shadow:0 -3px 11px #ffcf6c,0 -20px 100px #ffb92d99,inset 0 12px 19px #ffcf6c87}
@media(max-width:760px){
  .q-map{padding:4svh 5vw}
  .q-map header{align-items:start;gap:.4em}
  .q-map h1{font-size:clamp(25px,6vw,40px)}
  .q-map p{font-size:16px;text-wrap:balance}
  .q-chart{margin:5svh -1vw}
  .q-stations{row-gap:4svh}
  .q-station{flex-basis:48%}
  .q-station:nth-child(odd){transform:translateY(1svh)}
  .q-station:nth-child(even){transform:translateY(-1svh)}
  .q-orb{max-width:min(40vw,21svh)}
  .q-map footer{justify-content:center}
  [data-nav=quest] .c-nav{gap:.4em}
  [data-nav=quest] .c-nav button{padding-inline:.55em}
  .q-state{font-size:14px}
}
@media(prefers-reduced-motion:no-preference){
  .q-map::before{animation:q-sky 24s linear infinite alternate}
  .q-station svg{animation:q-float 3.6s ease-in-out infinite alternate;animation-delay:var(--delay)}
  .q-orb{transition:scale .22s ease-out}
  .q-station:is(:hover,:focus-visible) .q-orb{scale:1.09}
  .q-routes path:not([data-lit]){animation:q-path 3s linear infinite}
  .q-flame{animation:q-burn .17s ease-in-out infinite alternate}
  .q-cleared .q-orb:after{animation:q-win .6s ease-out both}
  @keyframes q-sky{to{transform:translate(3%,2%)}}
  @keyframes q-float{to{transform:translateY(-4%)}}
  @keyframes q-path{to{stroke-dashoffset:-39}}
  @keyframes q-burn{to{transform:scaleX(.55)}}
  @keyframes q-win{50%{transform:scale(1.38) rotate(15deg)}}
}`

const script = `
;(() => {
  const map = document.querySelector('.q-map')
  const chart = map.querySelector('.q-chart')
  const stations = map.querySelector('.q-stations')
  const ship = chart.querySelector('.q-ship')
  const track = chart.querySelector('.q-routes')
  const state = document.createElement('output')
  state.className = 'q-state'
  state.setAttribute('aria-live','polite')
  const journal = map.querySelector('.q-log')
  const flight = journal.cloneNode(true)
  flight.className = 'q-flight-log'
  next.before(flight,state)
  const home = document.querySelector('[data-act=home]')
  home.textContent = '任务地图'
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const palettes = [
    ['#79f6ed','#229ccd','#11458b'],['#ffdc82','#f48d46','#9e344c'],
    ['#e9c2ff','#9a77ef','#543395'],['#effe9b','#57cda0','#126d80'],
    ['#ffbc9d','#f96d82','#953678']
  ]
  function planet(i) {
    const [light,base,shadow] = palettes[i % palettes.length]
    const id = 'qo'+i
    const banded = i % 2 === 1
    const belt = '<ellipse rx="88" ry="13" fill="none" stroke="'+light+'" stroke-width="8"/>'
    const relief = i % palettes.length === 0
      ? '<path d="M-60-2L-26-15L-23-29L-32-36L-21-52L12-51L23-30L13-28L19-15L-4-13L-18 6L-34 15L-42 48L-59 32ZM12 15L29 2L50 7L58 19L31 49L16 35L4 33Z" fill="#a1f3c0" opacity=".74"/>'
      : i % palettes.length === 4
      ? '<path d="M-68 8Q-16-12 10 10T65 5M-48-24Q-28-39-9-33T54-19M-60 41Q-16 19 12 39T70 25" fill="none" stroke="#ffd697" stroke-width="9" opacity=".68"/><ellipse cx="-18" cy="-2" rx="16" ry="7" fill="#a02358" stroke="#ffd697" stroke-width="3"/>'
      : banded
      ? '<path d="M-70-30H70M-70-15H70M-70 20H70M-70 35H70" stroke="'+shadow+'" stroke-width="9" opacity=".47"/><path d="M-70-21H70M-70 11H70M-70 40H70" stroke="'+light+'" stroke-width="4" opacity=".65"/>'
      : '<g fill="'+shadow+'" opacity=".48" stroke="'+light+'" stroke-width="2"><ellipse cx="-23" cy="-24" rx="14" ry="11"/><circle cx="22" cy="14" r="14"/><circle cx="21" cy="-29" r="6"/><ellipse cx="-26" cy="21" rx="9" ry="6"/><circle cx="-10" cy="38" r="5"/></g>'
    return '<svg aria-hidden="true" viewBox="-100 -77 200 154">'
      +'<defs><radialGradient id="'+id+'" cx=".26" cy=".16" r=".9">'
      +'<stop stop-color="'+light+'"/><stop offset=".6" stop-color="'+base+'"/><stop offset="1" stop-color="'+shadow+'"/></radialGradient>'
      +'<clipPath id="'+id+'c"><circle r="56"/></clipPath></defs>'
      +'<g transform="rotate('+(i%3===0 ? 19 : -21)+')">'
      +(banded ? belt : '<ellipse rx="88" ry="30" stroke="'+light+'" stroke-opacity=".55" stroke-dasharray="2 7" stroke-width="2" fill="none"/><circle cx="-76" cy="-15" r="7" fill="'+light+'"/>')
      +'<circle r="62" fill="'+base+'" opacity=".2"/><circle r="56" fill="url(#'+id+')" stroke="'+light+'" stroke-width="2"/>'
      +'<g clip-path="url(#'+id+'c)">'+relief+'<path d="M-48 15Q15 57 44-42L77 36L0 71Z" fill="#080b51" opacity=".22"/></g>'
      +'<path d="M-48-15Q-41-38-18-46" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/>'
      +(banded ? '<path d="M-88 0a88 13 0 0 0 176 0" fill="none" stroke="'+light+'" stroke-width="8"/>' : '')
      +'</g></svg>'
  }
  const confirmed = new Set()
  const tasks = pages.map(slide => slide.querySelectorAll('.c-activity'))
  // Reading a page lets the class move on. Only an activity can award a star.
  const reading = i => !tasks[i].length && !pages[i].courseComplete
  function complete(slide,i) {
    if (step(slide)) return false
    if (reading(i)) return confirmed.has(i)
    if (slide.courseComplete && !slide.courseComplete()) return false
    const answers = readAnswers(slide,false)
    // An initial prediction is a commitment, not a graded answer. Students
    // can change their minds later without losing credit for predicting.
    return answers.length === tasks[i].length &&
      answers.every((a,j) => !a.partial && (a.correct !== false || tasks[i][j].hasAttribute('data-predict')))
  }
  function visit(i) {
    document.body.classList.remove('q-map-open')
    courseGo(i)
  }
  stations.style.setProperty('--cell', 100 / Math.ceil(pages.length / Math.ceil(pages.length/5)) + '%')
  const nodes = pages.map((slide,i) => {
    const button = document.createElement('button')
    button.className = 'q-station'
    button.innerHTML = '<span class="q-orb">'+planet(i)+'</span><b></b>'
    button.style.setProperty('--delay',-i*.86 + 's')
    button.onclick = () => visit(i)
    stations.append(button)
    return button
  })
  let last = 0
  function route() {
    if (!map.offsetWidth) return
    const box = chart.getBoundingClientRect()
    const points = nodes.map(b => {
      const r = b.firstElementChild.getBoundingClientRect()
      return [r.left-box.left+r.width/2,r.top-box.top+r.height/2,r.height]
    })
    track.replaceChildren()
    for (let i=1; i<points.length; i++) {
      const [x,y] = points[i-1], [a,b] = points[i]
      if (x>=a) continue
      const path = document.createElementNS('http://www.w3.org/2000/svg','path')
      const m = (a+x)/2
      path.setAttribute('d','M'+x+' '+y+' C'+m+' '+y+' '+m+' '+b+' '+a+' '+b)
      path.toggleAttribute('data-lit',nodes[i-1].matches('[data-won],[data-read]') && nodes[i].matches('[data-won],[data-read]'))
      track.append(path)
    }
    const [x,y,h] = points[last]
    ship.style.transform = 'translate('+x+'px,'+(y-h*.5)+'px) translate(-50%,-60%) rotate(-18deg)'
  }
  new ResizeObserver(route).observe(chart)
  function refresh() {
    const won = pages.map(complete)
    const n = won.filter(Boolean).length
    const all = n === nodes.length
    document.body.classList.toggle('q-cleared',all)
    map.querySelector('h1').textContent = document.querySelector('.c-top strong').textContent
    map.querySelector('p').textContent = all ? '已走遍所有站点。点击星球重访，或回看航行记录。' : '任选星球，答题集星，读完打勾。'
    map.querySelector('.q-score').textContent = '进度 ' + n + ' / ' + nodes.length
    map.querySelector('.q-replay').textContent = all ? '再飞一次' : '重新开课'
    nodes.forEach((node,i) => {
      node.lastElementChild.textContent = title(pages[i])
      node.toggleAttribute('data-won',won[i] && !reading(i))
      node.toggleAttribute('data-read',won[i] && reading(i))
      node.setAttribute('aria-label',title(pages[i]) + (won[i] ? reading(i) ? '，已阅读' : '，已点亮' : '，待完成'))
    })
    back.disabled = false
    back.textContent = '← 任务地图'
    const prev = state.textContent
    state.textContent = reading(courseAt) ? won[courseAt] ? '✓ 已阅读' : '待阅读' : won[courseAt] ? '★ 已点亮' : '☆ 待完成'
    if (!reduced.matches && state.textContent !== prev && won[courseAt])
      state.animate({transform:['scale(.8)','scale(1.22)','none']},460)
    if (!step(pages[courseAt])) {
      const failed = pages[courseAt].querySelector('.c-feedback[data-result=wrong]')
      next.textContent = won[courseAt] ? (all ? '查看成果' : '下一站 →') : reading(courseAt) ? '确认已读' : failed ? '再试一次' : '前往作答'
    }
    if (map.offsetWidth) route()
  }
  function openMap() {
    // Keep the real active scene as the presentation host while viewing its map.
    pages[courseAt].append(map)
    document.body.classList.add('q-map-open')
    document.dispatchEvent(new Event('course-map'))
    refresh()
    window.scrollTo(0,0)
    if (document.activeElement?.matches(':focus-visible')) nodes[last].focus({preventScroll:true})
    if (!reduced.matches) {
      const dest = ship.style.transform
      ship.animate([{transform:'translate(-20%,0) rotate(15deg)',opacity:0},{transform:dest,opacity:1}],{duration:650,easing:'ease-out'})
    }
    return true
  }
  home.onclick = openMap
  journal.onclick = flight.onclick = () => showRecord(false)
  map.querySelector('.q-replay').onclick = () => document.querySelector('[data-act=restart]').click()
  window.courseBackRoute = openMap
  window.courseNextRoute = () => {
    if (map.offsetWidth) { visit(last); return true }
    if (reading(courseAt)) { confirmed.add(courseAt); refresh() }
    if (!complete(pages[courseAt],courseAt)) {
      const task = pages[courseAt].querySelector('.c-activity:has([data-result=wrong]),.c-activity:has(.c-feedback[hidden])') || document.querySelector('.r-notes')
      task?.scrollIntoView({block:'center'})
      task?.querySelector('button:enabled')?.focus({preventScroll:true})
      return true
    }
    for (let n=1;n<pages.length;n++) {
      const i = (courseAt+n)%pages.length
      if (!complete(pages[i],i)) { visit(i); return true }
    }
    return openMap()
  }
  const advance = window.advanceLesson
  window.advanceLesson = () => map.offsetWidth ? window.courseNextRoute() : advance()
  document.addEventListener('course-enter',() => {
    document.body.classList.remove('q-map-open')
    last = courseAt
    refresh()
  })
  document.addEventListener('course-answer',refresh)
  document.addEventListener('course-step',refresh)
  openMap()
})()`

export const questSurface = { html, css, script }
