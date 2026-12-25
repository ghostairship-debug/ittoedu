import { createHash } from 'node:crypto'
import type { ModelChatMessage, ModelJsonObject } from '../../../shared/workbench/modelProvider'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'
import { imageDerivativePlan, imageDerivativeTraits } from '../../../shared/imageDerivative'
import { getImageDecoder } from '../imageDecoder'
import { diagnosticLog } from '../../diagnosticLog'
import { historicalImageBytes } from './observationModelInput'

interface ImagePart {
  type: 'image_url'
  image_url: { url: string; detail?: 'auto' | 'low' | 'high' }
}
interface OriginalPosition { sourceId: string; imageIndex: number }
interface Capture { key: string; position: OriginalPosition; note?: ModelJsonObject }
// Only parts produced from a host-marked automatic overview participate.
// The tag never enters a provider request or grants access to a resource.
const captures = new WeakMap<object, Capture>()
function frameReference(position: OriginalPosition, same?: Capture): ModelJsonObject {
  const label = same ? '原图同已送捕获 ' + JSON.stringify(same.position) : '已消费的历史画面'
  return { type: 'text', text: label + '。原图按来源回读 ' + JSON.stringify({
    source: 'history', sourceId: position.sourceId, imageIndexes: [position.imageIndex] }) }
}

/** Read the last host image without rebuilding any part of the sent prefix. */
export function latestObservationCapture(messages: readonly ModelChatMessage[]): Capture | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const { content } = messages[i]!
    if (!Array.isArray(content)) continue
    for (let j = content.length - 1; j >= 0; j--) {
      const part = content[j]
      const frame = part && typeof part === 'object' && captures.get(part)
      if (frame) return frame
    }
  }
}

/** Only a budget rebuild may replace images in a previously sent prefix. */
export function compactObservationWindow(messages: readonly ModelChatMessage[]) {
  const latest = latestObservationCapture(messages)
  return { messages: foldObservations(messages, frame => frame !== latest), latest }
}

/** With a predecessor, only deduplicate new suffix images matching its pixels. */
export function observationWindow(messages: readonly ModelChatMessage[], prior?: Capture) {
  if (!prior) return compactObservationWindow(messages)
  return { messages: foldObservations(messages, frame => frame.key === prior.key, prior), latest: prior }
}

function foldObservations(messages: readonly ModelChatMessage[], fold: (frame: Capture) => boolean, prior?: Capture) {
  return messages.map(message => {
    if (!Array.isArray(message.content)) return message
    let content: ModelJsonObject[] | undefined
    for (const part of message.content) {
      const frame = part && typeof part === 'object' && captures.get(part)
      if (!frame || !fold(frame)) continue
      content ??= message.content.slice() as ModelJsonObject[]
      content[content.indexOf(part as unknown as ModelJsonObject)] = frameReference(frame.position, prior)
      if (frame.note) content = content.filter(item => item !== frame.note)
    }
    return content ? { ...message, content } : message
  })
}
export interface ModelImageFacts {
  /** Identifies these derived pixels; it is not a new file or a read authority. */
  resourceId: string
  mimeType: string
  width: number
  height: number
  byteLength: number
  original: { digest: string; mimeType: string; width: number; height: number; byteLength: number }
}
interface ProjectedImage { image: ImagePart; facts: ModelImageFacts; cssOverview?: boolean }
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const isImage = (part: unknown): part is ImagePart => !!part && typeof part === 'object'
  && (part as { type?: unknown }).type === 'image_url' && typeof (part as ImagePart).image_url?.url === 'string'

/** A disposable model-window projection of already authorized, host-retained
 * image bytes. It owns no originals, filesystem grants or persistent resources.
 * Keeping the journal intact is what makes file.read restore exact originals
 * after a stop/restart, when a live observation resource may no longer exist. */
export class ExecutionModelImageProjection {
  private readonly cache = new WeakMap<object, { url: string; edge: number; value: Promise<ProjectedImage | null>;
    representation?: { position?: OriginalPosition; parts: ModelJsonObject[] } }>()
  private readonly overviews = new WeakMap<object, { viewport?: ObservationViewport; key: string; documentId?: string }>()
  private readonly historical = new WeakMap<object, ModelJsonObject>()
  /** Only host captures. Supply the measured CSS viewport only for a full, isolated HTML preview. */
  markOverview(message: ModelChatMessage, viewport?: ObservationViewport, documentId?: string) {
    if (Array.isArray(message.content)) for (const part of message.content)
      if (isImage(part)) this.overviews.set(part.image_url, { viewport, documentId,
        key: createHash('sha256').update(part.image_url.url).update(JSON.stringify(viewport ?? null)).digest('hex') })
  }
  /** Batch only spent high-resolution preview frames. Keep the newest high
   * capture per document, every fresh tool result, and all user and history
   * reads. Change the sent prefix only when redundant pixels exceed budget. */
  boundPreviewHistory(messages: ModelChatMessage[], from: number) {
    const lastAssistant = messages.findLastIndex(m => m.role === 'assistant')
    const latest = new Set<string>()
    const pending: { image: ImagePart; position: OriginalPosition }[] = []
    const candidates = new Set<number>()
    let bytes = 0
    for (let i = messages.length - 1; i >= from; i--) {
      const content = messages[i]!.content
      if (!Array.isArray(content)) continue
      const documents: string[] = []
      for (const part of content) {
        if (!isImage(part) || part.image_url.detail !== 'high') continue
        const document = this.overviews.get(part.image_url)?.documentId
        const position = this.positions.get(part.image_url)
        if (!document || !position) continue
        documents.push(document)
        if (i >= lastAssistant || !latest.has(document)) continue
        candidates.add(i)
        if (this.historical.has(part.image_url)) continue
        bytes += part.image_url.url.length
        pending.push({ image: part, position })
      }
      for (const document of documents) latest.add(document)
    }
    if (bytes > historicalImageBytes)
      for (const { image, position } of pending) this.historical.set(image.image_url, frameReference(position))
    for (const i of candidates) {
      const message = messages[i]!
      if (!Array.isArray(message.content) || !message.content.some(p => isImage(p) && this.historical.has(p.image_url))) continue
      messages[i] = { ...message, content: message.content.map(p => isImage(p) ? this.historical.get(p.image_url) ?? p : p) }
    }
  }
  private positions = new WeakMap<object, OriginalPosition>()
  private originals?: readonly ModelChatMessage[]
  private indexed = 0
  constructor(private readonly options: {
    prepare?(bytes: Uint8Array, mimeType: string, signal?: AbortSignal, edge?: number, overview?: boolean, viewport?: ObservationViewport): Promise<ProjectedImage | null>
    onFailure?(error: unknown): void | Promise<void>
  } = {}) {}

  async project(messages: readonly ModelChatMessage[], input: {
    runId: string
    originals: readonly ModelChatMessage[]
    signal?: AbortSignal
    /** Keep explicit attachment representations stable across turns. */
    originalMessages?: ReadonlySet<ModelChatMessage>
    /** Earlier parts are replaced by an accepted compacted prefix. */
    reuseFrom?: number
  }): Promise<ModelChatMessage[]> {
    input.signal?.throwIfAborted()
    if (input.originals !== this.originals || this.indexed > input.originals.length) {
      this.originals = input.originals; this.indexed = 0; this.positions = new WeakMap()
    }
    for (; this.indexed < input.originals.length; this.indexed++) {
      const message = input.originals[this.indexed]
      if (!Array.isArray(message?.content)) continue
      let imageIndex = 0
      for (const part of message.content) if (isImage(part)) {
        this.positions.set(part.image_url, { sourceId: `run:${input.runId}:${this.indexed}`, imageIndex: imageIndex++ })
      }
    }
    const result: ModelChatMessage[] = []
    // Only match raw pixels still in this very window, in forward order.
    // Appending a later capture cannot rewrite the reference or its first frame.
    const seen = new Map<string, Capture>()
    for (const [index, message] of messages.entries()) {
      input.signal?.throwIfAborted()
      if (!Array.isArray(message.content) || input.originalMessages?.has(message)) { result.push(message); continue }
      let changed = false
      const content: ModelJsonObject[] = []
      for (const part of message.content) {
        input.signal?.throwIfAborted()
        if (!isImage(part)) { content.push(part as ModelJsonObject); continue }
        const position = this.positions.get(part.image_url)
        const overview = this.overviews.get(part.image_url)
        // A full-detail host capture can satisfy a later identical overview
        // in this window. Never fold, resize or cache it as an automatic preview.
        if (part.image_url.detail === 'high') {
          if (position && overview && index >= (input.reuseFrom ?? 0))
            seen.set(overview.key, { key: overview.key, position })
          content.push(part as unknown as ModelJsonObject)
          continue
        }
        let capture: Capture | undefined
        if (position && overview && part.image_url.detail !== 'low' && index >= (input.reuseFrom ?? 0)) {
          const same = seen.get(overview.key)
          if (same && same.position.sourceId !== position.sourceId) {
            content.push(frameReference(position, same))
            changed = true
            continue
          }
          capture = { key: overview.key, position }
          seen.set(overview.key, capture)
          captures.set(part, capture)
        }
        const edge = part.image_url.detail === 'low' ? 768 : 2048
        let cached = this.cache.get(part.image_url)
        if (!cached || cached.url !== part.image_url.url || cached.edge !== edge) {
          const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(part.image_url.url)
          if (!match) { content.push(part as ModelJsonObject); continue }
          const viewport = position && part.image_url.detail !== 'low' ? overview?.viewport : undefined
          const value = (this.options.prepare ?? prepareModelImage)(Buffer.from(match[2]!, 'base64'), match[1]!, input.signal, edge,
            this.overviews.has(part.image_url), viewport).catch(async error => {
            input.signal?.throwIfAborted()
            if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') throw error
            // This is optional transport preparation, not a new image-admission
            // gate. Its failure must keep the previous original-byte path usable.
            try {
              if (this.options.onFailure) await this.options.onFailure(error)
              else await diagnosticLog.append({ source: 'main', message: '模型观察图派生未完成，保留原图',
                details: { code: 'model-image-projection-failed', reason: error instanceof Error ? error.message : String(error) } })
            } catch { /* A diagnostic failure cannot replace the original. */ }
            input.signal?.throwIfAborted()
            return null
          })
          cached = { url: part.image_url.url, edge, value }
          this.cache.set(part.image_url, cached)
          void value.catch(() => { if (this.cache.get(part.image_url)?.value === value) this.cache.delete(part.image_url) })
        }
        if (cached.representation && cached.representation.position === position) {
          content.push(...cached.representation.parts)
          changed = true
          continue
        }
        const projected = await cached.value
        input.signal?.throwIfAborted()
        if (!projected) { content.push(part as ModelJsonObject); continue }
        const originalRead = position && { source: 'history', sourceId: position.sourceId, imageIndexes: [position.imageIndex] }
        const { width, height, mimeType, byteLength } = projected.facts
        const note = projected.cssOverview && originalRead
          ? '模型观察图的表示信息' + JSON.stringify({ width, height, mimeType, byteLength, originalRead, notice: '按 CSS 视口缩放并有损压缩。用 file.read 传 originalRead 中的参数取原图。' })
          : '模型观察图的表示信息（上一回执仍描述原图；不改变捕获身份、元素句柄或权限）：'
            + JSON.stringify({ ...projected.facts, originalRead,
              notice: (mimeType === 'image/webp' ? '布局预览使用有损压缩。' : '') + (originalRead ? '需要细节时用 file.read 传 originalRead 中的参数取原图。' : '') })
        const represented: ModelJsonObject[] = [{ type: 'text', text: note },
          { ...projected.image, image_url: { ...projected.image.image_url,
            ...(part.image_url.detail ? { detail: part.image_url.detail } : {}) } } as unknown as ModelJsonObject]
        // Count the complete transport representation, including its mandatory
        // metadata/read address. Re-encoding a compact original can otherwise
        // save a few image bytes while making the actual request larger.
        if (Buffer.byteLength(JSON.stringify(represented)) >= Buffer.byteLength(JSON.stringify([part]))) {
          content.push(part as ModelJsonObject); continue
        }
        if (capture) captures.set(represented[1]!, { ...capture, note: represented[0] })
        cached.representation = { position, parts: represented }
        content.push(...represented)
        changed = true
      }
      result.push(changed ? { ...message, content } : message)
    }
    return result
  }
}

/** Uses the app's existing lazy native decoder and derivative sizing rule.
 * Unclassified text/diagrams retain a lossless carrier; no photo classifier or
 * paid request is involved. Animated/vector originals keep their semantics. */
export async function prepareModelImage(bytes: Uint8Array, mimeType: string, signal?: AbortSignal, edge = 2048, overview = false,
  viewport?: ObservationViewport): Promise<ProjectedImage | null> {
  signal?.throwIfAborted()
  const traits = imageDerivativeTraits(bytes, mimeType)
  if (traits.animated || mimeType === 'image/svg+xml') return null
  const decoder = getImageDecoder()
  const original = Buffer.from(bytes), metadata = await decoder(original, { failOn: 'error' }).metadata()
  signal?.throwIfAborted()
  const actual = ({ png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
    heif: 'image/heif', tiff: 'image/tiff' } as Record<string, string>)[metadata.format ?? '']
  if (!actual || actual !== mimeType || !metadata.width || !metadata.height)
    throw new Error('模型观察图的实际格式或尺寸与原资源不一致')
  if ((metadata.pages ?? 1) > 1) return null
  const swapped = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8
  const size = { width: swapped ? metadata.height : metadata.width, height: swapped ? metadata.width : metadata.height }
  // Check decoded pixels, not the DIP size in a native capture receipt. Never stretch a clipped frame.
  const cssOverview = !!viewport && overview && mimeType === 'image/png'
    && [viewport.width, viewport.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= edge)
    && size.width > viewport.width && size.height > viewport.height && size.width * viewport.height === size.height * viewport.width
  const plan = cssOverview ? { ...viewport, resized: true }
    : imageDerivativePlan(size, mimeType, traits, { width: edge, height: edge, dpr: 1, fit: 'contain', quality: 'detail' })
  // Use a compact working copy from the very first overview. Keep the
  // viewport resolution and lossless source for details or pixel inspection.
  const pipeline = decoder(original, { failOn: 'error' }).rotate()
    .resize({ width: plan.width, height: plan.height, fit: 'inside', withoutEnlargement: true })
  const imageType = overview ? 'image/webp' : 'image/png'
  const output = await (overview ? pipeline.webp({ quality: 92, smartSubsample: true })
    : pipeline.png({ compressionLevel: 9, adaptiveFiltering: true })).toBuffer({ resolveWithObject: true })
  signal?.throwIfAborted()
  // Do not enlarge a compact, correctly oriented source just to rename it.
  if (!plan.resized && (!metadata.orientation || metadata.orientation === 1)
    && (mimeType === 'image/png' || mimeType === 'image/jpeg') && output.data.byteLength >= bytes.byteLength) return null
  const facts: ModelImageFacts = { resourceId: `model-image:${hash(output.data)}`, mimeType: imageType,
    width: output.info.width, height: output.info.height, byteLength: output.data.byteLength,
    original: { digest: `sha256:${hash(bytes)}`, mimeType, width: size.width, height: size.height, byteLength: bytes.byteLength } }
  return { image: { type: 'image_url', image_url: { url: `data:${facts.mimeType};base64,${output.data.toString('base64')}` } }, facts, cssOverview }
}
