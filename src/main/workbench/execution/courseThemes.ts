import art from './inquiryChalkboard.json'
import fieldArt from './courseField.json'

// Keep the illustrations in the stylesheet so only lesson content is editable.
const drawing = (width: number, height: number, marks: string) =>
  'url("data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${marks}</svg>`
  ) + '")'

const grain = drawing(140, 140, `
  <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".49" numOctaves="3"/>
    <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1.55 0 0 0 .21"/>
  </filter><rect width="140" height="140" filter="url(#grain)"/>`)
const scrawl = drawing(360, 17, `
  <path d="M3 12Q78 2 237 5L350 6M14 13Q144 5 357 10M36 8L165 4" fill="none" stroke="white" stroke-width="3" stroke-linecap="round"/>`)
const ring = drawing(72, 72, `
  <path d="M56 10C29-6 3 16 5 39S30 74 51 63C76 51 68 8 41 5Q17 3 8 31" fill="none" stroke="white" stroke-width="5" stroke-linecap="round"/>`)
const sparks = drawing(48, 48, `
  <path d="M9 25L16 4M23 30L40 13M28 42L44 38" stroke="#ffe48a" stroke-linecap="round" stroke-width="5"/>`)

const chalk = `
body[data-course]{
  --paper:#0d362b;--ink:#fffeed;--accent:#ffe389;--muted:#bce7ff;--line:#d8eedd69;--wash:#d1fcf310;
  --right:#aff8b5;--wrong:#ffafa1;
  --face:"STKaiti","KaiTi","Kaiti SC","FangSong","Microsoft YaHei",serif;
  --display:"STXinwei","KaiTi","Kaiti SC",var(--face);
  --grain:${grain};--scratch:${scrawl};
  color-scheme:dark;isolation:isolate;text-shadow:0 0 1px currentColor
}
body[data-course]::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  border-image:var(--board) 195 480 230 260 fill / min(11vw,19.6svh) min(27vw,48svh) min(13vw,23svh) min(14.6vw,26svh)
}
.c-top{padding-right:min(28vw,49svh);border:none}
.c-top strong,.c-kicker{color:var(--muted);letter-spacing:.08em}
.c-heading h1{
  position:relative;width:fit-content;padding-bottom:.22em;color:var(--accent);letter-spacing:.03em;font-weight:400;
  -webkit-text-stroke:.018em currentColor;transform:rotate(-.85deg);mask-image:var(--grain);mask-size:140px
}
.c-heading h1::after,.c-nav [data-act]::after{
  content:"";position:absolute;left:0;bottom:0;width:100%;height:.28em;
  background:currentColor;mask:var(--scratch) center/100% 100%
}
.c-kicker{position:relative;transform:rotate(-3deg)}
.c-kicker::after{content:"";display:inline-block;width:.85em;height:.85em;margin-left:.3em;background:${sparks} center/contain no-repeat}
.c-body :is(h2,h3,blockquote){font-weight:400;letter-spacing:.045em}
.c-body :is(h2,h3){color:var(--accent)}
.c-body :is(th,figcaption,cite){color:var(--muted)}
.c-task{position:relative;border:none}
.c-task::before{
  content:"";position:absolute;inset:0 auto 0 0;width:8px;opacity:.67;background:#e3efda;
  mask:${drawing(10, 402, '<path d="M4 3Q7 131 5 225L6 399M6 18L5 188M4 222L4 372" fill="none" stroke="white" stroke-width="2"/>')} center/100% 100%
}
.c-top button,.c-nav [data-act],.c-tile,.c-option,.c-tools button{border-radius:5px 10px 4px 9px;border:2px solid var(--line);background:transparent;color:var(--ink)}
.c-top button{color:var(--muted)}
.c-nav{border:none;padding-inline:min(16vw,28svh);padding-bottom:max(5.5svh,env(safe-area-inset-bottom))}
.c-nav [data-act]{position:relative;border:0;color:var(--muted)}
.c-nav [data-act=next]{color:var(--accent)}
.c-nav [data-act]::after{height:.4em}
.c-progress [aria-current=step],.c-index{position:relative}
.c-progress [aria-current=step]::after,.c-index::after{content:"";position:absolute;inset:-4px;mask:${ring} center/contain no-repeat;background:var(--accent)}
.c-index::after{inset:0;background:currentColor}
:is(.c-option,.c-tile)[aria-pressed=true],.c-menu [aria-current=step]{border-color:currentColor;color:var(--tone,var(--accent));background:var(--wash)}
.c-feedback{border-top:2px dashed var(--line);background:transparent}
.c-menu,.c-reference{border:2px solid var(--line);border-radius:5px 12px 3px 9px}
@media(max-width:800px){
  .c-top{padding-right:6vw}
  body[data-course]::before{top:3.4rem;border-image-width:11vw 27vw 11vw 12.4vw}
  .c-heading{padding-right:20vw}
  .c-task::before{width:100%;height:5px;mask-image:var(--scratch)}
  .c-nav{padding-inline:4vw;padding-bottom:max(10vw,env(safe-area-inset-bottom))}
}
body[data-course]{--board:url("${art.board}")}
`

const sprig = drawing(120, 80, `
  <path d="M1 73Q47 47 101 15M30 56Q44 37 39 17M61 39Q80 34 106 46M47 46L75 12" fill="none" stroke="#4c6745" stroke-width="2"/>
  <path d="M79 29Q84 4 119 4Q105 24 79 29M39 39Q12 26 28 2Q42 14 39 39M67 39Q92 25 115 50Q90 55 67 39" fill="#426444"/>
  <path d="M61 29Q60 11 83 3Q80 17 61 29M15 66Q35 46 65 63Q45 76 15 66" fill="#849453"/>
  <circle cx="52" cy="21" r="6" fill="#b6462c"/><circle cx="56" cy="10" r="4" fill="#d5763d"/>`)
const brush = drawing(400, 50, `
  <path d="M6 14L113 7L291 4L390 8L370 12L399 15L388 27L395 34L315 38L356 40L90 43L15 48L24 43L3 38L11 31L1 26Z" fill="#d8d693" opacity=".7"/>`)

const field = `
body[data-course]{
  --paper:#f9f2dd;--ink:#203e31;--accent:#a3331e;--muted:#506347;--line:#5268395c;--wash:#73824416;
  --right:#176440;--wrong:#a02c1d;
  --face:"Songti SC","STSong","SimSun","Noto Serif CJK SC",serif;
  --display:"STKaiti","KaiTi","Kaiti SC",var(--face);
  --sprig:${sprig};isolation:isolate;color-scheme:light
}
body[data-course]::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  border-image:var(--board) 25% 24% 31% 21% fill / min(14vw,25svh) min(24vw,43svh) min(13vw,23svh) min(15.6vw,28svh)
}
.c-top{padding-right:min(23vw,41svh);color:var(--muted);letter-spacing:.08em;border:none}
.c-top strong{font-weight:600}
.c-kicker{
  font-family:var(--display);font-weight:bold;letter-spacing:.08em;
  color:#fff5d9;background:#b63925;padding:.13em .45em;transform:rotate(-4deg);
  border-radius:.22em .09em .16em .13em;box-shadow:inset 0 0 0 2px #b63925,inset 0 0 0 3px #fff2ced1;
  mask-image:${grain};mask-size:140px
}
.c-heading h1{
  width:fit-content;color:#173f30;font-weight:700;letter-spacing:.055em;
  background:${brush} left bottom/100% .35em no-repeat
}
.c-body :is(h2,h3){font-family:var(--display);letter-spacing:.05em;color:#285439}
.c-body blockquote{font-family:var(--display);letter-spacing:.075em}
.c-body :is(figcaption,cite){font-family:var(--display);color:var(--muted)}
.c-body table{border-block:2px solid var(--ink)}
.c-body th{background:var(--wash)}
.c-task{border-inline-start:3px double var(--line)}
.c-task h2:first-child::after{content:"";display:inline-block;width:1.45em;height:1em;margin-left:.26em;background:var(--sprig) center/contain no-repeat}
.c-top button,.c-nav [data-act]{border:0;background:transparent;color:var(--ink);font-family:var(--display);font-weight:bold}
.c-nav{border:0;padding-left:min(16vw,28svh)}
.c-nav [data-act=next]{background:#254c3b;color:#fff5d9;border-radius:.16em;box-shadow:inset 0 0 0 3px #254c3b,inset 0 0 0 4px #f0e8bb9c}
.c-progress button{border-radius:72% 8%;transform:rotate(-12deg)}
.c-progress [aria-current=step]{background:var(--accent)}
.c-option{border:0;border-bottom:1px dashed var(--line);background:transparent;border-radius:0}
.c-tile{background:#edebcf;border:1px solid #8b976d;border-radius:.12em;box-shadow:0 3px #a1a67d}
.c-tools button,.c-index{border-radius:.16em}
:is(.c-option,.c-tile)[aria-pressed=true],.c-menu [aria-current=step]{color:var(--tone,var(--accent));background:var(--wash);border-color:currentColor}
.c-feedback{border-left:3px solid var(--tone);background:var(--wash);font-family:var(--display)}
.c-menu,.c-reference{border:4px double #798561;border-radius:.18em}
@media(max-width:800px){
  .c-top{padding-right:6vw}
  body[data-course]::before{border-image-width:10vw 17vw 9vw 10.8vw}
  .c-top [data-act=reference]{background:var(--paper)}
  .c-nav{padding-left:5vw;padding-bottom:max(8vw,env(safe-area-inset-bottom))}
  .c-task{border-inline-start:none;border-top:3px double var(--line)}
}
body[data-course]{--board:url("${fieldArt.board}")}
`

// A sliced blue sphere with meridians, an inclined orbit and its counterweight.
const orbit = drawing(600, 300, `
  <defs>
    <linearGradient id="cobalt" x1="0" y1="0" x2=".8" y2="1">
      <stop stop-color="#618cff"/><stop offset=".45" stop-color="#164cff"/><stop offset="1" stop-color="#0f24a0"/>
    </linearGradient>
  </defs>
  <g transform="translate(495 30) rotate(-21)" fill="none">
    <circle r="221" stroke="#5289ff" stroke-dasharray="2 12" stroke-width="4"/>
    <ellipse rx="392" ry="70" stroke="#638eff" stroke-width="3"/>
    <circle r="169" fill="url(#cobalt)"/>
    <g stroke="#a5dbff" opacity=".58" stroke-width="1.4">
      <circle r="169"/><ellipse rx="138" ry="169"/><ellipse rx="77" ry="169"/>
      <path d="M0-169V169M-169 0H169M-149 80H149M-101 135H101"/>
    </g>
    <path d="M-392 0a392 70 0 0 0 784 0" stroke="#f8fdff" stroke-width="5"/>
    <circle cx="-323" cy="40" r="24" fill="#ff8b38"/>
    <path d="M-202 0a202 202 0 0 0 194 202" stroke="#ffbc40" stroke-width="15"/>
  </g>
  <path d="M185 4Q187 49 226 51Q187 54 185 94Q181 54 145 51Q181 49 185 4" fill="#fff8d6"/>
  <circle cx="60" cy="146" r="5" fill="#6098ff"/><circle cx="294" cy="225" r="6" fill="#ffbc40"/>`)
const arc = drawing(300, 250, `
  <g fill="none" transform="translate(-35 298)">
    <circle r="142" stroke="#214afa" stroke-width="90"/><circle r="132" stroke="#ff973b" stroke-width="10"/>
    <circle r="211" stroke="#89c8ff" stroke-width="12" stroke-dasharray="2 9"/>
    <circle r="251" stroke="#4164ff" stroke-width="2"/>
  </g>
  <circle cx="122" cy="102" r="15" fill="#ffd058"/>`)

const studio = `
body[data-course]{
  --paper:#09153b;--ink:#f8faff;--accent:#ffbe48;--muted:#afccff;--line:#7ca6ff61;--wash:#679dff16;
  --right:#70f7c5;--wrong:#ff9e94;
  --face:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  --display:"Arial Black","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  isolation:isolate;color-scheme:dark
}
body[data-course]::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  background:${orbit} right top/min(34vw,61svh) min(17vw,30.5svh) no-repeat,
    ${arc} left bottom/min(12vw,21svh) min(10vw,17.5svh) no-repeat,
    radial-gradient(circle,#829fff26 1px,transparent 1.25px) 0 0/28px 28px,
    radial-gradient(ellipse at top right,#173aac 0%,transparent 49%),
    linear-gradient(140deg,#081332 0%,#0b1a49 55%,#070e29 100%)
}
.c-top{border:0;padding-right:min(29vw,50svh);letter-spacing:.06em}
.c-top strong{color:var(--muted);font-weight:600}
.c-top button,.c-nav [data-act]{color:var(--ink);border-radius:0;background:#10266b;border:1px solid #517bfa;font-weight:700}
.c-heading h1{
  color:var(--ink);font-weight:900;letter-spacing:-.025em;
  text-shadow:.05em .055em #234ed5;-webkit-text-stroke:.016em currentColor
}
.c-kicker,.c-nav [data-act=next]{
  color:#0b1632;background:var(--accent);border:none;border-radius:0;
  font-weight:900;clip-path:polygon(0 0,calc(100% - .6em) 0,100% .6em,100% 100%,0 100%)
}
.c-kicker{padding:.15em .75em .15em .45em;border-left:.24em solid #ff7d33;letter-spacing:.06em}
.c-body :is(h2,h3){font-weight:900;letter-spacing:-.01em}
.c-body th{background:#1741cf;color:var(--ink)}
.c-body blockquote{font-weight:800;color:var(--ink)}
.c-task{position:relative;border:0}
.c-task::before{
  content:"";position:absolute;inset:0 auto 0 0;width:4px;
  background:linear-gradient(var(--accent) 1.6em,#3060ff 1.6em,transparent)
}
.c-nav{border:none;padding-left:min(13vw,23svh)}
.c-progress button{border-radius:0;transform:skew(-18deg)}
.c-count,.c-index{font-family:Consolas,monospace;font-weight:700;letter-spacing:.04em}
.c-tile,.c-option,.c-tools button{color:var(--ink);border:1px solid var(--line);border-radius:0;background:#16358570}
.c-index{background:#2453fb;color:#fff;border-radius:0}
:is(.c-tile,.c-option)[aria-pressed=true],.c-menu [aria-current=step]{background:#193eae;border-color:var(--tone,var(--accent));box-shadow:inset 4px 0 var(--tone,var(--accent));color:var(--ink)}
.c-feedback{background:var(--wash);border-left:4px solid var(--tone);border-radius:0}
.c-menu,.c-reference{background:#0a1944;border:2px solid #3864ff;border-radius:0;box-shadow:7px 7px #1641ca}
@media(max-width:800px){
  .c-top{padding-right:5vw}
  .c-nav{padding-left:5vw}
  .c-task::before{width:100%;height:3px;background:linear-gradient(90deg,var(--accent) 2em,#3060ff 2em,transparent)}
}
`

export const courseThemes: Record<string, string> = { chalk, field, studio }
