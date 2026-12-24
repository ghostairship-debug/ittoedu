// @vitest-environment node
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import { adapter } from 'parse5-htmlparser2-tree-adapter'
import { expect, it } from 'vitest'
import { parseHtmlSourceDocument, parseHtmlSourceWithAdapter, readHtmlSourceDocument } from '../../src/shared/html/htmlSourceParser'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'

it('restores media, attributes and UTF-16 offsets across raw scripts, images and videos', () => {
  const data = 'B0/+'.repeat(40_000)
  const poster = 'data:image/png;base64,' + data
  const movie = 'data:video/mp4;base64,' + data + 'YQ=='
  const html = '<main>🎞<video poster="' + poster + '" title="画面" src=\'' + movie + '\'></video>' +
    '<script>"' + data + '"</script>\r\n<img src="' + poster + '" id="photo"><b>校对</b></main>'
  const actual = parseHtmlSourceDocument(html)
  const reference = parse(html, { sourceCodeLocationInfo: true })
  const locations = (node: DefaultTreeAdapterTypes.Node): unknown[] => [node.sourceCodeLocation,
    ...('childNodes' in node ? node.childNodes.flatMap(locations) : [])]
  expect(serialize(actual) === serialize(reference)).toBe(true)
  expect(locations(actual)).toEqual(locations(reference))
  const doc = parseHtmlSourceWithAdapter(html, adapter)
  const root = doc.children.find(n => adapter.isElementNode(n))!
  const body = root.children.find(n => adapter.isElementNode(n) && n.name === 'body')!
  if (!adapter.isElementNode(body)) throw new Error('missing body')
  const main = body.children.find(n => adapter.isElementNode(n))!
  const video = main.children.find(n => adapter.isElementNode(n))!
  expect(video.attribs.poster === poster && video.attribs.src === movie).toBe(true)
  const last = main.children.at(-1)!
  expect(html.slice(last.startIndex!, last.endIndex!)).toBe('<b>校对</b>')
})

it('keeps both sides of a live edit readable without mixing offsets or exposing panel mutations', () => {
  const script = '<script>' + '  const value = left + right;\r\n'.repeat(4500) + '</script>'
  const source = script + '<p>提示</p><p>另一处</p>'
  const next = source.replace('提示', '新的提示')
  const first = readHtmlSourceDocument(source)
  const second = readHtmlSourceDocument(next)
  expect(readHtmlSourceDocument(source)).toBe(first)
  expect(readHtmlSourceDocument(next)).toBe(second)
  expect(serialize(first) === serialize(parse(source))).toBe(true)

  // A private parse and a panel model are both caller-owned.
  parseHtmlSourceDocument(source).childNodes.length = 0
  inspectHtmlSource(source).roots[0].children.length = 0
  for (const text of [source, next, source]) {
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(text).roots)
    const span = nodes.find(node => node.value === '另一处')!.address!
    expect(span.from).toBe(text.indexOf('另一处'))
    expect(text.slice(span.from, span.to)).toBe('另一处')
  }
})
