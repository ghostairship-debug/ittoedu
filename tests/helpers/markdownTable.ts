import { documentBlockSchema, type DocumentTable } from '../../src/shared/document/content'
import { parseFlowHtml } from '../../src/shared/document/html'
import { parseDocumentMarkdown, serializeDocumentMarkdown } from '../../src/shared/document/markdown'
import { emptyDocumentResources } from '../../src/shared/document/resources'

export function htmlTable(rows: string): DocumentTable {
  const parsed = parseFlowHtml('<table>' + rows + '</table>', { assets: {}, preserveMissingTableHeader: true })
  const table = documentBlockSchema.parse(parsed.blocks[0])
  if (table.type !== 'table') throw new Error('Expected table')
  return table
}

export const tableSource = (table: DocumentTable) => serializeDocumentMarkdown({
  content: { blocks: [table] }, resources: emptyDocumentResources(),
}, 'file')

export function readTable(source: string): DocumentTable {
  const result = parseDocumentMarkdown(source, { createId: () => crypto.randomUUID(), target: 'file' })
  if (result.status !== 'valid') throw new Error(JSON.stringify(result.diagnostics))
  const [table] = result.document.content.blocks
  if (table?.type !== 'table') throw new Error('Expected table')
  return table
}
