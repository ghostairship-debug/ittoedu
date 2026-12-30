import { freezeStudioSubmission, studioPlanSchema, studioRequiresWrite } from '../../../shared/workbench/studioPlan'
import { executionPermissionModeSchema } from '../../../shared/workbench/executionPermission'
import { executionFileContextSchema } from '../../../shared/workbench/fileContext'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { directOutputIssue, parseExecutionCommand, type ExecutionStart } from '../../../shared/workbench/execution'
import type { ExecutionSubmissionRecord } from '../../../shared/workbench/executionDesktop'
import { executionContentOutputSchema } from '../../../shared/workbench/executionDesktop'
import { restoreStoredContentOutput } from './storedContentOutput'
import { officeDraftSession } from '../office/OfficeDrafts'

export interface StoredExecutionSubmission extends ExecutionSubmissionRecord {
  schemaVersion: 1
  /** Digest of the stable user payload. expectedRevision is intentionally excluded. */
  digest: string
  start: ExecutionStart
  /** Saved file version behind each captured Office session. Main-only. */
  officeDraftBases?: Record<string, string>
  attachmentIds: string[]
  conversationRevision?: number
  continuation?: { runId: string; facts: string; sameTask?: boolean }
}

const clone = <T>(value: T): T => structuredClone(value)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

export function referencesOfficeDraft(input: Pick<ExecutionStart, 'fileContext'>, filename: string): boolean {
  const context = input.fileContext
  if (!context) return false
  const key = (value: string) => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value)
  const target = key(filename)
  return [context.officeCard, ...context.references].some(file => file
    && officeDraftSession(file.fileVersion) && key(file.path) === target)
}

/** Durable acceptance owner. A starting record without a matching run checkpoint is never replayed. */
export class ExecutionSubmissionStore {
  private readonly unavailable = new Map<string, string>()
  private readonly pendingInputs = new Map<string, Pick<ExecutionStart, 'conversationId' | 'documents' | 'fileContext'>>()
  private loaded = false
  get recoveryIssues(): string[] { return [...this.unavailable.values()] }
  private tail: Promise<unknown> = Promise.resolve()
  constructor(private readonly directory: string) {}
  private file(submissionId: string): string {
    if (!submissionId || submissionId.length > 512) throw new Error('提交编号无效')
    return path.join(this.directory, `${createHash('sha256').update(submissionId).digest('hex')}.json`)
  }
  private pausesFile(): string { return path.join(this.directory, 'queue-pauses.json') }
  private rememberInput(record: StoredExecutionSubmission): void {
    if (record.state === 'queued' || record.state === 'starting')
      this.pendingInputs.set(record.submissionId, { conversationId: record.conversationId, documents: record.start.documents, fileContext: record.start.fileContext })
    else this.pendingInputs.delete(record.submissionId)
  }
  /** Loaded with the existing startup recovery, then updated by durable queue writes. */
  hasPendingInput(conversationId: string): boolean {
    return [...this.pendingInputs.values()].some(input => input.conversationId === conversationId)
  }
  pendingInputIds(conversationId: string): string[] {
    return [...this.pendingInputs].filter(([, input]) => input.conversationId === conversationId).map(([id]) => id)
  }
  referencesDocument(documentId: string): boolean {
    return !this.loaded || [...this.pendingInputs.values()].some(input => input.documents.some(document => document.documentId === documentId))
  }
  referencesOfficeDraft(filename: string): boolean {
    return !this.loaded || [...this.pendingInputs.values()].some(input => referencesOfficeDraft(input, filename))
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.tail.catch(() => undefined).then(action)
    this.tail = operation
    return operation
  }
  private validate(value: unknown, submissionId?: string, restored = false): StoredExecutionSubmission {
    const record = value as StoredExecutionSubmission
    if (!record || typeof record !== 'object' || record.schemaVersion !== 1 || !record.submissionId
      || submissionId && record.submissionId !== submissionId || !record.workspaceId || !record.conversationId
      || !['queued', 'starting', 'accepted', 'failed', 'cancelled'].includes(record.state)
      || !['queue', 'adjust'].includes(record.mode) || !record.digest || !record.start
      || record.start.taskId !== record.submissionId || record.start.conversationId !== record.conversationId
      || !Array.isArray(record.documents) || !Array.isArray(record.start.documents) || !Array.isArray(record.attachments) || !Array.isArray(record.attachmentIds)
      || !Number.isSafeInteger(record.createdAt) || !Number.isSafeInteger(record.updatedAt)) throw new Error('执行提交恢复记录无效')
    if (record.steeringRunId && (record.mode !== 'adjust' || typeof record.steeringRunId !== 'string')) throw new Error('调整提交的原运行身份无效')
    if (record.orchestration !== record.start.orchestration
      || record.orchestration !== undefined && (record.orchestration !== 'workflow' || record.mode !== 'queue'
        || record.start.originalInstruction !== record.text || !parseExecutionCommand(record.text).instruction
        || parseExecutionCommand(record.text).orchestration !== record.orchestration
        || parseExecutionCommand(record.text).instruction !== record.start.instruction
        || record.start.inputContext && record.start.inputContext.instruction !== record.start.instruction))
      throw new Error('Workflow 提交的冻结意图与原始目标不一致')
    // Only a reviewed canvas supplies a graph or a pinned plan awaiting material lookup.
    const { workflow, pendingStudioPlan } = record.start
    if ((workflow !== undefined || pendingStudioPlan !== undefined) !== (record.studioPlan !== undefined))
      throw new Error('画布或原始执行图缺失，未启动任务')
    if (record.studioPlan !== undefined) {
      const plan = studioPlanSchema.parse(record.studioPlan)
      const permission = executionPermissionModeSchema.parse(record.permission)
      if (record.start.permission !== permission || permission === 'read-only' && studioRequiresWrite(plan))
        throw new Error('工作流画布与冻结权限不一致，未启动任务')
      const expected = freezeStudioSubmission(plan, record.text, record.mode)
      if (record.orchestration !== 'workflow' || JSON.stringify(expected) !== JSON.stringify({ workflow, pendingStudioPlan }))
        throw new Error('画布与原始执行图不一致，未启动任务')
    }
    if (record.contentOutput) record.contentOutput = restored ? restoreStoredContentOutput(record.contentOutput) : executionContentOutputSchema.parse(record.contentOutput)
    if (record.start.contentOutput) record.start.contentOutput = restored ? restoreStoredContentOutput(record.start.contentOutput) : executionContentOutputSchema.parse(record.start.contentOutput)
    if (record.editPageId !== record.start.editPageId || record.directOutput !== record.start.directOutput || record.directOutput !== undefined
      && (record.mode !== 'queue' || record.permission !== record.start.permission || record.text !== record.start.instruction
        || parseExecutionCommand(record.text).orchestration || directOutputIssue(record.start)))
      throw new Error('网页操作与冻结的任务、目标或权限不一致，未启动任务')
    if (record.fileContext) record.fileContext = executionFileContextSchema.parse(record.fileContext)
    if (record.start.fileContext) record.start.fileContext = executionFileContextSchema.parse(record.start.fileContext)
    if (JSON.stringify(record.fileContext ?? null) !== JSON.stringify(record.start.fileContext ?? null))
      throw new Error('文件引用的冻结上下文不一致')
    // Public retry retains the original selection; Main may rebind the same indexed document in start.
    const documentIndex = record.contentOutput ? record.documents.findIndex(document => document.documentId === record.contentOutput!.documentId) : -1
    const continuedDocument = Boolean(record.retryOfRunId) && documentIndex >= 0
      && record.start.documents.some(document => document.documentId === record.start.contentOutput?.documentId)
    if (Boolean(record.contentOutput) !== Boolean(record.start.contentOutput)
      || record.contentOutput?.documentId !== record.start.contentOutput?.documentId && !continuedDocument)
      throw new Error('正文改写的冻结输出目标不一致')
    return record
  }
  private async write(record: StoredExecutionSubmission): Promise<void> {
    this.validate(record, record.submissionId)
    await fs.mkdir(this.directory, { recursive: true })
    const filename = this.file(record.submissionId), temporary = `${filename}.${randomUUID()}.tmp`
    try {
      const handle = await fs.open(temporary, 'wx')
      try { await handle.writeFile(JSON.stringify(record)); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
  create(record: StoredExecutionSubmission): Promise<{ record: StoredExecutionSubmission; created: boolean }> {
    const copy = clone(record)
    return this.serial(async () => {
      const existing = await this.readDirect(copy.submissionId)
      if (existing) {
        if (existing.digest !== copy.digest || existing.workspaceId !== copy.workspaceId || existing.conversationId !== copy.conversationId) {
          throw new Error('同一提交编号已用于不同消息，已拒绝重复发送')
        }
        this.rememberInput(existing)
        return { record: clone(existing), created: false }
      }
      this.rememberInput(copy)
      try { await this.write(copy) }
      catch (error) { this.pendingInputs.delete(copy.submissionId); throw error }
      return { record: clone(copy), created: true }
    })
  }
  update(submissionId: string, patch: Partial<Pick<StoredExecutionSubmission, 'state' | 'updatedAt' | 'runId' | 'failure' | 'conversationRevision' | 'continuation'>>): Promise<StoredExecutionSubmission> {
    return this.serial(async () => {
      const previous = await this.readDirect(submissionId)
      if (!previous) throw new Error('执行提交不存在')
      const next = { ...previous, ...clone(patch) }
      await this.write(next)
      this.rememberInput(next)
      return clone(next)
    })
  }
  private async readDirect(submissionId: string): Promise<StoredExecutionSubmission | null> {
    let bytes: string
    try { bytes = await fs.readFile(this.file(submissionId), 'utf8') }
    catch (error) { if (missing(error)) return null; throw error }
    return this.validate(JSON.parse(bytes), submissionId, true)
  }
  read(submissionId: string): Promise<StoredExecutionSubmission | null> {
    return this.serial(async () => clone(await this.readDirect(submissionId)))
  }
  list(): Promise<StoredExecutionSubmission[]> {
    return this.serial(async () => {
      let names: string[]
      try { names = await fs.readdir(this.directory) }
      catch (error) {
        if (!missing(error)) throw error
        this.loaded = true
        return []
      }
      const records: StoredExecutionSubmission[] = []
      for (const name of names.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
        try {
          const record = this.validate(JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8')), undefined, true)
          if (path.basename(this.file(record.submissionId)) !== name) throw new Error('执行提交恢复记录身份不匹配')
          records.push(record); this.rememberInput(record); this.unavailable.delete(name)
        } catch { this.unavailable.set(name, `一份历史提交记录无法读取，原文件保留：${name}`) }
      }
      this.loaded = true
      return records.sort((a, b) => a.createdAt - b.createdAt || a.submissionId.localeCompare(b.submissionId)).map(clone)
    })
  }
  private async readPauses(): Promise<Record<string, 'user'>> {
    let bytes: string
    try { bytes = await fs.readFile(this.pausesFile(), 'utf8') }
    catch (error) { if (missing(error)) return {}; throw error }
    const value = JSON.parse(bytes) as Record<string, unknown>
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.values(value).some(reason => reason !== 'user')) throw new Error('执行队列暂停记录无效')
    return value as Record<string, 'user'>
  }
  private async writePauses(pauses: Record<string, 'user'>): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true })
    const filename = this.pausesFile(), temporary = `${filename}.${randomUUID()}.tmp`
    try {
      const handle = await fs.open(temporary, 'wx')
      try { await handle.writeFile(JSON.stringify(pauses)); await handle.sync() } finally { await handle.close() }
      await fs.rename(temporary, filename)
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
  pause(conversationId: string): Promise<void> {
    return this.serial(async () => { const pauses = await this.readPauses(); pauses[conversationId] = 'user'; await this.writePauses(pauses) })
  }
  private async removePausesUnlocked(matches: (conversationId: string) => boolean): Promise<void> {
    const pauses = await this.readPauses(), removed = Object.keys(pauses).filter(matches)
    if (!removed.length) return
    for (const id of removed) delete pauses[id]
    await this.writePauses(pauses)
  }
  clearEmptyPauses(inFlight: ReadonlySet<string>): Promise<void> {
    return this.serial(async () => {
      if (!this.loaded || this.unavailable.size) return
      await this.removePausesUnlocked(id => !inFlight.has(id) && !this.hasPendingInput(id))
    })
  }
  resume(conversationId: string): Promise<void> {
    return this.serial(() => this.removePausesUnlocked(id => id === conversationId))
  }
  pausedReason(conversationId: string): Promise<'user' | undefined> {
    return this.serial(async () => (await this.readPauses())[conversationId])
  }
}
