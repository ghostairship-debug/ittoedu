import { describe, expect, it } from 'vitest'
import type { DocumentBlock } from '../../src/shared/document/content'
import { emptyDocumentResources } from '../../src/shared/document/resources'
import { alignFlowBlocks, parseFlowHtml, serializeFlowHtml, type FlowHtmlContext } from '../../src/shared/document/html'
import { parseDocumentMarkdown, serializeDocumentMarkdown, type MarkdownDocument } from '../../src/shared/document/markdown'
import { editMarkdownSource, sameMarkdownContent } from '../../src/shared/document/markdownSourceEdit'

const text = (value: string) => ({ inlines: [{ type: 'text' as const, text: value }] })
const htmlContext: FlowHtmlContext = { assets: {}, packageName: () => '' }
function readingGroup(): Extract<DocumentBlock, { type: 'course-instance' }> {
  return { type: 'course-instance', id: 'reading-group', blocks: [
    { type: 'heading', id: 'heading', level: 2, content: text('Original heading') },
    { type: 'paragraph', id: 'paragraph', content: text('Keep this paragraph') },
    { type: 'course-instance', id: 'photo' },
  ] }
}

describe('saved Markdown groups and HTML clipboard content are independent of the original application', () => {
  it('imports readable text from a pasted group and diagnoses references that cannot be resolved', () => {
    const html = '<guoling-instance path="outer"><h2>Heading</h2><p>Keep this paragraph</p><guoling-instance path="photo"></guoling-instance></guoling-instance>'
    const parsed = parseFlowHtml(html, { assets: {} })
    expect(parsed.blocks).toMatchObject([
      { type: 'heading', level: 2, content: text('Heading') },
      { type: 'paragraph', content: text('Keep this paragraph') },
    ])
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code: 'legacy-document-object' }))
    expect(() => serializeFlowHtml({ title: 'Document', blocks: [readingGroup()] }, htmlContext)).toThrow('没有独立 HTML 源文')
  })

  it('distinguishes an explicitly empty expanded group from an opaque reference in Markdown', () => {
    const values: DocumentBlock[] = [{ type: 'course-instance', id: 'empty', blocks: [] }, { type: 'course-instance', id: 'opaque' }]
    const source = serializeDocumentMarkdown({ content: { blocks: values }, resources: emptyDocumentResources() }, 'file')
    const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => crypto.randomUUID() })
    expect(parsed.status === 'valid' && parsed.document.content.blocks).toEqual(values)
  })

  it('preserves the rest of the Markdown source when editing one child inside an object fence', () => {
    const document: MarkdownDocument = { content: { blocks: [readingGroup(), { type: 'paragraph', id: 'neighbor', content: text('Do not change this neighbor') }] }, resources: emptyDocumentResources() }
    const source = serializeDocumentMarkdown(document, 'file')
    let sequence = 0
    const options = { target: 'file' as const, createId: () => `generated-${++sequence}` }
    const before = parseDocumentMarkdown(source, options)
    if (before.status !== 'valid') throw new Error('Expected valid reading-group source')
    const after = structuredClone(before.document)
    const group = after.content.blocks[0]
    if (group.type !== 'course-instance' || group.blocks?.[0].type !== 'heading') throw new Error('Expected expanded heading')
    group.blocks[0].content = text('Changed heading')
    expect(sameMarkdownContent(before.document, after)).toBe(false)
    const result = editMarkdownSource(source, before.document, after, before.sourceMap, options)
    expect(result.endsWith(source.slice(before.sourceMap.blocks[0].to))).toBe(true)
    const parsed = parseDocumentMarkdown(result, options)
    expect(parsed.status).toBe('valid')
    if (parsed.status !== 'valid') throw new Error('Expected valid changed source')
    expect(parsed.document).toEqual(after)
  })

  it('keeps a changed formal instance reference even when the title and rendered content match', () => {
    const previous: DocumentBlock = { type: 'course-instance', id: 'photo-a', title: 'Photo' }
    const next: DocumentBlock = { type: 'course-instance', id: 'photo-b', title: 'Photo' }
    expect(alignFlowBlocks([next], [previous], htmlContext).blocks).toEqual([next])
    const beforeDocument: MarkdownDocument = { content: { blocks: [previous] }, resources: emptyDocumentResources() }
    const afterDocument: MarkdownDocument = { ...beforeDocument, content: { blocks: [next] } }
    expect(sameMarkdownContent(beforeDocument, afterDocument)).toBe(false)
    const source = serializeDocumentMarkdown(beforeDocument, 'file')
    const options = { target: 'file' as const, createId: () => 'generated' }
    const before = parseDocumentMarkdown(source, options)
    if (before.status !== 'valid') throw new Error('Expected valid formal reference source')
    const result = editMarkdownSource(source, before.document, afterDocument, before.sourceMap, { ...options, previous: before })
    const parsed = parseDocumentMarkdown(result, { ...options, previous: before })
    if (parsed.status !== 'valid') throw new Error('Expected valid changed formal reference')
    expect(parsed.document.content.blocks).toEqual([next])
  })
})
