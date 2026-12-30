import { z } from 'zod'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { htmlPageTitle, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { boardStyle, choiceStyle } from './inquiryBoard'

const selection = '单题点选给每个按钮或图形写 data-feedback="本项讲解"，仅正确项加 data-correct="true"。判题、改选和重来已内置。'
const fields = z.object({
  title: z.string(), main: z.string(), aside: z.string(), css: z.string().optional(), script: z.string().optional(),
})
// Keep earlier submissions readable. New authors only supply lesson material.
const { $schema, ...schema } = z.toJSONSchema(fields.omit({ css: true }))

// A terminal author response, not another turn or a tool that can write files.
export const inquirySubmission = {
  tool: {
    name: 'fillInquiry', inputSchema: schema as ModelJsonObject,
    description: '交稿即完成。title 写课题，main 写图文，aside 写问题和操作，均由深绿黑板统一排版。用无样式 HTML，特殊互动可补 script。'
      + selection,
  } satisfies ModelToolDefinition,
  body(args: string) {
    const { title, main, aside, css, script } = fields.parse(JSON.parse(args))
    return '<header><h1>' + escapeHtmlText(title) + '</h1></header>\n<main>' + main + '</main>\n<aside>' + aside + '</aside>'
      + (css ? '\n<style>' + css + '</style>' : '') + (script ? '\n<script>' + script + '</script>' : '')
  },
}

export function inquiryManuscript(project?: boolean) {
  return (project ? '入口交 <header>课题</header><main>画面</main><aside>任务</aside> 及必要脚本。' + selection
    : '用 fillInquiry 交正文。') + '软件组装手绘黑板。指定设计或不适配时可直接交完整网页。'
}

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
<style>${boardStyle}${choices ? choiceStyle : ''}</style>
</head>
<body data-layout="inquiry">
${source}${choices ? choiceControl : ''}
</body>
</html>`
}
