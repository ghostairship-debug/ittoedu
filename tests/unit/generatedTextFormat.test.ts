// @vitest-environment node
import { JSDOM } from 'jsdom'
import { createElement } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, onTestFinished } from 'vitest'
import { generatedFormatField } from '../../src/shared/html/generatedTextFormat'
import { createHtmlProjection } from '../../src/shared/html/htmlFrameAuthoring'
import { liveLiteral } from '../../src/shared/html/liveLiteral'

const target = { selector: '.title', tag: 'p', text: '星🌏月', index: 0, isolated: true,
  display: 'block', translate: 'none', rotate: 'none', scale: 'none', movable: true, rotatable: true }
function render(source: string) {
  const page = new JSDOM(source, { runScripts: 'dangerously',
    beforeParse: window => { Object.assign(window, { view: { jsx, jsxs, createElement }, render: renderToStaticMarkup }) } })
  onTestFinished(() => page.window.close())
  return page.window.document.querySelector('.title')!
}
it.each(['(0,view.jsx)("p",{className:"title",children:"星🌏月"})',
  'view.createElement("p",{className:"title"},"星🌏月")'])('直接文字子项复用原有工厂并能再次改字 %s', expression => {
  const source = '<main></main><script>document.querySelector("main").innerHTML = render(' + expression + ')</script>'
  const field = generatedFormatField(source, target)!
  expect(field.range(1, 2, { color: 'red' })).toBeUndefined()
  const result = field.range(1, 3, { 'font-weight': '700', color: 'red', 'font-size': '32px' })!
  const box = render(result.source), span = box.querySelector('span')!
  expect(box.textContent).toBe(target.text)
  expect(span.textContent).toBe('🌏')
  expect(span.style.fontSize).toBe('32px')
  expect(span.style.color).toBe('red')
  const edit = liveLiteral(result.source, { text: '🌏', tag: 'span', selector: '.title > span' })!
  expect(render(edit.replace('海')).textContent).toBe('星海月')
})

it('生成的文字位于第二行时保留前文、行内元素与换行，撤销只合并刚拆开的文字', () => {
  const source = '<main></main><script>document.querySelector("main").innerHTML = "<p class=title>前文<br>星🌏月<a>读</a></p>"</script>'
  const field = generatedFormatField(source, { ...target, index: 1, isolated: false })!
  const { format } = field.range(1, 3, { color: 'red' })!
  const box = render(source), before = box.innerHTML, link = box.lastChild
  const projection = createHtmlProjection(box.ownerDocument)
  expect(projection.applyFormat(format)?.nodeValue).toBe('🌏')
  expect(box.querySelector('span')?.textContent).toBe('🌏')
  expect(projection.applyFormat({ ...format, reverse: true })?.nodeValue).toBe('星🌏月')
  expect(box.innerHTML).toBe(before)
  expect(box.lastChild).toBe(link)
})

it('不会把样式标签写进数据、计分器或循环复用文字', () => {
  for (const script of [
    'const data={name:"星🌏月"};view.jsx("p",{className:"title",children:data.name})',
    'document.querySelector(".title").textContent = "星🌏月"',
    'document.querySelector("main").innerHTML = [1,2].map(i=>\x60<p class=title>星🌏月</p>\x60).join("")',
  ]) expect(generatedFormatField('<main></main><script>'+script+'</script>', target)).toBeUndefined()
})
