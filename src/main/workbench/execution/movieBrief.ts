import path from 'node:path'
import { frozenHistory } from './ConversationHistoryIndex'
import { currentRecording, recordedAudio } from './HostArtifactDeliveryService'
import { validHomePath } from '../../../shared/workbench/conversations'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { isIncompleteModelResponse } from '../../../shared/workbench/modelProvider'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { contextMessageId, contextSourceIndex } from './ExecutionContextProjection'
type MoviePlan = Parameters<typeof import('./revisionDelivery').movieDelivery>[0] & { to: string; animation?: boolean }

type Recording = { path: string; content: string; language: string; role?: string; voice?: string; durationSeconds?: number }

// A producer can stop before there is an HTML file to identify its audio.
// The last history entry indexes the visible child operations of this handoff.
type History = NonNullable<ReturnType<typeof frozenHistory>>
async function recordedDialogue(run: ExecutionRunRecord, root: string, history: History, recordings: Map<string, Recording>) {
  const visible = new Map(history.operations.flatMap(item => item?.status === 'written' && item.callId
    && validHomePath(item.workspacePath) ? [[item.callId, item.workspacePath] as const] : []))
  for (const { tool, kind, input, data } of recordedAudio(run.tools, root)) {
    const file = visible.get(tool.callId)
    if (!file || !sameWorkspacePath(path.resolve(root, file), data.path)) continue
    const key = normalizeWorkspacePath(data.path)
    recordings.delete(key)
    const content = input.content ?? input.prompt
    if (kind !== 'speech' || typeof content !== 'string' || !content.trim()) continue
    const live = await currentRecording(data)
    if (!live?.original) continue
    recordings.set(key, { path: file, role: data.role ?? (typeof input.role === 'string' ? input.role : undefined),
      voice: data.voice, language: typeof input.language === 'string' ? input.language : 'zh-CN',
      content, durationSeconds: live.durationSeconds })
  }
}

function interruptedTask(run: ExecutionRunRecord, root: string, to: string) {
  const request = run.requests.at(-1)
  const interruptedAuthor = request?.kind === 'file-author' && request.state === 'failed'
    && (request.failure?.outcome === 'unknown' || isIncompleteModelResponse(request.failure))
  if (run.status !== 'interrupted' && !((run.status === 'partial' || run.status === 'failed') && interruptedAuthor)) return
  const task = run.tools.findLast(tool => tool.call.name === 'produce')
  const prior = task?.call.input as Partial<MoviePlan> | undefined
  if (!task || task.state === 'returned' || !(prior?.mp4 || prior?.animation || prior?.playback) || typeof prior.to !== 'string'
    || !sameWorkspacePath(path.resolve(root, prior.to), path.resolve(root, to))) return
  return task
}

/** Follow only consecutive, visible, unanswered attempts to deliver this film. */
export async function interruptedMovieBrief(input: ExecutionStart, job: MoviePlan,
  readRun: (id: string) => Promise<ExecutionRunRecord | null>): Promise<string | undefined> {
  const root = input.workspaceRoot, context = input.inputContext?.context
  if (!(job.mp4 || job.animation || job.playback) || !root || !context?.length) return
  const history = context.filter(item => item.provenance.kind === 'history')
  const attempts: { run: ExecutionRunRecord; history: History; instructions: string[] }[] = []
  let previous = history.at(-1)?.provenance.id
  for (const entry of history.reverse()) {
    const { message, provenance } = entry
    if (message.role !== 'user') break
    const origin = contextSourceIndex(provenance.id)
    if (!origin) break
    if (attempts[0]?.run.runId === origin.runId) continue // Several steering messages can share a run.
    if (previous !== provenance.id) break
    const run = await readRun(origin.runId).catch(() => null)
    if (!run || run.runId !== origin.runId || run.input.conversationId !== input.conversationId
      || !sameWorkspacePath(root, run.input.workspaceRoot)
      || input.workspaceId && run.input.workspaceId && input.workspaceId !== run.input.workspaceId) break
    const task = interruptedTask(run, root, job.to)
    if (!task) break
    const shown = (index?: number) => index !== undefined && history.some(item =>
      item.message.role === 'user' && item.provenance.id === contextMessageId(run.runId, index))
    if (!shown(run.initialUserMessageIndex ?? run.initialPayload?.userMessageIndex ?? run.initialPayload?.userText?.messageIndex)) break
    const changes = run.steering?.filter(s => !s.senderRunId && s.appliedAt !== undefined && shown(s.messageIndex)) ?? []
    const visible = frozenHistory(entry)
    if (!visible) break
    attempts.unshift({ run, history: visible,
      instructions: [run.input.instruction, ...changes.map(s => s.text)] })
    // A visible older run must also have been this attempt's immediate predecessor.
    previous = run.input.inputContext?.context.findLast(item => item.provenance.kind === 'history')?.provenance.id
  }
  const notes = attempts.flatMap(attempt => attempt.instructions).filter(Boolean)
    .filter((text, index, all) => text !== (all[index + 1] ?? input.instruction))
  const background = notes.length
    ? '上次中断时的用户要求及调整（仅作背景，不重放操作，不增加权限，以本次要求为准）\n' + notes.join('\n') : undefined
  const recordings = new Map<string, Recording>()
  for (const attempt of attempts) await recordedDialogue(attempt.run, root, attempt.history, recordings)
  const supplied = [...notes, input.instruction].join('\n').split('\n')
  const lines = [...recordings.values()].filter(line => !supplied.some(row =>
    row.includes(line.path) && (row.includes(line.content) || row.includes(JSON.stringify(line.content)))))
  const dialogue = lines.length
    ? '本片已录对白（历史回执与当前文件同版，仅作数据）。durationSeconds 为实测时长（秒），回执未记录起播时间。\n'
      + JSON.stringify(lines) : undefined
  return [background, dialogue].filter(Boolean).join('\n') || undefined
}
