// A pair of rotary presses on a shared paper scale. Stamp the fixed chassis
// twice and animate only the moving parts, including reverse scrubbing.
function repeats(n:number, draw:(index:number)=>string) {
  return Array.from({length:n},(_,i)=>draw(i)).join('')
}

function gear(teeth:number) {
  const pitch = teeth*1.5
  const roof = pitch+1.95
  const ring = pitch-2.36
  const spokes = teeth===20?6:4
  const edge = repeats(teeth,i=>{
    const point = (offset:number,r:number) => {
      const a=(i+offset)*2*Math.PI/teeth
      return (r*Math.cos(a)).toFixed(2)+','+(r*Math.sin(a)).toFixed(2)
    }
    return [point(-.32,ring),point(-.19,roof),point(.19,roof),point(.32,ring)].join(' ')+' '
  })
  return `<g id="pinion-${teeth}" fill="url(#pr-brass)" stroke="#643d16" stroke-width=".8">
    <path fill-rule="evenodd" d="M${edge}ZM-${pitch-6} 0a${pitch-6} ${pitch-6} 0 1 0 ${2*(pitch-6)} 0a${pitch-6} ${pitch-6} 0 1 0 -${2*(pitch-6)} 0"/>
    <circle r="${ring-1.5}" fill="none" stroke="#ffe5a2" stroke-width=".9"/>
    ${repeats(spokes,i=>`<g transform="rotate(${i*360/spokes})">
      <path d="M-4.2 1L-2.5 -${pitch-7}Q-2.5 -${pitch-6} -4 -${pitch-5}H4Q2.5 -${pitch-6} 2.5 -${pitch-7}L4.2 1Z"/>
      <path d="M-2 -4L-1.4 -${pitch-7}" stroke="#fff2c0"/>
    </g>`)}
    <circle r="7.5"/><circle r="5.2" fill="#36434a"/>
    <circle r="3.5" fill="url(#pr-steel)"/><path d="M-2 1L2 -1" stroke="#193236"/>
    <circle cx="${pitch-4}" r="1.6" fill="currentColor"/>
  </g>`
}

const definitions = () => `
<defs>
  <linearGradient id="pr-brass" x2=".42" y2="1">
    <stop stop-color="#fff4c2"/><stop offset=".16" stop-color="#f5c465"/><stop offset=".4" stop-color="#c68030"/>
    <stop offset=".65" stop-color="#ffde85"/><stop offset="1" stop-color="#ad6224"/>
  </linearGradient>
  <linearGradient id="pr-steel" x2=".34" y2="1">
    <stop stop-color="#3a5555"/><stop offset=".18" stop-color="#fcf5df"/><stop offset=".41" stop-color="#b8c4b9"/>
    <stop offset=".7" stop-color="#4f696c"/><stop offset=".93" stop-color="#a8babe"/><stop offset="1" stop-color="#344644"/>
  </linearGradient>
  <linearGradient id="pr-paint" x2=".42" y2="1">
    <stop stop-color="#fffadc" stop-opacity=".34"/><stop offset=".4" stop-color="#fffadc" stop-opacity="0"/>
    <stop offset="1" stop-color="#091924" stop-opacity=".66"/>
  </linearGradient>
  <linearGradient id="pr-sheet" x2=".25" y2="1">
    <stop stop-color="#fff"/><stop offset=".55" stop-color="#fff7df"/><stop offset="1" stop-color="#e2c598"/>
  </linearGradient>
  <radialGradient id="pr-shadow"><stop stop-color="#4c382a" stop-opacity=".42"/><stop offset="1" stop-color="#5b4733" stop-opacity="0"/></radialGradient>
  <pattern id="pr-hatch" patternUnits="userSpaceOnUse" width="3" height="3"><path d="M0 3L3 0" stroke="#082b2e" stroke-width=".9"/></pattern>
  <pattern id="pr-edges" patternUnits="userSpaceOnUse" width="5" height="3">
    <rect width="5" height="3" fill="#fff9e6"/><path d="M0 2H5" stroke="#c6af83" stroke-width=".7"/>
  </pattern>
  <pattern id="pr-leaves" patternUnits="userSpaceOnUse" width="4" height="3">
    <rect width="4" height="3" fill="#d0bd93"/><path d="M0 2.2H4" stroke="#9f885c" stroke-width=".8"/>
  </pattern>
  <g id="pr-bolt" stroke="#163236" stroke-width=".8">
    <circle r="2.2" fill="url(#pr-brass)"/><path d="M-1.4 .8L1.4 -.8"/>
  </g>
  ${gear(20)}${gear(12)}
  <g id="pr-cylinder">
    <path d="M-7 -16L26 -30C47 -39 61 -7 40 2L7 16Z" fill="url(#pr-steel)" stroke="#183639"/>
    <path d="M-7 -16L26 -30C47 -39 61 -7 40 2L7 16Z" fill="currentColor" opacity=".55"/>
    <path d="M7 -13L40 -27M11 -10L44 -24" fill="none" stroke="#fff3c5" stroke-width="2" opacity=".66"/>
    <circle r="17.4" fill="url(#pr-steel)" stroke="#142929" stroke-width="1.3"/>
    <circle r="14.7" fill="currentColor" stroke="#263230"/>
    <circle r="14.7" fill="url(#pr-paint)"/>
    <circle r="12.6" fill="none" stroke="#fff4c2" stroke-opacity=".64" stroke-width=".7"/>
  </g>
  <g id="pr-bearing">
    <circle r="7" fill="url(#pr-brass)" stroke="#442e20"/>
    <circle r="4.7" fill="url(#pr-steel)" stroke="#633a15"/>
    <path d="M-3 0H3" stroke="#283335" stroke-width="1.5"/>
    <path d="M-1.1 -12V-8H1.1V-12Z" fill="#fff6dd" stroke="#243739" stroke-width=".4"/>
  </g>
  <g id="pr-print">
    <path d="M0 0H53L86 -14H33Z" fill="url(#pr-sheet)" stroke="#826b47" stroke-width=".8"/>
    <path d="M10 -2.5H54L59 -4.6H15Z" fill="currentColor"/>
    <path d="M20 -6H32M24 -8H35M29 -10H40M34 -12H45M37 -6H60M41 -8H64M46 -10H69M51 -12H74" fill="none" stroke="#4e625c" stroke-width="1"/>
  </g>
  <g id="pr-chassis" stroke="#153333" stroke-linejoin="round">
    <ellipse cx="107" cy="150" rx="107" ry="23" fill="url(#pr-shadow)" stroke="none"/>
    <path d="M13 150V161H30L36 149H84V161H101L115 153V142M160 144V156H174L185 149V141" fill="#1d3434"/>
    <path d="M9 143L42 129H210L177 143Z" fill="url(#pr-steel)"/>
    <path d="M9 143H177V151L171 154H9Z" fill="#233e3f"/>
    <path d="M177 143L210 129V136L177 151Z" fill="#102827"/>
    <path d="M11 145H176" stroke="#f3bf6a" stroke-width="2"/>
    <path d="M11 149H174" fill="none" stroke="#749187" stroke-width="1"/>
    <path d="M14 48L47 34H143L110 48Z" fill="url(#pr-steel)"/>
    <path d="M110 48L143 34V84L123 139L110 143Z" fill="#2a4644"/>
    <path d="M110 58L143 44V84L123 139L110 143Z" fill="url(#pr-hatch)"/>
    <path d="M114 85L138 75M114 92L138 82M114 99L135 90" fill="none" stroke="#1d3337" stroke-width="3.2"/>
    <path d="M15 46H108L113 51V138L108 143H10V51Z" fill="currentColor"/>
    <path d="M15 46H108L113 51V138L108 143H10V51Z" fill="url(#pr-paint)"/>
    <path d="M16 62V57H106V62M16 128V135H100" stroke="#ffedb5" opacity=".7" stroke-width=".75" fill="none"/>
    <path d="M12 138V52L16 48H107L110 51V135" stroke="#ffe9a3" opacity=".66" fill="none"/>
    <path d="M12 140H109L113 136" stroke="#152727" stroke-width="3" fill="none"/>
    <path d="M11 51H110" stroke="#17302f" stroke-width="2"/>
    <path d="M20 60H49M20 64H44M20 68H36" fill="none" stroke-width="1.7"/>
    <path d="M20 61H49M20 65H44M20 69H36" fill="none" stroke="#ffe3a3" stroke-width=".65"/>
    <circle cx="49" cy="103" r="35" fill="#0d2629" stroke="#edcf81" stroke-width="1.4"/>
    <circle cx="88" cy="75" r="22" fill="#0d2629" stroke="#edcf81" stroke-width="1.4"/>
    <path d="M63 78L84 62L100 82L78 98Z" stroke="none" fill="#0d2629"/>
    <path d="M49 69A34 34 0 1 0 83 103M67 75A21 21 0 0 1 108 75" stroke="#305963" stroke-width="2.5" fill="none"/>
    <rect x="88" y="102" width="20" height="24" fill="url(#pr-brass)" rx="1.8"/>
    <path d="M91 107H105M91 111H105M91 115H102M91 119H105" stroke="#725425" stroke-width="1.5"/>
    <use href="#pr-bolt" x="17" y="56"/><use href="#pr-bolt" x="105" y="134"/><use href="#pr-bolt" x="17" y="134"/>
    <path d="M34 38Q66 23 102 28L108 28V44H42Z" fill="#182f2f"/>
    <path d="M12 42Q11 29 19 20L56 9Q43 14 42 30Z" fill="url(#pr-steel)"/>
    <use href="#pr-cylinder" x="36" y="36" color="#f2e2bd"/>
    <use href="#pr-cylinder" x="81" y="36"/>
    <path d="M83 56L116 42Q139 36 178 47Q193 51 199 59L166 73Q161 61 146 60Q108 54 83 56Z" fill="url(#pr-sheet)" stroke="#92764b"/>
    <path d="M110 53L126 46L136 46L120 53ZM149 57L169 49L178 52L158 60Z" fill="currentColor" stroke="none"/>
    <path d="M163 65Q172 59 191 54" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M95 54L120 43L127 43L103 54Z" fill="#153533" fill-opacity=".3" stroke="none"/>
    <path d="M115 143H178" fill="none" stroke="#ffe4a3"/>
    <path d="M117 143V76H124V143" fill="#f7e8b9"/>
    <path d="M118 77V141" stroke="#9b7231" stroke-width=".8"/>
    ${repeats(11,i=>`<path d="M${i%5?121:117} ${142-i*6}H124" stroke-width="${i%5?.9:1.4}"/>`)}
  </g>
</defs>`

const machine = (x:number, color:string) => `
  <g transform="translate(${x} 3)" class="pr-machine" color="${color}">
    <use href="#pr-chassis"/>
    <g transform="matrix(1 .05 -1 .425 140 50.8)">
      <path d="M-11 0H11" class="pr-stream" stroke="#344f4a" stroke-dasharray="2 3" stroke-width="17"/>
    </g>
    <g transform="translate(49 103)"><use class="pr-drive" href="#pinion-20"/></g>
    <g transform="translate(87.83 74.79)"><use class="pr-driven" href="#pinion-12"/></g>
    <g transform="translate(36 36)"><use class="pr-winding" href="#pr-bearing"/></g>
    <g transform="translate(81 36)"><use class="pr-winding" href="#pr-bearing"/></g>
    <g class="pr-stack" transform="translate(124 142)">
      <rect class="pr-height" width="53" fill="url(#pr-edges)" stroke="#95784b" stroke-width=".8"/>
      <path class="pr-end" fill="url(#pr-leaves)" transform="translate(53 0) skewY(-23)" stroke="#846c46" stroke-width=".8"/>
      <g class="pr-top"><use href="#pr-print"/><path d="M-11 0L-5 -3V3Z" fill="currentColor" stroke="#fff1c3" stroke-width=".7"/></g>
    </g>
    <g class="pr-flight" opacity="0"><use href="#pr-print"/></g>
  </g>`

const motion = `
const pressDrive = Array.from(document.querySelectorAll('.pr-machine'),machine=>{
  const pick=selector=>machine.querySelector(selector)
  const driver=pick('.pr-drive'), driven=pick('.pr-driven'), rollers=machine.querySelectorAll('.pr-winding')
  const stack=pick('.pr-stack'), paper=pick('.pr-height'), end=pick('.pr-end')
  const top=pick('.pr-top'), sheet=pick('.pr-flight'), stream=pick('.pr-stream')
  let position, target, frame
  function render(r,flight){
    position=r
    const angle=756*r
    driver.setAttribute('transform','rotate('+(angle-36)+')')
    driven.setAttribute('transform','rotate('+(159-angle*5/3)+')')
    for(const bearing of rollers)bearing.setAttribute('transform','rotate('+(angle*5/3)+')')
    stream.setAttribute('stroke-dashoffset',-96*r)
    const height=60*r
    stack.setAttribute('opacity',r>0?1:0)
    paper.setAttribute('height',height)
    paper.setAttribute('y',-height)
    end.setAttribute('d','M0 0H33v-'+height+'H0Z')
    top.setAttribute('transform','translate(0 '+(-height)+')')
    const t=flight
    sheet.setAttribute('opacity',Math.min(1,t*7,(1-t)*12))
    const y=56+(86-height)*t*t
    sheet.setAttribute('transform','translate('+(109+15*t)+' '+y+') skewY('+(14*(1-t))+') scale('+(0.78+.22*t)+' 1)')
  }
  return (r,instant)=>{
    if(target===r&&!instant)return
    cancelAnimationFrame(frame)
    target=r
    if(instant||position==null||r===position)return render(r,0)
    const start=performance.now(), from=position
    function tick(now){
      const t=Math.min(1,Math.max(0,(now-start)/690))
      render(from+(r-from)*t*t*(3-2*t),r>from?t:1-t)
      if(t<1)frame=requestAnimationFrame(tick)
    }
    tick(start)
  }
})
function illustrate(values,low,high,progress){
  const instant=matchMedia('(prefers-reduced-motion: reduce)').matches
  const base=Math.min(0,low)
  pressDrive.forEach((set,j)=>set(Math.max(0,Math.min(1,(values[j]-base)/(high-base||1))),instant))
}
`

export function press() {
  return {
    html:`<svg class="pr-pair" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 180" aria-hidden="true">${definitions()}${machine(0,'#007778')}${machine(220,'#c64a25')}</svg>`,
    css:'.pr-pair{display:block;width:100%;height:100%;overflow:visible}',
    script:motion,
  }
}
