import type { InputAttachmentReference } from '../../../shared/workbench/attachments'
import { regionNumber, type VisualRegion } from '../../../shared/workbench/visualRegion'
import type { RegionCapture } from '../regions/VisualRegionButton'

type Ref = InputAttachmentReference
export type RegionValue = Ref & { region: VisualRegion & { id: string; number: number } }
export function isDraftRegion(value: Ref): value is RegionValue {
  return !!value.region?.id && !!value.region.number
}
export { regionNumber }

export interface RegionDestination {
  owner: string
  workspaceId?: string
  label: string
  disabled?: boolean
  canReceiveImage?: boolean
  attachments: readonly Ref[]
  text: string
  report(message: string): void
  onChange(next: Ref[], previous: readonly Ref[]): void
  onLocation?(id: string, location?: VisualRegion): void
}

export interface RegionSlot {
  id: string; number: number; pinned: boolean; ref?: RegionValue; pending?: boolean
}

// The visible composers share only their transfer targets and in-flight captures.
// Completed references live in the existing conversation drafts.
const mounted = new Map<string, RegionDraftModel>()
// A draft can lose its highest numbered chip while the prompt still refers to it.
// Keep just the last issued number while its composer is away, never its text or pictures.
const detachedNumbers = new Map<string, number>()
const marks = (text: string) => new Set(text.match(/[①-⑳]|〔选区\d+〕/gu))
type Job = { id: string; number?: number; pinned: boolean; to: RegionDraftModel; delivery: RegionCapture['delivery'] }
const jobs = new Map<string, Job>()
export function pendingRegionDraft(workspaceId: string, owner: string) {
  return [...jobs.values()].find(job => job.to.props.owner === owner && job.to.props.workspaceId === workspaceId)?.to
}
const listeners = new Set<() => void>()
let version = 0
export function observeRegions(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export const regionVersion = () => version
const publish = () => { version++; for (const notify of listeners) notify() }

export class RegionDraftModel {
  private high = 0
  private restored = new Set<string>()
  private current = new Map<string, RegionValue>()
  constructor(public props: RegionDestination, readonly close: () => void) { this.sync(props) }
  sync(props: RegionDestination) {
    this.props = props
    this.current = new Map(props.attachments.filter(isDraftRegion).map(ref => [ref.region.id, ref]))
    // Only infer lost labels when loading a numbered draft. A fresh instruction
    // such as “照①改②” may be typed before the first capture.
    if (!this.high && this.current.size) this.restored = marks(props.text)
    for (const { region } of this.current.values()) this.high = Math.max(this.high, region.number)
    if (!props.text && !this.current.size && !this.pending.length) { this.high = 0; this.restored.clear() }
  }
  mount() {
    const key = JSON.stringify([this.props.workspaceId, this.props.owner])
    mounted.set(key, this)
    for (const job of jobs.values()) if (job.to.props.owner === this.props.owner && job.to.props.workspaceId === this.props.workspaceId) {
      job.to = this
      if (job.number) this.high = Math.max(this.high, job.number)
    }
    if (this.props.text || this.current.size || this.pending.length)
      this.high = Math.max(this.high, detachedNumbers.get(key) ?? 0)
    detachedNumbers.delete(key)
    publish()
    return () => {
      if (mounted.get(key) !== this) return
      mounted.delete(key)
      if (this.high && (this.props.text || this.current.size || this.pending.length)) detachedNumbers.set(key, this.high)
      publish()
    }
  }
  get pending() { return [...jobs.values()].filter(job => job.to === this) }
  notify() { publish() }
  get issued() { return this.high }
  get missing() {
    const present = new Set(this.slots.map(slot => regionNumber(slot.number)))
    return [...marks(this.props.text)].filter(mark => !present.has(mark) && (this.restored.has(mark)
      || (mark.length === 1 ? mark.codePointAt(0)! - 0x245f : Number(mark.slice(3, -1))) <= this.high))
  }
  get slots(): RegionSlot[] {
    const slots = new Map<string, RegionSlot>()
    for (const [id, ref] of this.current) slots.set(id, { id, ref, number: ref.region.number, pinned: !!ref.region.pinned })
    for (const job of this.pending) if (job.number !== undefined) {
      slots.set(job.id, { id: job.id, number: job.number, pinned: job.pinned, ref: this.current.get(job.id), pending: true })
    }
    return [...slots.values()].sort((a, b) => a.number - b.number)
  }
  get peers() {
    return [...mounted.values()].filter(other => other !== this && !other.props.disabled
      && other.props.workspaceId === this.props.workspaceId && other.slots.length)
  }
  private commit(refs: Ref[]) {
    const before = this.props.attachments
    this.sync({ ...this.props, attachments: refs })
    this.props.onChange(refs, before)
    publish()
  }
  private put(ref: RegionValue) {
    const refs = this.props.attachments.filter(value => value.region?.id !== ref.region.id)
    const insert = refs.findIndex(value => isDraftRegion(value) && value.region.number > ref.region.number)
    refs.splice(insert < 0 ? refs.length : insert, 0, ref)
    this.commit(refs)
  }
  private next() {
    // A persisted draft can outlive the in-memory counter. Don't silently bind a
    // new image to a now missing number that is still in the user's instruction.
    while (this.restored.has(regionNumber(this.high + 1))) this.high++
    return ++this.high
  }
  capture({ id, result, delivery }: RegionCapture) {
    const previous = this.slots.find(slot => slot.id === id)
    // Text-only hits become normal document references. They have no screenshot to number or transfer.
    const job: Job = { id, number: delivery === 'image' ? previous?.number ?? this.next() : undefined,
      pinned: previous?.pinned ?? false, to: this, delivery }
    jobs.set(id, job)
    publish()
    void result.then(async ({ bytes, region }) => {
      if (jobs.get(id) !== job) return
      if (job.number === undefined) {
        if (!job.to.props.onLocation) throw new Error('此处不能使用文字定位。')
        job.to.props.onLocation(id, { ...region, id })
        return
      }
      const api = window.desktopAPI?.attachments
      if (!api) throw new Error('当前助手无法接收选区。')
      const image = await api.receive({ requestId: crypto.randomUUID(), name: '画面选区 ' + region.crop.width + '×' + region.crop.height + '.png',
        bytes, source: 'paste', mediaType: 'image/png' })
      if (jobs.get(id) !== job) return
      const rep = image.representations.find(item => item.kind === 'image')
      if (!rep) throw new Error('选区图片无法读取，请重新选取。')
      job.to.put({ attachmentId: image.id, representationId: rep.id, role: 'reference', delivery: 'inline',
        region: { ...region, id, number: job.number, pinned: job.pinned } })
    }).catch(reason => {
      if (jobs.get(id) === job) job.to.props.report(reason instanceof Error ? reason.message : '选区未能加入消息。')
    }).finally(() => {
      if (jobs.get(id) === job) { jobs.delete(id); publish() }
    })
  }
  pin(id: string, pinned = true) {
    const pending = jobs.get(id)
    if (pending?.to === this) { pending.pinned = pinned; publish() }
    const ref = this.current.get(id)
    if (ref) this.put({ ...ref, region: { ...ref.region, pinned } })
  }
  exclude(id: string, index: number) {
    const ref = this.current.get(id)
    if (ref) this.put({ ...ref, region: { ...ref.region, candidates: ref.region.candidates.filter((_, i) => i !== index) } })
  }
  remove(id?: string) {
    for (const job of this.pending) if (!id || job.id === id) jobs.delete(job.id)
    if (id && !this.current.has(id)) this.props.onLocation?.(id)
    const next = this.props.attachments.filter(ref => !isDraftRegion(ref) || id && ref.region.id !== id)
    if (next.length !== this.props.attachments.length) this.commit(next)
    else publish()
  }
  moveHere(from: RegionDraftModel, id: string) {
    const item = from.slots.find(slot => slot.id === id)
    if (!item || !this.peers.includes(from) || this.props.disabled || this.props.canReceiveImage === false) return
    const job = jobs.get(id)
    if (job && job.delivery === 'location') return
    const number = this.next()
    if (job) { job.to = this; job.number = number }
    if (item.ref) this.put({ ...item.ref, region: { ...item.ref.region, number } })
    from.remove(id)
    from.close()
    return regionNumber(item.number) + ' → ' + regionNumber(number)
  }
  reuse(refs: readonly Ref[], originMessage: string) {
    if (this.props.disabled || this.props.canReceiveImage === false) {
      this.props.report('请在可以接收图片的助手中再引用选区。'); return
    }
    for (const ref of refs) if (ref.region) {
      this.put({ ...ref, role: 'reference', delivery: 'inline',
        region: { ...ref.region, originMessage, pinned: true, id: crypto.randomUUID(), number: this.next() } })
    }
  }
}
