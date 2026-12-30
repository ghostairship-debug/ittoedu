// A fresh seed per build keeps the paper grain and plants stable across course renders.
export function coast(): { html: string; css: string; script: string } {
  const path = (d: string, c: string, more = '') =>
    `<path fill="${c}" d="${d}" ${more}/>`
  const line = (d: string, c: string, w = 2) =>
    path(d, 'none', `stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`)
  const dot = (x: number, y: number, r: number, c: string) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`
  const use = (s: string, x: number, y: number, k = 1, a = 0) =>
    `<g transform="translate(${x} ${y}) rotate(${a}) scale(${k})">${s}</g>`
  const rep = (n: number, f: (i: number) => string) => Array.from({length: n}, (_, i) => f(i)).join('')
  let seed = 873
  function rand(n: number) {
    seed = seed * 16807 % 2147483647
    return Math.floor(seed / 2147483647 * n)
  }

  // The scenery fills the frame. Each subject fits its own box without distorting or cropping.
  const backdrop = '<svg width="100%" height="100%" viewBox="0 0 1200 540" preserveAspectRatio="none">'
  function frame(x: number, y: number, width: number, height: number, align = 'xMidYMax') {
    return `<svg x="${x/12}%" y="${y/5.4}%" width="${width/12}%" height="${height/5.4}%" viewBox="${x} ${y} ${width} ${height}" preserveAspectRatio="${align} meet" overflow="visible">`
  }
  const milk='#fff7dc',navy='#163f58',red='#ed523b',yellow='#ffbd39';
  const cloud=path('M0 0Q3 -12 22 -10C24 -25 37 -33 50 -29C62 -68 121 -62 128 -25Q152 -29 161 -11Q192 -11 198 0L149 2L133 1L76 4Z','#fffdf0')+path('M9 1L184 -3L162 4L68 8Z','#d4f3e6');
  const tree=path('M-2 0L-1 -28L2 -29L2 0Z',navy)+path('M0 -8 Q-21 -8 -10 -41Q-2 -77 3 -64Q26 -9 0 -8','#12595b')+path('M1 -65 Q-22 -10 -3 -11Z','#278274')+line('M0 -8L0 -36M0 -20L6 -28',navy,1.7);
  function house(x: number, y: number, k: number, c=red){
   return use(path('M-34 -1L-33 -36L-12 -56L29 -45L36 -2Z',milk)+path('M8 -2L7 -36L33 -37L36 -2Z','#efbd88')+path('M-39 -33L-15 -61L19 -60L41 -34L5 -34L-15 -54L-33 -33Z',c)+path('M-22 -1V-23H-10V-1M-4 -24H3V-13H-4M16 -24H24V-14H16',navy)+dot(-15,-39,4,navy)+line('M-10 -57L17 -56','#ffad65',2),x,y,k);
  }
  const gull=path('M-32 -7Q-16 -13 0 -1Q12 -17 31 -14Q10 -9 1 6Q-12 -5 -32 -7Z',navy);
  const sea = rep(75, () => {
    const x = rand(1190), y = 303 + rand(239), w = 10 + rand(53)
    return path(`M${x} ${y}l${w} -2l${rand(17)} 2l-${w} ${1+rand(4)}Z`, ['#cbfff0','#fff9db','#027c98','#68e3d1'][rand(4)])
  })
  const leaves=rep(12,i=>use(path('M0 0Q-18 -24 -2 -68Q15 -43 0 0Z',['#0b5c66','#278875','#73b659','#bcd859'][rand(4)])+line('M0 0L-2 -42','#124d56',1.3),rand(130),-rand(40),.45+rand(9)/10,i*11-54));
  const html = `<svg xmlns="http://www.w3.org/2000/svg" class="coast" aria-hidden="true">
<defs>
<linearGradient id="ccSky" x2="0" y2="1"><stop stop-color="#68d6e9"/><stop offset=".68" stop-color="#b9efe6"/><stop offset="1" stop-color="#fff5cd"/></linearGradient>
<linearGradient id="ccSea" x2=".15" y2="1"><stop stop-color="#67dfce"/><stop offset=".45" stop-color="#0eb3bb"/><stop offset="1" stop-color="#096b98"/></linearGradient>
<linearGradient id="ccBeam"><stop stop-color="#fff8a4" stop-opacity="0"/><stop offset="1" stop-color="#fff693"/></linearGradient>
<linearGradient id="ccLate" x2="0" y2="1"><stop stop-color="#8270bf"/><stop offset=".66" stop-color="#ff9b72"/><stop offset="1" stop-color="#ffeb8e"/></linearGradient>
<linearGradient id="ccRose" x2="0" y2="1"><stop stop-color="#ffb978"/><stop offset=".43" stop-color="#ef8584"/><stop offset="1" stop-color="#354986"/></linearGradient>
<filter id="ccFiber" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".63" stitchTiles="stitch" numOctaves="3"/><feColorMatrix values="0 0 0 0 .18 0 0 0 0 .14 0 0 0 0 .05 .7 .7 .7 0 -.88"/></filter>
<pattern id="ccPaper" width="167" height="167" patternUnits="userSpaceOnUse"><rect width="167" height="167" filter="url(#ccFiber)" opacity=".28"/><g opacity=".26">${rep(82,()=>line(`M${rand(167)} ${rand(167)}l${1+rand(4)} ${rand(5)-2}`,milk,.9))}</g></pattern>
</defs>
${backdrop}
<path fill="url(#ccSky)" d="M0 0H1200V304H0Z"/>
<path class="coast-late" fill="url(#ccLate)" d="M0 0H1200V302H0Z"/>
</svg>
${frame(142,4,252,232,'xMidYMid')}
<g class="coast-sun">
${dot(268,113,90,'#fff3ac45')+dot(268,113,73,'#fff5a990')+dot(268,113,62,'#ffce47')+dot(266,110,58,'#ffe465')}
${rep(13,i=>use(line('M0 -83L0 -96',milk,3),268,113,1,i*360/13))}
</g>
</svg>
${backdrop}
<g class="coast-cloud">
${use(cloud,-43,113,1.19)+use(cloud,148,163,.91)+use(cloud,385,78,.68)+use(cloud,603,168,1.37)+use(cloud,1040,93,1.2)}
</g>
<path fill="#82c9bf" d="M0 239L128 185L206 245L314 220L371 233L427 218L495 234L535 248L676 188L702 192L752 221L888 200L1200 264V308H0Z"/>
<path fill="#54adae" d="M0 201L100 229L195 220L282 251L359 240L436 265L501 272L568 266L740 220L804 250L964 233L1200 267V308H0Z"/>
<path fill="#2a8993" d="M453 293Q512 269 562 276L617 255L654 252L699 261L740 259L850 296Z"/>
<path fill="url(#ccSea)" d="M0 285L456 284L774 286L1200 284V540H0Z"/>
<path class="coast-rose" fill="url(#ccRose)" d="M0 285L456 284L774 286L1200 284V540H0Z"/>
<g class="coast-glints" fill="#fff6ac" opacity=".71">
<path d="M245 289L319 288L305 292H247ZM212 297H303L279 301H231ZM235 311L303 308L317 311L258 315ZM263 323H333L321 326L246 327Z"/>
<path d="M214 338L266 336L277 339L218 342ZM247 356L306 350L311 354L269 359ZM285 381L321 379L316 382L282 385Z"/>
</g>
<path fill="#9bcd62" d="M0 147Q78 160 161 239L281 288L303 302H0Z"/>
<path fill="#41986b" d="M0 181L59 192L130 248L210 259L304 301H0Z"/>
</svg>
${frame(0,98,125,143)}
${use(tree,32,220,1.6)+use(tree,61,225,1.1)+house(111,239,.75)}
</svg>
${frame(127,195,77,68)}
${use(tree,149,253,.72)+house(176,261,.47,yellow)}
</svg>
${backdrop}
<path fill="#196f70" d="M0 201L34 217L84 229L119 254L222 270L278 293L330 296L347 307L143 315L100 331L0 336Z"/>
<path fill="#124965" d="M0 254L59 274L125 283L157 305L226 310L203 317L84 335L0 338Z"/>
<path fill="#b5d754" d="M637 315Q770 233 907 237Q1090 222 1200 161V355Z"/>
</svg>
${frame(720,179,175,111)}
${use(tree,790,277,.86)+use(tree,807,274,1.03)+house(845,270,.91)+house(752,289,.62,'#eb7640')+use(tree,883,266,.76)}
</svg>
${frame(1045,76,155,172)}
${use(tree,1134,228,1.7)+use(tree,1180,219,2.1)+house(1127,243,.96)}
</svg>
${backdrop}
<path fill="#70b755" d="M670 309Q733 272 806 275L968 249L1128 236L1200 199V355Z"/>
<path fill="#fff1ad" d="M749 304Q814 267 920 269L964 249H982L949 274Q822 276 790 301Z"/>
</svg>
<g class="coast-tower">
${frame(888,24,178,231)}
<g transform="translate(977 252)">
<path class="coast-beam" fill="url(#ccBeam)" d="M-5 -153L-454 -241L-409 -82L-7 -141Z"/>
<path fill="#458658" d="M-50 0L112 -4L18 8Z"/>
<path fill="#fff6d8" d="M-48 1L-27 -122L27 -122L48 0L14 3Z"/>
<path fill="#ef5037" d="M-42 -34L-37 -67L37 -67L43 -36Z M-32 -96L-28 -124H28L32 -95Z"/>
<path fill="#ae482e" opacity=".34" d="M12 -122H27L48 0L14 3L22 -31Z"/>
<path fill="#163f58" d="M-12 2V-20Q-3 -34 9 -21V2ZM-37 -119L-40 -128H40L36 -119ZM-24 -128V-166H24V-128Z"/>
<path fill="#ffdd56" d="M-19 -132V-162H18V-132Z"/>
${dot(-3,-146,11,'#fffadb')+line('M-13 -165V-130M10 -165V-130M-39 -127V-139H37V-127M-33 -139V-127M31 -139V-127M0 -178V-205',navy,3)}
<path fill="#df4236" d="M-37 -164L0 -190L35 -166L34 -163Z"/>
<path fill="#ff7954" d="M-34 -165L0 -190L-9 -165Z"/>
${dot(0,-204,4,yellow)+dot(-5,-82,8,navy)+dot(-5,-82,4,'#75d6e1')}
</g>
</svg></g>
${backdrop}
<path fill="#25896a" d="M658 310L780 284L873 292L986 267Q1015 247 1064 260L1139 229L1200 224V356Z"/>
<path fill="#145368" d="M610 321L627 307L662 300L687 305L738 290L789 295L838 314L856 295L929 274L988 286L1052 272L1117 248L1180 241L1200 251V371L984 365L872 344L811 343L781 320Z"/>
<path fill="#327780" d="M627 307L661 300L688 305L654 310L640 319H617ZM861 295L928 274L985 286L915 290L878 320L844 322ZM1025 300L1052 272L1117 248L1084 276L1043 300L1006 351Z"/>
<path fill="#0e4057" d="M915 354L962 305L1025 303L1003 314L972 357ZM1087 365L1132 312L1167 313L1200 288V371Z"/>
<path fill="#baf9df" d="M596 321L809 317L837 335L981 353L1157 365L1200 358V379L1048 376L830 343L785 325L641 327Z"/>
<g opacity=".8">
${rep(15,i=>use(path('M0 0Q-7 -10 -8 -14Q-1 -13 2 -4Q3 -14 11 -16L6 -1Z','#88b951'),903+i*20,283-2.1*i,.65+rand(5)/11))}
</g>
<g class="coast-wave" opacity=".66">${sea}</g>
</svg>
${frame(369,43,318,152,'xMidYMid')}
<g class="coast-birds">${use(gull,533,130,1.06,-7)+use(gull,589,102,.71,17)+use(gull,490,92,.56,-19)}</g>
</svg>
${frame(750,35,197,105,'xMidYMid')}
<g class="coast-birds coast-far">${use(gull,823,80,.61)+use(gull,853,109,.48,-12)}</g>
</svg>
<g class="coast-boat">
${frame(109,202,400,266)}
<g transform="translate(309 447)">
<path fill="#046384" opacity=".72" d="M-149 2Q-36 -14 118 -4L87 4L134 9L15 16L-72 14L-47 9Z"/>
<g class="coast-rock">
<path fill="#fff7dc" d="M-20 -213Q-105 -142 -121 -64L-20 -77Z"/>
<path fill="#f75637" d="M-24 -209Q-54 -184 -77 -153L-24 -162ZM-96 -125L-24 -137V-111L-109 -99Z"/>
<g class="coast-flag">
<path fill="#d44130" d="M-18 -220L-76 -215L-60 -204L-73 -193L-18 -200Z"/>
</g>
${line('M-14 -222L-13 -28M-124 -63L-16 -75',navy,5)+dot(-14,-221,5,yellow)}
<path fill="#dc9e4d" d="M-6 -204Q84 -124 113 -54L-6 -67Z"/>
<path fill="#fffcde" d="M-7 -207Q88 -120 112 -60L-8 -71Z"/>
<path fill="#ffbd39" d="M-3 -202Q76 -99 69 -66L112 -60Q90 -124 -3 -202Z"/>
<path fill="#ff8a2b" d="M59 -124Q95 -89 106 -61L87 -64Z"/>
${line('M-6 -200L130 -26M-17 -199L-130 -29',navy,1.7)}
<path fill="#ffb633" d="M-85 -28L-78 -51L-37 -51L-30 -26Z"/>
<path fill="#133f57" d="M-86 -48L-83 -55L-34 -56L-32 -50ZM-74 -34L-73 -44H-61V-34ZM-56 -34V-44H-44V-34Z"/>
${dot(27,-48,11,'#f8bd81')+dot(32,-49,1.8,navy)}
<path fill="#163f58" d="M16 -42Q7 -57 23 -58L36 -54L23 -52L21 -43Z"/>
<path fill="#eb4d39" d="M11 -53Q15 -71 34 -61L38 -54L44 -52ZM15 -40L35 -41L42 -25H12Z"/>
<path fill="#153e54" d="M-135 -40Q-16 -28 139 -44Q104 -3 73 0H-93Q-120 -8 -135 -40Z"/>
<path fill="#e85132" d="M-135 -40Q-16 -28 139 -44L131 -35Q-11 -19 -132 -31ZM-113 -10L100 -10L78 0H-93Z"/>
${rep(6,i=>dot(i*34-84,-21,4,milk))}
${dot(-53,-23,12,milk)+dot(-53,-23,6,navy)+path('M-57 -36H-50V-29H-57ZM-57 -17H-50V-11H-57ZM-66 -26H-59V-20H-66ZM-47 -26H-41V-20H-47Z',red)}
</g>
${line('M-196 -2L-119 -7L-85 1L-43 -1M59 1L93 -4L111 -13L139 -11M-134 9L-76 11M10 14L82 12',milk,4)}
</g></svg></g>
${backdrop}
<g class="coast-wave">
${rep(8,i=>use(path('M0 0Q32 -12 67 -4Q99 3 151 -5Q109 11 66 3Q26 -3 0 0Z','#75e6d2'),i*161-10,483+rand(42),1.18))}
</g>
<path fill="#10465c" d="M0 404L81 434L114 503L171 492L233 540H0ZM947 540L1012 508L1094 505L1124 452L1200 430V540Z"/>
${use(leaves,-14,524,1.27)+use(leaves,1074,550,1.5,-14)}
${rep(16,i=>{const x=i<8?rand(149):1090+rand(115),y=457+rand(75);return dot(x,y,rand(5)+3,i%3?yellow:'#ff7854')})}
</svg>
<rect width="100%" height="100%" fill="url(#ccPaper)" pointer-events="none"/>
</svg>`
  const css = `
.coast{display:block;width:100%;aspect-ratio:1200/540;overflow:hidden}
.coast .coast-boat{transform:translateX(calc(var(--cc-time,0)*29%))}
.coast .coast-late{opacity:calc(var(--cc-time,0)*.85)}
.coast .coast-rose{opacity:calc(var(--cc-time,0)*.48)}
.coast .coast-beam{opacity:.55}
.coast .coast-sun{transform:translate(calc(113px * var(--cc-time,0)),calc(53px * var(--cc-time,0)))}
.coast .coast-glints{transform:translateX(calc(113px * var(--cc-time,0)))}
[data-stageview=landmarks] .coast .coast-boat{transform:translate(calc(37% + var(--cc-time,0)*9%),3%)}
[data-stageview=landmarks] .coast .coast-tower{transform:translate(7%,-2%)}
[data-stageview=landmarks] .coast .coast-birds:not(.coast-far){translate:-82px 25px}
@media (prefers-reduced-motion:no-preference){
 .coast :is(.coast-boat,.coast-sun,.coast-glints){transition:transform 1.4s ease-in-out}
 .coast :is(.coast-late,.coast-rose){transition:opacity 1.4s ease-in-out}
 .coast .coast-cloud{animation:ccCloud 21s ease-in-out infinite alternate}
 .coast .coast-flag{transform-origin:-18px -210px;animation:ccFlag 1.7s ease-in-out infinite alternate}
 .coast .coast-rock{transform-origin:0 0;animation:ccRock 3.8s ease-in-out infinite alternate}
 .coast .coast-birds{animation:ccFly 15s ease-in-out infinite alternate}
 .coast .coast-far{animation-duration:9s;animation-direction:alternate-reverse}
 .coast .coast-beam{animation:ccLight 5s ease-in-out infinite}
 .coast .coast-wave{animation:ccWave 4.5s ease-in-out infinite alternate}
}
@keyframes ccCloud{to{transform:translateX(37px)}}
@keyframes ccFlag{from{transform:skewY(-6deg)}to{transform:skewY(7deg)}}
@keyframes ccRock{from{transform:translateY(3px) rotate(-2deg)}to{transform:translateY(-3px) rotate(2deg)}}
@keyframes ccFly{0%{transform:translate(-52px,12px)}50%{transform:translate(0,-14px)}100%{transform:translate(60px,3px)}}
@keyframes ccLight{0%,100%{opacity:.03}45%,54%{opacity:.84}}
@keyframes ccWave{from{transform:translate(-9px,-2px)}to{transform:translate(9px,3px)}}
`
  const script = `
function paintSetting(progress){
  const art = document.querySelector('.world.bay .picture > .coast')
  if (!art) return
  const step = Math.max(0,Math.min(1,progress))
  art.style.setProperty('--cc-time',String(step))
}
`
  return {html, css, script}
}
