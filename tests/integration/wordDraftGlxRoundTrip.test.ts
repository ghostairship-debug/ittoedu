// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { readDocxNumbering } from '../../src/main/workbench/office/docxDirectFormatting'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { inspectWord } from '../helpers/nativeWordFixture'

vi.mock('electron', () => ({ app: {} }))

it('copies a live Word draft into GLX, edits and extracts the original without changing source or draft history', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'word-glx-copy-'))
  const host = new DocumentHostService(path.join(directory, 'data'))
  try {
    const filename = path.join(directory, '原件.docx')
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '原件', heading: 'heading1' }, { type: 'paragraph', text: '访问链接' },
    ] })
    await fs.writeFile(filename, original.bytes)
    const office = new OfficeFileService(host), binding = await office.bindWorking(filename, true)
    const href = 'https://example.org/project?a=1&b=2'
    const human = await office.edit(binding, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 0, text: '人改标题' },
      { type: 'textStyle', index: 1, from: 0, to: 4, style: { fontSize: 18, color: '336699', bold: true } },
      { type: 'hyperlink', index: 1, from: 0, to: 4, url: href },
    ] }, { actor: 'human' })
    const deny = vi.fn(async (_: string): Promise<string> => { throw new Error('禁止访问') })
    await expect(operateGlx(host, {} as Electron.BrowserWindow, { type: 'import',
      source: { officeDraft: human.binding, path: filename } })).rejects.toThrow(/unrecognized|invalid|无法识别/i)
    await expect(importGlxOriginal(host, { path: filename }, deny)).rejects.toThrow('禁止访问')
    await expect(importGlxOriginal(host, { officeDraft: binding }, deny)).rejects.toThrow('草稿已更新')
    const snapshot = await importGlxOriginal(host, { officeDraft: human.binding }, deny)
    expect(deny).toHaveBeenCalledTimes(1)
    const session = host.registry.get(snapshot.documentId)
    const project = modelToProjectData(snapshot.model)
    const source = project.canvas.blocks[0].path
    expect(path.basename(source)).toBe('原件.docx')
    const current = inspectWord(snapshot.model.resources.assets[source]!)
    expect(current.paragraphs[0]).toMatchObject({ text: '人改标题', style: { heading: 'Heading1' } })
    expect(current.paragraphs[1]).toMatchObject({ text: '访问链接', runs: [{ hyperlink: href, style: { fontSize: 18, bold: true } }] })
    const edited = await executeGlxOffice(createGlxProjectSession(session, { actor: 'human' }), 'office.edit', {
      path: source, content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '工程续改标题' }] },
    }, { expectedRevision: snapshot.revision })
    expect(edited.data).toMatchObject({ applied: true, saved: false })
    const destination = path.join(directory, '副本.docx')
    await exportGlxOriginal(session, session.read(), source, destination)
    const reopened = inspectWord(await fs.readFile(destination))
    expect(reopened.paragraphs).toHaveLength(2)
    expect(reopened.paragraphs[0]).toMatchObject({ text: '工程续改标题', editable: true })
    expect(reopened.paragraphs[1]).toMatchObject({ text: '访问链接', editable: true, runs: [{ hyperlink: href, style: { fontSize: 18, bold: true } }] })
    expect(inspectWord(await office.readWorking(human.binding)).paragraphs[0].text).toBe('人改标题')
    expect(office.isDraftDirty(filename)).toBe(true)
    expect((await office.history(human.binding)).undoDepth).toBe(1)
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original.bytes))
    await office.closeWorking(filename, true)
    await expect(importGlxOriginal(host, { officeDraft: human.binding }, deny)).rejects.toThrow('已关闭')
  } finally {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30000)

const text = (content: string) => '<w:r><w:t>' + content + '</w:t></w:r>'
function fixture(body: string) {
  return zipSync({
    '_rels/.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="root" Type="${NS.officeRelationship}/officeDocument" Target="word/main.xml"/></Relationships>`),
    'word/main.xml': strToU8(`<w:document xmlns:w="${NS.word}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}</w:body></w:document>`),
    'word/_rels/main.xml.rels': strToU8(`<Relationships xmlns="${NS.relationship}"><Relationship Id="a" Type="${NS.officeRelationship}/styles" Target="my-styles.xml"/><Relationship Id="b" Type="${NS.officeRelationship}/numbering" Target="my-numbers.xml"/></Relationships>`),
    'word/my-styles.xml': strToU8(`<w:styles xmlns:w="${NS.word}">
      <w:style w:type="paragraph" w:styleId="localized"><w:name w:val="标题 2"/><w:basedOn w:val="base"/></w:style>
      <w:style w:type="paragraph" w:styleId="base"><w:pPr><w:outlineLvl w:val="1"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="numbered"><w:pPr><w:numPr><w:numId w:val="5"/></w:numPr></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="cycle"><w:basedOn w:val="cycle"/></w:style>
    </w:styles>`),
    'word/my-numbers.xml': strToU8(`<w:numbering xmlns:w="${NS.word}"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="5"><w:abstractNumId w:val="3"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num></w:numbering>`),
  })
}
it('round trips localized styles, non-default list starts, continuation, links and editable table headers', async () => {
  const paragraph = (style: string, label: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${text(label)}</w:p>`
  const row = (value: string, header = false) => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:p>${text(value)}</w:p></w:tc></w:tr>`
  const original = fixture(
    paragraph('localized', '章节') + paragraph('numbered', '七') + paragraph('numbered', '八') +
    '<w:p><w:fldSimple w:instr="HYPERLINK &quot;https://example.org&quot;">' + text('链接') + '</w:fldSimple></w:p>' +
    paragraph('numbered', '九') + '<w:tbl>' + row('项目', true) + row('金额 $&amp;') + '</w:tbl>')
  const saved = await applyOfficeContent(original, { format: 'docx', operation: 'edit',
    edits: [{ type: 'tableCell', table: 0, row: 0, column: 0, text: '新项目' }] })
  for (const [bytes, header] of [[original, '项目'], [saved.bytes, '新项目']] as const) {
    const doc = inspectWord(bytes)
    expect(doc.outline).toEqual([{ index: 0, level: 1 }])
    expect(doc.paragraphs.slice(0, 5).map(p => p.text)).toEqual(['章节', '七', '八', '链接', '九'])
    expect(doc.tables).toEqual([[[header], ['金额 $&']]])
    const pkg = new OfficePackage(bytes), xml = pkg.xml(pkg.main()), styles = pkg.xml('word/my-styles.xml')
    const val = (element: Element) => element.getAttributeNS(NS.word, 'val')
    expect(descendants(styles, NS.word, 'name').map(val)).toContain('标题 2')
    expect(descendants(styles, NS.word, 'basedOn').map(val)).toContain('base')
    expect(descendants(styles, NS.word, 'jc').map(val)).toEqual(['center'])
    expect(descendants(styles, NS.word, 'b')).toHaveLength(1)
    expect(descendants(styles, NS.word, 'sz').map(val)).toEqual(['36'])
    expect(descendants(xml, NS.word, 'pStyle').map(val)).toEqual(['localized', 'numbered', 'numbered', 'numbered'])
    const list = val(descendants(styles, NS.word, 'numId')[0])!
    expect(readDocxNumbering(pkg)(list, '0')).toMatchObject({ start: 7, format: 'decimal' })
    expect(descendants(xml, NS.word, 'fldSimple')[0].getAttributeNS(NS.word, 'instr')).toBe('HYPERLINK "https://example.org"')
    expect(descendants(xml, NS.word, 'tblHeader')).toHaveLength(1)
  }
})

it('preserves both Word compatibility branches, revision history and field link while refusing malformed layout', async () => {
  const box = (label: string) => '<w:txbxContent><w:p>' + text(label) + '</w:p></w:txbxContent>'
  const body = '<w:p><w:pPr><w:pStyle w:val="cycle"/></w:pPr><w:moveFrom>' + text('旧') + '</w:moveFrom><w:moveTo>' + text('新') + '</w:moveTo>' +
    '<w:r><mc:AlternateContent><mc:Choice>' + box('文本框') + '</mc:Choice><mc:Fallback>' + box('重复') + '</mc:Fallback></mc:AlternateContent></w:r></w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://example.org" </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + text('网址') + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="99999999"/></w:tcPr><w:p>' + text('单元格') + '</w:p></w:tc></w:tr></w:tbl>'
  const original = fixture(body + '<w:p>' + text('结尾') + '</w:p>')
  const before = inspectWord(original)
  const edited = await applyOfficeContent(original, { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: before.paragraphs.at(-1)!.index, text: '已修改结尾' }] })
  const doc = inspectWord(edited.bytes), pkg = new OfficePackage(edited.bytes), xml = pkg.xml(pkg.main())
  expect(doc.body?.find(block => block.type === 'table')).toMatchObject({ simple: false, columnSizing: { editable: false } })
  expect(doc.tables[0]).toEqual([['单元格']])
  expect(doc.paragraphs.at(-1)?.text).toBe('已修改结尾')
  const contents = (name: string) => descendants(xml, NS.word, name).map(node => node.textContent)
  expect(contents('moveFrom')).toEqual(['旧'])
  expect(contents('moveTo')).toEqual(['新'])
  expect(contents('txbxContent')).toEqual(['文本框', '重复'])
  expect(contents('instrText')).toEqual([' HYPERLINK "https://example.org" '])
  expect(contents('t')).toContain('网址')
})

it('preserves native table widths, minimum row height, cell shading and alignment across a native edit', async () => {
  const doc = fixture('<w:tbl><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="1350"/></w:trPr><w:tc><w:tcPr><w:shd w:fill="A4D2FA"/><w:vAlign w:val="bottom"/></w:tcPr>' +
    '<w:p><w:pPr><w:jc w:val="right"/></w:pPr>' + text('甲') + '</w:p></w:tc><w:tc><w:p>' + text('乙') + '</w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:pPr><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:pPr>' + text('标号') + '</w:p>')
  const saved = await applyOfficeContent(doc, { format: 'docx', operation: 'edit',
    edits: [{ type: 'tableCell', table: 0, row: 0, column: 0, text: '丙' }] })
  for (const [bytes, first] of [[doc, '甲'], [saved.bytes, '丙']] as const) {
    const result = inspectWord(bytes), block = result.body![0]
    if (block.type !== 'table') throw new Error('Expected a table')
    const [left, right] = block.columnSizing!.widths
    expect(right / left).toBeCloseTo(3, 1)
    expect(block.minRowHeightsMm![0]).toBeCloseTo(1350 * 25.4 / 1440, 2)
    expect(block.cellProperties![0][0]).toMatchObject({ fill: 'A4D2FA', verticalAlign: 'bottom' })
    expect(result.tables[0][0]).toEqual([first, '乙'])
    expect(result.paragraphs[0].style?.alignment).toBe('right')
    const pkg = new OfficePackage(bytes)
    expect(descendants(pkg.xml(pkg.main()), NS.word, 'vertAlign')[0].getAttributeNS(NS.word, 'val')).toBe('superscript')
  }
})
