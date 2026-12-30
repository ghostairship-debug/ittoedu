// Ship one palette and only the layout in use. The instrument owns its own stage.
const pop = `
body[data-look=pop]{
  --ink:#12385a;--paper:#fffef9;--accent:#006f75;--wash:#d1f4ed;--line:#abcdd5;--right:#12765a;--wrong:#ba421c;--muted:#40657e;
  --face:"Microsoft YaHei UI","Microsoft YaHei",sans-serif;--display:var(--face);--edge:3.8vw;
  font:clamp(17px,min(1.5vw,2.65svh),32px)/1.48 var(--face);color:var(--ink);
  background:linear-gradient(#9ee3ff,#d1f3ff 48%,#f7fcfd);isolation:isolate
}
body[data-look=pop]::before{
  content:"";position:absolute;pointer-events:none;z-index:-1;inset:0;
  background:radial-gradient(#fff8 1.5px,transparent 2px) 0 0/19px 19px;
  mask-image:linear-gradient(105deg,#000,transparent 37%,transparent 70%,#000)
}
body[data-look=pop] :is(.c-top,.c-nav){color:var(--ink);padding:.65em 0;font-weight:700}
body[data-look=pop] .c-top strong{font:900 clamp(26px,min(3vw,5svh),58px)/1.35 var(--display);letter-spacing:.02em;text-shadow:0 2px white;white-space:normal}
body[data-look=pop] .c-top:not(:has(>.pal)) strong::before{
  content:"✦";display:inline-block;color:#ffb825;transform:rotate(-16deg);font:900 1em/1 var(--face);
  margin-right:.4em;-webkit-text-stroke:1.7px #864328;filter:drop-shadow(1px 2px white)
}
body[data-look=pop] :is(.c-top,.c-nav)>button{
  border:2px solid var(--ink);background:var(--paper);color:var(--ink);border-radius:2em;font-weight:700;
  box-shadow:0 3px var(--ink);padding:.43em 1.08em;font-size:1em
}
body[data-look=pop] .c-nav button[data-act=next]{color:var(--ink);background:#ffd146;border:2px solid var(--ink);box-shadow:0 4px var(--ink),inset 0 3px #fff8}
body[data-look=pop] .c-nav>button:disabled{box-shadow:none}
body[data-look=pop] .c-nav{padding-bottom:max(1em,env(safe-area-inset-bottom))}
body[data-look=pop] :is(.c-menu,.c-reference,.r-archive){background:var(--paper);border:3px solid var(--ink);border-radius:24px}
body[data-look=pop] .c-heading h1{font-family:var(--display);font-weight:900;letter-spacing:0}
.c-items button{border:2px solid var(--line);border-radius:.84em;background:white;box-shadow:0 3px #20405225}
.c-index{border-radius:.6em}
.c-tools button{padding:.22em .75em;border:2px solid var(--ink);border-radius:1.6em}
.c-tools button.c-check{background:#ffdb66;color:var(--ink);border-color:var(--ink)}
@media(hover:hover){
  body[data-look=pop] :is(.c-top,.c-nav)>button:enabled:hover{background:#fff3a3;color:var(--ink);transform:translateY(-2px)}
}
@media(max-width:800px){
  body[data-look=pop] .c-top strong{font-size:clamp(18px,5.1vw,21px);flex-basis:40%}
  body[data-look=pop] :is(.c-top,.c-nav)>button{font-size:14px;padding:.32em .75em;min-height:39px}
  body[data-look=pop] .c-top{gap:.4em;flex-wrap:wrap}
}
`

const paper = `
body[data-look=paper]{
  --ink:#153d49;--paper:#fffbee;--accent:#ac3423;--line:#9c9f83;--wash:#f9dfbc;--wrong:#aa3620;--right:#0b6549;--muted:#476168;
  --face:"Microsoft YaHei",sans-serif;--display:"STZhongsong","Songti SC","SimSun",serif;
  font:clamp(17px,min(1.53vw,2.6svh),31px)/1.6 var(--face);color:var(--ink);
  background:repeating-linear-gradient(103deg,#ac7e2708 0 1px,transparent 1px 5px),#fff9e6
}
.c-top{border-bottom:1px solid var(--ink);letter-spacing:.065em}
.c-top strong{font:700 1.37em/1.4 var(--display);white-space:normal}
.c-top:not(:has(>.pal)) strong::before{
  content:"";display:inline-block;width:.65em;height:.7em;background:#e76136;margin-right:.58em;
  clip-path:polygon(5% 85%,64% 0,64% 93%,81% 6%,99% 88%)
}
:is(.c-nav,.c-top)>button{border:none;border-radius:0}
.c-nav [data-act=next]{background:var(--ink);padding:.5em 1.2em}
.c-items button{border:1px solid #638083;border-radius:2px;background:#fffef6}
.c-index{font-family:Georgia,serif;border-radius:1px}
.c-tools button{border-radius:2px}
@media(max-width:800px){
  .c-top{flex-wrap:wrap}
  .c-top strong{font-size:1.22em;flex-basis:40%}
}
`

const classroom = `
body[data-stageview]{--edge:max(3.3vw,(100vw - 1720px)/2);padding-inline:var(--edge);row-gap:max(.55em,1.3svh)}
.c-top,.c-nav,body>.c-chapters{min-width:0;padding-inline:0;grid-column:1/-1}
.c-top,.c-nav{justify-content:space-between}
.c-top strong{text-wrap:balance}
.c-top>.pal{width:3.2em;height:auto;flex:none}
body>.c-chapters button{max-width:min(24em,80vw);white-space:normal}
.c-deck{padding:0;min-width:0;align-items:center}
.c-deck>.slide.active{gap:.86em}
.c-heading{max-width:100%}
.c-heading h1{font-size:clamp(26px,min(3vw,5.15svh),62px);line-height:1.26}
.c-scene{font-size:1.1em;text-wrap:pretty}
.c-scene>picture img{display:block;margin:auto;max-height:48svh;object-fit:contain}
.c-task{padding:0;border:none}
.c-task:has(>.c-steps:only-child):not(:has(.c-step:not([hidden]))){display:none}
.c-activity,.c-items,.c-compare{grid-template-columns:minmax(0,1fr)}
.c-tools{flex-wrap:wrap}
.c-compare .c-tools{flex-wrap:nowrap}
.c-activity .c-items{gap:.6em}
.c-items:has(.c-tile),.c-items:has(.c-option:nth-child(4)){display:flex;flex-wrap:wrap}
.c-option{flex:1 1 40%;min-width:min(100%,9em)}
.c-tile{max-width:100%;padding:.35em .6em}
.c-activity .c-items [aria-pressed=true]{border-color:var(--tone);background:var(--wash)}
.c-activity .c-items [data-result=right],.c-feedback[data-result=right]{background:#dcf6e6}
.c-activity .c-items [data-result=wrong],.c-feedback[data-result=wrong]{background:#ffe4d4}
.c-feedback{padding:.4em .66em;text-wrap:pretty}
@media(max-width:850px){
  .c-top>.pal{width:2.75em}
  .c-deck{padding-block:.5em}
  .c-nav{background:var(--paper);position:sticky;bottom:0;z-index:4}
  .c-heading h1{font-size:clamp(25px,6.5vw,33px)}
  .c-compare .c-tools button{padding-inline:.4em}
}
`

const illustration = `
.world{min-width:0;position:relative;display:flex;align-items:center;justify-content:center}
.world .picture{width:100%;position:relative}
.world .picture>svg{display:block;width:100%;height:auto}
.world>.pal{position:absolute;bottom:-.6em;left:1.3em;z-index:1;width:min(14vw,20svh);filter:drop-shadow(0 4px white)}
@media(max-width:850px){.world>.pal{width:min(22vw,7em)}}
`

const beside = `
@media(min-width:851px){
  body[data-stageview]{
    display:grid;grid-template-columns:minmax(0,1.54fr) minmax(0,1fr);
    grid-template-rows:auto 1fr auto;column-gap:3vw;align-items:center
  }
  body[data-stageview]:has(>.c-chapters){grid-template-rows:auto auto 1fr auto}
}
.c-kicker{display:none}
.c-body{display:flex;flex-direction:column;align-items:stretch;gap:.74em;flex:none}
.c-scene blockquote{font-size:1.23em}
`

const landmarks = `
.world{flex-direction:column}
.world:has(.c-chapters)::before{content:"点画面里的路标，自由选一站";align-self:flex-start;margin:0 0 .5em 1em;font-weight:bold;font-size:.95em}
.world .picture{border:clamp(2px,.3vw,4px) solid var(--ink);overflow:hidden;border-radius:1.6em;background:#9ae1ed;box-shadow:0 .36em #20405230}
.world .picture>svg{aspect-ratio:1.85}
.picture .c-chapters{position:absolute;inset:0;z-index:2;display:block;padding:0;overflow:visible;pointer-events:none}
.picture .c-chapters button{
  position:absolute;top:var(--y);left:var(--x);transform:translate(-50%,-50%);pointer-events:auto;
  border:2px solid var(--ink);border-radius:2em;color:var(--ink);line-height:1.24;min-height:2.1em;
  padding:.38em .8em;background:var(--paper);box-shadow:0 3px var(--ink);animation:none
}
.picture .c-chapters button[aria-current]{background:#ffdb49}
.picture .c-chapters button::before{content:"";display:inline-block;width:.56em;height:.56em;border-radius:50%;border:2px solid;background:#58d0f1;margin-right:.38em;vertical-align:.08em}
.picture .c-chapters button.visited::before{content:"✓";color:var(--right);background:none;border:0;vertical-align:baseline;margin-right:.72em}
.c-deck{background:var(--paper);border:3px solid var(--ink);border-radius:1.65em;padding:1.2em;box-shadow:0 6px #20405230}
.c-scene{font-weight:700;color:var(--accent)}
@media(max-width:850px){
  .world .picture>svg{aspect-ratio:1.77}
  .picture .c-chapters button{font-size:.82em;padding:.38em .6em}
  .c-deck{padding:1em}
}
@media(max-width:460px){
  .picture .c-chapters button{max-width:33%}
  .bay .c-chapters button[data-pin="0"]{left:30%;top:80%}
  .bay .c-chapters button[data-pin="1"]{left:53%;top:16%}
  .bay .c-chapters button[data-pin="2"]{left:67%;top:43%}
}
`

const manipulate = `
.world.groups .picture{height:clamp(410px,63svh,760px)}
.c-heading h1{background:linear-gradient(#ffe077,#ffe077) left bottom/100% .37em no-repeat}
.c-items:has(.c-option){display:flex;flex-wrap:wrap}
@media(max-width:850px){.world.groups .picture{height:clamp(330px,40svh,350px)}}
`

const graphPaper = `
body[data-look=pop]{--ink:#493143;--accent:#853715;--wash:#ffe2ac;--line:#493143;background:linear-gradient(#fcecc1,#fff9ec 76%)}
body[data-look=pop]::before{
  background:linear-gradient(#dba84d26 1px,transparent 1px),linear-gradient(90deg,#dba84d26 1px,transparent 1px);
  background-size:26px 26px;mask-image:none
}
.c-top{border-bottom:3px dashed #c1874b77}
.c-nav{border-color:#c1874b77}
`

const folio = `
@media(min-width:851px){
  body[data-stageview]{grid-template-columns:minmax(0,.89fr) minmax(0,1.12fr)}
  .world{order:1}
  .c-nav{order:2}
}
.world:not(.alpine) .picture{
  border:1px solid #446956;box-shadow:0 0 0 7px #fffdf5,0 0 0 8px #496d62,0 18px 18px #10332f2e;
  transform:rotate(1.5deg)
}
.world.bay .coast{aspect-ratio:1.85}
.world.alpine .picture>svg{overflow:visible}
.slide:first-child h1{color:var(--accent);font-size:clamp(30px,3.6vw,64px)}
.slide:first-child .c-scene{font:500 1.34em/1.9 var(--display);letter-spacing:.065em}
.slide:first-child .c-steps{font:500 .76em/1.52 var(--face);letter-spacing:0;color:var(--muted)}
@media(max-width:850px){.world{margin:1em auto;width:92%}}
`

const panorama = `
.c-kicker{display:none}
.c-body{display:flex;flex-direction:column;align-items:stretch;gap:.7em;flex:none}
.c-items:has(.c-option){display:flex;flex-wrap:wrap}
.c-items .c-option{flex:1 1 auto;max-width:100%}
@media(min-width:851px){
  .c-deck>.slide.active{display:grid;align-items:center;grid-template-columns:minmax(0,1fr) minmax(0,1.45fr);gap:2.3vw}
}
`

const strip = {
  paper: `
.world{transform:rotate(-.6deg);width:min(96%,88svh);align-self:center;outline:2px solid #315762;outline-offset:4px;margin-block:.6em}
.c-heading h1{font-size:clamp(30px,4.3vw,80px);color:var(--accent)}
`,
  pop: `
.world{margin-inline:calc(-1 * var(--edge));border-block:3px solid var(--ink)}
.c-heading h1{border-left:9px solid #f48449;padding-left:.52em}
@media(min-width:851px){.world .picture>svg{height:clamp(165px,31svh,390px)}}
`,
}

const plain = {
  pop: `
.c-deck>.slide.active{
  background:var(--paper);padding:clamp(1em,3.6vw,3em);gap:clamp(1em,3vw,2em);
  border:3px solid var(--ink);border-radius:1.8em;box-shadow:0 .4em #20405228;position:relative
}
.c-heading h1{background:linear-gradient(#ffe382,#ffe382) left bottom/100% .37em no-repeat}
.c-kicker{background:#ffd146;color:var(--ink);font:bold 1.2em/1.95 "Trebuchet MS",sans-serif;padding:0 .43em;border-radius:.65em;transform:rotate(-6deg);border:2px solid}
.c-scene{font-size:1.23em}
.c-scene blockquote{color:var(--accent);font-weight:700}
.c-step{background:var(--wash);border-radius:.38em;padding:.48em .75em}
.c-chapters button{background:#ffffff85;border:2px solid var(--ink);border-radius:2em;color:var(--ink)}
.c-chapters button[aria-current]{background:#ffdb49;color:var(--ink)}
@media(max-width:800px){.c-scene{font-size:1.06em}.c-heading{flex-wrap:nowrap}}
`,
  paper: `
.c-deck>.slide.active{padding:clamp(.7em,3vw,3em) 2vw;gap:clamp(1em,4svh,2.5em)}
.c-heading{border-bottom:3px double var(--line);padding-bottom:.8em;align-items:baseline}
.c-heading h1{font-size:clamp(29px,min(4vw,6.7svh),78px);color:var(--accent)}
.c-kicker{font:italic 1.75em/1 Georgia,serif;color:var(--muted)}
.c-scene{font:500 1.28em/1.83 var(--display)}
.c-scene blockquote{font-size:1.25em;letter-spacing:.06em}
.c-scene .c-tools,.c-scene .c-steps{font:.8em/1.55 var(--face)}
@media(min-width:801px){.c-scene+.c-task{padding-left:2.5vw;border-left:1px solid var(--line)}}
@media(max-width:800px){.c-scene{font-size:1.14em}.c-heading{flex-wrap:nowrap}}
`,
}

export function palette(look:'pop'|'paper'|'base', stage:'touch'|'landmarks'|'manipulate'|'panorama'|'folio'|'plain'): string {
  if (stage === 'touch') return pop
  const foundation = (look === 'pop' ? pop : look === 'paper' ? paper : '') + classroom
  switch (stage) {
    case 'plain': return foundation + plain[look === 'base' ? 'paper' : look]
    case 'manipulate': return foundation + beside + manipulate + (look === 'pop' ? graphPaper : '')
    case 'panorama': return foundation + illustration + panorama + strip[look === 'base' ? 'paper' : look]
    case 'folio': return foundation + beside + illustration + folio
    case 'landmarks': return foundation + beside + illustration + landmarks
  }
}
