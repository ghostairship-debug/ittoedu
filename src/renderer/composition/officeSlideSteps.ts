import { groupSteps, hiddenBefore, type AnimStep } from '@web-ppt/core'
import { framesFor } from '@web-ppt/viewer-core'

/** Keep the original viewer's click groups and keyframes. Only whole-shape
 * fades, appearances and wipes have a complete projection on this single SVG. */
export function slideStepControls(animations: AnimStep[], svg: string): string {
  const groups = groupSteps(animations)
  const ids = new Map<number, number>()
  for (const [, id] of svg.matchAll(/\bdata-el="(\d+)"/g)) ids.set(+id, (ids.get(+id) ?? 0) + 1)
  for (const group of groups) {
    const seen = new Set<number>()
    if (group[0]?.trigger !== 'click') return ''
    for (const step of group) {
      if (ids.get(step.target) !== 1 || seen.has(step.target) || step.mediaCommand || step.paragraphRange
        || !['entrance', 'exit'].includes(step.kind) || !['appear', 'fade', 'wipe'].includes(step.effect)) return ''
      seen.add(step.target)
    }
  }
  if (!groups.length) return ''
  const steps = groups.map(group => {
    let start = 0, end = 0
    return group.map(step => {
      start = (step.trigger === 'afterPrev' ? end : start) + step.delayMs
      end = start + step.durationMs
      const { from, to } = framesFor(step)
      const show = step.kind === 'entrance'
      const easing = step.effect === 'appear' ? (show ? 'step-start' : 'step-end') : 'cubic-bezier(.25,.46,.45,.94)'
      return { id: step.target, show, frames: [from, to], timing: { delay: start, duration: step.durationMs, easing, fill: 'both' } }
    })
  })
  const plan = JSON.stringify({ initial: [...hiddenBefore(groups, 0)], steps }).replace(/</g, '\\u003c')
  return `<style>
    @media screen {
      [data-ppt-shown=true]{visibility:visible!important}
      [data-ppt-shown=false]{visibility:hidden!important}
      #ppt-steps:not([hidden]){position:fixed;right:6px;bottom:6px;display:flex;align-items:center;gap:2px;padding:3px;
        background:#172334ea;border-radius:8px;color:white;font:13px system-ui,sans-serif;box-shadow:0 1px 5px #0003}
      #ppt-steps button{color:inherit;font:inherit;padding:5px 8px;border:0;border-radius:5px;background:none;cursor:pointer}
      #ppt-steps button:enabled:hover,#ppt-steps button:focus-visible{background:#ffffff30}
      #ppt-steps button:disabled{opacity:.5;cursor:default}
      #ppt-steps output{padding:0 4px;font-variant-numeric:tabular-nums}
      #ppt-steps{white-space:nowrap;max-width:calc(100% - 18px);overflow:auto}
    }
    @media screen and (max-width:350px) {
      #ppt-steps:not([hidden]){font-size:12px}
      #ppt-steps button{padding:5px 4px}
    }
    @media print{#ppt-steps{display:none}[data-ppt-shown]{opacity:1!important;clip-path:none!important}}
  </style>
  <nav id="ppt-steps" aria-label="本页动画" hidden>
    <button type="button" title="从头预演，点击下一步触发首组动画">播放步骤</button>
    <button type="button" hidden>上一步</button><output hidden></output>
    <button type="button" hidden>下一步</button><button type="button" hidden>结束</button>
    <button type="button" title="移动播放条" aria-label="移动播放条">↕</button>
  </nav>
  <script>
  (function(){
    const {initial,steps}=${plan};
    const bar=document.getElementById('ppt-steps');
    const [play,back,count,next,stop,move]=bar.children;
    const targets=new Map();
    for(const group of steps) for(const {id} of group)
      targets.set(id,document.querySelector('svg [data-el="'+id+'"]'));
    if([...targets.values()].some(node=>!node||!node.animate))return;
    // Avoid the authored text, including objects that will appear later.
    const corners=['right bottom','right top','left bottom','left top'];
    let corner=0,manual=false;
    function place(){
      if(bar.hidden)return;
      if(!manual){
        const {width:w,height:h}=bar.getBoundingClientRect();
        const text=[...document.querySelectorAll('svg text')].map(node=>node.getBoundingClientRect());
        let best=Infinity;
        for(const [i,side] of corners.entries()){
          const x=side.includes('left')?6:innerWidth-w-6;
          const y=side.includes('top')?6:innerHeight-h-6;
          let area=0;
          for(const r of text)area+=Math.max(0,Math.min(r.right,x+w)-Math.max(r.left,x))*
            Math.max(0,Math.min(r.bottom,y+h)-Math.max(r.top,y));
          if(area<best){best=area;corner=i}
          if(!area)break;
        }
      }
      bar.style.inset='auto';
      for(const side of corners[corner].split(' '))bar.style[side]='6px';
    }
    move.onclick=()=>{manual=true;corner=(corner+1)%4;place()};
    addEventListener('resize',place);
    let position=0, running=[];
    function seek(to,animate){
      for(const effect of running)effect.cancel();
      running=[];
      position=to;
      play.hidden=to>=0;
      back.hidden=count.hidden=next.hidden=stop.hidden=to<0;
      if(to<0){
        for(const node of targets.values())node.removeAttribute('data-ppt-shown');
        place();
        return;
      }
      const hidden=new Set(initial);
      for(let i=0;i<to;i++)for(const {id,show} of steps[i])show?hidden.delete(id):hidden.add(id);
      for(const [id,node] of targets)node.dataset.pptShown=String(!hidden.has(id));
      count.textContent=to+' / '+steps.length;
      back.disabled=to===0;
      next.disabled=to===steps.length;
      place();
      if(!animate||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
      for(const step of steps[to-1]){
        const node=targets.get(step.id);
        node.dataset.pptShown='true';
        const effect=node.animate(step.frames,step.timing);
        effect.onfinish=()=>{
          if(!running.includes(effect))return;
          node.dataset.pptShown=String(step.show);
          effect.cancel();
        };
        running.push(effect);
      }
    }
    play.onclick=()=>seek(0,false);
    back.onclick=()=>seek(position-1,false);
    next.onclick=()=>seek(position+1,true);
    stop.onclick=()=>seek(-1,false);
    // A placement and its standalone controls use exactly the same click groups.
    bar.groups=steps;
    bar.pptStep=async(to,restore)=>{
      if(!Number.isSafeInteger(to)||to<0||to>steps.length)return false;
      bar.hidden=true;
      seek(to,to>0&&!restore);
      const current=running;
      try{await Promise.all(current.map(effect=>effect.finished))}
      catch{return false}
      return current===running;
    };
    bar.release=()=>{if(bar.hidden){bar.hidden=false;seek(-1,false)}};
    bar.hidden=false;
    place();
  })();
  </script>`
}
