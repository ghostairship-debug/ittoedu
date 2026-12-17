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
    }
    @media print{#ppt-steps{display:none}[data-ppt-shown]{opacity:1!important;clip-path:none!important}}
  </style>
  <nav id="ppt-steps" aria-label="本页动画" hidden>
    <button type="button">播放步骤</button>
    <button type="button" hidden>上一步</button><output hidden></output>
    <button type="button" hidden>下一步</button><button type="button" hidden>结束</button>
  </nav>
  <script>
  (function(){
    const {initial,steps}=${plan};
    const bar=document.getElementById('ppt-steps');
    const [play,back,count,next,stop]=bar.children;
    const targets=new Map();
    for(const group of steps) for(const {id} of group)
      targets.set(id,document.querySelector('svg [data-el="'+id+'"]'));
    if([...targets.values()].some(node=>!node||!node.animate))return;
    let position=0, running=[];
    function seek(to,animate){
      for(const effect of running)effect.cancel();
      running=[];
      position=to;
      play.hidden=to>=0;
      back.hidden=count.hidden=next.hidden=stop.hidden=to<0;
      if(to<0){
        for(const node of targets.values())node.removeAttribute('data-ppt-shown');
        return;
      }
      const hidden=new Set(initial);
      for(let i=0;i<to;i++)for(const {id,show} of steps[i])show?hidden.delete(id):hidden.add(id);
      for(const [id,node] of targets)node.dataset.pptShown=String(!hidden.has(id));
      count.textContent=to+' / '+steps.length;
      back.disabled=to===0;
      next.disabled=to===steps.length;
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
    play.onclick=()=>seek(1,true);
    back.onclick=()=>seek(position-1,false);
    next.onclick=()=>seek(position+1,true);
    stop.onclick=()=>seek(-1,false);
    bar.hidden=false;
  })();
  </script>`
}
