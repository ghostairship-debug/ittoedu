// The shared controls stay still while the notebook turns. Ink, dial and
// illustration use the same two marks throughout a lesson.
export const fieldNotes = `
body[data-preset=instrument]{
  --edge:clamp(16px,2.75vw,58px);--air:clamp(14px,2vw,38px);
  --ink:#183731;--brass:#efd29c;
  grid-template-columns:minmax(0,1.54fr) minmax(0,1fr)
}
body[data-preset=instrument] .c-top strong{letter-spacing:.055em}
body[data-preset=instrument] .c-top button{border-radius:4px}
body[data-preset=instrument] .c-top .r-ledger{display:flex;align-items:center;gap:.5em}
.r-ledger:before{content:'';width:.77em;height:.93em;display:inline-block;border:1.5px solid var(--brass);border-left:4px double var(--brass);border-radius:2px 4px 4px 2px;background:linear-gradient(transparent 25%,var(--brass) 26% 34%,transparent 36%) 50%/60% 100% no-repeat}
.r-case{background-image:linear-gradient(146deg,#ffffff0c,transparent 45%),repeating-linear-gradient(0deg,#0c343925 0px 1px,transparent 1px 3px),linear-gradient(155deg,#3a6360,#18484c 36%,#11383f 90%);box-shadow:0 0 0 1px #ccdfc74d,inset 0 1px 2px #ecfff19c,inset 0 -5px 8px #0006,0 8px 10px #00161759}
.r-window{outline:1px solid #bc9459;outline-offset:2px}
.r-console{position:relative;padding-top:.47em}
.r-case[data-stage="0"] :is(.r-pin,.r-clear){display:none}
body[data-preset=instrument]:has(.r-notes[data-stage="0"][data-mode=forecast]) .c-nav [data-act=next]{background:none;box-shadow:none;color:#ebeddd;font-weight:500}
.r-notes[data-mode=forecast] .r-action{padding-inline:1.6em;background:#125853;box-shadow:0 3px #053c3d}
.r-reasons{display:grid;gap:.42em;margin-top:.6em}
.r-reasons label{display:flex;align-items:center;gap:.48em}
.r-reasons input{width:6em;min-width:0;border:1px solid #778e83;border-radius:4px;background:#fffcf3;font:700 1.08em/1.4 var(--face);padding:.1em .35em;text-align:right;color:inherit;margin-left:auto}
.r-reasons input[aria-invalid]{outline:2px solid #b14527}
.r-reasons button{justify-self:end}
.r-hint{color:#a33a20}.r-hint:empty{display:none}
.r-notes .r-limit{margin-top:.7em;font-size:.91em;border-top:1px dashed #9c916c;padding-top:.45em;color:#164d4a;font-weight:600}
.r-notes[data-stage="3"] .r-receipt{display:flex;gap:.4em;flex-wrap:wrap}
.r-notes[data-stage="3"] .r-receipt button{margin-right:0}
@media(min-width:901px) and (max-height:800px){
 .c-deck:has(.r-notes[data-stage="3"]) .c-kicker{display:none}
 .r-notes[data-stage="3"] .r-claim{font-size:1.06em;line-height:1.38}
 .r-notes[data-stage="3"] .r-endpoints{margin-bottom:.3em}
 .r-notes[data-stage="3"] .r-opinion button{margin-top:0}
 .r-notes[data-stage="3"] .r-verdict{margin-top:.3em}
 .r-notes .r-limit{margin-top:.42em;line-height:1.42}
}
.r-console .r-pin{min-width:3.75em}
.r-console .r-pin[aria-pressed=true]{background:linear-gradient(#ffc065,#ed9d3d);color:#163132}
.r-console .r-play{border-radius:50%;width:2.65em;padding:0;background:radial-gradient(ellipse at 45% 0,#ffbc64,#ec6e2d 81%);outline:1px solid #d9b476;outline-offset:2px}
.r-knob{border-block:1px solid #a8b9a950;border-radius:5px}
.r-knob output{min-width:1.25em;text-align:center}
body[data-preset=instrument] .c-deck{
 background-image:linear-gradient(88deg,#d2bc8b13,transparent 24%),repeating-linear-gradient(0deg,#9379460a 0 1px,transparent 1px 1.65em),linear-gradient(116deg,#fffcf0,#f9f2df);
 box-shadow:0 3px 0 -1px #b79e70,0 6px 0 -2px #fcf3d9,5px 11px 17px #04191561;
 border-radius:4px 8px 3px 4px
}
body[data-preset=instrument] .c-deck:before{
 width:5.35em;height:1.12em;left:calc(50% - 2.67em);
 border-radius:.25em .25em .1em .1em;
 box-shadow:0 3px 4px #44280580;
 background:radial-gradient(circle at 9% 53%,#654728 0 .1em,transparent .12em),radial-gradient(circle at 91% 53%,#654728 0 .1em,transparent .12em),linear-gradient(#5d513c,#d5b770 23%,#ffebba 30%,#b59e6d 60%,#796343 74%,#edce95 86%,#9c834e)
}
body[data-preset=instrument] .c-heading{display:block}
body[data-preset=instrument] .c-kicker{display:flex;align-items:center;font-weight:700;gap:.8em;margin:0 0 .6em}
body[data-preset=instrument] .c-kicker:after{content:'';flex:1;height:.5em;background:repeating-linear-gradient(90deg,#8d663f55 0 1px,transparent 1px 9px) bottom left/100% .28em no-repeat;border-bottom:1px solid #ab906959}
body[data-preset=instrument] .c-heading h1{font-size:clamp(25px,min(2.56vw,4.55vh),54px);line-height:1.28}
body[data-preset=instrument] .c-scene{font-weight:500;line-height:1.5}
.r-notes{min-width:0}
.r-scene{position:relative;width:100%;flex:1 0 auto;min-height:6.5em;max-height:min(15em,32svh)}
.r-scene>svg{display:block;position:absolute;inset:0;margin:auto;width:100%;height:100%;max-height:100%;overflow:visible}
.r-notes[data-stage="1"] .r-scene{min-height:5em}
.r-notes[data-mode=forecast] .r-scene{min-height:4.6em}
.r-notes:where([data-mode=forecast],[data-mode=review]) .r-work{font-size:.94em}
.c-deck:has(.r-notes:is([data-mode=forecast],[data-mode=review])) #lesson-1 .c-body{display:none}
.r-sliders{display:grid;gap:.2em;margin:.42em 0 0}
.r-sliders label{display:grid;grid-template-columns:1fr auto;align-items:center;font-weight:700}
.r-sliders output{font:700 1.38em/1.1 'Bahnschrift',sans-serif;font-variant-numeric:tabular-nums}
.r-sliders input{grid-column:1/-1;cursor:ew-resize;accent-color:currentColor;width:100%;height:1.4em;min-height:26px;margin:0}
.r-strip{display:flex;justify-content:space-between;align-items:center;position:relative;isolation:isolate;gap:.15em;margin:.45em 0}
.r-strip:before{content:'';position:absolute;inset:50% 0 auto;z-index:-1;height:2px;background:#a5a493}
.r-strip button{height:2.2em;min-width:2.2em;padding:0 .25em;border-radius:2em;margin:0;line-height:1;font:600 1em 'Bahnschrift',sans-serif;border-color:#a3a894;color:#344342;background:#fcf8eb}
.r-strip button[aria-pressed=true]{box-shadow:0 0 0 3px #fdf2cf,0 0 0 4px #ae9155;background:#105e58;color:white}
.r-caption{display:flex;justify-content:space-between;font-size:.81em;color:#596764}
.r-notes .r-receipt{padding-top:.48em}
.r-notes .r-action{background:#125853;color:#fff4d5;border-color:#123a40}
.r-notes .r-action:hover{background:#0b4847;color:white}
.r-notes button:hover,.r-archive button:hover{border-color:#176b64;box-shadow:0 1px 0 #205d5960}
.r-notes .r-endpoints{display:flex;align-items:center;gap:.5em;margin:0 0 .5em}
.r-notes .r-endpoints button{font-size:.94em;padding:.17em .55em;color:#17514b;border-color:#a5b1a4;border-radius:4px;margin:0;font-variant-numeric:tabular-nums}
.r-notes .r-endpoints button[aria-pressed=true]{color:#123a3c;background:#f5dda1;border-color:#bf9752}
.r-note-lines{margin:.62em 0 .78em}
.r-notes .r-verdict{margin-top:.65em;border-width:3px}
.r-notes .r-proof{display:grid;gap:.3em;font-variant-numeric:tabular-nums;font:600 .91em/1.35 var(--face);margin:.6em 0 0}
.r-proof>div{display:grid;gap:.65em;align-items:center}
.r-proof{grid-template-columns:fit-content(45%) 1fr max-content}
.r-proof>div{grid-column:1/-1;grid-template-columns:subgrid}
.r-endpoints .r-replay{margin-left:auto!important;border-style:dashed!important;white-space:nowrap}
.r-running .r-replay{background-color:#f3d288}
.r-running .r-note-lines{opacity:.5}
.r-notes.has-evidence .r-scene{min-height:3.5em}
.r-notes:has(.r-boundary) .r-scene,.r-notes.has-evidence:has(.r-receipt>p) .r-scene{display:none}
.r-compare .r-num{font-size:1.18em}
.r-receipt .r-note-lines{transition:opacity .2s}
.r-notes .r-opinion button{min-width:5em}
.r-notes button[aria-pressed=true]:hover{color:white}
.r-notes .r-endpoints button:hover{color:#153526}
.r-boundary{border-left:3px solid #b98034;margin-top:.75em;padding-left:.8em}
.r-boundary p{font-size:.94em}
.r-boundary button{font-size:.94em}
@media(min-width:901px) and (max-height:695px){
 .r-notes.has-evidence .r-scene{display:none}
 .r-notes .r-proof{margin:.25em 0;gap:.1em}
 .r-notes .r-endpoints{gap:.26em}
 .r-notes .r-endpoints button{font-size:.85em}
}
.r-index{isolation:isolate;gap:1.24em}
.r-index button{display:inline-flex;align-items:center;gap:.5em;position:relative;color:#dce7df!important;padding:.25em 0}
.r-index button:before{content:'';width:.55em;height:.55em;border:1.5px solid currentColor;border-radius:50%}
.r-index button[aria-current]{border-bottom:0!important;color:#ffcc73!important}
.r-index button[aria-current]:before{background:#ffcd79;box-shadow:0 0 0 3px #f9d58325,0 0 10px #ffcf7888}
.r-note-lines b:before,.r-sliders b:before{content:'';display:inline-block;width:.56em;height:.56em;vertical-align:.1em;background:currentColor;border-radius:50%;margin-right:.4em}
.r-color1 b:before{border-radius:0;transform:rotate(45deg)}
@media(min-width:901px) and (max-height:670px){
 .r-notes{gap:.36em}.r-notes button{margin-block:.12em}
 .r-notes .r-endpoints{margin-bottom:.22em}
 .r-notes .r-verdict{margin-top:.35em}
 .r-sliders input{height:1.23em}
}
@media(max-width:900px){
 .r-scene{height:clamp(122px,37vw,224px);flex:none}
 .r-strip button{min-height:36px}
 .r-index{display:none}
 .r-notes .r-endpoints{gap:.25em;flex-wrap:wrap}
 .r-notes .r-endpoints button{min-height:34px;font-size:.85em}
}
@media(max-width:540px){
 body[data-preset=instrument]{font-size:16px;--edge:2.7vw}
 body[data-preset=instrument] .c-top{padding:.45em 0}
 body[data-preset=instrument] .c-top strong{white-space:normal;overflow:visible;font-size:18px;line-height:1.2;flex-basis:44%;letter-spacing:0}
 body[data-preset=instrument] .c-nav{padding:.35em 0;gap:.25em}
 body[data-preset=instrument] .c-nav button{min-height:38px}
 .r-case{gap:9px;padding:11px}
 .r-window{height:clamp(158px,21.5svh,222px)}
 .r-console{padding:.24em 0 .1em}
 .r-console button{font-size:14px}
 .r-console .r-pin{min-width:3.2em}
 .r-knob small{display:none}
 .r-knob button{min-width:1.6em}
 .r-case .instrument-meters .meter-dial{display:none}
 .r-case .instrument-meters .meter-channel{display:block}
 .r-case .instrument-meters .meter-label{font-size:13px}
 .r-covered .r-rack:after{font-size:14px;line-height:1}
 body[data-preset=instrument] .c-deck{margin:.98em .12em .6em 0;padding:.88em .85em .65em;gap:.42em}
 body[data-preset=instrument] .c-deck>.slide.active{gap:.36em}
 body[data-preset=instrument] .c-heading h1{font-size:22px}
 body[data-preset=instrument] .c-kicker{display:none}
 .r-notes{gap:.46em}
 .r-notes button{min-height:36px;font-size:.93em;margin:.15em .24em .1em 0;padding:.28em .48em}
 .r-strip{margin:.05em 0}
 .r-strip button{font-size:.95em;padding:0 .28em;margin:0;min-width:2em}
 .r-notes .r-receipt{padding-top:.36em}
 .r-notes .r-scene{height:clamp(113px,32vw,172px)}
 .r-notes.has-evidence .r-scene{display:none}
 .r-notes .r-verdict{margin-top:.25em}
}
@media(prefers-reduced-motion:no-preference){
 @keyframes r-leaf{from{transform:perspective(60em) rotateY(-8deg) translateX(6px);opacity:.5}to{transform:none;opacity:1}}
 @keyframes r-ink{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0)}}
 .c-deck>.slide.active{animation:r-leaf .31s ease-out;transform-origin:left}
 .r-notes .r-verdict,.r-notes .r-compare{animation:r-leaf .32s ease-out}
 .r-note-lines .r-scale i{animation:r-ink .56s ease-out}
 .r-strip button{transition:background .25s,box-shadow .25s}
}
`
