const graduations = Array.from({ length: 41 }, (_, i) => {
  const y = i % 10 === 0 ? 45 : i % 5 === 0 ? 41 : 37
  return `<path transform="rotate(${i * 3.6 - 72} 106 101)" d="M106 32V${y}" stroke-width="${i % 5 ? 1 : 2}"/>`
}).join('')

function movement(id: string, tint: string) {
  const labels = [-72, -36, 0, 36, 72].map(angle => {
    const rad = angle * Math.PI / 180
    return `<text x="${(106 + Math.sin(rad) * 81).toFixed(1)}" y="${(105 - Math.cos(rad) * 81).toFixed(1)}"></text>`
  }).join('')
  const studs = [[13, 13], [199, 13], [13, 115], [199, 115]].map(([x, y], i) =>
    `<g transform="translate(${x} ${y}) rotate(${32 + i * 41})">
      <circle r="6" fill="#19272a"/><circle r="5.1" fill="url(#${id}-steel)"/>
      <path d="M-4 0H4" stroke="#374343" stroke-width="1.8"/><path d="M-4 1H4" stroke="#fff8e2" stroke-width=".6"/>
    </g>`).join('')
  return `<svg class="meter-dial" viewBox="0 0 212 128" aria-hidden="true">
      <defs>
        <linearGradient id="${id}-steel" x2=".12" y2="1">
          <stop stop-color="#fef9de"/><stop offset=".28" stop-color="#bbbcb1"/>
          <stop offset=".52" stop-color="#797f79"/><stop offset=".9" stop-color="#cad0c6"/><stop offset="1" stop-color="#737e7c"/>
        </linearGradient>
        <linearGradient id="${id}-rim" x2="0" y2="1">
          <stop stop-color="#697977"/><stop offset=".12" stop-color="#35484b"/><stop offset=".7" stop-color="#1c2c30"/><stop offset="1" stop-color="#0c1a20"/>
        </linearGradient>
        <linearGradient id="${id}-china" x2="0" y2="1">
          <stop stop-color="#9b9b86"/><stop offset=".08" stop-color="#e7e1c9"/><stop offset=".4" stop-color="#fff9e8"/>
          <stop offset=".9" stop-color="#f4eed7"/><stop offset="1" stop-color="#d8d4bc"/>
        </linearGradient>
        <linearGradient id="${id}-shine" x2=".8" y2=".4">
          <stop stop-color="white" stop-opacity=".54"/><stop offset="1" stop-color="white" stop-opacity=".05"/>
        </linearGradient>
      </defs>
      <rect x="1" y="2" width="210" height="124" rx="13" fill="url(#${id}-rim)" stroke="#091d21" stroke-width="2"/>
      <rect x="3" y="4" width="206" height="120" rx="11" fill="none" stroke="url(#${id}-steel)" stroke-width="1.5"/>
      <path d="M24 9H188L203 24V104L188 119H24L9 104V24Z" fill="#101d1b" stroke="#77837b"/>
      <path d="M25 11H187L201 25V103L187 117H25L11 103V25Z" fill="url(#${id}-china)"/>
      ${studs}
      <path d="M40.38 79.68A69 69 0 0 1 171.62 79.68" stroke="#20302f" stroke-width=".9" fill="none"/>
      <g stroke="#1a2e2d">${graduations}</g>
      <g class="meter-scale" fill="#192c2d" text-anchor="middle">${labels}</g>
      <path d="M54.64 84.31A54 54 0 0 1 157.36 84.31" stroke="${tint}" stroke-width="2.3" fill="none"/>
      <path d="M33 101H76M136 101H179" stroke="#8a8a76" stroke-width=".8"/>
      <path d="M77 117a29 29 0 0 1 58 0" fill="url(#${id}-rim)"/>
      <g class="meter-hand">
        <path d="M105 107L108 32L111 106Z" fill="#554834" opacity=".21"/>
        <path d="M103.4 106L105.1 33L106 30L106.9 33L108.6 106Z" fill="${tint}"/>
      </g>
      <circle cx="106" cy="101" r="11" fill="#142124"/>
      <circle cx="106" cy="101" r="8.8" fill="url(#${id}-steel)"/>
      <circle cx="106" cy="101" r="5.4" fill="#293534"/>
      <circle cx="106" cy="101" r="3.7" fill="${tint}"/>
      <path d="M12 26L26 12H186L200 26V43Q118 39 12 89Z" fill="#fff" opacity=".14"/>
      <path d="M12 26L26 12H149L71 116H30L106 12H95L24 114L12 102Z" fill="url(#${id}-shine)" opacity=".64"/>
      <path d="M13 27L27 13H186L199 26" stroke="#fffef2" stroke-width="1.5" opacity=".6" fill="none"/>
    </svg>`
}

function meterMarkup(digital: boolean): string {
  const channel = (id: string, tint: string) => `<div class="meter-channel" style="--meter-color:${tint}">
    ${digital ? '' : movement(id, tint)}
    <div class="meter-readout"><div class="meter-label"></div>
      <div class="meter-value"><b>—</b><span></span></div>
    </div>
  </div>`
  return `<div class="instrument-meters">${channel('gauge-a', '#006d73')}${channel('gauge-b', '#cb482c')}</div>`
}

const meterStyle = `
.instrument-meters{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3%;container-type:inline-size;
  color:#fff7db;text-shadow:0 1px 1px #051e22;font:600 16px/1.2 "Bahnschrift","Microsoft YaHei",sans-serif
}
.instrument-meters .meter-channel{display:grid;align-items:center;grid-template-columns:59% minmax(0,1fr);gap:4%}
.instrument-meters .meter-readout{min-width:0}
.instrument-meters .meter-label{font-size:clamp(13px,2.45cqw,24px);letter-spacing:.04em;overflow-wrap:anywhere;text-wrap:balance}
.instrument-meters .meter-label::before{
  content:"";display:inline-block;width:.64em;height:.64em;margin-right:.46em;vertical-align:.04em;
  background:var(--meter-color);border:1px solid #fff0c9;border-radius:50%;box-shadow:0 1px 2px #001416
}
.instrument-meters .meter-channel:nth-child(2) .meter-label::before{border-radius:1px;transform:rotate(45deg)}
.instrument-meters .meter-value{
  display:flex;align-items:baseline;gap:.13em;line-height:1.1;margin-top:.16em;
  font-size:min(6.7cqw,17.8cqw / var(--meter-width,3));font-variant-numeric:tabular-nums
}
.instrument-meters .meter-value b{font-weight:600;letter-spacing:-.035em;color:inherit}
.instrument-meters .meter-value span{font-size:.44em;color:#e9e7cf}
@container(max-width:510px){
  .instrument-meters .meter-channel{grid-template-columns:100%;gap:5px}
  .instrument-meters .meter-readout{display:flex;align-items:center;justify-content:center;gap:.4em;flex-wrap:wrap}
  .instrument-meters .meter-label{font-size:clamp(12px,3.6cqw,16px)}
  .instrument-meters .meter-value{font-size:min(7.2cqw,36cqw / var(--meter-width,3));margin:0}
  .instrument-meters .meter-value span{font-size:.55em}
}
`

const dialStyle = `
.instrument-meters .meter-dial{display:block;width:100%;height:auto;filter:drop-shadow(0 2px 2px #00191ec2);text-shadow:none}
.instrument-meters .meter-scale{font:600 13px "Bahnschrift",Arial,sans-serif}
.instrument-meters .meter-hand{transform-origin:106px 101px;transform:rotate(-72deg)}
@media(prefers-reduced-motion:no-preference){
  .instrument-meters .meter-hand{transition:transform .52s cubic-bezier(.2,.84,.25,1.115)}
}
@container(max-width:510px){
  .instrument-meters .meter-dial{width:min(100%,164px);margin:auto}
}
`

const moveHands = `
    const scale = channel.querySelector('.meter-scale')
    const range = min + ':' + max
    if (scale.dataset.range !== range) {
      scale.dataset.range = range
      Array.from(scale.children).forEach((tick, i) => {
        const n = min + (max - min) * i / 4
        tick.textContent = String(Number(n.toPrecision(5)))
        tick.style.fontSize = Math.min(13, 42 / tick.textContent.length) + 'px'
      })
    }
    const proportion = max > min ? (value - min) / (max - min) : .5
    const hand = channel.querySelector('.meter-hand')
    hand.style.visibility = Number.isFinite(value) ? '' : 'hidden'
    hand.style.transform = 'rotate(' + (144 * Math.max(0, Math.min(1, proportion)) - 72) + 'deg)'`

export function meterSurface(digital = false) {
  const script = String.raw`
function setMeters(labels, values, min, max) {
  const channels = document.querySelectorAll('.instrument-meters .meter-channel')
  channels.forEach((channel, index) => {
    const label = labels[index] || ''
    const value = values[index]
    const parts = label.match(/^(.*?)\s*(?:[／/]\s*(.+)|[（(]([^）)]+)[）)])\s*$/)
    const unit = parts ? (parts[2] || parts[3]).trim() : ''
    const digits = Number.isFinite(value) ? String(value) : '—'
    channel.querySelector('.meter-label').textContent = parts ? parts[1].trim() : label
    const readout = channel.querySelector('.meter-value')
    readout.querySelector('b').textContent = digits
    readout.querySelector('span').textContent = unit
    readout.style.setProperty('--meter-width', digits.length * .57 + unit.length * .44 + .2)
${digital ? '' : moveHands}
  })
}
`
  return { html:meterMarkup(digital), css:meterStyle+(digital?'':dialStyle), script }
}
