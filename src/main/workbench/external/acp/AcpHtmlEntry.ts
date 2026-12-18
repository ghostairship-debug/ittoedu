import { readdir, readFile } from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { htmlReplyCandidates } from '../../../../shared/html/htmlReplyCandidates'
import { scanHtmlSource } from '../../../../shared/html/htmlSourceScanner'
import type { ExecutionEventInput } from '../../../../shared/workbench/executionEvents'
import { isInsideRoot } from '../../../../shared/workbench/executionPermission'
import type { DocumentHostService } from '../../DocumentHostService'

export type HtmlDocuments = Pick<DocumentHostService, 'open' | 'agentFiles' | 'subscribeSaves' | 'registry'>
type Edit = { kind?: string; status?: string; paths: Set<string> }
const html = /\.html?$/i
const pageText = (source: string) => source.trim().replace(/\r\n/g, '\n')
const key = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file

/** Only enumerate the task root or a new first-level directory. */
async function listing(cwd: string) {
  const entries = await readdir(cwd, { withFileTypes: true })
  return {
    pages: entries.filter(entry => entry.isFile() && html.test(entry.name)).map(entry => path.join(cwd, entry.name)),
    folders: new Set(entries.filter(entry => entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git')
      .map(entry => entry.name)),
  }
}

/** One native turn, from just before prompting through end_turn. No background watcher. */
export class AcpHtmlEntry {
  private readonly edits = new Map<string, Edit>()
  private readonly changed = new Set<string>()
  private readonly saved = new Set<string>()
  private watcher?: FSWatcher
  private constructor(private readonly cwd: string, private readonly before?: Awaited<ReturnType<typeof listing>>) {}

  static async begin(cwd: string, discover: boolean) {
    const before = discover ? await listing(cwd).catch(() => undefined) : undefined
    const entry = new AcpHtmlEntry(cwd, before)
    // Windows reports nested names on one directory handle. Only observe the
    // existing subfolders for which we have no before/after filename listing.
    if (before?.folders.size) {
      try {
        entry.watcher = watch(cwd, { recursive: true, persistent: false }, (_, name) => {
          if (!name || !html.test(name)) return
          const parts = name.split(/[\\/]/)
          if (parts.length === 2 && before.folders.has(parts[0])) entry.changed.add(path.join(cwd, ...parts))
        })
        entry.watcher.on('error', () => entry.close())
      } catch { /* Root inventory and explicitly reported writes remain usable. */ }
    }
    return entry
  }

  close() { this.watcher?.close(); this.watcher = undefined }

  excludeWorkbenchSaves(documents: HtmlDocuments) {
    if (!this.before) return
    return documents.subscribeSaves(fact => {
      if (fact.status !== 'saved' || !html.test(fact.documentName) || !documents.registry.has(fact.documentId)) return
      const { binding } = documents.registry.get(fact.documentId).readIdentity()
      if (binding.kind === 'file') this.saved.add(key(binding.path))
    })
  }

  observe(id: string, update: Record<string, unknown>) {
    // The kind, paths and completion can be split across several ACP updates.
    const edit: Edit = this.edits.get(id) ?? { paths: new Set() }
    if (typeof update.kind === 'string') edit.kind = update.kind
    if (typeof update.status === 'string') edit.status = update.status
    const collect = (item: unknown, diff: boolean) => {
      if (!item || typeof item !== 'object' || !('path' in item) || typeof item.path !== 'string'
        || !html.test(item.path) || diff && (!('type' in item) || item.type !== 'diff')) return
      if (diff) edit.kind = 'edit'
      const filename = path.resolve(this.cwd, item.path)
      if (isInsideRoot(this.cwd, filename)) edit.paths.add(filename)
    }
    if (Array.isArray(update.locations)) update.locations.forEach(item => collect(item, false))
    if (Array.isArray(update.content)) update.content.forEach(item => collect(item, true))
    this.edits.set(id, edit)
  }

  private async candidates(hasReply: boolean) {
    const edits = [...this.edits.values()].filter(edit => (edit.kind === 'edit' || edit.kind === 'move') && edit.paths.size)
    if (edits.length) return { paths: [...new Set(edits.filter(edit => edit.status === 'completed').flatMap(edit => [...edit.paths]))] }
    const executed = [...this.edits.values()].some(edit => edit.status === 'completed'
      && (edit.kind === 'execute' || edit.kind === 'edit' || edit.kind === 'move'))
    if (!this.before || (!executed && !hasReply)) return { paths: [] }
    const after = await listing(this.cwd)
    const previous = new Set(this.before.pages.map(key))
    const paths = after.pages.filter(file => !previous.has(key(file)))
    for (const folder of after.folders) if (!this.before.folders.has(folder)) {
      const nested = await listing(path.join(this.cwd, folder))
      paths.push(...nested.pages)
    }
    paths.push(...this.changed)
    return { paths: paths.filter(file => !this.saved.has(key(file))), matchReply: !executed }
  }

  async receive(documents: HtmlDocuments, runId: string, reply: string, active: () => boolean):
    Promise<ExecutionEventInput['data'] | undefined> {
    let location = ''
    try {
      const pages = htmlReplyCandidates(reply)
      const { paths, matchReply } = await this.candidates(pages.length > 0)
      if (!paths.length || !active()) return
      if (matchReply && paths.length !== 1) return
      location = paths.map(filename => path.relative(this.cwd, filename)).join('\n')
      if (paths.length > 1) return { status: 'partial', label: '有多个网页入口，未自动打开', text: location }
      const file = await documents.agentFiles.resolveReadPath({ runId, workspaceRoot: this.cwd, permission: 'read-only' }, paths[0])
      if (!isInsideRoot(this.cwd, file) || !html.test(file)) throw new Error('文件未指向当前工作空间中的网页。')
      const source = await readFile(file, 'utf8')
      const same = pages.some(page => pageText(page.source) === pageText(source))
      if (matchReply && !same) return
      const { tokens, diagnostics } = scanHtmlSource(source)
      if (diagnostics.length || !tokens.some(token => token.kind === 'start-tag'
        && !['html', 'head', 'meta', 'title', 'style', 'link', 'body'].includes(token.name!) || token.kind === 'text' && source.slice(token.span.start, token.span.end).trim()))
        throw new Error(diagnostics[0]?.message || '还没有可预览的网页内容。')
      if (!active()) return
      // Opening a bound path reuses its current DocumentSession, including dirty
      // revisions. Neither the file nor a late copy in chat is a replacement edit.
      const document = await documents.open(file)
      const note = pages.length && !same
        ? '回复中的网页与文件不同，已保留原回复。' : ''
      return { status: 'ready', label: '网页文件可编辑', documentId: document.documentId,
        revision: document.revision, documentName: path.basename(file),
        text: [location, document.dirty ? '已保留当前未保存的修改。' : '', note].filter(Boolean).join(' ') }
    } catch (error) {
      return { status: 'partial', label: '未能自动打开网页', text: [location, error instanceof Error ? error.message : String(error)].filter(Boolean).join(' ') }
    } finally { this.close() }
  }
}
