// Clip the actual heading so line wrapping, fonts and editable text stay intact.
const handwriting = `
if (heading) {
  const row = parseFloat(getComputedStyle(el).lineHeight)
  rows = Math.max(1,Math.round(el.offsetHeight/row))
  const keys = []
  for (let i=0; i<rows; i++) {
    const top = i ? i*row : -3
    const bottom = i+1 === rows ? el.offsetHeight+3 : (i+1)*row
    for (const x of [-3,106]) {
      const edge = [0,-1,1,-2,0,-3].map((dx,j) =>
        (x+dx)+'% '+(top+(bottom-top)*j/5)+'px')
      keys.push({
        clipPath:'polygon(-3% -3px,103% -3px,103% '+top+'px,'+edge.join(',')+',-3% '+bottom+'px)',
        offset:(i+(x>0 ? 1 : 0))/rows,
        easing:'cubic-bezier(.4,0,.6,1)'
      })
    }
  }
  ink = el.animate(keys,duration*.62)
}
`

// The local x axis follows the title's baseline or the newly revealed step's
// left rule. Reset uses the whole exercise area after its layout has settled.
const chalk = `
if (heading) {
  if (!t) return
  // Follow the slant of the printed chalk underline.
  c.rotate(-.85 * Math.PI / 180)
  c.translate(0,-font * .135)
}
const paper = '#fffeed', ochre = '#ffe389'
const sweep = ease(t / .62)
const x = w * sweep
const y = at => -Math.sin(at * Math.PI) * (step ? 1.5 : 3) + Math.sin(at * 23)
if (reset) {
  // The felt leaves a soft diagonal band with dry streaks.
  const length = Math.min(170,w*.4)
  const front = (w+length)*ease(t/.84)
  const haze = c.createLinearGradient(front-length,0,front,0)
  haze.addColorStop(0,'#dfeddc00')
  haze.addColorStop(.74,'#dfeddc34')
  haze.addColorStop(1,'#dfeddc00')
  c.fillStyle = haze
  c.fillRect(0,0,w,h)
  for (let i = 0; i < 80; i++) {
    const dy = (i*.618 % 1)*h
    const dx = front - length * (.26+.12*Math.sin(i)) + 16*(.5-dy/h)
    c.globalAlpha = Math.sin(t*Math.PI) * (.1+.08*Math.sin(i*7))
    line(dx,dy,dx-length*(.37+.2*Math.cos(i)),dy+3,paper,.5+i%5*.32)
  }
} else {
  // The point lifts at the far end, then comes back for a finer second pass.
  for (let k=0; k<6; k++) {
    const end = k < 4 ? sweep : ease((t-.56)/.3)
    c.beginPath()
    for (let i=0; i<=44; i++) {
      const u = end * i / 44
      const a = k < 4 ? u : .99-.86*u
      c.lineTo(w*a,y(a)+k-2+Math.sin(41*a+k*7)*.72)
    }
    c.lineWidth = k < 4 ? 1.6 : .9
    c.strokeStyle = k === 1 ? paper : ochre
    c.globalAlpha = (1-clamp((t-.72)/.28)) * .7
    c.stroke()
  }
}
// Chips fall from points already touched by the chalk, never ahead of it.
for (let i=0; i<Math.min(74,12+w/7); i++) {
  const at = i * .618 % 1, a = (t - .62*at) / .38
  if (a < 0 || a > 1) continue
  c.globalAlpha = (1-a) * .86
  const dx = w*ease(at) + a*9*Math.sin(i*31)
  const dy = (reset ? h * (i*.39 % 1) : y(ease(at))) + a*Math.sin(i)*19 + a*a*27
  dot(dx,dy,.65 + i%4 * .34,i%3 ? paper : ochre)
}
`

const field = `
const moss = '#426444', lime = '#849453'
if (reset) {
  // The drop hits the paper and spreads in two uneven rings.
  c.translate(w*.5,h*.5)
  c.scale(1,.62)
  if (t < .23) dot(0,-54*(1-(t/.23)**2),5,moss)
  for (let i=0; i<2; i++) {
    const u = clamp((t-.2-i*.14)/.66)
    c.globalAlpha = .65*(1-u)
    c.beginPath()
    c.arc(0,0,Math.min(100,w*.45,h*.7)*ease(u),0,Math.PI*2)
    c.strokeStyle = i ? lime : moss
    c.lineWidth = 2.6-u*2
    c.stroke()
    c.globalAlpha *= .17
    c.fillStyle = lime
    c.fill()
  }
  return
}
const reach = ease(t/.7)
const bend = u => 3*Math.sin(4*u)-1
const fade = 1-clamp((t-.65)/.35)
// Overlapping washes pool along a scalloped edge.
for (let layer=0; layer<4; layer++) {
  const end = ease((t-layer*.035)/.68)
  c.beginPath()
  for (let i=0;i<=48;i++) {
    const u = i/48 * end
    c.lineTo(u*w,bend(u)+layer*2+Math.sin(u*29+layer)*2)
  }
  c.lineWidth = (step ? 6 : font*.24) * (1+layer*.24)
  c.strokeStyle = ['#b1be62','#dcb341','#87a04c','#c7ba45'][layer]
  c.globalAlpha = .15*fade
  c.stroke()
}
c.globalAlpha = fade*.76
c.beginPath()
for (let i=0; i<=36; i++) {
  const u = reach*i/36
  c.lineTo(w*u,bend(u))
}
c.lineWidth = 1.35
c.strokeStyle = moss
c.stroke()
// Each blade unfolds from its petiole. A pale midrib and paired veins
// follow the curve of the blade as it opens.
const size = step ? Math.min(.83,w/56) : Math.min(1.3,w/130,font/38)
for (let i=0; i<3; i++) {
  const at = [.59,.73,.87][i], growth = ease((t-.32-i*.074)/.25)
  if (!growth) continue
  c.save()
  c.translate(w*at,bend(at))
  c.rotate(i === 1 ? .98 : .46)
  c.scale(size*growth,size*growth*(i===1 ? -.76 : .8))
  c.beginPath()
  c.moveTo(0,0)
  c.bezierCurveTo(5,-11,17,-9,27,-1)
  c.bezierCurveTo(17,6,6,9,0,0)
  c.fillStyle = i===1 ? lime : moss
  c.fill()
  line(0,0,24,-1,'#edf0b3',1)
  for (let j=5;j<15;j+=5) {
    line(j,0,j+4,-5,'#e2e9a9',.7)
    line(j,0,j+4,4,'#e2e9a9',.7)
  }
  c.restore()
}
const berry = size * ease((t-.44)/.16)
c.globalAlpha = fade
dot(.75*w,bend(.75),4.2*berry,'#b6492e')
dot(.75*w+5*berry,bend(.75)+4*berry,2.9*berry,'#d97835')
`

const studio = `
const cyan = '#68d9ff', gold = '#ffbe48'
const u = ease(t/.79)
const x = w*(reset ? 1-u : u)
const fade = 1-clamp((t-.69)/.31)
if (reset) {
  const scan = c.createLinearGradient(x,0,x+70,0)
  scan.addColorStop(0,'#68d9ff55')
  scan.addColorStop(1,'#68d9ff00')
  c.globalAlpha = fade
  c.fillStyle = scan
  c.fillRect(x,0,Math.min(70,w-x),h)
  line(x,0,x,h,cyan,1.6)
  return
}
// An instrument scale resolves into focus behind the travelling light.
if (heading) c.translate(0,5)
const count = Math.max(4,Math.round(w/12))
for (let i=0; i<=count; i++) {
  const a = i*w/count
  c.globalAlpha = fade*clamp((x-a+6)/10)*.8
  line(a,2,a,i%5 ? 5 : 9,i%5 ? cyan : gold,1.1)
}
c.globalAlpha = fade*.54
line(0,0,x,0,cyan,1)
const rise = Math.min(step ? 7 : 14,w*.06)
const altitude = a => rise*(.65*Math.sin(a*Math.PI)+.4*Math.sin(a*Math.PI*2))
const y = altitude(u)
c.globalAlpha = fade
const light = c.createLinearGradient(x-w*.34,0,x,0)
light.addColorStop(0,'#5289ff00')
light.addColorStop(.7,cyan)
light.addColorStop(1,'#fffce6')
c.beginPath()
for (let i=0; i<=36; i++) {
  const a = Math.max(0,u-(36-i)/106)
  c.lineTo(w*a,altitude(a))
}
c.strokeStyle = light
c.shadowBlur = 8
c.shadowColor = cyan
c.lineWidth = 2.6
c.stroke()
dot(x,y,3.8,gold)
dot(x,y,1.9,'#fffce6')
c.shadowBlur = 0
const lock = clamp((t-.53)/.32)
for (let i=0; i<3; i++) {
  const angle = i*Math.PI*2/3 + t*4
  c.beginPath()
  c.arc(x,y,6 + 8*lock,angle,angle + Math.PI*.44)
  c.strokeStyle = cyan
  c.lineWidth = 1.4
  c.stroke()
}
`

// Keep custom animation and artwork on their own timeline.
const diagrams = `
  function illustrate(root) {
    for (const svg of root.querySelectorAll('svg')) {
      if (!svg.clientWidth || svg.matches('[style],[class],[id]') ||
          svg.querySelector('style, defs, image, animate, animateTransform, foreignObject')) continue
      // Plain SVG labels inherit black ink by default, including on dark boards.
      const pen = svg.querySelector('text:not([fill])')
      if (pen && getComputedStyle(pen).fill === 'rgb(0, 0, 0)' &&
          !svg.querySelector('rect, polygon') && getComputedStyle(svg).backgroundColor === 'rgba(0, 0, 0, 0)') {
        svg.style.backgroundColor = '#fffdf4'
      }
      if (reduced.matches || !svg.animate) continue
      const lines = svg.querySelectorAll('line, polyline[points], path[d]')
      for (const [i,node] of lines.entries()) {
        const style = getComputedStyle(node)
        if (style.stroke === 'none' || style.strokeDasharray !== 'none' || node.getAnimations().length) continue
        let length
        try { length = node.getTotalLength() } catch { continue }
        if (!length) continue
        node.animate({strokeDasharray:[length+'px',length+'px'],strokeDashoffset:[length+'px','0px']},
          {id:'course-pen',delay:Math.min(i,6)*35,fill:'backwards',duration:480,easing:'ease-in-out'})
      }
    }
  }
`

export function courseMotion(theme: string, plainDiagrams = false): string {
  return `
;(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const active = new Map()
  const clamp = t => Math.min(1,Math.max(0,t))
  const ease = t => .5-.5*Math.cos(clamp(t)*Math.PI)
  function sketch(c,w,h,font,t,heading,step,reset) {
    function line(x,y,a,b,color,width) {
      c.beginPath()
      c.moveTo(x,y)
      c.lineTo(a,b)
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke()
    }
    function dot(x,y,r,color) {
      c.beginPath()
      c.arc(x,y,r,0,Math.PI*2)
      c.fillStyle = color
      c.fill()
    }
    c.lineCap = 'round'
    ${theme === 'field' ? field : theme === 'studio' ? studio : chalk}
  }
  function play(el,kind) {
    if (!el || reduced.matches) return
    active.get(kind)?.()
    const heading = kind === 'heading', step = kind === 'step', reset = kind === 'reset'
    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-hidden','true')
    canvas.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2'
    const c = canvas.getContext('2d')
    if (!c) return
    const font = parseFloat(getComputedStyle(el).fontSize)
    const duration = heading ? 990 : step ? 720 : 510
    let frame, ink, start, rows = 1
    ${theme === 'chalk' ? handwriting : ''}
    function stop() {
      cancelAnimationFrame(frame)
      ink?.cancel()
      canvas.remove()
      active.delete(kind)
    }
    function draw(now) {
      start ??= now
      let t = clamp((now-start)/duration)
      const r = el.getBoundingClientRect()
      if (t >= 1 || !r.width || !r.height) return stop()
      // Clip only the drawing surface. A long title or scrolling column never
      // requires a full document bitmap. Track the CSS entrance and scrolling.
      const x = Math.max(0,Math.floor(r.left-40))
      const y = Math.max(0,Math.floor((heading ? r.bottom : r.top)-48))
      const width = Math.ceil(Math.min(innerWidth,(step ? r.left : r.right)+40)-x)
      const height = Math.ceil(Math.min(innerHeight,r.bottom+48)-y)
      if (width<=0 || height<=0) return stop()
      const d = Math.min(devicePixelRatio,2)
      if (canvas.width !== Math.ceil(width*d) || canvas.height !== Math.ceil(height*d)) {
        canvas.width = Math.ceil(width*d)
        canvas.height = Math.ceil(height*d)
        canvas.style.width = width+'px'
        canvas.style.height = height+'px'
      }
      canvas.style.transform = 'translate('+x+'px,'+y+'px)'
      c.setTransform(d,0,0,d,0,0)
      c.clearRect(0,0,width,height)
      c.save()
      c.translate(r.left-x,(heading ? r.bottom : r.top)-y)
      if (step) { c.translate(1.5,0); c.rotate(Math.PI/2) }
      if (reset) { c.beginPath(); c.rect(0,0,r.width,r.height); c.clip() }
      if (ink && t < .62) t = Math.max(0,.62-(.62-t)*rows)
      sketch(c,step ? r.height : r.width,r.height,font,t,heading,step,reset)
      c.restore()
      if (!canvas.isConnected) document.body.append(canvas)
      frame = requestAnimationFrame(draw)
    }
    active.set(kind,stop)
    frame = requestAnimationFrame(draw)
  }
  ${plainDiagrams ? diagrams : ''}
  function clear() {
    for (const stop of active.values()) stop()
    ${plainDiagrams ? "for (const a of document.getAnimations()) if (a.id === 'course-pen') a.cancel()" : ''}
  }
  function enter(slide) {
    clear()
    play(slide?.querySelector('.c-heading h1'),'heading')
    ${plainDiagrams ? 'if (slide) illustrate(slide)' : ''}
  }
  reduced.addEventListener('change',clear)
  document.addEventListener('course-enter',e => enter(e.target))
  document.addEventListener('course-step',e => {
    play(e.target,'step')
    ${plainDiagrams ? 'illustrate(e.target)' : ''}
  })
  document.addEventListener('click',e => {
    const reset = e.target.closest('.c-activity .c-reset')
    if (reset) play(reset.closest('.c-activity').querySelector('.c-items'),'reset')
  })
  enter(document.querySelector('section.slide.active'))
})()
`
}
