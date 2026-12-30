export function library(): {html:string;css:string;script:string} {
  const repeat = (n:number, draw:(i:number)=>string) => Array.from({length:n}, (_,i)=>draw(i)).join('')
  const shelves = (x:number,y:number,first:number) => repeat(8, i => {
    const k = i+first, h = 90+(k*37)%61
    const color = ['#b94e32','#427b73','#d49347','#296268','#833831','#b77538','#466468'][k%7]
    return `<g transform="translate(${x+31*i} ${y}) rotate(${i===0?9:0})">
      <rect y="-${h}" width="30" height="${h}" rx="4" fill="${color}"/>
      <rect y="-${h}" width="30" height="${h}" fill="url(#br-spine)"/>
      <path stroke="#ffca7c" opacity=".65" stroke-width="3" d="M3 -9h24M3 -16h24M3 ${12-h}h24M3 ${20-h}h24"/>
      <path fill="#efbd75" opacity=".7" d="M15 ${29-h}l6 9-6 9-6-9Z"/>
    </g>`
  })
  const leaves = (x:number,y:number,n:number,color:string) => `<g fill="${color}" transform="translate(${x} ${y})">${repeat(n,i =>
    `<use href="#br-leaf" transform="translate(${(i*73)%135} ${(i*23)%65}) rotate(${(i*53)%188-94}) scale(${.6+i%5*.17})"/>`)}</g>`
  const lines = (x:number,y:number,side:number) => repeat(8,i =>
    `<path d="M${x+side*i*5} ${y+13*i}q${side*77} -29 ${side*(i===7?92:153+i*3)} -12"/>`)
  const html = `<svg class="bookroom" viewBox="0 0 1200 540" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
<defs>
  <linearGradient id="br-air" x2="0" y2="1"><stop stop-color="#6dc6c9"/><stop offset=".59" stop-color="#fff3bd"/><stop offset="1" stop-color="#ffca74"/></linearGradient>
  <linearGradient id="br-spine"><stop stop-color="#240f22" stop-opacity=".38"/><stop offset=".2" stop-color="#ffe8a1" stop-opacity=".17"/><stop offset=".47" stop-color="#ffd187" stop-opacity="0"/><stop offset="1" stop-color="#240d21" stop-opacity=".6"/></linearGradient>
  <linearGradient id="br-shade" x2=".16" y2="1"><stop stop-color="#261829" stop-opacity=".93"/><stop offset="1" stop-color="#562833" stop-opacity="0"/></linearGradient>
  <linearGradient id="br-desk" x2=".18" y2="1"><stop stop-color="#a34c30"/><stop offset=".3" stop-color="#ec9453"/><stop offset=".78" stop-color="#c46739"/><stop offset="1" stop-color="#793038"/></linearGradient>
  <linearGradient id="br-velvet"><stop stop-color="#963e32"/><stop offset=".27" stop-color="#f5824b"/><stop offset=".5" stop-color="#ac3931"/><stop offset=".83" stop-color="#f7804c"/><stop offset="1" stop-color="#913129"/></linearGradient>
  <linearGradient id="br-gold"><stop stop-color="#88412c"/><stop offset=".23" stop-color="#f1a041"/><stop offset=".43" stop-color="#ffea93"/><stop offset=".7" stop-color="#b95d2b"/><stop offset=".95" stop-color="#713133"/></linearGradient>
  <linearGradient id="br-jade" x2=".16" y2="1"><stop stop-color="#75b796"/><stop offset=".48" stop-color="#207975"/><stop offset=".9" stop-color="#10444f"/><stop offset="1" stop-color="#226561"/></linearGradient>
  <linearGradient id="br-paper"><stop stop-color="#ffdfa0"/><stop offset=".16" stop-color="#fff7d2"/><stop offset=".4" stop-color="#ffecb5"/><stop offset=".5" stop-color="#d19054"/><stop offset=".58" stop-color="#ffe5a6"/><stop offset=".84" stop-color="#fffadb"/><stop offset="1" stop-color="#ffd791"/></linearGradient>
  <linearGradient id="br-fur" x2=".32" y2="1"><stop stop-color="#ffe096"/><stop offset=".4" stop-color="#ffae52"/><stop offset="1" stop-color="#cf5626"/></linearGradient>
  <radialGradient id="br-flare"><stop stop-color="#fffdd0"/><stop offset="1" stop-color="#ffdf63" stop-opacity="0"/></radialGradient>
  <radialGradient id="br-vignette" r=".68"><stop offset=".53" stop-color="#642337" stop-opacity="0"/><stop offset="1" stop-color="#230f28" stop-opacity=".62"/></radialGradient>
  <pattern id="br-grain" width="5" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(27)"><path d="M1 0v8M3 3v1" stroke="#712f2b" stroke-width=".9"/></pattern>
  <path id="br-leaf" d="M0 0Q-22 -3 -29 -18Q-8 -23 0 0"/>
  <path id="br-star" d="M0 -14Q1 -2 9 0Q1 1 0 14Q-1 1 -9 0Q-1 -2 0 -14"/>
</defs>
<path fill="#391d28" d="M0 0H1200V380H0Z"/>
${repeat(2,i=>`<g transform="translate(0 ${175*i})">
  ${shelves(-36,148,i*2)}${shelves(956,148,i*5)}
  <path fill="url(#br-shade)" d="M0 -12H1200V138H0Z"/>
  <path fill="#94442e" d="M0 148H1200V165H0Z"/><path stroke="#e58b4c" stroke-width="5" d="M0 149H1200"/>
</g>`)}
<path fill="#783533" d="M198 0H975V356H198Z"/>
<path fill="#d07740" d="M219 0H946V340H219Z"/>
<path fill="url(#br-air)" d="M241 0H919V320H241Z"/>
<g class="br-sun"><circle cx="511" cy="98" r="160" fill="url(#br-flare)"/><circle cx="511" cy="98" r="41" fill="#fffde0"/></g>
<g fill="#fff9d6" class="br-cloud">
 <path d="M533 87q30-7 48-7 40-43 69-20 57-53 111 4l51 7 35 16-118-3-22 7Zm-167 55q29-20 50-9 31-23 68 3l45 9Z" opacity=".77"/>
</g>
<path fill="#93b9a1" d="M241 137q48-6 92 21t124 20q39-28 96 6 83-45 138-27 102-63 228-52v154H241Z"/>
<path fill="#619b89" d="M241 161q123 2 240 61 125-40 193-39 120-53 245-36v133H241Z"/>
<path fill="#9ecbc1" d="M241 218H919V320H241Z"/>
<path fill="#fff4b5" d="M456 219h146l-30 6h-99Zm46 12h78l-49 5h-50Zm-46 10h75l-22 4h-79Zm46 12h39l-11 4h-59Zm-17 10h42l-14 4h-86Zm-55 11h64l-36 6h-64Z"/>
<path fill="#38746b" d="M241 176q109 15 184 59l-52 2 16 4H241Zm678-11q-102 6-221 61l-69 9 104 7-14 6h200Z"/>
<g fill="#ffedac"><path d="M738 207v-28l15-14 15 14v28zm36-8v-32l18-16 18 16v32Z"/><path fill="#bc5331" d="M732 179l21-19 21 19zm35-12 25-21 25 21Z"/><path stroke="#774331" stroke-width="6" d="M752 207v-15m40-12v9"/></g>
<g fill="#23736c"><path d="M241 222q97 7 173 67l-5-17 27 29 31-4 13 23H241Zm678-29q-62 24-102 20l-18 23-23-1 4 11-37 3-66 38-56 13-30 20h328Z"/></g>
<path fill="#704132" d="M246 312q64-95 50-183L257 63l38 32 34 8 34-58-20 59 96-35-36 27-67 30-19 33 64-12 46-26-31 28-76 25-4 61-30 77Z"/>
<g class="br-bough">
 ${leaves(279,45,24,'#a74c24')}${leaves(351,17,22,'#e17226')}${leaves(279,-19,25,'#f69527')}
 ${leaves(418,-26,21,'#ffcc44')}${leaves(316,110,15,'#eb8a1d')}${leaves(348,94,10,'#ffbd27')}
 ${leaves(271,185,23,'#d66a23')}${leaves(260,202,18,'#ffb631')}
</g>
<path stroke="#b65d34" stroke-width="19" d="M401 0V320M700 0V320M241 122H919"/>
<path stroke="#ffcf75" stroke-width="5" d="M411 0V320M710 0V320M241 113H919M239 0V320"/>
<path stroke="#733237" stroke-width="4" d="M392 0V320M691 0V320M241 131H919"/>
<path fill="#ffe4a1" d="M211 310H941V326H211Z"/><path fill="#8a4330" d="M189 326H959V352H189Z"/>
<g class="br-curtain">
 <path fill="url(#br-velvet)" d="M757-14q15 137 113 202-70 51-114 141 46-32 86-17t128-19q-35-53-42-117Q956 66 1007-14Z"/>
 <path fill="#76212b" opacity=".52" d="M823-14q-5 107 65 196Q859 113 873-14Zm100 0q-28 156-12 190l47-190Zm-22 205q-40 45-44 125l46-7q-28-59-2-118Z"/>
 <path stroke="#ffbb5a" stroke-width="6" fill="none" d="M767-14q24 138 111 194m10 6q-78 61-108 120 37-21 71-9t113-19"/>
 <path stroke="#ffdf8f" stroke-width="2" fill="none" d="M777-14q25 133 103 185M791 294q38-17 65-5t105-18"/>
 <path fill="url(#br-gold)" d="M858 179l77-16 6 16-72 20Z"/><path d="M918 176q32 32 23 57" stroke="#ffba47" fill="none" stroke-width="5"/>
 <path fill="#ffbc46" d="M941 219l-16 42 33-2Z"/><circle fill="#ffde7b" cx="941" cy="218" r="8"/>
</g>
<path fill="url(#br-desk)" d="M0 343H1200V540H0Z"/>
<path d="M0 382H1200M0 448H1200M0 512H1200" stroke="#8b3931" stroke-width="3"/>
<path d="M0 385H1200M0 451H1200M0 515H1200" stroke="#ffc878" stroke-width="2"/>
<g stroke="#682d2e" fill="none" opacity=".33">${repeat(32,i=>`<path d="M${i*283%1141} ${353+i*43%188}q82 ${i%3*8-9} 245 0"/>`)}</g>
<g class="br-rays" fill="#fff9ae">
 <path d="M352 0H503L925 540H683Z" opacity=".24"/><path d="M528 0H570L1040 540H970Z" opacity=".29"/>
 <path d="M255 126H325L604 540H416Z" opacity=".28"/>
</g>
<ellipse cx="209" cy="386" rx="163" ry="24" fill="#652839" opacity=".54"/>
<g>
 <path fill="url(#br-gold)" d="M101 387q1-19 42-28l12-13V134h21v212l15 13q37 7 42 28Z"/>
 <ellipse fill="#86332a" cx="167" cy="386" rx="66" ry="8"/>
 <path fill="none" stroke="#ffbf54" stroke-width="4" d="M105 381q63-12 124 0"/>
 <path fill="url(#br-gold)" d="M165 81q-13-39 18-40 24-1 26 41Z"/>
 <path fill="#efe09f" d="M74 142q-9-81 121-78 109 4 125 92Z"/>
 <path fill="url(#br-jade)" d="M59 154Q82 46 221 70q81 10 105 92l-3 11L68 165Z"/>
 <path fill="#d2f7cb" d="M105 113q22-38 96-36-56 8-70 31Zm34-1 24-20 23-8-30 27Z" opacity=".66"/>
 <ellipse cx="193" cy="165" rx="132" ry="21" transform="rotate(2 193 165)" fill="#ffea8d" stroke="#ea9f43" stroke-width="7"/>
 <path fill="#fffcd6" d="M163 157q20 65 66 5Z"/>
 <path d="M270 168v85" stroke="#ffce65" stroke-width="4" stroke-dasharray="3 2"/><circle cx="270" cy="254" r="8" fill="#faac3d"/>
 <g class="br-lamp"><path fill="#ffe56d" d="M77 166L0 389l428 17-116-239Z" opacity=".19"/><ellipse cx="193" cy="194" rx="195" ry="146" fill="url(#br-flare)" opacity=".68"/></g>
</g>
<g transform="translate(-40 348) rotate(-4)">
 ${['#a63728','#286565','#9b4833'].map((color,i)=>`<g transform="translate(${i===1?27:-4} ${44*i})">
  <path fill="${color}" d="M0 0H246v7q-15 12-1 29v7H0Z"/>
  <path fill="#ffcb78" d="M87 7h159q-12 13-1 29H87Z"/>
  <path d="M99 14h140M111 20h125M97 30h143" stroke="#a9552d" stroke-width="2"/>
  <path stroke="#efb559" stroke-width="4" d="M62 4v35M74 4v35"/></g>`).join('')}
</g>
<g fill="#54212a" opacity=".63"><ellipse cx="302" cy="430" rx="94" ry="21"/><ellipse cx="611" cy="462" rx="305" ry="51"/><ellipse cx="1034" cy="413" rx="187" ry="41"/></g>
<g transform="translate(237 336)">
 <path d="M12 16C-55-18-51 71 22 64" fill="none" stroke="#ffe9ae" stroke-width="15"/>
 <path fill="#ffefc8" d="M0 0Q-1 99 51 93T105 0Z"/>
 <path d="M2 24q50 17 100 0-4 50-32 63L35 88Q8 74 2 24Z" fill="#287476"/>
 <path d="M9 46l13 16 15-9 16 15 14-15 14 8 15-17" stroke="#ffc466" stroke-width="6" fill="none"/>
 <ellipse rx="53" ry="14" cx="52" fill="#ffdfa8"/><ellipse rx="46" ry="10" cx="53" cy="2" fill="#703331"/>
 <path class="br-steam" d="M44-12c-22-32 33-37 8-70m19 67c-9-21 22-27 6-47" fill="none" stroke="ivory" stroke-width="5" stroke-linecap="round" opacity=".65"/>
</g>
<g class="br-cat">
 <g class="br-breath">
  <path fill="url(#br-fur)" d="M921 384q35-137 139-137 120-7 126 103 6 76-128 79Z"/>
  <path fill="#b6472a" d="M1021 254q7 30 38 53-8-43-3-60Zm61-6q-9 28 28 57-7-34 7-47Zm56 22q-11 32 17 49-2-22 8-24Z"/>
  <path fill="#ffdf93" d="M976 279q105-75 185 10-78-62-185-10"/>
 </g>
 <path d="M1149 350q57 77-103 68c-44-3-50-28-9-37" stroke="#ae3a25" stroke-width="47" fill="none" stroke-linecap="round"/>
 <path d="M1151 345q56 74-104 66c-45-2-50-27-11-35" stroke="#f28536" stroke-width="41" fill="none" stroke-linecap="round"/>
 <path d="M1153 381l10 20m-53-9 4 28m-48-29-3 30" stroke="#c34c28" stroke-width="14"/>
 <path d="M1146 345q34 42-70 48" stroke="#ffc060" stroke-width="5" stroke-linecap="round" fill="none"/>
 <ellipse fill="#ffe3ae" cx="905" cy="403" rx="48" ry="21"/><ellipse fill="#ffe3ae" cx="984" cy="406" rx="37" ry="21"/>
 <path d="M878 420q-1-8 5-12m9 15q-2-9 3-13m72 14q-1-9 4-13m7 15q-1-8 3-12" stroke="#c97e48" stroke-width="3" stroke-linecap="round" fill="none"/>
 <g class="br-head">
  <g class="br-ear"><path fill="#f48732" d="M860 329l-9-75q-1-14 17-4l51 43Z"/><path fill="#b84936" d="M869 311l-7-49 41 36Z"/></g>
  <path fill="#f48732" d="M970 297l55-49q13-11 11 8l-9 82Z"/><path fill="#bf4632" d="M992 299l33-36-7 49Z"/>
  <path fill="url(#br-fur)" d="M846 348q0-63 91-66t98 68q-1 58-94 58-95-1-95-60"/>
  <path fill="#ba4627" d="M894 289l25 26-4-31Zm33-6 13 37 10-38Zm37 0-8 35 30-30ZM847 338l32 14-32 4Zm187 2-33 12 33 5Z"/>
  <path fill="#fff1c7" d="M847 363q21-8 53 2 27 7 39-24 4 23 29 25 53-10 66-4-20 46-92 46-74-2-95-45"/>
  <path fill="none" stroke="#50202a" stroke-width="6" stroke-linecap="round" d="M880 343q13 17 30 3m53-2q13 17 30-2"/>
  <path fill="#a23431" d="M928 359q13-6 23 0l-12 11Z"/>
  <path fill="none" stroke-width="3" stroke="#632734" d="M924 372q8 12 15-3 9 13 16 2"/>
  <path stroke-width="3" stroke-linecap="round" stroke="#fff5c3" d="M892 368l-68-9m69 16-58 11m150-18 69-11m-69 17 63 8"/>
 </g>
</g>
<path d="M379 350L312 476Q492 460 573 501l38 1q102-39 287-26l-72-126Z" fill="#582631" stroke="#32192a" stroke-width="6"/>
<path d="M384 331L330 465q133-15 263 22 125-35 285-21l-66-135Z" fill="#edb46c"/>
<path d="M332 458q154-15 260 22 125-37 280-23M336 449q154-16 257 23 134-37 277-24" stroke="#b37243" stroke-width="3" fill="none"/>
<path fill="#b93229" d="M638 455l41-10 19 81-24-12-15 19Z"/>
<path d="M392 313Q518 277 594 341Q674 276 795 311L870 441Q714 400 594 472Q485 405 339 440Z" fill="url(#br-paper)" stroke="#ffeab3" stroke-width="4"/>
<g stroke="#986841" stroke-width="4" fill="none" opacity=".51" stroke-linecap="round">${lines(560,347,-1)}${lines(626,345,1)}</g>
<path fill="#ffda8a" d="M554 317Q598 331 634 317L594 348Z"/>
<path class="br-page" d="M594 341Q665 268 760 283L810 410Q675 389 594 472Z" fill="#fff5cf" stroke="#ffd995" stroke-width="3"/>
<g class="br-flight">
 <g class="br-bird" stroke="#cf8139" stroke-width="1.4" stroke-linejoin="round">
  <path fill="#ffc264" d="M479 242L559 213 535 262 510 248Z"/>
  <path fill="#fff3be" d="M510 248L569 185 640 207 558 226Z"/>
  <path fill="#cc7741" d="M558 226L572 238 640 207Z"/>
  <path fill="#fffbe1" d="M535 262L565 226 640 207 593 245Z"/>
  <path fill="#eb9243" d="M535 262L593 245 572 265Z"/>
 </g>
</g>
<g fill="#fffcc7" class="br-motes">
 ${repeat(23,i=>`<circle cx="${324+73*i%497}" cy="${70+47*i%254}" r="${i%3+1}"/>`)}
 <use href="#br-star" x="480" y="206"/><use href="#br-star" x="534" y="285"/><use href="#br-star" x="638" y="159"/><use href="#br-star" x="689" y="274"/>
</g>
<path fill="url(#br-vignette)" d="M0 0H1200V540H0Z"/>
<path fill="url(#br-grain)" d="M0 0H1200V540H0Z" opacity=".115"/>
</svg>`

  const css = `
.bookroom{display:block;width:100%;height:auto;margin:auto;pointer-events:none;overflow:hidden}
.bookroom .br-head{transform-origin:941px 402px}
.bookroom .br-breath{transform-origin:1065px 414px}
.bookroom .br-ear{transform-origin:881px 303px}
.bookroom .br-curtain{transform-origin:870px 50px}
.bookroom .br-bird{transform-origin:550px 224px}
@media(prefers-reduced-motion:no-preference){
 @keyframes br-waft{to{transform:translate(7px,-12px) rotate(4deg)}}
 @keyframes br-wind{to{transform:skewX(-2deg) scale(1,.98)}}
 @keyframes br-breathe{to{transform:scale(1.009,1.045)}}
 @keyframes br-twitch{0%,86%,100%{transform:rotate(0deg)}91%{transform:rotate(-12deg)}95%{transform:rotate(4deg)}}
 @keyframes br-glint{to{opacity:.44;transform:translate(7px,-13px)}}
 @keyframes br-wander{to{transform:translateX(26px)}}
 .bookroom .br-curtain,.bookroom .br-bough{animation:br-wind 4.3s ease-in-out infinite alternate}
 .bookroom .br-bird{animation:br-waft 3s ease-in-out infinite alternate}
 .bookroom .br-breath{animation:br-breathe 2s ease-in-out infinite alternate}
 .bookroom .br-ear{animation:br-twitch 7s infinite}
 .bookroom .br-motes,.bookroom .br-steam{animation:br-glint 3.8s ease-in-out infinite alternate}
 .bookroom .br-cloud{animation:br-wander 20s ease-in-out infinite alternate}
 .bookroom :is(.br-sun,.br-rays,.br-lamp,.br-head,.br-flight,.br-page){transition:transform .95s ease-in-out,opacity .85s,d .85s ease-in-out}
}
`
  const script = `
function paintSetting(progress){
  const art=document.querySelector('.bookroom')
  if(!art)return
  const p=Math.min(1,Math.max(0,Number(progress)||0))
  const part=name=>art.querySelector('.br-'+name)
  part('sun').style.transform='translate('+118*p+'px,'+65*p+'px)'
  part('rays').style.opacity=1-.68*p
  part('lamp').style.opacity=.46+.54*p
  part('head').style.transform='rotate('+(4-9*p)+'deg)'
  part('flight').style.transform='translate('+(95*p-35)+'px,'+(-85*p)+'px)'
  const lift=Math.sin(p*Math.PI), x=760-332*p, y=283-82*lift, bend=77*lift
  part('page').setAttribute('d','M594 341Q'+(665-142*p-bend)+' '+(y-15)+' '+x+' '+y+'L'+(x+50-100*p)+' '+(y+127)+'Q'+(675-162*p-bend)+' '+(y+106)+' 594 472Z')
}
`
  return {html,css,script}
}
