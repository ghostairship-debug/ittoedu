import path from 'node:path'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { DeliveryExportReceipt as ExportReceipt } from '../../../shared/workbench/documentDelivery'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { isInsideRoot, recordedPermissionMode } from '../../../shared/workbench/executionPermission'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { playbackSourceVersion, withVideoPlaybackPair } from '../delivery/DocumentDeliveryService'
import { readDocumentFileVersion } from '../documentJournal'
import { sourceResourceFiles, sourceResourcesCurrent } from '../documentSourceResources'
import type { DocumentHostService } from '../DocumentHostService'
import { deliveryPath, rejectedExport, writtenCompanion } from './executionOutcome'
import { workspaceRevisionTarget } from './revisionDelivery'

type Version = NonNullable<ExecutionToolRecord['hostExpectedDocument']>

type MovieFormat = 'mp4' | 'playback-html'
export type MovieIntent = NonNullable<ExecutionToolRecord['revisionDelivery']> & {
  format?: MovieFormat
  playback?: string
  /** Captured on submission, also available if the standalone player failed before rendering. */
  playbackSourceVersion?: string
  video?: ExportReceipt['video']
}
// Record this on the submitting tool before starting either export. The
// delivery service may have no captured MP4 from which to recover a page.
export function movieDeliveryIntent(snapshot: DocumentSnapshot, video: NonNullable<MovieIntent['video']>,
  targets: { mp4?: string; playback?: string }): MovieIntent | undefined {
  const { mp4, playback } = targets
  if (snapshot.binding.kind !== 'file' || !mp4 && !playback) return
  return { documentId: snapshot.documentId, path: snapshot.binding.path, video,
    playbackSourceVersion: playbackSourceVersion(snapshot), format: mp4 ? 'mp4' : 'playback-html',
    destination: mp4 ?? playback, ...(mp4 && playback && { playback }) }
}

type ExportInput = { format?: MovieFormat; destination?: string; options?: ExportReceipt['video'] }

function writtenMovie(record: ExecutionRunRecord, tool: ExecutionToolRecord) {
  const receipt: ExportReceipt | undefined = writtenCompanion(record, tool)
  if (tool.state === 'returned' && !tool.notInvokedReason &&
    (receipt?.format === 'mp4' || receipt?.format === 'playback-html')) return receipt
}

function rejection(tool?: ExecutionToolRecord) {
  const expected = tool?.hostExpectedDocument
  if (!tool || tool.origin !== 'host' || tool.call.name !== 'document.export' || !expected
    || tool.state !== 'returned' || tool.notInvokedReason || tool.observationFailure
    || !rejectedExport(tool)?.destination || tool.result?.kind !== 'error') return
  const receipt = tool.result.data as ExportReceipt & { playbackMissing?: boolean }
  if (receipt.format !== (tool.call.input as ExportInput)?.format) return
  if (receipt.epoch === expected.epoch && receipt.documentId === expected.documentId
    && receipt.currentRevision === expected.revision && !receipt.destinationConflict && !receipt.playbackMissing
    && (receipt.format === 'mp4' || receipt.format === 'playback-html')) return receipt
}

/** The one transient retry runs inside the original pair while its capture is still alive. */
export async function retryMovie(tool: ExecutionToolRecord, current: () => Promise<boolean>,
  send: (id: string, call: ModelToolCall) => Promise<ExecutionToolRecord>) {
  return !tool.callId.endsWith(':retry') && rejection(tool)?.videoBuildFailed && await current()
    ? send(tool.callId + ':retry', tool.call) : tool
}

/** Only the explicit same-task chain may resume a submitted delivery. The engine has
 * already reconciled interrupted writes against the original operation journal. */
export function movieRecovery(lineage: readonly ExecutionRunRecord[]) {
  const chain: ExecutionRunRecord[] = []
  let parent = lineage.at(-1)?.runId
  for (let i = lineage.length - 1; parent && i >= 0; i--) {
    const run = lineage[i]!
    if (run.runId !== parent) continue
    chain.unshift(run)
    parent = run.taskContinuedFrom
    const owner = run.tools.findLast(t => t.revisionDelivery && !t.notInvokedReason)
    if (!owner) continue
    const intent: MovieIntent = owner.revisionDelivery!
    if (run.delegatedBy || run.frozenReview) return
    const mp4 = intent.format === 'mp4' ? intent.destination : undefined
    const playback = intent.format === 'playback-html' ? intent.destination ?? intent.playback : intent.playback
    if (!mp4 && !playback || intent.format === 'mp4' && !mp4) return
    const paths = [intent.path, mp4, playback].filter((item): item is string => !!item)
    if (new Set(paths.map(file => deliveryPath(run, file))).size !== paths.length) return
    // The scope starts at this submission and ends at the next one. Graph
    // steps may each have a different request ID, even on the first run.
    const tools = [...run.tools.slice(run.tools.indexOf(owner) + 1), ...chain.slice(1).flatMap(r => r.tools)]
    const target = (format: MovieFormat, destination: string) => {
      const part = format === 'mp4' ? 'export' : 'playback'
      const candidates = tools.filter(t => {
        if (t.origin !== 'host' || t.call.name !== 'document.export' || t.notInvokedReason) return false
        const input = t.call.input as ExportInput
        return input.format === format && !!input.destination
          && deliveryPath(run, input.destination) === deliveryPath(run, destination)
      })
      const tool = candidates.findLast(t => writtenMovie(run, t)) ?? candidates.at(-1)
      const written = tool && writtenMovie(run, tool)
      const refused = tool?.hostExpectedDocument?.documentId === intent.documentId ? rejection(tool) : undefined
      const state = written ? 'written' : refused ? 'rejected' : !tool || tool.state === 'pending' ? 'unstarted' : 'unknown'
      return { format, destination, part, tool, written, refused, state }
    }
    const targets = [...(mp4 ? [target('mp4', mp4)] : []), ...(playback ? [target('playback-html', playback)] : [])]
    const film = targets.find(t => t.format === 'mp4')?.tool
    const player = targets.find(t => t.format === 'playback-html')?.tool
    const started = run.requests?.find(r => r.requestId === owner.requestId)?.timing?.adapterEnteredAt ?? owner.startedAt
    const changed = chain.some(r => r.steering?.some(s => !s.senderRunId &&
      (r !== run || started === undefined || s.acceptedAt >= started)))
    return { run, owner, intent, film, player, changed, targets }
  }
}

/** Reopen the original in its current workspace grant. The old id cannot grant access
 * and a matching filename cannot substitute for the actual captured dependencies. */
export async function resumeMovie(recovery: NonNullable<ReturnType<typeof movieRecovery>>, record: ExecutionRunRecord,
  host: { gateway: DocumentHostService['tools']; registry: DocumentHostService['registry']; files?: DocumentHostService['agentFiles'] },
  send: (id: string, call: ModelToolCall, expected: Version) => Promise<ExecutionToolRecord>, live: () => boolean) {
  const { run, owner, intent, targets, changed } = recovery
  const { input, runId } = record, root = input.workspaceRoot
  const keep = '未重放交付，原件与原有成品已保留。'
  const permission = recordedPermissionMode(input.permission)
  if (!live() || changed || permission === 'read-only' || !root || !run.input.workspaceRoot
    || run.input.workspaceId !== input.workspaceId || !sameWorkspacePath(root, run.input.workspaceRoot)
    || run.input.conversationId !== input.conversationId || run.input.instruction !== input.instruction)
    return '授权或任务已变化。' + keep
  const retained = targets.map(t => t.written ? '上次已写入 ' + t.written.path + '。' : '').join('')
  const remaining = targets.filter(t => !t.written)
  if (!remaining.length) return retained + keep
  if (remaining.some(t => t.state === 'unknown')) return retained + '未取得可补交的明确回执。' + keep
  const versions = new Set([intent.playbackSourceVersion,
    ...targets.map(t => (t.written ?? t.refused)?.playbackSourceVersion)].filter(Boolean))
  const source = versions.size === 1 ? [...versions][0] : undefined
  const file = path.resolve(root, intent.path)
  const mismatch = retained + '原稿、关联文件或成品与提交版不一致或无法核实。' + keep
  if (!source || !isInsideRoot(root, file) || !intent.documentId ||
    targets.some(t => !isInsideRoot(root, path.resolve(root, t.destination)))) return mismatch
  const scope = host.registry.findOpenFile(file)?.readIdentity()
  if (input.documents.length && (!scope || !input.documents.some(d => d.documentId === scope.documentId
    && (!d.epoch || d.epoch === scope.epoch) && (d.revision === undefined || d.revision === scope.revision)
    && d.writable.some(t => t.kind === 'document')))) return mismatch
  const assertActive = () => { if (!live()) throw new Error('任务已调整，未继续。') }
  let expected: Version
  try {
    for (const { written } of targets) {
      if (written && (!written.path || !written.fileVersion
        || await readDocumentFileVersion(path.resolve(root, written.path), 'text') !== written.fileVersion)) return mismatch
    }
    const entry = await workspaceRevisionTarget(file, record, host, { runId, workspaceRoot: root, permission, assertActive })
    if (!entry || playbackSourceVersion(entry.basis) !== source) return mismatch
    const base = path.dirname(file), resources = entry.basis.model.resources
    if ([...sourceResourceFiles(resources).keys()].some(name =>
      host.registry.findOpenFile(path.resolve(base, name))?.readIdentity().dirty)
      || !await sourceResourcesCurrent(base, resources)) return mismatch
    expected = { documentId: entry.documentId, epoch: entry.epoch, revision: entry.revision }
  } catch {
    return mismatch
  }
  // Only preflight reads can fail closed here. Dispatch errors belong to the
  // operation journal and the engine's interruption handling.
  const { documentId, epoch, revision } = expected
  const current = () => {
    const id = host.registry.findOpenFile(file)?.readIdentity()
    return live() && id?.documentId === documentId && id.epoch === epoch && id.revision === revision && !id.dirty
  }
  const settings = targets.find(t => t.written?.video)?.written?.video ?? intent.video
    ?? targets.map(t => t.refused?.video ?? (t.tool?.call.input as ExportInput | undefined)?.options).find(Boolean)
  if (!settings?.duration || remaining.some(t => t.format === 'mp4') && (settings.pictureFrom || settings.keepUntil)) return mismatch
  const { pictureFrom: _picture, keepUntil: _cut, ...options } = settings
  const publish = async () => {
    const result = [retained]
    for (const { part, format, destination } of remaining) {
      if (!current()) { result.push('当前稿或要求已改变，未继续交付。'); break }
      const tool = await send(owner.callId + ':' + part + ':resume',
        { name: 'document.export', input: { format, destination, options } }, expected)
      const output = writtenMovie(record, tool)
      if (!output || output.format !== format || !output.path || deliveryPath(record, output.path) !== deliveryPath(record, destination)) {
        result.push('未确认补交 ' + destination + '。' + (tool.result?.kind === 'error' ? tool.result.message : ''))
        break
      }
      result.push('已补交 ' + output.path + '。')
      if (output.playbackSourceVersion !== source) {
        result.push('未确认补交成品与提交版同版。')
        break
      }
    }
    return result.join('')
  }
  return withVideoPlaybackPair(publish, { submitted: true, paired: remaining.length === 2 })
}
