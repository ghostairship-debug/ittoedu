// The liquid level is fixed: the column in the glass probe represents the
// sample. Steam and reflected light use actual Celsius, not the plot range.
const divisions = Array.from({length:21},(_,i)=>'M-24 '+(20+5*i)+'h'+(i%5?3:6)).join('')
const glassTicks = Array.from({length:13},(_,i)=>'M32 '+(77+5*i)+'l'+(i%4?6:12)+' -1').join('')

function vessel(x:number,lid:boolean,warm:boolean){
  const tint=warm?'#c64a25':'#007778'
  const dark=warm?'#7e351e':'#064849'
  const plumes = [-2,17,36].map((px,i)=>`
    <g transform="translate(${px} 54) scale(${[.7,1,.81][i]})">
      <path class="cv-wisp" style="animation-delay:-${i*1.1}s" d="M0 0C-17-11 9-20 3-29C-1-35-2-38 6-46C0-30 10-34 9-23C8-14-9-10 0 0Z" fill="url(#cv-mist)"/>
      <path class="cv-wisp" style="animation-delay:-${i*1.1+1.9}s" d="M6 0C-8-18 17-20 7-36C10-21-17-13 6 0Z" fill="url(#cv-mist)"/>
    </g>`).join('')
  const droplets = [[-38,74,1.6],[-30,77,1.2],[-28,72,2],[6,77,2.7],[15,75,1.4],[22,73,1],[30,75,2.1],[43,71,1.5]].map(([cx,cy,r])=>
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#cv-drop)"/>`).join('')
  return `<g class="cv-specimen" transform="translate(${x} 0)" style="color:${tint}">
    <ellipse cx="15" cy="160" rx="91" ry="15" fill="url(#cv-shadow)"/>
    <ellipse cy="158" rx="75" ry="13" fill="${dark}" stroke="#193d3b" stroke-width="1.5"/>
    <ellipse cy="154" rx="75" ry="13" fill="currentColor" stroke="${dark}" stroke-width="1.5"/>
    <ellipse cy="154" rx="71" ry="11" fill="none" stroke="#fff5cb" stroke-width="1"/>
    <ellipse cy="154" rx="66" ry="10" fill="#0f3437" opacity=".55"/>
    <path d="M-68 159Q-34 171 28 166M32 166L44 165" fill="none" stroke="#fff" opacity=".32" stroke-linecap="round"/>
    <path d="M-61 57L-56 145Q-56 157 0 157T56 145L61 57Z" fill="url(#cv-glass)" stroke="#284c50" stroke-width="1.6"/>
    <ellipse cy="57" rx="63" ry="11" fill="#e5f2e9" stroke="#2f5457" stroke-width="1.6"/>
    <ellipse cy="57" rx="59" ry="8" fill="url(#cv-glass)" stroke="#668986"/>
    <path d="M-55 85L-51 142C-51 153 51 153 51 142L55 85Z" fill="url(#cv-water)" stroke="#176c78" stroke-width="1.2"/>
    <path d="M-55 85L-51 142C-51 153 51 153 51 142L55 85Z" class="cv-light" fill="url(#cv-sun)"/>
    <path d="M-55 85L-51 142C-51 153 51 153 51 142L55 85Z" fill="url(#cv-refraction)"/>
    <ellipse cy="85" rx="55" ry="9" fill="#84d1da" stroke="#1a7383" stroke-width="1.3"/>
    <ellipse cy="85" rx="54" ry="8.5" class="cv-light" fill="#ffe794"/>
    <g fill="none" stroke-linecap="round">
      <path d="M-51 85C-40 94 46 94 52 85" stroke="#fffdeb" stroke-width="1.5"/>
      <path class="cv-shimmer" d="M-26 81Q0 78 20 81M27 82L37 83" stroke="#fff" stroke-width="1.2"/>
      <path d="M-47 140C-46 149 39 149 47 140M-37 150Q-28 152-5 152" stroke="#f4fff6" stroke-width="1.8"/>
      <path d="M-45 146Q0 157 47 145M26 152L42 149" stroke="#377279"/>
      <path d="M-38 141Q-12 146 9 143T44 139M-44 137Q-33 142-14 140" stroke="#baf4ed" opacity=".6" stroke-width="1.4"/>
      <path class="cv-shimmer" d="M-36 93Q-24 96-12 95M6 96Q21 96 26 94" stroke="#fff" opacity=".7"/>
      <path d="M-34 146L-34 143M-36 145L-32 144M35 144L40 143M37 145L38 142" stroke="#fffceb" stroke-width="1.2"/>
    </g>
    ${lid?`<g>
      <path d="M-66 54V60C-66 76 66 76 66 60V54Z" fill="${dark}" stroke="#263b3e" stroke-width="1.5"/>
      <path d="M-66 50V56C-66 73 66 73 66 56V50Z" fill="currentColor" stroke="#253e42" stroke-width="1.5"/>
      <ellipse cy="50" rx="66" ry="11" fill="currentColor" stroke="#293d41" stroke-width="1.5"/>
      <ellipse cy="49" rx="63" ry="10" fill="url(#cv-enamel)"/>
      <path d="M-56 46Q-30 37 40 44M-60 58Q-54 62-20 64" fill="none" stroke="#fff3cf" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M2 47V40Q17 34 33 40V47Q17 53 2 47Z" fill="${dark}" stroke="#263b3e"/>
      <ellipse cx="17.5" cy="39" rx="15.5" ry="4.3" fill="currentColor" stroke="#293d41" stroke-width="1.4"/>
      <path d="M6 38Q13 35 25 37M8 44V46" fill="none" stroke="#fff6de" stroke-width="1.6" stroke-linecap="round"/>
      <ellipse cx="-24" cy="50" rx="10" ry="4" fill="#263c38" stroke="#ffdfac"/>
      <g class="cv-light">${droplets}</g>
    </g>`:`<g class="cv-steam">${plumes}</g>`}
    <g transform="translate(-5 0)">
      <rect x="-26" y="9" width="14" height="124" rx="7" fill="url(#cv-probe)" stroke="#354c4e" stroke-width="1.5"/>
      <path d="M-23 20V14Q-20 10-17 13" fill="none" stroke="white" stroke-width="1.5"/>
      <path d="${divisions}" fill="none" stroke="#293e3e" stroke-width="1.1"/>
      <rect x="-18" y="17" width="4" height="116" rx="2" fill="#766859" opacity=".35"/>
      <path class="cv-column" d="M-16 132V20" stroke="#cb3818" stroke-width="3.3" stroke-linecap="round"/>
      <circle cx="-16" cy="132" r="8" fill="url(#cv-bulb)" stroke="#76321f" stroke-width="1.6"/>
      <circle cx="-18" cy="129" r="2.3" fill="#fff7da"/>
    </g>
    ${lid?'<path d="M-34 50Q-24 54-14 50V53Q-24 58-34 53Z" fill="#294c4c" stroke="#1b373d" stroke-width=".9"/>':`<path d="M-63 57C-63 72 63 72 63 57" fill="none" stroke="#395960" stroke-width="4"/>
      <path d="M-63 57C-63 72 63 72 63 57" fill="none" stroke="#faffec" stroke-width="1.7"/>`}
    <path d="M-53 88C-44 94 41 96 53 88L50 139C47 151-47 151-50 139Z" fill="url(#cv-water)" opacity=".17"/>
    <g stroke-linejoin="round">
      <path d="M-54 67L-48 70L-44 142L-49 138Z" fill="#fff" opacity=".8"/>
      <path d="M-44 70L-38 72L-36 107L-42 115Z" fill="#fff" opacity=".54"/>
      <path d="M6 73L24 72L17 142L2 144Z" fill="#fffeeb" opacity=".24"/>
      <path d="M52 68L55 66L51 136L48 142Z" fill="#fdfdf1" opacity=".93"/>
      <path d="M51 100L49 131L46 139" stroke="#22626b" stroke-width="1.5" fill="none"/>
      <path d="${glassTicks}" stroke="#164451" stroke-width="1.4" fill="none"/>
    </g>
    <g transform="translate(6 112)">
      <circle r="10.5" fill="#144c4c" opacity=".25" cy="1"/>
      <circle r="10" fill="#fff6da" stroke="${dark}" stroke-width="1.5"/>
      ${warm?'<path d="M0-7L7 0L0 7L-7 0Z" fill="currentColor"/>':'<circle r="6.3" fill="currentColor"/>'}
      <path d="M-4-4Q-1-7 4-4" fill="none" stroke="#fff" stroke-width="1.5" opacity=".55"/>
    </g>
  </g>`
}
export function vessels(lids:boolean[]) {
  return {
    html:`<svg class="cv-plate" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 450 185" aria-hidden="true">
    <defs>
      <linearGradient id="cv-probe">
        <stop stop-color="#91aa9d"/><stop offset=".3" stop-color="#ffffed"/><stop offset=".76" stop-color="#f8e1ba"/><stop offset="1" stop-color="#567678"/>
      </linearGradient>
      <radialGradient id="cv-bulb" cx=".35" cy=".32" r=".7">
        <stop stop-color="#ffb760"/><stop offset=".55" stop-color="#ef4d1d"/><stop offset="1" stop-color="#a52714"/>
      </radialGradient>
      <linearGradient id="cv-glass">
        <stop stop-color="#72979a"/><stop offset=".08" stop-color="#d3e6df"/><stop offset=".21" stop-color="#afcfcc"/>
        <stop offset=".4" stop-color="#edf7e8"/><stop offset=".59" stop-color="#f9f9eb"/>
        <stop offset=".94" stop-color="#91bcbc"/><stop offset="1" stop-color="#487d85"/>
      </linearGradient>
      <linearGradient id="cv-refraction">
        <stop stop-color="#00334d" stop-opacity=".8"/><stop offset=".13" stop-color="#08576f" stop-opacity=".1"/>
        <stop offset=".39" stop-color="#e8fff7" stop-opacity=".25"/><stop offset=".78" stop-color="#006778" stop-opacity=".18"/>
        <stop offset=".97" stop-color="#003a5b" stop-opacity=".46"/><stop offset="1" stop-color="#00566a" stop-opacity=".22"/>
      </linearGradient>
      <linearGradient id="cv-water" x2=".22" y2="1">
        <stop stop-color="#9fe7e0"/><stop offset=".56" stop-color="#58bbcb"/><stop offset="1" stop-color="#228ba7"/>
      </linearGradient>
      <radialGradient id="cv-sun" cx=".28" cy="0" r="1">
        <stop stop-color="#ffcf6f"/><stop offset=".7" stop-color="#ffe899" stop-opacity=".42"/><stop offset="1" stop-color="#ffe699" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="cv-enamel" x2=".1" y2="1">
        <stop stop-color="#ffffca" stop-opacity=".69"/><stop offset="1" stop-color="#ffcb95" stop-opacity=".15"/>
      </linearGradient>
      <radialGradient id="cv-shadow"><stop stop-color="#444431" stop-opacity=".58"/><stop offset="1" stop-color="#43371c" stop-opacity="0"/></radialGradient>
      <radialGradient id="cv-drop" cx=".3" cy=".25" r=".75"><stop stop-color="white"/><stop offset=".6" stop-color="#76bfd0"/><stop offset="1" stop-color="#22586c"/></radialGradient>
      <linearGradient id="cv-mist" x2="0" y2="1">
        <stop stop-color="#c9471a" stop-opacity=".07"/><stop offset=".5" stop-color="#d66425"/><stop offset="1" stop-color="#dd7533" stop-opacity=".29"/>
      </linearGradient>
      <linearGradient id="cv-shelf">
        <stop stop-color="#d7cdad" stop-opacity="0"/><stop offset=".15" stop-color="#ded2af"/><stop offset=".84" stop-color="#e4d6b8"/><stop offset="1" stop-color="#e3ce91" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path d="M0 141H450V177H0Z" fill="url(#cv-shelf)" opacity=".7"/>
    <path d="M15 141H424M31 177H416M70 180H327M360 180H394" fill="none" stroke="#72694c" opacity=".7"/>
    ${vessel(120,!!lids[0],false)}${vessel(330,!!lids[1],true)}
  </svg>`,
    css:`
.cv-plate{width:100%;height:100%;display:block;pointer-events:none}
.cv-column{transform-origin:0 132px}
.cv-wisp + .cv-wisp{opacity:0}
.cv-light,.cv-steam{opacity:0}
@media(prefers-reduced-motion:no-preference){
 .cv-column{transition:transform .45s cubic-bezier(.17,.71,.29,1)}
 .cv-light,.cv-steam{transition:opacity .52s}
 .cv-wisp{animation:cv-curl 3.8s ease-out infinite;transform-origin:0 0}
 @keyframes cv-curl{
  0%{transform:rotate(-5deg) scale(.55,.22);opacity:0}
  32%{opacity:.95}
  61%{transform:translate(1px,-3px) rotate(4deg) scale(.94,1);opacity:.84}
  100%{transform:translate(4px,-17px) rotate(-5deg) scale(1.34,.8);opacity:0}
 }
 .cv-shimmer{animation:cv-glint 4s ease-in-out infinite alternate}
 @keyframes cv-glint{to{transform:translate(4px,1.2px);opacity:.48}}
}`,
    script:`
function illustrate(values,low,high,progress) {
  document.querySelectorAll('.cv-specimen').forEach((cup,i)=>{
    const clamp=n=>Math.max(0,Math.min(1,n))
    const heat=clamp((values[i]-20)/55)
    const level=high>low ? clamp((values[i]-low)/(high-low)) : .5
    cup.querySelector('.cv-column').style.transform='scaleY('+((12+100*level)/112)+')'
    cup.querySelectorAll('.cv-light').forEach(node=>node.style.opacity=heat)
    const steam=cup.querySelector('.cv-steam')
    if(steam)steam.style.opacity=clamp((values[i]-28)/32)
  })
}`,
  }
}
