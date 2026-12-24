import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { literalTextMatches, sourceExcerpt } from '../../../core/tools/literalTextSearch'
import { rawPageRange, type htmlAuthorReadForEditing } from '../../../core/tools/htmlAuthorRead'

type View = 'author' | 'raw'
type SearchFile = { source: string; version: string; view?: View; author?: ReturnType<typeof htmlAuthorReadForEditing> }
type Entry = { name: string; kind: 'folder' | 'file' | 'unsupported' }
type DirectoryPosition = { directory: string; offset: number; digest?: string }
type FilePosition = { filename: string; offset: number; line: number; lineStart: number; version?: string; edit?: number; pending?: number[] }
interface Cursor {
  runId: string; root: string; query: string; view?: View; queue: DirectoryPosition[]; file?: FilePosition
  observed: Record<string, string>; scannedFiles: number; excludedCount: number; failedCount: number; createdAt: number
}
const ignoredDirectories = new Set(['.git', 'node_modules', 'dist', 'output', '.next', '.cache'])
const digest = (entries: Entry[]) => createHash('sha256').update(JSON.stringify(entries)).digest('hex')
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

/** Bounded literal text search with source versions and a position inside the current file. */
export class FileGrepPages {
  private readonly cursors = new Map<string, Cursor>()
  releaseRun(runId: string): void { for (const [id, value] of this.cursors) if (value.runId === runId) this.cursors.delete(id) }
  private begin(runId: string, root: string, query: string, kind: 'file' | 'directory', cursor?: string, view?: View): Cursor {
    if (!cursor) return { runId, root, query, view, queue: kind === 'directory' ? [{ directory: root, offset: 0 }] : [],
      ...(kind === 'file' ? { file: { filename: root, offset: 0, line: 1, lineStart: 0 } } : {}), observed: {}, scannedFiles: 0,
      excludedCount: 0, failedCount: 0, createdAt: Date.now() }
    const saved = this.cursors.get(cursor)
    if (!saved || saved.runId !== runId || !samePath(saved.root, root) || saved.query !== query || view && view !== saved.view)
      throw new Error('正文搜索游标已失效或不属于本次查询，请重新搜索')
    return structuredClone(saved)
  }
  private remember(state: Cursor): string {
    const id = randomUUID()
    this.cursors.set(id, structuredClone(state))
    return id
  }
  private async entries(directory: string): Promise<Entry[]> {
    return (await fs.readdir(directory, { withFileTypes: true })).map(item => ({ name: item.name,
      kind: (item.isSymbolicLink() ? 'unsupported' : item.isDirectory() ? 'folder' : item.isFile() ? 'file' : 'unsupported') as Entry['kind'] }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.name.localeCompare(b.name))
  }
  async search(input: { runId: string; root: string; kind: 'file' | 'directory'; query: string | string[]; limit: number; cursor?: string; view?: View;
    verifyDirectory: (directory: string) => Promise<string>;
    readFile: (filename: string, view?: View) => Promise<SearchFile> }) {
    const state = this.begin(input.runId, input.root, JSON.stringify(input.query), input.kind, input.cursor, input.view)
    const query = Array.isArray(input.query) ? [...new Set(input.query)] : input.query
    const terms = typeof query === 'string' ? [query] : query
    const matches: Array<ReturnType<typeof literalTextMatches>['matches'][number] & {
      path: string; version: string; view?: View; range?: { from: number; to: number }; embedded?: string
    }> = []
    const handEdits: Array<{
      path: string; version: string; key: string; text?: string; alt?: string
      textRevision?: { baseline: string; text?: string }; detachedText?: string; textEffect?: string
    }> = []
    const remaining = () => input.limit - matches.length - handEdits.length
    const excluded: Array<{ path: string; reason: string }> = [], failed: Array<{ path: string; reason: string }> = []
    // A resumed page must not silently join a different directory snapshot.
    for (const [directory, previous] of Object.entries(state.observed)) {
      const actual = await input.verifyDirectory(directory)
      if (!samePath(actual, directory) || digest(await this.entries(actual)) !== previous)
        throw new Error('搜索目录内容已改变，请从首页重新搜索')
    }
    let filesThisCall = 0, entriesThisCall = 0
    while (remaining() > 0 && filesThisCall < 100 && entriesThisCall < 2_000 && (state.file || state.queue.length)) {
      if (state.file) {
        const position = state.file
        let file: SearchFile
        try { file = await input.readFile(position.filename, state.view) }
        catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (/二进制|UTF-8|相应的文档|果铃工程|超过 16 MiB/.test(reason)) {
            state.excludedCount++
            if (excluded.length < 20) excluded.push({ path: position.filename, reason })
          } else {
            state.failedCount++
            if (failed.length < 20) failed.push({ path: position.filename, reason })
          }
          state.file = undefined; filesThisCall++; continue
        }
        if (position.version && position.version !== file.version) throw new Error('搜索中的文件版本已改变，请重新搜索')
        position.version = file.version
        // A single file can resume with its reported default. Directory entries may use different defaults.
        if (input.kind === 'file') state.view ??= file.view
        const found = literalTextMatches(file.source, query, { ...position, limit: remaining() })
        position.pending = found.pending
        for (const match of found.matches) {
          const range = file.author && !file.author.embedded && rawPageRange(file.author, { from: match.offset, to: match.offset + match.matchLength })
          matches.push({ path: position.filename, ...match, version: file.version, ...(file.view && { view: file.view }),
            ...(file.author?.embedded && { embedded: 'course-data 内页，按唯一未转义 oldText 局改。' }),
            ...(range && range.to - range.from === match.matchLength && { range }) })
        }
        if (found.truncated) {
          position.offset = found.offset; position.line = found.line; position.lineStart = found.lineStart
          break
        }
        // Display overrides are searchable, but are not writable offsets into the author's code.
        // A full page only needs a cursor if another matching override is still pending.
        const edits = file.author?.authoring?.edits ?? []
        let i = position.edit ?? 0
        for (; i < edits.length; i++) {
          const { key, text, inlineImage, textRevision, detachedText } = edits[i]!
          const alt = inlineImage?.alt
          if (!terms.some(term => text?.includes(term) || textRevision?.text?.includes(term)
            || detachedText?.includes(term) || alt?.includes(term))) continue
          if (!remaining()) break
          handEdits.push({ path: position.filename, version: file.version, key, text, alt, textRevision,
            ...(detachedText !== undefined && { detachedText, textEffect: '手改未接回，保留供恢复。' }) })
        }
        const local = file.author?.localRows ?? []
        for (; i >= edits.length && i < edits.length + local.length; i++) {
          const row = local[i - edits.length]!
          const term = terms.find(value => row.after.includes(value))
          if (!term) continue
          if (!remaining()) break
          const { excerpt } = sourceExcerpt(row.after, row.after.indexOf(term))
          handEdits.push({ path: position.filename, version: file.version, key: row.id.slice(0, 240),
            ...(row.detached ? { detachedText: excerpt, textEffect: '局部手改已失效，仅供恢复。' }
              : { text: excerpt, textEffect: '人工局部显示，非程序源码。核对原文与生效条件，勿全局替换。' }) })
        }
        if (i < edits.length + local.length) {
          position.offset = file.source.length
          position.edit = i
          break
        }
        state.file = undefined; state.scannedFiles++; filesThisCall++
        continue
      }
      const position = state.queue[0]!
      let actual: string, entries: Entry[]
      try {
        actual = await input.verifyDirectory(position.directory)
        if (!samePath(actual, position.directory)) throw new Error('目录位置已改变')
        entries = await this.entries(actual)
      } catch (error) {
        state.failedCount++
        if (failed.length < 20) failed.push({ path: position.directory, reason: error instanceof Error ? error.message : String(error) })
        state.queue.shift(); continue
      }
      const current = digest(entries)
      if (position.digest && position.digest !== current) throw new Error('搜索目录内容已改变，请从首页重新搜索')
      position.digest = current; state.observed[actual] = current
      if (position.offset >= entries.length) { state.queue.shift(); continue }
      const entry = entries[position.offset++]!, filename = path.join(actual, entry.name)
      if (position.offset === entries.length) state.queue.shift()
      entriesThisCall++
      if (entry.kind === 'unsupported' || entry.kind === 'folder' && ignoredDirectories.has(entry.name.toLowerCase())) {
        state.excludedCount++
        if (excluded.length < 20) excluded.push({ path: filename, reason: entry.kind === 'unsupported' ? '符号链接或不支持的目录项' : '默认排除目录' })
      } else if (entry.kind === 'folder') state.queue.push({ directory: filename, offset: 0 })
      else state.file = { filename, offset: 0, line: 1, lineStart: 0 }
    }
    const truncated = !!state.file || state.queue.length > 0
    return { matches, ...(handEdits.length && { handEdits }), scannedFiles: state.scannedFiles, excludedCount: state.excludedCount, failedCount: state.failedCount,
      excluded, failed, truncated, ...(truncated ? { nextCursor: this.remember(state) } : {}) }
  }
}
