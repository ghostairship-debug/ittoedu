import type { HostImageInput } from '../../../core/tools/imageResource'
import { wordImageSize } from '../../../shared/workbench/docxAdvancedEditing'
import { officeEditContentSchema, type OfficeAgentEditContent, type OfficeContentInspection, type OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { officeObjectEditSchema, type OfficeAgentObjectEdit, type OfficeObjectEdit, type OfficeObjectSourceInspection } from '../../../shared/workbench/officeObjectEdit'
import { getImageDecoder } from '../imageDecoder'

export type OfficeImageReader = (source: string) => Promise<HostImageInput | null>
type Part = { part: string; partVersion: string }
type ObservedPptxTargets = Array<Part & { sourceIndex?: number; charts?: Map<string, Part>; notesPart?: string; notesVersion?: string }>
export type OfficeTargets = { slides?: ObservedPptxTargets; parts?: Map<string, string> }

/** Retain only identifiers from the observed revision, never a second slide model. */
export function rememberOfficeTargets(targets: OfficeTargets, inspection: OfficeContentInspection | OfficeObjectSourceInspection) {
  if ('packagePart' in inspection || 'packageParts' in inspection) {
    const parts = targets.parts ??= new Map()
    for (const { part, partVersion } of 'packagePart' in inspection ? [inspection.packagePart] : inspection.packageParts)
      parts.set(part, partVersion)
  } else if (inspection.format === 'pptx' && 'target' in inspection) {
    const slides = targets.slides ??= []
    const { slide, part, partVersion } = inspection.target
    slides[slide] ??= { part, partVersion }
  } else if (inspection.format === 'pptx') targets.slides = inspection.slides.map(({ part, partVersion, sourceIndex, shapes, notesPart, notesVersion }) => {
    const charts = new Map<string, Part>()
    for (const { shapeId, chart } of shapes) if (chart) charts.set(shapeId, { part: chart.part, partVersion: chart.partVersion })
    return { part, partVersion, charts, notesPart, notesVersion, ...(sourceIndex !== undefined && { sourceIndex }) }
  })
}

export function resolveOfficeObjectEdit(content: OfficeAgentObjectEdit, observed?: OfficeTargets): OfficeObjectEdit {
  if ('packagePart' in content) {
    const { part } = content.packagePart
    const partVersion = content.packagePart.partVersion ?? observed?.parts?.get(part)
    if (!partVersion) throw new Error('尚未观察到目标部件，请用 office.inspect 读取该部件。')
    return officeObjectEditSchema.parse({ ...content, packagePart: { part, partVersion } })
  }
  if (content.format !== 'pptx') return content
  const { target } = content, slide = observed?.slides?.[target.slide]
  if (slide?.sourceIndex !== undefined && !target.part) throw new Error('原件缺页，请用已读取的 part 确认目标。')
  const part = target.part ?? slide?.part, partVersion = target.partVersion ?? slide?.partVersion
  if (!part || !partVersion) throw new Error('尚未读取目标幻灯片，请用 office.inspect 读取目标对象。')
  return { ...content, target: { ...target, part, partVersion } }
}

/** Resolve the short tool request only after authorization. The native writer
 * still receives and validates the full preconditions and original image bytes. */
export async function resolveOfficeEdit(content: OfficeAgentEditContent | OfficeEditContent, slides?: ObservedPptxTargets,
  readImage?: OfficeImageReader): Promise<OfficeEditContent> {
  if (content.format === 'xlsx') return content
  const images = new Map<string, HostImageInput>()
  const edits = []
  for (const edit of content.edits) {
    let image: HostImageInput | undefined
    if ('source' in edit) {
      image = images.get(edit.source) ?? await readImage?.(edit.source) ?? undefined
      if (!image) throw new Error('图片来源不可用，请使用当前任务已授权的图片 source 或 resource。')
      images.set(edit.source, image)
    }
    if (edit.type === 'insertImage' && image) {
      if (image.mimeType !== 'image/png' && image.mimeType !== 'image/jpeg') throw new Error('Word 行内图片支持 PNG 或 JPEG。')
      const size = edit.width !== undefined && edit.height !== undefined ? { width: edit.width, height: edit.height }
        : wordImageSize(await getImageDecoder()(image.bytes).metadata(), edit.width, edit.height)
      edits.push({ ...edit, ...size, name: edit.name ?? (image.filename.slice(0, 200) || '图片'),
        mime: image.mimeType, base64: Buffer.from(image.bytes).toString('base64') })
      continue
    }
    if (!('slide' in edit)) { edits.push(edit); continue }
    const slide = slides?.[edit.slide]
    if (slide?.sourceIndex !== undefined && !edit.part) throw new Error('原件缺页，请用已读取的 part 确认目标。')
    const part = edit.part ?? slide?.part, partVersion = edit.partVersion ?? slide?.partVersion
    if ((!part || !partVersion) && edit.type !== undefined && edit.type !== 'text')
      throw new Error('尚未读取目标幻灯片，请用 office.inspect 读取该版本的内容。')
    if (edit.type === 'notes') {
      const notesPart = edit.notesPart ?? slide?.notesPart, notesVersion = edit.notesVersion ?? slide?.notesVersion
      if (!notesPart || !notesVersion) throw new Error('未读取到该页的演讲者备注正文，请用 office.inspect 核对备注。')
      edits.push({ ...edit, part, partVersion, notesPart, notesVersion })
    } else if (edit.type === 'chartValue') {
      const chart = slide?.charts?.get(edit.shapeId)
      const chartPart = edit.chartPart ?? chart?.part, chartVersion = edit.chartVersion ?? chart?.partVersion
      if (!chartPart || !chartVersion) throw new Error('未找到已读取的图表，请用 office.inspect 核对页面和对象。')
      edits.push({ ...edit, part, partVersion, chartPart, chartVersion })
    } else if (edit.type === 'replaceImage' && image) {
      if (!['image/png', 'image/jpeg', 'image/gif'].includes(image.mimeType)) throw new Error('PPT 换图支持 PNG、JPEG 或 GIF。')
      edits.push({ ...edit, part, partVersion, image: { contentType: image.mimeType, base64: Buffer.from(image.bytes).toString('base64') } })
    } else edits.push({ ...edit, part, partVersion })
  }
  return officeEditContentSchema.parse({ format: content.format, ...(content.format === 'pptx' && content.chartText && { chartText: content.chartText }), edits })
}
