import { describe, expect, it } from 'vitest'
import { DOMSerializer } from 'prosemirror-model'
import { changeFlowTableStructure } from '../../src/core/tools/flowTableContentOperations'
import { fromEditorDocument, toEditorDocument } from '../../src/renderer/document/documentAdapter'
import { parseDocumentMarkdown, serializeDocumentMarkdown, type MarkdownOptions } from '../../src/shared/document/markdown'
import { bindMarkdownIdentities } from '../../src/shared/document/markdownIdentity'
import { prepareMarkdownEdit, sameMarkdownContent } from '../../src/shared/document/markdownSourceEdit'

const source = ['- 观察', '- 汇总', '', '| 班级 | 记录人 | 数量 | 备注 |', '| :---- | :---: | ----: | --- |', '| 一班 | 小禾 | 1 | 晴 |', ''].join('\r\n')
const options: MarkdownOptions = { target: 'file', createId: () => crypto.randomUUID(), preferStandardFormatting: true }
function parse(markdown: string, previous?: MarkdownOptions['previous']) {
  const parsed = parseDocumentMarkdown(markdown, { ...options, previous })
  if (parsed.status !== 'valid') throw new Error(JSON.stringify(parsed.diagnostics))
  return parsed
}

describe('Markdown table column alignment', () => {
  it('renders header and body alignment, preserving the original delimiters around a cell edit', () => {
    const before = parse(source)
    const node = toEditorDocument(before.document.content)
    const dom = DOMSerializer.fromSchema(node.type.schema).serializeFragment(node.content)
    for (const selector of ['th', 'td']) {
      expect(Array.from(dom.querySelectorAll<HTMLElement>(selector), cell => cell.style.textAlign)).toEqual(['left', 'center', 'right', ''])
    }
    const after = { ...before.document, content: fromEditorDocument(node) }
    const table = after.content.blocks[1]
    if (table.type !== 'table') throw new Error('Expected a table')
    table.rows[0].cells[table.columns[2].id] = { inlines: [{ type: 'text', text: '15' }] }
    const edited = prepareMarkdownEdit(source, before.document, after, before.sourceMap, { ...options, previous: before })
    expect(edited.source).toBe(source.replace('| 1 |', '| 15 |'))
    expect(edited.parsed?.document.content).toEqual(after.content)
  })

  it('keeps column alignment and identities through source changes, insertion and serialization', () => {
    const before = parse(source)
    const changed = parse(source.replace('----:', ':----:'), before)
    expect(sameMarkdownContent(before.document, changed.document)).toBe(false)
    expect(changed.sourceMap.blocks[1].table).toEqual(before.sourceMap.blocks[1].table)
    const table = changed.document.content.blocks[1]
    if (table.type !== 'table') throw new Error('Expected a table')
    const wider = changeFlowTableStructure(table, { kind: 'insert-column', beforeId: table.columns[2].id })
    const after = { ...changed.document, content: { blocks: [changed.document.content.blocks[0], wider] } }
    const edit = prepareMarkdownEdit(changed.source, changed.document, after, changed.sourceMap, { ...options, previous: changed })
    expect(edit.source).toContain('| :--- | :---: | --- | :---: | --- |')
    if (!edit.matches || !edit.parsed) throw new Error('Expected matching table projection')
    bindMarkdownIdentities(edit.parsed, after)
    expect(edit.parsed.sourceMap.blocks[1].table?.columns).toEqual(wider.columns.map(column => column.id))
    expect(edit.parsed.document.content).toEqual(after.content)
    expect(parse(serializeDocumentMarkdown(before.document, 'file')).document.content).toEqual(before.document.content)
  })
})
