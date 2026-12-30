// The plot consumes the same numeric samples as the gauges. Pointer, keys and
// the transport all select an observed row, never an interpolated measurement.
export function plotMarkup(): string {
  return `<svg class="plot-sheet" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="测量记录曲线">
  <defs>
    <linearGradient id="plot-metal" x2="0" y2="1">
      <stop stop-color="#fff3b9"/><stop offset=".32" stop-color="#dfa04d"/>
      <stop offset=".46" stop-color="#fff1b3"/><stop offset=".82" stop-color="#ce934f"/><stop offset="1" stop-color="#965a26"/>
    </linearGradient>
    <linearGradient id="plot-lens">
      <stop stop-color="#126567" stop-opacity=".24"/><stop offset=".1" stop-color="white" stop-opacity=".8"/>
      <stop offset=".29" stop-color="#9ddae1" stop-opacity=".1"/><stop offset=".84" stop-color="#a5cfd0" stop-opacity=".18"/>
      <stop offset=".94" stop-color="white" stop-opacity=".7"/><stop offset="1" stop-color="#124448" stop-opacity=".35"/>
    </linearGradient>
    <linearGradient id="plot-light" x2="0" y2="1">
      <stop stop-color="#edac27" stop-opacity=".25"/><stop offset=".47" stop-color="#f2c852" stop-opacity=".09"/>
      <stop offset="1" stop-color="#edac27" stop-opacity=".19"/>
    </linearGradient>
  </defs>
  <g class="plot-grid" aria-hidden="true"></g>
  <rect class="plot-band" fill="url(#plot-light)" aria-hidden="true"/>
  <g class="plot-probe" aria-hidden="true" pointer-events="none"></g>
  <g class="plot-forecast" aria-hidden="true" pointer-events="none"></g>
  <g class="plot-tracks" aria-hidden="true"></g>
  <g class="plot-window" aria-hidden="true" pointer-events="none"></g>
  <g class="plot-guides" aria-hidden="true" pointer-events="none"></g>
  <g class="plot-cursor" tabindex="0" role="slider" aria-label="读数游标">
    <rect x="-20" y="-11" width="40" height="33" fill="transparent"/>
    <path class="plot-grip" d="M0 -5 7 1H16Q19 1 19 4V12Q19 15 16 15H-16Q-19 15 -19 12V4Q-19 1 -16 1H-7Z" fill="url(#plot-metal)" stroke="#563716" stroke-width="1.3"/>
    <path d="M-17 4H17" stroke="#fff9d3"/>
    <path d="M-11 6V12M-7 6V12M-3 6V12M3 6V12M7 6V12M11 6V12" stroke="#754622" stroke-linecap="round" stroke-width="1.6"/>
    <path d="M-10 6V12M-6 6V12M-2 6V12M4 6V12M8 6V12M12 6V12" stroke="#fff2b3" stroke-linecap="round"/>
    <path d="M-4 1H4L0 -2Z" fill="#322a19"/>
  </g>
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
.plot-sheet .plot-cursor:hover .plot-grip,.plot-sheet .plot-flag:hover .plot-grip{filter:brightness(1.16) drop-shadow(0 2px 2px #68421f66)}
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
function makePlot(ticks,series,axis,onSeek,unitName) {
  const svg = document.querySelector('.instrument-plot .plot-sheet')
  const grid = svg.querySelector('.plot-grid'), tracks = svg.querySelector('.plot-tracks')
  const band = svg.querySelector('.plot-band'), guides = svg.querySelector('.plot-guides')
  const lens = svg.querySelector('.plot-window')
  const probe = svg.querySelector('.plot-probe'), forecast = svg.querySelector('.plot-forecast')
  const [cursor,flagA,flagB] = svg.querySelectorAll('[role=slider]')
  const inks = ['#006d73','#cb482c'], reduced = matchMedia('(prefers-reduced-motion:reduce)')
  const last = ticks.length-1, domain = ticks[last]-ticks[0]
  const fmt = n => String(+n.toPrecision(12)).replace('-', '−')
  let index = 0, a = null, b = null, drag, x, point, top, bottom, firstDraw = true, lastW, lastH
  const clearance = 10
  let span = null, frame, shifting=false, masked=false, shown=last, previousIndex
  let guesses, scale, forecastY, carried, reviewAxis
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
  function layout(force=false, morph=false, reveal=false) {
    const w = svg.clientWidth, h = svg.clientHeight
    if(!force && w === lastW && h === lastH) return
    cancelAnimationFrame(frame)
    shifting=false
    if(!w || !h) { lastW=0; return }
    const previous = point
    lastW = w
    lastH = h
    const size = Math.min(21, Math.max(14, w/34), Math.max(14,h/12))
    const from = span ? span[0] : 0, to = span ? span[1] : shown
    const rows = span ? series.map(col=>col.map(v=>+(v-col[from]).toPrecision(12))) : series
    const values = rows.flatMap(col=>col.slice(from,to+1)).filter(Number.isFinite)
    let min = values.length ? Math.min(...values) : 0
    let max = values.length ? Math.max(...values) : 1
    // The prediction scale must not contain information about the hidden sample.
    if(!span && (masked || guesses)){
      const known=rows.flatMap(col=>col.slice(0,last))
      const lo=Math.min(...known), hi=Math.max(...known)
      const pad=(hi-lo || Math.abs(hi) || 1)/4
      const extra=guesses?.filter(Number.isFinite) ?? []
      min=Math.min(min,lo-pad,...extra)
      max=Math.max(max,hi+pad,...extra)
    }
    const intervals = Math.max(2,Math.floor((h-83)/(size*1.86)))
    const unit = (max-min || Math.abs(min) || 1)/intervals
    const base = 10**Math.floor(Math.log10(unit))
    let step = [1,2,2.5,5,10].find(v => v*base>=unit)*base
    let low = Math.floor(min/step)*step
    let count = Math.max(1,Math.ceil((max-low)/step-1e-11))
    // Removing the prediction ink shouldn't move the measurements. Only
    // refit if an extreme guess squeezed the data or labels no longer fit.
    if(masked)reviewAxis=null
    else if(!span && guesses)reviewAxis={low,step,count}
    else if(!span && reviewAxis && reviewAxis.count<=intervals+1 &&
      (max===min || reviewAxis.step*reviewAxis.count<=(max-min)*3)){
      ;({low,step,count}=reviewAxis)
    }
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
    scale = [low,low+count*step]
    const y = v => bottom-(v-low)/(count*step)*(bottom-top)
    forecastY=y
    const target = (j,i) => y(rows[j][i])
    grid.replaceChildren()
    probe.replaceChildren()
    add(probe,'rect',{x:-8,y:top-6,width:16,height:bottom-top+clearance+7,rx:3,fill:'url(#plot-lens)',stroke:'#345859','stroke-opacity':.44})
    line(probe,'M0 '+(top-4)+'V'+(bottom+clearance),'#183d43',1.3)
    line(probe,'M-7 '+(top-5)+'h14','#fff5cb',1.5)
    svg.style.fontSize=size+'px'
    add(grid,'rect',{x:left,y:top,width:right-left,height:bottom-top,fill:'#fffdf2','fill-opacity':'.33'})
    let mesh=''
    const divisions=(bottom-top)/count>=52 || step===5 ? 5 : 2
    for(let i=1;i<count*divisions;i++){
      if(i%divisions)mesh+='M'+left+' '+(top+(bottom-top)*i/(count*divisions))+'H'+right
    }
    line(grid,mesh,'#5d837a',.8,{'stroke-opacity':.19})
    const rail='M'+(left-11)+' '+(bottom+clearance+7)+'H'+(right+11)
    line(grid,rail,'#524625',4.6,{'stroke-linecap':'round','stroke-opacity':.54})
    line(grid,rail,'#fffae0',1.7)
    labels.forEach((s,i)=>{
      const py=bottom-(bottom-top)*i/count
      line(grid,'M'+(left-5)+' '+py+'H'+right,s==='0'?'#385f59':'#95aba2',s==='0'?1.8:1.05)
      add(grid,'text',{x:left-gutter,y:py+size*.31,'text-anchor':'end','font-size':Math.min(size,(left-edge-gutter)*1.58/s.length)},s)
    })
    // Reserve the end labels before fitting intermediate tick text.
    let occupied = left+width(fmt(ticks[0]))/2
    const endLabel = right-width(fmt(ticks[last]))/2
    ticks.forEach((value,i)=>{
      const px=x(i), word=fmt(value), half=width(word)/2
      line(grid,'M'+px+' '+top+'V'+(bottom+4),'#89a39a',1.1)
      if(i===0 || i===last || (px-half>occupied+size*.7 && px+half<endLabel-size*.7)) {
        add(grid,'text',{x:px,y:bottom+clearance+size*1.18+14,'text-anchor':'middle'},word)
        occupied=px+half
      }
    })
    const foot = Math.max(12,size*.87)
    if(unitName)add(grid,'text',{x:(left+edge-7)/2,y:top-size*.83,'font-size':Math.min(foot,(left-edge+5)/unitName.length),'text-anchor':'middle',fill:'#224946'},unitName)
    add(grid,'text',{x:span?right:(left+right)/2,y:h-5,'font-size':foot,'text-anchor':span?'end':'middle',fill:'#4f655c'},axis)
    line(grid,'M'+left+' '+top+'V'+bottom+'H'+right,'#3e615a',1.8)
    if(span) {
      line(grid,'M'+(left-8)+' '+y(0)+'H'+right,'#153f48',2.5)
      add(grid,'text',{x:edge+4,y:h-5,'font-size':foot,fill:'#873915'},'相对起点的变化量')
    }
    // Interpolate just the selected marks. Outside the interval the new
    // scale has no meaning, and unselected readings remain available by scrubbing.
    const draw = (at,lo,hi) => {
      point=(j,i)=>i<lo || i>hi ? NaN : at(j,i)
      tracks.replaceChildren()
      const marks=document.createDocumentFragment()
      const wide=w>450
      rows.forEach((col,j)=>{
        const color=inks[j%2]
        let d=''
        for(let i=lo;i<=hi;i++){
          if(Number.isFinite(col[i])) d += (i>lo && Number.isFinite(col[i-1])?'L':'M')+x(i)+' '+at(j,i)
        }
        const stroke = line(tracks,d,color,wide?4.4:3.1,{'stroke-linecap':'round','stroke-linejoin':'round'})
        if(j)stroke.style.filter='drop-shadow(0 1.5px 0 #fff9e5) drop-shadow(0 -1.5px 0 #fff9e5)'
        if((firstDraw || reveal) && !reduced.matches && d) {
          const len=stroke.getTotalLength()
          const tail=reveal ? Math.hypot(x(last)-x(last-1),at(j,last)-at(j,last-1)) : len
          if(len>0) stroke.animate({strokeDasharray:[len,len],strokeDashoffset:[tail,0]}, {duration:reveal?470:720,easing:'ease-out'})
        }
        for(let i=lo;i<=hi;i++){
          if(!Number.isFinite(col[i])) continue
          const px=x(i), py=at(j,i)
          // Preserve both marks at coincident measurements. The coloured
          // diamond nests inside the ring without shifting either sample.
          const together=Math.abs(at(0,i)-at(1,i))<3
          const radius=wide?7:5.5
          const half=together?radius*.8:radius
          const common = {fill:'#fffdf0',stroke:color,'stroke-width':wide?3.2:2.6}
          const dot = j ? add(marks,'path',{...common,fill:together?color:common.fill,
            'stroke-width':together?1.5:common['stroke-width'],
            d:'M'+px+' '+(py-half)+'l'+half+' '+half+' -'+half+' '+half+' -'+half+' -'+half+'Z'})
            : add(marks,'circle',{...common,cx:px,cy:py,r:together?radius+3:radius})
          if ((firstDraw || reveal&&i===last) && !reduced.matches) dot.animate({opacity:[0,1]},{duration:190,delay:reveal?380:480*(px-left)/(right-left),fill:'backwards'})
        }
      })
      tracks.append(marks)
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
    if(el!==cursor)el.replaceChildren()
    el.style.display=i==null?'none':''
    el.removeAttribute('aria-valuetext')
    if(i==null) return
    el.setAttribute('aria-valuemin',ticks[0])
    el.setAttribute('aria-valuemax',ticks[last])
    el.setAttribute('aria-valuenow',ticks[i])
    const readings=i>shown?'，尚未揭晓':svg.closest('.r-covered') ? '' : '，原始读数 '+series.map(col=>Number.isFinite(col[i])?fmt(col[i]):'无读数').join('，')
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
    add(grip,'path',{class:'plot-grip',d:'M-11 -28H11Q15 -28 15 -24V-9Q15 -6 11 -6H6L'+(px-center)+' 0L-6 -6H-11Q-15 -6 -15 -9V-24Q-15 -28 -11 -28Z',fill:tone,stroke:'#4d4432','stroke-width':1})
    line(grip,'M-12 -25H12M-13 -23V-10M13 -23V-10','url(#plot-metal)',1.1)
    line(grip,'M-11 -8H11','#1c1710',1,{'stroke-opacity':.5})
    add(grip,'text',{x:0,y:-11,'text-anchor':'middle','font-size':15,fill:'#fff8e6'},isA?'A':'B')
  }
  // Fit the figures into open paper beside the pen. Test the actual slope under
  // each candidate, rather than assuming equally spaced samples or parallel lines.
  function readouts(px,at,used){
    if(at>shown || span || shifting || svg.closest('.r-covered'))return
    const room=Math.max(px-x(0),x(last)-px)-12
    const longest=Math.max(...series.map(col=>fmt(col[at]).length))
    const result=guesses && at===last
    const size=Math.min(at!==index?20:result?21:26,Math.max(16,svg.clientWidth/28),room/(longest*.59)), pad=size*.54

    series.forEach((col,j)=>{
      const py=point(j,at)
      if(!Number.isFinite(py))return
      const word=fmt(col[at]), width=word.length*size*.59
      const other=series[1-j]
      const near=at===shown?Math.max(0,at-1):at+1
      const above=other && (col[at]-other[at] || col[near]-other[near])>0
      let best
      for(const side of [1,-1]){
        const cx=px+side*((result?24:18)+width/2), l=cx-width/2-3, r=cx+width/2+3
        if(l<x(0)-9 || r>x(last)+9)continue
        const blocked=[]
        for(let i=1;i<=(guesses?last:shown);i++){
          const p=x(i-1),q=x(i)
          if(p>r || q<l || p===q)continue
          const reserve=(y0,y1)=>{
            const heightAt=v=>y0+(y1-y0)*(v-p)/(q-p)
            const u=heightAt(Math.max(l,p)),v=heightAt(Math.min(r,q))
            blocked.push([Math.min(u,v)-4,Math.max(u,v)+4])
          }
          series.forEach((_,s)=>{
            const y0=point(s,i-1)
            if(i<=shown)reserve(y0,point(s,i))
            if(i===last && Number.isFinite(guesses?.[s]))reserve(y0,forecastY(guesses[s]))
          })
        }
        const flagHere=[a,b].some(i=>i!=null && i!==at && x(i)>l-17 && x(i)<r+17)
        for(let offset=0;offset<9;offset++){
          const cy=py+Math.ceil(offset/2)*(offset%2?-1:1)*size*.56
          if(cy-pad<(flagHere?top:4) || cy+pad>bottom+8)continue
          if(used.some(p=>Math.abs(cx-p.cx)<(width+p.width)/2+7 && Math.abs(p.cy-cy)<pad*2+2))continue
          const cost=Math.abs(cy-py)+((cy<py)!==above?size:0)+blocked.filter(([u,v])=>cy+pad>u && cy-pad<v).length*(result?size:100)
          if(!best || cost<best.cost)best={cx,cy,cost,width}
        }
      }
      if(!best || (at!==index && best.cost>=95))return
      used.push(best)
      if(result){
        const d='M'+px+' '+py+'L'+(px-15)+' '+best.cy+'h-6'
        line(guides,d,'#fff9e5',4.5)
        line(guides,d,inks[j],1.5)
      }
      add(guides,'text',{class:'plot-value',x:best.cx,y:best.cy+size*.32,'font-size':size,'text-anchor':'middle',fill:inks[j%2],'aria-hidden':'true'},word)
    })
  }
  function predict(){
    forecast.replaceChildren()
    if(span || shifting)return
    const px=x(last), mid=(top+bottom)/2
    if(!guesses){
      if(masked){
        add(forecast,'circle',{cx:px,cy:mid,r:14,fill:'#fff7d8',stroke:'#886131','stroke-width':2,'stroke-dasharray':'4 3'})
        add(forecast,'text',{x:px,y:mid+7,'font-size':22,'text-anchor':'middle',fill:'#734420'},'?')
      }
      return
    }
    guesses.forEach((guess,j)=>{
      if(!Number.isFinite(guess))return
      const py=Math.min(bottom,Math.max(top,forecastY(guess))), color=inks[j]
      const from=point(j,last-1)
      if(!Number.isFinite(from))return
      line(forecast,'M'+x(last-1)+' '+from+'L'+px+' '+py,color,2.7,{'stroke-dasharray':'6 6','stroke-opacity':.68,'stroke-linecap':'round'})
      add(forecast,'circle',{cx:px,cy:py,r:8+j*2,fill:'none',stroke:color,'stroke-width':2,'stroke-dasharray':'4 3','stroke-opacity':.74})
    })
  }
  function carriage(px){
    probe.setAttribute('transform','translate('+px+' 0)')
    cursor.setAttribute('transform','translate('+px+' '+(bottom+clearance-1)+')')
  }
  function paint(){
    if(!x)return
    const both=a!=null && b!=null && a!==b
    const lo=both?Math.min(x(a),x(b)):0, hi=both?Math.max(x(a),x(b)):0
    band.setAttribute('x',lo)
    band.setAttribute('y',top)
    band.setAttribute('width',hi-lo)
    band.setAttribute('height',bottom-top)
    lens.replaceChildren()
    if(both){
      if(!span)for(const [start,end] of [[x(0)-12,lo-12],[hi+12,x(last)+12]]){
        if(end>start)add(lens,'rect',{x:start,y:top-7,width:end-start,height:bottom-top+14,fill:'#f7f0da','fill-opacity':.56})
      }
      const edge=top-clearance-14
      add(lens,'rect',{x:lo,y:edge-5,width:hi-lo,height:7,rx:1,fill:'url(#plot-metal)',stroke:'#875e31','stroke-width':.8})
      for(let i=Math.min(a,b)+1;i<Math.max(a,b);i++){
        line(lens,'M'+x(i)+' '+(edge-5)+'v7','#764319',1.5)
      }
    }
    predict()
    locate(cursor,index)
    const px=x(index)
    // Guides and labels sit outside the draggable thumb's hit box.
    guides.replaceChildren()
    carriage(carried??px)
    const snap=previousIndex!=null && previousIndex!==index && !reduced.matches
    series.forEach((col,j)=>{
      const py=point(j,index), color=inks[j%2]
      if(!Number.isFinite(py))return
      if(snap && !shifting){
        const mark=add(guides,'circle',{cx:px,cy:py,r:6,stroke:color,fill:'none','stroke-width':2.5})
        mark.animate([{r:'6px',opacity:.8},{r:'21px',opacity:0}],{duration:300,easing:'ease-out',fill:'forwards'}).onfinish=()=>mark.remove()
      }
      const shared=Math.abs(point(0,index)-point(1,index))<3
      if((!guesses || index!==last) && (!shared || !j))add(guides,'circle',{cx:px,cy:py,r:shared?15:12,stroke:color,fill:'none','stroke-width':1.9})
      if(!shared)add(guides,'circle',{cx:px,cy:py,r:3,fill:color})
    })
    previousIndex=index
    const placed=[]
    readouts(px,index,placed)
    // Add an overview only where the sampled points are far enough apart.
    // A covered dial still hides all printed values for graph-reading practice.
    if(!span && !shifting && svg.clientWidth>=560 && !svg.closest('.r-covered')){
      for(let i=0;i<=shown;i++){
        if(i===index || (both && (i<Math.min(a,b) || i>Math.max(a,b))))continue
        const space=Math.min(i?x(i)-x(i-1):Infinity,i<last?x(i+1)-x(i):Infinity)
        if(space>=88)readouts(x(i),i,placed)
      }
    }
    flag(flagA,a,true)
    flag(flagB,b,false)
  }
  function seek(e){
    const across=e.clientX-svg.getBoundingClientRect().left+drag.offset
    const i=ticks.reduce((best,_,i)=>Math.abs(across-x(i))<Math.abs(across-x(best))?i:best,0)
    if(!drag.handle){
      carried=Math.max(x(0),Math.min(x(last),across))
      carriage(carried)
    }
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
  svg.addEventListener('lostpointercapture',()=>{drag=null;carried=null;carriage(x(index))})
  for(const el of [cursor,flagA,flagB]) el.addEventListener('keydown',e=>{
    const i=el===cursor?index:el===flagA?a:b
    const n=({ArrowLeft:i-1,ArrowRight:i+1,ArrowDown:i-1,ArrowUp:i+1,Home:0,End:last})[e.key]
    if(n==null)return
    e.stopPropagation()
    e.preventDefault()
    onSeek(Math.min(last,Math.max(0,n)),el.dataset.handle)
  })
  reduced.addEventListener('change',()=>{if(reduced.matches) for(const a of svg.getAnimations({subtree:true}))a.finish()})
  const rack=svg.closest('.r-case') || svg.parentElement
  new MutationObserver(paint).observe(rack,{attributes:true,attributeFilter:['class']})
  new ResizeObserver(()=>layout()).observe(svg)
  layout()
  function renderPlot(i,start,end,aligned=false,mask=false,prediction=null){
    index=i
    const next=aligned && !mask && start!=null && end!=null && start!==end ? [Math.min(start,end),Math.max(start,end)] : null
    const morph=masked===mask && !!next!==!!span && start===a && end===b
    const changed=masked!==mask
    const refit=(!mask && !!prediction!==!!guesses) ||
      (prediction && !next && scale && prediction.some(n=>n<scale[0] || n>scale[1]))
    masked=mask
    shown=masked?last-1:last
    guesses=prediction
    a=start
    b=end
    if(!changed && !refit && next?.[0]===span?.[0] && next?.[1]===span?.[1]) return paint()
    span=next
    layout(true,morph,changed && !masked && !next)
  }
  renderPlot.scale=()=>scale
  return renderPlot
}
`
