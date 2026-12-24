// @vitest-environment node
import { JSDOM } from 'jsdom'
import { adapter } from 'parse5-htmlparser2-tree-adapter'
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import { expect, it, onTestFinished } from 'vitest'
import { parseHtmlSourceDocument, parseHtmlSourceWithAdapter } from '../../src/shared/html/htmlSourceParser'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { hasLargeScript, scripts, syntax } from '../../src/shared/html/programRouteSyntax'
import { dispatchRoutes } from '../../src/shared/html/programRouteDispatch'
import { observeInlineText, observedTextField, observedTextSetup } from '../../src/shared/html/observedText'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

it('tracks a small first write beside an untouched bundle, even on a page full of data', () => {
  const payload = 'a'.repeat(300000)
  const data = '<script type="application/json">"' + payload + '"</script>'
  const small = '<script>const row={name:"Title"}; document.querySelector("b").textContent=row.name</script>'
  const bundle = '<script>' + 'void 0;'.repeat(30000) + 'document.querySelector("em").textContent="Title"</script>'
  const source = '<b></b><em></em>' + data + bundle + small
  expect(hasLargeScript(data + small)).toBe(false)
  expect(hasLargeScript(source)).toBe(true)
  const preview = observeInlineText(source)
  expect(preview.includes(bundle)).toBe(true)
  const window = open('<script>' + observedTextSetup + '</script>' + preview)
  const hit = window.__guolingText.lookup(window.document.querySelector('b')!.firstChild)
  const edited = observedTextField(source, hit, 'Title')!.replace('Correct')
  const result = open(edited)
  expect(result.document.querySelector('em')!.textContent).toBe('Title')
  expect(result.document.querySelector('b')!.textContent).toBe('Correct')
  expect(edited.includes('__guolingText')).toBe(false)
})

it('keeps writer ordinals and original offsets across large data literals and preview markers', () => {
  const first = 'document.querySelector("b").textContent="same";document.querySelector("main").innerHTML="<p>Other</p>"'
  const source = '<b></b><main></main><em></em><script>const img="data:image/png;base64,' +
    'A'.repeat(300000) + '";' + first + '</script>' +
    '<script>document.querySelector("em").textContent="same"</script>'
  expect(hasLargeScript(source)).toBe(false)
  const preview = observeInlineText(markTextOrigins(source))
  const window = open('<script>' + observedTextSetup + '</script>' + preview)
  const earlier = window.__guolingText.lookup(window.document.querySelector('b')!.firstChild)
  expect(observedTextField(source, earlier, 'same')?.from).toBe(source.indexOf('"same"'))
  const hit = window.__guolingText.lookup(window.document.querySelector('em')!.firstChild)
  const edited = open(observedTextField(source, hit, 'same')!.replace('changed'))
  expect(edited.document.querySelector('b')!.textContent).toBe('same')
  expect(edited.document.querySelector('em')!.textContent).toBe('changed')
})

it('keeps a Blob serializer pristine and evaluates a bridge-free expression exactly once', () => {
  const serializer = '<script>function run(e){e.textContent="Go"}; new Blob([run.toString()])</script>'
  expect(observeInlineText(serializer)).toBe(serializer)
  const source = `<script>
    let calls = 0, reads = 0
    const row={name:"ok"}, target={}
    function set(value) { target.innerText = value; return target }
    function render() {
      target.caption = 'prior'
      set(row.name).detail = 'next'
      const x = [target][calls++].textContent = [{name:undefined}][reads++].name
      return [calls, reads, x === undefined, target.innerText, target.detail].join(',')
    }
    window.result = render()
  </script>`
  const preview = observeInlineText(source)
  expect(preview).toContain('__guolingText.write')
  expect(open(preview).result).toBe('1,1,true,ok,next')
  expect(open('<script>' + observedTextSetup + '</script>' + preview).result).toBe('1,1,true,ok,next')
})

it('does not resolve a renderer graph for an ordinary indexed value', () => {
  const ast = syntax(scripts('<script>const a=1,b=2; use([a,b][index])</script>').inputs)
  expect(dispatchRoutes({ ...ast, ref() { throw new Error('no invocation to resolve') } })).toEqual([])
})

it('retains text, templates, attributes and both adapter indices after embedded media', () => {
  const data = 'A'.repeat(132000)
  const source = '<!doctype html><html><head><style>p{background:url(data:,' + data + ')}</style>' +
    '<script type="application/json">\r\n"' + data + '"\r\n</script></head><body><template><b>文</b></template>' +
    '<p id="chosen" title="&amp;">Hello</p></body></html>'
  const direct = parse(source, { sourceCodeLocationInfo: true })
  const fast = parseHtmlSourceDocument(source)
  expect(serialize(fast) === serialize(direct)).toBe(true)
  const locations = (node: DefaultTreeAdapterTypes.Node): unknown[] => [
    node.sourceCodeLocation,
    ...('childNodes' in node ? node.childNodes.flatMap(locations) : []),
    ...('content' in node ? node.content.childNodes.flatMap(locations) : []),
  ]
  expect(locations(fast)).toEqual(locations(direct))
  const doc = parseHtmlSourceWithAdapter(source, adapter)
  const html = doc.children.find(n => adapter.isElementNode(n))!
  const body = html.children.find(n => adapter.isElementNode(n) && n.name === 'body')!
  if (!adapter.isElementNode(body)) throw new Error('missing body')
  const paragraph = body.children.at(-1)!
  expect(source.slice(paragraph.startIndex!, paragraph.endIndex!)).toBe('<p id="chosen" title="&amp;">Hello</p>')
})

it.each([0, 132000])('带 BOM 的 HTML 保留 head、正文及原文件字符位置（内联长度 %i）', size => {
  const heading = '<h2>新标题</h2>'
  const source = '\uFEFF<!doctype html><html><head><meta charset="utf-8"><style>p{background:url(data:,' +
    'B'.repeat(size) + ')}</style></head><body>' + heading + '</body></html>'
  const doc = parseHtmlSourceWithAdapter(source, adapter)
  const html = doc.children.find(n => adapter.isElementNode(n))!
  const body = html.children.find(n => adapter.isElementNode(n) && n.name === 'body')!
  if (!adapter.isElementNode(body)) throw new Error('missing body')
  expect(body.children).toHaveLength(1)
  const h = body.children[0]
  expect(source.slice(h.startIndex!, h.endIndex!)).toBe(heading)
  expect(serialize(parseHtmlSourceDocument(source))).toContain('<body>' + heading + '</body>')
})
