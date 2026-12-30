// Runs in the recorder's closure. Sample values still live only in the source
// table. Hidden readings never drive an instrument, the book or the plot.
export const forecastScript = `
const last=ticks.length-1
let masked=rack.hasAttribute('data-forecast') && last>=2
let guesses=null
const limit=()=>masked?last-1:last
function beginForecast(){
  stop()
  masked=true
  guesses=null
  a=b=null;resetJudgment();aligned=false
  read(last-1)
  updateWork()
}
function revealForecast(){
  stop();masked=false
  read(last)
  updateWork()
}
function forecastPanel(){
  const unit=suffix(labels[0])
  const [min,max]=renderPlot.scale() || visibleScale
  const digits=Math.max(...series.flatMap(col=>col.slice(0,last).map(n=>(String(n).split('.')[1]||'').length)))
  const precision=Math.min(1,10**(-digits),10**Math.floor(Math.log10((max-min)||1)))
  if (!guesses)guesses=[null,null]
  append(work,'strong','滑动预测 '+val(last)+' 的读数，试着说说依据。')
  const box=append(work,'div',null,'r-sliders')
  for (const [j,name] of labels.entries()){
    const row=append(box,'label',null,'r-color'+j)
    append(row,'b',pairName(j))
    const out=append(row,'output',guesses[j]==null?'？':fmt(guesses[j])+unit)
    const slider=append(row,'input')
    slider.type='range';slider.min=min;slider.max=max;slider.step=precision;slider.value=guesses[j]??series[j][last-1]
    slider.setAttribute('aria-label',name+' 预测值')
    slider.oninput=slider.onclick=()=>{
      stop()
      guesses[j]=Number(slider.value)
      out.textContent=fmt(guesses[j])+unit
      renderPlot(cursor,a,b,false,true,guesses)
    }
  }
  renderPlot(cursor,a,b,false,true,guesses.some(Number.isFinite)?guesses:null)
  btn(ticket,guided?'揭晓实测':'提交预测并揭晓',revealForecast).className='r-action'
  btn(ticket,'重猜',beginForecast)
}
function forecastReview(){
  const table=append(work,'table',null,'r-compare')
  const head=table.insertRow()
  for(const label of [val(last),'预测','实测','相差'])append(head,'th',label)
  for(const [j,col] of series.entries()){
    const row=table.insertRow(), actual=col[last]
    append(row,'th',labels[j],'r-color'+j)
    append(row,'td',guesses[j]==null?'未猜':fmt(guesses[j]))
    append(row,'th',fmt(actual),'r-num r-color'+j)
    append(row,'td',guesses[j]==null?'—':fmt(Math.abs(diff(guesses[j],actual))))
  }
  btn(ticket,'重猜',beginForecast)
  btn(ticket,'看完整曲线',()=>{guesses=null;read(cursor);updateWork()})
}
`
