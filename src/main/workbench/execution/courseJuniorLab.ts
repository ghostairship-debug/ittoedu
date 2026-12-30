import type { z } from 'zod'
import type { labSchema } from './courseLab'

export function juniorLab(lab: z.infer<typeof labSchema>, helper: string): {html: string; css: string; script: string} {
  const lids = lab.scene
  const samples = lab.series.map((_, i) =>
    `<button class="sample" type="button" style="--team:${i ? '#ff8362' : '#26c6ad'}">
      <span class="scene-cup">${cup(i, Array.isArray(lids) && lids[i] === 'covered')}</span>
      <span class="bubble"><b></b><output></output></span>
    </button>`).join('')
  return {
    html: `<section class="objects" aria-label="观察两杯水的温度">
      <div class="playfield">
        <div class="speckles" aria-hidden="true"></div>
        <div class="host">${helper}<p class="talk"></p></div>
        ${samples}
      </div>
      <div class="timeline">
        <button id="spin" type="button">▶ 看变化</button>
        <div class="track"><input type="range" min="0" step="1" value="0" aria-label="选择观测点">
          <div class="instants"></div>
        </div>
        <b class="instant"></b>
      </div>
    </section>`,
    css: cupStyle + stageStyle,
    script: juniorScript,
  }
}

// This runs inside the recorder. The cups and the plot share its cursor,
// timer and measurements, including changes made from the record book.
const juniorScript = `
;(() => {
  const samples = Array.from(document.querySelectorAll('.objects .sample'))
  const cups = samples.map(sample => sample.querySelector('.scene-cup'))
  const dock = append(scene, 'div', null, 'mini-cups')
  const host = $('.objects .host'), talk = host.querySelector('.talk')
  const slider = $('.objects .track input'), spin = $('#spin'), moment = $('.objects .instant')
  const instants = $('.objects .instants')
  const marks = ticks.map((t,i) => {
    const mark = btn(instants, fmt(t), () => seek(i))
    mark.dataset.t = i
    mark.setAttribute('aria-label', '定位到 '+val(i))
    return mark
  })
  slider.max = last
  slider.oninput = () => seek(+slider.value)
  spin.onclick = toggle
  samples.forEach((sample,j) => {
    sample.querySelector('b').textContent = names[j]
    cups[j].style.setProperty('--team', sample.style.getPropertyValue('--team'))
    sample.onclick = () => seek(cursor === last ? 0 : cursor+1)
  })
  buttons.forEach((button,i) => button.textContent = ['观察','看图','找证据','说理由'][i])
  if (last >= 2) {
    const forecast = btn($('.objects .timeline'), '猜一猜', beginForecast)
    forecast.className = 'guess-last'
    forecast.setAttribute('aria-label','预测末点')
  }

  onObservation = () => {
    const observing = courseAt === 0 && !masked && !guesses
    rack.toggleAttribute('data-observing', observing)
    samples.forEach((sample,j) => {
      const cup = cups[j], value = series[j][cursor]
      if (observing && cup.parentNode !== sample) sample.prepend(cup)
      if (!observing && cup.parentNode !== dock) dock.append(cup)
      cup.style.setProperty('--heat', Math.max(0, Math.min(1, (value-20)/55)))
      sample.querySelector('output').textContent = fmt(value)+'℃'
      sample.setAttribute('aria-label',names[j]+' '+fmt(value)+'℃，'+(cursor===last?'回到第一次':'看下一次读数'))
    })
    if (!observing) return
    moment.textContent = val(cursor)
    slider.value = cursor
    slider.setAttribute('aria-valuetext', val(cursor))
    slider.style.setProperty('--pos', 100*cursor/last+'%')
    marks.forEach((mark,i) => mark.setAttribute('aria-current', String(i === cursor)))
    const gap = Math.abs(diff(series[0][cursor],series[1][cursor]))
    talk.textContent = cursor === 0
      ? (gap ? '哪杯水更热？' : '两杯水一样热。')+'点杯子看下一次！'
      : gap ? '现在相差 '+fmt(gap)+'℃。哪一杯更热？' : '这一次，两杯水的温度一样！'
    host.dataset.emotion = !cursor ? 'think' : cursor === last ? 'joy' : ''
    spin.textContent = timer ? 'Ⅱ 暂停' : cursor === last ? '↻ 再看一次' : '▶ 看变化'
  }
  onObservation()
  next.textContent = '去看曲线 →'
})()
`

const cupStyle = `
.cup .cup-team{fill:var(--team,#14bdba)}
.cup .cup-steam{opacity:clamp(0,calc(var(--heat,1)*1.25),1)}
.cup .cup-steam g{animation:cupWisp 3s ease-in-out infinite}
.cup .cup-steam g:nth-child(2){animation-delay:-1.7s}
.cup .cup-steam g:nth-child(3){animation-delay:-.8s}
.cup .cup-fizz{opacity:calc(.25 + .75 * var(--heat,1))}
.cup .cup-fizz g{animation:cupRise 4s ease-in infinite}
.cup .cup-fizz g:nth-child(2){animation-delay:-2s}
.cup .cup-fizz g:nth-child(3){animation-delay:-1s}
.cup .cup-eyes{transform-origin:130px 155px;animation:cupBlink 5s infinite}
.cup .cup-dew{animation:cupDew 6s ease-in-out infinite}
@keyframes cupWisp{0%,100%{transform:translate(-2px,4px);opacity:.62}50%{transform:translate(2px,-3px);opacity:1}}
@keyframes cupRise{0%{transform:translateY(3px);opacity:0}25%,72%{opacity:1}100%{transform:translateY(-21px);opacity:0}}
@keyframes cupBlink{0%,44%,48%,100%{transform:scaleY(1)}46%{transform:scaleY(.08)}}
@keyframes cupDew{0%,100%{transform:translateY(-2px)}50%{transform:translateY(2px)}}
@media(prefers-reduced-motion:reduce){.cup .cup-steam g,.cup .cup-fizz g,.cup .cup-eyes,.cup .cup-dew{animation:none}}
`

function cup(id: number, covered: boolean) {
  const ink='#14476b', ref=(name: string)=>'url(#cup-'+id+'-'+name+')'
  const gradient=(name: string, colors: [number, string, number?][], vertical=false)=>`<linearGradient id="cup-${id}-${name}" ${vertical?'x2="0" y2="1"':''}>${colors.map(([n,c,a=1])=>`<stop offset="${n}%" stop-color="${c}" stop-opacity="${a}"/>`).join('')} </linearGradient>`
  const pair=(draw: string)=>[1,-1].map(dir=>`<g transform="translate(${dir===1?0:260} 0) scale(${dir} 1)">${draw} </g>`).join('')
  const drop=(x: number, y: number, s: number)=>`<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 -8C-1 -4 -6 -1 -6 3A6 6 0 0 0 6 3C6 -1 1 -5 0 -8Z" fill="#82e5fa" stroke="#378fb7" stroke-width="1.6"/><path d="M-2 1L-3 3" stroke="white" stroke-width="2.6"/></g>`
  const steam = ['M87 45C68 31 104 26 87 14','M130 41C109 27 149 23 130 9','M172 45C154 31 188 28 172 16'].map(d=>`<g><path d="${d}" stroke="#2296be" stroke-opacity=".44" stroke-width="12"/><path d="${d}" stroke="white" stroke-width="7.5"/></g>`).join('')
  const ticks=Array.from({length:7},(_,i)=>`M0 ${16*i}h${i%2?7:14}`).join('')
  return `<svg class="cup" viewBox="0 0 260 255" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round">
    <defs>
      ${gradient('glass',[[0,'#67cce5'],[9,'#c3f8ff'],[28,'#ffffff',.83],[67,'#ebfcff',.72],[89,'#abecf9'],[100,'#63badc']])}
      ${gradient('water',[[0,'#8af1fb'],[48,'#59d9f8'],[100,'#219add']],true)}
      ${gradient('edge',[[0,'#0e73c0',.4],[18,'white',.08],[48,'white',.2],[77,'white',0],[100,'#006dba',.4]])}
      ${gradient('pool',[[0,'#49c6e9'],[62,'#8df6fe'],[100,'#cafffe']],true)}
      ${gradient('lid',[[0,'#ff8736'],[14,'#ffb84a'],[43,'#ffc550'],[88,'#ff892c'],[100,'#ee6529']])}
    </defs>
    <ellipse cx="130" cy="238" rx="102" ry="11.5" fill="#1d739b" opacity=".15"/>
    <path d="M36 65L48 215C49 235 86 243 130 243S211 235 212 215L224 65Z" fill="${ref('glass')}" stroke="${ink}" stroke-width="5"/>
    <path d="M45 103L54 207C57 232 202 232 206 207L215 103Z" fill="${ref('water')}"/>
    <path d="M45 103L54 207C57 232 202 232 206 207L215 103Z" fill="${ref('edge')}"/>
    <ellipse cx="130" cy="103" rx="85" ry="17" fill="${ref('pool')}" stroke="#27acd9" stroke-width="2.7"/>
    <path d="M62 102Q75 93 119 92M150 115Q183 113 197 105" stroke="white" opacity=".88" fill="none" stroke-width="4"/>
    <ellipse cx="138" cy="92" rx="6" ry="2.1" fill="white"/>
    <path d="M48 205C57 229 202 229 212 205L211 218C206 249 54 249 49 218Z" class="cup-team" fill="#14bdba" stroke="${ink}" stroke-width="3.6"/>
    <path d="M57 217Q70 230 116 230" fill="none" stroke="white" stroke-width="4.5" opacity=".75"/>
    <path d="M184 232Q201 229 206 220" stroke="${ink}" opacity=".24" stroke-width="4" fill="none"/>
    <g fill="white" fill-opacity=".3" stroke="white" stroke-width="1.9" class="cup-fizz">
      <g><circle cx="118" cy="143" r="3.6"/><circle cx="181" cy="202" r="5.5"/><circle cx="168" cy="199" r="2.2"/></g>
      <g><circle cx="82" cy="199" r="5"/><circle cx="93" cy="206" r="2.3"/><circle cx="184" cy="144" r="3.2"/></g>
      <g><circle cx="75" cy="146" r="3"/><circle cx="150" cy="209" r="4.2"/><circle cx="139" cy="143" r="2.4"/></g>
    </g>
    ${pair(`<path d="M49 77L52 111M53 122L54 130M58 185L59 197" fill="none" stroke="white" stroke-width="6" opacity=".88"/><path d="${ticks}" fill="none" transform="translate(55 94) skewX(4.6)" stroke="#16678f" stroke-width="3.2" opacity=".84"/>`)}
    <g fill="#ff93a1">
      <ellipse cx="88" cy="173" rx="12" ry="7"/><ellipse cx="172" cy="173" rx="12" ry="7"/>
      ${pair(`<path d="M84 171l-2 3M91 171l-2 3" stroke="#ffe3d7" stroke-width="2.8"/>`)}
    </g>
    <g class="cup-eyes" style="animation-delay:${covered?'-2.3s':'0s'}">
      ${[98,162].map(x=>`<g transform="translate(${x} 155)"><ellipse rx="10.5" ry="13.6" fill="#12375a"/><ellipse cy="6" rx="6.7" ry="4" fill="#22629a"/><circle cx="-3" cy="-5" r="4.4" fill="white"/><circle cx="4" cy="4" r="2.2" fill="white"/></g>`).join('')}
    </g>
    <path d="M117 167Q130 171 143 167C142 192 118 192 117 167Z" fill="#502b48" stroke="#143854" stroke-width="3.6"/>
    <path d="M122 177Q130 173 138 177Q130 189 122 177" fill="#ff8a93"/>
    <path d="M90 136Q96 131 103 134M157 134Q164 131 170 136" stroke="${ink}" stroke-width="3.5" fill="none"/>
    <ellipse cx="130" cy="63" rx="97" ry="19" fill="#e2fcff" stroke="${ink}" stroke-width="5"/>
    <ellipse cx="130" cy="63" rx="86" ry="12.5" fill="${ref('glass')}" stroke="#4eafd0" stroke-width="2.6"/>
    <path d="M62 71Q78 76 113 77" fill="none" stroke="white" stroke-width="4.5"/>
    ${covered?`
    <g class="cup-dew">${drop(85,90,.86)}${drop(104,87,.5)}${drop(162,90,.68)}${drop(183,85,.95)}</g>
    <path d="M29 50V63C29 90 231 90 231 63V50Z" fill="${ref('lid')}" stroke="${ink}" stroke-width="5"/>
    <ellipse cx="130" cy="50" rx="101" ry="20" fill="#ffce5a" stroke="${ink}" stroke-width="4.6"/>
    <path d="M50 49Q61 42 93 40M54 65L65 67" fill="none" stroke="#fff3af" stroke-width="5.3"/>
    <ellipse cx="132" cy="47" rx="34" ry="7" fill="#ee7826" opacity=".69"/>
    <path d="M114 44L110 28Q130 20 150 28L146 44Q130 51 114 44Z" fill="#ff8f38" stroke="${ink}" stroke-width="4.5"/>
    <rect x="102" y="12" width="56" height="23" rx="11.5" fill="${ref('lid')}" stroke="${ink}" stroke-width="4.8"/>
    <path d="M112 22Q115 18 128 19" stroke="#fff6b9" stroke-width="4" fill="none"/>
    `:`<g class="cup-steam" fill="none">${steam}</g>`}
  </svg>`
}

const stageStyle = `
body[data-stageview=touch]{padding-inline:var(--edge);grid-template-columns:minmax(0,1.42fr) minmax(0,1fr);gap:0 2.3vw}
body[data-stageview=touch] .r-case{grid-column:1;background:#fffefa;border:3px solid #22526a;box-shadow:0 6px #204e6c22,inset 0 0 0 6px #e7f6f8; border-radius:2em}
.r-case:before,.r-case:after,.c-deck:before,.instrument-plot:before,.instrument-plot:after{display:none!important}
body[data-stageview=touch] .c-deck{grid-column:2;background:#fffef7;border:3px solid #28506b;box-shadow:0 6px #204e6c22;border-radius:1.8em;padding:1.12em 1.26em;margin:0;gap:.5em}
body[data-stageview=touch] .c-heading h1{font-size:1.58em;color:var(--ink)}
body[data-stageview=touch] .c-kicker{display:none}
body[data-stageview=touch] .c-nav{justify-content:space-between;background:transparent}
body[data-stageview=touch]:has(.r-notes[data-stage="0"][data-mode=forecast]) .c-nav [data-act=next]{color:var(--ink);opacity:.8}
body[data-stageview=touch] .r-index{gap:.92em}
body[data-stageview=touch] .r-index button{color:#34627a!important;background:none!important;border:none!important;box-shadow:none!important;border-radius:0;padding:.2em 0}
body[data-stageview=touch] .r-index button[aria-current]{color:#064373!important;box-shadow:inset 0 -.55em #ffdc60!important}
body[data-stageview=touch] .r-index button:before{display:none}
body[data-stageview=touch] .r-ledger:before{display:none}
.r-window{outline:none;border:0;box-shadow:none;border-radius:20px}
.instrument-plot{background:#f4fbff;box-shadow:none}
.r-console{padding-top:.12em}
.r-console button,.r-knob button,.r-console .r-clear,.r-notes button{border-radius:1.5em;background:#f9feff;color:#15445f;border:2px solid #2b5b71;box-shadow:0 2px #2b5b71}
.r-console .r-play{background:#ffda5b;border-radius:50%;outline:none}
.r-knob{background:#e0f0ff;color:var(--ink);border:none;border-radius:2em;box-shadow:none}
.r-knob div,.r-knob output{color:var(--ink)}
.r-rack *{text-shadow:none}
.r-console .r-pin[aria-pressed=true]{background:#fdd65d;box-shadow:0 2px #2b5b71}
.r-notes button[aria-pressed=true],.r-notes .r-action{color:white;background:#037773}
.r-notes{gap:.5em}
.r-notes .r-limit{font-size:.89em}
.r-claim{font-family:var(--face);line-height:1.4}
body[data-stageview] .r-notes .r-proof{margin-top:.45em}
body[data-stageview] .c-deck:has(.r-notes[data-stage="3"]) .c-heading h1{font-size:1.35em}
.objects{display:none}
body:has(.r-case[data-observing]){grid-template-columns:1fr;display:grid;grid-template-rows:auto minmax(min-content,1fr) auto;position:relative}
body:has(.r-case[data-observing]) :is(.r-case,.c-deck){display:none}
body:has(.r-case[data-observing]) .objects{display:flex;flex-direction:column;min-width:0;grid-column:1;grid-row:2;padding-top:.4em}
.objects .host{display:flex;flex-direction:column-reverse;align-items:center;grid-row:1/3;z-index:2;pointer-events:none}
.playfield{isolation:isolate;position:relative;display:grid;grid-template-columns:23% repeat(2,minmax(0,1fr));grid-template-rows:auto auto;gap:.3em 2vw;flex:1;align-content:center;padding:0 3vw 1.2em 0}
.playfield:before{content:"";position:absolute;z-index:-2;inset:68% calc(-1 * var(--edge)) -2em;background:repeating-linear-gradient(90deg,#eea35529 0 2px,transparent 2px 15vw),linear-gradient(#ffefab 1%,#ffe097 35%,#ffeebe);border-top:4px solid #d59546;box-shadow:inset 0 .45em #fff7c8}
.playfield:after{content:"";position:absolute;z-index:-1;inset:auto calc(-1 * var(--edge)) -2em;height:1.3em;background:#e89136;box-shadow:0 5px #af5c24,inset 0 5px #ffd176}
.speckles{position:absolute;inset:-1% calc(-1 * var(--edge)) 31%;z-index:-3;overflow:hidden;background:radial-gradient(ellipse 175px 115px at 99% 32%,#fff9 38%,transparent 39%),radial-gradient(ellipse 140px 100px at 94% 36%,#fff9 35%,transparent 36%),radial-gradient(ellipse 130px 95px at 26% 43%,#fff7 47%,transparent 48%),radial-gradient(ellipse 142px 110px at 30% 38%,#fff7 43%,transparent 44%)}
.speckles:before,.speckles:after{content:"✦";position:absolute;left:57%;top:18%;font:4em/.8 fantasy;color:#ffca36;text-shadow:2px 3px white;transform:rotate(15deg)}
.speckles:after{left:89%;top:59%;font-size:2.6em;transform:rotate(-18deg)}
.playfield .sample{display:grid;grid-row:1/3;grid-template-columns:minmax(0,1fr);grid-template-rows:subgrid;align-items:center;justify-items:center;min-width:0;border:0;background:none;color:inherit;padding:0;border-radius:1em}
.playfield .sample:focus-visible{outline-offset:1px}
.scene-cup{display:grid;place-items:center;width:min(27vw,46svh);position:relative}
.scene-cup:after{content:"";position:absolute;bottom:4%;width:85%;height:10%;background:#ad59163b;border-radius:50%;z-index:-1}
.cup{display:block;width:100%;height:auto;overflow:visible}
.bubble{display:flex;align-items:center;justify-content:center;gap:.3em 1em;border:3px solid #143c58;border-radius:2em;background:white;box-shadow:0 .24em #9a5c323b;padding:.3em 1em;line-height:1.35;max-width:100%;flex-wrap:wrap}
.bubble b{font-size:1.18em;min-width:0}.bubble b:before{content:'';display:inline-block;width:.68em;height:.68em;border-radius:50%;background:var(--team);margin-right:.3em}
.bubble output{color:#08625f;font:900 1.87em/1.24 "Arial Rounded MT Bold","Trebuchet MS",sans-serif}
.sample:last-child output{color:#bd3e1d}
.sample:last-child .bubble b:before{border-radius:.12em;transform:rotate(45deg)}
.talk{position:relative;text-wrap:pretty;font-size:1.18em;font-weight:bold;background:#fffffd;border:3px solid #1a4964;box-shadow:0 4px #34639c1e;border-radius:1.35em;padding:.68em .88em;transform:rotate(-3deg);line-height:1.43}
.talk:after{content:"";position:absolute;bottom:-.45em;left:55%;width:.75em;height:.75em;transform:rotate(45deg);border:3px solid #1a4964;border-width:0 3px 3px 0;background:white}
.pal{display:block;width:min(23vw,37svh);height:auto;margin-top:.65em;filter:drop-shadow(0 5px 1px #87541929)}
.timeline{display:flex;align-items:center;gap:1.5em;z-index:3;background:#fffcf1;border:3px solid #1a4964;box-shadow:0 5px #16435f;border-radius:1.55em;padding:.65em 1.38em;margin:.45em 1vw .55em}
#spin{background:#ffe260;color:#173959;border:2px solid #123b58;font-weight:900;font-size:1.15em;box-shadow:0 .15em #123b58;border-radius:55px;padding:.46em .95em;min-width:7em}
.guess-last{border:2px solid #224b68;border-radius:2em;color:#164160;background:#dbf8fa;font-weight:700;padding:.48em .88em}
.track{flex:1;min-width:0}
.track input{display:block;appearance:none;width:100%;background:transparent;cursor:pointer;margin:0;height:2.15em;font-size:1em;touch-action:pan-y}
.track input::-webkit-slider-runnable-track{background:linear-gradient(90deg,#16c0ae var(--pos),#d0e7ed var(--pos));height:.55em;border-radius:1em;box-shadow:0 0 0 2px #26536b}
.track input::-webkit-slider-thumb{appearance:none;background:radial-gradient(circle at 34% 26%,#fff 0 10%,transparent 12%),#ff8240;border:.14em solid #193c56;border-radius:50%;width:1.65em;height:1.65em;margin-top:-.55em;box-shadow:inset 0 -.2em #e55214,0 .1em #133958}
.instants{display:flex;justify-content:space-between;margin-inline:-.25em}
.instants button{border:0;padding:0;min-height:1.6em;width:2.15em;font-weight:bold;line-height:1.1;color:#40637c}
.instants button[aria-current=true]{color:#b93814}
.instant{font-size:1.28em;white-space:nowrap;min-width:4.25em}
@media(prefers-reduced-motion:no-preference){
 .playfield .sample:hover .cup{transform:translateY(-.3em)}.cup{transition:transform .2s}.cup-steam,.cup-fizz{transition:opacity .35s}
 .sample{animation:popIn .55s cubic-bezier(.2,.76,.4,1.3) both}.sample:last-child{animation-delay:.12s}
 .speckles:before,.speckles:after{animation:glint 2.3s ease-in-out infinite alternate}
 @keyframes popIn{from{transform:translateY(38px) scale(.84);opacity:0}to{transform:none;opacity:1}}
 @keyframes glint{to{transform:rotate(50deg) scale(.6)}}
}
@media(max-width:900px){
 body[data-stageview=touch] .c-nav{background:#e4f6ff;padding:.5em 0}
 .objects .host{grid-row:1;grid-column:1/-1;flex-direction:row;justify-content:center}
 .host .pal{width:19vw;max-width:104px;margin:0}
 .host .talk{font-size:1em;transform:none;border-width:2px}.talk:after{display:none}
 .objects .playfield{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:auto auto auto;padding:0 0 1em;gap:.35em .2em}
 .scene-cup{width:43vw;max-width:36svh}
 .playfield:before{top:60%}
 .playfield .sample{grid-row:2/4}.bubble{border:2px solid;flex-direction:column;gap:0;padding:.35em .55em;border-radius:1em;white-space:normal}
 .bubble b{font-size:1em}.bubble output{font-size:1.33em}
 .objects .timeline{flex-wrap:wrap;padding:.5em .8em;margin-top:.3em;gap:.4em;justify-content:space-between}
 .track{order:3;flex:0 0 100%}.instant{font-size:1em;min-width:auto}#spin,.guess-last{font-size:.94em;padding:.42em .56em;min-width:auto}
 .instants button{font-size:.85em;min-height:2em}
 .objects .timeline:has(.instants button:nth-child(7)) .instants button{font-size:.79em}
 .r-rack .instrument-meters .meter-readout{gap:.1em}.r-console .r-knob button{min-width:1.65em}
 .r-index{display:none}.r-console{padding:.12em 0}.c-deck{margin-top:1em!important}
}

.instrument-meters{color:var(--ink)}
.instrument-meters .meter-value,.instrument-meters .meter-value span{color:var(--meter-color)}
.instrument-meters .meter-channel{display:flex;gap:0;justify-content:center;background:#e3f7f8;padding:.56em;border-radius:1.3em}
.instrument-meters .meter-channel:last-child{background:#fff0d6}
.instrument-meters .meter-readout{display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:.2em .75em}
.instrument-meters .meter-value{margin:0}
.instrument-meters .meter-label{font-family:var(--face);font-size:clamp(14px,1.46vw,29px)}
body[data-stageview=touch] .c-top strong:before{clip-path:none;background:none;width:auto;height:auto}
body[data-stageview=touch] .r-notes[data-stage="3"] .r-claim{font:700 1.13em/1.47 var(--face)}
.r-notes .r-endpoints button{border-radius:1.5em}

.mini-cups{display:flex;justify-content:center;align-items:center;position:absolute;inset:0;gap:8%}
.mini-cups .scene-cup{display:flex;max-height:100%;width:45%;height:100%}
.mini-cups .cup{height:100%;width:100%}
.mini-cups .scene-cup:after{display:none}
`
