/** 光粉 • 夜行鳞翅。整幅图按母版坐标绘制，所有随机笔触都固定。 */
function mount({root}) {
  const c = document.createElement('canvas')
  const W=1280,H=720,S=1.5
  c.width = W*S; c.height = H*S
  c.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none'
  // 以原生标题为锚，保留每个关联对象各自的可编辑偏移。未支持 CSS 锚点的浏览器采用母版坐标。
  const rules = document.createElement('style')
  rules.textContent = `
    [style*="--moth-title"] { z-index:1; }
    [style*="--moth-diffuser"] {
      pointer-events:none!important;
      left:calc(anchor(--moth-title left, 290px) - 290px)!important;
      top:calc(anchor(--moth-title top, 230px) - 230px)!important;
      width:anchor-size(--moth-title width, 700px)!important;
      height:anchor-size(--moth-title height, 170px)!important;
    }
    [style*="--moth-note"] {
      left:calc(anchor(--moth-title left, 290px) - 290px)!important;
      top:calc(anchor(--moth-title bottom, 400px) + 16px - 416px)!important;
      width:anchor-size(--moth-title width, 700px)!important;
    }
  `
  root.replaceChildren(c,rules)
  const g=c.getContext('2d')
  g.scale(S,S)
  let seed=328744
  function r(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  const tau=Math.PI*2
  function path(d,f,s,w=1){
    const p = typeof d === 'string' ? new Path2D(d):d
    if(f){g.fillStyle=f;g.fill(p)}
    if(s){g.strokeStyle=s;g.lineWidth=w;g.stroke(p)}
    return p
  }
  function line(x,y,x2,y2,s,w=1){g.strokeStyle=s;g.lineWidth=w;g.beginPath();g.moveTo(x,y);g.lineTo(x2,y2);g.stroke()}
  function dot(x,y,rx,ry,f,s,w=1,a=0){
    g.beginPath();g.ellipse(x,y,rx,ry,a,0,tau)
    if(f){g.fillStyle=f;g.fill()}
    if(s){g.strokeStyle=s;g.lineWidth=w;g.stroke()}
  }
  function grad(v,colors){for (const [u,col] of colors)v.addColorStop(u,col);return v}
  function radial(x,y,radius,colors){return grad(g.createRadialGradient(x,y,0,x,y,radius),colors)}
  function linear(x,y,u,v,colors){return grad(g.createLinearGradient(x,y,u,v),colors)}
  function sym(fn){for(const s of [1,-1]){g.save();g.scale(s,1);fn();g.restore()}}
  function spark(x,y,a,col){g.save();g.translate(x,y);g.scale(a,a);path('M0 -1.5 Q.06 -.1 1 0 Q.06 .1 0 1.5 Q-.06 .1 -1 0 Q-.06 -.1 0 -1.5',col);g.restore()}
  const black='#061623',night='#081923',brass='#e69e50',paper='#ffedb4',jade='#78c4ac',teal='#388f87',coral='#e97849'
  g.fillStyle=radial(640,330,729,[[0,'#193541'],[.5,'#0b2430'],[1,'#050f1d']])
  g.fillRect(0,0,W,H)
  g.translate(640,0)
  for(let i=0;i<920;i++){
    const x=r()*1280-640,y=r()*720, a=r()**4*1.1+.2
    dot(x,y,a,a,i%4===0?'#fbb65c90':'#c6eed66b')
  }
  for(const [x,y,a] of [[-557,488,5],[-368,102,4],[477,598,6],[605,308,3],[-143,646,4],[136,569,3],[274,71,6],[-49,75,4],[-225,513,3],[-439,583,3],[-600,238,5],[368,649,3]])spark(x,y,a,paper)
  // 细铜丝星盘
  for(const [radius,edge] of [[285,'#dea76646'],[291,'#dea76627'],[312,'#d4ae6845']])dot(0,351,radius,radius,null,edge,.8)
  for(let i=0;i<180;i++){
    const a=i/180*tau
    const u=i%15===0?303:i%3===0?308:310
    line(Math.cos(a)*u,351+Math.sin(a)*u,Math.cos(a)*312,351+Math.sin(a)*312,'#efab5980',.7)
  }
  // 光芯和双环
  dot(0,64,23,23,night,'#ecc179',1)
  dot(0,64,16,16,paper)
  dot(6,60,15.5,15.5,night)
  spark(6,61,5,brass)
  line(0,87,0,109,brass,.8)
  dot(0,111,2.6,2.6,brass)
  //翅上的眼纹及鳞片
  function eyespot(x,y,k,a){
    g.save();g.translate(x,y);g.rotate(a);g.scale(k,k)
    path('M-94 8 Q-46 -10 -23 -42 C19 -101 82 -52 73 -11 C65 40 1 72 -94 8','#0d4348')
    dot(0,0,63,47,black,'#76b89f',2)
    for(let i=0;i<135;i++){
      const t=i/135*tau,h=r()*9
      line(Math.cos(t)*63,Math.sin(t)*47,Math.cos(t)*(60-h),Math.sin(t)*(43-h),i%3?'#4e9785':'#bec984',.75)
    }
    dot(0,0,50,38,brass,black,3)
    dot(1,-3,48,35,coral)
    dot(-5,2,39,29,night,paper,2)
    dot(-5,1,30,23,'#19434b')
    dot(-1,3,25,22,black)
    path('M-26 0 Q-11 -27 11 -16 C-14 -13 -5 -6 -26 0',paper)
    dot(12,10,4,4,'#90dbc5')
    dot(23,7,1.7,1.7,paper)
    for(let j=-3;j<=3;j++){const t=j*.21;dot(85*Math.cos(t),66*Math.sin(t),6-Math.abs(j),2.9,brass,null,1,t)}
    g.restore()
  }
  function dust(n,x,y,w,h,angle){
    g.save()
    for(let i=0;i<n;i++){
      const a=x+r()*w,b=y+r()*h,d=r()
      const col = d<.37?'#0316286b':d<.8?'#f1efa342':'#e9ffe27f'
      const k=r()**4*3.5+.5
      line(a,b,a+k*Math.cos(angle),b+k*Math.sin(angle),col,r()*.92+.5)
    }
    g.restore()
  }
  function hind(){
    const d='M16 314 Q151 257 357 305 C467 334 491 403 470 444 Q445 449 450 480 Q423 479 421 501 Q397 499 389 527 C334 530 329 606 353 649 C315 640 298 605 294 578 Q281 554 250 565 Q226 532 199 537 Q170 505 145 515 Q90 477 31 439 Z'
    const f=linear(135,308,395,569,[[0,night],[.3,'#174151'],[.59,'#347e77'],[.79,'#72b096'],[.88,'#38897a'],[1,'#193842']])
    g.save();g.clip(path(d,f))
    path(d,null,black,41);path(d,null,'#b57644',33);path(d,null,'#21343a',27);path(d,null,'#d59c50',18);path(d,null,black,14);path(d,null,jade,5)
    path('M86 515 Q284 506 311 566 Q302 477 399 466 Q442 449 488 382 Q433 492 404 489 Q321 525 316 606 Q283 519 86 515','#16313a')
    path('M124 500 Q244 507 292 542 Q220 508 124 500 M342 489 Q434 444 447 417 Q435 450 342 489',paper)
    for(let i=0;i<37;i++){
      const t=i/36
      path('M55 369 Q'+(238-80*t)+' '+(323+200*t)+' '+(469-t*284)+' '+(426+t*196),null,i%4===0?'#0b3b42b0':'#abde9e85',i%4===0?3:.7)
    }
    for(let i=0;i<9;i++){
      const x=386-i*10,y=486+i*15
      dot(x,y,7-i*.3,2.9,black,null,1,-1+i*.06)
    }
    eyespot(328,436,.64,.33)
    dust(9500,100,322,390,324,.64)
    g.restore()
    path(d,null,'#a1c29b',1.1)
  }
  function fore(){
    const d='M7 235 C107 170 325 179 524 98 C578 76 584 104 580 143 Q568 157 575 180 Q558 191 564 222 Q543 237 548 258 Q524 268 521 296 Q498 300 483 329 Q450 330 436 354 Q394 343 381 371 Q330 348 318 375 Q178 347 47 340Z'
    const f=linear(290,145,362,359,[[0,'#164651'],[.27,'#5ca796'],[.52,'#87c0a0'],[.76,'#35756e'],[1,'#163846']])
    g.save();g.clip(path(d,f))
    const top='M7 235 C107 170 325 179 524 98 C578 76 584 104 580 143'
    path(top,null,'#102c35',65)
    path(top,null,coral,56)
    path(top,null,'#eab563',48)
    path(top,null,black,43)
    path(top,null,'#609b87',22)
    path(top,null,'#112d39',17)
    path(top,null,brass,9)
    path('M566 85 Q484 206 448 181 Q253 254 49 261 Q181 250 356 195 Q497 159 566 85','#1d5755')
    path('M567 116 Q489 193 402 211 Q531 156 567 116','#9ecd9f')
    path('M32 314 C154 269 234 146 329 184 Q242 204 203 313 L114 344Z','#245353')
    for(let i=0;i<58;i++){
      let t=i/57
      const x=619-t*t*303,y=80+t*353
      const ax=266+t*70,ay=234+t*113
      path('M36 267 Q'+ax+' '+ay+' '+x+' '+y,null,i%7===0?'#0d4345b0':'#d3df9866',i%7===0?3.5:.85)
    }
    const outer='M566 91 C546 188 507 237 452 290 Q360 359 229 318 L190 314 L368 406 L550 376 L615 121Z'
    path(outer,night,'#133943',9)
    path(outer,null,'#dbb670',1.3)
    path(d,null,'#d3904b',25)
    path(d,null,night,20)
    path(d,null,'#488e82',10)
    path(top,null,black,14)
    path(top,null,paper,3)
    for(const [x,y,a,k] of [[555,145,-1.18,.64],[544,180,-1.16,.79],[526,219,-.97,1],[503,254,-.91,1.08],[472,287,-.64,1.17],[432,315,-.46,1.21],[380,331,-.24,1.24],[324,338,0,1.08]]){
      g.save();g.translate(x,y);g.rotate(a);g.scale(k,k)
      path('M-20 4 Q-11 -17 3 -14 Q14 -13 19 2 Q2 -9 -20 4',brass)
      path('M-17 6 Q-1 -11 16 5 Q1 1 -17 6',coral)
      dot(0,9,6.4,3.4,jade)
      g.restore()
    }
    path('M252 199 Q261 241 236 301 Q299 258 298 185 Q283 234 264 248 Q265 222 252 199 M308 234 Q301 292 273 323 Q315 308 327 258Z','#103843')
    path('M270 288 Q308 268 317 205 Q305 239 270 288',paper)
    path('M451 215 Q511 124 542 142 Q478 161 451 215 M443 234 Q496 181 508 186 Q487 189 443 234','#194a4b')
    eyespot(400,234,1,-.41)
    dust(15300,68,90,510,291,-.4)
    g.restore()
    path(d,null,'#a4c59e',1.2)
    path(top,null,'#fce6a4',1.8)
  }
  function feeler(){
    const xy=t=>[9+137*t+18*t*t,182-169*t+67*t*t]
    for(let i=0;i<74;i++){
      let t=i/74
      const [x,y]=xy(t)
      const h=23*Math.pow(Math.sin(t*Math.PI),.85)+2
      for(const s of [1,-1]){
        const a=(12+13*t)*(h/25)
        path('M'+x+' '+y+' q '+(a+.2*h*s)+' '+(-11-h*s*.7)+' '+(1.4*a)+' '+(-5-h*s),null,s<0?'#88c3a6':'#e7ad67',1.25)
      }
    }
    path('M8 184 Q77 98 164 80',null,black,4)
    path('M8 184 Q77 98 164 80',null,paper,1.9)
  }
  // 腹部
  sym(hind)
  g.save()
  g.clip(path('M-12 570 Q-30 543 -33 366 L33 366 Q30 543 12 570 Q0 586 -12 570',black,teal,1.7))
  for(let i=0;i<10;i++){
    const y=580-i*21
    path('M-42 '+(y-45)+' h84 v24 Q0 '+(y+18)+' -42 '+(y-21)+'Z',i%2?'#255454':'#347572',brass,2)
    path('M-42 '+(y-25)+' Q0 '+(y+14)+' 42 '+(y-25),null,night,6)
  }
  dust(1500,-39,361,74,240,1.57)
  g.restore()
  sym(fore)
  sym(feeler)
  dot(0,200,31,34,black,brass,1.2)
  for(let i=0;i<850;i++){
    let a=r()*tau,b=r()*31
    const x=Math.cos(a)*b,y=184+Math.sin(a)*b*.53
    line(x,y,x+Math.cos(a)*r()*12,y+Math.sin(a)*5+9,i%4?'#e9ae67':'#ffe4a1',1.2)
  }
  sym(()=>{
    dot(23,187,9,12,black,'#eed890',1.8,.44)
    dot(22,184,2.6,3,paper)
  })
  dot(0,242,49,50,'#0c3438',black,4)
  for(let i=0;i<1200;i++){
    let a=r()*tau,b=r()*48
    const x=Math.cos(a)*b,y=241+Math.sin(a)*b*.8
    line(x,y,x+Math.cos(a)*r()*18,y+Math.sin(a)*5+13,[teal,jade,'#174443','#d6ba72'][i%4],1.25)
  }
  // 深色漫射区让原生标题清晰可读
  g.save();g.translate(0,362);g.scale(1,.48)
  g.fillStyle=radial(0,0,409,[[0,'#05151fff'],[.54,'#05151ffc'],[.67,'#05151feb'],[.81,'#05151fa0'],[1,'#05151f00']])
  g.fillRect(-440,-440,880,880)
  g.restore()
  sym(()=>{spark(283,317,8,brass);dot(283,317,15,15,null,'#ebc6756b',.8);dot(283,317,1.9,1.9,paper)})
  for(let i=0;i<290;i++){
    const x=600*r()-300,y=r()*187+217,b=Math.pow(r(),3)
    dot(x,y,.25+b,.25+b,i%4?'#ecaf6659':'#b6ebbb80')
  }
  // 自然志页眉与刻度
  path('M-587 60 Q-571 61 -568 44 Q-564 60 -549 60 Q-564 62 -568 78 Q-571 63 -587 60',paper)
  dot(-568,60,14,14,null,brass,1)
  line(-537,48,-537,72,'#cfa86c',1)
  for(let i=0;i<5;i++){
    const x=468+i*27
    dot(x,60,5,5,i===2?paper:null,'#dcc082',1)
    if(i!==2)dot(x+(i<2?1:-1)*Math.abs(3-i*1.5),60,4.9,4.9,night)
  }
  for(let i=0;i<=36;i++){
    const x=-585+i*4
    line(x,669,x,669-(i%6===0?13:i%3===0?8:4),'#d9c893bc',.9)
  }
  // 印刷纸纹
  const a=g.getImageData(0,0,c.width,c.height),v=a.data
  for(let i=0;i<v.length;i+=4){
    const n=(r()+r()-1)*12
    v[i]+=n;v[i+1]+=n;v[i+2]+=n
  }
  g.putImageData(a,0,0)
  return {update(){},dispose(){c.remove();rules.remove()}}
}

module.exports=async({call,ref,inspect})=>{
  async function update(label,properties){await call('object.update',{target:await ref(label),properties})}
  async function shape(label,x,y,width,height,index,appearance){
    await call('object.insert',{target:await ref('page'),kind:'shape',label,shapeType:'rectangle',x,y,width,height,index,appearance:{borderWidth:0,...appearance}})
  }
  async function words(label,text,x,y,width,height,fontSize,color,extra={}){
    await call('object.insert',{target:await ref('page'),kind:'text',label,text,x,y,width,height,appearance:{fontSize,color,align:'center',verticalAlign:'middle',...extra}})
  }
  await call('text.replace',{target:await ref('title'),content:'灯熄以后'})
  await shape('展翅夜蛾与星盘',0,0,1280,720,0,{fillColor:'#061623'})
  await update('展翅夜蛾与星盘',{implementation:{kind:'source',language:'javascript',source:'export '+mount.toString()}})
  await shape('光晕衬底',290,230,700,170,2,{fillColor:'#05151f',fillOpacity:0})
  const rim='radial-gradient(ellipse at center, #061822 0%, #061822e8 50%, #06182200 71%)'
  await update('光晕衬底',{style:{anchorName:'--moth-diffuser',backgroundImage:rim}})
  const scales=[
    'radial-gradient(ellipse 5px 6px at 50% 0,transparent 46%,#97662285 56%,#fff2b9 69%,transparent 79%) 0 0/10px 12px',
    'radial-gradient(ellipse 5px 6px at 50% 0,transparent 46%,#97662285 56%,#fff2b9 69%,transparent 79%) 5px 6px/10px 12px',
    'linear-gradient(174deg,#fff6da 21%,#ffe8a1 51%,#ffad50 74%,#e26938 94%)'
  ]
  await update('title',{
    appearance:{fontSize:112,color:'#ffe6a4',letterSpacing:13,bold:true},
    style:{
      anchorName:'--moth-title',
      background:scales.join(','),
      backgroundClip:'text',WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',
      WebkitTextStroke:'1px #ffe5a5',
      filter:'drop-shadow(0 2px 0 #ad562e) drop-shadow(0 4px 0 #041620) drop-shadow(0 0 11px #f7ae494f)',
      cursor:'pointer'
    }
  })
  await update('stamp',{appearance:{color:'#f4e0b4',fontSize:20}})
  await words('夜场主题','夜蛾观察',119,39,160,42,22,'#ffecd0',{align:'left',letterSpacing:6})
  await words('点击提示','↑  点击标题，查看观察任务',290,416,700,52,22,'#ffdf9b',{letterSpacing:2})
  await words('观察任务','先关掉手电，再看白布上停了几只蛾。',290,416,700,52,26,'#fff4d2',{bold:true,letterSpacing:1})
  for (const key of ['观察任务','点击提示']) {
    await update(key,{style:{anchorName:'--moth-note',textShadow:'0 2px 7px #061725, 0 0 9px #061725'}})
  }
  const event=async(type,id)=>({start:'after-previous',delayMs:0,action:{type,nodeId:await ref(id),durationMs:0,effect:'none',easing:'linear'}})
  await call('interaction.update',{target:await ref('page'),change:{kind:'reveal',rule:{
    enabled:true,conditions:[],trigger:{type:'node.click',nodeId:await ref('title')},
    actions:[await event('node.exit','点击提示'),await event('node.enter','观察任务')]
  }}})
}


