// @vitest-environment node
import { XMLSerializer } from '@xmldom/xmldom'
import { describe, expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { moveDocxImage } from '../../src/main/workbench/office/docxImageMove'
import { children, descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { UserFacingError } from '../../src/shared/errors'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cLZsAAAAASUVORK5CYII='
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const serialize = (node: Node) => new XMLSerializer().serializeToString(node)
const bodyOf = (pkg: OfficePackage) => descendants(pkg.xml(pkg.main()), NS.word, 'body')[0]
const imageParagraph = (pkg: OfficePackage, image = 0) => descendants(bodyOf(pkg), NS.word, 'drawing')[image].parentNode!.parentNode! as Element
const inspect = (bytes: Uint8Array) => { const value = inspectOfficeContent(bytes, 'docx'); if (value.format !== 'docx') throw new Error('Expected Word'); return value }
const blocks = (pkg: OfficePackage) => children(bodyOf(pkg), NS.word, '*').map(node => node.localName === 'tbl' ? 'TABLE' : descendants(node, NS.word, 'drawing').length ? 'IMAGE' : textOf(node, NS.word) || node.localName)
function element(parent: Element, name: string, value?: string) {
  const node = parent.ownerDocument.createElementNS(NS.word, `w:${name}`)
  if (value !== undefined) node.setAttributeNS(NS.word, 'w:val', value)
  parent.appendChild(node); return node
}
async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: 'Before' }, { type: 'paragraph', text: 'After' }, { type: 'table', rows: [['A1', 'B1'], ['A2', 'B2']] }, { type: 'paragraph', text: 'End' },
  ] })
  const inserted = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 0, name: 'move.png', mime: 'image/png', base64: png, width: 40, height: 20, alt: '待移动图片' }] })
  const pkg = new OfficePackage(inserted.bytes), paragraph = imageParagraph(pkg), run = children(paragraph, NS.word, 'r')[0]
  const pPr = element(paragraph, 'pPr'); paragraph.insertBefore(pPr, run); element(pPr, 'jc', 'center')
  const rPr = element(run, 'rPr'); run.insertBefore(rPr, run.firstChild); element(rPr, 'noProof'); element(rPr, 'color', '336699')
  paragraph.setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '1A2B3C4D')
  // Excel/Word COM fixture run-HnhEkK uses these exact native row metadata
  // fields and per-row cell margins; moving across it must preserve them.
  for (const row of children(descendants(bodyOf(pkg), NS.word, 'tbl')[0], NS.word, 'tr')) {
    row.setAttributeNS(NS.word, 'w:rsidR', '00EB2927'); row.setAttributeNS(NS.word, 'w:rsidTr', '00EB2927')
    row.setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '5209424C')
    row.setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:textId', '77777777')
    const override = element(row, 'tblPrEx'); row.insertBefore(override, row.firstChild)
    const margins = element(override, 'tblCellMar')
    for (const name of ['top', 'bottom']) { const margin = element(margins, name); margin.setAttributeNS(NS.word, 'w:w', '0'); margin.setAttributeNS(NS.word, 'w:type', 'dxa') }
  }
  pkg.setBinary('customXml/preserved.bin', Uint8Array.of(0, 255, 7, 42)); pkg.write(pkg.main()); return pkg.save()
}
function checkRefusal(pkg: OfficePackage, direction: 'up' | 'down' = 'down', image = 0) {
  pkg.write(pkg.main()); const bytes = pkg.save(), before = serialize(pkg.xml(pkg.main())), target = new OfficePackage(bytes)
  expect(() => moveDocxImage(target, bodyOf(target), { type: 'moveImage', image, direction })).toThrow(UserFacingError)
  expect(serialize(target.xml(target.main()))).toBe(before); expect(target.changed.size).toBe(0); expect(target.save()).toEqual(bytes)
}
describe('Word original standalone inline image movement', () => {
  it('moves the same paragraph node up one block without rebuilding any picture, relationship or media', async () => {
    const bytes = await fixture(), pkg = new OfficePackage(bytes), paragraph = imageParagraph(pkg), originalImage = serialize(paragraph)
    const original = inspect(bytes).paragraphs.flatMap(paragraph => paragraph.images ?? [])[0]
    moveDocxImage(pkg, bodyOf(pkg), { type: 'moveImage', image: 0, direction: 'up' })
    expect(bodyOf(pkg).firstChild).toBe(paragraph); expect(serialize(paragraph)).toBe(originalImage)
    pkg.write(pkg.main()); const saved = pkg.save(), after = new OfficePackage(saved)
    expect(blocks(after)).toEqual(['IMAGE', 'Before', 'After', 'TABLE', 'End', 'sectPr'])
    expect(inspect(saved).paragraphs[0].images).toEqual([original])
    expect(Object.keys(after.parts)).toEqual(Object.keys(pkg.parts))
    const before = new OfficePackage(bytes)
    for (const name of Object.keys(before.parts).filter(name => name !== before.main())) expect(after.parts[name], name).toEqual(before.parts[name])
  })

  it('keeps global drawing indices when crossing ordinary text and an unchanged table after an earlier floating drawing', async () => {
    let bytes = await fixture()
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: -1, name: 'earlier.png', mime: 'image/png', base64: png, width: 12, height: 12 }] })).bytes
    const before = new OfficePackage(bytes), floating = descendants(bodyOf(before), WP, 'inline')[0]
    const anchor = floating.ownerDocument.createElementNS(WP, 'wp:anchor'); while (floating.firstChild) anchor.appendChild(floating.firstChild)
    floating.parentNode!.replaceChild(anchor, floating); before.write(before.main()); bytes = before.save()
    expect(inspect(bytes).paragraphs.flatMap(paragraph => paragraph.images ?? []).map(image => image.index)).toEqual([1])
    const picture = serialize(imageParagraph(before, 1)), table = serialize(descendants(bodyOf(before), NS.word, 'tbl')[0]), preservedFloat = serialize(imageParagraph(before, 0))
    const moved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'moveImage', image: 1, direction: 'down' }, { type: 'moveImage', image: 1, direction: 'down' }] })
    const after = new OfficePackage(moved.bytes)
    expect(blocks(after)).toEqual(['IMAGE', 'Before', 'After', 'TABLE', 'IMAGE', 'End', 'sectPr'])
    expect(serialize(imageParagraph(after, 1))).toBe(picture); expect(serialize(imageParagraph(after, 0))).toBe(preservedFloat)
    expect(serialize(descendants(bodyOf(after), NS.word, 'tbl')[0])).toBe(table)
    expect(inspect(moved.bytes).paragraphs.flatMap(paragraph => paragraph.images ?? []).map(image => [image.index, image.name])).toEqual([[1, 'move.png']])
    for (const part of Object.keys(before.parts).filter(part => part !== before.main())) expect(after.parts[part], part).toEqual(before.parts[part])
  })

  it('refuses mixed, nested, floating and protected image sources before any mutation', async () => {
    const bytes = await fixture()
    const changes: Array<[string, (pkg: OfficePackage, paragraph: Element) => void]> = [
      ['mixed text', (_pkg, paragraph) => { const run = element(paragraph, 'r'); element(run, 't').textContent = 'caption' }],
      ['empty extra run', (_pkg, paragraph) => { element(paragraph, 'r') }],
      ['floating', (pkg) => { const inline = descendants(bodyOf(pkg), WP, 'inline')[0]; const anchor = inline.ownerDocument.createElementNS(WP, 'wp:anchor'); while (inline.firstChild) anchor.appendChild(inline.firstChild); inline.parentNode!.replaceChild(anchor, inline) }],
      ['bookmark', (_pkg, paragraph) => { element(paragraph, 'bookmarkStart') }],
      ['comment', (_pkg, paragraph) => { element(paragraph, 'commentRangeStart') }],
      ['field', (_pkg, paragraph) => { element(children(paragraph, NS.word, 'r')[0], 'fldChar') }],
      ['revision', (_pkg, paragraph) => { const run = children(paragraph, NS.word, 'r')[0], revision = element(paragraph, 'ins'); revision.appendChild(run) }],
      ['section', (_pkg, paragraph) => { element(children(paragraph, NS.word, 'pPr')[0], 'sectPr') }],
      ['unknown run property', (_pkg, paragraph) => { element(descendants(paragraph, NS.word, 'rPr')[0], 'futureFormatting') }],
      ['table cell', (pkg, paragraph) => { descendants(bodyOf(pkg), NS.word, 'tc')[0].appendChild(paragraph) }],
    ]
    for (const [label, change] of changes) { const pkg = new OfficePackage(bytes); change(pkg, imageParagraph(pkg)); try { checkRefusal(pkg) } catch (error) { throw new Error(`${label}: ${String(error)}`) } }
  })

  it('refuses special neighboring boundaries, including body markers and unknown content', async () => {
    const bytes = await fixture()
    const changes: Array<[string, (pkg: OfficePackage, target: Element) => void]> = [
      ['section', (_pkg, target) => { const pPr = children(target, NS.word, 'pPr')[0] ?? element(target, 'pPr'); element(pPr, 'sectPr') }],
      ['page break', (_pkg, target) => { const pPr = children(target, NS.word, 'pPr')[0] ?? element(target, 'pPr'); element(pPr, 'pageBreakBefore') }],
      ['bookmark', (_pkg, target) => { element(target, 'bookmarkEnd') }],
      ['field', (_pkg, target) => { element(children(target, NS.word, 'r')[0], 'fldChar') }],
      ['revision', (_pkg, target) => { element(target, 'del') }],
      ['unknown XML', (_pkg, target) => { target.appendChild(target.ownerDocument.createElementNS('urn:unknown-original', 'unknown:content')) }],
      ['legacy drawing', (_pkg, target) => { element(children(target, NS.word, 'r')[0], 'pict') }],
      ['body marker', (pkg, target) => { bodyOf(pkg).insertBefore(target.ownerDocument.createElementNS(NS.word, 'w:bookmarkStart'), target) }],
    ]
    for (const [label, change] of changes) { const pkg = new OfficePackage(bytes), target = imageParagraph(pkg).nextSibling as Element; change(pkg, target); try { checkRefusal(pkg) } catch (error) { throw new Error(`${label}: ${String(error)}`) } }
  })

  it('only accepts native hexadecimal rsidTr on table rows, not on an image paragraph or as unknown row metadata', async () => {
    const bytes = await fixture(), paragraph = new OfficePackage(bytes)
    imageParagraph(paragraph).setAttributeNS(NS.word, 'w:rsidTr', '00EB2927'); checkRefusal(paragraph)
    for (const [name, value] of [['rsidTr', 'not-a-save-id'], ['futureRowMetadata', '00EB2927']]) {
      const pkg = new OfficePackage(bytes); moveDocxImage(pkg, bodyOf(pkg), { type: 'moveImage', image: 0, direction: 'down' })
      descendants(bodyOf(pkg), NS.word, 'tr')[0].setAttributeNS(NS.word, `w:${name}`, value); checkRefusal(pkg)
    }
  })

  it('refuses to cross another inline or floating drawing and leaves missing/stale indices and outer boundaries unchanged', async () => {
    const bytes = await fixture()
    const two = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'insertImage', after: 1, name: 'neighbor.png', mime: 'image/png', base64: png, width: 12, height: 12 }] })
    const pkg = new OfficePackage(two.bytes); checkRefusal(pkg)
    const inline = descendants(bodyOf(pkg), WP, 'inline')[1], anchor = inline.ownerDocument.createElementNS(WP, 'wp:anchor')
    while (inline.firstChild) anchor.appendChild(inline.firstChild); inline.parentNode!.replaceChild(anchor, inline); checkRefusal(pkg)
    checkRefusal(new OfficePackage(bytes), 'down', 999)
    const edge = new OfficePackage(bytes); moveDocxImage(edge, bodyOf(edge), { type: 'moveImage', image: 0, direction: 'up' }); checkRefusal(edge, 'up')
    for (let step = 0; step < 4; step++) moveDocxImage(edge, bodyOf(edge), { type: 'moveImage', image: 0, direction: 'down' })
    checkRefusal(edge, 'down')
  })
})
