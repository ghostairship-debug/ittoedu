import type PptxGenJS from 'pptxgenjs'
import type { glxPrintPlan } from './GlxPrint'
import { glxOfficeSheetScript, type OfficeSheet } from './GlxOfficeSheet'

type Plan = ReturnType<typeof glxPrintPlan>
type Source = {
  read(script: string): Promise<OfficeSheet>
  capture(width: number, height: number): Promise<Uint8Array>
}

function pptxConstructor(value: unknown): value is new () => PptxGenJS {
  return typeof value === 'function'
}

async function slides(plan: Plan, source: Source, read: (index: number) => Promise<OfficeSheet>, warnings: string[]) {
  const PowerPoint: unknown = (await import('pptxgenjs')).default
  if (!pptxConstructor(PowerPoint)) throw new Error('无法加载 PowerPoint 生成器。')
  const doc = new PowerPoint()
  const width = plan.width / 25.4, height = plan.height / 25.4
  doc.defineLayout({ name: 'GLX', width, height })
  doc.layout = 'GLX'
  doc.author = '果铃'
  for (const [index] of plan.sheets.entries()) {
    const sheet = await read(index)
    const background = await source.capture(sheet.width, sheet.height)
    if (!background.byteLength) throw new Error('第 ' + (index + 1) + ' 张未能生成底图。')
    const slide = doc.addSlide()
    slide.background = { data: 'data:image/png;base64,' + Buffer.from(background).toString('base64') }
    const sx = width / sheet.width, sy = height / sheet.height
    if (!sheet.items.length) warnings.push('第 ' + (index + 1) + ' 张仅保留画面，未识别出独立可编辑的文字或图片。')
    for (const item of sheet.items) {
      if (item.kind === 'table') continue
      const frame = { x: item.box.x * sx, y: item.box.y * sy, w: item.box.w * sx, h: item.box.h * sy }
      if (item.kind === 'image') {
        slide.addImage({ ...frame, data: item.data, objectName: item.title })
      } else {
        slide.addText(item.text, { ...frame, fontFace: item.font, fontSize: item.size * sy * 72,
          color: item.color, bold: item.bold, italic: item.italic, margin: 0, valign: 'middle',
          lang: /\p{Script=Han}/u.test(item.text) ? 'zh-CN' : undefined,
          wrap: item.multiline, fit: 'shrink', paraSpaceAfter: 0, paraSpaceBefore: 0 })
      }
    }
  }
  const bytes = await doc.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('未收到演示文稿数据。')
  return bytes
}

async function handout(plan: Plan, read: (index: number) => Promise<OfficeSheet>, warnings: string[]) {
  const word = await import('docx')
  const mm = (value: number) => Math.round(1440 * value / 25.4)
  const landscape = plan.width > plan.height
  const children: InstanceType<typeof word.Paragraph | typeof word.Table>[] = []
  const headings = [undefined, word.HeadingLevel.HEADING_1, word.HeadingLevel.HEADING_2, word.HeadingLevel.HEADING_3]
  for (const [index] of plan.sheets.entries()) {
    const sheet = await read(index)
    if (!sheet.items.length) { warnings.push('第 ' + (index + 1) + ' 张未找到可提取的讲义内容。'); continue }
    let paragraph = -1, heading = 0, runs: InstanceType<typeof word.TextRun>[] = []
    function flush() {
      if (runs.length) children.push(new word.Paragraph({ children: runs, heading: headings[Math.min(heading, 3)],
        keepNext: heading > 0, spacing: { after: 120 } }))
      runs = []
    }
    for (const item of sheet.items) {
      if (item.kind === 'text') {
        if (item.paragraph !== paragraph) flush()
        paragraph = item.paragraph
        heading = item.heading
        for (const [i, text] of item.text.split('\n').entries()) runs.push(new word.TextRun({ text, break: i ? 1 : undefined,
          bold: item.bold, italics: item.italic, font: item.font, size: Math.round(Math.min(30, Math.max(10, item.size * .75)) * 2) }))
      } else if (item.kind === 'image') {
        flush()
        const scale = Math.min(1, (plan.width - 30) * 96 / 25.4 / item.box.w, (plan.height - 30) * 96 / 25.4 / item.box.h)
        const image = new word.ImageRun({ type: 'png', data: Buffer.from(item.data.split(',')[1]!, 'base64'),
          transformation: { width: Math.round(item.box.w * scale), height: Math.round(item.box.h * scale) } })
        children.push(new word.Paragraph({ children: [image] }))
      } else {
        flush()
        children.push(new word.Table({ width: { type: word.WidthType.PERCENTAGE, size: 100 },
          rows: item.rows.map(row => new word.TableRow({ children: row.map(text =>
            new word.TableCell({ children: [new word.Paragraph(text)] })) })) }))
      }
    }
    flush()
  }
  if (!children.length) throw new Error('所选内容中未找到正文、表格或可提取的图片。请改用 PDF 保留画面。')
  const margin = mm(15)
  const doc = new word.Document({ creator: '果铃', sections: [{ children, properties: { page: {
    size: { width: mm(Math.min(plan.width, plan.height)), height: mm(Math.max(plan.width, plan.height)),
      orientation: landscape ? 'landscape' : 'portrait' },
    margin: { top: margin, right: margin, bottom: margin, left: margin },
  } } }] })
  return word.Packer.toBuffer(doc)
}

export async function glxOfficeOutput(plan: Plan, format: 'pptx' | 'docx', source: Source) {
  const warnings: string[] = []
  async function read(index: number) {
    const sheet = await source.read(glxOfficeSheetScript(index, format === 'docx'))
    for (const note of sheet.warnings) warnings.push('第 ' + (index + 1) + ' 张 · ' + note)
    return sheet
  }
  const bytes = format === 'docx' ? await handout(plan, read, warnings) : await slides(plan, source, read, warnings)
  return { bytes, warnings }
}
