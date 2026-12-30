// The plot consumes the same numeric samples as the gauges. Pointer, keys and
// the transport all select an observed row, never an interpolated measurement.
export function plotMarkup(): string {
  return `<svg class="plot-sheet" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="测量记录曲线">
  <g class="plot-grid" aria-hidden="true"></g>
  <rect class="plot-band" fill="#e4ae38" fill-opacity=".19" aria-hidden="true"/>
  <g class="plot-tracks" aria-hidden="true"></g>
  <g class="plot-guides" aria-hidden="true" pointer-events="none"></g>
  <g class="plot-cursor" tabindex="0" role="slider" aria-label="读数游标"></g>
  <g class="plot-flag" data-handle="A" tabindex="0" role="slider" aria-label="标记 A"></g>
  <g class="plot-flag" data-handle="B" tabindex="0" role="slider" aria-label="标记 B"></g>
</svg>`
}

export const plotStyle = `
.instrument-plot{
  position:relative;isolation:isolate;min-width:0;color:#244242;
  background:linear-gradient(96deg,#e9e0ca55,transparent 15%,#fffbeb69 59%,transparent),
    repeating-linear-gradient(2deg,#82623306 0 1px,transparent 1px 4px),#f7f0da;
  box-shadow:inset 0 2px 8px #3b291944,inset 0 -1px 2px #6f592c41,0 0 0 2px #0c3035,0 3px 0 #84ada678;
}
.instrument-plot::before,.instrument-plot::after{
  content:"";position:absolute;top:4px;bottom:4px;width:10px;pointer-events:none;
  background:radial-gradient(circle at center,#14343a 0 2.5px,#a0977d 2.9px,#fff9e8 3.7px,transparent 4.2px) center/10px 19px repeat-y;
}
.instrument-plot::before{left:3px}
.instrument-plot::after{right:3px}
.instrument-plot>.plot-sheet{
  display:block;width:100%;height:100%;max-height:none;user-select:none;touch-action:pan-y;
  cursor:crosshair;fill:currentColor;text-shadow:none;overflow:hidden;text-transform:none;
  font:600 15px/1 "Cambria",Georgia,"Microsoft YaHei",serif;font-variant-numeric:tabular-nums;letter-spacing:normal
}
.plot-sheet .plot-flag{cursor:grab}
.plot-sheet .plot-value{pointer-events:none;paint-order:stroke;stroke:#fff9e5;stroke-width:5px;stroke-linejoin:round;font-weight:700}
.r-covered .plot-value{display:none!important}
.plot-sheet .plot-cursor{cursor:ew-resize}
.plot-sheet [role=slider]:focus{outline:none}
.plot-sheet [role=slider]:focus-visible .plot-grip{stroke:#09232b;stroke-width:2.8}
.plot-sheet .plot-flag:active{cursor:grabbing}
.plot-sheet .plot-grip{filter:drop-shadow(0px 1.4px 1px #503a264b)}
@media(max-width:540px){
  .instrument-plot::before,.instrument-plot::after{width:6px;background-size:6px 17px}
}
`

export const plotScript = `
function makePlot(ticks,series,axis,onSeek) {
  const svg = document.querySelector('.instrument-plot .plot-sheet')
  const grid = svg.querySelector('.plot-grid'), tracks = svg.querySelector('.plot-tracks')
  const band = svg.querySelector('.plot-band'), guides = svg.querySelector('.plot-guides')
  const [cursor,flagA,flagB] = svg.querySelectorAll('[role=slider]')
  const inks = ['#006d73','#cb482c'], reduced = matchMedia('(prefers-reduced-motion:reduce)')
  const last = ticks.length-1, domain = ticks[last]-ticks[0]
  const fmt = n => String(+n.toPrecision(12)).replace('-', '−')
  let index = 0, a = null, b = null, drag, x, point, top, bottom, firstDraw = true, lastW, lastH
  const clearance = 10
  let span = null, frame, shifting=false
  const add = (parent,name,attrs,word) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg',name)
    for (const [key,val] of Object.entries(attrs)) el.setAttribute(key,val)
    if(word != null) el.textContent = word
    parent.append(el)
    return el
  }
  function line(parent,d,color,width,extra={}) {
    return add(parent,'path',{d,fill:'none',stroke:color,'stroke-width':width,...extra})
  }
  function layout(force=false, morph=false) {
    const w = svg.clientWidth, h = svg.clientHeight
    if(!force && w === lastW && h === lastH) return
    cancelAnimationFrame(frame)
    shifting=false
    if(!w || !h) { lastW=0; return }
    const previous = point
    lastW = w
    lastH = h
    const size = Math.min(19, Math.max(13, w/40), Math.max(13,h/14))
    const from = span ? span[0] : 0, to = span ? span[1] : last
    const rows = span ? series.map(col=>col.map(v=>+(v-col[from]).toPrecision(12))) : series
    const values = rows.flatMap(col=>col.slice(from,to+1)).filter(Number.isFinite)
    const min = values.length ? Math.min(...values) : 0
    const max = values.length ? Math.max(...values) : 1
    const intervals = Math.max(2,Math.floor((h-83)/(size*1.86)))
    const unit = (max-min || Math.abs(min) || 1)/intervals
    const base = 10**Math.floor(Math.log10(unit))
    const step = [1,2,2.5,5,10].find(v => v*base>=unit)*base
    const low = Math.floor(min/step)*step
    const count = Math.max(1,Math.ceil((max-low)/step-1e-11))
    const labels = Array.from({length:count+1},(_,i)=>{
      const value=low+i*step
      return Math.abs(value)<step*1e-9 ? '0' : fmt(value)
    })
    const edge = 18
    const width = word => word.length*size*.57
    // Use the same paper margins for both scales so the time axis and grips stay put.
    const gutter = 18
    const left = edge+Math.max(Math.min(w*.19,size*2.35+gutter),width(fmt(ticks[0]))/2+1)
    const right = w-edge-Math.max(14,width(fmt(ticks[last]))/2)
    top = Math.max(29,Math.min(35,h*.21))+clearance
    bottom = h-Math.min(61,size*2.7+14)-clearance
    x = i => left+(right-left)*(domain ? (ticks[i]-ticks[0])/domain : .5)
    const y = v => bottom-(v-low)/(count*step)*(bottom-top)
    const target = (j,i) => y(rows[j][i])
    grid.replaceChildren()
    svg.style.fontSize=size+'px'
    add(grid,'rect',{x:left,y:top,width:right-left,height:bottom-top,fill:'#fffdf2','fill-opacity':'.33'})
    let mesh=''
    const narrow = (bottom-top)/count/5
    const subX = Math.max(1,Math.round((right-left)/narrow))
    for(let i=0;i<=subX;i++) mesh += 'M'+(left+(right-left)*i/subX)+' '+top+'V'+bottom
    for(let i=0;i<=count*5;i++) mesh += 'M'+left+' '+(top+narrow*i)+'H'+right
    line(grid,mesh,'#829d8d',.56,{'stroke-opacity':.34})
    line(grid,'M'+left+' '+(bottom+clearance+7)+'H'+right,'#665736',1,{'stroke-opacity':.36})
    labels.forEach((s,i)=>{
      const py=bottom-(bottom-top)*i/count
      line(grid,'M'+(left-4)+' '+py+'H'+right,s==='0'?'#385f59':'#89a397',s==='0'?1.5:.84)
      add(grid,'text',{x:left-gutter,y:py+size*.31,'text-anchor':'end','font-size':Math.min(size,(left-edge-gutter)*1.58/s.length)},s)
    })
    // Reserve the end labels before fitting intermediate tick text.
    let occupied = left+width(fmt(ticks[0]))/2
    const endLabel = right-width(fmt(ticks[last]))/2
    ticks.forEach((value,i)=>{
      const px=x(i), word=fmt(value), half=width(word)/2
      line(grid,'M'+px+' '+top+'V'+(bottom+4),'#7c9b93',.95)
      if(i===0 || i===last || (px-half>occupied+size*.7 && px+half<endLabel-size*.7)) {
        add(grid,'text',{x:px,y:bottom+clearance+size*1.18+11,'text-anchor':'middle'},word)
        occupied=px+half
      }
    })
    const foot = Math.max(12,size*.83)
    add(grid,'text',{x:span?right:(left+right)/2,y:h-5,'font-size':foot,'text-anchor':span?'end':'middle',fill:'#4f655c'},axis)
    line(grid,'M'+left+' '+top+'V'+bottom+'H'+right,'#3e615a',1.4)
    if(span) {
      line(grid,'M'+(left-8)+' '+y(0)+'H'+right,'#153f48',2.5)
      add(grid,'text',{x:edge+4,y:h-5,'font-size':foot,fill:'#873915'},'相对起点的变化量')
    }
    // Interpolate just the selected marks. Outside the interval the new
    // scale has no meaning, and unselected readings remain available by scrubbing.
    const draw = (at,lo,hi) => {
      point=(j,i)=>i<lo || i>hi ? NaN : at(j,i)
      tracks.replaceChildren()
      rows.forEach((col,j)=>{
        const color=inks[j%2]
        let d=''
        for(let i=lo;i<=hi;i++){
          if(Number.isFinite(col[i])) d += (i>lo && Number.isFinite(col[i-1])?'L':'M')+x(i)+' '+at(j,i)
        }
        const stroke = line(tracks,d,color,w>450?3.2:2.6,{'stroke-linecap':'round','stroke-linejoin':'round'})
        if(firstDraw && !reduced.matches && d) {
          const len=stroke.getTotalLength()
          if(len>0) stroke.animate({strokeDasharray:[len,len],strokeDashoffset:[len,0]}, {duration:720,easing:'ease-out'})
        }
        for(let i=lo;i<=hi;i++){
          if(!Number.isFinite(col[i])) continue
          const px=x(i), py=at(j,i)
          const common = {fill:'#fff8db',stroke:color,'stroke-width':2.5}
          const dot = j%2 ? add(tracks,'path',{...common,d:'M'+px+' '+(py-5)+'l5 5-5 5-5-5Z'})
            : add(tracks,'circle',{...common,cx:px,cy:py,r:5.8})
          if (firstDraw && !reduced.matches) dot.animate({opacity:[0,1]},{duration:190,delay:480*(px-left)/(right-left),fill:'backwards'})
        }
      })
      paint()
    }
    if(morph && previous && !reduced.matches) {
      shifting=true
      const start=performance.now(), lo=Math.min(a,b), hi=Math.max(a,b)
      const shift=now=>{
        const u=Math.max(0,Math.min(1,(now-start)/460))
        if(u===1 || reduced.matches) {shifting=false;return draw(target,from,to)}
        const t=u*u*(3-2*u)
        draw((j,i)=>previous(j,i)*(1-t)+target(j,i)*t,lo,hi)
        frame=requestAnimationFrame(shift)
      }
      shift(start)
    } else draw(target,from,to)
    firstDraw=false
  }
  function locate(el,i){
    el.replaceChildren()
    el.style.display=i==null?'none':''
    if(i==null) return
    el.setAttribute('aria-valuemin',ticks[0])
    el.setAttribute('aria-valuemax',ticks[last])
    el.setAttribute('aria-valuenow',ticks[i])
    const readings=svg.closest('.r-covered') ? '' : '，原始读数 '+series.map(col=>Number.isFinite(col[i])?fmt(col[i]):'无读数').join('，')
    el.setAttribute('aria-valuetext',axis+' '+fmt(ticks[i])+readings)
  }
  function flag(el,i,isA) {
    locate(el,i)
    if(i==null) return
    const px=x(i), other=isA?b:a
    const distance=other==null ? 99 : Math.abs(px-x(other))
    const sign=other===i ? (isA?-1:1) : i<other?-1:1
    const center=distance<34 ? Math.min(svg.clientWidth-45,Math.max(45,(px+x(other))/2))+sign*17 : px
    const tone=isA?'#26545c':'#79432a'
    line(guides,'M'+px+' '+(top-clearance)+'V'+bottom,tone,1.4,{'stroke-dasharray':'4 3','pointer-events':'none'})
    const grip = add(el,'g',{transform:'translate('+center+' '+(top-clearance)+')'})
    add(grip,'rect',{x:-16,y:clearance-top,width:32,height:top-clearance+4,fill:'transparent'})
    add(grip,'path',{class:'plot-grip',d:'M-14 -27H14V-8H7L'+(px-center)+' 0L-7 -8H-14Z',fill:tone,stroke:'#fff9e5','stroke-width':1.1})
    line(grip,'M-12 -24H12','#fff8e5',.6,{'stroke-opacity':.6})
    add(grip,'text',{x:0,y:-11,'text-anchor':'middle','font-size':14,fill:'#fff8e6'},isA?'A':'B')
  }
  // Fit the figures into open paper beside the pen. Test the actual slope under
  // each candidate, rather than assuming equally spaced samples or parallel lines.
  function readouts(px){
    if(span || shifting || svg.closest('.r-covered'))return
    const room=Math.max(px-x(0),x(last)-px)-12
    const longest=Math.max(...series.map(col=>fmt(col[index]).length))
    const size=Math.min(23,Math.max(16,svg.clientWidth/31),room/(longest*.59)), pad=size*.54
    const used=[]
    series.forEach((col,j)=>{
      const py=point(j,index)
      if(!Number.isFinite(py))return
      const word=fmt(col[index]), width=word.length*size*.59
      const other=series[1-j]
      const near=index===last?index-1:index+1
      const above=other && (col[index]-other[index] || col[near]-other[near])>0
      let best
      for(const side of [1,-1]){
        const cx=px+side*(18+width/2), l=cx-width/2-3, r=cx+width/2+3
        if(l<x(0)-9 || r>x(last)+9)continue
        const blocked=[]
        for(let i=1;i<=last;i++){
          const p=x(i-1),q=x(i)
          if(p>r || q<l || p===q)continue
          series.forEach((_,s)=>{
            const y0=point(s,i-1), y1=point(s,i)
            const at=v=>y0+(y1-y0)*(v-p)/(q-p)
            const u=at(Math.max(l,p)),v=at(Math.min(r,q))
            blocked.push([Math.min(u,v)-4,Math.max(u,v)+4])
          })
        }
        const flagHere=[a,b].some(i=>i!=null && i!==index && x(i)>l-17 && x(i)<r+17)
        for(let offset=0;offset<9;offset++){
          const cy=py+Math.ceil(offset/2)*(offset%2?-1:1)*size*.56
          if(cy-pad<(flagHere?top:4) || cy+pad>bottom+8)continue
          if(used.some(p=>side===p.side && Math.abs(p.cy-cy)<pad*2+2))continue
          const cost=Math.abs(cy-py)+((cy<py)!==above?size:0)+blocked.filter(([u,v])=>cy+pad>u && cy-pad<v).length*100
          if(!best || cost<best.cost)best={cx,cy,cost,side}
        }
      }
      if(!best)return
      used.push(best)
      add(guides,'text',{class:'plot-value',x:best.cx,y:best.cy+size*.32,'font-size':size,'text-anchor':'middle',fill:inks[j%2],'aria-hidden':'true'},word)
    })
  }
  function paint(){
    if(!x)return
    const both=a!=null && b!=null
    band.setAttribute('x',both?Math.min(x(a),x(b)):0)
    band.setAttribute('y',top)
    band.setAttribute('width',both?Math.abs(x(a)-x(b)):0)
    band.setAttribute('height',bottom-top)
    locate(cursor,index)
    const px=x(index)
    // Guides and labels sit outside the draggable thumb's hit box.
    guides.replaceChildren()
    line(guides,'M'+px+' '+(top-2)+'V'+(bottom+clearance),'#183d43',1.5)
    series.forEach((col,j)=>{
      const py=point(j,index), color=inks[j%2]
      if(!Number.isFinite(py))return
      add(guides,'circle',{cx:px,cy:py,r:10+j*2,stroke:color,fill:'none','stroke-width':1.6})
      add(guides,'circle',{cx:px,cy:py,r:2.7,fill:color})
    })
    readouts(px)
    const knob=add(cursor,'g',{transform:'translate('+px+' '+(bottom+clearance-1)+')'})
    add(knob,'rect',{x:-18,y:-10,width:36,height:32,fill:'transparent'})
    add(knob,'path',{class:'plot-grip',d:'M0 0L14 5V13H-14V5Z',fill:'#c58e39',stroke:'#744d1d'})
    line(knob,'M-12 6H12','#ffedb8',1.5)
    line(knob,'M-7 7v4M-3.5 7v4M0 7v4M3.5 7v4M7 7v4','#654111',1.6)
    flag(flagA,a,true)
    flag(flagB,b,false)
  }
  function seek(e){
    const across=e.clientX-svg.getBoundingClientRect().left+drag.offset
    const i=ticks.reduce((best,_,i)=>Math.abs(across-x(i))<Math.abs(across-x(best))?i:best,0)
    if(i!==drag.previous){
      drag.previous=i
      onSeek(i,drag.handle)
    }
  }
  svg.addEventListener('pointerdown',e=>{
    if(!x || !e.isPrimary || e.button!==0)return
    e.preventDefault()
    const handle=e.target.closest('[data-handle]')?.dataset.handle
    const i=handle==='A'?a:handle==='B'?b:null
    drag={handle,previous:i,offset:i==null?0:x(i)-e.clientX+svg.getBoundingClientRect().left}
    svg.setPointerCapture(e.pointerId)
    ;(e.target.closest('[role=slider]')||cursor).focus({preventScroll:true})
    seek(e)
  })
  svg.addEventListener('pointermove',e=>{if(drag && svg.hasPointerCapture(e.pointerId))seek(e)})
  svg.addEventListener('lostpointercapture',()=>{drag=null})
  for(const el of [cursor,flagA,flagB]) el.addEventListener('keydown',e=>{
    const i=el===cursor?index:el===flagA?a:b
    const n=({ArrowLeft:i-1,ArrowRight:i+1,ArrowDown:i-1,ArrowUp:i+1,Home:0,End:last})[e.key]
    if(n==null)return
    e.stopPropagation()
    e.preventDefault()
    onSeek(Math.min(last,Math.max(0,n)),el.dataset.handle)
  })
  reduced.addEventListener('change',()=>{if(reduced.matches) for(const a of tracks.getAnimations({subtree:true}))a.finish()})
  const rack=svg.closest('.r-case') || svg.parentElement
  new MutationObserver(paint).observe(rack,{attributes:true,attributeFilter:['class']})
  new ResizeObserver(()=>layout()).observe(svg)
  layout()
  return (i,start,end,aligned=false)=>{
    index=i
    const next=aligned && start!=null && end!=null && start!==end ? [Math.min(start,end),Math.max(start,end)] : null
    const morph=!!next!==!!span && start===a && end===b
    a=start
    b=end
    if(next?.[0]===span?.[0] && next?.[1]===span?.[1]) return paint()
    span=next
    layout(true,morph)
  }
}
`
