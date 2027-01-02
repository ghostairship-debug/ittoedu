import { createHash } from 'node:crypto'
import { applyTextPatches, type LocatedEdit } from '../../../../core/tools/textPatchMatch'
import type { InputAttachmentReference } from '../../../../shared/workbench/attachments'
import { resolveRelative } from '../../../../shared/html/resourcePath'
import type { AttachmentService } from '../../attachments/AttachmentService'
import { mediaUrlSpans } from '../../images/imageResultSources'
import { attachmentNames } from '../directHtml'
import { dispatchMaterialTool, materialImageSource, readMaterialResource } from '../MaterialReadTools'

type Reference = Pick<InputAttachmentReference, 'attachmentId' | 'representationId'>
type Entry = Reference & { name: string; mediaType: string }
const media = (entry: Entry) => /^(image|audio|video)\//.test(entry.mediaType)

const isPath = (name: string) => /[\\/]/.test(name)
const mediaKey = (url: string) => createHash('sha256').update(url).digest('hex')

function index(entries: Entry[]) {
  const byId = new Map(entries.map(e => [e.attachmentId, e]))
  const names = attachmentNames([...byId.values()])
  const refs = new Map(entries.map(e => [materialImageSource(e.attachmentId, e.representationId), e]))
  return (name: string) => {
    const entry = refs.get(name) ?? byId.get(name) ?? names.get(name)
    if (entry === null) throw new Error('附件重名，请按 attachmentId 指定 ' + name)
    return entry
  }
}

type Read = { start?: number; end?: number; find?: string; cursor?: string }

/** Only explicit user references grant access to the attachment store.
 * A bare original name belongs to this turn. Explicit paths stay in the workspace. */
export class RunAttachments {
  private history?: Promise<ReturnType<typeof index>>
  private readonly current: ReturnType<typeof index>
  private readonly hasMedia: boolean
  private readonly ownedByCurrent = new Set<string>()
  constructor(private service: AttachmentService, private entries: Entry[], private earlier: () => Promise<Entry[]>) {
    this.current = index(entries)
    this.hasMedia = entries.some(media)
  }

  // Frozen Studio graphs have isolated inputs and no provider payload to index.
  static async indexInputs(service: AttachmentService, refs: Iterable<Reference>) {
    return Promise.all(Array.from(refs, async ({ attachmentId, representationId }) => {
      const snapshot = await service.readSnapshot(attachmentId)
      const representation = snapshot.representations.find(r => r.id === representationId)
      if (!representation) throw new Error('附件表示不存在 ' + snapshot.name)
      return { attachmentId, representationId, name: snapshot.name, mediaType: representation.mediaType }
    }))
  }

  includes(ref: Reference) {
    return this.entries.some(e => e.attachmentId === ref.attachmentId && e.representationId === ref.representationId)
  }

  forSources(sources: unknown[]) {
    const selected = this.entries.filter(e => sources.includes(e.attachmentId) || sources.includes(e.name)
      || sources.includes(materialImageSource(e.attachmentId, e.representationId)))
    return new RunAttachments(this.service, selected, async () => [])
  }

  async resolve(name: string) {
    if (isPath(name)) return
    const current = this.current(name)
    if (current) return current
    this.history ??= this.earlier().then(index)
    const entry = (await this.history)(name)
    if (!entry && name.startsWith('material:')) throw new Error('附件不在本次授权范围内')
    return entry
  }

  original(entry: Entry) {
    return this.service.readRepresentation(entry.attachmentId, entry.representationId)
  }

  async read(entry: Entry, p: Read, signal: AbortSignal) {
    const { attachmentId } = entry
    const ids = new Set([attachmentId])
    const input = { attachmentId, cursor: p.cursor }
    const read = p.find
      ? await dispatchMaterialTool(this.service, ids, 'material.find', { ...input, query: p.find }, signal)
      : await dispatchMaterialTool(this.service, ids, 'material.read', { ...input, offset: p.start,
          maxChars: p.end === undefined ? undefined : p.end - (p.start ?? 0) }, signal)
    if ('admittedSourceIds' in read) for (const id of read.admittedSourceIds ?? []) ids.add(id)
    const images = []
    if ('sections' in read.data) for (const section of read.data.sections) {
      if (section.kind !== 'image') continue
      const { source } = section.image as { source: string }
      const media = await readMaterialResource(this.service, ids, source, signal)
      images.push({ type: 'image' as const, mimeType: media.mimeType, data: Buffer.from(media.bytes).toString('base64') })
    }
    return { data: read.data, images }
  }

  private isCurrentAttachmentName(name: string) {
    return this.entries.some(e => e.name === name || e.attachmentId === name
      || materialImageSource(e.attachmentId, e.representationId) === name)
  }

  // Physical bytes live only in the document. The author session remembers
  // the spelling of a URL, never its payload or a second copy of the draft.
  view(source: string, aliases: Record<string, string>) {
    const slots = new Map<string, string>()
    if (!source.includes(';base64,')) return { source, slots }
    const edits: LocatedEdit[] = []
    const spans = mediaUrlSpans(source)
    const occupied = new Set(spans.filter(s => !s.value.startsWith('data:')).map(s => source.slice(s.start, s.end)))
    for (const { start, end, value, css } of spans) {
      if (!/^data:(image|audio|video)\/[^,]+;base64,/.test(value)) continue
      const raw = source.slice(start, end)
      const key = mediaKey(raw)
      let text = aliases[key]
      const bare = text && (css && text.startsWith('url(') && text.endsWith(')') ? text.slice(4, -1).trim() : text)
      // Reserve any name carried by a new attachment in this turn so existing
      // embedded bytes from an earlier turn never shadow this turn's attachment.
      const shadowed = !!bare && this.isCurrentAttachmentName(bare) && !this.ownedByCurrent.has(key)
      if (!text || shadowed || occupied.has(text) || slots.has(text) && slots.get(text) !== raw)
        text = css ? 'url(embedded:' + key + ')' : 'embedded:' + key
      slots.set(text, raw)
      edits.push({ from: start, to: end, text })
    }
    return { source: applyTextPatches(source, edits), slots }
  }

  async bind(source: string, signal: AbortSignal, options: {
    aliases?: Record<string, string>
    slots?: Map<string, string>
    ranges?: { from: number; to: number }[]
  } = {}) {
    const { slots, aliases, ranges } = options
    if (!this.hasMedia && !slots?.size && !source.includes('material:')) return source
    const edits: LocatedEdit[] = []
    const loaded = new Map<string, string>()
    for (const { start, end, value, css } of mediaUrlSpans(source)) {
      const raw = source.slice(start, end)
      const inRange = !ranges || ranges.some(r => start < r.to && end > r.from)
      let text = slots?.get(raw)
      // Newly edited spans referencing a current-turn attachment bind to the new attachment.
      if (text && inRange && !value.startsWith('embedded:') && !isPath(value)) {
        const name = value.startsWith('material:') ? value : resolveRelative('', value)
        if (name && !isPath(name)) {
          const entry = name.startsWith('material:') ? await this.resolve(name) : this.current(name)
          if (entry && media(entry)) text = undefined
        }
      }
      if (!text) {
        if (!inRange) continue
        if (isPath(value)) continue
        const name = value.startsWith('material:') ? value : resolveRelative('', value)
        if (!name || isPath(name)) continue
        const entry = name.startsWith('material:') ? await this.resolve(name) : this.current(name)
        if (!entry || !media(entry)) continue
        const ref = materialImageSource(entry.attachmentId, entry.representationId)
        let url = loaded.get(ref)
        if (!url) {
          const { bytes, mimeType } = await readMaterialResource(this.service, new Set([entry.attachmentId]), ref, signal, 'media')
          url = 'data:' + mimeType + ';base64,' + Buffer.from(bytes).toString('base64')
          loaded.set(ref, url)
        }
        text = css ? 'url(' + url + ')' : url
        const key = mediaKey(text)
        if (!name.startsWith('material:') || this.includes(entry)) this.ownedByCurrent.add(key)
        if (aliases) aliases[key] = raw
      }
      edits.push({ from: start, to: end, text })
    }
    return applyTextPatches(source, edits)
  }
}
