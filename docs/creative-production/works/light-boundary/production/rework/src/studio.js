const studio = document.querySelector('#studio');
const board = document.querySelector('#board');
const ctx = board.getContext('2d');
const get = name => document.getElementById(name);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const score = makeOpticalScore();

const ui = Object.fromEntries(['aim','source','wet','mirror','place-film','upper','lower','split','commit','commit-text',
  'trial','review','adjust','replay-print','complete-stack','clear','sound','prints','guide','feedback','title','prompt',
  'paper-lift','motion-label','controls','wet-choices','wet-cover','wet-miss','align-help','compare-first'].map(id => [id,get(id)]));
const halfLiquid = opticalLiquid.width / 2;
const filmHome = { x:1424, y:747 };
const fasten = ['干态','加液','分光'];
const pigments = ['cyan','amber','violet'];
const lead = [
  ['光可以转弯。','把蓝点往右拖，让光留在玻璃里。'],
  ['给光一个落点。','绕过挡片，把右侧蓝线的末端移进底片。'],
  ['同一束光，再试一次。','角度不动。盖住上次反射点，看看右边还亮不亮。'],
  ['把另一束送去哪里？','点上方或下方放副片。分出的光要照到你选的那一侧。'],
  ['你留下的光。','点击或拖入下方的底片，比较两次曝光。'],
];
const fresh = () => ({ stage:0, angle:-58, y:443, wetSide:null, wetX:0, wetMin:0, wetMax:0, placing:false,
  orientation:null, tilt:splitterDesign.startAngle, exposures:[], stack:[], split:.55,
  shot:null, hits:[], contacts:[], replay:null, printReplay:null, development:null, note:null });

let state = fresh();
let gesture = null;
let time = 0;
let frame = performance.now();
let visible = true;
let navAvailable = false;
let sound = false;
let lastPreview = null;

function say(node,value) {
  if (node.textContent !== value) node.textContent = value;
}
function show(node,yes) {
  if (node.hidden === Boolean(yes)) node.hidden = !yes;
}
function pin(node,x,y) {
  const left = x.toFixed(2) + 'px', top = y.toFixed(2) + 'px';
  if (node.style.left !== left) node.style.left = left;
  if (node.style.top !== top) node.style.top = top;
}
function range(node,value,min,max) {
  node.setAttribute('aria-valuemin',String(min));
  node.setAttribute('aria-valuemax',String(max));
  node.setAttribute('aria-valuenow',String(Math.round(value)));
}
function point(event) {
  const r = board.getBoundingClientRect();
  return { x:(event.clientX-r.left)*1600/r.width, y:(event.clientY-r.top)*900/r.height };
}
function resize() {
  const scale = Math.min(innerWidth / bench.width, innerHeight / bench.height);
  studio.style.setProperty('--scale',String(scale));
  const dpi = clamp(scale*devicePixelRatio,.7,1.5);
  board.width = Math.round(1600*dpi);
  board.height = Math.round(900*dpi);
  ctx.setTransform(board.width/1600,0,0,board.height/900,0,0);
}

function wetAt(center=state.wetX) {
  return state.wetSide ? { side:state.wetSide, left:center-halfLiquid, right:center+halfLiquid, depth:opticalLiquid.depth } : null;
}
function wetEdge() {
  return state.wetSide === 'top' ? glass.y : glass.y + glass.h;
}
function solve(at=state.wetX) {
  const bath = wetAt(at);
  const trace = traceOptics(state.angle,state.y,state.stage,bath);
  const split = state.stage === 3 && state.orientation ? traceSplitter(trace,state.tilt,state.orientation) : null;
  const rays = split ? [...trace.rays.filter(ray => ray.kind !== 'output'),...split.rays] : trace.rays;
  return { bath,trace,split,rays,ready:split ? split.both : trace.ready };
}
const editable = () => !state.shot && !state.replay && state.stage < 4;
const reflected = trace => trace.first?.type==='tir' && trace.first.angle>trace.first.critical+.3;

function enter(number, focus=true) {
  state.stage = number;
  state.note = null;
  state.hits = [];
  state.contacts = [];
  say(ui.title,lead[number][0]);
  say(ui.prompt,lead[number][1]);
  studio.dataset.stage = String(number);
  studio.dataset.exposures = String(state.exposures.length);
  if (number === 2) placeWetPiece();
  if (number === 3) {
    state.orientation = null;
    say(ui.adjust,'换副片位置');
  }
  if (number === 4) {
    state.development = time;
    score.develop();
  }
  if (focus && document.activeElement?.matches('button')) {
    const next = number < 2 ? ui.aim : number === 2 ? ui.wet : number === 3 ? ui.place-film : ui.title;
    if (next === ui.title) next.tabIndex = -1;
    requestAnimationFrame(() => next.focus({preventScroll:true}));
  }
}

function placeWetPiece() {
  const committed = state.exposures[0];
  const hit = committed.bounce;
  const low = glass.x + halfLiquid + 18, high = glass.x + glass.w - halfLiquid - 18;
  state.wetSide = hit.side;
  state.wetMin = Math.max(low,hit.x-325);
  state.wetMax = Math.min(high,hit.x+325);
  state.wetX = offsetWetCenter();
  state.angle = committed.angle;
  state.y = committed.y;
  state.placing = true;
}
function offsetWetCenter() {
  const x=state.exposures[0].bounce.x;
  return x-state.wetMin>=state.wetMax-x ? state.wetMin : state.wetMax;
}
function wetCoversReflection() {
  return Math.abs(state.wetX-state.exposures[0].bounce.x)<=halfLiquid;
}
function placeFilm(orientation) {
  if (!editable() || state.stage !== 3) return;
  state.orientation = orientation;
  state.note = null;
  say(ui.prompt,'先让直行光照到 A，再拖小圆环，把反射光送到 B。');
  const light = traceOptics(state.angle,state.y,state.stage,wetAt());
  const defaultTilt = splitterDesign.startAngle;
  state.tilt = traceSplitter(light,defaultTilt,orientation).both
    ? [-25,-48,-14,-60].find(a => {
      const s = traceSplitter(light,a,orientation);
      return s.intercepted && !s.both;
    }) ?? -19 : defaultTilt;
  if (document.activeElement?.matches('button')) requestAnimationFrame(() => ui.mirror.focus({preventScroll:true}));
}
function alignDirectBeam() {
  if (!editable()||state.stage!==3||!state.orientation) return;
  const upper=state.orientation===1;
  const starts=state.wetSide==='top'
    ? (upper ? [16,498,-52] : [17,472,-35])
    : (upper ? [-17,414,-35] : [-16,388,-52]);
  const [angle,y,optimal]=starts;
  const trace=traceOptics(angle,y,3,wetAt());
  const setup=[-14,14,-9,9,-6,6].map(n=>optimal+n).find(tilt=>{
    const split=traceSplitter(trace,tilt,state.orientation);
    return split.intercepted&&split.sensors.a.hit&&!split.sensors.b.hit;
  });
  if (setup===undefined) return;
  state.angle=angle;
  state.y=y;
  state.tilt=setup;
  state.note='直行光已照到 A。拖圆环转动半透片，把另一束送进 B。';
  ui.mirror.focus({preventScroll:true});
}
function moveWet(x) {
  const before = state.wetX;
  state.wetX = clamp(x,state.wetMin,state.wetMax);
  state.note = null;
  const at = state.exposures[0].bounce.x;
  const covered = x => Math.abs(x-at)<=halfLiquid;
  if (!covered(before) && covered(state.wetX)) {
    const bound = at + (before < at ? -halfLiquid : halfLiquid);
    const sign = Math.sign(state.wetX-before);
    lastPreview = { from:clamp(bound-sign*38,state.wetMin,state.wetMax),
      to:clamp(bound+sign*48,state.wetMin,state.wetMax), x:at, y:wetEdge() };
    score.flood();
  }
}
function adjust(tool,pointer,drag) {
  if (tool === 'sample' || tool === 'placeFilm') {
    if (tool === 'sample' && drag.moved) {
      const lift = ui['paper-lift'];
      const lc = lift.getContext('2d');
      lc.clearRect(0,0,152,67);
      drawStudioContact(lc,state.exposures[drag.index],{x:1,y:2,w:148,h:63});
      pin(lift,pointer.x,pointer.y);
      show(lift,true);
    }
    if (tool === 'placeFilm' && drag.moved) pin(ui['place-film'],pointer.x,pointer.y);
    return;
  }
  state.note = null;
  switch (tool) {
    case 'aim':
      state.angle = clamp(toDegrees(Math.atan2(pointer.y-state.y,Math.max(22,pointer.x-bench.sourceX))),-68,68);
      break;
    case 'source': state.y = clamp(pointer.y,384,502); break;
    case 'wet': moveWet(pointer.x); break;
    case 'mirror': state.tilt = splitterAngle(pointer.x,pointer.y,state.orientation); break;
    case 'split': state.split = clamp((pointer.x-studioPrintBounds.x)/studioPrintBounds.w,.02,.98); break;
  }
}

function start(event,tool,index) {
  if (gesture || (event.pointerType==='mouse' && event.button!==0)) return;
  if (tool === 'split' || tool === 'sample') {
    if (state.stage!==4 || !developmentComplete()) return;
  } else if (!editable()) return;
  const origin = point(event);
  const target = event.currentTarget;
  gesture = { id:event.pointerId, tool,target,origin,index,moved:false };
  target.setPointerCapture(event.pointerId);
  if (target !== board) target.focus({preventScroll:true});
  if (target === board) adjust(tool,origin,gesture);
  event.preventDefault();
}
function update(event) {
  if (gesture?.id!==event.pointerId) return;
  const pointer = point(event);
  if (Math.hypot(pointer.x-gesture.origin.x,pointer.y-gesture.origin.y)>6) gesture.moved = true;
  adjust(gesture.tool,pointer,gesture);
}
function finish(event) {
  if (gesture?.id!==event.pointerId) return;
  const movement = gesture;
  const pointer = point(event);
  gesture = null;
  show(ui['paper-lift'],false);
  if (event.type==='pointercancel') return;
  switch (movement.tool) {
    case 'placeFilm': {
      if (!movement.moved) {
        ui.upper.focus({preventScroll:true});
        break;
      }
      for (const side of [1,-1]) {
        const target = splitterSensorTargets(side).b;
        if (Math.hypot(pointer.x-target.x,pointer.y-target.y)<104) {
          placeFilm(side);
          break;
        }
      }
      break;
    }
    case 'sample': {
      const g = studioPrintBounds;
      if (!movement.moved || (pointer.x>=g.x && pointer.x<=g.x+g.w && pointer.y>=g.y && pointer.y<=g.y+g.h)) {
        choosePrint(movement.index);
      }
      break;
    }
  }
}
for (const [id,tool] of [['aim','aim'],['source','source'],['wet','wet'],['mirror','mirror'],['place-film','placeFilm'],['split','split']]) {
  ui[id].addEventListener('pointerdown',e=>start(e,tool));
}
studio.addEventListener('pointermove',update);
studio.addEventListener('pointerup',finish);
studio.addEventListener('pointercancel',finish);
board.addEventListener('pointerdown',event=>{
  const p=point(event);
  if (state.placing || state.stage===3&&!state.orientation || p.x<250 || p.x>1110 || p.y<239 || p.y>651) return;
  start(event,'aim');
});
studio.addEventListener('keydown',event=>{
  const tool=event.target.dataset.tool;
  if (!tool || event.altKey || event.ctrlKey || event.metaKey) return;
  const directions={ArrowLeft:-1,ArrowRight:1,ArrowDown:-1,ArrowUp:1};
  const direction=directions[event.key];
  if (direction===undefined) {
    if (tool==='placeFilm' && (event.key==='Enter'||event.key===' ')) {
      event.preventDefault();
      ui.upper.focus({preventScroll:true});
    }
    return;
  }
  if (tool!=='split' && !editable()) return;
  event.preventDefault();
  state.note=null;
  const step=event.shiftKey?.25:1;
  switch (tool) {
    case 'aim': state.angle=clamp(state.angle+direction*step,-68,68); break;
    case 'source': state.y=clamp(state.y-direction*step*4,384,502); break;
    case 'wet': moveWet(state.wetX+direction*(event.shiftKey?3:13)); break;
    case 'placeFilm': placeFilm(direction>0?1:-1); break;
    case 'mirror': state.tilt=splitterTilt(state.tilt+direction*step); break;
    case 'split': state.split=clamp(state.split+direction*.045,.02,.98); break;
  }
});

ui.upper.addEventListener('click',()=>placeFilm(1));
ui.lower.addEventListener('click',()=>placeFilm(-1));
ui['wet-cover'].addEventListener('click',()=>{
  if (state.placing&&editable()) moveWet(state.exposures[0].bounce.x);
});
ui['wet-miss'].addEventListener('click',()=>{
  if (state.placing&&editable()) moveWet(offsetWetCenter());
});
ui['align-help'].addEventListener('click',alignDirectBeam);
ui.sound.addEventListener('click',async()=>{
  sound=await score.setEnabled(!sound);
  ui.sound.setAttribute('aria-pressed',String(sound));
  say(ui.sound,sound?'关闭声音':'开启声音');
});
ui.adjust.addEventListener('click',()=>{
  if (!editable()) return;
  if (state.stage===2 && state.placing) { playWetDetail();return; }
  if (state.stage===2) {
    state.placing=true;
    state.note=null;
    state.angle=state.exposures[0].angle;
    state.y=state.exposures[0].y;
    say(ui.prompt,lead[2][1]);
    requestAnimationFrame(()=>ui.wet.focus({preventScroll:true}));
  }
  if (state.stage===3) {
    state.orientation=null;
    state.note=null;
    say(ui.prompt,lead[3][1]);
  }
});
ui.trial.addEventListener('click',()=>shoot(false));
ui.commit.addEventListener('click',()=>{
  if (!editable()) return;
  if (state.stage===0) {
    if (reflected(solve().trace)) enter(1);
  } else if (state.stage===2&&state.placing) {
    state.placing=false;
    state.note=null;
    say(ui.prompt,'位置已固定。重新把光送到右边，留下加液后的路线。');
    requestAnimationFrame(()=>ui.aim.focus({preventScroll:true}));
  } else if (state.stage===3&&state.exposures.length===3) enter(4);
  else shoot(true);
});
ui.clear.addEventListener('click',()=>{
  state=fresh();
  lastPreview=null;
  ui.prints.replaceChildren();
  enter(0);
});
ui['complete-stack'].addEventListener('click',()=>{
  state.stack=[];
  state.printReplay=null;
  refreshSelection();
});
ui['compare-first'].addEventListener('click',()=>{
  if (!developmentComplete()) return;
  state.stack=[0,1];
  state.split=.55;
  state.printReplay=null;
  refreshSelection();
  requestAnimationFrame(()=>ui.split.focus({preventScroll:true}));
});
ui['replay-print'].addEventListener('click',()=>{
  const index=state.stack.at(-1);
  if (index===undefined) return;
  state.printReplay={ index, started:time };
});
window.courseNavigationReady?.then(nav=>{
  nav.bindControl(ui.review,{type:'step.next'});
  navAvailable=true;
}).catch(()=>{});

function playWetDetail() {
  if (!lastPreview||reduced.matches||!editable()) return;
  state.replay={ ...lastPreview, started:time };
}
function shoot(record) {
  if (!editable()||state.stage===0||state.placing||state.stage===3&&!state.orientation||state.exposures.length===state.stage) return;
  const optical=solve();
  if (record&&!optical.ready) return;
  const flow=followTrack(optical.trace,optical.split);
  if (!flow.length) return;
  state.note=null;
  state.hits=[];
  state.contacts=[];
  state.shot={ ...flow,optical,started:time,
    pace:reduced.matches?flow.length/.18:clamp(flow.length/1.42,810,1320),record:record&&optical.ready,
    hue:pigments[state.stage-1], i:0, j:0, settled:false };
  state.shot.arrivals.sort((a,b)=>a.at-b.at);
  score.fire(state.shot.hue);
}
function pulseFrame() {
  const shot=state.shot;
  if (!shot) return [];
  const distance=(time-shot.started)*shot.pace;
  while (shot.i<shot.contacts.length&&shot.contacts[shot.i].at<=distance) {
    const item={...shot.contacts[shot.i++], start:time, hue:shot.hue};
    state.contacts.push(item);
    score.contact(item);
  }
  while (shot.j<shot.arrivals.length&&shot.arrivals[shot.j].at<=distance) {
    const item={...shot.arrivals[shot.j++],start:time,hue:shot.hue};
    state.hits.push(item);
    score.hit(item);
  }
  if (distance<shot.length) return pulseHeads(shot,distance);
  if (!shot.settled) {
    shot.settled=true;
    if (shot.record) {
      const trace=shot.optical.trace;
      const exposure={ label:fasten[state.stage-1], hue:shot.hue, rays:shot.rays, arrivals:shot.arrivals,
        receiver:trace.receiver, bounce:trace.events.find(e=>e.type==='tir'), wet:shot.optical.bath,
        angle:state.angle,y:state.y,orientation:state.orientation, tracks:shot.tracks,length:shot.length };
      state.exposures.push(exposure);
      addPrint(exposure,state.exposures.length-1);
      studio.dataset.exposures=String(state.exposures.length);
      state.note='已留在印样上。';
    } else if (shot.arrivals.length===1&&state.stage===3) state.note='一处已经照到。调整另一束的落点。';
    else if (!shot.arrivals.length) state.note='这次没有到达感光片。沿光迹找它从哪里离开。';
    else state.note='试光已经到达。可以留片了。';
  }
  if (time-shot.started-shot.length/shot.pace>(reduced.matches?.12:.60)) {
    state.shot=null;
    if (shot.record&&state.stage<3) enter(state.stage+1);
  }
  return [];
}

function addPrint(exposure,index) {
  const item=document.createElement('button');
  item.type='button';
  item.className='print-sample';
  item.dataset.index=String(index);
  item.disabled=state.stage!==4;
  item.setAttribute('aria-label','选取'+exposure.label+'印样');
  item.setAttribute('aria-pressed','false');
  const small=document.createElement('canvas');
  small.width=224;small.height=94;
  small.setAttribute('aria-hidden','true');
  drawStudioContact(small.getContext('2d'),exposure,{x:2,y:2,w:219,h:89});
  const label=document.createElement('span');
  label.textContent=exposure.label;
  item.append(small,label);
  ui.prints.append(item);
  item.addEventListener('pointerdown',event=>start(event,'sample',index));
  item.addEventListener('click',event=>{if (event.detail===0) choosePrint(index);});
}
function choosePrint(index) {
  if (state.stage!==4||!developmentComplete()) return;
  if (state.stack.includes(index)) state.stack=state.stack.filter(item=>item!==index);
  else state.stack=[...state.stack.slice(-1),index];
  state.split=.55;
  state.printReplay=null;
  refreshSelection();
}
function refreshSelection() {
  for (const item of ui.prints.children) {
    item.setAttribute('aria-pressed',String(state.stack.includes(Number(item.dataset.index))));
  }
  studio.dataset.stack=state.stack.join(',');
}

function drawWet(bath,trace) {
  if (!bath) return;
  const y=wetEdge(), sign=bath.side==='top'?-1:1;
  const edge=y+sign*bath.depth;
  const path=new Path2D();
  path.moveTo(bath.left,y);
  path.quadraticCurveTo(bath.left+3,edge,bath.left+19,edge);
  for (let x=bath.left+19;x<bath.right-13;x+=9) {
    const small=reduced.matches?0:Math.sin(x*.029+time*2.1)*1.2;
    path.lineTo(x,edge+small);
  }
  path.quadraticCurveTo(bath.right-4,edge,bath.right,y);
  path.closePath();
  const paint=ctx.createLinearGradient(0,edge,0,y);
  paint.addColorStop(0,'rgba(130,141,204,.13)');
  paint.addColorStop(.82,'rgba(117,129,195,.27)');
  paint.addColorStop(1,'rgba(120,131,197,.42)');
  ctx.fillStyle=paint;
  ctx.fill(path);
  ctx.lineWidth=1.8;
  ctx.strokeStyle='#5a63a592';
  ctx.stroke(path);
  const prior=state.exposures[0]?.bounce;
  if (prior&&state.stage===2) {
    ctx.strokeStyle=trace.events.some(e=>e.wet)?'#a15035':'#3a40b5';
    ctx.lineWidth=1.6;
    ctx.beginPath();
    ctx.moveTo(prior.x,y-8);
    ctx.lineTo(prior.x,y+8);
    ctx.stroke();
    if (state.placing&&!state.replay) {
      ctx.save();
      ctx.font='500 16px Microsoft YaHei, sans-serif';
      ctx.textAlign='right';
      ctx.fillStyle='#4f4c71';
      ctx.fillText('上次反射点',prior.x-13,y+(bath.side==='top'?26:-19));
      ctx.restore();
    }
  }
}
function drawOpticalMarkers(result) {
  const {trace,split}=result;
  ctx.save();
  ctx.lineCap='round';
  if (!split&&trace.receiver.y!==null&&trace.receiver.y>252&&trace.receiver.y<650&&state.stage>0) {
    ctx.beginPath();
    ctx.arc(bench.receiverX,trace.receiver.y,trace.ready?6.9:3.9,0,2*Math.PI);
    ctx.strokeStyle=trace.ready?'#3642c0':'#a15035';
    ctx.lineWidth=2.1;
    ctx.stroke();
  }
  if (split?.paths.b&&!split.sensors.b.hit&&split.sensors.b.x!==null) {
    const miss=split.sensors.b;
    ctx.setLineDash([3,5]);
    ctx.strokeStyle='#5958a6';
    ctx.lineWidth=1.7;
    ctx.beginPath();
    ctx.moveTo(miss.x,miss.y);
    ctx.lineTo(split.targets.b.x,split.targets.b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(miss.x,miss.y,4.9,0,2*Math.PI);
    ctx.stroke();
  }
  if (state.stage===3) {
    const {a,b}=splitterSensorTargets(state.orientation??1);
    ctx.font='600 17px Microsoft YaHei, sans-serif';
    ctx.textAlign='center';
    ctx.fillStyle='#424581';
    ctx.fillText('A',a.x+48,a.y+6);
    if (state.orientation) ctx.fillText('B',b.x+62,b.y+6);
  }
  ctx.restore();
}
const smooth=t=>clamp(t,0,1)**2*(3-2*clamp(t,0,1));
function renderWorkbench() {
  let usedCenter=state.wetX, zoom=0;
  const replay=state.replay;
  if (replay) {
    const elapsed=time-replay.started;
    zoom=smooth(elapsed/.37)*(1-smooth((elapsed-1.33)/.42));
    usedCenter=replay.from+(replay.to-replay.from)*smooth((elapsed-.28)/.66);
    if (elapsed>=1.75) state.replay=null;
  }
  const result=solve(usedCenter);
  const pulses=pulseFrame();
  const hits=state.hits.map(hit=>({...hit,age:time-hit.start}));
  state.contacts=state.contacts.filter(hit=>time-hit.start<.82);
  const contacts=state.contacts.map(hit=>({...hit,age:time-hit.start}));
  if (replay) {
    const spilled=result.rays.find(ray=>ray.kind==='water'&&Math.hypot(ray.x1-replay.x,ray.y1-replay.y)<.12);
    if (spilled&&replay.contactAt===undefined) {
      replay.contactAt=time;
      score.contact({x:replay.x,power:spilled.power,kind:'split',hue:'amber'});
    }
    if (spilled&&replay.contactAt!==undefined) contacts.push({x:replay.x,y:replay.y,power:spilled.power,
      kind:'split',hue:'amber',age:time-replay.contactAt,heading:Math.atan2(spilled.y2-spilled.y1,spilled.x2-spilled.x1)});
  }
  drawStudioPaper(ctx,{time,reduced:reduced.matches,stage:state.stage});
  ctx.save();
  if (zoom>0) {
    const size=1+zoom*.91;
    ctx.translate((800-replay.x)*zoom,(426-replay.y)*zoom);
    ctx.translate(replay.x,replay.y);
    ctx.scale(size,size);
    ctx.translate(-replay.x,-replay.y);
  }
  drawStudioBench(ctx,{stage:state.stage,time,reduced:reduced.matches,sourceY:state.y,angle:state.angle,bath:result.bath,
    tilt:state.tilt,orientation:state.orientation,solution:result.split??result.trace});
  drawWet(result.bath,result.trace);
  drawStudioLight(ctx,{rays:result.rays,pulses,hits,contacts,time,reduced:reduced.matches,
    archive:state.stage===2?state.exposures[0].rays:[]});
  drawOpticalMarkers(result);
  ctx.restore();
  score.update({stage:state.stage,leak:result.trace.leakingPower,power:result.trace.receiver.power,angle:state.angle});
  workbenchUi(result);
}

function workbenchUi({trace,split,ready}) {
  const stage=state.stage;
  const replay=!!state.replay;
  const working=!replay&&!state.shot;
  const canAim=working&&!state.placing&&!(stage===3&&state.exposures.length===3);
  const reflectionReady=stage===0&&reflected(trace);
  const isPlacingFilm=stage===3&&!state.orientation;
  const done=stage===3&&state.exposures.length===3;
  show(ui.aim,canAim&&!isPlacingFilm);
  show(ui.source,canAim&&stage>0&&!isPlacingFilm);
  show(ui.wet,working&&state.placing);
  show(ui['place-film'],working&&isPlacingFilm);
  show(ui.upper,working&&isPlacingFilm);
  show(ui.lower,working&&isPlacingFilm);
  show(ui.mirror,canAim&&stage===3&&state.orientation!==null);
  show(ui.split,false);
  show(ui.review,false);
  show(ui.clear,false);
  show(ui['compare-first'],false);
  show(ui['complete-stack'],false);
  show(ui['replay-print'],false);
  show(ui['motion-label'],replay);
  if (working&&state.placing) {
    pin(ui.wet,state.wetX,wetEdge()+(state.wetSide==='top'?-48:48));
    range(ui.wet,state.wetX,state.wetMin,state.wetMax);
  }
  show(ui['wet-choices'],working&&state.placing);
  if (!ui['wet-choices'].hidden) {
    const covered=wetCoversReflection();
    ui['wet-cover'].setAttribute('aria-pressed',String(covered));
    ui['wet-miss'].setAttribute('aria-pressed',String(!covered));
  }
  if (working&&isPlacingFilm) {
    if (gesture?.tool!=='placeFilm'||!gesture.moved) pin(ui['place-film'],filmHome.x,filmHome.y);
    const high=splitterSensorTargets(1).b, low=splitterSensorTargets(-1).b;
    pin(ui.upper,high.x,high.y);
    pin(ui.lower,low.x,low.y);
  }
  if (!ui.aim.hidden) {
    const theta=toRadians(state.angle);
    pin(ui.aim,bench.sourceX+112*Math.cos(theta),state.y+112*Math.sin(theta));
    range(ui.aim,state.angle,-68,68);
    ui.aim.querySelector('b').toggleAttribute('data-subtle',stage!==0);
  }
  if (!ui.source.hidden) {
    pin(ui.source,bench.sourceX-32,state.y);
    range(ui.source,state.y,384,502);
    ui.source.querySelector('b').toggleAttribute('data-subtle',ready||stage===3);
  }
  if (!ui.mirror.hidden) {
    const pos=splitterHandle(state.tilt,state.orientation);
    pin(ui.mirror,pos.x,pos.y);
    range(ui.mirror,state.tilt,splitterDesign.minAngle,splitterDesign.maxAngle);
  }
  const frozen=stage===2&&state.placing;
  show(ui.commit,working&&(reflectionReady||frozen||done||stage>0&&!isPlacingFilm&&ready&&state.exposures.length<stage));
  show(ui.trial,working&&stage>0&&!frozen&&!isPlacingFilm&&!done&&!ready&&state.exposures.length<stage);
  show(ui['align-help'],working&&stage===3&&!isPlacingFilm&&!done&&!split?.sensors.a.hit);
  show(ui.adjust,working&&(stage===2&&(frozen?!!lastPreview:state.exposures.length<2)||stage===3&&!isPlacingFilm&&!done));
  if (!ui.adjust.hidden) say(ui.adjust,stage===3?'换副片位置':frozen?'看折射近景':'重选折射片位置');
  say(ui['commit-text'],stage===0?'放入挡片':frozen?'固定折射片':done?'显影':'曝光');
  const first=trace.events.find(e=>e.wet)??trace.first;
  const showReading=first&&(stage===0||frozen&&trace.leakingPower>.5)&&!replay;
  show(ui.guide,showReading);
  if (showReading) {
    pin(ui.guide,clamp(first.x+36,330,1250),first.y+(first.side==='top'?33:-28));
    ui.guide.dataset.leaking=String(first.type!=='tir');
    say(ui.guide,first.angle.toFixed(1)+'°  /  临界 '+first.critical.toFixed(1)+'°');
  }
  let info=state.note;
  if (!info) {
    if (replay) info='';
    else if (state.shot&&!state.shot.settled) info='留意脉冲经过哪里。';
    else if (stage===0) info=reflectionReady?'转过了临界角，光被玻璃留住。再试着让它绕过一块挡片。':'棕线是已经漏出玻璃的光。拖蓝点，看看它什么时候消失。';
    else if (frozen) info=wetCoversReflection()
      ? trace.ready?'盖住后右边仍收到光。看折进液体的那一支。':'盖住时，原路把光折进了液体，右边的底片照不到了。'
      : trace.ready?'错开反射点，光仍能到达右侧底片。':'看右侧落点。折射片可能碰到了另一处反射。';
    else if (isPlacingFilm) info='一张底片固定在右边。另一张由你决定放在上方还是下方。';
    else if (done) info='两处都留下了曝光。';
    else if (ready) info=stage===3?'A、B 都已对准。点击曝光，看两束光怎样先后抵达。':'光已照到底片。点击曝光，留住这条路线。';
    else if (split?.sensors.a.hit&&!split.sensors.b.hit) info='直行光已对准，转半透片找另一处落点。';
    else if (stage===3&&!split?.intercepted) info='先把光拉到半透片上，再调整角度。';
    else if (stage===3&&split?.sensors.b.hit) info='反射束已经到达。微调发射点，让直行光也照到相纸。';
    else if (trace.events.some(e=>e.type==='blocked')) info='挡片截住了光。沿玻璃边折一次试试。';
    else info='看右边的落点。拖左边竖柄上下移动，再拖蓝点微调方向。';
  }
  say(ui.feedback,info??'');
  studio.dataset.replay=String(replay);
  studio.dataset.stage=String(state.stage);
  studio.dataset.ready=String(ready&&!frozen);
  studio.dataset.angle=state.angle.toFixed(2);
  studio.dataset.height=state.y.toFixed(1);
  studio.dataset.wet=state.wetSide??'';
  studio.dataset.wetCenter=state.wetX.toFixed(1);
  studio.dataset.placing=String(state.placing);
  studio.dataset.leak=trace.leakingPower.toFixed(3);
  studio.dataset.orientation=String(state.orientation??0);
  studio.dataset.tilt=state.tilt.toFixed(2);
  studio.dataset.sensorA=String(split?.sensors.a.hit??false);
  studio.dataset.sensorB=String(split?.sensors.b.hit??false);
}

const developmentComplete=()=>state.development!==null&&(reduced.matches||time-state.development>=4.25);
function sameRoute(a,b) {
  return a.rays.length===b.rays.length&&a.rays.every((ray,i)=>
    ['x1','y1','x2','y2'].every(key=>Math.abs(ray[key]-b.rays[i][key])<.6));
}
function renderDarkroom() {
  const developed=developmentComplete();
  let progress=reduced.matches?1:clamp((time-state.development)/4.25,0,1);
  drawStudioPrint(ctx,{time,progress,exposures:state.exposures,stack:state.stack,split:state.split,reduced:reduced.matches});
  if (state.printReplay&&typeof studioPrintProject==='function') {
    const old=state.exposures[state.printReplay.index];
    const elapsed=time-state.printReplay.started;
    if (elapsed>1.65) state.printReplay=null;
    else {
      const flow={tracks:old.tracks,length:old.length,hue:old.hue};
      const heads=pulseHeads(flow,elapsed/1.65*old.length);
      const projected=heads.map(head=>({...head,...studioPrintProject(head.x,head.y),
        trail:head.trail.map(p=>({...p,...studioPrintProject(p.x,p.y)}))}));
      ctx.save();
      const plate=studioPrintBounds;
      const visibleFraction=state.stack.length===2?state.split:1;
      ctx.beginPath();
      ctx.rect(plate.x,plate.y,plate.w*visibleFraction,plate.h);
      ctx.clip();
      drawStudioLight(ctx,{rays:[],pulses:projected,hits:[],contacts:[],time,reduced:reduced.matches,archive:[]});
      ctx.restore();
    }
  }
  score.update({stage:4,leak:0,power:0,angle:0});
  for (const id of ['source','aim','wet','mirror','place-film','upper','lower','guide','trial','commit','adjust','motion-label','align-help','wet-choices']) show(ui[id],false);
  show(ui.split,developed&&state.stack.length===2);
  show(ui.clear,developed);
  show(ui.review,developed&&navAvailable);
  show(ui['complete-stack'],developed&&state.stack.length>0);
  show(ui['compare-first'],developed&&state.stack.length===0);
  show(ui['replay-print'],developed&&state.stack.length>0);
  const bounds=studioPrintBounds;
  if (!ui.split.hidden) {
    pin(ui.split,bounds.x+bounds.w*state.split,bounds.y+bounds.h*.52);
    range(ui.split,state.split*100,0,100);
  }
  ui.prints.hidden=!developed;
  ui.prints.querySelectorAll('button:disabled').forEach(node=>{if (developed) node.disabled=false;});
  const compare=state.stack.length===2;
  const coincident=compare&&sameRoute(...state.stack.map(i=>state.exposures[i]));
  say(ui.prompt,!developed?'沿水纹，看三次曝光逐渐显影。'
    : compare?(coincident?'两次光路重合。拖竖线比对折射片和反射点。':'拖动竖线，找两次光路在哪一处走向不同。')
    : state.stack.length===1?'再选一张底片，就能对照两次曝光。':'点击或拖入下方任意两张底片。也可以先比较加液前后。');
  say(ui.feedback,state.stack.length===2
    ? '左侧：'+fasten[state.stack.at(-1)]+'　右侧：'+fasten[state.stack[0]]+'。'
    : state.stack.length?fasten[state.stack[0]]+'曝光。':'看看三次曝光在哪里重合、在哪里分开。');
  studio.dataset.developing=String(!developed);
  studio.dataset.stack=state.stack.join(',');
  studio.dataset.split=state.split.toFixed(3);
}
function animate(timestamp) {
  const elapsed=clamp((timestamp-frame)/1000,0,.05);
  frame=timestamp;
  if (visible) {
    time+=elapsed;
    if (state.stage===4) renderDarkroom();
    else {
      ui.prints.hidden=false;
      studio.dataset.developing='false';
      renderWorkbench();
    }
  }
  requestAnimationFrame(animate);
}
resize();
addEventListener('resize',resize);
new IntersectionObserver(([entry])=>{
  visible=entry.isIntersecting;
  score.setVisible(visible);
}).observe(board);
enter(0,false);
requestAnimationFrame(animate);
