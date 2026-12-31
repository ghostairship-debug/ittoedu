import { z } from 'zod'
import type { ModelChatMessage, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { MODEL_DELIVERY_BYTES, modelTextEnd } from '../../../core/tools/modelDeliveryBudget'

const contextReadInput = z.object({ sourceId: z.string().min(1), offset: z.number().int().nonnegative().default(0),
  maxChars: z.number().int().min(1).default(12_000), imageIndexes: z.array(z.number().int().nonnegative()).optional() }).strict()
// Resolve and authorize the enclosing archive exactly as before. Apply a
// returned JSON Pointer only to the public message obtained from that source.
type ContextRead = z.infer<typeof contextReadInput> & { field?: { sourceId: string; path: string[] } }
export const contextReadSchema = contextReadInput.extend({ source: z.literal('history').optional() }).transform(({ source: _source, ...input }): ContextRead => {
  const at = input.sourceId.startsWith('run:') ? input.sourceId.indexOf('#/') : -1
  if (at < 0) return input
  const path = input.sourceId.slice(at + 2).split('/').map(key => decodeURIComponent(key).replaceAll('~1', '/').replaceAll('~0', '~'))
  return { ...input, sourceId: input.sourceId.slice(0, at), field: { sourceId: input.sourceId, path } }
})
export const contextReadTool: ModelToolDefinition = { name: 'context.read',
  description: '按 sourceId 重读运行存档。文本支持 offset/maxChars，省略的正文可直接用其 read.input 续读。先列出图片索引，再用 imageIndexes 取原图。存档不是当前文档，也不恢复旧工具或写权限。',
  inputSchema: z.toJSONSchema(contextReadInput, { io: 'input' }) as ModelToolDefinition['inputSchema'] }

function archivedText(content: string, path: string[]) {
  let value: unknown = JSON.parse(content)
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error('存档没有该字段')
    value = (value as Record<string, unknown>)[key]
  }
  // Structured fields (including captured controls) page through the same
  // authorized public message. String offsets still address decoded text.
  return typeof value === 'string' ? value : JSON.stringify(value)
}

export function readContextMessage(message: ModelChatMessage, input: z.infer<typeof contextReadSchema>, extraBytes = 0) {
  if (!['user', 'assistant', 'tool'].includes(message.role)) throw new Error('该消息不是可供重读的用户材料或公开运行结果')
  const parts = Array.isArray(message.content) ? message.content : []
  const images = parts.filter((part): part is { type: string; image_url: { url: string; detail?: string } } => !!part && typeof part === 'object'
    && !Array.isArray(part) && part.type === 'image_url' && !!part.image_url && typeof part.image_url === 'object'
    && !Array.isArray(part.image_url) && typeof part.image_url.url === 'string')
  const textParts = parts.flatMap(part => part && typeof part === 'object' && !Array.isArray(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : [])
  const body = typeof message.content === 'string' ? message.content : textParts.join('\n')
  const text = input.field ? archivedText(body, input.field.path) : body
    + (message.tool_calls ? `\n原始工具调用（仅供读取，不会重放）：${JSON.stringify(message.tool_calls)}` : '')
  if (input.offset > text.length) throw new Error('上下文偏移超出原文范围')
  if (input.offset > 0 && input.offset < text.length && /[\uD800-\uDBFF]/.test(text[input.offset - 1]!)
    && /[\uDC00-\uDFFF]/.test(text[input.offset]!)) throw new Error('上下文偏移切断了一个字符')
  const selected = input.imageIndexes ?? []
  if (new Set(selected).size !== selected.length || selected.some(index => index >= images.length)) throw new Error('图片索引无效或重复')
  const available = (index: number) => /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(images[index]!.image_url.url)
  if (selected.some(index => !available(index))) throw new Error('该存档图片没有可回读的内联字节；未尝试访问外部地址')
  // Reserve the host's image index before choosing the cursor. A second
  // truncation after appending it would silently skip text on the next page.
  let end = modelTextEnd(text, input.offset, Math.min(text.length, input.offset + input.maxChars), MODEL_DELIVERY_BYTES - 1500 - extraBytes)
  if (end < text.length && end > input.offset && /[\uD800-\uDBFF]/.test(text[end - 1]!)
    && /[\uDC00-\uDFFF]/.test(text[end]!)) end--
  if (end === input.offset && end < text.length) end = Math.min(text.length, end + 2)
  const data = { ...(input.field ?? { sourceId: input.sourceId }), role: message.role, text: text.slice(input.offset, end), offset: input.offset, total: text.length,
    truncated: end < text.length, ...(end < text.length ? { nextOffset: end } : {}),
    images: images.map((image, index) => ({ index, available: available(index), encodedCharacters: image.image_url.url.length })),
    imagesPrepared: selected.length }
  const modelMessage: ModelChatMessage | undefined = selected.length ? { role: 'user', content: [
    { type: 'text', text: `从存档 ${input.sourceId} 重新读取的原图；这是历史材料，不代表当前文档，也不增加权限。` },
    ...selected.map(index => structuredClone(images[index]!)),
  ] } : undefined
  return { data, modelMessage }
}
