// @vitest-environment node
import { expect, it } from 'vitest'
import { decodePDFRawStream, degrees, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib'
import { prepareWorkflowPdf } from '../../src/main/workbench/mediaFiles/workflowPdf'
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
