import type { CourseV10DocumentBridge } from '../documents/CourseV10DocumentBridge'
import type { AdvancedDraftRecovery } from '../../shared/workbench/desktop'
import type { AuthoringDraftRecovery, AuthoringDraftWrite, AuthoringRecoveryClaim, DocumentHostAPI, PropertyDraftRecovery } from '../../shared/workbench/desktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { equalComponentValue } from '../../shared/componentValue'
export type { AdvancedDraftRecovery } from '../../shared/workbench/desktop'

export interface AdvancedDraftIssue { documentId: string; epoch: string; message: string }
export interface CourseDraftProvider {
  hasDirty(documentId?: string): boolean
  prepare(documentId: string, mode?: 'apply' | 'preserve'): Promise<AdvancedDraftIssue[]>
  preserve(documentId: string): AdvancedDraftRecovery[]
  /** Applied input can be consumed; a planner-rebased input stays in preserve at its original logical target. */
  restore(documentId: string, record: AdvancedDraftRecovery): 'consumed' | 'adopted' | void
  release(documentId: string): void
}
type Lifecycle = { providers: Map<AdvancedDraftRecovery['kind'], CourseDraftProvider>; listeners: Set<() => void>; pending: Map<string, AdvancedDraftRecovery[]> }
const lifecycles = new WeakMap<CourseV10DocumentBridge, Lifecycle>()
const draftKey = (record: AdvancedDraftRecovery) => JSON.stringify([record.documentId, record.kind, record.key])
/** Providers recompute these diagnostics while retaining the recovered input. */
function draftInput(record: AdvancedDraftRecovery): unknown {
  const payload = record.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const { message: _message, recoveryBlocked: _recoveryBlocked, ...input } = payload
  return input
}
const sameDraftInput = (left: AdvancedDraftRecovery, right: AdvancedDraftRecovery) =>
  left.projectId === right.projectId && draftKey(left) === draftKey(right) && equalComponentValue(draftInput(left), draftInput(right))
function keepPending(value: Lifecycle, record: AdvancedDraftRecovery): void {
  const key = draftKey(record), pending = value.pending.get(key) ?? []
  if (!pending.some(current => sameDraftInput(current, record))) value.pending.set(key, [...pending, record])
}
function providerHasInput(provider: CourseDraftProvider, record: AdvancedDraftRecovery): boolean {
  return provider.preserve(record.documentId).some(current => sameDraftInput(current, record))
}
function restoreProviderInput(provider: CourseDraftProvider, record: AdvancedDraftRecovery): boolean {
  if (providerHasInput(provider, record)) return true
  const restored = provider.restore(record.documentId, record)
  return restored === 'consumed' || providerHasInput(provider, record)
    || restored === 'adopted' && provider.preserve(record.documentId).some(candidate => draftKey(candidate) === draftKey(record))
}
function state(bridge: CourseV10DocumentBridge): Lifecycle {
  let value = lifecycles.get(bridge)
  if (!value) { value = { providers: new Map(), listeners: new Set(), pending: new Map() }; lifecycles.set(bridge, value) }
  return value
}
export function notifyCourseDrafts(bridge: CourseV10DocumentBridge): void { for (const listener of state(bridge).listeners) listener() }
export function registerCourseDraftProvider(bridge: CourseV10DocumentBridge, kind: AdvancedDraftRecovery['kind'], provider: CourseDraftProvider): void {
  const value = state(bridge)
  value.providers.set(kind, provider)
  for (const [key, records] of value.pending) if (records[0]?.kind === kind && records.length === 1) {
    const record = records[0]
    try {
      const current = provider.preserve(record.documentId).filter(candidate => draftKey(candidate) === key)
      if (current.length && !current.every(candidate => sameDraftInput(candidate, record))) continue
      if (restoreProviderInput(provider, record)) value.pending.delete(key)
    } catch { /* Keep raw input when its original target is unavailable. */ }
  }
}
/** Collects the two advanced input owners; all writes still go through their captured Bridge edits. */
export function courseDraftLifecycle(bridge: CourseV10DocumentBridge) {
  const value = state(bridge)
  return {
    subscribe(listener: () => void) { value.listeners.add(listener); return () => { value.listeners.delete(listener) } },
    hasDirty(documentId?: string): boolean {
      return [...value.pending.values()].flat().some(record => !documentId || record.documentId === documentId)
        || [...value.providers.values()].some(provider => provider.hasDirty(documentId))
    },
    async prepare(documentId: string, mode: 'apply' | 'preserve' = 'apply'): Promise<{ ready: boolean; issues: AdvancedDraftIssue[] }> {
      const issues: AdvancedDraftIssue[] = []
      for (const provider of value.providers.values()) issues.push(...await provider.prepare(documentId, mode))
      // Pending records already belong to this recovery owner. Their presence is
      // not unfinished activity in an unrelated editor, and preservation below
      // keeps every alternative until its original owner explicitly adopts it.
      return { ready: !issues.length, issues }
    },
    preserve(documentId: string): AdvancedDraftRecovery[] {
      const target = bridge.captureOwnedTarget(documentId)
      return [...value.providers.values()].flatMap(provider => provider.preserve(documentId))
        .concat([...value.pending.values()].flat().filter(record => record.documentId === documentId))
        .map(record => ({ ...record, documentId, epoch: target.epoch, projectId: target.project.id }))
    },
    restore(documentId: string, records: readonly AdvancedDraftRecovery[]): { restored: number; adopted: AdvancedDraftRecovery[]; issues: AdvancedDraftIssue[] } {
      const target = bridge.captureOwnedTarget(documentId), issues: AdvancedDraftIssue[] = []
      const adopted: AdvancedDraftRecovery[] = [], candidates = new Map<string, Array<{ saved: AdvancedDraftRecovery; record: AdvancedDraftRecovery }>>()
      for (const saved of records) {
        if (saved.projectId !== target.project.id) { issues.push({ documentId, epoch: target.epoch, message: '恢复稿属于其他工程，已保留原记录。' }); continue }
        const record = { ...saved, documentId, epoch: target.epoch }
        const key = draftKey(record), entries = candidates.get(key) ?? []
        candidates.set(key, [...entries, { saved, record }])
      }
      for (const [key, entries] of candidates) {
        const record = entries[0]!.record, alternatives = [...value.pending.get(key) ?? []]
        for (const entry of entries) if (!alternatives.some(current => sameDraftInput(current, entry.record))) alternatives.push(entry.record)
        const provider = value.providers.get(record.kind)
        const current = provider?.preserve(documentId).filter(candidate => draftKey(candidate) === key) ?? []
        if (alternatives.length > 1 || current.some(candidate => !sameDraftInput(candidate, record))) {
          for (const entry of entries) keepPending(value, entry.record)
          issues.push({ documentId, epoch: target.epoch, message: '同一高级编辑位置有多份不同输入，原文均已保留，请选择后接续。' })
          continue
        }
        try {
          if (provider) {
            if (restoreProviderInput(provider, record)) value.pending.delete(key)
            else {
              keepPending(value, record)
              issues.push({ documentId, epoch: target.epoch, message: '恢复入口尚未接续原输入，原稿仍保留。' })
            }
          } else keepPending(value, record)
          adopted.push(...entries.map(entry => entry.saved))
        } catch (error) {
          keepPending(value, record)
          adopted.push(...entries.map(entry => entry.saved))
          issues.push({ documentId, epoch: target.epoch, message: error instanceof Error ? error.message : String(error) })
        }
      }
      notifyCourseDrafts(bridge)
      return { restored: adopted.length, adopted, issues }
    },
    /** Only the close owner calls this after confirmed preservation and successful close. */
    release(documentId: string): void {
      for (const provider of value.providers.values()) provider.release(documentId)
      for (const [key, records] of value.pending) if (records[0]?.documentId === documentId) value.pending.delete(key)
      notifyCourseDrafts(bridge)
    },
  }
}

export interface CourseInputRecoveryAdapter {
  preserveFlow(documentIds: readonly string[], retain?: boolean): Promise<boolean>
  suspendFlow(epochs: readonly string[]): void
  resumeFlow(epochs: readonly string[]): void
}
interface CourseInputCapture {
  snapshot: DocumentSnapshot
  records: AuthoringDraftRecovery
  /** The existing Flow draft owner retains its own source and recovery format. */
  flowDraft: unknown
}
interface CourseInputPorts {
  capture(documentId: string): CourseInputCapture
  drain(documentId: string, mode: 'save' | 'preserve'): Promise<unknown>
  restore(documentId: string, epoch: string, records: AuthoringDraftRecovery): { advanced: AdvancedDraftRecovery[]; properties: PropertyDraftRecovery[] }
  suspend(documentIds: readonly string[]): void
  resume(documentIds: readonly string[]): void
  error(message: string): void
  status(message: string): void
}

/** Input completion and recovery belong to the document, independently of its mounted view. */
export function createCourseInputLifecycle(bridge: CourseV10DocumentBridge, ports: CourseInputPorts) {
  let host: DocumentHostAPI | undefined
  let recovery: CourseInputRecoveryAdapter | undefined
  const restored = new Map<string, Promise<void>>()
  const unadopted = new Map<string, AuthoringRecoveryClaim[]>()
  const suspended = new Map<string, string>()
  const persisted = new Map<string, AuthoringDraftWrite>()
  const pendingWrites = new Map<string, Promise<void>>()
  let writes = Promise.resolve()
  const ids = () => bridge.read().documents.map(snapshot => snapshot.documentId)
  const assertEpoch = (documentId: string, epoch: string) => {
    const current = ports.capture(documentId)
    if (current.snapshot.epoch !== epoch) throw new Error('输入所属文档已关闭或重开，原稿保留在本机')
    return current
  }
  const persist = async (documentId: string, records: AuthoringDraftRecovery, epoch: string, api = host) => {
    if (!api) throw new Error('输入恢复服务不可用，已保留原稿')
    const retainedRecords = unadopted.get(JSON.stringify([documentId, epoch]))
    // This owner controls only these two slices. Empty input must not erase Flow or Source conflicts.
    const key = JSON.stringify([documentId, epoch])
    const input: AuthoringDraftWrite = structuredClone({ advanced: records.advanced, properties: records.properties,
      ...(retainedRecords?.length ? { retainedRecords } : {}) })
    // Prepare and background recovery share the same writer. Compare after the
    // previous ACK, so clearing input cannot overtake its pending nonempty write.
    const pending = (pendingWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      if (api === host && equalComponentValue(persisted.get(key), input)) return
      await api.writeAuthoringDrafts(documentId, input, epoch)
      if (api === host) persisted.set(key, input)
    })
    pendingWrites.set(key, pending)
    try { await pending }
    finally { if (pendingWrites.get(key) === pending) pendingWrites.delete(key) }
  }
  const restore = (documentId: string): Promise<void> => {
    const { snapshot } = ports.capture(documentId)
    const key = JSON.stringify([documentId, snapshot.epoch]), previous = restored.get(key)
    if (previous) return previous
    const api = host
    if (!api) return Promise.reject(new Error('输入恢复服务不可用，已保留原稿'))
    const pending = api.readAuthoringDrafts(documentId).then(async records => {
      assertEpoch(documentId, snapshot.epoch)
      if (!records) { persisted.set(key, { advanced: [], properties: [] }); return }
      const adopted = ports.restore(documentId, snapshot.epoch, records)
      assertEpoch(documentId, snapshot.epoch)
      const claims = (records.recoveryRecords ?? []).filter(record =>
        record.kind === 'advanced' && adopted.advanced.some(value => equalComponentValue(value, record.value))
        || record.kind === 'properties' && adopted.properties.some(value => equalComponentValue(value, record.value)))
        .map(({ id, digest }) => ({ id, digest }))
      unadopted.set(key, (records.recoveryRecords ?? [])
        .filter(record => (record.kind === 'advanced' || record.kind === 'properties')
          && !claims.some(claim => claim.id === record.id && claim.digest === record.digest))
        .map(({ id, digest }) => ({ id, digest })))
      // Main durably copies these exact raw records before consuming their old identities.
      // Publish the remapped provider capture afterwards so it cannot delete a selected identity before claim.
      if (claims.length) await api.claimAuthoringDrafts?.(documentId, snapshot.epoch, claims)
      const current = assertEpoch(documentId, snapshot.epoch)
      await persist(documentId, current.records, snapshot.epoch, api)
    }).catch(error => { restored.delete(key); throw error })
    restored.set(key, pending)
    return pending
  }
  return {
    connect(api: DocumentHostAPI, adapter?: CourseInputRecoveryAdapter) {
      if (api !== host) { restored.clear(); unadopted.clear(); suspended.clear(); persisted.clear() }
      host = api; recovery = adapter
    },
    restore,
    isSuspended: (documentId: string) => suspended.has(documentId),
    release(documentId: string, epoch: string): void {
      const key = JSON.stringify([documentId, epoch])
      restored.delete(key); unadopted.delete(key); persisted.delete(key)
      if (suspended.get(documentId) !== epoch) return
      suspended.delete(documentId)
      ports.resume([documentId])
      recovery?.resumeFlow([epoch])
    },
    /** View the existing raw-input owners; opening this view never applies or clears input. */
    readDrafts(documentIds: readonly string[] = ids()): readonly {
      readonly documentId: string
      readonly projectTitle?: string
      readonly advanced: readonly AdvancedDraftRecovery[]
      readonly properties: readonly PropertyDraftRecovery[]
    }[] {
      const open = new Set(ids())
      return documentIds.filter(documentId => open.has(documentId)).map(documentId => {
        const { snapshot, records } = ports.capture(documentId)
        return { documentId, ...(snapshot.model.kind === 'course-v10' ? { projectTitle: snapshot.model.project.title } : {}),
          advanced: records.advanced, properties: records.properties }
      })
    },
    hasDirty(documentIds: readonly string[] = ids()): boolean {
      return documentIds.filter(id => ids().includes(id)).some(id => {
        const current = ports.capture(id)
        return current.snapshot.dirty || current.records.advanced.length > 0 || current.records.properties.length > 0 || Boolean(current.flowDraft)
      })
    },
    async prepare(documentIds: readonly string[] = ids(), mode: 'save' | 'preserve' = 'preserve'): Promise<boolean> {
      try {
        for (const documentId of documentIds.filter(id => ids().includes(id))) {
          await restore(documentId)
          // The input owner can retain its own unapplied draft and report ready
          // for preservation. A genuine drain failure is never excused by some
          // other provider's old raw record or by a nonempty recovery file.
          await ports.drain(documentId, mode)
          const captured = ports.capture(documentId)
          if (captured.flowDraft && !recovery) throw new Error('正文原稿恢复服务未连接，当前输入继续保留')
          await persist(documentId, captured.records, captured.snapshot.epoch)
          if (recovery && !await recovery.preserveFlow([documentId], mode === 'preserve')) return false
          await bridge.flushInput([documentId])
          const current = assertEpoch(documentId, captured.snapshot.epoch)
          if (!equalComponentValue(captured.records, current.records) || current.flowDraft !== captured.flowDraft)
            throw new Error('保全期间又有新输入，原稿仍保留；请完成本次输入后再关闭')
        }
        return true
      } catch (error) { ports.error(error instanceof Error ? error.message : '输入尚未保全，已取消关闭'); return false }
    },
    persist(documentIds: readonly string[] = ids()): Promise<void> {
      const captures = documentIds.map(documentId => ({ documentId, epoch: ports.capture(documentId).snapshot.epoch }))
      writes = writes.then(async () => {
        for (const { documentId, epoch } of captures) {
          if (suspended.has(documentId)) continue
          if (!bridge.read().documents.some(snapshot => snapshot.documentId === documentId && snapshot.epoch === epoch)) continue
          await restore(documentId)
          if (suspended.has(documentId)) continue
          await persist(documentId, assertEpoch(documentId, epoch).records, epoch)
        }
      }).catch(error => ports.error(error instanceof Error ? error.message : '输入恢复稿尚未保存'))
      return writes
    },
    async suspend(documentIds: readonly string[] = ids()): Promise<void> {
      const currentIds = documentIds.filter(id => ids().includes(id))
      for (const documentId of currentIds) suspended.set(documentId, ports.capture(documentId).snapshot.epoch)
      ports.suspend(currentIds)
      recovery?.suspendFlow(currentIds.map(documentId => suspended.get(documentId)!))
      // Let an admitted recovery write finish before Main removes this epoch's recovery.
      await writes
    },
    resume(documentIds: readonly string[] = [...suspended.keys()]): void {
      const epochs: string[] = [], currentIds: string[] = []
      for (const documentId of documentIds) {
        const epoch = suspended.get(documentId)
        suspended.delete(documentId)
        if (epoch && bridge.read().documents.some(snapshot => snapshot.documentId === documentId && snapshot.epoch === epoch)) {
          epochs.push(epoch); currentIds.push(documentId)
        }
      }
      ports.resume(currentIds)
      recovery?.resumeFlow(epochs)
    },
  }
}
