import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

function isGone(pid: number): boolean {
  try { process.kill(pid, 0) }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
  return false
}

/**
 * Disposable material only. Drafts and pending publications belong to the journal.
 * Windows does not implement ACL isolation via Node's 0700. Use the caller's
 * private userData directory and keep persisted GLX content encrypted here too.
 */
export class GlxWorkspace {
  private readonly root: string
  private readonly sessions = new Map<string, Promise<string>>()
  readonly ready: Promise<void>

  constructor(private readonly userData: string) {
    this.root = path.resolve(userData, 'glx-sessions')
    this.ready = this.cleanup()
    // A host can open legacy documents without ever requesting a GLX session.
    // Preserve the rejection for the first GLX caller.
    void this.ready.catch(() => undefined)
  }

  private async checkRoot(directory = this.root): Promise<void> {
    const stat = await fs.lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('GLX 会话根目录无效')
  }

  private async cleanup(): Promise<void> {
    try { await this.checkRoot() }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      const owner = /^session-([1-9]\d*)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.exec(entry.name)
      if (entry.isDirectory() && owner && isGone(Number(owner[1])))
        await fs.rm(path.join(this.root, entry.name), { recursive: true, force: true }).catch(() => undefined)
    }
  }

  create(documentId: string): Promise<string> {
    const active = this.sessions.get(documentId)
    if (active) return active
    const opening = this.ready.then(async () => {
      await fs.mkdir(this.root, { mode: 0o700, recursive: true })
      await this.checkRoot()
      const directory = path.join(this.root, `session-${process.pid}-${randomUUID()}`)
      await fs.mkdir(directory, { mode: 0o700 })
      return directory
    })
    this.sessions.set(documentId, opening)
    void opening.catch(() => { if (this.sessions.get(documentId) === opening) this.sessions.delete(documentId) })
    return opening
  }

  private mediaPath(documentId: string): string {
    return path.resolve(this.userData, 'glx-recovery-media', createHash('sha256').update(documentId).digest('hex'))
  }

  /** Unsaved encrypted imports follow the journal owner, never the process PID. */
  async mediaDirectory(documentId: string): Promise<string> {
    const directory = this.mediaPath(documentId)
    const parent = path.dirname(directory)
    await fs.mkdir(parent, { recursive: true, mode: 0o700 })
    await this.checkRoot(parent)
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    await this.checkRoot(directory)
    return directory
  }

  async close(documentId: string, finalized = true): Promise<void> {
    const opening = this.sessions.get(documentId)
    if (!opening) return
    const directory = await opening
    await this.checkRoot()
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
    if (this.sessions.get(documentId) === opening) this.sessions.delete(documentId)
    if (finalized) {
      const media = this.mediaPath(documentId)
      try {
        await this.checkRoot(path.dirname(media))
        await this.checkRoot(media)
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      await fs.rm(media, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
