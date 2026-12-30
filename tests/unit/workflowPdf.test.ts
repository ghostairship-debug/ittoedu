// @vitest-environment node
import path from 'node:path'
import { expect, it } from 'vitest'
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib'
import { prepareWorkflowPdf } from '../../src/main/workbench/mediaFiles/workflowPdf'
import { editPdfFile } from '../../src/main/workbench/mediaFiles/pdfFileEditing'
import { renderProofImages } from '../../src/main/workbench/office/officeProofImages'

async function registration() {
  const doc = await PDFDocument.create()
  const page = doc.addPage([400, 480])
  page.drawText('Instrument loan', { x: 20, y: 430 })
  const form = doc.getForm()
  const person = form.createTextField('customer')
  person.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText('Borrower'))
  person.setText('Jan')
  person.addToPage(page, { x: 30, y: 300, width: 150, height: 30 })
  const ref = form.createTextField('ticket')
  ref.setText('0005')
  ref.addToPage(page, { x: 30, y: 220, width: 120, height: 35 })
  const option = form.createCheckBox('collect')
  option.addToPage(page, { x: 30, y: 160 })
  doc.addPage([400, 480]).drawText('Conditions')
  return doc
}

async function booklet() {
  const doc = await PDFDocument.create()
  doc.setTitle('Field recording reference')
  doc.addPage([400, 300]).drawText('Packing', { x: 24, y: 254 })
  const sideways = doc.addPage([400, 600])
  sideways.setCropBox(20, 20, 360, 560)
  sideways.setRotation(degrees(90))
  sideways.drawText('Setup', { x: 342, y: 42, rotate: degrees(90) })
  return { name: 'instructions.pdf', bytes: await doc.save() }
}

it('orders original pages by one-based source references and preserves searchable text and rotation', async () => {
  const input = await booklet()
  const job = await prepareWorkflowPdf([input])
  expect(job.schema).toContain('第2页 Setup')
  const bytes = await job.create(JSON.stringify({ append: [[input.name, 2], [input.name, 1]] }))
  const doc = await PDFDocument.load(bytes)
  expect(doc.getTitle()).toBe('Field recording reference')
  expect(doc.getPages().map(p => p.getRotation().angle)).toEqual([90, 0])
  const index = await prepareWorkflowPdf([{ name: 'reordered.pdf', bytes }])
  expect(index.schema).toContain('第1页 Setup')
  expect(index.schema).toContain('第2页 Packing')
  await expect(job.create('{}')).rejects.toThrow('主稿或选页')
  await expect(job.create(JSON.stringify({ append: [[input.name, 3]] }))).rejects.toThrow('超出')
})

it('adds a highlight to just one page of a template with shared empty annotation lists', async () => {
  const guide = await PDFDocument.create()
  const list = guide.context.register(guide.context.obj([]))
  for (const page of [guide.addPage(), guide.addPage()]) page.node.set(PDFName.Annots, list)
  const result = await editPdfFile(await guide.save(), [{
    type: 'pdf.highlight', page: 1, rectangle: { x: 0.1, y: 0.2, width: 0.6, height: 0.1 }, color: '#ffff00',
  }])
  const reopened = await PDFDocument.load(result.bytes)
  expect(reopened.getPages().map(page => page.node.Annots()?.size())).toEqual([0, 1])
})

it('keeps appendix bounds and live page links when the form has inherited crop and rotation', async () => {
  const form = await registration()
  const parent = form.catalog.Pages()
  parent.set(PDFName.of('CropBox'), form.context.obj([10, 20, 290, 300]))
  parent.set(PDFName.of('Rotate'), form.context.obj(90))
  const guide = await PDFDocument.create()
  const contents = guide.addPage([450, 350]), target = guide.addPage([350, 540])
  // Optimized PDF templates can share an indirect contents array.
  const streams = guide.context.register(guide.context.obj([]))
  for (const p of [contents, target]) p.node.set(PDFName.Contents, streams)
  contents.node.addAnnot(guide.context.register(guide.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [10, 15, 100, 30], P: contents.ref, Dest: [target.ref, 'Fit'],
  })))
  const job = await prepareWorkflowPdf([
    { name: 'form.pdf', bytes: await form.save() },
    { name: 'guide.pdf', bytes: await guide.save() },
  ], { indexPages: false })
  const result = await job.create(JSON.stringify({ base: 'form.pdf', fill: { customer: 'Mira' },
    append: [['guide.pdf', 2], ['guide.pdf', 1], ['guide.pdf', 2]], footer: { from: 3, text: 'Guide {n}' } }))
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: Uint8Array.from(result),
    standardFontDataUrl: path.dirname(require.resolve('pdfjs-dist/package.json')) + '/standard_fonts/' })
  try {
    const pdf = await task.promise
    const page = await pdf.getPage(4)
    expect(page.view).toEqual([0, 0, 450, 350])
    expect(page.rotate).toBe(0)
    const [link] = await page.getAnnotations()
    expect(await pdf.getPageIndex(link.dest[0])).toBe(2)
    const labels = async (n: number) => (await (await pdf.getPage(n)).getTextContent()).items
      .map(item => 'str' in item ? item.str : '').join('')
    expect(await labels(3)).toBe('Guide 1')
    expect(await labels(4)).toBe('Guide 2')
    expect(await labels(5)).toBe('Guide 3')
  } finally { await task.destroy() }
  const reopened = await PDFDocument.load(result)
  expect(reopened.getForm().getTextField('customer').getText()).toBe('Mira')
  const index = reopened.getPage(3)
  expect(index.node.Annots()!.lookup(0, PDFDict).get(PDFName.of('P'))).toEqual(index.ref)

  const repeated = await job.create(JSON.stringify({ append: [['guide.pdf', 1], ['guide.pdf', 1], ['guide.pdf', 2]] }))
  const pages = (await PDFDocument.load(repeated)).getPages()
  expect(pages[0].ref).not.toEqual(pages[1].ref)
  for (const page of pages.slice(0, 2)) {
    const link = page.node.Annots()!.lookup(0, PDFDict)
    expect(link.get(PDFName.of('P'))).toEqual(page.ref)
    expect(link.lookup(PDFName.of('Dest'), PDFArray).get(0)).toEqual(pages[2].ref)
  }
})

it('reopens the filled form with the new printed value, unmodified reference and correct checkbox appearance', async () => {
  const main = { name: 'loan.pdf', bytes: await (await registration()).save() }
  const input = await booklet()
  const job = await prepareWorkflowPdf([input, main])
  expect(job.schema).toContain('["customer","Borrower","Jan"]')
  const result = await job.create(JSON.stringify({ base: main.name, fill: { customer: 'Mira', collect: true },
    append: [[input.name, 2], [input.name, 1]], title: 'Loan kit', footer: { from: 3, text: 'Guide {n}/{total}' } }))
  const doc = await PDFDocument.load(result)
  expect(doc.getPageCount()).toBe(4)
  expect(doc.getTitle()).toBe('Loan kit')
  const form = doc.getForm(), field = form.getTextField('customer')
  expect(field.isReadOnly()).toBe(false)
  expect(field.getText()).toBe('Mira')
  expect(form.getTextField('ticket').getText()).toBe('0005')
  expect(form.getCheckBox('collect').isChecked()).toBe(true)
  const widget = form.getCheckBox('collect').acroField.getWidgets()[0]
  expect(widget.getAppearanceState()).toEqual(widget.getOnValue())
  // Inspect the normal appearance independently of the logical field value.
  const stream = field.acroField.getWidgets()[0].AP()!.lookup(PDFName.of('N'))
  if (!(stream instanceof PDFRawStream)) throw new Error('Missing printed text appearance')
  const printed = Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii')
  const text = /<([0-9a-f]+)>\s*Tj/i.exec(printed)?.[1]
  expect(PDFHexString.of(text ?? '').decodeText()).toBe(field.getText())
  const sheets = await renderProofImages(result, [2, 3, 4])
  expect(sheets[0].text?.some(t => t.text.includes('Guide'))).toBe(false)
  for (const [index, image] of sheets.slice(1).entries()) {
    const label = image.text?.find(t => t.text === 'Guide ' + (index + 1) + '/2')
    expect(label!.x / image.width).toBeGreaterThan(0.40)
    expect(label!.x / image.width).toBeLessThan(0.50)
    expect(label!.y / image.height).toBeGreaterThan(0.90)
  }
  const original = await PDFDocument.load(main.bytes)
  expect(original.getForm().getTextField('customer').getText()).toBe('Jan')
  expect(original.getPageCount()).toBe(2)
  const other = await PDFDocument.load(await job.create(JSON.stringify({ base: main.name, fill: { customer: 'Luca' } })))
  expect(other.getPageCount()).toBe(2)
  expect(other.getForm().getCheckBox('collect').isChecked()).toBe(false)
  await expect(job.create(JSON.stringify({ append: [[main.name, 1]] }))).rejects.toThrow('整体保留')
})

it('skips page text extraction on assembly, measures bold footers and reports only successful inputs', async () => {
  const book = await booklet()
  const form = { name: 'form.pdf', bytes: await (await registration()).save() }
  const job = await prepareWorkflowPdf([book, form, { ...book, name: 'unused.pdf' }], { indexPages: false })
  expect(job.schema).toContain('instructions.pdf（2页）')
  expect(job.schema).not.toContain('Packing')
  expect(job.schema).toContain('Borrower')
  const receipts: { used: string[]; pages: number }[] = []
  const notice = (result: typeof receipts[number]) => receipts.push(result)
  const plan = { base: form.name, append: [[book.name, 1], [book.name, 2]], footer: { from: 3, text: 'Attachment {n}/{total}', bold: true } }
  await expect(job.create(JSON.stringify({ ...plan, footer: { ...plan.footer, from: 5 } }), notice)).rejects.toThrow('超出')
  expect(receipts).toHaveLength(0)
  const bytes = await job.create(JSON.stringify(plan), notice)
  expect(receipts).toEqual([{ used: [form.name, book.name], pages: 4 }])
  const doc = await PDFDocument.load(bytes)
  const fonts = doc.getPage(2).node.Resources()!.lookup(PDFName.of('Font'), PDFDict)
  const names = fonts.keys().map(id => fonts.lookup(id, PDFDict).get(PDFName.of('BaseFont')))
  expect(names).toContain(PDFName.of(StandardFonts.HelveticaBold))
  const face = await doc.embedFont(StandardFonts.HelveticaBold)
  const [sheet] = await renderProofImages(bytes, [3])
  const label = sheet.text!.find(t => t.text === 'Attachment 1/2')!
  const width = doc.getPage(2).getWidth()
  const center = label.x + face.widthOfTextAtSize(label.text, 11) * sheet.width / width / 2
  expect(Math.abs(center - sheet.width / 2)).toBeLessThan(1)
})

it('protects original XFA, signature and password forms before producing model input', async () => {
  const doc = await registration()
  const check = async (indexPages = true) => prepareWorkflowPdf([
    { name: 'restricted.pdf', bytes: await doc.save({ updateFieldAppearances: false }) },
  ], { indexPages })
  doc.getForm().getTextField('customer').enablePassword()
  await expect(check()).rejects.toThrow('特殊表单')
  doc.getForm().getTextField('customer').disablePassword()
  doc.catalog.AcroForm()!.set(PDFName.of('XFA'), doc.context.obj([]))
  await expect(check(false)).rejects.toThrow('XFA')
  doc.catalog.AcroForm()!.delete(PDFName.of('XFA'))
  doc.catalog.set(PDFName.of('Perms'), doc.context.obj({}))
  await expect(check()).rejects.toThrow('签名')
})
