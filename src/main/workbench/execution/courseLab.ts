import { z } from 'zod'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'

const glass = z.enum(['open','covered'])
export const labSchema = z.object({
  axis:z.string(), values:z.array(z.number()).min(1),
  axisUnit:z.string().optional(), valueUnit:z.string().optional(),
  scene:z.union([z.enum(['landscape','press','ruler']),z.array(glass).length(2)])
    .describe('可选实物。自然观测 landscape，印刷 press，两杯摄氏温度按顺序给开盖状态，默认差距尺。').optional().catch(undefined),
  forecast:z.boolean().describe('开场隐藏末次读数，先猜后揭晓。').optional(),
  series:z.array(z.object({label:z.string(), values:z.array(z.number())})).min(1),
})

// The numbers live once, in their own table headers in the editable entry.
// Each measurement is a discrete sample, even when the pointer moves smoothly.
export function labSurface(lab: z.infer<typeof labSchema>) {
  const columns = [{label:lab.axis, values:lab.values}, ...lab.series]
  const headings = columns.map(({label,values},i) =>
    '<th scope="col" data-values="' + values.join(',') + '">' +
    (i ? '<i></i>' : '') + text(label) + '</th>').join('')
  const row = (label:string) => '<tr><th scope="row">' + label + '</th>' +
    '<td>—</td>'.repeat(columns.length) + '</tr>'
  return {
    html: `<aside class="c-lab" aria-label="实验台">
  <header>
    <svg viewBox="0 0 52 44" width="43" height="37" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
      <path d="M5 6H2v36h47m-42-9 9-13 11 5 13-19"/>
      <g fill="var(--paper)"><circle cx="16" cy="20" r="3"/><circle cx="27" cy="25" r="3"/><circle cx="40" cy="6" r="4"/></g>
      <path opacity=".6" stroke-dasharray="2 4" d="M40 12v25M15 26v11M27 31v6"/>
    </svg>
    <strong>观测尺</strong><small>点击或拖动读数</small>
    <button type="button" class="lab-play">逐点观察</button>
  </header>
  <svg class="lab-plot" tabindex="0" role="slider" aria-label="选择观测点" aria-orientation="horizontal"></svg>
  <div class="lab-sheet"><table>
    <thead><tr><th><button type="button" class="lab-clear">清空</button></th>${headings}</tr></thead>
    <tbody>
    ${row('当前')}
    ${row('<button type="button" data-pin="1">记 A</button>')}
    ${row('<button type="button" data-pin="2">记 B</button>')}
    ${row('B − A')}
    </tbody>
  </table></div>
</aside>`,
    css:labStyle,
    script:labScript,
  }
}

const labStyle = `
.c-lab{
  --pencil:#25654e;--lip:#b94525;--rule:#83997466;
  position:relative;isolation:isolate;align-self:center;color:#273e35;color-scheme:light;text-shadow:none;
  width:min(91vw,900px);margin:1em auto;background:#fffbed;
  font:clamp(16px,min(1.46vw,2.7svh),23px)/1.25 var(--face);
  padding:.78em 1.2em .9em;box-shadow:0 2px 3px #55472a28,0 6px 0 -2px #f5f1dd,0 9px 1px -3px #c7ba9260,0 18px 28px -12px #5f492c33;
}
.c-lab::before{content:"";position:absolute;left:36%;top:-.48em;width:28%;height:1.12em;background:#d4ba72a1;transform:rotate(-2deg);
  clip-path:polygon(1% 0,99% 0,98% 18%,100% 38%,99% 60%,100% 90%,0 100%,1% 70%,0 43%)}
.c-lab header{display:flex;align-items:center;gap:.62em;color:var(--pencil);padding:.2em 0 .4em}
.c-lab strong{font:700 1.42em var(--display);letter-spacing:.055em}
.c-lab small{color:#5d6d5a}
.c-lab button{padding:.2em .7em;border:1px solid var(--rule);background:transparent;color:var(--pencil);line-height:1.2;font-weight:bold}
.c-lab button:focus-visible,.lab-plot:focus-visible{outline-color:var(--lip)}
.c-lab .lab-play{background:var(--pencil);color:#fffbed;margin-left:auto;padding-inline:.88em}
.c-lab .lab-play::before{content:"▶";font-size:.71em;margin-right:.5em}
.c-lab .lab-play.playing::before{content:"Ⅱ"}
.lab-plot{display:block;width:100%;height:clamp(188px,32svh,385px);touch-action:pan-y;cursor:ew-resize;user-select:none;-webkit-user-select:none;font-family:"Cambria",Georgia,serif}
.lab-sheet{overflow:auto}
.c-lab table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;text-align:center;white-space:nowrap}
.c-lab td,.c-lab th{padding:.14em .45em;height:2em;border-bottom:1px solid var(--rule)}
.c-lab thead{font-size:.93em}
.c-lab th:first-child{width:1%}
.c-lab th:first-child button{min-width:4.6em;border-radius:0}
.c-lab .lab-clear{font-weight:400;border:none;text-decoration:underline;text-underline-offset:.25em}
.c-lab td{font:1.13em "Cambria",Georgia,serif;min-width:3em}
.c-lab tbody tr:first-child{color:var(--lip);background:#edcc6931}
.c-lab tbody tr:first-child td{font-weight:bold}
.c-lab tbody tr:last-child{color:var(--pencil)}
.c-lab tbody tr:last-child>*{border-top:3px double var(--rule);border-bottom:0}
.c-lab th i{display:inline-block;width:.6em;height:.6em;vertical-align:.03em;margin-right:.38em;background:var(--series);border-radius:50%}
.c-lab th:nth-child(even) i{border-radius:0;transform:rotate(45deg)}
.c-lab button[data-pin]:hover,.c-lab button[data-pin].held{background:#e3ecd8;border-color:var(--pencil)}
@media(min-width:901px){
  body[data-bench]{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);grid-template-rows:auto 1fr auto;column-gap:4vw;padding-inline:var(--edge)}
  body[data-bench]:has(>.c-chapters){grid-template-rows:auto auto 1fr auto}
  body[data-bench]>:is(.c-top,.c-chapters,.c-nav){grid-column:1/-1;margin-inline:calc(0px - var(--edge))}
  body[data-bench]:has(>.c-chapters) .lab-plot{height:clamp(164px,26svh,345px)}
  body[data-bench]>.c-lab{width:100%;margin-block:.75em;align-self:start;position:sticky;top:1em}
  body[data-bench]>.c-deck{padding:1.5em 0;align-self:center}
  [data-bench] .c-heading{max-width:none}
  [data-bench] .c-heading h1{font-size:clamp(27px,2.75vw,54px)}
  [data-bench] .c-body{display:flex;flex-direction:column;align-items:stretch;gap:.85em}
  [data-bench] .c-task{border:0;padding:0}
  [data-bench] .c-task::before{display:none}
}
@media(max-width:900px){
  .c-lab{padding:.52em .62em;margin:.6em auto .8em}
  .c-lab header{gap:.5em;padding-bottom:0}
  .c-lab header svg{width:1.6em}
  .c-lab strong{font-size:1.16em}
  .c-lab button{min-height:36px;padding:.2em .45em}
  .c-lab .lab-play{padding-inline:.48em;font-size:.92em}
  .c-lab .lab-plot{height:clamp(158px,21svh,265px)}
  .c-lab :is(td,th){padding:.06em .22em}
  .c-lab th:first-child button{min-width:4.05em}
  .c-lab table{font-size:.9em}
  [data-bench]>.c-top [data-act="restart"]{background:var(--paper)}
  [data-bench] .c-task:only-child{border:0;padding:0}
  [data-bench] .c-body{gap:.6em;justify-content:flex-start}
}
@media(max-width:375px){.c-lab header svg{display:none}}
`

// The graph, current row and pins all read the same measurement columns.
const labScript = `
;(() => {
  const root = document.querySelector('.c-lab')
  const plot = root.querySelector('.lab-plot'), play = root.querySelector('.lab-play')
  const rows = root.querySelector('tbody').rows
  const heads = Array.from(root.querySelectorAll('th[data-values]'))
  const [ticks, ...series] = heads.map(th => th.dataset.values.split(',').map(x => x ? Number(x) : NaN))
  const ink = ['#167156','#bf522a','#4853a0','#a06911','#9b396b']
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const fmt = n => Number.isFinite(n) ? String(Number(n.toPrecision(12))) : '—'
  const pin = []
  let at = 0, timer, x, y, overlay
  function shape(parent, name, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [a,b] of Object.entries(attrs)) node.setAttribute(a,b)
    if (text != null) node.textContent = text
    parent.append(node)
    return node
  }
  function chart() {
    const w = plot.clientWidth, h = plot.clientHeight
    if (!w || !h) return
    const size = w < 450 ? 14 : Math.min(23,w/32)
    const left = size*2.84, right = w-size, top = size*1.75, bottom = h-size*1.94
    const all = series.flatMap(col => col.slice(0,ticks.length)).filter(Number.isFinite)
    const lo = all.length ? Math.min(...all) : 0, hi = all.length ? Math.max(...all) : 1
    const start = Math.min(...ticks), end = Math.max(...ticks)
    const unit = (hi-lo || Math.abs(hi) || 1)/(h > 225 ? 5 : 3)
    const scale = 10**Math.floor(Math.log10(unit))
    const step = [1,2,2.5,5,10].find(v => v*scale >= unit)*scale
    const floor = Math.floor(lo/step)*step, ceil = Math.max(floor+step, Math.ceil(hi/step)*step)
    x = i => left+(right-left)*(start === end ? .5 : (ticks[i]-start)/(end-start))
    y = v => bottom-(v-floor)/(ceil-floor)*(bottom-top)
    plot.replaceChildren()
    plot.setAttribute('font-size',size)
    function line(x1,y1,x2,y2,color) { shape(plot,'line',{x1,y1,x2,y2,stroke:color}) }
    const grid = '#8a9c785a'
    for(let i=0; i<=Math.round((ceil-floor)/step); i++) {
      const v = floor+i*step, label = fmt(Number(v.toFixed(12)))
      line(left,y(v),right,y(v),grid)
      shape(plot,'text',{x:left-8,y:y(v)+size*.34,fill:'#45624b','text-anchor':'end','font-size':Math.min(size,left*1.48/label.length)},label)
    }
    let previous = -Infinity
    ticks.forEach((value,i) => {
      const px = x(i)
      line(px,top,px,bottom+4,grid)
      if (px-previous >= size*2.1) {
        shape(plot,'text',{x:px,y:bottom+size*1.28,fill:'#45624b','text-anchor':'middle'},fmt(value))
        previous = px
      }
    })
    series.forEach((col,j) => {
      const color = ink[j%ink.length]
      heads[j+1].style.setProperty('--series',color)
      let d = ''
      ticks.forEach((_,i) => {
        if (!Number.isFinite(col[i])) return
        d += (i && Number.isFinite(col[i-1]) ? 'L' : 'M')+x(i)+' '+y(col[i])
      })
      const path = shape(plot,'path',{d,fill:'none',stroke:color,'stroke-linejoin':'round','stroke-linecap':'round','stroke-width':3})
      if (d && !reduced.matches) {
        const len = path.getTotalLength()
        path.animate({strokeDasharray:[len,len],strokeDashoffset:[len,0]}, {duration:680,easing:'ease-out'})
      }
      ticks.forEach((_,i) => {
        if(!Number.isFinite(col[i])) return
        const px=x(i), py=y(col[i])
        const point = {fill:'#fffbed',stroke:color,'stroke-width':2.5}
        if (j%2) shape(plot,'path',{...point,d:'M'+px+' '+(py-5)+'l5 5-5 5-5-5Z'})
        else shape(plot,'circle',{...point,cx:px,cy:py,r:5.4})
      })
    })
    overlay = () => {
      plot.querySelector('g')?.remove()
      const layer = shape(plot,'g',{})
      const a = pin[1], b = pin[2]
      if(a != null && b != null) shape(layer,'rect',{x:Math.min(x(a),x(b)),y:top,width:Math.abs(x(a)-x(b)),height:bottom-top,fill:'#f6c73a2e'})
      for (const key of [1,2]) {
        if(pin[key]==null) continue
        const px = x(pin[key])
        const color = key===1 ? '#265a4b' : '#4b53a1'
        shape(layer,'line',{x1:px,x2:px,y1:top,y2:bottom,stroke:color,'stroke-width':2,'stroke-dasharray':'4 4'})
        const dx = a===b ? (key===1 ? -9 : 9) : 0
        shape(layer,'text',{x:px+dx,y:top-7,fill:color,'font-weight':700,'text-anchor':'middle'},key===1?'A':'B')
      }
      const px=x(at)
      shape(layer,'line',{x1:px,x2:px,y1:top,y2:bottom,stroke:'#374838','stroke-width':1.5})
      shape(layer,'path',{d:'M'+(px-7)+' '+(bottom+1)+'h14l-7 -9Z',fill:'#374838'})
      series.forEach((col,j) => {
        if (!Number.isFinite(col[at])) return
        const color=ink[j%ink.length]
        const halo = shape(layer,'circle',{cx:px,cy:y(col[at]),r:10,fill:color,opacity:.18})
        if (!reduced.matches) halo.animate({r:['7px','18px','10px'],opacity:[.36,.1,.18]},400)
        shape(layer,'circle',{cx:px,cy:y(col[at]),r:5.5,fill:color,stroke:'#fffbed','stroke-width':1.8})
      })
    }
    overlay()
  }
  function read() {
    const readings = [ticks,...series]
    for (const [j,col] of readings.entries()) {
      for (const [i,n] of [col[at],col[pin[1]],col[pin[2]],col[pin[2]]-col[pin[1]]].entries())
        rows[i].cells[j+1].textContent = fmt(n)
    }
    plot.setAttribute('aria-valuenow',at)
    plot.setAttribute('aria-valuetext',readings.map((col,j)=>heads[j].textContent+' '+fmt(col[at])).join('，'))
    overlay?.()
  }
  function stop() {
    clearInterval(timer)
    timer = null
    play.textContent = '逐点观察'
    play.classList.remove('playing')
  }
  function select(i) {
    at = Math.min(ticks.length-1,Math.max(0,i))
    if (at === ticks.length-1) stop()
    read()
  }
  function drag(event) {
    const px = event.clientX-plot.getBoundingClientRect().left
    select(ticks.reduce((best,_,i) => Math.abs(px-x(i)) < Math.abs(px-x(best)) ? i : best, 0))
  }
  plot.setAttribute('aria-valuemin',0)
  plot.setAttribute('aria-valuemax',ticks.length-1)
  plot.onpointerdown = e => { e.preventDefault(); plot.focus({preventScroll:true}); stop(); plot.setPointerCapture(e.pointerId); drag(e) }
  plot.onpointermove = e => { if(plot.hasPointerCapture(e.pointerId)) drag(e) }
  plot.onkeydown = e => {
    const i = ({ArrowLeft:at-1,ArrowRight:at+1,ArrowDown:at-1,ArrowUp:at+1,Home:0,End:ticks.length-1})[e.key]
    if (i == null) return
    e.preventDefault()
    stop()
    select(i)
  }
  play.disabled = ticks.length < 2
  play.onclick = () => {
    if (timer) return stop()
    if (at === ticks.length-1) select(0)
    play.textContent = '暂停观察'
    play.classList.add('playing')
    timer = setInterval(() => select(at+1), 920)
  }
  const save = root.querySelectorAll('[data-pin]')
  save.forEach(b => {
    const key = Number(b.dataset.pin)
    function record() {
      stop()
      if (pin[key] === at) return
      pin[key] = at
      b.classList.add('held')
      b.textContent = key===1 ? '改记 A' : '改记 B'
      read()
      if (!reduced.matches) rows[key].animate({backgroundColor:['#f7da83','transparent']},560)
    }
    b.onclick = record
    // A tap just after a fast swipe can deliver touch release without click.
    b.onpointerup = e => {
      if (e.pointerType === 'touch' && document.elementFromPoint(e.clientX,e.clientY) === b) record()
    }
  })
  root.querySelector('.lab-clear').onclick = () => {
    stop()
    pin.length = 0
    save.forEach((b,i)=>{ b.textContent = i ? '记 B' : '记 A'; b.classList.remove('held') })
    select(0)
  }
  new ResizeObserver(chart).observe(plot)
  read()
})()
`
