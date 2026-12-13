module.exports=async({call,ref})=>{
  let seed=731;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  const f=n=>Math.round(n*10)/10;
  const series=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
  const svg=(w,h,s)=>`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${w} ${h}" width="100%" height="100%" style="display:block" preserveAspectRatio="none">${s}</svg>`;
  const path=(d,stroke,width=1,opacity=1,fill='none')=>`<path d="${d}" stroke="${stroke}" fill="${fill}" stroke-width="${width}" opacity="${opacity}"/>`;
  const area=(d,fill,alpha=1)=>path(d,'none',0,alpha,fill);
  const use=(id,t='',opt='')=>`<use xlink:href="#${id}" transform="${t}" ${opt}/>`;
  const oval=(x,y,rx,ry,fill,stroke='none',w=0,opt='')=>`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${w}" ${opt}/>`;
  const stops=s=>s.map(([t,c])=>`<stop offset="${t}%" stop-color="${c}"/>`).join('');
  const dark='#051723',blue='#113847',turq='#358987',sea='#7ad3b3',copper='#d2733f',gold='#f4bb65',ivory='#fff1b9';
  function stars(n,w,h){
    let dots=['','','',''];
    for(let i=0;i<n;i++) {
      let x=f(rand()*w), y=f(rand()*h), j=Math.floor(rand()*4)
      dots[j]+=`M${x} ${y}h.2`
    }
    return `<g stroke-linecap="round">${dots.map((d,i)=>path(d,[ivory,sea,ivory,gold][i],[.7,1,1.8,2.5][i],[.66,.62,.35,.55][i])).join('')}</g>`;
  }
  const flare=(x,y,r)=>`<g transform="translate(${x} ${y}) scale(${r})"><path fill="${ivory}" d="M0 -1.3Q.08 -.1 1 0 Q.08 .1 0 1.3Q-.08 .1 -1 0Q-.08 -.1 0 -1.3Z"/></g>`;
  const antenna=()=>{
    const arc=t=>[625-104*t-53*t*t,151-228*t+144*t*t];
    let fronds=['','',''];
    for(let j=1;j<=52;j++) {
      let t=j/53, [x,y]=arc(t),dx=-104-106*t,dy=-228+288*t,n=Math.sqrt(dx*dx+dy*dy);
      dx/=n;dy/=n;
      for(let k of [-1,1]){
        let l=Math.sin(Math.PI*t)**.77*(k<0?26:19)*(rand()*.3+.82);
        let X=dy*k*l,Y=-dx*k*l;
        fronds[j%3]+=`M${f(x)} ${f(y)}q${f(X*.75)} ${f(Y*.75)} ${f(X+dx*l*.64)} ${f(Y+dy*l*.64)}`
      }
    }
    let d="M625 151Q573 37 468 67";
    return path(d,dark,6)+fronds.map((s,i)=>path(s,[gold,'#d48a4d',ivory][i],1.7)).join('')+path(d,gold,2.5)+oval(468,67,3,2.6,ivory)
  }
  const fore="M631 196 C522 166 427 87 277 62 C177 45 62 26 40 53 Q26 68 43 95 C63 126 63 139 64 162 Q64 196 84 213 Q76 244 108 265 Q100 294 137 311 Q139 342 177 350 Q186 380 222 377 Q248 405 283 387 Q319 402 341 373 Q383 382 411 351 C457 344 531 302 631 250Z"
  const hind="M608 246 C441 197 251 213 155 302 Q81 363 72 429 Q67 463 90 473 Q82 509 116 518 Q125 552 163 550 Q181 585 221 573 Q247 599 277 582 Q312 599 350 579 C397 597 414 675 515 680 C440 654 436 555 415 525 Q443 520 453 488 Q487 488 490 449 Q535 454 544 420 L614 328Z"
  const veins=(ends,root,curvature)=>{
    let d=ends.map(([x,y])=>{
      let [a,b]=root, dx=x-a,dy=y-b
      return `M${a} ${b} Q${f(a+dx*.66+dy*curvature)} ${f(b+dy*.66-dx*curvature)} ${x} ${y}`
    }).join('')
    return path(d,dark,6,.68)+path(d,sea,.95,.53);
  };
  const spots=(ps)=>ps.map(([x,y,a,k],i)=>`<g transform="translate(${x} ${y}) rotate(${a}) scale(${k})">
    <path fill="${dark}" d="M-9 0Q-3-18 0-27Q2-14 9 0Q0 16-9 0Z"/>
    <path fill="${i%3==1?gold:sea}" d="M-6 0Q0-6 0-15Q1-6 6 0Q0 9-6 0Z"/>
    <circle cy="12" r="2.2" fill="${ivory}"/></g>`).join('')
  const rosette=(large)=>`<g transform="translate(${large?'215 459) rotate(-29) scale(1.1)':'234 208) rotate(23) scale(.77)'}">
    ${oval(0,0,76,65,blue,dark,2)}
    ${oval(0,0,73,60,'none',sea,6,'stroke-dasharray="1.4 2.3" opacity=".85"')}
    ${oval(0,0,66,54,dark,gold,1.7)}
    ${oval(0,-2,59,49,copper)}
    ${oval(0,2,56,42,gold)}
    ${oval(3,-5,53,41,dark)}
    ${oval(3,-6,42,33,blue,sea,1)}
    ${oval(6,-8,38,29,dark)}
    ${area("M-29 1 C-4 -8 10 -32 33 -17 C11 -16 -2 14 -29 1Z",ivory)}
    ${area("M-29 5 Q8 14 36 -13 Q11 30 -29 5Z",turq)}
    ${oval(-19,-14,3.3,3.3,ivory)}
    ${oval(-26,-10,1.6,1.6,gold)}
    ${oval(0,0,81,70,'none',sea,1.4,'stroke-linecap="round" stroke-dasharray=".3 4"')}
  </g>`
  const backWing=`<g clip-path="url(#hindcut)">
    ${area(hind,'url(#greenfade)')}
    ${path(hind,dark,33)}
    ${path(hind,turq,19)}
    ${path(hind,gold,5)}
    ${area("M113 348 Q74 470 177 524 Q247 562 339 533 C425 509 420 654 515 680 C408 664 419 545 330 559 Q197 611 106 487 Q66 431 113 348Z",dark)}
    ${path("M113 348 Q74 470 177 524 Q247 562 339 533 C425 509 420 654 515 680",sea,5)}
    ${path("M99 367 Q69 465 159 524 Q241 575 339 544 C425 518 420 654 515 680",gold,1.8)}
    ${area("M115 323Q86 420 176 490Q245 533 307 462 Q342 419 394 405 Q340 444 312 492 Q238 551 148 491Q81 441 115 323",turq)}
    ${veins([[63,473],[104,517],[153,554],[221,576],[277,585],[329,583],[375,594],[422,551],[459,493]],[585,257],.12)}
    ${path("M127 347Q122 405 152 418 Q216 432 268 416 Q321 402 357 363",sea,2)}
    ${spots([[94,448,84,.7],[117,489,63,.8],[146,522,46,.96],[196,550,28,1],[250,558,11,1.1],[305,558,-24,.9],[361,553,-36,.8],[396,568,-43,.6]])}
    ${rosette(true)}
    ${area(hind,'url(#grainlines)',.42)}
  </g>${path(hind,dark,3.3)}${path(hind,sea,1.65,.6)}`;
  const foreWing=`<g clip-path="url(#forecut)">
    ${area(fore,'url(#frontfade)')}
    ${area("M29 33 Q344 49 551 178 Q296 75 37 82Z",dark)}
    ${path("M54 52 C136 45 348 79 460 134",gold,2.7)}
    ${area("M34 55 C196 90 314 178 354 274 Q386 328 437 320 Q327 385 242 350 C134 302 82 190 34 55Z",turq)}
    ${path("M119 51 Q275 91 338 183 T561 266",dark,10)}
    ${path("M119 51 Q275 91 338 183 T561 266",sea,3)}
    ${path("M123 65 Q266 103 323 191 T543 284",gold,1.2)}
    ${area("M53 54 C128 113 109 198 172 257 Q230 313 349 319 Q242 321 177 285 Q101 252 53 54Z",dark)}
    ${area("M47 55 C114 132 99 222 174 287 Q238 349 371 330 Q241 377 151 303 C74 248 97 156 47 55Z",sea)}
    ${path("M48 61 C116 141 87 232 175 302 Q221 347 359 339",blue,3)}
    ${path("M43 52 C104 161 93 246 167 309 Q237 373 347 345",gold,4)}
    ${path("M43 63 C108 222 104 373 337 356",dark,10)}
    ${path(fore,dark,25)}
    ${path(fore,turq,14)}
    ${path(fore,gold,5)}
    ${veins([[56,63],[59,126],[68,172],[84,214],[108,265],[137,314],[176,350],[222,378],[283,394],[342,384],[399,374]],[622,235],-.076)}
    ${path("M51 58C169 94 298 172 382 196Q496 229 602 221",dark,6)}
    ${path("M51 58C169 94 298 172 382 196Q496 229 602 221",sea,1.3)}
    ${spots([[70,112,109,.59],[83,166,96,.83],[105,221,85,.78],[131,269,70,.87],[166,308,52,1.05],[206,340,37,1.13],[255,358,13,1.24],[308,362,-8,.87]])}
    ${spots([[143,100,120,.88],[179,114,125,.82],[216,129,126,.7],[253,147,130,.58],[291,172,135,.48]])}
    ${rosette(false)}
    ${area(fore,'url(#grainlines)',.49)}
  </g>${path(fore,dark,3.2)}${path(fore,sea,1.6,.74)}`;
  const head=`<path d="M644 282Q574 233 604 182L591 155Q594 138 616 135L628 125L630 130L642 121Z" fill="${dark}"/>
    ${path("M615 171L576 139L548 141L528 129",gold,2.4)}
    ${path("M615 192L563 176L522 180L492 169",sea,2.3)}
    ${path("M615 198 Q549 184 511 207L473 207",gold,2.4)}
    ${oval(612,155,10,13,copper,dark,4)}${oval(611,154,7,10,dark)}${oval(608,151,2,3,ivory)}
    ${area("M643 123L635 132L632 126L623 140L620 136L623 152Q628 165 642 167Z",gold)}
    ${area("M644 174L632 166L630 173L623 164L622 169L613 161L614 171L606 165L608 183L597 179L604 198L591 192L599 204L586 204L599 214L590 217L604 224L601 233L613 240L642 242Z",copper)}
    ${series(8,j=>series(8,i=>{
      let x=639-i*(3+j*.4),y=165+j*8-i*1.4+rand()*4;
      return path(`M${f(x)} ${f(y)}l${f(-i*.9)} ${f(6+rand()*7)}`,[dark,gold,sea,ivory,turq][(j+Math.floor(rand()*2))%5],1.9)
    }))}
    ${antenna()}`
  const canvas=svg(1280,720,`
  <defs>
    <radialGradient id="night" cx=".5" cy=".35" r=".72">${stops([[0,'#124352'],[56,'#092638'],[100,'#030d1d']])}</radialGradient>
    <linearGradient id="greenfade" x1="0" x2="1" y1=".72" y2=".1">${stops([[0,turq],[34,'#165864'],[56,blue],[78,dark]])}</linearGradient>
    <linearGradient id="frontfade" x1="0" x2="1" y1=".1" y2=".45">${stops([[0,'#277578'],[35,'#165664'],[63,blue],[100,dark]])}</linearGradient>
    <linearGradient id="moon" x1=".3" x2=".6" y1="0" y2="1">${stops([[0,ivory],[40,gold],[95,copper]])}</linearGradient>
    <pattern id="grainlines" patternUnits="userSpaceOnUse" width="8" height="9" patternTransform="rotate(-65)">
      ${path("M2 0q-1 2 0 5M6 4q-1 2 0 5",dark,1.4)}
      ${path("M3 1v3M7 5v3",ivory,.7,.68)}
    </pattern>
    <pattern id="dust" patternUnits="userSpaceOnUse" width="272" height="265">${stars(148,272,265)}</pattern>
    <clipPath id="forecut"><path d="${fore}"/></clipPath>
    <clipPath id="hindcut"><path d="${hind}"/></clipPath>
    <g id="wings">${backWing}${foreWing}${head}</g>
    <filter id="silk" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency=".66" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
  </defs>
  <rect width="1280" height="720" fill="url(#night)"/>
  <rect width="1280" height="720" fill="url(#dust)" opacity=".57"/>
  ${oval(640,310,338,338,'none',sea,1,'opacity=".38"')}
  ${oval(640,310,322,322,'none',sea,2,'stroke-dasharray="1 7" opacity=".52"')}
  ${oval(640,310,305,305,'none',gold,.9,'opacity=".72"')}
  ${oval(640,145,107,107,'none',gold,1.25,'stroke-dasharray="1 4"')}
  ${oval(640,145,97,97,'none',gold,1.25)}
  ${oval(640,145,84,84,'url(#moon)')}
  ${oval(640,145,80,80,'none',dark,.6,'opacity=".62"')}
  ${use('wings')}${use('wings','translate(1280 0) scale(-1 1)')}
  ${[[77,282,7],[367,48,5],[532,24,4],[25,405,4],[1060,622,6],[965,41,7],[1210,295,5],[151,635,9],[525,551,7],[712,522,5],[442,602,4],[817,589,6],[615,687,4],[1255,555,7]].map(s=>flare(...s)).join('')}
  ${oval(640,615,25,25,dark,gold,1)}
  ${area("M641 598A17 17 0 1 0 655 625Q629 628 641 598",gold)}
  ${flare(649,610,6)}
  <rect width="1280" height="720" filter="url(#silk)" opacity=".19" style="mix-blend-mode:soft-light"/>
  `);
  const ground=svg(920,390,`
    <defs>
      <radialGradient id="velvet"><stop offset="0" stop-color="#071522"/><stop offset=".70" stop-color="#061928"/><stop offset="1" stop-color="#081e2d" stop-opacity="0"/></radialGradient>
      <g id="halfsign">
        ${area("M420 68 Q319 68 240 55 Q168 38 102 59 Q157 56 169 67 Q119 70 65 112 Q95 101 107 105 Q63 133 37 156 Q69 155 100 171 Q68 180 63 188 Q100 189 137 212 Q104 217 89 239 Q121 225 164 244 Q130 246 93 277 Q123 263 145 266 Q123 282 116 298 Q135 291 175 306 Q235 332 305 321 Q365 315 420 339Z","#071926",.98)}
        ${path("M115 152Q83 152 58 121Q49 108 59 102Q71 98 72 111Q71 118 66 116",gold,1.9)}
        ${path("M115 158 Q80 158 51 190 Q46 198 49 202",sea,1.5)}
        ${path("M54 153H96Q118 153 141 140",gold,1.1)}
        ${flare(51,153,8)}
        ${oval(33,153,2,2,gold)}
        ${path("M157 230 Q249 250 401 243",sea,1.4)}
      </g>
    </defs>
    <g transform="translate(40 40)"><ellipse cx="420" cy="166" rx="390" ry="147" fill="url(#velvet)"/>
    ${use('halfsign')}${use('halfsign','translate(840 0) scale(-1 1)')}${flare(420,243,7)}${flare(152,284,6)}${flare(688,284,6)}</g>
  `);
  // Title scales. Each miniature fan has a rib, serrated tip and a cast shadow.
  const tile=svg(100,124,`
    <defs>
      <pattern id="sc" width="12" height="12" patternUnits="userSpaceOnUse">
        ${[[0,6],[6,0],[12,6],[6,12],[0,-6],[12,-6]].map(([x,y])=>`<g transform="translate(${x} ${y})"><path d="M0 -3 Q-5 1 -5 5L-2 7L-1 6L0 8L1 6L2 7L5 5Q5 1 0 -3Z" fill="#fff9cc" stroke="#a54c29" stroke-width=".85"/><path d="M0 0V5 M-1 0L-3 4 M1 0L3 4" stroke="#d68935" stroke-width=".9"/></g>`).join('')}
      </pattern>
    </defs>
    <path fill="url(#sc)" opacity=".58" d="M0 0H100V124H0Z"/>
    ${path("M-4 103Q29 94 53 53T110 12M29 81Q60 86 84 68M44 66Q29 44 40 15",copper,1.5,.65)}
    ${path("M-4 100Q29 91 53 50T110 9M29 78Q60 83 84 65M44 63Q29 41 40 12",ivory,1.9)}
    ${oval(71,91,10,7,copper,gold,2,'transform="rotate(-25 71 91)"')}
    ${oval(72,90,6,4,blue)}
    ${oval(70,89,3,1.8,ivory)}
  `);
  const typeface='"Microsoft YaHei", "PingFang SC", sans-serif';
  const common={align:'center',verticalAlign:'middle',fontFamily:typeface,bold:true};
  await call('text.replace',{target:await ref('title'),content:'灯熄以后'});
  await call('object.compose',{
    target:await ref('title'),
    appearance:{...common,fontSize:112,color:ivory,letterSpacing:16},
    style:{textIndent:'16px',WebkitTextStroke:'1.5px #fff2bd',filter:'drop-shadow(0px 3px 0px #ad5532) drop-shadow(0px 6px 0px #0a101d)'},
    paint:{clip:'text',base:'linear-gradient(180deg,#fffefe 6%,#fff3bd 46%,#ffcc5d 70%,#e07d39 90%)',tile,size:[100,124]},
    add:[
     {kind:'art',relation:'canvas',name:'月下的双栉触角夜蛾',html:canvas},
     {kind:'art',relation:'behind',padding:110,name:'独立衬底 · 双翅暗纹',html:ground},
     {kind:'text',relation:'below',gap:16,height:56,name:'观蛾提示',text:'点击标题，开始夜蛾观察',appearance:{...common,color:'#a7e6c9',fontSize:23,letterSpacing:3},reveal:'until-click'},
     {kind:'text',relation:'below',gap:16,height:56,name:'白布观察任务',text:'先关掉手电，再看白布上停了几只蛾。',appearance:{...common,color:'#ffedbf',fontSize:28,letterSpacing:1},reveal:true}
    ]
  });
  await call('object.update',{target:await ref('stamp'),properties:{appearance:{fontSize:20,bold:true,color:'#9ad1bc',letterSpacing:3}}});
}

