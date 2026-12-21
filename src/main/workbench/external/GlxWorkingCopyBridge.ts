import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assertSourcePath, pathKey } from '../../../core/v2/projectPaths'
import type { ProjectData, ProjectSessionPort } from '../../../core/v2/guolingProject'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../../shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../../shared/html/programScriptMerge'
import { mergeCoeditHtml } from '../../../shared/html/v2/coeditThreeWayMerge'

/** Main supplies a single authorized session, bound to its document and epoch.
 * snapshot() includes the unsaved draft. commit() must check the revision and
 * grant in the session queue and dispatch ONE undoable operation, never save. */
export type GlxWorkingCopySession = ProjectSessionPort

type Content = ProjectData['files'][string]
type Change = { path: string; external?: Content }
export type GlxWorkingCopyResult =
  | { status: 'unchanged' | 'applied'; revision: number; paths: string[] }
  | { status: 'conflict'; revision: number; conflicts: (Change & {
      base?: Content; human?: Content; reason: 'same-field' | 'binary' | 'create-delete'
    })[]; pending: Change[] }

const bytes = (value: Content) => typeof value === 'string' ? Buffer.from(value) : value
const contentAt = (files: ProjectData['files'], path: string) => Object.hasOwn(files, path) ? files[path] : undefined
function same(a?: Content, b?: Content) {
  return a === b || a !== undefined && b !== undefined && Buffer.compare(bytes(a), bytes(b)) === 0
}

function mergeText(path: string, base: string, human: string, external: string) {
  const html = /\.html?$/i.test(path)
  if (html) {
    const report = mergeCoeditHtml({ base, human, ai: external })
    if (report.status === 'merged') return report.html
    if (report.status === 'conflict' || report.unplaced.some(item => item.reason === 'missing')) return
    // Offset merges cannot transfer a class/text edit onto a reordered
    // sibling. Only fall back while the external tag sequence is intact.
    const fields = (source: string) => {
      const markup: string[] = [], text: string[] = []
      for (const token of scanHtmlSource(source).tokens) {
        const raw = source.slice(token.span.start, token.span.end)
        if (token.kind === 'start-tag' || token.kind === 'end-tag') markup.push(raw)
        if (token.kind === 'text') text[markup.length] = (text[markup.length] ?? '') + raw
      }
      return { markup, text }
    }
    const before = fields(base), after = fields(external), local = fields(human)
    if (before.markup.length !== after.markup.length || before.markup.some((tag, i) => tag !== after.markup[i])) return
    // Different character spans can still be edits to the same displayed field.
    for (let i = 0; i <= before.markup.length; i++) {
      if (before.text[i] !== after.text[i] && (local.markup.length !== before.markup.length ||
        local.text[i] !== before.text[i] && local.text[i] !== after.text[i])) return
    }
  }
  // Ordinary source edits (including scripts) need no element mapping.
  const plan = html || /\.[cm]?js$/i.test(path)
    ? planProgramScriptMerge(base, human, external, html ? 'html' : 'module')
    : planDocumentSourceMerge(base, human, external)
  if (!plan.conflicts.length) return mergedDocumentSource(plan)
}

function checkPath(path: string, names: Map<string, string>) {
  assertSourcePath(path)
  const key = pathKey(path)
  if (names.has(key) && names.get(key) !== path) throw new Error(`工作副本路径别名冲突：${path}`)
  names.set(key, path)
}

/** One native turn reads a private, frozen checkout. Human changes after
 * checkout must never move its merge base, even on a later MCP read. */
export class GlxWorkingCopyBridge {
  private closed = false
  private merging = false

  private constructor(
    readonly root: string,
    private readonly session: GlxWorkingCopySession,
    private readonly base: ProjectData['files'],
    private readonly directory: { dev: number; ino: number },
  ) {}

  static async materialize(session: GlxWorkingCopySession, temporaryRoot = tmpdir()) {
    const base = structuredClone(session.snapshot().files)
    const names = new Map<string, string>()
    for (const path of Object.keys(base)) checkPath(path, names)
    const root = await mkdtemp(join(await realpath(temporaryRoot), 'guoling-native-'))
    const copy = new GlxWorkingCopyBridge(root, session, base, await lstat(root))
    try {
      for (const [path, data] of Object.entries(base)) {
        const file = join(root, path)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, data, { flag: 'wx', mode: 0o600 })
      }
      return copy
    } catch (error) {
      await copy.release()
      throw error
    }
  }

  private async verifyRoot() {
    const stat = await lstat(this.root)
    if (!stat.isDirectory() || stat.dev !== this.directory.dev || stat.ino !== this.directory.ino)
      throw new Error('外接工作副本根目录已被替换')
  }

  private async changes() {
    await this.verifyRoot()
    const names = new Map(Object.keys(this.base).map(path => [pathKey(path), path]))
    const removed = new Set(Object.keys(this.base))
    const changes: Change[] = []
    const visit = async (dir: string) => {
      for (const name of await readdir(join(this.root, dir))) {
        const path = dir ? `${dir}/${name}` : name
        checkPath(path, names) // rejects .guoling before reading any entry in it
        const file = join(this.root, path)
        const info = await lstat(file)
        if (info.isSymbolicLink() || await realpath(file) !== file) throw new Error(`工作副本含链接：${path}`)
        if (info.isDirectory()) { await visit(path); continue }
        if (!info.isFile() || info.nlink !== 1) throw new Error(`工作副本含链接或特殊文件：${path}`)
        removed.delete(path)
        const handle = await open(file, 'r')
        try {
          const actual = await handle.stat()
          if (actual.dev !== info.dev || actual.ino !== info.ino || actual.nlink !== 1)
            throw new Error(`读取时工作副本文件已被替换：${path}`)
          const value = await handle.readFile()
          const base = contentAt(this.base, path)
          if (same(value, base)) continue
          const text = typeof base === 'string' || base === undefined && /\.(?:html?|css|[cm]?js|json|csv|txt|vtt|svg)$/i.test(path)
          changes.push({ path, external: text ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value) : value })
        } finally { await handle.close() }
      }
    }
    await visit('')
    for (const path of removed) changes.push({ path })
    return changes
  }

  /** Called only on confirmed native success. Preserve the whole proposal
   * in the Main-only conflict report, even after its directory is released. */
  async merge(authorize?: (paths: string[]) => Promise<void>): Promise<GlxWorkingCopyResult> {
    if (this.closed || this.merging) throw new Error('工作副本已释放或已回流')
    this.merging = true
    const pending = await this.changes()
    if (pending.length) await authorize?.(pending.map(change => change.path))
    if (this.closed) throw new Error('工作副本已撤销')
    const revision = this.session.revision
    const next = this.session.snapshot()
    const files = { ...next.files }
    const conflicts: Extract<GlxWorkingCopyResult, { status: 'conflict' }>['conflicts'] = []
    const paths: string[] = []
    for (const { path, external } of pending) {
      const base = contentAt(this.base, path), human = contentAt(files, path)
      if (same(human, external)) continue
      if (same(base, human)) {
        if (external === undefined) delete files[path]
        else files[path] = external
      } else {
        const merged = typeof base === 'string' && typeof human === 'string' && typeof external === 'string'
          ? mergeText(path, base, human, external) : undefined
        if (merged === undefined) {
          const reason = base === undefined || human === undefined || external === undefined ? 'create-delete'
            : typeof base === 'string' ? 'same-field' : 'binary'
          conflicts.push({ path, reason, base, human, external })
          continue
        }
        if (merged === human) continue
        files[path] = merged
      }
      paths.push(path)
    }
    if (conflicts.length) return { status: 'conflict', revision, conflicts, pending }
    if (!paths.length) return { status: 'unchanged', revision, paths }
    return { status: 'applied', paths, revision: await this.session.commit({ ...next, files }, revision) }
  }

  async release() {
    if (this.closed) return
    this.closed = true
    await this.verifyRoot()
    await rm(this.root, { recursive: true, force: true, maxRetries: 3 })
  }
}
