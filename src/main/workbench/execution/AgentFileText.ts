import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { mapAcknowledgedRange, type SourceSplice } from '../../../core/tools/ToolReadCoverage'
import { applyTextPatches, nativeFrameEdit, type FilePatch, type LocatedEdit } from './textPatchMatch'
import { planVersionedPatch } from '../../../core/tools/patchCorrection'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readUtf8File } from '../readUtf8File'
import { textChangePreview } from '../../../shared/workbench/executionReview'
import type { DocumentHostService } from '../DocumentHostService'
import { AgentFileOutcomeUnknown, textPageEnd, type AgentFileContext, type AgentFileOutcome, type AppliedTextRange } from '../../../core/tools/AgentFileTools'
import { WorkspaceFilesError } from '../WorkspaceFiles'
import { htmlAuthorRead, htmlAuthorReadForEditing, htmlAuthorReadHint } from '../../../core/tools/htmlAuthorRead'
import { htmlLocalText } from '../../../core/tools/htmlLocalText'
import { TextDriver } from '../../../core/drivers/TextDriver'
import { isSourceDocumentModel, sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import { sourceFileKind } from '../../../shared/workbench/sourceFileKind'
import { normalizeWorkspacePath, sameWorkspacePath as samePath } from '../../../shared/workspaceIdentity'
import { planProgramScriptMerge } from '../../../shared/html/programScriptMerge'
import { documentSourceEdits, mergedDocumentSource, planDocumentSourceMerge } from '../../../shared/document/sourceMerge'
import { reconcileHtmlRewrite } from '../../../shared/html/htmlRewrite'
import { HTML_AUTHORING_DATA_ID } from '../../../shared/html/htmlAuthoringRecords'
import { hasHtmlTextOverrides } from '../../../shared/html/liveEdit'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { scopedArtifactParent } from './HostArtifactDeliveryService'
import { replaceSourceFile, SourceReplacementUnknown } from '../replaceSourceFile'

type Page = { runId: string; filename: string; version: string; offset: number; time: number; view?: 'author' | 'raw' }
type Source = { source: string; version: string; dirty: boolean; snapshot?: DocumentSnapshot }
type DiskRead = { version: string; text: string; opened?: ReturnType<typeof openedBasis> }
const openedBasis = ({ documentId, epoch, revision }: DocumentSnapshot, source: string) => ({ documentId, epoch, revision, source })
const hash = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const textDriver = new TextDriver()

function defaultView(context: AgentFileContext, opened: boolean) {
  const prefer = context.preferHtmlAuthorSource
  if (prefer === true || prefer === 'opened' && opened) return 'author' as const
}

function liveSource(snapshot: DocumentSnapshot): Source {
  if (!isSourceDocumentModel(snapshot.model)) throw new Error('当前文档不是普通源文件')
  return { source: snapshot.model.source, version: sourceDocumentVersion(snapshot),
    dirty: snapshot.dirty, snapshot }
}

// Opening a file changes the kind of version. The disk receipt still identifies
// this document only while both the file and the clean session agree.
export async function matchesOpenedDiskVersion(snapshot: DocumentSnapshot, expected: string): Promise<boolean> {
  if (snapshot.binding.kind !== 'file' || snapshot.dirty || !expected.startsWith('sha256:') || !isSourceDocumentModel(snapshot.model)) return false
  const disk = await readUtf8File(snapshot.binding.path)
  return disk.version === expected && disk.text === snapshot.model.source
}

/** Apply this author's committed edits to what they saw. Another person's
 * simultaneous change is preserved in the live document, not adopted as intent. */
export function authorSourceAfterEdits(session: DocumentSession, runId: string, revision: number, through: number, base?: string) {
  let acknowledged = revision
  for (const change of session.committedChangesSince(revision)) {
    if (change.result.revision > through) break
    if (change.runId === runId) {
      acknowledged = change.result.revision
      if (base === undefined) continue
    }
    const edit = change.sourceChange
    if (edit?.kind === 'unchanged') continue
    if (edit?.kind !== 'changed') throw new Error('无法取得写入依据，请重新读取当前稿。')
    if (change.runId !== runId) {
      base ??= edit.before
    } else {
      const plan = planDocumentSourceMerge(edit.before, base!, edit.after)
      if (plan.conflicts.length) throw new Error('当前稿同处已修改，请先读当前内容。')
      base = mergedDocumentSource(plan)
    }
  }
  return { source: base, acknowledged }
}

// Saving an opened file replaces its disk basis. Follow the original source
// only across this run's own commits, stopping before any unseen source edit.
function ownSavedRevision(session: DocumentSession, runId: string, revision: number, through: number,
  saved: string, diskVersion: string, known?: string) {
  for (const change of session.committedChangesSince(revision)) {
    if (change.result.revision > through) break
    const edit = change.sourceChange
    if (edit?.kind === 'unchanged') continue
    if (change.runId !== runId || edit?.kind !== 'changed') break
    // A partial read names a disk version but has no retained full text.
    // Join that version to the *preimage* of the first editor commit, then
    // follow only contiguous changes by this author. Never search later
    // revisions for matching text or promote an excerpt to a whole read.
    if (known === undefined ? hash(Buffer.from(edit.before, 'utf8')) !== diskVersion : edit.before !== known) break
    known = edit.after
    if (known === saved) return change.result.revision
  }
}

/** A change notice advances the comparison snapshot, not a whole-file read.
 * Carry only the difference still needed for a later three-way merge. */
export function pendingRewriteSource(session: DocumentSession, runId: string, revision: number, through: number, base?: string) {
  if (revision === through) return base
  try {
    return authorSourceAfterEdits(session, runId, revision, through, base).source
  } catch {
    // An overlapping edit cannot settle the earlier difference.
    const previous = session.readRevision(revision)
    return base ?? (previous?.model.kind === 'text' ? previous.model.source : undefined)
  }
}

/** Compute 1-based line numbers and UTF-16 offsets in the exact committed `after` text. */
function computeAppliedRanges(before: string, after: string, edits?: LocatedEdit[], exact = false): AppliedTextRange[] {
  const lineStarts = [0]
  for (const m of after.matchAll(/\r\n?|\n/g)) lineStarts.push(m.index + m[0].length)
  const lineAt = (offset: number) => {
    const clamped = Math.max(0, Math.min(after.length, offset))
    let lo = 0, hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid]! <= clamped) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const toRange = (from: number, to: number): AppliedTextRange => ({
    from, to, startLine: lineAt(from), endLine: lineAt(to > from ? to - 1 : from),
  })
  if (exact && edits?.length) {
    const sorted = [...edits].sort((a, b) => a.from - b.from)
    const ranges: AppliedTextRange[] = []
    let delta = 0, valid = true
    for (const edit of sorted) {
      const from = edit.from + delta
      const to = from + edit.text.length
      if (from < 0 || to > after.length || after.slice(from, to) !== edit.text) { valid = false; break }
      ranges.push(toRange(from, to))
      delta += edit.text.length - (edit.to - edit.from)
    }
    if (valid) return ranges
  }
  if (before === after) return []
  const ranges: AppliedTextRange[] = []
  let delta = 0
  for (const edit of documentSourceEdits(before, after).sort((a, b) => a.from - b.from)) {
    const from = edit.from + delta
    const to = from + edit.text.length
    ranges.push(toRange(from, to))
    delta += edit.text.length - (edit.to - edit.from)
  }
  return ranges
}

/** Ordinary UTF-8 source operations. Open document writes use their existing canonical session. */
export class AgentFileText {
  private readonly pages = new Map<string, Page>()
  // A disk hash identifies bytes, but alone cannot identify an occurrence after an edit.
  // Retain only the last whole raw read per file. The caller's delivered version controls its use.
  private readonly diskReads = new Map<string, Map<string, DiskRead>>()
  private rememberDiskSource(runId: string, filename: string, version: string, text: string) {
    const reads = this.diskReads.get(runId) ?? new Map()
    reads.set(normalizeWorkspacePath(filename), { version, text })
    this.diskReads.set(runId, reads)
  }
  releaseRun(runId: string): void {
    this.diskReads.delete(runId)
    for (const [id, value] of this.pages) if (value.runId === runId) this.pages.delete(id)
  }
  constructor(private readonly host: DocumentHostService) {}

  private live(filename: string): DocumentSnapshot | undefined {
    return this.host.registry.list().find(snapshot => snapshot.binding.kind === 'file' && samePath(snapshot.binding.path, filename))
  }

  private async source(filename: string, read?: AgentFileContext): Promise<Source> {
    if (sourceFileKind(filename) === 'glx-v2') throw new Error('果铃工程须通过正式文档工具读取，不能按普通 UTF-8 源文处理')
    // Writers already hold the exclusive file lock and compare their own read basis.
    const snapshot = await this.host.readOpenedSource(filename, read && { refresh: true, assertActive: read.assertActive })
    if (snapshot) return liveSource(snapshot)
    const current = await readUtf8File(filename)
    return { source: current.text, version: current.version, dirty: false }
  }

  async read(context: AgentFileContext, filename: string, limit = 8_000, cursor?: string,
    _operationId: string = randomUUID(), view?: Page['view'], requestedOffset?: number): Promise<AgentFileOutcome> {
    if (sourceFileKind(filename) === 'glx-v2') throw new Error('果铃工程须通过正式文档工具读取')
    if (cursor && requestedOffset !== undefined) throw new Error('offset 和 cursor 不能同时使用')
    // HTML has two views. Other text sources have just one, including
    // when the same read options are used for a page and its companion.
    const html = /\.html?$/i.test(filename)
    if (!html) view = undefined
    const position = cursor ? this.pages.get(cursor) : undefined
    if (cursor && (!position || position.runId !== context.runId || !samePath(position.filename, filename)
      || view && view !== position.view)) throw new Error('文件分页不属于本次读取')
    view ??= position?.view
    const offset = position?.offset ?? requestedOffset ?? 0
    // Resume an existing session revision without polling the disk for every page.
    const opened = await this.host.readOpenedSource(filename, { refresh: !position, assertActive: context.assertActive })
    if (!position && !view && html) view = defaultView(context, !!opened)
    if (!opened && view !== 'author') {
      const current = await readUtf8File(filename, { from: offset, limit: limit + 1 })
      if (position && position.version !== current.version) throw new Error('文件版本已改变，请从当前版本重新读取')
      if (this.live(filename)) throw new Error('文件已在工作台打开，请重新读取当前文档')
      const length = textPageEnd(current.text, 0, limit)
      const end = offset + length, truncated = end < current.total
      const nextCursor = truncated ? randomUUID() : undefined
      if (nextCursor) this.pages.set(nextCursor, { runId: context.runId, filename, version: current.version, offset: end, time: Date.now(), view })
      if (!offset && !truncated) this.rememberDiskSource(context.runId, filename, current.version, current.text)
      const localText = html && !offset && !truncated ? htmlLocalText(current.text) : undefined
      return { data: { path: filename, text: current.text.slice(0, length), offset, total: current.total,
        ...(localText && { localText }),
        ...(view ? { view } : html && !offset && htmlAuthorReadHint(current.text)),
        version: current.version, dirty: false, truncated, ...(nextCursor ? { nextCursor } : {}) } }
    }
    const current = opened ? liveSource(opened) : await this.source(filename)
    if (position && !await this.matchesVersion(current, position.version)) throw new Error('文件分页已失效或版本已改变，请从首页重新读取')
    const author = view === 'author' ? htmlAuthorReadForEditing(current.source, false, current.source.slice(offset, offset + Math.min(2048, limit))) : undefined
    const localText = html && !author && !position ? htmlLocalText(current.source) : undefined
    const text = author?.source ?? current.source
    const end = textPageEnd(text, offset, limit)
    const truncated = end < text.length
    const data = { path: filename, text: text.slice(offset, end), offset, total: text.length,
      ...(localText && { localText }),
      ...(view ? { view, ...(!position && author?.authoring && { authoring: author.authoring }) }
        : html && !offset && htmlAuthorReadHint(text)),
      version: current.version, dirty: current.dirty, truncated } as Record<string, unknown>
    if (truncated) {
      const nextCursor = randomUUID()
      this.pages.set(nextCursor, { runId: context.runId, filename, version: current.version, offset: end, time: Date.now(), view })
      data.nextCursor = nextCursor
    }
    context.assertActive?.()
    // An ordinary HTML author view may be the complete disk text. Decoded frames
    // and views with omitted playback records are not whole raw reads.
    if (!current.snapshot && !offset && !truncated && text === current.source)
      this.rememberDiskSource(context.runId, filename, current.version, current.source)
    return { data }
  }

  async searchable(filename: string, context?: AgentFileContext, requested?: Page['view']) {
    const file = await this.source(filename, context)
    if (!context || !/\.html?$/i.test(filename)) return file
    const view = requested ?? defaultView(context, !!file.snapshot) ?? 'raw'
    const author = view === 'author' ? htmlAuthorReadForEditing(file.source) : undefined
    return { ...file, source: author?.source ?? file.source, view, author }
  }

  async write(context: AgentFileContext, filename: string, content: string, mode: 'create' | 'replace', expectedVersion: string | undefined,
    operationId: string, prepareParent = false): Promise<AgentFileOutcome> {
    if (context.permission === 'read-only') throw new Error('只读任务不能写入文件')
    const copy = mode === 'create' ? context.htmlCopy : undefined
    if (copy) content = copy.source
    this.assertText(filename, content)
    if (mode === 'create') {
      const directory = path.dirname(filename)
      if (prepareParent) await scopedArtifactParent(context.workspaceRoot, directory, () => context.assertActive?.())
      const root = await this.host.files.registerRoot(directory)
      if (!samePath(root.resolvedPath, directory)) throw new Error('目标文件夹已改变，请重新确认')
      context.assertActive?.()
      const receipt = await this.host.files.createFile({ operationId, workspaceId: root.workspaceId, exclusive: true,
        ...((copy || context.htmlCopyFrom) && { htmlResources: context.draftResources }),
        targetDirectoryId: root.rootEntryId, name: path.basename(filename), format: 'file', bytes: Buffer.from(content, 'utf8') }, context.assertActive)
        .catch(error => {
          // Known refusals retain their normal receipt. A lost acknowledgement cannot authorize a second create.
          if (error instanceof WorkspaceFilesError && error.code !== 'tool-outcome-unknown') throw error
          throw new AgentFileOutcomeUnknown(error instanceof Error ? error.message : String(error))
        })
      const created = receipt.items.find(item => item.status === 'success')
      const afterVersion = created && hash(Buffer.from(content, 'utf8'))
      if (afterVersion && !copy) this.rememberDiskSource(context.runId, filename, afterVersion, content)
      return { ...(created ? { writtenText: content } : {}),
        data: { path: filename, operation: receipt, saved: !!created,
        ...(copy?.notice ? { advisories: [{ code: 'authoring-preserved', message: copy.notice }] } : {}),
        ...(afterVersion && { afterVersion }) } }
    }
    return this.host.fileCoordinator.withFileOperation(async () => {
      await this.host.assertFileAvailable(filename)
      const current = await this.source(filename)
      if (expectedVersion && !await this.matchesVersion(current, expectedVersion)) throw new Error('文件版本已改变，请重新读取后覆盖')
      if (/\.html?$/i.test(filename)) {
        const replacement = { from: 0, to: current.source.length, text: content }
        await this.host.tools.inlinePageEdits(context.runId, current.source, [replacement])
        content = replacement.text
      }
      const base = this.authorSource(context, filename, current)
      const frame = /\.html?$/i.test(filename) && nativeFrameEdit(current.source, base ?? current.source, { mode, content })
      if (frame) return this.commit(context, filename, current, applyTextPatches(current.source, [frame]), operationId, [frame], base !== undefined && base !== current.source)
      if (base !== undefined && base !== current.source) {
        // The last authored version may differ from its successful commit:
        // that commit also retained the user's changes. Keep them on the next rewrite.
        const html = /\.html?$/i.test(filename)
        const source = html ? (text: string) => htmlAuthorRead(text).source : (text: string) => text
        const plan = html || /\.[cm]?js$/i.test(filename)
          ? planProgramScriptMerge(source(base), source(current.source), source(content), html ? 'html' : 'module')
          : planDocumentSourceMerge(base, current.source, content)
        if (plan.conflicts.length) throw new Error('当前稿同处已修改，未覆盖。请先读当前内容，再按实际差异调整。')
        return this.commit(context, filename, current, mergedDocumentSource(plan), operationId, undefined, true)
      }
      return this.commit(context, filename, current, content, operationId)
    })
  }

  /** Reconstruct what this author could edit without adopting unseen human
   * changes. Later commits from the same run contribute just their own edits. */
  private authorSource(context: AgentFileContext, filename: string, current: Source, patch = false) {
    const snapshot = current.snapshot
    const basis = context.sourceBasis?.(filename, snapshot)
    if (basis === undefined) return
    if (!snapshot) {
      if (typeof basis !== 'number' && 'diskVersion' in basis && current.version !== basis.diskVersion) {
        const read = patch && this.diskReads.get(context.runId)?.get(normalizeWorkspacePath(filename))
        if (read && read.version === basis.diskVersion) return read.text
        throw new Error('原文件在读取后已改变，请重新读取当前稿。')
      }
      return
    }
    const session = this.host.registry.get(snapshot.documentId)
    let revision = typeof basis === 'number' ? basis : basis.revision
    let base: string | undefined
    if (typeof basis !== 'number') {
      if ('diskVersion' in basis) {
        base = session.readSavedSource()
        if (base === undefined || hash(Buffer.from(base, 'utf8')) !== basis.diskVersion) {
          const retained = this.diskReads.get(context.runId)?.get(normalizeWorkspacePath(filename))
          const read = retained?.version === basis.diskVersion ? retained : undefined
          const changed = '原文件在读取后已改变，请重新读取当前稿。'
          if (base === undefined || !read && !patch) throw new Error(changed)
          // Save As moves the original document to another path. A reopened
          // original has a new identity and cannot prove those earlier edits.
          const origin = read?.opened
          const owner = origin && origin.documentId !== snapshot.documentId
            ? this.host.registry.has(origin.documentId) && this.host.registry.get(origin.documentId) : session
          const from = origin?.revision ?? revision
          if (!owner || from === undefined) throw new Error(changed)
          const head = owner.readIdentity()
          if (origin && origin.epoch !== head.epoch) throw new Error(changed)
          const saved = ownSavedRevision(owner, context.runId, from, head.revision, base, basis.diskVersion, origin?.source ?? read?.text)
          if (saved === undefined) throw new Error(changed)
          if (owner === session) revision = saved
          else if (read && base === current.source) read.opened = openedBasis(snapshot, base)
        }
      } else base = basis.source
    }
    if (revision === undefined || revision === snapshot.revision) return base
    return authorSourceAfterEdits(session, context.runId, revision, snapshot.revision, base).source
  }

  private async matchesVersion(current: Source, expected: string): Promise<boolean> {
    if (current.version === expected) return true
    // file.save returns the same disk version without file.read's prefix.
    const disk = 'sha256:' + expected
    if (!current.snapshot) return current.version === disk
    const { binding } = current.snapshot
    return matchesOpenedDiskVersion(current.snapshot,
      binding.kind === 'file' && binding.version === expected ? disk : expected)
  }

  async patch(context: AgentFileContext, filename: string, patch: FilePatch, operationId: string): Promise<AgentFileOutcome> {
    if (context.permission === 'read-only') throw new Error('只读任务不能修改文件')
    return this.host.fileCoordinator.withFileOperation(async () => {
      await this.host.assertFileAvailable(filename)
      const current = await this.source(filename)
      const { expectedVersion } = patch
      if (expectedVersion !== undefined && !await this.matchesVersion(current, expectedVersion)) throw new Error('文件版本已改变，请重新读取后修改')
      // A resolved edit already has the exact live version and range. An
      // unbound literal must be located before a human can move it elsewhere.
      const resolved = expectedVersion && ('edits' in patch ? patch.edits.every(edit => edit.range) : patch.range)
      const approved = context.patchAtApproval
      if (approved && !samePath(approved.path, filename)) throw new Error('文件位置在批准前后已改变，请重新核对。')
      const base = resolved || !current.snapshot && expectedVersion ? undefined
        : this.authorSource(context, filename, current, true) ?? approved?.source
      const edits = planVersionedPatch(operationId, current.version, current.source, patch, /\.html?$/i.test(filename), base)
      if (/\.html?$/i.test(filename)) await this.host.tools.inlinePageEdits(context.runId, current.source, edits)
      const next = applyTextPatches(current.source, edits)
      this.assertText(filename, next)
      return this.commit(context, filename, current, next, operationId, edits, base !== undefined && base !== current.source)
    })
  }

  private async commit(context: AgentFileContext, filename: string, current: Source, next: string, operationId: string,
    edits?: LocatedEdit[], rebased = false): Promise<AgentFileOutcome> {
    const planned = next
    if (context.inlineHtmlImages) {
      const packed = await context.inlineHtmlImages(filename, next)
      if (packed !== next) {
        this.assertText(filename, packed)
        if (edits && (current.snapshot || current.source.includes(HTML_AUTHORING_DATA_ID) || hasHtmlTextOverrides(current.source)))
          edits = documentSourceEdits(current.source, packed)
        next = packed
      }
    }
    if (current.snapshot) {
      const snapshot = current.snapshot
      const approvedOutside = context.permission !== 'full' && !isInsideRoot(context.workspaceRoot, filename)
        && !(context.assemblyRoot && isInsideRoot(context.assemblyRoot, filename))
      if (approvedOutside && !(context.approvedOutsidePaths ?? []).some(approved => samePath(approved, filename)))
        throw new Error('工作空间外文档的本次修改需要明确批准')
      if (!context.operationCall) throw new Error('源文件操作缺少宿主调用身份')
      context.assertActive?.()
      const receipt = await this.host.tools.commitOpenedSource({ runId: context.runId, operationId, call: context.operationCall,
        snapshot, edits: edits ?? [{ from: 0, to: current.source.length, text: next }],
        rebased, approvedOutside, assertActive: context.assertActive })
      if (receipt.kind === 'error') throw new Error(receipt.message)
      if (receipt.kind !== 'document-operation') throw new Error('正式文档事务未返回修改回执')
      const result = receipt.result
      if (result.status !== 'applied' && result.status !== 'unchanged')
        throw new Error(result.status === 'conflict' ? '文档在批准后又被修改，请重新读取并核对后再提交' : '正式文档事务未提交，本次内容没有改变')
      const read = this.diskReads.get(context.runId)?.get(normalizeWorkspacePath(filename))
      if (result.status === 'applied' && read?.text === current.source && !read.opened)
        read.opened = openedBasis(snapshot, current.source)
      const committed = result.status === 'applied'
        ? this.host.registry.get(snapshot.documentId).readRevision(result.revision) : undefined
      const after = committed && isSourceDocumentModel(committed.model) ? committed.model.source : undefined
      const appliedRanges = after !== undefined ? computeAppliedRanges(current.source, after, edits, after === planned) : undefined
      return { ...(after !== undefined ? { writtenText: after } : {}),
        ...(appliedRanges?.length ? { appliedRanges } : {}),
        data: { path: filename, operationId, status: result.status, documentResult: result,
        ...(rebased && { rebased: true }),
        ...(snapshot.binding.kind === 'file' && snapshot.binding.version && { beforeDiskVersion: snapshot.binding.version }),
        beforeVersion: current.version, ...(result.status === 'applied' || result.status === 'unchanged'
          ? { afterVersion: sourceDocumentVersion(snapshot, result.revision) } : {}),
        ...(receipt.advisories?.length ? { advisories: receipt.advisories } : {}), saved: false,
        dirty: committed?.dirty ?? (result.status === 'unchanged' ? snapshot.dirty : true) } }
    }
    const html = /\.html?$/i.test(filename)
    if (current.source === next) return { savedHtml: html ? next : undefined,
      data: { path: filename, operationId, status: 'unchanged', beforeVersion: current.version,
        afterVersion: current.version, saved: true, dirty: false } }
    const notices = new Set<string>()
    if (html && (current.source.includes(HTML_AUTHORING_DATA_ID) || hasHtmlTextOverrides(current.source))) {
      if (edits && edits.length > 1) {
        // Mirror the open-document planner. Updating one field can move the
        // software-owned playback records as well as the following literals.
        const changes: SourceSplice[] = []
        next = current.source
        for (const edit of edits) {
          const { from, to, text } = mapAcknowledgedRange(edit, changes, 'literal')
          const rewritten = reconcileHtmlRewrite(next, next.slice(0, from) + text + next.slice(to), { from, to })
          next = rewritten.source
          changes.push({ from, to, inserted: text.length }, ...rewritten.changes)
          if (rewritten.notice) notices.add(rewritten.notice)
        }
      } else {
        const rewritten = reconcileHtmlRewrite(current.source, next, edits?.[0] ?? 'replace-file')
        next = rewritten.source
        if (rewritten.notice) notices.add(rewritten.notice)
      }
    }
    const bytes = Buffer.from(next, 'utf8'), temporary = path.join(path.dirname(filename), `.${path.basename(filename)}.${randomUUID()}.tmp`)
    const originalStat = await fs.lstat(filename)
    if (!originalStat.isFile() || originalStat.isSymbolicLink()) throw new Error('目标不是普通文件')
    if (!samePath(await fs.realpath(path.dirname(filename)), path.dirname(filename)))
      throw new Error('文件夹位置已改变，请重新读取')
    const handle = await fs.open(temporary, 'wx')
    let published = false
    try {
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } catch (error) {
        await handle.close().catch(() => undefined)
        throw error
      }
      await handle.close()
      await fs.chmod(temporary, originalStat.mode)
      const check = async () => {
        if ((await this.source(filename)).version !== current.version || this.live(filename))
          throw new Error('提交前文件或打开状态已改变，请重新读取')
        if (!samePath(await fs.realpath(path.dirname(filename)), path.dirname(filename)))
          throw new Error('提交前文件夹位置已改变，请重新读取')
        context.assertActive?.()
      }
      await check()
      try { await replaceSourceFile(temporary, filename, check) }
      catch (error) {
        if (error instanceof SourceReplacementUnknown) throw new AgentFileOutcomeUnknown(error.message)
        throw error
      }
      published = true
      this.host.fileCoordinator.acknowledgeSourceWrite(filename, current.version, hash(bytes))
    } finally {
      if (!published) await fs.unlink(temporary).catch(() => undefined)
    }
    const afterVersion = hash(bytes)
    // Advance only a complete author-known source. A patch rebased onto an
    // unseen human change does not turn that change into a new read.
    if (!rebased && !notices.size && (!edits || this.diskReads.get(context.runId)?.get(normalizeWorkspacePath(filename))?.version === current.version))
      this.rememberDiskSource(context.runId, filename, afterVersion, next)
    // Only the exact committed plan can carry earlier quotations forward.
    // Right-to-left keeps every splice in the coordinates of its predecessor.
    const sourceSplices = context.operationCall?.name === 'file.patch' && edits && !rebased && planned === next
      ? edits.map(({ from, to, text }) => ({ from, to, inserted: text.length })).sort((a, b) => b.from - a.from)
      : undefined
    const appliedRanges = computeAppliedRanges(current.source, next, edits, planned === next)
    return { savedHtml: html ? next : undefined, writtenText: next,
      ...(appliedRanges.length ? { appliedRanges } : {}),
      reviewPreview: textChangePreview(current.source, next),
      data: { path: filename, operationId, status: 'written', beforeVersion: current.version,
      ...(sourceSplices && { sourceSplices }),
      ...(notices.size ? { advisories: [...notices].map(message => ({ code: 'authoring-preserved', message })) } : {}),
      afterVersion, saved: true, dirty: false } }
  }

  private assertText(filename: string, content: string): void {
    if (sourceFileKind(filename) === 'glx-v2') throw new Error('不能把普通源文写入 果铃工程归档')
    textDriver.validate({ kind: 'text', source: content, resources: { assets: {}, components: {} } })
  }
}
