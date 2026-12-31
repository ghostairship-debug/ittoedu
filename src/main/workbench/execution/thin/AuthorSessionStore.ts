import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { computeMinimalHumanDiff } from '../../../../core/tools/authorSourceDiff'

export { computeMinimalHumanDiff }

export interface AuthorFile {
  sha256: string
  text: string
  revision?: number
}
export interface AuthorSession {
  messages: AgentMessage[]
  files: Record<string, AuthorFile>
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
    const json = JSON.stringify(session)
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
