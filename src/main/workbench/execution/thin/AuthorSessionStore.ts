import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { GuolingAssistant } from './types'
import { computeMinimalHumanDiff } from '../../../../core/tools/authorSourceDiff'
import { observedPatch, type ObservedFragment } from '../../../../core/tools/sourceEdit'
import type { DocumentSnapshot } from '../../../../shared/workbench/document'

export { computeMinimalHumanDiff, observedPatch }

export interface AuthorFile {
  sha256: string
  text: string
  revision?: number
}
type Baseline = Partial<AuthorFile> & { fragments?: ObservedFragment[] }
export interface AuthorSession {
  messages: AgentMessage[]
  files: Record<string, Baseline>
  mediaAliases?: Record<string, string>
}

/** References are available for the live request. A later edit keeps the
 * description and the author's conclusions, never a stale client video ID. */
function authorHistory(messages: AgentMessage[]): AgentMessage[] {
  return messages.flatMap<AgentMessage>(message => {
    if (message.role === 'user' && 'draftFrames' in message && Array.isArray(message.content))
      return [{ role: 'user', timestamp: message.timestamp, content: message.content.filter(c => c.type === 'text') }]
    if (message.role === 'user' && 'guolingMedia' in message) {
      const { guolingMedia, ...history } = message
      return [{ ...history, content: [...(typeof history.content === 'string' ? [{ type: 'text' as const, text: history.content }] : history.content),
        { type: 'text', text: '以上为历史引用。本次未重新附上历史音视频或采样画面。' }] }]
    }
    if (message.role === 'toolResult') {
      if (message.toolName === 'observe') return [{ ...message, content: message.content.filter(c => c.type === 'text') }]
      if (message.toolName === 'video_read') return []
      if (message.toolName === 'read_reference_media' || message.toolName === 'read_video_frames') return [{ ...message, details: {} }]
    }
    if (message.role === 'assistant' && message.content.some(c => c.type === 'toolCall' && c.name === 'video_read')) {
      const content = message.content.filter(c => c.type !== 'toolCall' || c.name !== 'video_read')
      if (!content.some(c => c.type !== 'thinking')) return []
      const native = (message as GuolingAssistant).guolingNativeResponses
      const output = native?.output.filter(item => item.type !== 'video_metadata_call' && item.type !== 'video_read_call')
      return [{ ...message, content, ...(native && { guolingNativeResponses: { ...native, output } }) }]
    }
    return [message]
  })
}

export function rememberFragment(file: Baseline, doc: DocumentSnapshot, from: number, end: number) {
  const { documentId, epoch, revision, model: { source } } = doc
  end = Math.min(end, source.length)
  const fragments = (file.fragments ?? []).filter(f => {
    if (f.documentId !== documentId || f.epoch !== epoch || f.revision !== revision)
      return f.from < from || f.from + f.text.length > end
    if (f.from > end || f.from + f.text.length < from) return true
    from = Math.min(f.from, from)
    end = Math.max(f.from + f.text.length, end)
    return false
  })
  file.fragments = [...fragments, { documentId, epoch, revision, from, text: source.slice(from, end) }]
}

export function authorFile(text: string, revision?: number): AuthorFile {
  return { text, revision, sha256: createHash('sha256').update(text).digest('hex') }
}

export function hasStablePrefix<T>(before: readonly T[], after: readonly T[]): boolean {
  return before.length <= after.length && JSON.stringify(before) === JSON.stringify(after.slice(0, before.length))
}

/** Append only human changes. Read through the same live document owner used by patch. */
export async function humanChanges(session: AuthorSession, read: (name: string) => Promise<AuthorFile | undefined>) {
  const changes: string[] = []
  for (const [name, prior] of Object.entries(session.files)) {
    if (prior.text === undefined) continue
    const current = await read(name)
    if (!current) {
      changes.push(name + ' 已移除')
      delete session.files[name]
      continue
    }
    if (prior.sha256 !== current.sha256) {
      const diff = computeMinimalHumanDiff(prior.text, current.text)
      if (diff) changes.push(name + '\n' + diff)
    }
    // A bounded notice never constitutes a complete read.
  }
  return changes.length ? '\n当前稿有外部修改，请保留并合入。\n' + changes.join('\n') : ''
}

export class AuthorSessionStore {
  constructor(private readonly directory: string) {}

  private file(conversationId: string, workKey: string) {
    const id = createHash('sha256').update(JSON.stringify([conversationId, workKey])).digest('hex')
    return path.join(this.directory, id + '.json')
  }

  async has(conversationId: string, workKey: string): Promise<boolean> {
    return access(this.file(conversationId, workKey)).then(() => true, () => false)
  }

  async load(conversationId: string, workKey: string): Promise<AuthorSession> {
    try {
      const session: AuthorSession = JSON.parse(await readFile(this.file(conversationId, workKey), 'utf8'))
      if (!Array.isArray(session.messages) || !session.files) throw new Error('作者会话损坏，保留原记录')
      return session
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { messages: [], files: {} }
      throw error
    }
  }

  async save(conversationId: string, workKey: string, session: AuthorSession) {
    const file = this.file(conversationId, workKey)
    const temporary = file + '.' + randomUUID() + '.tmp'
    const json = JSON.stringify({ ...session, messages: authorHistory(session.messages) })
    await mkdir(this.directory, { recursive: true })
    const handle = await open(temporary, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(json)
        await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, file)
    } finally { await rm(temporary, { force: true }) }
  }
}
