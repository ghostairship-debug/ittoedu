import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { htmlPageTitle, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'

export function inquiryTarget(file: string) {
  return '填写 ' + JSON.stringify(file) + ' 已排版的 body。软件负责整页、左右 1.7:1、手机上下、按钮、.primary、[aria-pressed=true] 和 output。'
    + '交正文片段 <header><small>眉题</small><h1>课题</h1></header><main>主画面</main><aside>任务与操作</aside> 及专属 style、script，可改 --accent。'
    + '指定设计或不适配时可直接交完整网页。'
}

// Only presentation lives here. All lesson state and markup stay in the editable file.
const style = `
:root{--accent:#176555;--ink:#182f32;--wash:color-mix(in srgb,var(--accent) 8%,white)}
:where(*,*::before,*::after){box-sizing:border-box}
:where(html){background:radial-gradient(ellipse at 5% 0%,var(--wash),transparent 68%),#f7f6f1;min-height:100%}
:where(body){
  margin:auto;max-width:1380px;padding:clamp(18px,7svh,84px) clamp(16px,3vw,44px) 18px;
  font:clamp(17px,1.4vw,20px)/1.6 system-ui,"Microsoft YaHei",sans-serif;color:var(--ink);
  display:grid;grid-template-columns:minmax(0,1.7fr) minmax(330px,1fr);gap:clamp(16px,1.8vw,26px);
  overflow-wrap:anywhere
}
:where(body>*){grid-column:1/-1;min-width:0}
:where(body>header small){display:flex;gap:.75em;align-items:center;color:var(--accent);font-weight:700;letter-spacing:.08em}
:where(body>header small)::before{
  content:"";width:.86em;height:.86em;border-radius:70% 25% 70% 25%;
  background:currentColor;box-shadow:.34em .16em 0 #edb859
}
:where(h1,h2,h3,p){margin:0;text-wrap:pretty}
:where(h1){font-size:clamp(26px,2.85vw,42px);line-height:1.28;letter-spacing:-.025em;text-wrap:balance}
:where(header small+h1){margin-top:.18em}
:where(h2){font-size:clamp(21px,1.8vw,27px);line-height:1.4}
:where(body>main,body>aside){
  background:white;box-shadow:0 6px 24px #162e3910,0 1px 3px #162e390a;
  border:1px solid #142c3914;border-radius:24px;display:flex;flex-direction:column;gap:14px;
  padding:clamp(18px,2vw,30px)
}
:where(body>main){justify-content:center;padding:clamp(12px,1.35vw,20px)}
:where(body:has(>aside)>main){grid-column:1}
:where(body:has(>main)>aside){grid-column:2}
:where(body>aside){padding:clamp(22px,2.35vw,32px);gap:clamp(14px,1.3vw,20px)}
:where(body>aside>p){color:#405355}
:where(img,video,canvas,main>svg,input,select,textarea){max-width:100%}
:where(main>svg){height:auto}
:where(button,input,select,textarea){font:inherit;color:inherit;accent-color:var(--accent)}
:where(input[type=range]){width:100%;margin:0;min-height:36px}
:where(button,select,textarea,input:is([type=text],[type=number],:not([type]))){
  border:1px solid #cbd6d5;background:white;border-radius:12px;padding:.55em .85em;min-height:46px
}
:where(button){cursor:pointer;font-weight:650;line-height:1.4;color:var(--accent);touch-action:manipulation}
@media(hover:hover){:where(button:enabled:hover){background:var(--wash);border-color:var(--accent)}}
:where(button[aria-pressed=true]){border-color:var(--accent);background:var(--wash);box-shadow:inset 0 0 0 1px var(--accent)}
:where(button.primary){color:white;background:var(--accent);border-color:transparent;min-height:50px}
:where(button:active:enabled){filter:brightness(.92)}
:where(button:disabled){opacity:.55;cursor:default}
:where(:focus-visible){outline:3px solid #be6600;outline-offset:3px}
:where(aside>output){
  display:block;background:linear-gradient(110deg,var(--wash),transparent 155%);color:var(--ink);
  padding:.85em 1em;border-radius:4px 14px 14px 4px;border-inline-start:4px solid var(--accent);font-size:.95em
}
:where(aside>output :is(strong,b)){color:var(--accent)}
:where(aside>output:empty,[hidden]){display:none}
@media(max-height:800px) and (min-width:861px){
  :where(body){padding-block:clamp(16px,50svh - 330px,54px) 16px;gap:20px}
  :where(body>aside){padding:24px;gap:16px}
}
@media(max-height:680px) and (min-width:861px){
  :where(body){padding-block:12px;gap:12px}
  :where(h1){font-size:30px}
  :where(body>aside){padding:18px;gap:10px}
  :where(main>svg){max-height:calc(100svh - 150px)}
}
@media(max-width:860px){
  :where(body){grid-template-columns:100%;gap:14px;padding:18px 14px}
  :where(body:has(>main)>aside){grid-column:1;padding:18px}
  :where(body>main,body>aside){border-radius:19px}
  :where(body>main){padding:10px}
}
`

export function composeInquiry(source: string) {
  // Unwrap only a lone transport fence. A complete page still opts out of the layout.
  const block = replyCodeBlocks(source).next()
  if (!block.done && /^(?:html?)?$/i.test(block.value.language)
    && !source.slice(0, block.value.start).trim() && !source.slice(block.value.end).trim()) {
    source = block.value.source
  }
  if (htmlDocumentKind(source) === 'document') return source
  const title = escapeHtmlText(htmlPageTitle(source))
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${style}</style>
</head>
<body data-layout="inquiry">
${source}
</body>
</html>`
}
