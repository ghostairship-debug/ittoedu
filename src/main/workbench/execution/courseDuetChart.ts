import { z } from 'zod'
import { escapeHtmlText as text } from '../../../shared/html/htmlSourceEscaping'
import type { Surface } from './courseRoutes'

export const chartSchema = z.object({
  x:z.array(z.number()).min(1), xLabel:z.string(),
  series:z.array(z.object({label:z.string(),values:z.array(z.number())})).min(1),
})

export function chartMarkup(data:z.infer<typeof chartSchema>) {
  const rows = [{label:data.xLabel,values:data.x},...data.series]
  // Repeated coordinates or incomplete rows cannot identify one value per point.
  if (new Set(data.x).size !== data.x.length || rows.some(row => row.values.length !== data.x.length)) {
    return '<div style="overflow:auto"><table><caption>横坐标重复或数据未对齐，按原顺序列出</caption>' +
      rows.map(r => '<tr><th scope="row">'+text(r.label)+'</th>'+r.values.map(n=>'<td>'+n+'</td>').join('')+'</tr>').join('') +
      '</table></div>'
  }
  const body = rows.map(({label,values},i) =>
    '<tr><th scope="row" data-values="'+values.join(',')+'">'+(i ? '<i></i>' : '')+text(label)+'</th>'+
    '<td>—</td><td>—</td><td>—</td><td hidden></td></tr>').join('')
  return `<div class="c-chart">
    <svg role="slider" tabindex="0" aria-label="移动读数线" aria-valuemin="1" aria-valuemax="${data.x.length}"></svg>
    <div class="cc-tools"><button type="button">记 A</button><button type="button">记 B</button>
      <button type="button" aria-pressed="false" disabled>看变化</button><button type="button">复位</button>
    </div>
    <table><thead><tr><th>点图读数</th><th>当前</th><th>A</th><th>B</th><th hidden>B − A</th></tr></thead>
      <tbody>${body}</tbody></table>
  </div>`
}

const css = `
.c-chart{container-type:inline-size;width:100%;min-width:0;color:var(--ink);font:500 clamp(16px,1.38vw,25px)/1.32 var(--face);font-variant-numeric:tabular-nums;letter-spacing:0}
.c-chart svg{display:block;width:100%;height:clamp(155px,28svh,360px);user-select:none;cursor:crosshair;touch-action:pan-y;fill:currentColor}
.c-chart .cc-tools{display:flex;gap:.4em;margin:.3em 0}
.c-chart button{font:inherit;min-height:40px;padding:.3em .65em;color:inherit;border:1px solid var(--line);border-radius:.4em}
.c-chart button:last-child{margin-left:auto}
.c-chart button[aria-pressed=true]{color:var(--paper);background:var(--ink)}
.c-chart table{font:inherit;width:100%;border-collapse:collapse;table-layout:fixed}
.c-chart :is(th,td){border:0;border-block-end:1px solid var(--line);padding:.23em .25em;text-align:center;color:inherit;background:none}
.c-chart th:first-child{width:32%;text-align:left}
.c-chart thead{font-size:.86em;color:var(--muted)}
.c-chart td:last-child{font-weight:bold}
@container(max-width:430px){.c-chart button{font-size:15px;padding:.24em .48em}.c-chart table{font-size:14px}}
.c-chart td:nth-child(2){background:color-mix(in srgb,var(--ink) 7%,transparent)}
.c-chart i{display:inline-block;width:.63em;height:.63em;background:var(--series);margin-right:.45em}
.c-chart tr:nth-child(even) i{border-radius:50%}
@media(prefers-reduced-motion:no-preference){
  .cc-trace{animation:cc-ink .7s ease-out}
  @keyframes cc-ink{from{stroke-dasharray:0 1}to{stroke-dasharray:1 0}}
}
`

const script = `
;(() => {
  for (const chart of document.querySelectorAll('.c-chart')) {
    const svg = chart.querySelector('svg')
    const [A,B,diff,clear] = chart.querySelectorAll('button')
    const [head,...rows] = chart.querySelectorAll('tr')
    const labels = rows.map(row=>row.cells[0].textContent)
    const data = rows.map(row=>row.cells[0].dataset.values.split(',').map(Number))
    const [xs,...series] = data
    const low = Math.min(...xs), high = Math.max(...xs)
    const order = xs.map((_,i)=>i).sort((a,b)=>xs[a]-xs[b])
    const color = i=>'color-mix(in srgb,hsl('+[199,19,143,285,44][i%5]+' 91% 51%) 71%,var(--ink))'
    rows.slice(1).forEach((row,i)=>row.style.setProperty('--series',color(i)))
    let index = 0, a = null, b = null, showing = false, x, y, focus
    const fmt = n=>String(+n.toPrecision(12))
    function draw(){
      const w = svg.clientWidth,h = svg.clientHeight
      if(!w || !h) return
      const tick = Math.min(21,Math.max(14,w/38))
      const values = series.flat()
      let min = Math.min(...values),max = Math.max(...values)
      if(min===max){const gap = Math.abs(min)*.2||1;min-=gap;max+=gap}
      const step = (max-min)/4
      const unit = Math.pow(10,Math.floor(Math.log10(step)))
      const dy = ([1,2,2.5,5,10].find(v=>v*unit>=step)??10)*unit
      const start = Math.floor(+(min/dy).toPrecision(14)),end = Math.ceil(+(max/dy).toPrecision(14))
      const ticks = Array.from({length:end-start+1},(_,i)=>(i+start)*dy)
      const left = Math.max(tick*2,tick*.65*Math.max(...ticks.map(n=>fmt(n).length))+12)
      const right = w-Math.max(tick,tick*.32*String(high).length+5)
      const top = 23,bottom = h-tick-10
      x = i=>left+(high===low ? .5 : (xs[i]-low)/(high-low))*(right-left)
      y = n=>bottom-(n-ticks[0])/(ticks.at(-1)-ticks[0])*(bottom-top)
      const grid = ticks.map(n=>'<g transform="translate(0 '+y(n)+')"><text x="'+(left-10)+'" dy=".32em" text-anchor="end">'+fmt(n)+'</text><path stroke="currentColor" stroke-opacity="'+(n===0 ? .42 : .16)+'" d="M'+left+' 0H'+right+'"/></g>')
      let edge=-1
      for(const i of order) {
        const radius = tick*.32*String(xs[i]).length
        if(x(i)-radius<edge) continue
        grid.push('<text x="'+x(i)+'" y="'+(h-3)+'" text-anchor="middle">'+xs[i]+'</text>')
        edge=x(i)+radius+6
      }
      const lines = series.map((col,j)=>{
        const d = order.map(i=>x(i)+','+y(col[i])).join(' ')
        return '<g stroke="'+color(j)+'" fill="var(--paper)" stroke-width="2.4"><polyline class="'+(focus?'':'cc-trace')+'" points="'+d+'" pathLength="1" fill="none"/>'+
          col.map((n,i)=>'<g transform="translate('+x(i)+' '+y(n)+')">'+(j%2?'<rect x="-4" y="-4" width="8" height="8"/>':'<circle r="4.1"/>')+'</g>').join('')+'</g>'
      })
      svg.style.fontSize = tick+'px'
      svg.innerHTML = grid.join('')+lines.join('')+'<g></g>'
      focus = svg.lastElementChild
      paint()
    }
    function paint(){
      if(!focus)return
      const pin=(i,s)=>i==null?'':'<g transform="translate('+x(i)+' 0)"><path stroke="currentColor" stroke-dasharray="4 3" d="M0 19V'+(svg.clientHeight-24)+'"/><circle cy="10" r="10"/><text y="15" font-size="14" fill="var(--paper)" text-anchor="middle">'+s+'</text></g>'
      focus.innerHTML = pin(a,'A')+pin(b,'B')+'<path stroke="currentColor" opacity=".65" d="M'+x(index)+' 22v'+(svg.clientHeight-46)+'"/>'+
        series.map((col,j)=>'<circle cx="'+x(index)+'" cy="'+y(col[index])+'" r="6" stroke="var(--paper)" stroke-width="2" fill="'+color(j)+'"/>').join('')
    }
    function update(emit=true) {
      const paired=a!=null&&b!=null
      if(!paired)showing=false
      A.disabled=b===index
      B.disabled=a===index
      diff.disabled=!paired
      diff.setAttribute('aria-pressed',String(showing))
      diff.textContent=showing?'收起变化':'看变化'
      head.cells[4].hidden=!showing
      for (const [i,row] of rows.entries()) {
        const col = data[i]
        row.cells[1].textContent=col[index]
        row.cells[2].textContent=col[a]??'—'
        row.cells[3].textContent=col[b]??'—'
        row.cells[4].hidden=!showing
        row.cells[4].textContent=showing?fmt(col[b]-col[a]):''
      }
      svg.setAttribute('aria-valuenow',order.indexOf(index)+1)
      svg.setAttribute('aria-valuetext',labels.map((s,i)=>s+' '+data[i][index]).join('，'))
      paint()
      if(emit) chart.dispatchEvent(new CustomEvent('course-point',{bubbles:true,detail:{
        index,x:xs[index],xLabel:labels[0],labels:labels.slice(1),values:series.map(col=>col[index]),a,b
      }}))
    }
    A.onclick=()=>{a=index;showing=false;update()}
    B.onclick=()=>{b=index;showing=false;update()}
    diff.onclick=()=>{showing=!showing;update()}
    clear.onclick=()=>{a=b=null;index=0;update()}
    function seek(event){
      if(!focus)draw()
      const px=event.clientX-svg.getBoundingClientRect().left
      index=order.reduce((i,j)=>Math.abs(x(j)-px)<Math.abs(x(i)-px)?j:i)
      update()
    }
    svg.onpointerdown=e=>{svg.setPointerCapture(e.pointerId);seek(e)}
    svg.onpointermove=e=>{if(svg.hasPointerCapture(e.pointerId))seek(e)}
    svg.onkeydown=e=>{
      const i=order.indexOf(index)
      const j={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:xs.length-1}[e.key]
      if(j==null)return
      e.preventDefault();e.stopPropagation()
      index=order[j]??index
      update()
    }
    new ResizeObserver(draw).observe(svg)
    update(false)
  }
})()
`

export const chartSurface:Surface = {html:'',css,script}
