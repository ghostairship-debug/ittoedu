// Extracted by the author from 听见形状 r17, then separated from the acoustics scenario.
// Two numeric series share one strictly increasing x domain. No audio, network or timers.
export function createTraceInspector(host, initial) {
 const doc=host.ownerDocument, win=doc.defaultView, ns='http://www.w3.org/2000/svg';
 const uid='trace-'+Math.random().toString(36).slice(2); let cfg,position=0,dead=false;
 host.classList.add('trace-probe');
 host.innerHTML='<svg role="img"></svg><div class="probe-readings"><div><span data-label="a"></span><output data-val="a"></output></div><div><span data-label="b"></span><output data-val="b"></output></div><div><span>差值 A − B</span><output data-val="d"></output></div></div><label for="'+uid+'"></label><input id="'+uid+'" type="range"><p class="hint" data-note></p>';
 const svg=host.querySelector('svg'), range=host.querySelector('input'), label=host.querySelector('label');
 const q=selector=>host.querySelector(selector);
 function node(tag,attrs,text) {
  const e=doc.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attrs||{}))e.setAttribute(key,String(value));
  if(text!=null)e.textContent=text; svg.append(e); return e;
 }
 function at(values,x) {
  let i=0;while(i<cfg.x.length-2&&cfg.x[i+1]<x)i++;
  const ratio=Math.max(0,Math.min(1,(x-cfg.x[i])/(cfg.x[i+1]-cfg.x[i])));
  return values[i]+ratio*(values[i+1]-values[i]);
 }
 function fmt(value) {const p=cfg.precision??1,n=Number(value.toFixed(p));return (Object.is(n,-0)?0:n).toFixed(p)}
 function render() {
  if(dead)return;
  range.value=String(position);position=Number(range.value);
  const t=cfg.theme||{},ink=t.ink||'#203b42',muted=t.muted||'#66746d',grid=t.grid||'#d6dbd2';
  const w=Math.max(220,host.clientWidth),h=Math.max(190,svg.getBoundingClientRect().height||250),L=46,R=18,T=26,B=37;
  const all=cfg.series.flatMap(s=>s.values),lo=cfg.yDomain?.[0]??Math.min(...all),high=cfg.yDomain?.[1]??Math.max(...all),hi=high===lo?lo+1:high;
  const X=x=>L+(x-cfg.x[0])/(cfg.x.at(-1)-cfg.x[0])*(w-L-R),Y=y=>T+(hi-y)/(hi-lo)*(h-T-B);
  svg.replaceChildren();svg.setAttribute('viewBox','0 0 '+w+' '+h);
  svg.setAttribute('aria-label',cfg.description||cfg.title||'同轴双曲线与读数');svg.setAttribute('preserveAspectRatio','none');
  for(let i=0;i<=4;i++) {const y=lo+(hi-lo)*i/4;node('line',{x1:L,y1:Y(y),x2:w-R,y2:Y(y),stroke:grid,'stroke-width':1});node('text',{x:L-9,y:Y(y)+4,fill:muted,'font-size':11,'text-anchor':'end'},fmt(y))}
  for(let i=0;i<=4;i++) {const x=cfg.x[0]+(cfg.x.at(-1)-cfg.x[0])*i/4;node('text',{x:X(x),y:h-11,fill:muted,'font-size':11,'text-anchor':'middle'},fmt(x))}
  node('text',{x:L,y:13,fill:muted,'font-size':11},cfg.yLabel||'');node('text',{x:w-R,y:13,fill:muted,'font-size':11,'text-anchor':'end'},cfg.xUnit||'');
  cfg.series.forEach((s,i)=>node('path',{d:s.values.map((v,j)=>(j?'L':'M')+X(cfg.x[j]).toFixed(2)+','+Y(v).toFixed(2)).join(' '),fill:'none',stroke:s.color||ink,'stroke-width':2.6,'stroke-dasharray':i?'8 4':'none','vector-effect':'non-scaling-stroke'}));
  node('line',{x1:X(position),x2:X(position),y1:T,y2:h-B,stroke:ink,'stroke-width':1,'stroke-dasharray':'3 4'});
  const values=cfg.series.map(s=>at(s.values,position));
  values.forEach((v,i)=>node('circle',{cx:X(position),cy:Y(v),r:5,fill:cfg.series[i].color||ink,stroke:t.paper||'#f6f1e7','stroke-width':2}));
  ['a','b'].forEach((key,i)=>{q('[data-label='+key+']').textContent=cfg.series[i].label;q('[data-val='+key+']').textContent=fmt(values[i])+(cfg.yUnit?' '+cfg.yUnit:'');q('[data-val='+key+']').style.color=cfg.series[i].color||ink});
  const diff=values[0]-values[1];q('[data-val=d]').textContent=(Number(fmt(diff))>0?'+':'')+fmt(diff)+(cfg.yUnit?' '+cfg.yUnit:'');
  label.textContent=(cfg.probeLabel||'移动读数游标')+' · '+fmt(position)+' '+(cfg.xUnit||'');
  range.value=String(position);host.dataset.probeValue=String(position);host.dataset.valueA=String(values[0]);host.dataset.valueB=String(values[1]);
 }
 function setData(next) {
  if(!Array.isArray(next.x)||next.x.length<2||next.x.length>2000||!Array.isArray(next.series)||next.series.length!==2||
   Array.from(next.x).some((v,i)=>!Number.isFinite(v)||(i&&v<=next.x[i-1]))||
   Array.from(next.series).some(s=>!Array.isArray(s?.values)||s.values.length!==next.x.length||Array.from(s.values).some(v=>!Number.isFinite(v))))throw Error('需要2—2000个递增x和两组等长有限数值');
  if(next.yDomain&&(!Array.isArray(next.yDomain)||next.yDomain.length!==2||Array.from(next.yDomain).some(v=>!Number.isFinite(v))||next.yDomain[1]<=next.yDomain[0]))throw Error('yDomain必须为递增的两个有限数');
  if(next.precision!==undefined&&(!Number.isInteger(next.precision)||next.precision<0||next.precision>4))throw Error('precision应为0—4');
  if(next.step!==undefined&&(!Number.isFinite(next.step)||next.step<=0))throw Error('step必须大于0');
  if(next.initialProbe!==undefined&&!Number.isFinite(next.initialProbe))throw Error('initialProbe必须是有限数');
  cfg=structuredClone(next);range.min=String(cfg.x[0]);range.max=String(cfg.x.at(-1));range.step=String(cfg.step??(cfg.x.at(-1)-cfg.x[0])/200);
  position=Math.max(cfg.x[0],Math.min(cfg.x.at(-1),cfg.initialProbe??position));
  q('[data-note]').textContent=cfg.note||'游标在相邻采样点之间做线性插值。';render();
 }
 function onInput(){position=Number(range.value);render()}
 range.addEventListener('input',onInput);setData(initial);const ro=new win.ResizeObserver(render);ro.observe(host);
 return {setData,setProbe(x){if(!Number.isFinite(x))throw Error('游标必须是有限数');position=Math.max(cfg.x[0],Math.min(cfg.x.at(-1),x));render()},
  getState(){return{x:position,values:cfg.series.map(s=>at(s.values,position))}},
  dispose(){if(dead)return;dead=true;ro.disconnect();range.removeEventListener('input',onInput);host.replaceChildren()}};
}
