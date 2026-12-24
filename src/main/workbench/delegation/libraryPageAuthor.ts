import { posix } from 'node:path'
import { pageSource } from '../../../shared/html/htmlReplyCandidates'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { WorkflowMaterialInput } from '../../../shared/workbench/workflowDiscovery'
import { getImageDecoder } from '../imageDecoder'
import { hasMaterialPlaceholder, imageResultRewriter } from '../images/imageResultSources'

type ProjectedSlot = Omit<WorkflowMaterialInput, 'source' | 'workbook'> & { imageIndex?: number }

/** Only the Studio compiler's frozen projection can link a slot to a delegated source. */
export function libraryPageSlots(provided: unknown): ProjectedSlot[] | undefined {
  const items = (provided as { materials?: ProjectedSlot[] } | undefined)?.materials
  if (Array.isArray(items) && items.length && items.every(item => item?.slot && item.sourceVersion
    && (item.fields || item.records || item.imageIndex !== undefined))) return items
}

function pageReply(text: string) {
  const reply = text.trim()
  const body = reply.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i)?.[1] ?? reply
  if (!body.startsWith('{')) return { content: pageSource(text) }
  const envelope = JSON.parse(body)
  if (typeof envelope.content !== 'string') throw new Error('交稿缺少网页正文')
  return { content: pageSource(envelope.content), steps: envelope.steps as unknown }
}

/** Keep the image bytes and version pins in Main. A slot is consumed only at an actual image URL. */
export async function prepareLibraryPage(entry: string, slots: ProjectedSlot[], references: readonly string[],
  sources: readonly PreparedTaskSource[]) {
  const images = new Map<string, { url: string; width: number; height: number }>()
  const previews = new Map<string, string>()
  const projection = []
  for (const { slot, fields, records, keyColumn, sourceVersion, imageIndex, preview } of slots) {
    if (imageIndex === undefined) {
      projection.push({ slot, fields, keyColumn, records })
      continue
    }
    const reference = references[imageIndex]
    const matches = sources.filter(item => item.source === reference)
    const image = matches[0]
    if (!reference || matches.length !== 1 || image.version !== sourceVersion)
      throw new Error('「' + slot + '」图片来源或版本已改变，请重新选择材料')
    const id = 'image' + (imageIndex + 1)
    if (preview) previews.set(reference, 'cw-result:' + id)
    if (!images.has(id)) {
      const { width, height, format } = await getImageDecoder()(image.bytes).metadata()
      if (!width || !height || !['png', 'jpeg', 'webp', 'gif'].includes(format))
        throw new Error('「' + slot + '」无法作为网页图片使用')
      // The job seals these relative files with the HTML. GLX retains the original;
      // only the standalone publisher converts that sealed group into data URLs.
      const relative = posix.relative(posix.dirname(entry), image.name.replaceAll('\\', '/'))
      const url = relative.split('/').map(encodeURIComponent).join('/')
        .replace(/['()]/g, char => '%' + char.charCodeAt(0).toString(16))
      images.set(id, { url, width, height })
    }
    const { width, height } = images.get(id)!
    projection.push({ slot, ref: 'cw-result:' + id, width, height })
  }
  if (images.size !== references.length || sources.length !== images.size)
    throw new Error('网页材料与已授权的图片清单不一致')
  return {
    projection, previews,
    async assemble(text: string) {
      const reply = pageReply(text)
      const used = new Set<string>()
      const content = await imageResultRewriter(async id => {
        const image = images.get(id)
        if (image) used.add(id)
        return image?.url
      })(reply.content, 'html')
      if (used.size !== images.size || hasMaterialPlaceholder(content))
        throw new Error('网页没有正确使用全部已选图片，请按材料中的 ref 放置图片')
      return { content, steps: reply.steps }
    },
  }
}
