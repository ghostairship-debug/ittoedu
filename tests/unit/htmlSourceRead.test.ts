// @vitest-environment node
import { parse, serialize } from 'parse5'
import { expect, it } from 'vitest'
import { parseHtmlSourceDocument, readHtmlSourceDocument } from '../../src/shared/html/htmlSourceParser'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'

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
