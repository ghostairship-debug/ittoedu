// The lesson content remains ordinary document markup, including custom widgets.
export const courseStyle = `
:where(*,*::before,*::after){box-sizing:border-box}
body[data-course]{
  position:relative;display:flex;flex-direction:column;min-height:100svh;margin:0;
  color:var(--ink);background:var(--paper);font:clamp(18px,min(1.68vw,3svh),30px)/1.54 var(--face);
  overflow-wrap:anywhere;--edge:max(5.7vw,(100vw - 1600px)/2);
}
body[data-course] [hidden]{display:none!important}
:where(h1,h2,h3,blockquote,p,figure){margin:0}
:where(button,input,output,select,textarea){font:inherit;color:inherit;accent-color:var(--accent)}
:where(button){background:transparent;border:1px solid var(--line);cursor:pointer;border-radius:.35em;padding:.28em .68em;line-height:1.4;min-height:42px;touch-action:manipulation}
:where(button:disabled){cursor:default;opacity:.45}
:where(:focus-visible){outline:3px solid var(--accent);outline-offset:3px}
@media(hover:hover){:where(button:enabled:hover){color:var(--accent);background:var(--wash);border-color:currentColor}}
.c-top,.c-nav{display:flex;align-items:center;gap:1em;padding:.65em var(--edge);font-size:clamp(16px,1.38vw,24px)}
.c-top strong{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;font-weight:500}
.c-top button,.c-nav button{flex:none}
.c-deck{display:flex;flex:1;align-items:stretch;padding:1.6svh var(--edge) 4svh}
.c-deck>.slide{display:none;width:100%}
.c-deck>.slide.active{display:flex;flex-direction:column;gap:clamp(18px,3.5svh,45px)}
.c-heading{display:flex;align-items:center;gap:1em;max-width:88%}
.c-kicker{font-size:.8em;letter-spacing:.05em;color:var(--muted);flex:none}
.c-heading h1{font:700 clamp(32px,min(3.6vw,6.15svh),72px)/1.24 var(--display);text-wrap:balance}
.c-body{display:grid;grid-template-columns:minmax(0,1.38fr) minmax(0,1fr);gap:3.6vw;flex:1;align-items:center}
.c-body>:only-child{grid-column:1/-1}
.c-body :where(h2){font-size:1.28em;line-height:1.38;text-wrap:pretty}
.c-body :where(h3){font-size:1.12em}
.c-scene,.c-task,.c-steps{display:flex;flex-direction:column;gap:.7em;min-width:0}
.c-task{padding:.6em 0 .6em 2.8vw;border-left:1px solid var(--line)}
.c-scene:has(>br){display:block}
.c-scene:only-child{width:min(100%,1100px);justify-self:center}
.c-body :where(img,video,svg,canvas,input,select,textarea){max-width:100%}
:where(.c-scene>svg,.c-scene>img,.c-scene>figure>svg,.c-scene>figure>img,.c-pair svg,.c-pair img){
  display:block;margin:auto;object-fit:contain;width:100%;height:auto;max-height:54svh
}
:where(.c-body mark){color:var(--accent);background:var(--wash)}
:where(.c-body table){border-collapse:collapse;width:100%;font-size:.96em}
:where(.c-body th,.c-body td){padding:.45em;border-block:1px solid var(--line);text-align:center}
:where(.c-body cite,.c-body figcaption){color:var(--muted);font-size:.91em;font-style:normal}
:where(.c-scene blockquote){font:1.55em/1.8 var(--display);text-align:center;text-wrap:balance}
:where(.c-scene blockquote+cite){text-align:center}
.c-step{border-left:3px solid var(--accent);padding-left:.65em}
.c-steps:empty,.c-steps:not(:has(>.c-step:not([hidden]))){display:none}
.c-nav{border-top:1px solid var(--line);justify-content:center;gap:1em;padding-block:.8em}
.c-nav [data-act=next]{background:var(--accent);color:var(--paper);border-color:transparent;padding-inline:1.1em;min-width:6em}
.c-count{font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--muted)}
.c-progress{display:flex;flex:1;max-width:36em;min-width:0;gap:5px}
.c-progress button{position:relative;padding:0;border:0;min-height:7px;height:7px;flex:1;min-width:0;background:var(--line)}
.c-progress button::after{content:"";position:absolute;inset:-15px 0}
.c-progress button[aria-current]{background:var(--accent)}
.c-progress button[data-seen]:not([aria-current]){background:var(--muted)}
.c-menu,.c-reference{background:var(--paper);color:var(--ink);padding:1.25em;max-height:82svh;width:min(90vw,37em);border:1px solid var(--line);overflow:auto}
:is(.c-reference,.c-menu)::backdrop{background:#04151c98}
.c-dialog-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:.8em}
.c-menu-list{display:grid;gap:.4em}
.c-menu-list button{text-align:left}
.c-menu-list [aria-current]{color:var(--accent);background:var(--wash)}
.c-menu [data-act=restart]{margin-top:1em;color:var(--wrong)}
.c-reference article{display:grid;gap:.6em}
.c-reference blockquote{font:1.35em/1.75 var(--display);text-align:center}
.c-reference :where(img,svg){max-width:100%;height:auto}
.c-feedback{font-size:.92em;scroll-margin-bottom:1em}
@media(prefers-reduced-motion:no-preference){
  @keyframes course-entry{from{opacity:.22;transform:translateY(.6em)}}
  @keyframes course-note{from{opacity:0;transform:translateX(-.4em)}}
  .slide.active .c-heading,.slide.active .c-body{animation:course-entry .32s ease-out both}
  .slide.active .c-body{animation-delay:.04s}
  .c-step,.c-feedback,[open].c-reference{animation:course-note .25s ease-out}
}
@media(max-width:800px){
  body[data-course]{--edge:5vw;font-size:clamp(17px,4.6vw,21px)}
  .c-top,.c-nav{gap:.5em;font-size:15px}
  .c-top{padding-block:.5em}
  .c-deck{padding-block:1.4svh 3svh}
  .c-deck>.slide.active{gap:1.1em}
  .c-heading{max-width:100%;gap:.6em;flex-wrap:wrap}
  .c-heading h1{font-size:clamp(25px,6.4vw,35px)}
  .c-body{display:flex;flex-direction:column;justify-content:center;align-items:stretch;gap:1em}
  .c-task{padding:1em 0 0;border:0;border-top:1px solid var(--line)}
  .c-progress{display:none}
  .c-count{flex:1;text-align:center}
  .c-nav{position:sticky;bottom:0;z-index:3;background:var(--paper);padding-bottom:max(.75em,env(safe-area-inset-bottom))}
  .c-step,.c-feedback{scroll-margin-bottom:110px}
  .c-scene>svg,.c-pair svg{max-height:42svh}
  .c-scene blockquote{font-size:1.3em}
}
`
