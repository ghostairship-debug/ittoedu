import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { documentDigest } from '../../../../core/documents/documentDigest'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'
import { isHtmlDocument } from '../../../../shared/workbench/htmlDocumentExport'
import { sourceFileKind } from '../../../../shared/workbench/sourceFileKind'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import { withVideoPlaybackPair } from '../../delivery/DocumentDeliveryService'
import { validateWorkspaceEntryName } from '../../WorkspaceFiles'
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

export async function readSource(host: ThinHost, runId: string, name: string, signal?: AbortSignal, commit?: SourceCommit) {
  const { file, exists } = await authorizedFile(host, runId, name, 'read')
  if (sourceFileKind(file) === 'glx-v2') throw new Error('不能按源文改写 GLX')
  const docs = host.documents
  signal?.throwIfAborted()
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

function failure(kind: TargetKind, destination: string, error: string, repairable = false): TargetReceipt {
  return { kind, destination, status: 'failed', error, repairable }
}

// Host errors here are literal diagnostics from Save, packaged HTML and exportVideo.
function repairable(reason: string) {
  return /语法错误|SyntaxError|未捕获到任何音轨|无音轨|没有采集到声音|全程静止|静止帧|文档版本已变化|写入冲突|版本冲突|未声明有效片长/.test(reason)
}

export class HostDeliveryCoordinator {
  constructor(private readonly host: ThinHost) {}

  async deliver(runId: string, plan: DeliveryPlan, options: DeliveryOptions = {}): Promise<DeliveryResult> {
    const { workspaceRoot: root, delivery } = this.host
    validateDeliveryPaths(plan, root)
    const { signal, previous, only, commits = [], conflicts = [] } = options
    const source = projectPath(root, plan.to)
    const goals: [TargetKind, string | undefined][] = [
      ['source', plan.to], ['html-offline', plan.offline], ['mp4', plan.mp4], ['playback-html', plan.playback],
    ]
    const targets: TargetReceipt[] = []
    const prior = (kind: TargetKind) => previous?.targets.find(t => t.kind === kind)
    const requested = (kind: TargetKind, dest?: string) => kind === 'source' ? plan.save !== false : !!dest
    const finish = (): DeliveryResult => {
      const missing = goals.filter(([kind, dest]) => requested(kind, dest) &&
        !targets.some(t => t.kind === kind && t.status === 'delivered')).map(([kind]) => kind)
      return { status: missing.length ? 'partial' : 'completed', targets, missing }
    }
    const blocked = (reason: string, repair = false) => {
      for (const [kind, dest] of goals) {
        if (!requested(kind, dest) || targets.some(t => t.kind === kind)) continue
        targets.push(failure(kind, dest!, reason, repair))
      }
      return finish()
    }
    signal?.throwIfAborted()
    if (conflicts.length) return blocked(conflicts.join('\n'), true)
    const binding = (file: string) => commits.find(c => sameWorkspacePath(c.path, file))
    let entry: DocumentSnapshot | undefined
    try {
      entry = await readSource(this.host, runId, source, signal, binding(source))
    } catch (e) {
      signal?.throwIfAborted()
      return blocked(errorMessage(e))
    }
    if (!entry) return blocked('未找到原稿 ' + plan.to, true)
    const snapshot = entry
    const { documentId, epoch, revision } = snapshot
    const pinned = { documentId, epoch, revision }
    const changed = (file: string, doc: DocumentSnapshot) => {
      const commit = binding(file)
      if (!commit) return false
      if (doc.documentId === commit.documentId && doc.revision === commit.revision) return false
      return !commit.savedVersion || doc.dirty || doc.binding.kind !== 'file' || doc.binding.version !== commit.savedVersion
    }
    if (changed(source, snapshot)) return blocked('写入冲突，交稿后原稿又有修改', true)
    const stale = previous && prior('source')?.revision !== undefined && prior('source')?.revision !== revision
    if (only && stale && only !== 'source') return blocked('原稿修订已改变，不能拼接不同版本的交付回执')
    const retain = (kind: TargetKind) => {
      const old = prior(kind)
      if (old?.unknown || !stale && (only && kind !== only || old?.status === 'delivered')) {
        if (old) targets.push(old)
        return true
      }
      return false
    }
    const save = async (file: string, doc: DocumentSnapshot): Promise<TargetReceipt> => {
      signal?.throwIfAborted()
      const receipt: TargetReceipt = { kind: 'source', destination: file, revision: doc.revision, status: 'delivered' }
      let problems: string[] = []
      if (doc.dirty || doc.binding.kind !== 'file') {
        const request = { runId, documentId: doc.documentId, epoch: doc.epoch, baseRevision: doc.revision, destination: file }
        receipt.operationId = randomUUID()
        // A matching live commit already received its per-edit grant. A separate
        // deliver request for a dirty document needs its own approval.
        if (!binding(file)) await this.host.authorize(file, 'write', runId)
        const saved = await delivery.save({ ...request, operationId: receipt.operationId, requestDigest: documentDigest(request) })
          .catch(error => {
            signal?.throwIfAborted()
            const reason = errorMessage(error)
            const known = repairable(reason) && (error as { code?: string }).code !== 'tool-outcome-unknown'
            return { ...receipt, status: 'failed' as const, error: reason, repairable: known, unknown: !known }
          })
        if ('kind' in saved) return saved
        signal?.throwIfAborted()
        if (saved.path) receipt.destination = saved.path
        if (saved.status !== 'saved' || saved.dirty || saved.savedRevision !== doc.revision) {
          const reason = saved.reason ?? '保存时文档版本已变化'
          return { ...receipt, status: 'failed', error: reason, repairable: repairable(reason) }
        }
        problems = [...saved.syntaxErrors ?? [], ...saved.missing ?? []]
      } else if (isHtmlDocument(doc)) {
        const analysis = await savedPageAnalysis(root, file, doc.model.source)
        problems = [...analysis.syntaxErrors, ...analysis.missing]
      }
      if (problems.length) return { ...receipt, status: 'failed', repairable: true, error: problems.join('\n') }
      return receipt
    }
    if (!retain('source')) {
      if (plan.save === false) targets.push({ kind: 'source', destination: source, revision, status: 'skipped' })
      else {
        try {
          for (const commit of commits) {
            if (sameWorkspacePath(commit.path, source)) continue
            const doc = await readSource(this.host, runId, commit.path, signal, commit)
            if (!doc || changed(commit.path, doc)) return blocked('写入冲突 ' + commit.path, true)
            const result = await save(commit.path, doc)
            if (result.status === 'failed') {
              targets.push({ ...result, destination: source, error: commit.path + ' ' + result.error })
              return blocked('关联原稿尚未就绪')
            }
          }
          targets.push(await save(source, snapshot))
        } catch (e) {
          signal?.throwIfAborted()
          targets.push(failure('source', source, errorMessage(e)))
        }
      }
    }
    const sourceResult = targets.find(t => t.kind === 'source')
    if (sourceResult?.status === 'failed') return blocked('原稿尚未就绪')
    let video = plan.video
    const exportTargets = async () => {
      for (const [kind, dest] of goals) {
        if (kind === 'source' || !dest || retain(kind)) continue
        signal?.throwIfAborted()
        const destination = projectPath(root, dest)
        if (sameWorkspacePath(destination, sourceResult?.destination)) {
          targets.push(failure(kind, destination, '另存原稿与导出目标重名'))
          continue
        }
        const operationId = randomUUID()
        try {
          if (kind !== 'html-offline' && video?.duration === undefined) {
            // The renderer reads the registered film clock, including computed durations.
            const { observeWork } = await import('../hostObserveService.js')
            const probe = await observeWork({ host: this.host.documents, snapshot, signal, samplePageFrames: this.host.samplePageFrames, times: [0] })
            if (!probe.duration) throw new Error([...probe.errors, '作品未声明有效片长'].join('\n'))
            video = { ...video, duration: probe.duration }
          }
          signal?.throwIfAborted()
          const request = { ...pinned, runId, expectedRevision: revision, destination, format: kind,
            ...(kind !== 'html-offline' && { options: video }) }
          await this.host.authorize(destination, 'write', runId)
          signal?.throwIfAborted()
          const result = await delivery.export({ ...request, operationId, requestDigest: documentDigest(request) })
          signal?.throwIfAborted()
          const path = result.path ?? destination
          const error = result.status !== 'written' || !result.path ? result.reason ?? '未写出目标'
            : result.exportedRevision !== undefined && result.exportedRevision !== revision ? '导出修订不符'
            : result.playbackMissing?.length ? result.playbackMissing.join('\n')
            : kind === 'mp4' && video?.audio !== false && result.hasAudio === false ? 'MP4 无音轨' : undefined
          targets.push({ kind, destination: path, operationId, revision,
            ...(error ? { status: 'failed', error, repairable: !!result.playbackMissing?.length || repairable(error) }
              : { status: 'delivered' }) })
        } catch (e) {
          signal?.throwIfAborted()
          const reason = errorMessage(e)
          const known = repairable(reason) && (e as { code?: string }).code !== 'tool-outcome-unknown'
          targets.push({ ...failure(kind, destination, reason, known), operationId, unknown: !known })
        }
      }
    }
    if (plan.mp4 && plan.playback) await withVideoPlaybackPair(exportTargets, { paired: true })
    else await exportTargets()
    return finish()
  }
}
