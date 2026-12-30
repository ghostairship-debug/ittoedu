import type PptxGenJS from 'pptxgenjs'
import type { glxPrintPlan } from './GlxPrint'
import { glxOfficeSheetScript, type OfficeItem, type OfficeSheet } from './GlxOfficeSheet'

type Plan = ReturnType<typeof glxPrintPlan>
export type OfficeMediaSource = { types: Record<string, string>; read(url: string): Promise<string> }
type Source = {
  media?: OfficeMediaSource
  read(script: string): Promise<OfficeSheet>
  readFrame?(path: number[], script: string): Promise<OfficeSheet | undefined>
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
  const resources = new Map<string, string>()
  let embedded = 0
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
      const frame = { x: item.box.x * sx, y: item.box.y * sy, w: item.box.w * sx, h: item.box.h * sy, rotate: item.box.rotate }
      if (item.kind === 'fill') {
        slide.addShape(item.radius ? doc.ShapeType.roundRect : doc.ShapeType.rect, { ...frame,
          rectRadius: item.radius * sy, line: { transparency: 100 },
          fill: { color: item.color, transparency: Math.round(100 * (1 - item.opacity)) } })
      } else if (item.kind === 'media') {
        const data = item.src.startsWith('data:') ? item.src : resources.get(item.src) ?? await source.media?.read(item.src)
        if (!data) throw new Error('无法嵌入媒体「' + item.title + '」。')
        if (!item.src.startsWith('data:')) resources.set(item.src, data)
        slide.addMedia({ ...frame, type: item.tag, data, extn: item.extension, objectName: item.title, cover: item.cover })
        embedded++
      } else if (item.kind === 'image') {
        slide.addImage({ ...frame, data: item.data, objectName: item.title })
      } else {
        slide.addText(item.text, { ...frame, fontFace: item.font, fontSize: item.size * sy * 72,
          color: item.color, bold: item.bold, italic: item.italic, margin: 0, valign: 'middle',
          charSpacing: item.spacing * sx * 72,
          underline: item.underline ? { style: 'sng' } : undefined, strike: item.strike,
          shadow: item.shadow && { ...item.shadow, type: 'outer', offset: item.shadow.offset * sy * 72, blur: item.shadow.blur * sy * 72 },
          lang: /\p{Script=Han}/u.test(item.text) ? 'zh-CN' : undefined,
          wrap: item.multiline, fit: 'shrink', paraSpaceAfter: 0, paraSpaceBefore: 0 })
      }
    }
  }
  if (embedded) warnings.push('已嵌入 ' + embedded + ' 项完整媒体。播放由演示软件控制，网页的混音、字幕和触发条件不会带入。')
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
  type RunStyle = Exclude<ConstructorParameters<typeof word.TextRun>[0], string>
  const textRuns = (value: string, style?: RunStyle) => value.split('\n').map((text, i) =>
    new word.TextRun({ ...style, text, break: i ? 1 : undefined }))
  function imageRun(item: Extract<OfficeItem, { kind: 'image' }>) {
    const scale = Math.min(1, (plan.width - 30) * 96 / 25.4 / item.box.w, (plan.height - 30) * 96 / 25.4 / item.box.h)
    return new word.ImageRun({ type: 'png', data: Buffer.from(item.data.split(',')[1]!, 'base64'),
      transformation: { width: Math.round(item.box.w * scale), height: Math.round(item.box.h * scale) } })
  }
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
        runs.push(...textRuns(item.text, {
          underline: item.underline ? {} : undefined, strike: item.strike,
          bold: item.bold, italics: item.italic, font: item.font, size: Math.round(Math.min(30, Math.max(10, item.size * .75)) * 2) }))
      } else if (item.kind === 'image') {
        flush()
        children.push(new word.Paragraph({ children: [imageRun(item)] }))
      } else if (item.kind === 'table') {
        flush()
        children.push(new word.Table({ width: { type: word.WidthType.PERCENTAGE, size: 100 },
          // docx inserts the matching vMerge continuations at their grid columns.
          rows: item.rows.map(row => new word.TableRow({ children: row.map(({ runs, rowSpan, columnSpan }) => {
            const inline: InstanceType<typeof word.TextRun | typeof word.ImageRun>[] = []
            for (const run of runs) {
              if (typeof run === 'string') inline.push(...textRuns(run))
              else inline.push(imageRun(run))
            }
            return new word.TableCell({ rowSpan, columnSpan: columnSpan > 1 ? columnSpan : undefined,
              children: [new word.Paragraph({ children: inline })] })
          }) })) }))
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
    const script = (frame?: OfficeSheet['frames'][number]) => glxOfficeSheetScript(index, format === 'docx', source.media?.types, frame)
    const sheet = await source.read(script())
    const notes = new Set<string>()
    let start = 0
    async function include(frame: OfficeSheet) {
      for (const note of frame.warnings) notes.add(note)
      const offset = start
      for (const item of frame.items) if (item.kind === 'text') {
        item.paragraph += offset
        start = Math.max(start, item.paragraph + 1)
      }
      // An authored sandbox can keep an embedded app out of its parent's
      // document. Read that app in place and retain the original paint order.
      for (const child of frame.frames.reverse()) {
        const view = await source.readFrame?.(child.path, script(child))
        if (!view) { notes.add(child.owner + '的嵌入网页无法单独提取'); continue }
        await include(view)
        frame.items.splice(child.at, 0, ...view.items)
      }
    }
    await include(sheet)
    for (const note of notes) warnings.push('第 ' + (index + 1) + ' 张 · ' + note)
    return sheet
  }
  const bytes = format === 'docx' ? await handout(plan, read, warnings) : await slides(plan, source, read, warnings)
  return { bytes, warnings }
}
