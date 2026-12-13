// All scientific diagrams are authored explanations; photographic evidence stays separate.
export const palette = { ink: '#04111d', white: '#f2eee4', soft: '#b7cbd6', aqua: '#7ad8d2', gold: '#efc187', line: '#315363' };
export const baseStyle = `
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
body{font-family:'Blue Descent Sans','Microsoft YaHei',sans-serif;font-weight:500;color:#f2eee4}
button,input{font:inherit;font-family:'Blue Descent Sans',sans-serif!important}a{font-family:'Blue Descent Sans',sans-serif!important}button{color:inherit;cursor:pointer}button:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #f2c68d;outline-offset:4px}
button{border:1px solid #597a87;background:#0a2230;border-radius:3px;padding:12px 22px;font-size:25px;transition:background .2s,border-color .2s}
button:hover{background:#15394a;border-color:#c1e5e6}button[aria-pressed=true]{background:#d8ece7;color:#072432;border-color:#d8ece7}
input[type=range]{appearance:none;height:6px;background:linear-gradient(90deg,#6abdb9,#e9d5ad);border-radius:3px;cursor:pointer;touch-action:pan-y}
input[type=range]::-webkit-slider-thumb{appearance:none;width:27px;height:27px;border:4px solid #e4f1e9;border-radius:50%;background:#0c3445;box-shadow:0 0 0 5px #7ddbd21c}
.quiet{color:#a9c2cf}.mono{font-family:'Blue Descent Sans',sans-serif;font-variant-numeric:tabular-nums;letter-spacing:.02em}
.caption{font-size:21px;line-height:1.5;color:#a9c2cf}svg text{font-family:'Blue Descent Sans','Microsoft YaHei',sans-serif;font-weight:500}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

function bootstrap(cfg) {
  const cleanups = []; const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let live = true;
  if (cfg.sceneId && window.courseNavigationReady) window.courseNavigationReady.then(nav => {
    const sync=()=>{live=nav.readLocation()===cfg.sceneId;}; sync(); cleanups.push(nav.subscribe(sync));
  });
  window.Blue = {
    reduced, live:()=>live,
    cleanup: fn => cleanups.push(fn),
    animate: draw => {
      let frame=0,last=-1000,timer=0,stopped=false;
      const tick=t=>{if(stopped)return;if(!live||document.hidden){timer=setTimeout(()=>{frame=requestAnimationFrame(tick)},200);return;}
        if(t-last>=31||reduced){draw(reduced?0:t/1000);last=t;} if(!reduced)frame=requestAnimationFrame(tick);};
      frame=requestAnimationFrame(tick); cleanups.push(()=>{stopped=true;cancelAnimationFrame(frame);clearTimeout(timer)});
    },
    canvas: element => {const dpr=Math.min(devicePixelRatio||1,1.6);const w=element.clientWidth,h=element.clientHeight;
      element.width=Math.round(w*dpr);element.height=Math.round(h*dpr);const ctx=element.getContext('2d');ctx.scale(dpr,dpr);return {ctx,w,h};},
  };
  document.addEventListener('keydown',e=>{if(/INPUT|BUTTON|SELECT|TEXTAREA/.test(e.target.tagName))e.stopPropagation();});
  addEventListener('pagehide',()=>cleanups.splice(0).forEach(fn=>fn()),{once:true});
}
export function documentFor(title, markup, css='', runtime=null, cfg={}, fontCSS='') {
  // ArrayBuffer FontFace keeps licensed font bytes local to the actual iframe, including global overlays.
  // It avoids cross-frame blob URL lifetime differences in the host's shared theme injection.
  const fontBytes=/data:font\/ttf;base64,([A-Za-z0-9+/=]+)/.exec(fontCSS)?.[1];
  const cleanTheme=`const cleanInheritedFonts=()=>{for(const style of document.querySelectorAll('style')){const next=style.textContent.replace(/@font-face\\s*\\{[^}]*\\}/g,rule=>/Noto (Sans|Serif) SC/.test(rule)?'':rule);if(next!==style.textContent)style.textContent=next;}};cleanInheritedFonts();const fontObserver=new MutationObserver(cleanInheritedFonts);fontObserver.observe(document.head,{childList:true,subtree:true,characterData:true});addEventListener('pagehide',()=>fontObserver.disconnect(),{once:true});`;
  const loadFont=fontBytes?`const bytes=Uint8Array.from(atob(${JSON.stringify(fontBytes)}),c=>c.charCodeAt(0));const face=new FontFace('Blue Descent Sans',bytes.buffer,{weight:'500',style:'normal',display:'block'});document.fonts.add(face);await face.load();`:'';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${baseStyle}${css}</style><body${fontBytes?' style="visibility:hidden"':''}>${markup}<script>(async()=>{${cleanTheme}${loadFont}document.body.style.visibility='visible';(${bootstrap.toString()})(${JSON.stringify(cfg)});${runtime?`(${runtime.toString()})(${JSON.stringify(cfg)});`:''}})().catch(error=>{document.body.style.visibility='visible';console.error(error);});</script></body></html>`;
}

function oceanRuntime(cfg) {
  const canvas=document.querySelector('canvas'),{ctx,w,h}=Blue.canvas(canvas);
  let depth=0,target=0,chapter=0,tx=.72,ty=.3;
  const particles=Array.from({length:100},(_,i)=>({x:((i*53.371)%100)/100,y:((i*37.129)%100)/100,r:.35+(i%7)*.17,v:.003+(i%9)*.0013}));
  const meta=cfg.metadata;
  if(window.courseNavigationReady)window.courseNavigationReady.then(nav=>{const sync=()=>{const m=meta[nav.readLocation()];if(m){target=m.depth??4000;chapter=m.index;}};sync();Blue.cleanup(nav.subscribe(sync));});
  Blue.animate(t=>{
    depth+=(target-depth)*.035;
    const sun=Math.max(0,1-depth/1250),k=Math.min(1,depth/3500);
    const grad=ctx.createLinearGradient(0,0,w*.3,h);grad.addColorStop(0,`rgb(${5+sun*4},${17+sun*29},${30+sun*42})`);grad.addColorStop(.5,`rgb(3,${13+sun*9},${24+sun*12})`);grad.addColorStop(1,'#020a12');ctx.fillStyle=grad;ctx.fillRect(0,0,w,h);
    if(sun>.01){ctx.save();ctx.globalCompositeOperation='screen';
      for(let i=0;i<8;i++){const x=w*(.49+i*.052)+Math.sin(t*.12+i)*w*.025;
        const ray=ctx.createLinearGradient(x,0,x-w*.35,h);ray.addColorStop(0,`rgba(129,203,213,${sun*.13})`);ray.addColorStop(.7,`rgba(28,97,119,${sun*.018})`);ray.addColorStop(1,'transparent');
        ctx.fillStyle=ray;ctx.beginPath();ctx.moveTo(x-7,0);ctx.lineTo(x+20,0);ctx.lineTo(x+w*.1,h);ctx.lineTo(x-w*.4,h);ctx.closePath();ctx.fill();}
      ctx.restore();}
    for(const p of particles){const px=(p.x*w+Math.sin(t*.1+p.y*30)*18+w)%w,py=((p.y+t*p.v)*h)%h;
      const alpha=(.1+p.r*.12)*(px<w*.4?.34:1);ctx.fillStyle=`rgba(151,204,211,${alpha})`;ctx.beginPath();ctx.arc(px,py,p.r,0,Math.PI*2);ctx.fill();}
    if(chapter===6){for(let i=0;i<14;i++){const x=w*(.48+(i*71.39%46)/100),y=h*(.18+(i*23.83%55)/100),a=.1+.16*(.5+.5*Math.sin(t*.65+i*2));const g=ctx.createRadialGradient(x,y,0,x,y,35);g.addColorStop(0,`rgba(65,189,206,${a})`);g.addColorStop(1,'transparent');ctx.fillStyle=g;ctx.fillRect(x-35,y-35,70,70);}}
    const vignette=ctx.createRadialGradient(w*.63,h*.42,h*.15,w*.55,h*.5,w*.68);vignette.addColorStop(0,'transparent');vignette.addColorStop(1,'#00071099');ctx.fillStyle=vignette;ctx.fillRect(0,0,w,h);
  });
}
export function oceanHTML(metadata,fontCSS='') {return documentFor('深蓝水体 · 连续环境','<canvas aria-hidden="true"></canvas>','canvas{width:100%;height:100%;display:block}',oceanRuntime,{metadata},fontCSS);}

function surfaceLightRuntime(){
 const {ctx,w,h}=Blue.canvas(document.querySelector('canvas'));
 Blue.animate(t=>{ctx.clearRect(0,0,w,h);ctx.save();ctx.globalCompositeOperation='screen';
  for(let i=0;i<7;i++){const x=w*(.755+i*.018)+Math.sin(t*.13+i)*7,y=-25,foot=w*(.50+i*.062)+Math.sin(t*.10+i*.7)*20;
   const g=ctx.createLinearGradient(x,y,foot,h);g.addColorStop(0,'rgba(194,229,218,.025)');g.addColorStop(.45,'rgba(137,207,216,.045)');g.addColorStop(1,'rgba(56,140,166,0)');ctx.fillStyle=g;ctx.beginPath();ctx.moveTo(x-5,y);ctx.lineTo(x+9,y);ctx.lineTo(foot+48,h);ctx.lineTo(foot-21,h);ctx.closePath();ctx.fill();}
  for(let i=0;i<22;i++){const x=w*(.57+(i*19.13%40)/100)+Math.sin(t*.08+i)*14,y=h*((i*.183+t*.0017)%1);ctx.fillStyle=`rgba(179,216,213,${.08+(i%3)*.025})`;ctx.beginPath();ctx.arc(x,y,.7+(i%4)*.35,0,Math.PI*2);ctx.fill();}ctx.restore();
 });
}
export const surfaceLightHTML=(sceneId)=>documentFor('海面光束 · 情境动效','<canvas aria-hidden="true"></canvas>','html,body,canvas{pointer-events:none}canvas{width:100%;height:100%;display:block}',surfaceLightRuntime,{sceneId});

function navRuntime(cfg) {
  const prev=document.querySelector('#prev'),next=document.querySelector('#next'),map=document.querySelector('#map'),full=document.querySelector('#full');
  const counter=document.querySelector('#counter'),chapter=document.querySelector('#chapter'),depth=document.querySelector('#depth'),bar=document.querySelector('#bar');let unbind=[];
  window.courseNavigationReady.then(nav=>{
    const sync=()=>{const s=nav.read(),scenes=s.scenes,i=Math.max(0,scenes.findIndex(x=>x.id===nav.readLocation())),m=cfg.metadata[scenes[i]?.id]??{};
      counter.textContent=String(i+1).padStart(2,'0')+' / '+String(scenes.length).padStart(2,'0');chapter.textContent=m.chapter??'深蓝之下';depth.textContent=m.depthLabel??'';
      next.textContent=m.nextLabel??'继续  →';bar.style.transform=`scaleX(${(i+1)/scenes.length})`;
      prev.disabled=i===0;prev.setAttribute('aria-disabled',String(i===0));unbind.forEach(fn=>fn());unbind=[];
      const transition=Blue.reduced?{effect:'none'}:{outgoing:{keyframes:[{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(-12px)'}],timing:{duration:280,easing:'ease-in'}},incoming:{keyframes:[{opacity:0,transform:'translateY(16px)'},{opacity:1,transform:'translateY(0)'}],timing:{duration:650,delay:60,easing:'cubic-bezier(.19,1,.22,1)'}}};
      unbind.push(nav.bindControl(prev,{type:'scene.previous',transition}));
      unbind.push(nav.bindControl(next,i===scenes.length-1?{type:'scene.go',sceneId:scenes[0].id,transition}:{type:'scene.next',transition}));
      unbind.push(nav.bindControl(map,{type:'scene.go',sceneId:scenes[1].id,transition:{effect:'fade',durationMs:400}}));
    };
    sync();Blue.cleanup(nav.subscribe(sync));Blue.cleanup(()=>unbind.forEach(fn=>fn()));
    Blue.cleanup(nav.bindControl(full,{type:'player.fullscreen.toggle'}));
  });
}
export function navigationHTML(metadata,fontCSS=''){
  return documentFor('下潜航线与推进',`<div class="rule"><span id="bar"></span></div><div class="row"><button id="map" aria-label="航线总览">◎ <span>航线</span></button><span id="counter" class="mono">01 / 20</span><span id="chapter">深蓝之下</span><span id="depth" class="mono"></span><div class="grow"></div><button id="full" aria-label="全屏观看" title="全屏观看">⛶</button><button id="prev" aria-label="上一幕">←</button><button id="next" aria-label="下一幕">开始下潜　→</button></div>`,
  `.rule{position:absolute;left:5%;right:5%;top:0;height:1px;background:#a9ccd22e}.rule span{display:block;height:2px;width:100%;background:#87d2cf;transform-origin:left;transform:scaleX(.05);transition:transform .9s cubic-bezier(.2,.8,.2,1)}.row{height:100%;padding:17px 5% 0;display:flex;align-items:center;gap:24px;background:linear-gradient(0deg,#020a14f2,#020a14b8 70%,transparent)}button{border:0;background:transparent;padding:9px 10px;font-size:23px;white-space:nowrap}button:hover{background:#33586740}#map{color:#b8d5db;display:flex;gap:10px;align-items:center}#counter{font-size:21px;color:#8eaebc}#chapter{font-size:23px;color:#e1eae6}#depth{font-size:21px;color:#9fc3d0}.grow{flex:1}#prev,#full{width:48px;font-size:29px;color:#b8d2dc}#full{font-size:28px}#prev:disabled{opacity:.2;cursor:default}#next{font-size:25px;color:#e5eee7;border-bottom:1px solid #789b9f;padding:11px 0 11px 17px;min-width:190px;text-align:right}`,navRuntime,{metadata},fontCSS);
}

function colourRuntime(cfg) {
  const slider=document.querySelector('input'),red=document.querySelector('#redbeam'),orb=document.querySelector('#orb'),pct=document.querySelector('#pct'),feedback=document.querySelector('#feedback');
  const update=()=>{const v=Number(slider.value)/100;red.style.opacity=.03+v*.97;orb.style.setProperty('--red',Math.round(20+v*177));orb.style.setProperty('--gloss',.08+v*.55);pct.textContent=Math.round(v*100)+'%';feedback.textContent=v<.2?'缺少红光：红色物体显得很暗。':v>.85?'白光照明：红色重新被看见。':'红光减少，能反射回来的红光也减少。';};
  slider.addEventListener('input',update);document.querySelector('#deep').onclick=()=>{slider.value=5;update()};document.querySelector('#lamp').onclick=()=>{slider.value=100;update()};update();
}
export function coloursHTML(sceneId,fontCSS='') {
  return documentFor('红色与照明实验',`<div class="optics"><div class="source">入射光</div><div class="beams"><i id="redbeam"></i><i></i><i></i></div><div id="orb" aria-label="同一红色物体"><div class="facet"></div></div><div class="label">同一个红色物体</div><div class="reflect">反射回眼中的光<br><span>随照明改变</span></div></div><div class="controls"><div class="value">红光分量 <output id="pct" class="mono">100%</output></div><input aria-label="调整红光分量" type="range" min="0" max="100" value="100"><div class="buttons"><button id="deep">模拟深水光线</button><button id="lamp">打开白光灯</button></div><p id="feedback" aria-live="polite"></p><p class="caption">定性照明示意；百分比为控制量，不代表某深度的实测光谱。</p></div>`,
  `.optics{position:relative;height:47%;background:radial-gradient(ellipse at 56% 47%,#15394b70,transparent 60%);border-bottom:1px solid #355260}.source{position:absolute;left:3%;top:44%;font-size:27px;color:#c7d8dc}.beams{position:absolute;left:17%;right:47%;top:39%;display:grid;gap:18px}.beams i{display:block;height:2px;box-shadow:0 0 12px currentColor;background:currentColor;color:#ed8569}.beams i:nth-child(2){color:#74baaa;opacity:.56}.beams i:nth-child(3){color:#77b9d5;opacity:.7}#orb{--red:197;--gloss:.7;position:absolute;width:158px;height:158px;left:48%;top:15%;border-radius:50%;background:radial-gradient(circle at 32% 25%,rgba(255,199,164,var(--gloss)),transparent 23%),radial-gradient(circle at 40% 38%,rgb(var(--red),32,32),rgb(calc(var(--red)*.55),10,16) 58%,#060d17 93%);box-shadow:14px 24px 24px #010812aa,inset -9px -9px 21px #0009;transition:background .2s}.facet{position:absolute;inset:9%;border-radius:50%;border-left:1px solid #c6e3e552;transform:rotate(18deg)}.label{position:absolute;left:44%;top:77%;font-size:27px;color:#dfe8e5}.reflect{position:absolute;right:1%;top:34%;width:24%;font-size:25px;line-height:1.6;color:#cadbe0}.reflect span{color:#86a9bb;font-size:23px}.controls{padding:16px 24px 0}.value{display:flex;align-items:center;justify-content:space-between;font-size:25px;color:#b7cbd6}output{color:#efbd9d;font-size:31px}input{width:100%;margin:17px 0 20px}.buttons{display:flex;gap:18px}.buttons button{flex:1;font-size:24px}#feedback{font-size:26px;line-height:1.5;margin:14px 0 6px;min-height:39px}.caption{font-size:19px;margin:0}`,colourRuntime,{sceneId},fontCSS);
}

function counterRuntime(cfg){
 const c=document.querySelector('canvas'),{ctx,w,h}=Blue.canvas(c),s=document.querySelector('input'),read=document.querySelector('#read'),result=document.querySelector('#result');
 const draw=()=>{const v=Number(s.value)/100;ctx.clearRect(0,0,w,h);const bg=ctx.createLinearGradient(0,0,0,h);bg.addColorStop(0,'#48758a');bg.addColorStop(.55,'#254d65');bg.addColorStop(1,'#102b40');ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
  const cx=w*.5,cy=h*.44,scale=w/800;
  ctx.save();ctx.translate(cx,cy);ctx.scale(scale,scale);const amount=Math.max(0,Math.min(1,(v-.1)/.9));let rgb=v<=1?`rgb(${Math.round(3+amount*45)},${Math.round(13+amount*77)},${Math.round(23+amount*88)})`:`rgb(${Math.round(48+(v-1)*170)},${Math.round(90+(v-1)*132)},${Math.round(111+(v-1)*125)})`;
  ctx.fillStyle=rgb;ctx.beginPath();ctx.moveTo(-137,-12);ctx.bezierCurveTo(-70,-79,65,-61,130,-14);ctx.lineTo(180,-45);ctx.lineTo(169,15);ctx.lineTo(134,10);ctx.bezierCurveTo(75,76,-67,66,-137,-12);ctx.fill();
  if(v>1.1){ctx.shadowColor='#ace7ea';ctx.shadowBlur=(v-1)*19;ctx.fill();}ctx.restore();
  ctx.strokeStyle='#b3d3da85';ctx.lineWidth=1.5;ctx.setLineDash([7,9]);ctx.beginPath();ctx.moveTo(cx,h*.89);ctx.lineTo(cx,h*.64);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#d5e3e4';ctx.font='23px "Blue Descent Sans"';ctx.textAlign='center';ctx.fillText('从下方向上观察',cx,h*.96);ctx.fillText('上方的微弱背景光',cx,32);
  read.textContent=Math.round(v*100)+'%';result.textContent=v<.76?'发光不足：暗色剪影仍然明显。':v>1.23?'发光过强：身体又成为亮的目标。':'亮度接近背景：剪影变弱。';};
 s.addEventListener('input',draw);document.querySelector('#match').onclick=()=>{s.value=100;draw()};document.querySelector('#off').onclick=()=>{s.value=0;draw()};draw();
}
export function counterlightHTML(sceneId,fontCSS=''){
 return documentFor('腹部反照明实验',`<canvas aria-label="由下方向上看鱼体剪影的示意"></canvas><div class="adjust"><div class="readline"><span>腹部发光 / 背景亮度</span><output id="read">0%</output></div><input aria-label="腹部发光亮度" type="range" min="0" max="180" value="0"><div class="action"><button id="off">关闭腹部发光</button><button id="match">与背景匹配</button></div><p id="result" aria-live="polite"></p><p class="caption">剪影与亮度匹配示意；真实反照明还受方向、光谱和观察者影响。</p></div>`,`canvas{display:block;width:100%;height:50%;border-radius:3px}.adjust{padding:17px 23px 0}.readline{display:flex;justify-content:space-between;font-size:25px;color:#b7ccd8}output{font-size:30px;color:#b6e6dc;font-variant-numeric:tabular-nums}input{width:100%;margin:18px 0 21px}.action{display:flex;gap:18px}.action button{flex:1;font-size:24px}#result{font-size:26px;line-height:1.5;margin:14px 0 7px}.caption{font-size:19px;margin:0}`,counterRuntime,{sceneId},fontCSS);
}

function pressureRuntime(cfg){
 const input=document.querySelector('input'),depth=document.querySelector('#depth'),mpa=document.querySelector('#mpa'),atm=document.querySelector('#atm'),arc=document.querySelector('#arc'),arrows=document.querySelectorAll('.force');
 const update=()=>{const h=Number(input.value),p=101325+1025*9.81*h;depth.textContent=h.toLocaleString('en-US');mpa.textContent=(p/1e6).toFixed(h===0?2:1);atm.textContent=Math.round(p/101325);arc.style.strokeDashoffset=1000*(1-h/4000);arrows.forEach(a=>{a.style.opacity=.25+.75*h/4000});};
 input.addEventListener('input',update);for(const b of document.querySelectorAll('[data-depth]'))b.onclick=()=>{input.value=b.dataset.depth;update()};update();
}
export function pressureHTML(sceneId,fontCSS=''){
 const arrows=Array.from({length:8},(_,i)=>`<g class="force" transform="rotate(${i*45} 430 205)"><path d="M430 11v31m-8-9 8 10 8-10" stroke="#94d5d5" stroke-width="2.2" fill="none"/></g>`).join('');
 return documentFor('静水压力随深度变化',`<div class="meter"><svg viewBox="0 0 860 410"><defs><radialGradient id="sphere"><stop stop-color="#173a4e"/><stop offset=".65" stop-color="#0a2335"/><stop offset="1" stop-color="#05111d"/></radialGradient></defs><circle cx="430" cy="205" r="151" fill="url(#sphere)" stroke="#345767" stroke-width="1"/><circle cx="430" cy="205" r="159" fill="none" stroke="#18313f" stroke-width="5"/><circle id="arc" cx="430" cy="205" r="159" fill="none" stroke="#97d2ce" stroke-width="5" pathLength="1000" stroke-dasharray="1000" stroke-dashoffset="0" transform="rotate(-90 430 205)"/>${arrows}</svg><div class="reading"><span class="small">环境总压 · 近似</span><div><strong id="mpa">40.3</strong><span class="unit">MPa</span></div><p>约 <span id="atm">398</span> 个标准大气压</p></div></div><div class="depthline"><span>模型深度</span><span><b id="depth">4,000</b> m</span></div><input aria-label="模型深度" type="range" min="0" max="4000" step="100" value="4000"><div class="presets"><button data-depth="0">海面</button><button data-depth="1000">1000 m</button><button data-depth="4000">4000 m</button></div><p class="caption">P = P₀ + ρgh；ρ = 1025 kg/m³，g = 9.81 m/s²。<br>恒密度近似，含海面气压；不是航次实测读数。</p>`,
 `.meter{height:61%;position:relative}.meter svg{width:100%;height:100%;display:block}.reading{position:absolute;inset:23% 0 0;text-align:center}.small{font-size:23px;color:#a9c4d1}.reading strong{font-size:84px;font-weight:500;letter-spacing:-3px;font-variant-numeric:tabular-nums}.unit{font-size:29px;color:#adcbd6;margin-left:14px}.reading p{font-size:23px;color:#b8d3dc;margin:1px 0}.depthline{display:flex;justify-content:space-between;align-items:center;font-size:25px;padding:0 56px;color:#adc6d3}.depthline b{font-size:36px;color:#e7eee6;font-weight:500;font-variant-numeric:tabular-nums}input{display:block;width:calc(100% - 112px);margin:24px auto 22px}.presets{display:flex;gap:16px;margin:0 56px}.presets button{flex:1;font-size:24px;padding:8px}.caption{font-size:19px;line-height:1.55;margin:18px 56px 0}#arc{transition:stroke-dashoffset .15s}`,pressureRuntime,{sceneId},fontCSS);
}

function movieRuntime(cfg){const v=document.querySelector('video'),b=document.querySelector('button'),label=document.querySelector('#status');
 const update=()=>{b.textContent=v.paused?'▶  观看 11 秒影像':'Ⅱ  暂停观察';label.textContent=v.ended?'片段结束 · 可再次观看':v.paused?'已暂停':'真实影像 · 正在播放';};
 b.onclick=()=>{if(v.paused){if(v.ended)v.currentTime=0;v.play().then(update).catch(()=>{label.textContent='点击再次播放'})}else{v.pause();update()}};
 v.addEventListener('ended',update);v.addEventListener('play',update);v.addEventListener('pause',update);
 if(!Blue.reduced)v.play().then(update).catch(update);else update();
 if(window.courseNavigationReady)window.courseNavigationReady.then(nav=>{const sync=()=>{if(nav.readLocation()!==cfg.sceneId)v.pause();};Blue.cleanup(nav.subscribe(sync));});
}
export function movieHTML(sceneId,fontCSS=''){
 return documentFor('Crossota · NOAA 真实科考片段',`<video muted playsinline preload="auto" poster="./jellyfish-crossota-poster.jpg" src="./jellyfish-crossota-loop.mp4" aria-label="Crossota水母真实科考影像"></video><div class="movie-controls"><button>▶  观看 11 秒影像</button><span id="status">真实影像</span><span class="duration">00:11 / NOAA</span></div>`,`video{width:100%;height:calc(100% - 70px);display:block;object-fit:contain;background:#020813}.movie-controls{height:70px;display:flex;align-items:center;gap:22px;border-top:1px solid #365361;color:#a8bfce;font-size:22px}.movie-controls button{background:transparent;border:0;border-bottom:1px solid #75999e;padding:8px 2px;font-size:24px}.duration{margin-left:auto;font-size:20px;font-variant-numeric:tabular-nums}`,movieRuntime,{sceneId},fontCSS);
}

