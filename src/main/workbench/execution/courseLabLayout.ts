// Authored pages and the live interval receipt share the clipboard. Size
// the desktop row from the instrument, so opening feedback never moves
// the controls off screen. Each long slide scrolls independently.
export const labLayout = `
@media(min-width:901px){
 body[data-preset=instrument]{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)}
 :where(body:not(.q-map-open))>.c-deck{contain:size}
 body[data-preset=instrument] .c-deck>.slide.active{flex:0 1 auto;overflow:auto;scrollbar-width:thin}
 .c-deck>.r-notes{flex:none;margin-top:auto;max-height:48%;overflow:auto;scrollbar-width:thin}
}
@media(min-width:901px) and (max-width:1100px){
 .r-console{gap:.35em}
 .r-console>button{padding-inline:.45em}
 .r-knob div{gap:.1em .35em}
}
.c-deck>.r-notes{font-size:.95em}
.c-deck .r-receipt:where(:not(:empty)){padding-top:.5em;display:flex;align-items:center;gap:.4em .25em;flex-wrap:wrap}
.c-deck .r-endpoints{display:flex;align-items:center;gap:.25em;flex-wrap:wrap;margin-right:auto}
.c-deck .r-receipt button{margin:0;padding:.22em .32em;font-size:max(16px,.92em)}
.c-deck .r-note-lines{width:100%;gap:.36em;order:-1}
.c-deck .r-note-lines p{margin:0;line-height:1.32}
.c-deck .r-scale{height:.35em}
:where(.c-scene,.c-task,.c-step){text-wrap-style:balance}
:where(.c-scene>table :is(th,td)){padding-block:.27em}
.c-steps{gap:.4em}
.c-step{background:linear-gradient(90deg,var(--wash),transparent);padding-block:.2em}
.c-activity,.c-items{gap:.35em}
.c-items:where(:has(>.c-option:nth-child(4))){display:flex;flex-wrap:wrap}
.c-option{padding-block:.32em;flex:1 1 max-content;min-width:min(100%,10.5em)}
.c-feedback{padding:.38em .6em;font-size:1em}
`
