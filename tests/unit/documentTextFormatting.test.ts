import { expect, it } from 'vitest'
import { formatMarkdownSource, formatTextContent } from '../../src/core/tools/textFormatting'
import type { FlowTextContent } from '../../src/shared/document/content'
import { parseDocumentMarkdown } from '../../src/shared/document/markdown'

it('applies a text style to the selected Unicode and formula atoms while keeping the original IDs and links', () => {
  const content: FlowTextContent = { inlines: [
    { type: 'text', text: 'A😀', style: { italic: true }, link: { href: 'https://example.org' } },
    { type: 'math', formulaId: 'formula', latex: 'x', accessibleText: 'x' },
    { type: 'text', text: 'B' },
  ] }
  const style = { bold: true, color: '#123456' }
  const next = formatTextContent(content, 1, 3, style)
  expect(next.inlines).toEqual([
    { ...content.inlines[0], text: 'A' },
    { ...content.inlines[0], text: '😀', style: { italic: true, ...style } },
    { ...content.inlines[1], style: { color: '#123456' } },
    content.inlines[2],
  ])
  expect(content.inlines).toHaveLength(3)
  expect(() => formatTextContent(content, 0, 5, style)).toThrow('超出正文')
})

it('formats a Markdown range and returns source offsets for the surviving selection without touching its neighbours', () => {
  const { source, selectedRanges } = formatMarkdownSource('a word here\n\nKeep **this**\n', [{ from: 2, to: 6 }], { bold: true })
  expect(source).toBe('a **word** here\n\nKeep **this**\n')
  expect(selectedRanges.map(range => source.slice(range.from, range.to))).toEqual(['word'])
  const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => crypto.randomUUID() })
  expect(parsed.status === 'valid' && parsed.document.content.blocks[0]).toMatchObject({
    type: 'paragraph', content: { inlines: [{ text: 'a ' }, { text: 'word', style: { bold: true } }, { text: ' here' }] },
  })
})

it('keeps non-contiguous source markers out of a follow-up selection across mixed styles', () => {
  const text = 'one **two** three'
  const { source, selectedRanges } = formatMarkdownSource(text, [{ from: 0, to: text.length }], { color: '#123456' })
  expect(selectedRanges.map(range => source.slice(range.from, range.to)).join('')).toBe('one two three')
})
