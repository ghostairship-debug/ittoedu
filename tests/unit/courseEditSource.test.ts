import { expect, it } from 'vitest'
import { courseEditSource } from '../../src/main/workbench/execution/courseEditSource'

const title = '<title>读数 🧪</title>'
const style = '<style id="lesson-style">.note { color: teal }</style>'
const header = '<header class="c-top"><strong>读数</strong></header>'
const archive = '<dialog class="r-archive"><table><tr><td>0.70</td></tr></table></dialog>'
const deck = "<main class='c-deck changed'>\r\n  手改 &amp; 保留原样\r\n</main>"
const script = '<script id="lesson-script">show(1)</script>'
const html = `${title}<style>.instrument { display:grid }</style>${style}
<body data-course="lab" data-bench>${header}<aside>仪表</aside>${archive}${deck}
<script>const fake = '<main class="c-deck">仪表脚本</main>'</script>${script}</body>`

it('quotes only the current lesson slots at their original UTF-16 offsets in source order', () => {
  const excerpts = courseEditSource(html)!
  const expected = [title, style, header, archive, deck, script].map(part => {
    const start = html.indexOf(part)
    return '[' + start + ',' + (start + part.length) + ')\n' + part
  })
  expect(excerpts.slice(excerpts.indexOf('['))).toBe(expected.join('\n'))
})

it('leaves other pages and oversized manuscripts to the existing reader', () => {
  expect(courseEditSource(html.replace('data-bench', 'data-other="data-bench"'))).toBeUndefined()
  expect(courseEditSource(html.replace(archive, ''))).toBeUndefined()
  expect(courseEditSource(html.replace('手改', '大'.repeat(25_000)))).toBeUndefined()
})
