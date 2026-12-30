import { z } from 'zod'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { htmlPageTitle, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'

const selection = '单题点选给每个按钮或图形写 data-feedback="本项讲解"，仅正确项加 data-correct="true"。判题、改选和重来已内置。'
const fields = z.object({
  title: z.string(), main: z.string(), aside: z.string(), css: z.string().optional(), script: z.string().optional(),
})
const { $schema, ...schema } = z.toJSONSchema(fields)

// A terminal author response, not another turn or a tool that can write files.
export const inquirySubmission = {
  tool: {
    name: 'fillInquiry', inputSchema: schema as ModelJsonObject,
    description: '交同屏探究正文，即完成创作。title 写课题，main 和 aside 分别写画面和任务的 HTML 内容。'
      + selection + '可补专属样式与其他互动脚本。',
  } satisfies ModelToolDefinition,
  body(args: string) {
    const { title, main, aside, css, script } = fields.parse(JSON.parse(args))
    return '<header><h1>' + escapeHtmlText(title) + '</h1></header>\n<main>' + main + '</main>\n<aside>' + aside + '</aside>'
      + (css ? '\n<style>' + css + '</style>' : '') + (script ? '\n<script>' + script + '</script>' : '')
  },
}

export function inquiryManuscript(project?: boolean) {
  return (project ? '入口交 <header>课题</header><main>画面</main><aside>任务</aside> 及专属样式和脚本。' + selection
    : '用 fillInquiry 交正文，软件组装独立网页。') + '指定设计或不适配时可直接交完整网页。'
}

// Use low specificity so a lesson can restyle any part without knowing the template.
const style = `
:root{--accent:#176555;--ink:#182f32;--wash:color-mix(in srgb,var(--accent) 8%,white)}
:where(*,*::before,*::after){box-sizing:border-box}
:where(html){background:radial-gradient(ellipse at 5% 0%,var(--wash),transparent 68%),#f7f6f1;min-height:100%}
:where(body){
  margin:auto;max-width:clamp(960px,174svh + 16px,1380px);padding:clamp(16px,5svh,56px) clamp(16px,3vw,44px) 18px;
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
:where(body>header>h1:only-child)::before{
  content:"";display:inline-block;width:.65em;height:.65em;vertical-align:.04em;margin-right:.5em;
  border-radius:70% 25% 70% 25%;background:var(--accent);box-shadow:.2em .1em 0 #edb859
}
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
:where(body>aside>h2:first-child){text-wrap:balance}
:where(body>aside>h2:first-child)::before{content:"";display:block;width:1.4em;height:5px;border-radius:6px;background:var(--accent);margin-bottom:.55em}
:where(body>aside>p){color:#405355}
:where(img,video,canvas,main>svg,input,select,textarea){max-width:100%}
:where(main>svg){display:block;width:100%;height:auto;align-self:center}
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
:where(aside>output:empty),[hidden]{display:none}
@media(max-height:800px) and (min-width:861px){
  :where(body){padding-block:16px;gap:14px 20px}
  :where(body>aside){padding:22px;gap:14px}
  :where(body>header:has(>small+h1)){display:flex;align-items:center;gap:8px 24px;flex-wrap:wrap}
  :where(body>header small+h1){margin:0}
  :where(main>svg){max-height:calc(100svh - 142px)}
}
@media(max-height:680px) and (min-width:861px){
  :where(body){padding-block:12px;gap:12px}
  :where(h1){font-size:30px}
  :where(body>aside){padding:18px;gap:10px}
  :where(main>svg){max-height:calc(100svh - 150px)}
}
@media(max-width:860px){
  :where(body){max-width:680px;grid-template-columns:100%;gap:10px;padding:10px 12px;line-height:1.5}
  :where(body>header:has(>small+h1)){display:flex;align-items:center;gap:3px 16px;flex-wrap:wrap}
  :where(body>header small){font-size:13px;letter-spacing:.04em}
  :where(body>header small+h1){margin:0}
  :where(body:has(>main)>aside){grid-column:1;padding:14px;gap:10px}
  :where(body>main,body>aside){border-radius:19px}
  :where(body>main){padding:10px;gap:8px}
  :where(body>aside>h2:first-child)::before{display:none}
  :where(main>svg){max-height:50svh}
}
`

// Optional one-question interaction. The selected object is the sole source of its
// explanation. No generated answer key, position mapping or external runtime.
const choiceStyle = `
:where([data-feedback]){cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
:where(aside>button[data-feedback]){text-align:start;padding:.7em 1em}
:where([data-feedback]):focus-visible{outline:3px solid #2364c5;outline-offset:4px}
[data-feedback][aria-pressed=true]{
  outline:3px solid var(--result);outline-offset:2px;box-shadow:0 0 0 6px #fff
}
:where([data-verdict=right]){--result:#086650;--tint:#e5f6ee}
:where([data-verdict=wrong]){--result:#9f3e17;--tint:#fff0e5}
:where(button[data-feedback])[aria-pressed=true]{color:var(--result);background:var(--tint)}
@media(min-width:861px){
  :where(body>main:has([data-feedback])){align-self:start}
  :where(body>aside:has(>[data-inquiry-review])){
    background:linear-gradient(160deg,#fff 58%,var(--wash));padding:clamp(22px,2.45vw,36px)
  }
  :where(body>aside:has(>[data-inquiry-review])>h2:first-child){font-size:clamp(23px,2vw,30px)}
}
[data-inquiry-review]:not([hidden]){
  display:grid;grid-template-columns:1fr auto;align-items:center;gap:4px 10px;
  padding:.7em .9em;border-radius:16px;color:var(--result);background:var(--tint);line-height:1.5
}
[data-inquiry-review] output{display:grid;gap:.2em;min-width:0}
[data-inquiry-review] span{color:var(--ink)}
[data-inquiry-review] button{padding:.4em .6em;color:inherit;font-size:.9em}
@media(max-width:860px){
  [data-inquiry-review]:not([hidden]){
    position:sticky;bottom:max(8px,env(safe-area-inset-bottom));z-index:2;max-height:36svh;overflow:auto;
    box-shadow:0 5px 22px #14333829;border:1px solid color-mix(in srgb,var(--result) 25%,white)
  }
}
`

const choiceControl = `
<div data-inquiry-review hidden>
  <output aria-live="polite" aria-atomic="true"><strong></strong><span></span></output>
  <button type="button">重来</button>
</div>
<script>
(() => {
  const review = document.querySelector('[data-inquiry-review]')
  const choices = document.querySelectorAll('[data-feedback]')
  const panel = document.querySelector('body > aside')
  const verdict = review.querySelector('strong')
  const explanation = review.querySelector('span')
  // A long vertical scene can put the task panel a full screen below the choice.
  const compact = matchMedia('(max-width:860px)')
  function placeReview() {
    (compact.matches || !panel ? document.body : panel).append(review)
  }
  placeReview()
  compact.addEventListener('change', placeReview)
  let selected
  function select(item) {
    if (selected) {
      selected.setAttribute('aria-pressed', 'false')
      delete selected.dataset.verdict
    }
    selected = item
    review.hidden = !item
    if (!item) {
      delete review.dataset.verdict
      verdict.textContent = explanation.textContent = ''
      return
    }
    item.setAttribute('aria-pressed', 'true')
    const right = item.dataset.correct === 'true' || item.dataset.correct === ''
    item.dataset.verdict = review.dataset.verdict = right ? 'right' : 'wrong'
    verdict.textContent = right ? '✓  答对了' : '×  再试一次'
    explanation.textContent = item.dataset.feedback
    review.scrollTop = 0
    if (compact.matches) {
      // Keep the whole set available for another try if it fits above the explanation.
      const limit = review.getBoundingClientRect().top - 10
      const boxes = Array.from(choices, choice => choice.getBoundingClientRect())
      const top = Math.min(...boxes.map(box => box.top))
      const bottom = Math.max(...boxes.map(box => box.bottom))
      const target = bottom - top <= limit - 10 ? { top, bottom } : item.getBoundingClientRect()
      if (target.bottom > limit) window.scrollBy(0, target.bottom - limit)
      else if (target.top < 10) window.scrollBy(0, target.top - 10)
    } else review.scrollIntoView({block:'nearest'})
  }
  for (const item of choices) {
    item.setAttribute('aria-pressed', 'false')
    if (!item.matches('button')) {
      item.setAttribute('role', 'button')
      item.setAttribute('tabindex', '0')
      item.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        select(item)
      })
    }
    item.addEventListener('click', event => {
      event.preventDefault()
      select(item)
    })
  }
  review.querySelector('button').onclick = () => {
    const previous = selected
    select(null)
    previous.focus()
    if (compact.matches) window.scrollTo(0, 0)
  }
})()
</script>`

export function composeInquiry(source: string) {
  // Unwrap only a lone transport fence. A complete page still opts out of the layout.
  const block = replyCodeBlocks(source).next()
  if (!block.done && /^(?:html?)?$/i.test(block.value.language)
    && !source.slice(0, block.value.start).trim() && !source.slice(block.value.end).trim()) {
    source = block.value.source
  }
  if (htmlDocumentKind(source) === 'document') return source
  const { tokens } = scanHtmlSource(source)
  const title = escapeHtmlText(htmlPageTitle(source, tokens))
  const choices = tokens.some(t => t.kind === 'start-tag' && t.attributes?.some(a => a.name === 'data-feedback')
    && t.attributes.some(a => a.name === 'data-correct'))
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${style}${choices ? choiceStyle : ''}</style>
</head>
<body data-layout="inquiry">
${source}${choices ? choiceControl : ''}
</body>
</html>`
}
