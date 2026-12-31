import { frozenHistory } from './ConversationHistoryIndex'
import { currentRecording, recordedAudio, type ArtifactDeliveryResult } from './HostArtifactDeliveryService'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { htmlOwner, localReference } from '../../../shared/html/v2/glxLocalReference'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { contextSourceIndex } from './ExecutionContextProjection'

type SpeakingVoice = Pick<ArtifactDeliveryResult, 'role' | 'voice'>
export type SpeechCast = {
  hint: string
  match(source: { path: string; version: string }): SpeakingVoice | undefined
}

// Only consider recordings referenced by the edited page. The conversation
// index selects which old receipts to read, never a directory or a new grant.
export function speechCastSources(input: Pick<ExecutionStart, 'inputContext' | 'workspaceRoot' | 'conversationId'>,
  to: string, html: string) {
  const root = input.workspaceRoot
  const names = new Map<string, string>()
  const ids = new Map<string, Set<string>>()
  if (root && input.inputContext?.context.length) {
    const { tokens } = scanHtmlSource(html)
    const owner = htmlOwner(to.replace(/\\/g, '/'), tokens)
    for (const tag of tokens) {
      if (tag.kind !== 'start-tag' || tag.name !== 'audio' && tag.name !== 'source') continue
      const src = tag.attributes?.find(a => a.name === 'src')?.decodedValue
      const file = src && localReference(owner, src)
      if (file && file.toLowerCase().endsWith('.wav')) names.set(normalizeWorkspacePath(file), file)
    }
    for (const entry of input.inputContext.context) {
      const history = frozenHistory(entry)
      const origin = history && contextSourceIndex(history.sourceId)
      if (!history || !origin) continue
      for (const op of history.operations) {
        if (!op?.callId || op.status !== 'written' || !op.workspacePath || !names.has(normalizeWorkspacePath(op.workspacePath))) continue
        if (!ids.has(origin.runId)) ids.set(origin.runId, new Set())
        ids.get(origin.runId)!.add(op.callId)
      }
    }
  }

  function* referenced(runs: readonly (ExecutionRunRecord | null | undefined)[]) {
    for (const run of runs) {
      if (!root || !run || !ids.has(run.runId) || run.input.conversationId !== input.conversationId
        || !sameWorkspacePath(run.input.workspaceRoot, root)) continue
      for (const entry of recordedAudio(run.tools, root)) {
        if (ids.get(run.runId)!.has(entry.tool.callId) && names.has(normalizeWorkspacePath(entry.data.relativePath))) yield entry
      }
    }
  }

  async function resolve(runs: readonly (ExecutionRunRecord | null | undefined)[]): Promise<SpeechCast> {
    const receipts = new Map<string, { version: string; name: string; cast: SpeakingVoice }>()
    for (const { data, kind, input: take } of referenced(runs)) {
      const name = names.get(normalizeWorkspacePath(data.relativePath))
      const role = data.role ?? (typeof take.role === 'string' ? take.role : undefined)
      if (!name || kind !== 'speech' || !(data.voice || role)) continue
      const current = await currentRecording(data)
      if (current?.original) receipts.set(normalizeWorkspacePath(data.path),
        { name, version: current.version, cast: { role, voice: data.voice } })
    }
    const groups = new Map<string, SpeakingVoice & { files: string[] }>()
    for (const { name, cast } of receipts.values()) {
      const key = JSON.stringify(cast)
      if (!groups.has(key)) groups.set(key, { ...cast, files: [] })
      groups.get(key)!.files.push(name)
    }
    return {
      hint: groups.size ? '上次配音（已核当前文件；续录沿用原 role，用户指定换声时按新要求）\n'
        + JSON.stringify([...groups.values()]) : '',
      match(source) {
        const receipt = receipts.get(normalizeWorkspacePath(source.path))
        if (receipt && (receipt.version === source.version || 'sha256:' + receipt.version === source.version)) return receipt.cast
      },
    }
  }
  return { runIds: [...ids.keys()], resolve, referenced }
}
