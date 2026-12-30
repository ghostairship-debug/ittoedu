import type { Surface } from './courseRoutes'

// Color, substrate, illustration and transitions can be exchanged independently.
// A lesson receives the selected assets only.
const colors = {
  lagoon: `
    --ink:#14374a;--muted:#416475;--bold:#09334a;--line:#afcfd1;
    --paper:#fffef7;--canvas:#f1fcf7;--wash:#dcf5ec;--soft:#fff3d3;
    --accent:#006c64;--accent2:#b54300;--right:#00724b;--wrong:#ac391f;
    --deep:#123950;--shine:#fff6b3;--radius:1em;
    --face:"Microsoft YaHei UI","PingFang SC",sans-serif;--display:var(--face)`,
  vellum: `
    --ink:#2d2622;--muted:#685b4e;--bold:#282220;--line:#cdbfa5;
    --paper:#fffaf0;--canvas:#f6eddc;--wash:#f6e3d2;--soft:#eee6d6;
    --accent:#992e24;--accent2:#0d625c;--right:#08634f;--wrong:#ad301b;
    --deep:#382921;--shine:#fff3db;--radius:.17em;
    --face:"Microsoft YaHei","PingFang SC",sans-serif;--display:"STZhongsong","Songti SC","SimSun",serif`,
  polar: `
    color-scheme:dark;
    --ink:#edf7ff;--muted:#aabfd1;--bold:#fff;--line:#365669;
    --paper:#0c2031;--canvas:#081a29;--wash:#103c47;--soft:#162e42;
    --accent:#65eedc;--accent2:#ffd484;--right:#81f9b6;--wrong:#ffab91;
    --deep:#071c2c;--shine:#e6fafc;--radius:.35em;
    --face:"Segoe UI","Microsoft YaHei",sans-serif;--display:var(--face);
    font-variant-numeric:tabular-nums`,
}

const textures = {
  grain: `background:
    radial-gradient(ellipse 66% 85% at 96% -28%,#ffce5266,transparent),
    radial-gradient(ellipse 56% 87% at 4% 102%,#44c9ac38,transparent),
    radial-gradient(circle,var(--speck) 1px,transparent 1.5px) 2px 2px/17px 17px var(--canvas)`,
  laid: `background:
    repeating-linear-gradient(0deg,transparent 0 3px,#72512006 3px 4px),
    repeating-linear-gradient(91deg,transparent 0 23px,#83633907 24px 25px,transparent 26px),
    radial-gradient(ellipse at 65% 36%,var(--paper),transparent 76%),
    linear-gradient(90deg,#a4804322,transparent 15%,transparent 90%,#94613016) var(--canvas)`,
  grid: `background:
    linear-gradient(var(--speck) 1px,transparent 1px) center / 36px 36px,
    linear-gradient(90deg,var(--speck) 1px,transparent 1px) center / 36px 36px,
    radial-gradient(ellipse at 27% 18%,color-mix(in srgb,var(--accent) 8%,transparent),transparent 60%) var(--canvas)`,
}

const art = {
  puffin: `
    <path fill="#ffd04a" d="M10 52a40 40 0 1 0 80 0 40 40 0 1 0-80 0"/>
    <g fill="#ff8846" stroke="#17374d" stroke-width="3">
      <path d="M46 84Q29 77 22 88T46 92Z"/><path d="M54 84Q72 77 78 88T54 92Z"/>
    </g>
    <g fill="#17374d" stroke="#17374d" stroke-linejoin="round" stroke-width="3">
      <path class="m-wing" d="M31 53Q12 51 8 30Q-3 58 28 71Z"/>
      <path d="M68 54Q81 50 91 74Q76 75 67 65Z"/>
      <path d="M26 55Q16 16 45 15Q41 10 33 11Q42 4 50 11L57 5L55 14Q86 19 75 57Q87 92 51 91Q14 92 26 55"/>
    </g>
    <path fill="#fff9e6" d="M51 32C33 12 16 47 34 56C16 88 77 103 69 57C89 48 76 12 51 32"/>
    <path stroke="#ea6243" stroke-width="7" stroke-linecap="round" d="M29 59Q51 69 73 59M64 63l9 16"/>
    <g stroke="#18354c" stroke-width="5" stroke-linecap="round" class="m-eye"><path d="M38 40v3M64 40v3"/></g>
    <path fill="#ffa868" d="M41 46Q50 33 61 46L51 54Z" stroke="#19394c" stroke-width="2.5"/>
    <path stroke="#ff977c" stroke-linecap="round" stroke-width="4" d="M30 48h4M68 48h4"/>
    <path fill="#ef7320" d="m80 9 2 6 7 3-7 3-2 7-3-7-5-3 5-3z"/>`,
  quill: `
    <circle cx="49" cy="50" r="39" fill="var(--wash)" stroke="var(--accent)" stroke-width="1.5"/>
    <g fill="none" stroke="var(--accent)" stroke-linecap="round">
      <path d="M11 68A42 42 0 0 1 69 13M85 30A42 42 0 0 1 28 85" stroke-dasharray="1 4"/>
      <path d="M29 79q14-13 32-7t11-3" stroke-width="2"/>
    </g>
    <g class="m-quill">
      <path fill="var(--ink)" d="M36 59C32 41 41 27 63 13L61 24L70 10L89 2Q89 18 83 29L69 37L81 34Q73 50 55 56L48 54L52 58L38 62Z"/>
      <path fill="var(--accent)" d="M43 54L88 3L84 26L69 37L81 34L64 48Z"/>
      <path d="M36 61Q58 26 79 15" fill="none" stroke="var(--paper)" stroke-width="2"/>
      <path d="M25 79L32 60L40 56L41 64Z" fill="var(--accent)"/>
    </g>`,
  orbit: `
    <g fill="none" stroke="var(--accent)">
      <circle cx="50" cy="50" r="43" stroke-dasharray="1 6.5" stroke-width="4"/>
      <circle cx="50" cy="50" r="36" stroke-opacity=".5"/>
      <ellipse cx="50" cy="50" rx="46" ry="15" transform="rotate(-32 50 50)" stroke-width="2"/>
      <g class="m-path">
        <ellipse cx="50" cy="50" rx="16" ry="40" stroke-width="2" transform="rotate(-17 50 50)"/>
        <circle cx="62" cy="88" r="5" fill="var(--accent2)" stroke="var(--paper)"/>
      </g>
    </g>
    <circle cx="50" cy="50" r="13" fill="var(--accent)" opacity=".19"/>
    <circle cx="50" cy="50" r="7" fill="var(--accent)"/>
    <circle cx="15" cy="63" r="4.5" fill="var(--accent2)"/>`,
}

const animation = {
  puffin: `
    .m-eye {transform-origin:50px 41px;animation:m-blink 6s infinite}
    .m-wing {transform-origin:31px 59px;animation:m-wave .4s ease-in-out 2 alternate}
    .m-seal[data-verdict=right] .m-wing{animation:m-cheer .33s ease-in-out 4 alternate}
    @keyframes m-blink {0%,51%,56%,100%{transform:none}53%{transform:scaleY(.12)}}
    @keyframes m-wave {to{transform:rotate(35deg)}}
    @keyframes m-cheer {to{transform:rotate(44deg)}}`,
  quill: `
    .m-quill {transform-origin:29px 76px;animation:m-write .7s ease-out}
    @keyframes m-write {0%{opacity:.2;transform:translate(-8px,-9px) rotate(-15deg)}
      55%{transform:translate(4px,-2px) rotate(8deg)}}`,
  orbit: `
    .m-path {transform-origin:50px 50px;animation:m-spin 16s linear infinite}
    @keyframes m-spin {to{transform:rotate(360deg)}}`,
}

const transitions = {
  spring: `
    @keyframes m-arrive {0%{opacity:.14;transform:translateY(12px) scale(.98)}68%{transform:translateY(-2px)}}
    .slide.active .c-body{animation:m-arrive .39s ease-out}
    .c-items .c-option:active{scale:.98}`,
  trace: `
    @keyframes m-leaf {from{opacity:0;clip-path:inset(0 0 90% 0)}to{clip-path:inset(-1em)}}
    .slide.active .c-heading {animation:m-leaf .34s ease-out}
    .slide.active .c-body {animation:m-leaf .38s ease-out}
    .slide.active .c-scene mark {animation:m-leaf .55s ease-out}`,
  crossfade: `
    @keyframes m-focus {from{opacity:.17;transform:translateX(10px)}}
    .slide.active .c-body{animation:m-focus .24s linear}
    .c-items .c-option{transition:background-color .12s ease-out}`,
}

type MaterialSet = {
  palette:keyof typeof colors
  texture:keyof typeof textures
  motif:keyof typeof art
  motion:keyof typeof transitions
}

export const materialSets = {
  1:{ palette:'lagoon',texture:'grain',motif:'puffin',motion:'spring' },
  2:{ palette:'vellum',texture:'laid',motif:'quill',motion:'trace' },
  3:{ palette:'polar',texture:'grid',motif:'orbit',motion:'crossfade' },
} as const satisfies Record<number,MaterialSet>

export function materials({palette,texture,motif,motion}: MaterialSet):Surface {
  const html = `<span class="m-seal" hidden aria-hidden="true">
  <svg viewBox="0 0 100 100" focusable="false">${art[motif]}
    <g class="m-reply">
      <circle cx="82" cy="78" r="18" stroke="var(--paper)" fill="currentColor" stroke-width="3"/>
      <path d="M73 77l7 7 11-13" fill="none" stroke="var(--paper)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  </svg>
</span>`
  const css = `
body[data-course]{
  ${colors[palette]};
  --speck:color-mix(in srgb,var(--ink) 6%,transparent);
  ${textures[texture]}
}
.m-seal{display:block;flex:none;width:3em;height:3em;pointer-events:none}
.m-seal svg{width:100%;height:100%;overflow:visible}
.m-reply{display:none}
.m-seal[data-verdict=right] .m-reply{display:block;color:var(--right)}
.c-heading h1{color:var(--bold)}
.c-scene :where(b,strong){color:var(--bold)}
.c-scene :where(mark){box-decoration-break:clone}
@media(prefers-reduced-motion:no-preference){
  ${animation[motif]}
  ${transitions[motion]}
  @keyframes m-seal-stamp{from{opacity:.04;transform:scale(1.4)}}
  .m-reply{transform-origin:82px 78px;animation:m-seal-stamp .21s ease-out}
}
@media(max-width:720px){.m-seal{width:2em;height:2em}}
`
  // Use only feedback already revealed by the activity. A recorded prediction
  // carries a correct flag internally but must never light the check mark.
  const script = `
;(() => {
  const stamp = document.querySelector('.m-seal')
  const reduced = window.matchMedia('(prefers-reduced-motion:reduce)')
  let bounce
  reduced.addEventListener('change',()=>bounce?.cancel())
  function sync(page, animate) {
    const heading=page.querySelector('.c-heading')
    if (!heading || !page.classList.contains('active')) return
    if (stamp.parentNode !== heading) heading.prepend(stamp)
    stamp.hidden=false
    const tasks = Array.from(page.querySelectorAll('.c-activity'))
    const verdicts = tasks.map(task => task.querySelector('.c-feedback:not([hidden])')?.dataset.result)
    const ok = verdicts.length && verdicts.every(v => v==='right')
    const wrong = verdicts.includes('wrong')
    stamp.dataset.verdict = ok ? 'right' : 'open'
    bounce?.cancel()
    if (!animate || reduced.matches) return
    bounce = stamp.animate({ transform:wrong ? ['none','rotate(-9deg)','rotate(-3deg)','none'] :
      ['none','translateY(-9%) rotate(4deg)','none'] },{duration:380,easing:'ease-out'})
  }
  document.addEventListener('course-enter',e=>sync(e.target,false))
  document.addEventListener('course-answer',e=>sync(e.target,true))
  document.addEventListener('course-step',e=>sync(e.target.closest('.slide'),true))
  sync(pages[courseAt],false)
})()`
  return { html, css, script }
}
