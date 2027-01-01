import { createHash } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { documentRelativePathSchema } from '../../../shared/document/resources'
import { localSoundCues, localSoundNotation } from '../../../shared/workbench/localSoundCues'
import { currentRecording, recordedAudio, type RecordingKind } from './HostArtifactDeliveryService'
import type { GeneratedMediaResource, MediaStartResult } from '../media/MediaCapabilityService'
import { applyTextPatches, type LocatedEdit } from '../../../core/tools/textPatchMatch'
import { sourceEditsFromChanges } from '../../../shared/document/sourceMerge'
import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../../shared/html/htmlSourceStructure'
import { resolveRelative } from '../../../shared/html/resourcePath'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { ModelJsonObject, ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ToolResult } from '../../../shared/workbench/tools'
import { filmAudioTags } from './filmRead'
import { speechCastSources } from './speechCast'

export type SoloAudio = { kind: RecordingKind; result: ToolResult; take?: Take }
const wavPath = z.string().transform(value => value.replace(/\\/g, '/').replace(/^\.\//, ''))
  .pipe(documentRelativePathSchema.regex(/\.wav$/i)).optional()
const speech = z.strictObject({ path: wavPath, content: z.string().refine(value => !!value.trim()),
  language: z.string().trim().min(1).optional(), role: z.string().trim().min(1).optional(),
  voice: z.string().trim().min(1).optional() })
const sound = z.strictObject({ path: wavPath, kind: z.enum(['music', 'sfx']), content: z.string().trim().min(1),
  durationSeconds: z.number().positive().max(600).optional() })
const batch = z.strictObject({ takes: z.array(z.unknown()).min(1) })

function audioSchema(item: typeof speech | typeof sound) {
  const { $schema, ...take } = z.toJSONSchema(item, { io: 'input' })
  // The root remains an object for providers which reject top-level unions.
  return { type: 'object', additionalProperties: false, properties: {
    ...take.properties, takes: { type: 'array', minItems: 1, items: take },
  } } as ModelJsonObject
}

const recordingHint = '同批多项用 takes 数组，单项也可直接给。自动命名，回传相对路径和实长。指定 path 仅新建 .wav，失败仅补该项并沿用其路径。'
export const soloSpeech: ModelToolDefinition = {
  name: 'speak', inputSchema: audioSchema(speech),
  description: '本机配音。content 台词，language 默认 zh-CN，英语 en-US，可给已提供的 voice 和固定角色名 role。' + recordingHint,
}
export function soloSound(_tools: readonly ModelToolDefinition[] = []): ModelToolDefinition {
  return { name: 'sound', inputSchema: audioSchema(sound),
    description: '本机配乐和音效。' + recordingHint + '\ncontent 按 kind 写。' + (['music', 'sfx'] as const)
      .map(kind => kind + ' ' + localSoundNotation[kind] + ' 或预设 ' + localSoundCues[kind].join('/')).join('\n') }
}

export type Take = { kind: RecordingKind; path: string; content: string; mode: 'create'
  language?: string; role?: string; voice?: string; durationSeconds?: number }
export type AudioRecovery = {
  /** The original journal selected by the host, never by the author. */
  record: ExecutionRunRecord
  /** Associates each take with the original host job, even if no file was published. */
  jobCallIds?: readonly string[]
  saveResource?: (take: Take, resource: GeneratedMediaResource, i: number) => Promise<ToolResult>
}

function uncertain(result?: ToolResult) {
  if (!result) return true
  if (result.kind === 'error') return result.code.includes('outcome-unknown')
    || (result.data as { outcome?: string } | undefined)?.outcome === 'unknown'
  if (result.kind !== 'read') return false
  const data = result.data as { status?: string; job?: { status?: string } } | undefined
  return data?.status === 'unknown' || data?.status === 'pending' || !!data?.job && data.job.status !== 'ready'
}

export function productionAudioResult(result: ToolResult) {
  if (result.kind === 'read' && result.data && typeof result.data === 'object') {
    const { status, relativePath, durationSeconds, role, model, voice, speed, cue } = result.data as Record<string, unknown>
    if (status === 'written' && typeof relativePath === 'string' && relativePath)
      return { kind: 'read' as const, data: { status, relativePath, durationSeconds, role, model, voice, speed, cue } }
  }
  return result
}

function sameTake(take: Take, original: Record<string, unknown>) {
  return (original.content ?? original.prompt) === take.content
    && ['language', 'role', 'voice', 'durationSeconds'].every(field =>
      original[field] === undefined || take[field as keyof Take] === undefined || original[field] === take[field as keyof Take])
}

async function recoverTake(take: Take, i: number, recovery: AudioRecovery, autoNamed: boolean) {
  const { record, jobCallIds, saveResource } = recovery
  const root = record.input.workspaceRoot
  if (!root) throw new Error('无法核对工作区中的录音。')
  const file = path.resolve(root, take.path)
  const jobId = jobCallIds?.[i]
  const job = jobId && record.tools.find(tool => tool.callId === jobId)
  const result = job && job.call.name === 'media.start' && job.result?.kind === 'read'
    ? job.result.data as MediaStartResult : undefined
  const start = result?.status === 'started' && result.job?.status === 'ready' ? result : undefined
  const resource = start?.job.resources?.length === 1 ? start.job.resources[0] : undefined
  const prior = recordedAudio(record.tools, root).findLast(entry => sameWorkspacePath(file, entry.data.path)
    || autoNamed && (entry.tool.callId === jobId || resource && resource.source === entry.data.sourceId))
  if (prior) {
    const live = await currentRecording(prior.data)
    if (!live?.original || prior.kind !== take.kind || !sameTake(take, prior.input))
      throw new Error('原录音已变化或无法核对，未重录：' + take.path)
    return { kind: 'read' as const, data: { ...prior.data, durationSeconds: live.durationSeconds } }
  }
  for (const tool of record.tools) {
    if (tool.notInvokedReason || tool.state === 'pending') continue
    const input = tool.call.input as { path?: string; destination?: string; source?: string }
    const target = input?.path ?? input?.destination
    const writing = ['file.write', 'file.save', 'artifact.save'].includes(tool.call.name)
      && (typeof target === 'string' && sameWorkspacePath(file, path.resolve(root, target))
        || resource && input?.source === resource.source)
    const unresolved = tool.state === 'executing' || uncertain(tool.result)
    if ((tool.callId === jobId || writing) && unresolved)
      throw new Error('音频结果待核对，未重发：' + take.path)
  }
  // Recovery is opt-in. Only an explicitly unstarted journal entry can
  // enter synthesis. A missing operation binding is not a fresh request.
  if (job && job.state === 'pending' && !job.notInvokedReason) return
  if (job && start?.kind === take.kind
    && resource && saveResource && sameTake(take, job.call.input as Record<string, unknown>))
    return saveResource(take, resource, i)
  throw new Error('请核对原音频作业，未重发：' + take.path)
}

export async function recordSoloAudio(name: string, args: unknown, key: string, recordings: SoloAudio[],
  write: (input: Take, i: number) => Promise<ToolResult>, recovery?: AudioRecovery): Promise<string> {
  if (name !== 'speak' && name !== 'sound') throw new Error('当前节点未提供此工具。')
  const many = batch.safeParse(args).data
  const takes = many?.takes ?? [args]
  const receipts: unknown[] = []
  // The whole opaque operation identity distinguishes independent retakes.
  const stem = createHash('sha256').update(key).digest('hex').slice(0, 12)
  for (const [i, value] of takes.entries()) {
    const parsed = (name === 'speak' ? speech : sound).safeParse(value)
    if (!parsed.success) {
      receipts.push({ error: '请只给此项的创作参数。' + parsed.error.issues.map(issue =>
        [issue.path.join('.'), issue.message].filter(Boolean).join(' ')).join('，').slice(0, 240) })
      continue
    }
    const item = parsed.data
    const kind = 'kind' in item ? item.kind : 'speech'
    const file = item.path ?? 'take-' + stem + '-' + (i + 1) + '.wav'
    // Retain the original host call and receipt for each independent result.
    // Unknown, denied and known-bad inputs must not become another synthesis.
    const take: Take = { ...item, path: file, mode: 'create', kind }
    if (kind === 'speech' && !take.voice) take.language ??= 'zh-CN'
    const existing = recordings.findLast(entry => sameWorkspacePath(entry.take?.path, file))
    if (existing && (uncertain(existing.result) || existing.kind !== kind || !sameTake(take, existing.take!)))
      throw new Error('音频结果待核对，未重发：' + file)
    // Reserve before dispatch. A thrown transport error leaves this exact
    // take unresolved until reconciliation with the host journal.
    const entry: SoloAudio = existing ?? { kind, take, result: { kind: 'read', data: { status: 'unknown' } } }
    if (!existing) {
      recordings.push(entry)
      const restored = recovery && await recoverTake(take, i, recovery, !item.path)
      entry.result = restored ?? await write(take, i)
    }
    const result = entry.result
    if (uncertain(result)) throw new Error('音频结果待核对，未重发：' + file)
    const receipt = productionAudioResult(result)
    if (receipt.kind === 'read' && (receipt.data as { status?: string } | undefined)?.status === 'written') {
      const data = receipt.data as { relativePath: string; durationSeconds?: number; voice?: string }
      receipts.push(many ? { path: data.relativePath, durationSeconds: data.durationSeconds, voice: data.voice } : receipt)
    } else {
      recordings.splice(recordings.indexOf(entry), 1)
      const reason = result.kind === 'error' ? result.message : result.kind === 'read'
        ? (result.data as { message?: string } | undefined)?.message : undefined
      receipts.push({ path: file, error: reason ?? '未确认音频写入，请核对。' })
    }
  }
  return JSON.stringify(many ? { takes: receipts } : receipts[0])
}

export function* timedAudioSources(html: string, entry: string) {
  const { roots } = inspectHtmlSource(html)
  let folder = path.posix.dirname(entry.replace(/\\/g, '/'))
  const base = flattenHtmlSourceNodes(roots).find(n => n.name === 'base' && 'href' in n.attributes)?.attributes.href?.trim()
  if (base && !/^[?#]/.test(base)) {
    const local = resolveRelative(folder, base.endsWith('/') ? base + 'index.html' : base)
    if (!local) return
    folder = path.posix.dirname(local)
  }
  for (const { from, at, attributes, kind } of filmAudioTags(roots)) {
    if (at === undefined || !attributes.src) continue
    const src = resolveRelative(folder, attributes.src)
    if (src && !src.includes('\0')) yield { from, attributes, kind, src }
  }
}

// "data-recorded-duration" stores the last generated value. An unmarked
// duration, or one that differs from that value, belongs to the author.
function audioEdits(html: string, entry: string, recordings: readonly SoloAudio[],
  changed?: (start: number, end: number) => boolean) {
  const files = new Map<string, { kind: string; duration?: number }>()
  for (const { kind, result } of recordings) {
    if (kind !== 'speech' && kind !== 'music' && kind !== 'sfx') continue
    if (result.kind !== 'read' || !result.data || typeof result.data !== 'object') continue
    const { status, relativePath, durationSeconds } = result.data as Record<string, unknown>
    if (status !== 'written' || typeof relativePath !== 'string' || !relativePath) continue
    const name = path.posix.normalize(normalizeWorkspacePath(relativePath))
    const duration = typeof durationSeconds === 'number' && durationSeconds > 0 && Number.isFinite(durationSeconds)
      ? durationSeconds : undefined
    files.set(name, { kind, duration })
  }
  const edits: LocatedEdit[] = []
  if (!files.size) return edits

  for (const { from, attributes: a, src } of timedAudioSources(html, entry)) {
    const file = files.get(normalizeWorkspacePath(src))
    if (!file) continue
    const tag = parseHtmlStartTag(html, from)
    if (!tag || html[tag.end - 1] !== '>') continue
    const attribute = (name: string) => tag.attributes.find(attr => attr.name === name)?.valueSpan
    const ref = attribute('src')
    if (!ref || changed && !changed(ref.start, ref.end) && !a['data-recorded-duration']) continue
    let extra = 'data-video-track' in a ? '' : ' data-video-track="' + file.kind + '"'
    const duration = a['data-duration'], recorded = a['data-recorded-duration']
    if (file.duration && (duration === undefined || !!recorded && duration === recorded)) {
      for (const name of ['data-duration', 'data-recorded-duration']) {
        const span = attribute(name)
        const text = String(file.duration)
        if (!(name in a)) extra += ' ' + name + '="' + text + '"'
        else if (span && a[name] !== text) edits.push({ from: span.start, to: span.end, text })
      }
    }
    if (extra) {
      const end = tag.end - (tag.selfClosing ? 2 : 1)
      const at = from + html.slice(from, end).trimEnd().length
      edits.push({ from: at, to: at, text: extra })
    }
  }
  return edits
}

export function completeSoloAudio(html: string, entry: string, recordings: readonly SoloAudio[]): string {
  const edits = audioEdits(html, entry, recordings)
  return edits.length ? applyTextPatches(html, edits) : html
}

// Use the run journal, including recovered successful writes. No model field
// can identify a host recording, change an earlier take or pick another run.
type ReadRun = (id: string) => Promise<ExecutionRunRecord | null>
async function recordingSource(record: ExecutionRunRecord | undefined, filename: string, html: string, readRun?: ReadRun) {
  const root = record?.input.workspaceRoot
  if (!record || !root || !isInsideRoot(root, filename)) return
  const entry = path.relative(root, filename)
  const recordings: SoloAudio[] = []
  const history = readRun && speechCastSources(record.input, entry, html)
  const runs = readRun && history ? await Promise.all(history.runIds.map(id => readRun(id).catch(() => null))) : []
  const receipts = [...(history?.referenced(runs) ?? []), ...recordedAudio(record.tools, root)]
  const files = new Map(receipts.map(item => [normalizeWorkspacePath(item.data.path), item]))
  for (const { kind, data } of files.values()) {
    const live = await currentRecording(data)
    if (live) recordings.push({ kind, result: { kind: 'read', data: {
      relativePath: data.relativePath, status: 'written', durationSeconds: live.durationSeconds,
    } } })
  }
  if (recordings.length) return { entry, recordings }
}

export async function completeSoloAudioSource(record: ExecutionRunRecord, filename: string, html: string, readRun?: ReadRun) {
  const input = await recordingSource(record, filename, html, readRun)
  return input ? completeSoloAudio(html, input.entry, input.recordings) : html
}

/** Compose with the authorized source edits for one undo. An existing
 * auto-timing marker also follows a replacement at the same URL. */
export async function completeSoloAudioEdits(record: ExecutionRunRecord | undefined, filename: string, source: string,
  edits: LocatedEdit[], readRun?: ReadRun) {
  if (!record || !record.tools.length && !readRun) return
  const next = applyTextPatches(source, edits)
  const input = await recordingSource(record, filename, next, readRun)
  if (!input) return
  let shift = 0
  const changes = [...edits].sort((a, b) => a.from - b.from).map(edit => {
    const from = edit.from + shift, inserted = edit.text.length
    shift += inserted - (edit.to - edit.from)
    return { from, to: from + inserted }
  })
  const derived = audioEdits(next, input.entry, input.recordings, (start, end) =>
    changes.some(change => change.from < end && change.to > start))
  if (!derived.length) return
  const prepared = applyTextPatches(next, derived)
  if (edits.length === 1 && edits[0]!.from === 0 && edits[0]!.to === source.length) {
    edits[0]!.text = prepared
    return
  }
  // Compose measured attribute spans with the exact ranges already approved
  // for patching. In particular, a src-only patch can update a later duration.
  const order = (items: LocatedEdit[]) => [...items].sort((a, b) => b.from - a.from)
    .map(({ from, to, text }) => ({ from, to, inserted: text.length }))
  const combined = sourceEditsFromChanges(source, prepared, [...order(edits), ...order(derived)])
  if (!combined) throw new Error('录音引用已变化，请按当前稿更新。')
  edits.splice(0, edits.length, ...combined)
}
