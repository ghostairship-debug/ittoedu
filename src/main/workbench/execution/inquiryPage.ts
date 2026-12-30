import { z } from 'zod'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { htmlDocumentKind } from '../../../shared/html/documentKind'
import { htmlPageTitle, replyCodeBlocks } from '../../../shared/html/htmlReplyCandidates'
import { escapeHtmlAttribute, escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { boardStyle, choiceStyle } from './inquiryBoard'

const selection = '单题点选给每个按钮或图形写 data-feedback="本项讲解"，仅正确项加 data-correct="true"。判题、改选和重来已内置。'
const fields = z.object({
  title: z.string(), main: z.string(), aside: z.string(),
  choices: z.array(z.object({ html: z.string(), correct: z.boolean(), feedback: z.string() })).optional(),
  css: z.string().optional(), script: z.string().optional(),
})
// Keep earlier submissions readable. New authors only supply lesson material.
const { $schema, ...schema } = z.toJSONSchema(fields.omit({ css: true }).partial()
  .extend({ fullPage: z.string().optional().describe('仅不适配时交完整 HTML，省略其他字段') }))

// A terminal author response, not another turn or a tool that can write files.
export const inquirySubmission = {
  tool: {
    name: 'fillInquiry', inputSchema: schema as ModelJsonObject,
    description: '交稿即完成。title 课题，main 图文，aside 问题。用无样式 HTML。单题点选交 choices，html 只写选项文字或图。深绿黑板自动排版、编号、讲评和重来。特殊互动可补 script。',
  } satisfies ModelToolDefinition,
  body(args: string) {
    const input = JSON.parse(args)
    if (typeof input?.fullPage === 'string' && htmlDocumentKind(input.fullPage) === 'document') return input.fullPage
    const { title, main, aside, choices, css, script } = fields.parse(input)
    const options = choices?.map(({ html, feedback, correct }) =>
      '<button type="button" data-feedback="' + escapeHtmlAttribute(feedback, '"')
        + '" data-correct="' + correct + '">' + html + '</button>').join('\n') ?? ''
    // The pictures themselves are the activity. Text answers accompany the question.
    const inScene = !main.trim() || /<(?:img|svg)\b/i.test(options)
    return '<header><h1>' + escapeHtmlText(title) + '</h1></header>'
      + '\n<main>' + main + (inScene ? options : '') + '</main>'
      + '\n<aside>' + aside + (inScene ? '' : options) + '</aside>'
      + (css ? '\n<style>' + css + '</style>' : '') + (script ? '\n<script>' + script + '</script>' : '')
  },
}

export function inquiryManuscript(project?: boolean) {
  return project ? '软件组装手绘黑板，入口交 <header>课题</header><main>画面</main><aside>任务</aside> 及必要脚本。' + selection
    : '用 fillInquiry 交教学内容，软件负责黑板设计和交付。'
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
  const isAnswer = item => item.dataset.correct === 'true' || item.dataset.correct === ''
  const graded = Array.from(choices).some(isAnswer)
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
    const right = isAnswer(item)
    item.dataset.verdict = review.dataset.verdict = !graded ? 'note' : right ? 'right' : 'wrong'
    verdict.textContent = !graded ? '讲解' : right ? '✓  答对了' : '×  再试一次'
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
  const title = htmlPageTitle(source, tokens)
  const choices = tokens.some(t => t.kind === 'start-tag' && t.attributes?.some(a => a.name === 'data-feedback'))
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtmlText(title)}</title>
<style>:root{--title-length:${Math.max(1, Array.from(title).length)}}${boardStyle}${choices ? choiceStyle : ''}</style>
</head>
<body data-layout="inquiry">
${source}${choices ? choiceControl : ''}
</body>
</html>`
}
