import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { documentDigest, documentOperationDigest } from '../../../../core/documents/documentDigest'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'
import { videoOptionsSchema } from '../../../../shared/workbench/videoExport'
import { isHtmlDocument } from '../../../../shared/workbench/htmlDocumentExport'
import { sourceFileKind } from '../../../../shared/workbench/sourceFileKind'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { deliveryFailureCode, withVideoPlaybackPair } from '../../delivery/DocumentDeliveryService'
import { validateWorkspaceEntryName } from '../../WorkspaceFiles'
import { workbenchExportWriter } from '../../workbenchDeliveryAdapters'
import { savedPageAnalysis } from '../effectivePageDraft'
import { errorMessage } from '../executors/types'
import { scopedArtifactParent } from '../HostArtifactDeliveryService'
import type { DeliveryPlan, DeliveryResult, SourceCommit, TargetKind, TargetReceipt, ThinHost } from './types'

export function projectPath(root: string, name: string) {
  const file = path.resolve(root, name)
  const rel = path.relative(root, file)
  if (!name.trim() || !rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
    throw new Error('文件必须位于授权工程目录内 ' + name)
  validateWorkspaceEntryName(path.basename(file))
  return file
}

export function validateDeliveryPaths(plan: DeliveryPlan, root: string) {
  const used = new Set<string>()
  for (const name of [plan.to, plan.offline, plan.playback, plan.mp4]) {
    if (name === undefined) continue
    const file = normalizeWorkspacePath(projectPath(root, name))
    if (used.has(file)) throw new Error('原稿与各交付目标不能指向同一文件 ' + name)
    used.add(file)
  }
}

/** Directory creation is left to the owner committing the write. */
export async function authorizedFile(host: ThinHost, runId: string, name: string, access: 'read' | 'write') {
  const file = projectPath(host.workspaceRoot, name)
  await scopedArtifactParent(host.workspaceRoot, path.dirname(file))
  const stat = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (stat && !stat.isFile()) throw new Error('不能通过目录或链接访问文件 ' + name)
  await host.authorize(file, access, runId)
  return { file, exists: !!stat }
}

// Refreshing newly written dependencies advances a clean HTML session without
// changing its saved source. Use the same saved-version proof as a cold reopen.
export function matchesCommit(doc: DocumentSnapshot, commit: SourceCommit) {
  return doc.documentId === commit.documentId && doc.revision === commit.revision
    || !!commit.savedVersion && !doc.dirty && doc.binding.kind === 'file' && doc.binding.version === commit.savedVersion
}

export async function readSource(host: ThinHost, runId: string, name: string, signal?: AbortSignal, commit?: SourceCommit) {
  const { file, exists } = await authorizedFile(host, runId, name, 'read')
  if (sourceFileKind(file) === 'glx-v2') throw new Error('不能按源文改写 GLX')
  const docs = host.documents
  signal?.throwIfAborted()
  if (commit?.untitled) return docs.internalAPI.read(commit.documentId)
  const opened = await docs.readOpenedSource(file, { refresh: true, assertActive: () => signal?.throwIfAborted() })
  if (opened) return opened
  if (commit && !commit.savedVersion) {
    const restored = await docs.restorePinnedSource(commit.documentId, host.workspaceRoot, file)
    if (!restored) throw new Error('原稿草稿尚未恢复，未使用磁盘副本')
    return docs.internalAPI.read(restored.documentId)
  }
  return exists ? docs.open(file) : undefined
}

interface DeliveryOptions {
  signal?: AbortSignal
  commits?: SourceCommit[]
  conflicts?: string[]
  previous?: DeliveryResult
  only?: TargetKind
}

function failure(kind: TargetKind, destination: string, error: string, failureCode?: TargetReceipt['failureCode']): TargetReceipt {
  return { kind, destination, status: 'failed', error, failureCode }
}

function failedOperation(kind: TargetKind, destination: string, error: unknown, operationId: string): TargetReceipt {
  const code = (error as { code?: string } | null)?.code
  const cause = code === 'missing-duration' ? code : deliveryFailureCode(error)
  return { ...failure(kind, destination, errorMessage(error), cause), operationId, unknown: !cause }
}

// Both exports share one render plan. Only the MP4 owns picture replacement.
function movieSettings(target?: TargetReceipt) {
  if (target?.status !== 'delivered' || target.fact?.status !== 'written' || !target.fact.video) return
  const { pictureFrom: _picture, keepUntil: _cut, ...settings } = target.fact.video
  return settings
}

export class HostDeliveryCoordinator {
  constructor(private readonly host: ThinHost) {}

  async recover(kind: TargetKind, destination: string, doc: DocumentSnapshot): Promise<TargetReceipt | undefined> {
    const prior = this.host.priorDeliveries?.find(op => op.kind === kind &&
      (sameWorkspacePath(op.destination, destination) || sameWorkspacePath(op.fact?.path, destination)))
    if (!prior) return
    const { operationId, runId, requestDigest, revision } = prior
    const original = { operationId, reusedFrom: runId, revision }
    const fact = prior.fact ?? (requestDigest && await this.host.delivery.lookup?.({ runId, operationId, requestDigest }).catch(() => null))
    if (!fact || fact.status === 'generated')
      return { ...failure(kind, destination, 'tool-outcome-unknown 上次操作结果未知，须先核对原目标，未重放'), ...original, unknown: true }
    const saved = fact.status === 'saved' && !fact.dirty && fact.savedRevision === fact.currentRevision
    const written = fact.status === 'written' && fact.exportedRevision === fact.currentRevision
    const sameSession = fact.documentId === doc.documentId && fact.epoch === doc.epoch
    const binding = doc.binding.kind === 'file' ? doc.binding : undefined
    let stale = sameSession ? fact.currentRevision !== doc.revision : doc.dirty
    // Export fileVersion describes the output. Only the recorded input can identify a reopened source.
    if (prior.source) {
      if (!sameWorkspacePath(prior.source.path, binding?.path)) return
      if (!stale && prior.source.digest !== documentOperationDigest(doc.model)) {
        if (!prior.companion) return
        stale = true
      }
    } else if (saved) {
      if (!sameWorkspacePath(fact.path ?? destination, binding?.path)) return
      if (!stale && (fact.fileVersion ? fact.fileVersion !== binding?.version : !sameSession)) return
    } else if (!sameSession) return
    if (written && !stale) {
      const current = await workbenchExportWriter.inspect(fact.path ?? destination)
      if (!current) return
      if (!fact.fileVersion || fact.fileVersion !== current.fileVersion)
        return { ...original, ...failure(kind, fact.path ?? destination,
          '目标文件已被外部修改或替换，保留现文件，未覆盖'), fact }
    }
    const issues = fact.status === 'saved' ? [...fact.syntaxErrors ?? [], ...fact.missing ?? []]
      : fact.status === 'written' ? fact.playbackMissing : undefined
    const error = stale ? '当前稿与原交付版本不同，未重放' : issues?.length ? issues.join('\n')
      : (kind === 'source' ? saved : written) ? undefined : fact.reason ?? '上次交付未完成，未重放'
    return { ...original, destination: fact.path ?? destination, kind, fact, status: error ? 'failed' : 'delivered', error }
  }

  async deliver(runId: string, plan: DeliveryPlan, options: DeliveryOptions = {}): Promise<DeliveryResult> {
    const { workspaceRoot: root, delivery } = this.host
    validateDeliveryPaths(plan, root)
    const { signal, previous, only, commits = [], conflicts = [] } = options
    const source = projectPath(root, plan.to)
    const offlineKind: TargetKind = plan.offline && /\.zip$/i.test(plan.offline) ? 'web-package' : 'html-offline'
    const goals: [TargetKind, string | undefined][] = [
      ['source', plan.to], [offlineKind, plan.offline], ['mp4', plan.mp4], ['playback-html', plan.playback],
    ]
    const targets: TargetReceipt[] = []
    const record = async (target: TargetReceipt) => {
      targets.push(target)
      if (target.operationId || target.status === 'failed') await this.host.onDelivery?.(target)
    }
    const prior = (kind: TargetKind) => previous?.targets.find(t => !t.related && t.kind === kind)
    const binding = (file: string) => commits.find(c => sameWorkspacePath(c.path, file))
    const saveEntry = plan.save !== false && (plan.action === 'deliver' || !!binding(source) && !binding(source)?.unchanged)
    const requested = (kind: TargetKind, dest?: string) => kind === 'source' ? saveEntry : !!dest
    const finish = (): DeliveryResult => {
      const missing = goals.filter(([kind, dest]) => requested(kind, dest) &&
        !targets.some(t => !t.related && t.kind === kind && t.status === 'delivered')).map(([kind]) => kind)
      return { status: missing.length || targets.some(t => t.status === 'failed') ? 'partial' : 'completed', targets, missing }
    }
    const blocked = async (reason: string, code?: TargetReceipt['failureCode']) => {
      for (const [kind, dest] of goals) {
        if (!requested(kind, dest) || targets.some(t => t.kind === kind)) continue
        await record(failure(kind, projectPath(root, dest!), reason, code))
      }
      if (!targets.length) await record(failure('source', source, reason, code))
      return finish()
    }
    signal?.throwIfAborted()
    if (conflicts.length) return blocked(conflicts.join('\n'), 'write-conflict')
    let entry: DocumentSnapshot | undefined
    try {
      if (sourceFileKind(source) === 'glx-v2') {
        const { file } = await authorizedFile(this.host, runId, source, 'read')
        entry = await this.host.documents.open(file)
      } else entry = await readSource(this.host, runId, source, signal, binding(source))
    } catch (e) {
      signal?.throwIfAborted()
      return blocked(errorMessage(e))
    }
    if (!entry) return blocked('未找到原稿 ' + plan.to, 'missing-source')
    const snapshot = entry
    const { documentId, epoch, revision } = snapshot
    const pinned = { documentId, epoch, revision }
    const changed = (file: string, doc: DocumentSnapshot) => {
      const commit = binding(file)
      return !!commit && !matchesCommit(doc, commit)
    }
    if (changed(source, snapshot)) return blocked('写入冲突，交稿后原稿又有修改', 'write-conflict')
    const stale = previous && prior('source')?.revision !== undefined && prior('source')?.revision !== revision
    if (only && stale && only !== 'source') return blocked('原稿修订已改变，不能拼接不同版本的交付回执')
    const retain = (kind: TargetKind) => {
      const old = prior(kind)
      return old?.unknown || !stale && (only && kind !== only || old?.status === 'delivered')
    }
    const save = async (file: string, doc: DocumentSnapshot): Promise<TargetReceipt> => {
      signal?.throwIfAborted()
      const prior = await this.recover('source', file, doc)
      if (prior) return prior
      const receipt: TargetReceipt = { kind: 'source', destination: file, revision: doc.revision, status: 'delivered' }
      if (doc.dirty || doc.binding.kind !== 'file') {
        if (!binding(file)) await this.host.authorize(file, 'write', runId)
        signal?.throwIfAborted()
        const request = { runId, documentId: doc.documentId, epoch: doc.epoch, baseRevision: doc.revision, destination: file }
        const operationId = randomUUID(), requestDigest = documentDigest(request)
        receipt.operationId = operationId
        await this.host.onDeliveryStart?.({ runId, operationId, requestDigest, destination: file, kind: 'source', revision: doc.revision })
        try {
          signal?.throwIfAborted()
          receipt.fact = await delivery.save({ ...request, operationId, requestDigest })
        } catch (error) {
          return failedOperation('source', file, error, operationId)
        }
        const saved = receipt.fact
        receipt.destination = saved.path ?? file
        if (saved.status !== 'saved' || saved.dirty || saved.savedRevision !== doc.revision || saved.currentRevision !== doc.revision)
          return { ...receipt, status: 'failed', error: saved.reason ?? '保存时文档版本已变化',
            failureCode: saved.status === 'saved' || saved.currentRevision !== doc.revision ? 'write-conflict' : saved.failureCode }
      } else {
        // New files were written exclusively by the source transaction. A clean,
        // pre-existing input is not another save and gets no invented operation.
        receipt.operationId = binding(file)?.operationId
        receipt.fact = { status: 'saved', path: file, documentId: doc.documentId, epoch: doc.epoch,
          savedRevision: doc.revision, currentRevision: doc.revision, fileVersion: doc.binding.version, dirty: false, warnings: [] }
        if (isHtmlDocument(doc)) {
          const { syntaxErrors, missing } = await savedPageAnalysis(root, file, doc.model.source, doc.model.resources)
          Object.assign(receipt.fact, { syntaxErrors, missing })
        }
      }
      const { syntaxErrors = [], missing = [] } = receipt.fact
      if (syntaxErrors.length || missing.length) return { ...receipt, status: 'failed',
        failureCode: syntaxErrors.length ? 'source-syntax' : 'missing-resource', error: [...syntaxErrors, ...missing].join('\n') }
      return receipt
    }
    if (retain('source')) {
      targets.push(...previous?.targets.filter(t => t.kind === 'source') ?? [])
    } else {
      if (plan.save === false) targets.push({ kind: 'source', destination: source, revision, status: 'skipped' })
      else {
        const files = commits.filter(c => !c.unchanged && !sameWorkspacePath(c.path, source)).map(c => c.path)
        for (const file of [...files, source]) {
          const related = file !== source
          if (!related && !saveEntry) {
            targets.push({ kind: 'source', destination: source, revision, status: 'skipped' })
            continue
          }
          let target: TargetReceipt
          try {
            const doc = related ? await readSource(this.host, runId, file, signal, binding(file)) : snapshot
            target = !doc || changed(file, doc) ? failure('source', file, '写入冲突 ' + file, 'write-conflict')
              : await save(file, doc)
          } catch (error) {
            signal?.throwIfAborted()
            target = failure('source', file, errorMessage(error))
          }
          await record(related ? { ...target, related: true } : target)
          if (target.status === 'failed') return blocked(related ? '关联原稿尚未就绪' : '原稿尚未就绪')
        }
      }
    }
    const sourceResult = targets.find(t => !t.related && t.kind === 'source')
    let video = plan.video
    let sourceDigest: string | undefined
    const exportTargets = async () => {
      // Resolve both receipts before rendering either missing companion. The player
      // may have been the only successful export, even though MP4 comes first.
      const queue = []
      let inherited: ReturnType<typeof movieSettings>
      let mismatch: string | undefined
      for (const [kind, dest] of goals) {
        if (kind === 'source' || !dest) continue
        signal?.throwIfAborted()
        const destination = projectPath(root, dest)
        const keep = retain(kind)
        const receipt = keep ? prior(kind) : sameWorkspacePath(destination, sourceResult?.destination)
          ? failure(kind, destination, '另存原稿与导出目标重名') : await this.recover(kind, destination, snapshot)
        const companion = kind === 'mp4' ? plan.playback : kind === 'playback-html' ? plan.mp4 : undefined
        queue.push({ kind, destination, receipt, keep, companion })
        let settings = movieSettings(receipt)
        // A continuation may name just the missing file. Require an explicit
        // pair in this task's journal, then verify the same source and output.
        if (!companion && !receipt && !keep && kind !== 'html-offline' && kind !== 'web-package') {
          const other = kind === 'mp4' ? 'playback-html' : 'mp4'
          const paired = this.host.priorDeliveries?.find(op => op.kind === other && sameWorkspacePath(op.companion, destination))
          if (paired) {
            const prior = await this.recover(other, paired.destination, snapshot)
            settings = prior?.operationId === paired.operationId ? movieSettings(prior) : undefined
            if (!settings) mismatch = prior?.error ?? '无法确认原配对成品的版本和规格'
          }
        }
        if (companion && receipt?.status === 'failed') mismatch = receipt.error ?? '无法确认原配对成品的版本和规格'
        if (settings) {
          const requested = inherited ?? video
          const keys = Object.keys({ ...settings, ...requested }) as (keyof typeof settings)[]
          if (keys.some(key => (inherited || requested?.[key] !== undefined) && requested?.[key] !== settings[key]))
            mismatch = '上次成片与本次交付规格不一致'
          inherited = settings
        }
      }
      if (inherited) video = inherited
      for (const { kind, destination, receipt, keep, companion } of queue) {
        if (mismatch && kind !== 'html-offline' && kind !== 'web-package' && receipt?.status !== 'failed') {
          await record(failure(kind, destination, mismatch + '，已保留原成品，请沿用原版本与规格或另选目标重新交付一对'))
          continue
        }
        if (keep) { if (receipt) targets.push(receipt); continue }
        if (receipt) { await record(receipt); continue }
        signal?.throwIfAborted()
        let operationId: string | undefined
        let target: TargetReceipt
        try {
          if (kind !== 'html-offline' && kind !== 'web-package' && video?.duration === undefined) {
            // The renderer reads the registered film clock, including computed durations.
            const { observeWork } = await import('../hostObserveService.js')
            const probe = await observeWork({ host: this.host.documents, snapshot, signal, samplePageFrames: this.host.samplePageFrames, times: [0] })
            if (!probe.duration) throw Object.assign(new Error([...probe.errors, '作品未声明有效片长'].join('\n')), { code: 'missing-duration' })
            const stage = probe.stage
            const size = stage && stage.fixedSize !== false && videoOptionsSchema.pick({ width: true, height: true })
              .safeParse({ width: stage.width, height: stage.height }).data
            const fps = videoOptionsSchema.shape.fps.safeParse(stage?.fps).data
            video = { ...(!video?.width && !video?.height && size), ...(fps && { fps }), ...video, duration: probe.duration }
          }
          signal?.throwIfAborted()
          const request = { ...pinned, runId, expectedRevision: revision, destination, format: kind,
            ...(kind !== 'html-offline' && kind !== 'web-package' && { options: video }) }
          await this.host.authorize(destination, 'write', runId)
          signal?.throwIfAborted()
          const requestDigest = documentDigest(request)
          operationId = randomUUID()
          await this.host.onDeliveryStart?.({ runId, operationId, requestDigest, destination, kind, revision,
            ...(companion && { companion: projectPath(root, companion) }),
            source: { path: source, digest: sourceDigest ??= documentOperationDigest(snapshot.model) } })
          signal?.throwIfAborted()
          const result = await delivery.export({ ...request, operationId, requestDigest })
          const conflict = result.status === 'written' && (result.exportedRevision !== revision || result.currentRevision !== revision)
          const silent = kind !== 'html-offline' && kind !== 'web-package' && (video?.audio ?? result.video?.audio) === true && result.hasAudio === false
          const failureCode = conflict ? 'write-conflict' : result.playbackMissing?.length ? 'missing-resource'
            : silent ? 'missing-audio' : result.failureCode
          const error = result.status !== 'written' || !result.path ? result.reason || '未写出目标'
            : conflict ? '导出修订不符' : result.playbackMissing?.length ? result.playbackMissing.join('\n')
            : silent ? '未捕获到要求的音轨' : undefined
          target = { kind, destination: result.path ?? destination, operationId, revision, fact: result,
            status: error ? 'failed' : 'delivered', error, failureCode }
        } catch (error) {
          signal?.throwIfAborted()
          target = operationId ? failedOperation(kind, destination, error, operationId)
            : failure(kind, destination, errorMessage(error), (error as { code?: string }).code === 'missing-duration' ? 'missing-duration' : undefined)
        }
        await record(target)
      }
    }
    const submitted = sourceResult?.status === 'delivered' || (!snapshot.dirty && snapshot.binding.kind === 'file')
    if (plan.mp4 && (submitted || plan.playback))
      await withVideoPlaybackPair(exportTargets, { paired: !!plan.playback, submitted })
    else await exportTargets()
    return finish()
  }
}
