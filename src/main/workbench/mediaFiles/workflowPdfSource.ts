import path from 'node:path'
import { PDFCheckBox, PDFDict, PDFDocument, PDFHexString, PDFName, PDFSignature, PDFString, PDFTextField } from 'pdf-lib'

type Field = { key: string; label?: string; value: string | boolean; readOnly?: true }

function inspectForm(document: PDFDocument): Field[] {
  const catalog = document.catalog
  // getForm() itself removes XFA in pdf-lib. Inspect the original catalog first.
  if (catalog.has(PDFName.of('Perms'))) throw new Error('不能修改带签名权限的 PDF。')
  const form = catalog.AcroForm()
  if (form?.has(PDFName.of('XFA'))) throw new Error('XFA 动态表单不支持此 PDF 工作流。')
  const names = new Set<string>()
  const widgets = new Set<PDFDict>()
  const fields = form ? document.getForm().getFields().map(field => {
    if (field instanceof PDFSignature) throw new Error('含签名字段的 PDF 不能通过此工作流修改。')
    if (!(field instanceof PDFCheckBox || field instanceof PDFTextField && !field.isPassword() &&
      !field.isRichFormatted() && !field.isFileSelector() && !field.isMultiline() && !field.isCombed()))
      throw new Error('仅支持普通单行文本框和复选框，不能处理该 PDF 的特殊表单。')
    const key = field.getName()
    if (names.has(key)) throw new Error('PDF 表单字段重名，无法准确定位「' + key + '」。')
    names.add(key)
    const children = field.acroField.getWidgets()
    if (!children.length) throw new Error('PDF 表单字段「' + key + '」缺少页面控件。')
    for (const widget of children) widgets.add(widget.dict)
    const label = field.acroField.dict.lookupMaybe(PDFName.of('TU'), PDFString, PDFHexString)?.decodeText()
    return { key, label, value: field instanceof PDFCheckBox ? field.isChecked() : field.getText() ?? '',
      ...(field.isReadOnly() ? { readOnly: true as const } : {}) }
  }) : []
  // An orphaned widget can still look correct on screen while the saved fields are unusable.
  for (const page of document.getPages()) {
    const annotations = page.node.Annots()
    for (let i = 0; annotations && i < annotations.size(); i++) {
      const item = annotations.lookup(i, PDFDict)
      if (item.get(PDFName.of('Subtype')) === PDFName.of('Widget') && !widgets.delete(item))
        throw new Error('PDF 页面控件与表单字段不一致。')
    }
  }
  if (widgets.size) throw new Error('PDF 表单含未绑定页面的控件。')
  return fields
}

async function pageIndex(bytes: Uint8Array, fields: Field[]) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const assets = path.dirname(require.resolve('pdfjs-dist/package.json'))
  const task = getDocument({ data: new Uint8Array(bytes), cMapUrl: assets + '/cmaps/',
    standardFontDataUrl: assets + '/standard_fonts/', wasmUrl: assets + '/wasm/' })
  const labels = new Set(fields.map(field => field.label))
  try {
    const pdf = await task.promise
    const pages: string[] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const { items } = await page.getTextContent()
      const text = items.map(item => 'str' in item ? item.str.trim() : '')
        .filter(item => item && !labels.has(item)).join(' ').replace(/\s+/g, ' ')
      const preview = text.length > 160 ? text.slice(0, 157) + '…' : text
      pages.push('第' + number + '页 ' + (preview || (fields.length ? '见表单' : '无可提取文字')))
      page.cleanup()
    }
    return pages
  } finally { await task.destroy() }
}

export async function inspectWorkflowPdf(name: string, bytes: Uint8Array, indexPages = true, maxIndexPages = Infinity) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false })
  const count = document.getPageCount()
  if (indexPages && count > maxIndexPages) throw new Error('PDF 页数超出首轮摘要范围。')
  const fields = inspectForm(document)
  const pages = indexPages ? await pageIndex(bytes, fields) : []
  const table = fields.map(({ key, label, value, readOnly }) => [key, label ?? '', value, ...(readOnly ? ['只读'] : [])])
  const schema = [name + '（' + count + '页）', ...(table.length
    ? ['表单 [键,标签,当前值] ' + JSON.stringify(table)] : []), ...pages].join('\n')
  return { schema, hasForm: !!fields.length, count }
}
