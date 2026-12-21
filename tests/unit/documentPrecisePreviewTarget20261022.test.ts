import { describe, expect, it } from 'vitest'
import { layoutPreviewRanges } from '../../src/renderer/document/editPreviewWidgets'
import { toEditorDocument } from '../../src/renderer/document/documentAdapter'
import { parseDocumentMarkdown } from '../../src/shared/document/markdown'
import type { EditTarget } from '../../src/shared/workbench/editSession'

const source = 'Current paragraph'
function ranges(target: EditTarget) {
  const parsed = parseDocumentMarkdown(source, { target: 'file', createId: () => 'paragraph' })
  if (parsed.status !== 'valid') throw new Error('Markdown fixture')
  return layoutPreviewRanges(toEditorDocument(parsed.document.content), { editId: 'result', target, value: '', cancel() {} }, parsed.sourceMap)
}

describe('precise field targets never widen to their parent block', () => {
  it('leaves HTML fields and unmapped source addresses unprojected', () => {
    const field: EditTarget = { kind: 'html-author-field', field: 'text', authorKey: 'paragraph', source: { from: 2, to: 5 },
      record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: 'rre' }, overrides: {} } }
    expect(ranges(field)).toEqual([])
    expect(ranges({ kind: 'markdown-range', from: 20, to: 21 })).toEqual([])
  })

  it('retains proven document ranges and explicit whole-paragraph selection', () => {
    const target = { kind: 'markdown-range' as const, from: 2, to: 5 }
    expect(ranges(target)).toMatchObject([{ from: 3, to: 6 }])
    expect(ranges({ kind: 'text-selection', fragments: [{ target }] })).toMatchObject([{ from: 3, to: 6 }])
    expect(ranges({ kind: 'markdown-range', from: 0, to: source.length })).toMatchObject([{ from: 1, to: source.length + 1 }])
  })
})
