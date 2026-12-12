// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { importFlowDocument } from '../../src/main/workbench/office/flowDocumentImport'
import { importWordDraft } from '../../src/main/workbench/office/importWordDraft'
import { NS } from '../../src/main/workbench/office/officePackage'
import { buildComponentDocx } from '../../src/renderer/export/componentPlatform/document'
import { planFlowImport } from '../../src/renderer/project/flowImportTransaction'
import { flowImportRequestSchema, type FlowImportResult } from '../../src/shared/workbench/flowImportDesktop'

function flow(imported: FlowImportResult) {
  const project = createBlankCourseProjectV10('空白')
  const { surfaceId, edits } = planFlowImport(project, imported)
  const updated = applyComponentOperation(project, captureComponentOperation(project, edits))
  return buildComponentDocx(updated, { surfaceId })
}

it('copies only a live Word draft to Flow without writing the original; round trips rich edits to an editable DOCX', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'word-flow-copy-'))
  try {
    const filename = path.join(directory, '原件.docx')
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '原件', heading: 'heading1' }, { type: 'paragraph', text: '访问链接' },
    ] })
    await fs.writeFile(filename, original.bytes)
    const host = new DocumentHostService(path.join(directory, 'data'))
    const office = new OfficeFileService(host), binding = await office.bindWorking(filename, true)
    const href = 'https://example.org/project?a=1&b=2'
    const human = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 0, text: '人改标题' },
      { type: 'textStyle', index: 1, from: 0, to: 4, style: { fontSize: 18, color: '336699', bold: true } },
      { type: 'hyperlink', index: 1, from: 0, to: 4, url: href },
    ] }, { actor: 'human' })
    const authorize = async (target: string) => { expect(target).toBe(filename); return filename }
    expect(flowImportRequestSchema.safeParse({ wordDraft: human.binding, sourceEntryId: 'another' }).success).toBe(false)
    await expect(importWordDraft(host, binding, authorize)).rejects.toThrow('草稿已更新')
    await expect(importWordDraft(host, human.binding, async () => { throw new Error('禁止访问') })).rejects.toThrow('禁止访问')
    const imported = await importWordDraft(host, human.binding, authorize)
    expect(imported.blocks[0]).toMatchObject({ type: 'heading', level: 1, content: { inlines: [{ text: '人改标题' }] } })
    expect(imported.blocks[1]).toMatchObject({ type: 'paragraph', content: { inlines: [{ text: '访问链接', style: { fontSize: 24, bold: true }, link: { href } }] } })
    const first = imported.blocks[0]
    if (first.type !== 'heading') throw new Error('Expected a heading')
    first.content.inlines = [{ type: 'text', text: 'Flow 续改标题' }]
    const exported = await flow(imported)
    const inspection = inspectOfficeContent(exported.bytes, 'docx')
    if (inspection.format !== 'docx') throw new Error('Expected Word')
    expect(inspection.paragraphs[1]).toMatchObject({ text: 'Flow 续改标题', editable: true })
    expect(inspection.paragraphs[2]).toMatchObject({ text: '访问链接', editable: true, runs: [{ hyperlink: href, style: { fontSize: 18, bold: true } }] })
    const reopened = await importFlowDocument('副本.docx', exported.bytes)
    expect(reopened.surfaceTitle).toBe('原件')
    expect(reopened.blocks).toHaveLength(2)
    expect(reopened.blocks[1]).toMatchObject({ content: { inlines: [{ link: { href } }] } })
    expect(office.isDraftDirty(filename)).toBe(true)
    expect((await office.history(human.binding)).undoDepth).toBe(1)
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original.bytes))
    await office.closeWorking(filename, true)
    await expect(importWordDraft(host, human.binding, authorize)).rejects.toThrow('已关闭')
  } finally { await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }) }
}, 30000)

const text = (content: string) => '<w:r><w:t>' + content + '</w:t></w:r>'
function fixture(body: string) {
  return zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="root" Type="${NS.officeRelationship}/officeDocument" Target="word/main.xml"/></Relationships>`),
    'word/main.xml': strToU8(`<w:document xmlns:w="${NS.word}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}</w:body></w:document>`),
    'word/_rels/main.xml.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="a" Type="${NS.officeRelationship}/styles" Target="my-styles.xml"/><Relationship Id="b" Type="${NS.officeRelationship}/numbering" Target="my-numbers.xml"/></Relationships>`),
    'word/my-styles.xml': strToU8(`<w:styles xmlns:w="${NS.word}">
      <w:style w:styleId="localized"><w:name w:val="标题 2"/><w:basedOn w:val="base"/></w:style>
      <w:style w:styleId="base"><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
      <w:style w:styleId="numbered"><w:pPr><w:numPr><w:numId w:val="5"/></w:numPr></w:pPr></w:style>
      <w:style w:styleId="cycle"><w:basedOn w:val="cycle"/></w:style>
    </w:styles>`),
    'word/my-numbers.xml': strToU8(`<w:numbering xmlns:w="${NS.word}"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="3"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num></w:numbering>`),
  })
}
it('round trips localized styles, non-default list starts, continuation, links and editable table headers', async () => {
  const paragraph = (style: string, label: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${text(label)}</w:p>`
  const row = (value: string, header = false) => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:p>${text(value)}</w:p></w:tc></w:tr>`
  const imported = await importFlowDocument('测试.docx', fixture(
    paragraph('localized', '章节') + paragraph('numbered', '七') + paragraph('numbered', '八') +
    '<w:p><w:fldSimple w:instr="HYPERLINK &quot;https://example.org&quot;">' + text('链接') + '</w:fldSimple></w:p>' +
    paragraph('numbered', '九') + '<w:tbl>' + row('项目', true) + row('金额 $&amp;') + '</w:tbl>'))
  for (const doc of [imported, await importFlowDocument('往返.docx', (await flow(imported)).bytes)]) {
    expect(doc.blocks[0]).toMatchObject({ type: 'heading', level: 2, textAlign: 'center', content: { inlines: [{ style: { bold: true, fontSize: 24 } }] } })
    expect(doc.blocks[1]).toMatchObject({ type: 'list', ordered: true, start: 7 })
    expect(doc.blocks[2]).toMatchObject({ type: 'paragraph', content: { inlines: [{ link: { href: 'https://example.org' } }] } })
    expect(doc.blocks[3]).toMatchObject({ type: 'list', start: 9 })
    const table = doc.blocks[4]
    expect(table).toMatchObject({ type: 'table', headerEnabled: true, columns: [{ header: { inlines: [{ text: '项目' }] } }] })
    if (table.type !== 'table') throw new Error('Expected table')
    expect(table.rows[0].cells[table.columns[0].id].inlines[0]).toMatchObject({ text: '金额 $&' })
  }
})

it('keeps one copy of a drawing text box, the final revision and complex field hyperlink; bounds malformed spans', async () => {
  const box = (label: string) => '<w:txbxContent><w:p>' + text(label) + '</w:p></w:txbxContent>'
  const body = '<w:p><w:pPr><w:pStyle w:val="cycle"/></w:pPr><w:moveFrom>' + text('旧') + '</w:moveFrom><w:moveTo>' + text('新') + '</w:moveTo>' +
    '<w:r><mc:AlternateContent><mc:Choice>' + box('文本框') + '</mc:Choice><mc:Fallback>' + box('重复') + '</mc:Fallback></mc:AlternateContent></w:r></w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.org" </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + text('网址') + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="99999999"/></w:tcPr><w:p>' + text('单元格') + '</w:p></w:tc></w:tr></w:tbl>'
  const result = await importFlowDocument('复杂.docx', fixture(body))
  expect(result.blocks).toMatchObject([
    { content: { inlines: [{ text: '新' }] } }, { content: { inlines: [{ text: '文本框' }] } },
    { content: { inlines: [{ text: '网址', link: { href: 'https://example.org' } }] } }, { content: { inlines: [{ text: '单元格' }] } },
  ])
  expect(result.issues.join(' ')).toMatch(/循环继承.*表格容量.*修订/)
})

it('preserves native table widths, minimum row height, cell shading and alignment across a Flow edit', async () => {
  const doc = fixture('<w:tbl><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="1350"/></w:trPr><w:tc><w:tcPr><w:shd w:fill="A4D2FA"/><w:vAlign w:val="bottom"/></w:tcPr>' +
    '<w:p><w:pPr><w:jc w:val="right"/></w:pPr>' + text('甲') + '</w:p></w:tc><w:tc><w:p>' + text('乙') + '</w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:pPr><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:pPr>' + text('标号') + '</w:p>')
  const imported = await importFlowDocument('表格.docx', doc)
  const source = imported.blocks[0]
  if (source.type !== 'table') throw new Error('Expected a source table')
  source.rows[0].cells[source.columns[0].id] = { inlines: [{ type: 'text', text: '丙' }] }
  const roundTrip = await importFlowDocument('改动.docx', (await flow(imported)).bytes)
  for (const result of [imported, roundTrip]) {
    const block = result.blocks[0]
    if (block.type !== 'table') throw new Error('Expected a table')
    const rowId = block.rows[0].id, [left, right] = block.columns.map(column => column.id)
    const layout = result.tableLayouts![block.id]
    expect(layout.widths[right] / layout.widths[left]).toBeCloseTo(3, 1)
    expect(layout.heights[rowId]).toBeGreaterThanOrEqual(90)
    expect(layout.cells[rowId][left]).toMatchObject({ fillOpacity: 1, fillColor: '#A4D2FA', verticalAlign: 'bottom', horizontalAlign: 'right' })
    expect(block.rows[0].cells[left].inlines[0]).toMatchObject({ text: '丙' })
    expect(result.blocks[1]).toMatchObject({ content: { inlines: [{ style: { baseline: 0.35 } }] } })
  }
})
