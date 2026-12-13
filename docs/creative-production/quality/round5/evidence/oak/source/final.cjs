// 灯熄以后 · 夜蛾观察
function nightSky() {
  let s = 23711
  const rnd = () => (s = s * 16807 % 2147483647) / 2147483647
  const star = (x,y,r) => `<path transform="translate(${x} ${y}) scale(${r})" d="M-1 0Q0 -.06 0 -1.6Q.06 0 1 0Q0 .06 0 1.6Q-.06 0 -1 0Z"/>`
  let sky = '',dust = '',flecks = ''
  for(let i=0;i<270;i++) {
    const x=Math.round(1280*rnd()),y=Math.round(720*rnd())
    if(i%13===0)sky+=star(x,(x>523&&x<757&&y<80)?y+143:y,2+rnd()*2)
    else dust+=`M${x} ${y}h${i%5?1:2}`
  }
  for(let i=0;i<13000;i++)flecks+=`M${Math.floor(rnd()*1280)} ${Math.floor(rnd()*720)}l1 -.5`
  let border=''
  for(let x of [0,1])for(let y of [0,1]){
    border+=`<g transform="translate(${x*1280} ${y*720}) scale(${1-2*x} ${1-2*y})" fill="#cbad77">
       <path d="M25 88V55Q25 25 55 25H100M33 65V54Q33 33 54 33H65M25 42L42 25" stroke="#c79f68" fill="none"/>
       ${star(32,32,5)}
       </g>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 1280 720" style="display:block">
   <defs>
    <radialGradient id="sky"><stop stop-color="#134052"/><stop offset=".73" stop-color="#0a2232"/><stop offset="1" stop-color="#081726"/></radialGradient>
   </defs>
   <rect width="1280" height="720" fill="url(#sky)"/>
   <path d="${flecks}" stroke="#cedec5" stroke-opacity=".085"/>
   <g fill="#f8dda2" opacity=".86">${sky}</g>
   <path d="${dust}" stroke="#a6dfda" stroke-width="1.3" opacity=".61"/>
   <g stroke="#9e9679" fill="none" opacity=".5">
    <path d="M61 25H1219M25 61V659M61 695H1219M1255 61V659"/>
    <path d="M549 57.32A278 278 0 1 0 731 57.32" stroke-dasharray="1 5"/>
    <path d="M554 66.16A268 268 0 1 0 726 66.16" stroke-dasharray="87 9 2 9"/>
   </g>${border}
   <g fill="#e8bd79">${star(531,56,5)}${star(749,56,5)}${star(640,665,4)}
     <path d="M518 56l-104 1 68 -2ZM762 56l104 1 -68 -2Z"/>
     <g transform="translate(640 625)">
      <path d="M-87 -6a7.5 7.5 0 1 0 0 12a6.4 6.4 0 0 1 0 -12M87 -6a7.5 7.5 0 1 1 0 12a6.4 6.4 0 0 0 0 -12M-47 -8a8 8 0 0 0 0 16ZM47 -8a8 8 0 0 1 0 16Z"/>
      <circle r="11"/><circle r="15" fill="none" stroke="#c2945f" stroke-dasharray="1 3"/>
      <path d="M-112 0l-52 -1 -49 1 49 1ZM112 0l52 -1 49 1 -49 1Z"/>
     </g>
   </g>
  </svg>`
}

function moonMoth(){
  const ink='#082131',dark='#081b2a',aqua='#7ad8c0',jade='#358f87',silk='#d6d69a',gold='#e8b76b',flame='#e77549'
  let s=831
  const rng=()=>(s=s*16807%2147483647)/2147483647
  const f=n=>Math.round(n*10)/10
  const path=(d,fill='none',stroke='none',w=1,opacity=1)=>`<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${w}" opacity="${opacity}"/>`
  const oval=(x,y,rx,ry,c,stroke='none',w=1)=>`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}" stroke="${stroke}" stroke-width="${w}"/>`
  const front='M640 218C532 197 420 68 206 80C158 82 102 100 57 132C51 138 48 150 55 163C72 161 82 179 85 211Q96 210 102 232Q112 259 110 289Q142 301 139 340Q171 344 182 384Q208 376 233 410Q263 394 280 407C355 366 431 395 640 352Z'
  const hind='M639 326C502 265 272 302 207 390Q168 441 184 483Q189 508 216 522Q235 517 256 541Q279 529 303 547C341 528 383 560 346 584C298 613 181 558 99 612C174 592 203 658 310 627C358 614 391 586 421 567Q443 543 482 553Q513 528 539 538Q557 503 583 501C606 489 625 463 640 434Z'
  let defs=`
    <linearGradient id="outer" x2=".32" y2="1"><stop stop-color="#297678"/><stop offset=".24" stop-color="#1b555d"/><stop offset="1" stop-color="#0d394b"/></linearGradient>
    <linearGradient id="band" x2=".62" y2=".36"><stop stop-color="#b1dfb1"/><stop offset=".65" stop-color="#5cb4a3"/><stop offset="1" stop-color="#14656f"/></linearGradient>
    <radialGradient id="wing" cx=".16" cy=".2" r=".88"><stop stop-color="#7ac0a0"/><stop offset=".3" stop-color="#479b8d"/><stop offset=".73" stop-color="#18525c"/><stop offset="1" stop-color="#0b2a38"/></radialGradient>
    <linearGradient id="back" x2=".2" y2="1"><stop stop-color="#0a2b3a"/><stop offset=".58" stop-color="#236e72"/><stop offset="1" stop-color="#5ab19e"/></linearGradient>
    <linearGradient id="amber" x2="0" y2="1"><stop stop-color="#ffeab2"/><stop offset=".55" stop-color="#e7ab60"/><stop offset="1" stop-color="#cf6041"/></linearGradient>
    <pattern id="scales" width="7" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-17)">
     <path d="M0 0q2 4 4 0m-1 3q2 4 4 0" fill="none" stroke="#bbe7bd" stroke-width=".7" opacity=".38"/>
     <path d="M0 1q2 4 4 0m-1 3q2 4 4 0" fill="none" stroke="#062a37" stroke-width=".65" opacity=".4"/>
    </pattern>
    <pattern id="hatch" width="4" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-28)"><path d="M0 0V6" stroke="#081f2f" stroke-width="1.3"/></pattern>
    <clipPath id="fore"><path d="${front}"/></clipPath><clipPath id="rear"><path d="${hind}"/></clipPath>
  `
  function ocellus(x,y,r,rot) {
    let fringe='', ticks=''
    for(let i=0;i<62;i++){
      const a=i*Math.PI/31,l=72+rng()*14
      fringe+=`M${f(53*Math.cos(a))} ${f(53*Math.sin(a))}L${f(l*Math.cos(a))} ${f(l*Math.sin(a))}`
      if(i%2===0)ticks+=`M${f(54*Math.cos(a))} ${f(54*Math.sin(a))}L${f(59*Math.cos(a))} ${f(59*Math.sin(a))}`
    }
    return `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${r/60} ${r/70})">
      ${path(fringe,'none',dark,2,.43)}
      ${path('M-103 0Q-47 -11 -14 -55C33 -67 61 -16 105 0C32 13 29 60 -5 58Q-44 12 -103 0Z',ink,silk,1.5)}
      ${oval(0,0,57,57,dark)}${path(ticks,'none',aqua,2)}
      ${oval(0,0,51,51,'url(#amber)')}${oval(1,-3,46,44,flame)}
      ${oval(2,2,40,39,ink,dark,4)}
      ${oval(0,2,35,35,'none',jade,1.8)}
      ${path('M-28 -2A29 29 0 0 0 27 10Q-16 28 -28 -2',aqua)}
      ${path('M-15 -13Q-3 -9 0 -29Q3 -11 16 -12Q3 -9 0 5Q-3 -8 -15 -13',silk)}
      ${oval(12,5,3,3,gold)}${oval(-14,2,2,2,aqua)}
    </g>`
  }
  // 一根翅脉同时带有暗边、亮缘，以及两排软鳞。
  function vein(d,w=3) {
    return path(d,'none',ink,w+2,.68)+path(d,'none',silk,w*.36,.65)+`<path d="${d}" fill="none" stroke="${aqua}" stroke-width="${w*2}" stroke-dasharray=".85 5" opacity=".42"/>`
  }
  function mottles(x,y,w,h,degrees) {
    return `<g transform="translate(${x} ${y}) rotate(${degrees}) scale(${w/12} ${h/20})">
      ${path('M0 -20Q-22 1 0 24Q21 3 0 -20',ink,silk,.9)}
      ${path('M0 -15Q-12 7 0 12Q10 7 0 -15',flame)}
      ${oval(0,1,2.5,5,gold)}
    </g>`
  }
  function pepper(x,y,w,h,n,c) {
    let d=''
    for(let i=0;i<n;i++){
      const l=1.2+rng()*3
      d+=`M${f(x+w*rng())} ${f(y+h*rng())}l${f(l)} -1`
    }
    return path(d,'none',c,1,.41)
  }
  let rear=path(hind,'url(#outer)',dark,9)
  rear+='<g clip-path="url(#rear)">'
  rear+=path('M201 322C166 459 226 510 310 511C413 514 409 563 326 598Q286 618 224 601L245 694H678V328Z','url(#back)',ink,14)
  rear+=path('M185 372C171 468 227 535 312 527Q381 528 367 577C313 622 227 572 111 610C232 596 262 654 366 590Q432 540 491 548L608 481Q386 553 393 523Q355 480 315 499Q241 502 185 372','url(#band)',ink,4)
  rear+=path('M206 424Q224 501 307 513Q389 500 384 565Q417 481 525 510L602 466Q408 504 390 469Q257 473 206 424','url(#hatch)')
  rear+=path('M131 603Q234 573 308 605Q269 632 202 607Q176 599 131 603Z',ink)
  rear+=path('M134 603Q184 585 257 604Q215 611 177 602Z',flame)
  rear+=path('M106 611C193 594 269 650 356 600Q393 580 433 527','none',silk,1.8)
  for(let d of [
    'M623 312C484 348 380 351 172 459',
    'M638 332Q378 391 210 526',
    'M632 358C484 394 348 465 266 556',
    'M633 364Q403 445 327 548',
    'M625 383C478 450 432 488 372 582',
    'M624 386Q500 470 428 571',
    'M633 392Q526 496 479 558',
    'M628 408Q567 478 535 546'
  ])rear+=vein(d)
  for(let p of [[208,478,8,15,-28],[236,506,9,15,-26],[277,528,7,12,-16],[317,526,7,13,26],[394,524,8,17,32],[447,531,9,14,25],[493,516,8,15,31],[541,493,6,11,32]])rear+=mottles(...p)
  rear+=ocellus(314,453,43,-29)
  rear+=path(hind,'url(#scales)','none',1,.48)+pepper(120,407,469,220,860,silk)
  rear+='</g>'+path(hind,'none',jade,2.6)
  let fore=path(front,'url(#outer)',ink,9)+'<g clip-path="url(#fore)">'
  fore+=path('M48 126C96 159 104 163 121 213Q144 234 155 268Q190 296 191 319Q220 323 233 353Q263 349 289 375L640 306V54H46Z','url(#band)',dark,13)
  fore+=path('M77 141C129 160 139 193 147 205Q161 226 184 251Q207 257 221 291Q252 297 267 317Q290 320 317 353L640 337V47H118Z','url(#wing)',ink,5)
  fore+=path('M48 153Q105 176 124 235Q151 241 163 278Q186 283 207 329Q222 329 251 362Q288 355 299 397L179 453L44 231Z','url(#hatch)')
  fore+=path('M97 120C262 41 391 137 438 180Q382 157 336 177Q289 192 289 227L275 256Q240 152 97 120Z',jade)
  fore+=path('M69 132C217 68 366 99 462 199Q393 149 315 179C272 195 288 263 243 275Q224 151 69 132Z','url(#hatch)',ink,2,.65)
  fore+=path('M71 134Q257 120 311 181Q288 194 278 231C264 178 153 122 71 134Z',silk)
  fore+=path('M163 96C355 52 454 182 641 233L641 271Q440 165 330 160Q276 102 163 96Z',ink)
  fore+=path('M238 84Q353 97 452 163Q348 107 280 119Q304 105 238 84Z','url(#band)')
  fore+=path('M93 253L145 232L171 260L143 272Z',jade)
  for(let d of [
    'M625 235C417 161 325 73 114 108',
    'M574 243Q329 130 62 134',
    'M403 189C238 131 198 157 84 195',
    'M521 247C356 173 199 178 90 221',
    'M516 248Q334 196 107 279',
    'M483 251Q297 232 131 335',
    'M553 277Q296 243 171 380',
    'M599 287Q344 261 225 427',
    'M561 306Q321 313 288 427'
  ])fore+=vein(d,3.2)
  fore+=path('M49 156C140 92 271 63 427 155C377 122 358 105 337 98Q163 35 45 123Z',ink)
  fore+=path('M65 137Q153 72 272 90Q143 89 65 154Z',gold)
  fore+=path('M80 139Q119 119 147 116Q113 128 97 145Z',flame)
  fore+=path('M143 111Q265 61 433 151Q343 110 243 103Q199 99 143 111Z','url(#band)')
  fore+=path('M285 189Q327 115 426 176Q370 156 285 189Z',flame,ink,2)
  fore+=path('M315 170Q334 148 387 163Q335 161 315 170',gold)
  fore+=path('M315 214Q349 167 477 208Q392 196 315 214Z','url(#band)',ink,3)
  fore+=path('M127 319Q171 339 189 368Q215 360 237 386Q263 368 300 387','none',silk,1.8)
  for(let p of [[92,180,7,15,-59],[116,216,7,16,-55],[131,265,9,20,-54],[162,311,10,19,-42],[200,350,10,19,-32],[242,375,10,16,-25],[276,378,7,11,-32]])fore+=mottles(...p)
  fore+=ocellus(222,218,57,26)
  fore+=path(front,'url(#scales)','none',1,.53)+pepper(70,75,443,315,1400,silk)
  fore+='</g>'+path(front,'none',aqua,2.1)
  let feeler=''
  const point=t=>[632-160*t+14*t*t,193-247*t+138*t*t+18*t*t*t]
  for(let i=3;i<44;i++){
    let t=i/45,[x,y]=point(t),a=Math.atan2(-247+276*t+54*t*t,-160+28*t),h=18*Math.sin(t*Math.PI)**.62
    for(let side of [-1,1]) {
      const dx=Math.cos(a+side*1.06)*h,dy=Math.sin(a+side*1.06)*h
      feeler+=path(`M${f(x)} ${f(y)}q${f(dx*.32)} ${f(dy*.68)} ${f(dx)} ${f(dy)}`,'none',i%4?gold:silk,1.4)
    }
  }
  let spine='M632 193'
  for(let i=1;i<=50;i++){let [x,y]=point(i/50);spine+=`L${f(x)} ${f(y)}`}
  feeler+=path(spine,'none',ink,4)+path(spine,'none',silk,2.1)+oval(486,102,3,3,gold)
  let torso=path('M641 162C609 163 613 191 588 209Q587 232 593 254Q603 274 596 364Q600 524 641 561Z',ink,ink,4)
  torso+=path('M641 183Q613 177 587 223Q624 197 641 206Z','url(#amber)')
  torso+=oval(617,178,10,11,ink,flame,2.5)+oval(617,174,3,3,silk)
  torso+=path('M641 190Q621 164 633 156Q628 176 641 177',gold)
  for(let i=0;i<9;i++){
    let y=448+i*12, w=35-i*2.9
    torso+=path(`M641 ${y}Q${640-w} ${y-15} ${640-w} ${y-36}Q${640-w+1} ${y+4} 641 ${y+19}Z`,i%2?jade:flame,ink,2)
    torso+=path(`M641 ${y+6}Q${640-w+5} ${y-6} ${640-w} ${y-23}`,'none',silk,1.8)
  }
  for(let i=0;i<110;i++){
    const x=588+52*rng(),y=180+42*rng()+.64*(640-x)
    torso+=path(`M${f(x)} ${f(y)}l${f(6*rng())} ${f(-7*rng()-3)}`,'none',[ink,silk,gold,jade][i%4],1.5)
  }
  const pair=g=>`<g>${g}</g><g transform="translate(1280 0) scale(-1 1)">${g}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 1280 720" stroke-linejoin="round" style="display:block">
     <defs>${defs}</defs>${pair(rear+fore+feeler)}${pair(torso)}
     ${oval(640,176,7,10,gold)}${oval(640,175,4,6,ink)}${oval(640,175,1.6,2,aqua)}
     ${path('M640 497l3 38 -3 27 -3 -27Z',silk)}
  </svg>`
}

function plate(){
  let s=37
  const rng=()=>(s=s*16807%2147483647)/2147483647
  let flakes=''
  for(let i=0;i<112;i++){
    let x=307+rng()*315,y=(i%2?244:378)+(rng()-.5)*24
    if(x<357)y=259+rng()*106
    if(x<356&&y>274&&y<353)continue
    if(x>585&&y>360)continue
    const r=.6+1.6*rng()
    flakes+=`M${Math.round(x)} ${Math.round(y)}l${r} -1 -1 ${2*r} -1 1Z`
  }
  let comb=''
  for(let i=-5;i<=5;i++) {
    const a=319+Math.abs(i)**1.95*.8,h=316+i*6
    comb+=`<path d="M${a} ${h}q7 ${i*1.4} ${36-Math.abs(i)*3} ${i*2.4}Q${a+6} ${h+4} ${a} ${h}" fill="${i===0?'#ffc676':'#75b9a7'}"/>`
  }
  const line=`${comb}<path d="M634 232Q591 210 524 222C444 235 395 210 337 231Q316 243 310 277Q331 205 422 230C507 251 550 199 634 232" fill="#bdab74"/>
     <path d="M642 224Q588 196 529 213Q578 204 601 219Z" fill="#57ab98"/>
     <path d="M300 285Q309 322 300 353Q322 324 300 285Z" fill="#55a79e"/>
     <path d="M300 300l4 19 -4 20 -4 -20Z" fill="#ecb166"/>
     <path d="M607 390C509 381 345 430 313 355Q330 418 470 402Z" fill="#c2ad71"/>
     <path d="M590 395Q501 400 407 427Q451 410 498 413Z" fill="#529e94"/>
     <path d="M349 393c-22 -8 -29 -17 -43 -36 10 24 18 32 43 36" fill="#de8149"/>
     <path d="${flakes}" fill="#ffca74" opacity=".69"/>`
  return `<svg width="100%" height="100%" viewBox="192 132 896 366" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style="display:block">
    <defs>
     <radialGradient id="plate"><stop stop-color="#071821"/><stop offset=".62" stop-color="#081b2a"/><stop offset=".82" stop-color="#091d2c" stop-opacity=".84"/><stop offset="1" stop-color="#0a2431" stop-opacity="0"/></radialGradient>
     <linearGradient id="shade"><stop stop-color="#061e2e"/><stop offset=".5" stop-color="#061928"/><stop offset="1" stop-color="#061e2e"/></linearGradient>
    </defs>
    <ellipse cx="640" cy="327" rx="414" ry="143" fill="url(#plate)"/>
    <ellipse cx="640" cy="435" rx="309" ry="56" fill="url(#plate)"/>
    <path d="M308 320C310 163 491 275 640 229C789 275 970 163 972 320Q968 413 839 396Q710 381 640 409Q570 381 441 396Q312 413 308 320" fill="url(#shade)"/>
    ${line}<g transform="translate(1280 0) scale(-1 1)">${line}</g>
    <path d="M625 231Q640 222 640 212Q640 222 655 231Q640 233 640 241Q640 233 625 231" fill="#f3bb71"/>
    <path d="M615 392Q638 391 640 382Q642 391 665 392Q642 393 640 402Q638 393 615 392" fill="#c2ad71"/>
  </svg>`
}

function clickCue(){
  return `<svg width="100%" height="100%" viewBox="270 210 740 210" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style="display:block;pointer-events:none">
    <path d="M613 377h54v28h-54Z" fill="#061928"/>
    <g fill="none" stroke="#f2c574" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M622 389h-6m10 -11 -5 -5m14 1v-5m10 10 5 -5"/>
      <path d="M631 385l8 26 5 -9 11 -3Z" fill="#f2c574"/>
    </g>
  </svg>`
}

module.exports=async({call,ref})=>{
  async function illustration(label,draw){
    await call('object.insert',{target:await ref('page'),kind:'shape',shapeType:'rectangle',label,index:0,x:0,y:0,width:1280,height:720,appearance:{fillColor:'#091c27',borderWidth:0}})
    const source=`${draw.toString()}
export function mount({root}){
  root.innerHTML=${draw.name}()
  return { update(){}, dispose(){ root.replaceChildren() } }
}`
    await call('object.update',{target:await ref(label),properties:{implementation:{kind:'source',language:'javascript',source}}})
  }
  const center={align:'center',verticalAlign:'middle'}
  await illustration('双尾夜蛾 · 手绘翅脉与鳞片',moonMoth)
  await illustration('星夜 · 月相',nightSky)
  await call('object.insert',{target:await ref('page'),kind:'text',label:'主题',text:'夜蛾观察',x:495,y:31,width:300,height:50,appearance:{...center,color:'#f6da9d',fontSize:24,letterSpacing:11,bold:true}})
  await call('object.insert',{target:await ref('page'),kind:'text',label:'英文题记',text:'MOTH WATCH',x:44,y:641,width:236,height:42,appearance:{...center,color:'#c5c69d',fontSize:15,fontFamily:'Georgia',letterSpacing:5}})
  await call('object.update',{target:await ref('stamp'),properties:{appearance:{color:'#d6d5aa'}}})
  await call('text.replace',{target:await ref('title'),content:'灯熄以后'})
  const shadows=[]
  for(let i=1;i<=10;i++)shadows.push({x:0,y:i,blur:0,color:['#ffd08a','#ffbc6a','#eca451','#e88d47','#cd673c','#773e34','#082434','#082434','#549e95','#2b696a'][i-1]})
  shadows.push({x:0,y:13,blur:7,color:'#030e18'})
  await call('object.compose',{
    target:await ref('title'),
    appearance:{...center,fontFamily:'SimSun',fontSize:112,letterSpacing:21,bold:true,color:'#ffecae',shadows},
    // 鳞粉由上至下逐渐剥落。遮罩、叠印都直接作用于原生字形。
    style:{cursor:'pointer',textIndent:'21px',WebkitTextStroke:'1px #ffedb4',
      maskImage:'linear-gradient(to bottom,#000 11%,rgba(0,0,0,.61) 45%,rgba(0,0,0,.25) 80%,transparent 97%),radial-gradient(ellipse 4.6px 5px at 3.5px -0.55px,#000 44%,rgba(0,0,0,.96) 54%,transparent 72%,transparent 78%,#000 98%)',
      maskSize:'100% 100%,7px 5px'},
    add:[
      {kind:'art',name:'鳞光 · 标题衬底',relation:'behind',padding:98,html:plate()},
      {kind:'art',name:'点击指针',relation:'front',padding:20,reveal:'until-click',html:clickCue()},
      {kind:'text',name:'点击提示',text:'点击标题，查看观察任务',relation:'below',gap:16,height:50,reveal:'until-click',appearance:{...center,fontSize:22,letterSpacing:3,color:'#f8d59a'}},
      {kind:'text',name:'观察任务',text:'先关掉手电，再看白布上停了几只蛾。',relation:'below',gap:16,height:50,reveal:true,appearance:{...center,fontSize:25,letterSpacing:1,color:'#fff0bf',bold:true}}
    ]
  })
}
