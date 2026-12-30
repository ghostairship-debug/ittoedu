// Both carriages share one scale. Moving the ends independently also covers
// crossings: the illuminated distance contracts to zero before growing again.
export function comparator() {
  const rail = (y:number) => `
    <g transform="translate(0 ${y})">
      <rect x="18" y="-10" width="404" height="20" rx="6" fill="#152b2c" stroke="#765428"/>
      <rect x="20" y="-5" width="400" height="11" rx="5" fill="url(#rc-steel)" stroke="#071f23"/>
      <path d="M24 1H416" stroke="#c49649" stroke-width="5" stroke-dasharray="1.5 2.5"/>
      <path d="M23 -4H417" stroke="#fffad1"/>
      <path d="M22 7H418" stroke="#a5b4a1"/>
    </g>`
  const carriage = (top:boolean) => `
    <g class="rc-carriage" transform="translate(220 0)" color="${top?'#007778':'#c64a25'}">
      <g transform="${top?'translate(0 0)':'translate(0 178) scale(1 -1)'}">
        <path d="M-7 48H7L0 70Z" fill="currentColor" stroke="#332920"/>
        <path d="M-4 49L0 63V49Z" fill="#fff8db" opacity=".54"/>
        <path d="M-39 48V14L-31 6H31L39 14V48L34 53H-34Z" fill="url(#rc-brass)" stroke="#563618" stroke-width="1.5"/>
        <path d="M-37 47V15L-30 8H30L37 15" stroke="#fff4bc" fill="none"/>
        <rect x="-31" y="12" width="62" height="34" rx="6" fill="#24302c" stroke="#fff0bc"/>
        <rect x="-29" y="14" width="58" height="30" rx="5" fill="currentColor"/>
        <rect x="-29" y="14" width="58" height="30" rx="5" fill="url(#rc-glass)"/>
        <path d="M-28 17Q-14 23 29 24V19Q29 15 24 15H-24Q-27 15-28 17" fill="#fff" opacity=".1"/>
        <path d="M-34.5 19V42M34.5 19V42" stroke="#583313" stroke-dasharray="1 2" stroke-width="4"/>
        <path d="M-30 49H30" stroke="#7d541e"/>
      </g>
      <text x="0" y="${top?36:156}" fill="#fff9df"></text>
    </g>`
  const ticks=Array.from({length:41},(_,i)=>{
    const h=i%10===0?15:i%5===0?10:5
    return `M${44+8.8*i} 55v${h}M${44+8.8*i} 123v-${h}`
  }).join('')
  const html=`<svg class="rc-rule" viewBox="0 0 440 178" aria-hidden="true">
    <defs>
      <linearGradient id="rc-brass" x2="1" y2=".3">
        <stop stop-color="#96602a"/><stop offset=".12" stop-color="#f8dda1"/><stop offset=".28" stop-color="#c59247"/>
        <stop offset=".66" stop-color="#fff2bf"/><stop offset=".93" stop-color="#bd8338"/><stop offset="1" stop-color="#89552b"/>
      </linearGradient>
      <linearGradient id="rc-steel" x2="0" y2="1">
        <stop stop-color="#607169"/><stop offset=".27" stop-color="#faf8d6"/><stop offset=".61" stop-color="#89703f"/><stop offset="1" stop-color="#453a29"/>
      </linearGradient>
      <linearGradient id="rc-glass" x2="0" y2="1">
        <stop stop-color="#001319" stop-opacity=".55"/><stop offset=".4" stop-color="#001319" stop-opacity=".08"/>
        <stop offset="1" stop-color="#001319" stop-opacity=".27"/>
      </linearGradient>
      <linearGradient id="rc-bone" x2="0" y2="1">
        <stop stop-color="#bfaa76"/><stop offset=".18" stop-color="#fff9dc"/><stop offset=".8" stop-color="#f8edc4"/><stop offset="1" stop-color="#d3b880"/>
      </linearGradient>
      <pattern id="rc-hatch" width="6" height="6" patternTransform="rotate(30)" patternUnits="userSpaceOnUse">
        <rect width="6" height="6" fill="#efb441"/><rect width="1.6" height="6" fill="#955026"/>
      </pattern>
    </defs>
    <rect x="5" y="26" rx="17" width="430" height="130" fill="#665033" opacity=".17"/>
    <rect x="6" y="23" rx="16" width="428" height="130" fill="#243e40" stroke="#362a17" stroke-width="2"/>
    <rect x="8" y="25" rx="14" width="424" height="126" fill="none" stroke="#a4b1a2"/>
    ${rail(38)}${rail(140)}
    <rect x="11" y="51" rx="5" width="418" height="76" fill="url(#rc-brass)" stroke="#271d14"/>
    <rect x="28" y="54" width="384" height="70" rx="2" fill="url(#rc-bone)" stroke="#88582a"/>
    ${[19,421].map((x,i)=>`<g transform="translate(${x} 89) rotate(${i?-32:28})">
      <circle r="6" fill="#583517"/><circle cy="-.5" r="5" fill="url(#rc-steel)"/>
      <path d="M-4 -.5H4" stroke="#413629" stroke-width="1.6"/>
    </g>`).join('')}
    <rect class="rc-window" y="55" height="68" fill="#f4b145" opacity=".28"/>
    <path d="${ticks}" stroke="#5b4a30" stroke-width="1.25"/>
    <path d="M44 102H396" stroke="#997f4f" stroke-width=".75"/>
    <rect class="rc-span" y="98" height="8" fill="url(#rc-hatch)"/>
    <path class="rc-edge" stroke="#007778" stroke-width="2" d="M0 67V107"/>
    <path class="rc-edge" stroke="#c64a25" stroke-width="2" d="M0 111V97"/>
    <g class="rc-numbers" fill="#392e1e" stroke="#fff4cb" stroke-linejoin="round" stroke-width="3" paint-order="stroke">
      ${Array.from({length:5},(_,i)=>`<text x="${44+88*i}" y="91"></text>`).join('')}
    </g>
    ${carriage(true)}${carriage(false)}
  </svg>`
  const css=`
.rc-rule{display:block;width:100%;height:100%;text-anchor:middle;font:700 21px "Bahnschrift",Arial,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:0}
.rc-rule .rc-numbers{font-size:17px}
.rc-rule.rc-travel .rc-carriage text{opacity:0}
@media(prefers-reduced-motion:no-preference){
 .rc-rule:not(.rc-travel) .rc-carriage text{transition:opacity .12s}
}
`
  return {html,css,script:ruleScript}
}

const ruleScript=`
const rule = document.querySelector('.rc-rule')
const blocks = rule.querySelectorAll('.rc-carriage'), ends = rule.querySelectorAll('.rc-edge')
const widths = rule.querySelectorAll('.rc-window,.rc-span')
const stillRule = matchMedia('(prefers-reduced-motion: reduce)')
let ruleFrame, penPositions
function illustrate(values,low,high,progress){
  const stops = values.map(value=>high>low?44+352*((value-low)/(high-low)):220)
  function digits(el,v,width,max) {
    const word=String(v).replace('-','−')
    el.textContent=word
    el.setAttribute('font-size',Math.min(max,width/(word.length*.62)))
  }
  rule.querySelectorAll('.rc-numbers text').forEach((el,i)=>{
    if(high===low&&i!==2){el.textContent='';return}
    const v=low+(high-low)*i/4
    digits(el,Number(v.toPrecision(10)),i===0||i===4?35:78,17)
  })
  blocks.forEach((el,i)=>digits(el.querySelector('text'),values[i],52,21))
  function position(xs) {
    penPositions=xs
    blocks.forEach((el,i)=>{
      const t='translate('+xs[i]+' 0)'
      el.setAttribute('transform',t)
      ends[i].setAttribute('transform',t)
    })
    widths.forEach(el=>{
      el.setAttribute('x',Math.min(...xs))
      el.setAttribute('width',Math.abs(xs[0]-xs[1]))
    })
  }
  cancelAnimationFrame(ruleFrame)
  const from=penPositions
  function settle(){
    position(stops)
    rule.classList.remove('rc-travel')
  }
  if(!from||stillRule.matches||!rule.getClientRects().length||from.every((x,i)=>x===stops[i]))return settle()
  rule.classList.add('rc-travel')
  const start=performance.now()
  const slide=now=>{
    const t=Math.min(1,Math.max(0,(now-start)/340))
    if(t===1||stillRule.matches)return settle()
    const u=t*t*(3-2*t)
    position(stops.map((x,i)=>from[i]+(x-from[i])*u))
    ruleFrame=requestAnimationFrame(slide)
  }
  ruleFrame=requestAnimationFrame(slide)
}
`
