import art from './inquiryChalkboard.json'

// Paint the board and the chalk marks in CSS. The only editable objects in
// the page are the lesson itself. Corner artwork keeps its aspect on phones.
const mark = (w: number, h: number, d: string, width = 3) =>
  'url("data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">'
    + '<path fill="none" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="' + width + '" d="' + d + '"/></svg>'
  ) + '")'

const underline = mark(400, 18, 'M3 12Q96 3 260 5L387 7M20 14Q154 5 398 10M43 9L152 5', 3.5)
const divider = mark(12, 420, 'M5 3Q4 95 6 185T6 416M7 14L6 149M4 312L4 385', 2)
const sparks = mark(48, 48, 'M37 25L31 5M26 30L9 14M21 40L4 36', 4)
const bulb = mark(60, 66, 'M23 48C23 41 10 35 15 22C19 10 37 9 43 19C49 30 42 35 38 44L37 48L23 49M24 54L36 53M26 59L34 58M29 63L32 63M28 47L24 30L29 35L35 29L32 46M21 25Q22 20 28 19M5 15L10 18M14 4L19 11M33 3L32 8M51 8L46 14M57 25L51 26M51 42L47 39M3 33L10 31', 2.7)
const circle = mark(50, 50, 'M38 9C21 -1 4 10 4 26S19 50 34 45C52 39 50 9 29 5C19 3 9 10 6 21', 2.6)
const tick = mark(60, 44, 'M5 19L20 37Q33 17 55 4M7 23L20 39Q28 24 44 13', 4)
const cross = mark(48, 44, 'M8 6 Q28 21 40 38 M38 5L7 39 M12 7L39 37 M36 5L10 37', 3.5)
const sweep = mark(240, 38, 'M2 30Q52 12 116 15T236 9M32 32Q121 12 197 20', 3)
const chalk = 'url("data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="138" height="130"><filter id="f">'
  + '<feTurbulence type="fractalNoise" baseFrequency=".49" numOctaves="3"/>'
  + '<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1.55 0 0 0 .21"/>'
  + '</filter><rect width="100%" height="100%" filter="url(#f)"/></svg>'
) + '")'

export const boardStyle = `
:root{
  --ink:#fffdf3;--yellow:#ffe07d;--sky:#a7e0ff;--accent:var(--yellow);
  --hand:"STKaiti","KaiTi","Kaiti SC","FangSong","Microsoft YaHei",serif;
  --grain:${chalk};--ring:${circle};background:#0c3428;color-scheme:dark
}
:where(*,*::before,*::after){box-sizing:border-box}
body[data-layout=inquiry]{
  position:relative;isolation:isolate;margin:0;color:var(--ink);min-height:100svh;
  font:clamp(21px,min(1.95vw,3.25svh),32px)/1.48 var(--hand);
  display:grid;grid-template-columns:minmax(0,1.32fr) minmax(0,1fr);
  padding:5svh max(5.6vw,(100vw - 1650px)/2) max(15svh,98px);
  align-content:start;gap:5svh 4.6vw;overflow-wrap:anywhere;
  -webkit-font-smoothing:antialiased;text-shadow:0 0 1.2px currentColor
}
body[data-layout=inquiry]::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  border-image:var(--board) 195 480 230 260 fill / min(12vw,21svh) min(29vw,52svh) min(14vw,25svh) min(16vw,28svh)
}
:where(body>*){grid-column:1/-1;min-width:0}
:where(h1,h2,h3,p,figure,blockquote,ul,ol){margin:0}
:where(header){width:76%;padding-left:3%;display:flex;gap:.6em;align-items:center;flex-wrap:wrap}
:where(header small){color:var(--sky);letter-spacing:.08em}
:where(h1,h2,h3,strong){font-weight:normal}
:where(h1){
  position:relative;font:normal clamp(36px,min(4.65vw,7.7svh,87vw / var(--title-length)),84px)/1.17 "STXinwei","KaiTi","Kaiti SC",var(--hand);
  letter-spacing:.03em;color:var(--yellow);text-wrap:balance;transform:rotate(-1deg);
  padding-bottom:.29em;mask-image:var(--grain);-webkit-text-stroke:.018em currentColor
}
:where(header)::before{
  content:"";position:absolute;left:max(4.7vw,(100vw - 1690px)/2);top:5svh;
  width:min(3.1vw,5svh);aspect-ratio:1;background:var(--yellow);mask:${sparks} center/100% 100%
}
:where(h1)::after{
  content:"";position:absolute;bottom:0;left:0;width:100%;height:.31em;
  background:var(--yellow);mask:${underline} center/100% 100%
}
:where(h2,h3){font-size:1.2em;line-height:1.43;text-wrap:pretty;color:var(--yellow)}
:where(strong,b,em,mark){font-style:normal;color:var(--yellow);background:none}
:where(body>main,body>aside){display:flex;flex-direction:column;gap:.56em;min-width:0}
:where(body>main){text-align:center;align-self:start;justify-content:center;min-height:52svh}
:where(body:has(>aside)>main){grid-column:1}
:where(body:has(>main)>aside){grid-column:2;position:relative;padding:2.7svh 0 0 3.9vw;min-height:56svh}
:where(body:has(>main)>aside)::before{
  content:"";position:absolute;top:0;bottom:0;left:0;width:10px;background:#ecf4db99;mask:${divider} center/100% 100%
}
:where(aside>h2:first-child){position:relative;padding-left:1.68em;font-size:1.29em;line-height:1.38}
:where(aside>h2:first-child)::before{
  content:"";position:absolute;left:0;top:-.22em;width:1.34em;height:1.5em;background:var(--yellow);
  mask:${bulb} center/100% 100%;transform:rotate(-12deg)
}
:where(aside>p){color:#e0f2e9;font-size:.93em}
:where(body>aside:not(:has(h2)))::after{
  content:"";order:-1;width:1.6em;height:1.8em;background:var(--yellow);
  mask:${bulb} center/100% 100%;transform:rotate(-12deg)
}
:where(aside>output){display:block;color:var(--sky);font-size:.95em}
:where(aside>output:empty),[hidden]{display:none}
:where(blockquote){font-size:clamp(29px,min(3.3vw,5.5svh),58px);line-height:1.82;letter-spacing:.11em;mask-image:var(--grain)}
:where(cite,figcaption){color:var(--sky);font-size:.9em;font-style:normal}
:where(blockquote+cite){align-self:center;margin-left:22%}
:where(table){width:100%;border-collapse:collapse;line-height:1.3;font-variant-numeric:tabular-nums;font-size:1.12em;mask-image:var(--grain)}
:where(td,th){font-weight:normal;padding:.56em .25em;text-align:center;border:2px solid #efedda77}
:where(thead th){color:var(--yellow)}
:where(tbody th){color:var(--sky)}
:where(table tr:first-child th){border-top:0}
:where(table tr>:first-child){border-left:0}
:where(table tr>:last-child){border-right:0}
:where(tbody tr:last-child>*){border-bottom:0}
:where(img,video,canvas,svg,input,select,textarea){max-width:100%}
:where(main>svg,figure>svg){width:100%;height:auto;max-height:51svh;display:block;margin:auto}
:where(svg){text-shadow:none}
:where(svg:not([fill])){fill:currentColor}
:where(button,input,select,textarea){font:inherit;color:inherit;accent-color:var(--yellow)}
:where(input[type=range]){width:100%;margin:0;min-height:36px}
:where(button,select,textarea,input:is([type=text],[type=number],:not([type]))){
  border:2px solid #c2e5e0aa;background:transparent;border-radius:5px 9px 4px 7px;padding:.3em .75em;min-height:46px
}
:where(button){cursor:pointer;line-height:1.36;color:var(--sky);touch-action:manipulation;text-shadow:inherit}
:where(button[aria-pressed=true],button.primary){color:var(--yellow);border-color:currentColor}
@media(hover:hover){:where(button:enabled:hover){background:#f6fff312;color:var(--yellow)}}
:where(button:disabled){opacity:.55;cursor:default}
:where(:focus-visible){outline:3px dashed var(--sky);outline-offset:3px}
@media(max-width:860px){
  body[data-layout=inquiry]{grid-template-columns:100%;font-size:clamp(19px,4.7vw,25px);
    padding:4svh 6vw max(18vw,90px);gap:2.6svh}
  body[data-layout=inquiry]::before{border-image-width:14vw 35vw 17vw 19vw}
  :where(header){width:76%;padding-left:4%}
  :where(header)::before{top:4svh;width:5vw}
  :where(h1){font-size:clamp(23px,min(7.2vw,150vw / var(--title-length)),43px)}
  :where(body>main){min-height:0}
  :where(main>svg,figure>svg){max-height:38svh}
  :where(body:has(>main)>aside){grid-column:1;min-height:0;padding:2.5svh 0 0;gap:.44em}
  :where(body:has(>main)>aside)::before{width:100%;height:4px;mask:${underline} center/100% 100%}
  :where(aside>h2:first-child){font-size:1.16em}
  :where(body>aside:not(:has(h2)))::after{display:none}
  :where(table){font-size:1em}
  :where(blockquote){font-size:clamp(25px,6.4vw,35px);line-height:1.65}
}
:root{--board:url("${art.board}")}
`

export const choiceStyle = `
:where([data-feedback]){cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
:where([data-verdict=note]){--result:var(--yellow);--correction:none}
:where([data-verdict=right]){--result:#a4f4b2;--correction:${tick}}
:where([data-verdict=wrong]){--result:#ffaba0;--correction:${cross}}
:where(button[data-feedback]){
  position:relative;display:flex;align-items:center;gap:.68em;
  padding:.18em .32em;text-align:start;border:none;color:var(--ink);counter-increment:pick
}
:where(button[data-feedback])::before{
  content:counter(pick, upper-alpha);color:var(--result,var(--sky));font:1.04em var(--hand);
  display:grid;place-items:center;flex:none;width:1.54em;aspect-ratio:1;transform:rotate(-6deg)
}
:where(button[data-feedback])::after{
  content:"";position:absolute;width:1.60em;aspect-ratio:1;left:.32em;
  mask:var(--ring) center/100% 100%;background:var(--result,var(--sky))
}
:where(button[data-feedback]:not(:has(svg))){padding-right:2em}
:where(button[data-feedback][aria-pressed=true]){
  color:var(--result);background:var(--correction) right .25em center/1.45em 1.2em no-repeat
}
:where([data-feedback]:not(button)[aria-pressed=true]){outline:3px solid var(--result);outline-offset:3px}
:where(main:has(>button[data-feedback] :is(svg,img))){flex-flow:row wrap;align-items:center;align-content:center}
:where(main button[data-feedback]:has(svg,img)){
  flex:1 1 25%;flex-direction:column;min-width:0;gap:.32em;padding:5px;
  mask-image:linear-gradient(#0009,#0009),var(--grain)
}
:where(main button[data-feedback]:has(svg,img))::after{left:calc(50% - .8em);top:5px}
:where(main button[data-feedback]:has(svg,img)[aria-pressed=true]){background-position:calc(50% + 1.6em) .15em}
:where(main button[data-feedback]:has(svg,img):has(>p,>figcaption,>span)){
  color:var(--result,var(--sky));background-position:right .25em top .18em;background-size:1.05em 1em
}
:where(main button[data-feedback]:has(svg,img):has(>p,>figcaption,>span))::before,
:where(main button[data-feedback]:has(svg,img):has(>p,>figcaption,>span))::after{content:none}
:where(main button[data-feedback] :is(svg,img)){width:100%;height:auto;object-fit:contain}
:where(main:has(>button[data-feedback] :is(svg,img))>:not(button)){flex-basis:100%}
[data-inquiry-review]:not([hidden]){
  color:var(--result);
  font-size:.93em;line-height:1.42;padding-top:.56em;position:relative
}
[data-inquiry-review]::before{content:"";position:absolute;top:0;left:0;width:100%;height:5px;background:#fbffe28c;mask:${underline} center/100% 100%}
[data-inquiry-review] output{display:grid;gap:.18em;min-width:0}
[data-inquiry-review] strong{font-size:1.14em;color:inherit;padding-right:4em;min-height:42px}
[data-inquiry-review] span{color:var(--ink)}
[data-inquiry-review] button{padding:.25em .4em;color:var(--sky);font-size:.94em;border:0;position:absolute;right:0;top:.35em}
[data-inquiry-review] button::after{content:"";position:absolute;bottom:0;left:0;width:100%;height:.45em;background:currentColor;mask:${sweep} center/100% 100%}
@media(max-width:860px){
  [data-inquiry-review]:not([hidden]){
    position:sticky;bottom:0;z-index:2;max-height:36svh;overflow:auto;
    background:var(--board) center/220% auto;padding:.75em 6vw max(.65em,env(safe-area-inset-bottom));margin:0 -6vw
  }
  [data-inquiry-review]::before{left:6vw;width:88%}
  [data-inquiry-review] button{right:6vw}
}
@media(max-width:600px){
  :where(main:has(>button[data-feedback] :is(svg,img))){gap:.25em}
  :where(main>button[data-feedback]:has(svg,img)){
    flex-basis:100%;flex-direction:row;justify-content:center;gap:.7em;position:relative;padding:0
  }
  :where(main>button[data-feedback]:has(svg,img))::before{position:absolute;left:.7em}
  :where(main>button[data-feedback]:has(svg,img))::after{left:.7em;top:calc(50% - .8em)}
  :where(main>button[data-feedback] :is(svg,img)){width:62%;max-height:12svh}
  :where(main>button[data-feedback]:has(svg,img):has(>p,>figcaption,>span)){padding-right:2em;font-size:.91em}
  :where(main>button[data-feedback]>:is(p,figcaption,span)){flex:1;text-align:center}
  :where(main>button[data-feedback]:has(svg,img)[aria-pressed=true]){background-position:right .65em center}
}
`
