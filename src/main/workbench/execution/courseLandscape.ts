// Only a supplied clock hour drives the illustrative light cycle.
export function landscape() {
  const grove = (trees:[number,number,number][]) => trees.map(([x,y,h]) =>
    `<use href="#alp-fir" transform="translate(${x} ${y}) scale(${(h / 100).toFixed(2)})"/>`).join('')

  const html = `<svg class="r-alp" viewBox="0 0 520 212" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
<defs>
  <linearGradient id="alp-sky" x2="0" y2="1">
    <stop stop-color="#388fa7"/><stop offset=".35" stop-color="#99d3d5"/>
    <stop offset=".69" stop-color="#ffe8ae"/><stop offset="1" stop-color="#ee864c"/>
  </linearGradient>
  <linearGradient id="alp-amber" x2="0" y2="1">
    <stop stop-color="#798b92"/><stop offset=".37" stop-color="#f39a5e"/>
    <stop offset=".7" stop-color="#ffce61"/><stop offset="1" stop-color="#ec704c"/>
  </linearGradient>
  <linearGradient id="alp-veil" x2="0" y2="1">
    <stop offset=".11" stop-color="#112b50" stop-opacity="0"/><stop offset=".54" stop-color="#112b50"/>
  </linearGradient>
  <linearGradient id="alp-dusk" x2="0" y2="1">
    <stop stop-color="#102746"/><stop offset=".5" stop-color="#3f577c"/>
    <stop offset=".84" stop-color="#c37a73"/><stop offset="1" stop-color="#fdb66b"/>
  </linearGradient>
  <radialGradient id="alp-halo"><stop stop-color="#fff9ae"/><stop offset="1" stop-color="#ffce51" stop-opacity="0"/></radialGradient>
  <linearGradient id="alp-water" x2="0" y2="1">
    <stop stop-color="#fbdd9c"/><stop offset=".28" stop-color="#80b8ad"/><stop offset="1" stop-color="#215366"/>
  </linearGradient>
  <pattern id="alp-cut" width="2.6" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(36)">
    <path d="M1 0V7" stroke="#163847" stroke-width=".85"/>
  </pattern>
  <pattern id="alp-haze" width="9" height="3" patternUnits="userSpaceOnUse">
    <path d="M0 1H9" stroke="#fff6ce" stroke-width=".85"/>
  </pattern>
  <pattern id="alp-fleck" width="5" height="5" patternUnits="userSpaceOnUse">
    <path d="M0 1h1m2 2h1" stroke="#092936" stroke-width=".8"/>
  </pattern>
  <path id="alp-fir" d="M0 -100l-2 13-4 5 3-1-2 7-4 5 6-2-4 7-4 2 7-1-7 11-3 1 9-1-3 6-8 7 9-3-4 8-6 5 13-3-10 12-6 4 11-3-3 5 10-5L-1 0H1l1-22 8 4-2-4 12 4-8-7-6-8 11 3-6-7-4-7 10 3-9-9-3-4 8 1-7-7-2-5 7 1-6-6-2-4 6 3-6-9 3-1-4-5Z"/>
  <path id="alp-plate" d="M16 102C41 65 108 28 185 17C267 3 396 11 462 58Q488 75 501 106L499 146Q437 190 342 194Q222 208 109 186Q43 172 16 146Z"/>
  <clipPath id="alp-crop"><use href="#alp-plate"/></clipPath>
  <path id="alp-mass" d="M16 120l48-32 4 1 14-14 7 4 13-14 10 2 14-20 5-2 10-13 7 13 5 2 17 28 10-9 20 19 8-1 15 17 11 4 30 22-52 20L13 142Z"/>
  <path id="alp-shadow" d="M16 120l48-32 4 1 14-14-5 16 18-9 7-17-1 14 11-12 14-20 5-2 10-13-7 28-6 4-10 19-1 10 16-27 5 10-4 12 16-20 6 5 2 11 8 1 14-19-9 23-7 5-10 15 5-2 12-10 10-2 10-7-7 14 20-7-4 13 10 4 23 33H16Z"/>
  <path id="alp-crag" d="M278 127l43-26 14 1 22-18 7 4 14-17 8 4 12-18 9 7 4-1 17 16 4-2 13 12 26-8 45 16v48H277Z"/>
  <path id="alp-ripple" d="M-8 0h25l-8 2h20l-3 1h-46l6-2h-14ZM-4 6h19l-7 1H-9ZM-20 11h24l-3 1h-36Zm22 4h27l-9 1H6Zm-22 3h23l-7 2h-18Zm25 7h11l-3 1H0ZM-23 27h21l-14 2ZM-9 35h31l-5 1H-7Z"/>
</defs>
<g clip-path="url(#alp-crop)">
  <path d="M0 0H520V139H0Z" fill="url(#alp-sky)"/>
  <path class="alp-gold" d="M0 0H520V139H0Z" fill="url(#alp-amber)"/>
  <g class="alp-dusk">
    <path d="M0 0H520V139H0Z" fill="url(#alp-dusk)"/>
    <path stroke="#fff9ca" stroke-width="1.6" stroke-linecap="round" d="M161 25h.1m15 24h.1m14-11h.1m17-12h.1m-1 40h.1m23-47h.1m12 35h.1m14-25h.1m7 10h.1m10-20h.1m12 24h.1m13-14h.1m26 10h.1m27-3h.1m-8 20h.1m-46 1h.1m75-10h.1"/>
    <path d="M275 32l1 4 4 1-4 1-1 4-1-4-4-1 4-1Zm42 21 1 3 3 1-3 1-1 3-1-3-3-1 3-1Z" fill="#ffe8b4"/>
    <path class="alp-moon" d="M225 28a16 16 0 1 0 18 21A17 17 0 0 1 225 28" fill="#fff9d9"/>
  </g>
  <path d="M5 25H500V110H5Z" fill="url(#alp-haze)" opacity=".16"/>
  <g class="alp-sun">
    <circle r="95" fill="url(#alp-halo)"/>
    <circle r="31" fill="none" stroke="#fff0c3" stroke-width="1.4" stroke-dasharray=".65 3"/>
    <circle r="24" fill="none" stroke="#fff8d4"/>
    <circle r="18" fill="#fffade" stroke="#ffb54a" stroke-width="1.3"/>
  </g>
  <g class="alp-fog" fill="#fff9dd">
    <path d="M-65 64q18-6 37-5 16-10 28-8 18-13 35-8 20-3 38-16 43-2 64 17l17 2 7 6 21 2-21 3H39l-25 5Zm209 0 30-1 8-3 25 1 14 4ZM311 53q12-3 26-2 23-9 31-9 44-15 73-3l15 5 20-4 75 24-186-4 35-3-60-2Zm-22 24 35-2 9-5 27-2 51 9Z"/>
  </g>
  <g class="alp-wing" fill="#173b42">
    <path d="M289 55q5-1 9 2 4-6 10-7-5 3-8 9l-2 1q-4-4-9-5m-15 4q3-1 6 1 4-4 7-4l-6 6h-2Zm34-15q2-1 5 0l5-3-4 5h-2Z"/>
  </g>
  <path d="M10 112l68-42 87 34 33-16 5 1 10-6 11 5 19-7 2-3 8-3 12 9 14-5 3-4 11-5 13 10 5-1 6 8 10-1 36 20 99-26 61 26v41H10Z" fill="#b09c80"/>
  <path d="M226 89l17-8 2-3 8-3-3 5 9 5-13-3-8 4Zm39-5 14-5 3-4 11-5 13 10-10-3-4 4-2-5Z" fill="#ffdfab"/>
  <path d="M112 103l57-8 25 8 22-11 25 9 13-9 24 10 24-10 11 1 17 10 45-9 25 11 37-7 59 24v20H50Z" fill="#699c9d"/>
  <path d="M158 111l68-5 7-6 31 10 36-4 33 6 46-9 20 32H181Z" fill="#527c86"/>
  <use href="#alp-crag" fill="#e2a45b"/>
  <path d="M281 127l41-25 13 1 22-19 1 7-10 14 16-17 14-17 12 18 8-32-1 12 15 17-4-10 26 20 8-7 41-8 30 45-82 21H281Z" fill="#387780"/>
  <use href="#alp-crag" fill="url(#alp-cut)" opacity=".46"/>
  <path d="M311 114l21-11 8 3 17-22-7 14 14-10 14-17-4 10 6-3 5 9 13-30 9 7 10 7-14-3 12 13-16-9-6 23-4-9-15 11 2-7-9 8-3-4-15 12 6-5-11 9Z" fill="#ffeecc"/>
  <use href="#alp-mass" fill="#dc9447"/>
  <use href="#alp-shadow" fill="#1e6071"/>
  <use href="#alp-shadow" fill="url(#alp-cut)" opacity=".72"/>
  <path d="M78 91l4-16 7 4 13-14 10 2 14-20 5-2 10-13 7 13 5 2 17 28-16-16 8 16-16-18 5 15-10-9-2 13-6-10-18 32 10-31-11 9 10-15-16 12-6-1-9 9 1-5Z" fill="#fff3d3"/>
  <path d="M141 32l-2 15-9 15-5 3 9-18-6 3Zm-19 29 7-7-4 7-8 5Zm23-6 8 20-6-7-1 5-6-10Zm-47 31 25-30-7 15-7 3Zm-8 20 14-24 10-3-8 14Zm89-38-13 22-8 2 12-17Z" fill="#749a98"/>
  <path d="M77 109l25-25-11 19Zm30 2 29-44-9 24Zm12 3 20-35-1 13Zm14-7 20-31-4 16Zm21-5 19-23-11 20Zm26-6 6-9-2 6Z" fill="#79aca7"/>
  <path d="M139 40l13 7 14 27-13-15-4 1 10 16-18-17Zm31 35 10-9 20 19 9-1 5 8-17-3-8-9-6-1-1-6-14 10Z" fill="#fff3cf"/>
  <use class="alp-glow" href="#alp-mass" fill="#f7ad5c"/>
  <path d="M0 109Q156 87 249 111Q390 124 518 72V151H0Z" fill="#adcbc0" opacity=".45"/>
  <path d="M18 116l53-30 18 11 41-4 89 25 41 7H13Zm502 19-37-38-47 4-35-8-64 22-43 13Z" fill="#307879"/>
  <path d="M15 127h491v84H15Z" fill="url(#alp-water)"/>
  <path d="M25 132l22-21 88 12 116 4Zm201-3 128-12 95 2 31 11-150-1 75 7-127-5 15-1Z" fill="#315665"/>
  <path d="M0 131l191 3 68-4 15 2-67 5 29 1-104 2 44 4-150 8Zm486 10-147-3 67 7-49 1 53 8 93 2Z" fill="#508481"/>
  <path d="M154 136h137m-129 3h39m24 4h50m28 0h69m-18-3h53m-87 6h22m-36 11h67m-37 2h26m-165-2h51m-38-5h53m-72-3h40m54 23h30m-134-5h64" stroke="#fedb94" opacity=".72"/>
  <use href="#alp-ripple" class="alp-glint" y="131" fill="#ffffdf"/>
  <path d="M4 125h511v77H4Z" fill="url(#alp-haze)" opacity=".27"/>
  <path class="alp-dark" d="M0 0H520V210H0Z" fill="url(#alp-veil)"/>
  <use href="#alp-plate" fill="url(#alp-fleck)" opacity=".2"/>
  <use href="#alp-ripple" class="alp-silver" y="133" fill="#d5e6dc"/>
</g>
<g fill="#286768">
  <path d="M19 135l38-23 51-3 22 8 34 24 50 16-43-1 23 8-111-3Z"/>
  ${grove([[66,134,55],[78,134,41],[100,134,39],[113,134,34],[123,129,27],[135,134,22],[143,138,25],[154,144,20],[163,148,18],[169,147,22],[177,149,13],[182,151,17],[187,154,10]])}
  <path d="M328 149l44-12 50-22 43 14-71 24Z"/>
  ${grove([[368,142,15],[377,139,21],[384,136,15],[395,133,22],[405,128,20],[412,129,26],[420,127,32],[427,129,35]])}
</g>
<g fill="#123f48">
  <path d="M10 155l40-29 44 6 29 18 26 6 28 19 48 11-40-2 42 9-34 2-70-11-89-16-16-9h-12Zm304 29 36-14 40-3 38-20 67-36 11 38-31 20-66 8-51 9-33 4Z"/>
  <path d="M334 176l-16-7-5-10 25-4 5-4 18-1 23-1 95-11-10 23-61-1-43 16-8 5-27 4Z"/>
  ${grove([[24,164,66],[39,168,95],[55,169,82],[68,167,122],[85,169,89],[96,163,64],[109,164,73],[123,170,41],[134,170,40],[148,176,28],[159,177,21],[171,179,13],[417,161,55],[432,158,84],[448,158,69],[467,158,100],[482,157,71],[497,159,92],[505,151,44]])}
  <path d="M333 155l2-7-1-8-6-6-5-11-3-2-8-3-1-4 8-1 6-4 2 5 8 13q13-4 22 3l6-1-3 6-1 5-3 3 1 10h-2l-3-10 2-6-6 5-2 10h-2l1-13q-4 1-9-1l2 8-3 9Z"/>
  <path d="M327 115q-5-3-6-8l-6-6m7 8q4-4 4-10m1 11q8-5 8-12m-5 11-1-8m2 7q8-2 9-6" fill="none" stroke="#123f48" stroke-width="1.7" stroke-linecap="round"/>
</g>
<path fill="#efa74d" d="M314 159l25-4 10-5h24l-19 3-13 6-14 1Zm5 5 20-3-13 5Zm21-33 14-1 2 4-4-1Z"/>
<path fill="#051f2c" d="M25 164l33-14 46 10 34 18 44 13-16 4 28 2-38 2-25-5-38-2 16-1-34-6-10-5-24-4 12-1-18-6 7 1Zm257 35 40-16 21-17 39-5 16-8 29-2 43-13 39 14-14 10 13-1-24 6 11 2-33 4 11 2-47 8-30-1 18 3-60 7-41 2 9 3Z"/>
<g fill="#ba8037">
  <path d="M93 180q9-8-8-23 11 5 12 19-1-10 13-14-9 7-9 13l11-4-14 9Zm25 5-6-15 8 10-2-16 6 14 7-6-4 9 10-3-12 7Zm290-5-11-19 12 11-3-15 8 16 5-10-1 10 10-6-9 12Z"/>
  <path d="M325 181l33-15 15-1-22 7Zm17 2 22-10 34-7-18 8Zm63-15 24-10 24-5-13 7Zm-302 7 21 10 17 2-19-9Zm-51-6 27 3 11 6Z" opacity=".85"/>
  <path fill="none" stroke="#f4bd70" stroke-width=".8" d="M74 175q-11-24-27-26m28 25q-6-24 1-34m-9 15 8 18 8-18m368 7q10-27 27-30m-24 31 12-16 15-6m-22 20 15-13"/>
  <path d="M46 149l13 3-4 2zm28-7 4-7-1 10Zm-5 16-6-9 5 3zm11 5 1-8 5-5zm387-26 12-7-6 6zm8 5 9-3-6 5z"/>
</g>
</svg>`

  const css = `
.r-scene .r-alp{display:block;width:100%;height:100%;overflow:visible;pointer-events:none}
.r-alp .alp-sun{transform:translate(273px,40px)}
.r-alp .alp-glint{transform:translateX(273px)}
.r-alp .alp-silver,.r-alp .alp-dusk,.r-alp .alp-gold,.r-alp .alp-dark,.r-alp .alp-glow{opacity:0}
.r-alp .alp-fog{opacity:.7}
@media (prefers-reduced-motion:no-preference){
 @keyframes alp-breeze{to{translate:13px -2px}}
 @keyframes alp-wave{to{translate:-5px 1px;scale:1 .84}}
 .r-alp .alp-fog{animation:alp-breeze 12s ease-in-out infinite alternate}
 .r-alp .alp-wing{animation:alp-breeze 5s ease-in-out infinite alternate-reverse}
 .r-alp :is(.alp-glint,.alp-silver){transform-box:fill-box;transform-origin:center;animation:alp-wave 2.6s ease-in-out infinite alternate}
 .r-alp :is(.alp-sun,.alp-glint,.alp-silver,.alp-moon,.alp-wing,.alp-fog,.alp-glow,.alp-dark,.alp-gold,.alp-dusk){transition:opacity .66s,transform .74s cubic-bezier(.25,.65,.22,1)}
}
`
  const script = `
function illustrate(values,low,high,progress,hour){
  const art=document.querySelector('.r-scene .r-alp')
  if(!art)return
  const set=(name,x,y,opacity)=>{
    const style=art.querySelector('.alp-'+name).style
    style.transform='translate('+x+'px,'+y+'px)'
    style.opacity=opacity
  }
  const clamp=n=>Math.max(0,Math.min(1,n))
  const t=clamp(progress), clock=Number.isFinite(hour)
  const phase=clock?clamp((hour-6)/12):.44
  const sun=Math.sin(phase*Math.PI),dusk=clock?clamp(Math.abs(hour-12)-6):0
  const relative=v=>high>low?clamp((v-low)/(high-low)):.5
  const mean=(relative(values[0])+relative(values[1]))/2
  const x=219+123*phase
  set('sun',x,73-33*sun+42*dusk,1-dusk)
  set('moon',32*t,(1-dusk)*46,1)
  set('glint',x,0,1-dusk)
  set('gold',0,0,(1-sun)*.98)
  set('dusk',0,0,dusk)
  set('dark',0,0,dusk*.74)
  set('silver',228+32*t,0,dusk*.67)
  set('glow',0,0,(1-dusk)*(.24*(1-sun)+.16*mean))
  set('fog',62*t-29,9*(1-mean),(.85-.33*mean)*(1-dusk*.8))
  set('wing',36-108*t,5-9*Math.sin(t*Math.PI),1-dusk)
}
`
  return {html,css,script}
}
