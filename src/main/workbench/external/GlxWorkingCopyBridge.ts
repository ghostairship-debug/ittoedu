import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assertSourcePath, pathKey, SourcePathError } from '../../../core/v2/projectPaths'
import type { ProjectData, ProjectSessionPort } from '../../../core/v2/guolingProject'
import { programSelections } from '../execution/programSelectionContext'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../../shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../../shared/html/programScriptMerge'
import { mergeCoeditHtml } from '../../../shared/html/v2/coeditThreeWayMerge'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'

/** Main supplies a single authorized session, bound to its document and epoch.
 * snapshot() includes the unsaved draft. commit() must check the revision and
 * grant in the session queue and dispatch ONE undoable operation, never save. */
export type GlxWorkingCopySession = ProjectSessionPort
export interface GlxWorkingCopyHost {
  session: GlxWorkingCopySession
  temporaryRoot?: string
  media?: Record<string, { digest: string; stream(): AsyncIterable<Uint8Array> }>
  recover?(result: Extract<GlxWorkingCopyResult, { status: 'conflict' }>): Promise<string>
}

type Content = ProjectData['files'][string]
type Change = { path: string; external?: Content }
export type GlxWorkingCopyResult =
  | { status: 'unchanged' | 'applied'; revision: number; paths: string[] }
  | { status: 'conflict'; revision: number; conflicts: (Change & {
      base?: Content; human?: Content; humanPath?: string
      reason: 'same-field' | 'binary' | 'create-delete' | 'stale-revision' | SourcePathError['reason']
    })[]; pending: Change[]; recoveryDocumentId?: string }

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
    readonly summary: ReturnType<typeof programSelections>['contexts'][number]
      | { revision: number; originals: string[]; contexts: ReturnType<typeof programSelections>['contexts'] },
    private readonly media: Map<string, string>,
  ) {}

  static async materialize(session: GlxWorkingCopySession, temporaryRoot = tmpdir(), media?: GlxWorkingCopyHost['media'],
    selection?: ExecutionDocumentReference['glxSelection'], targets?: readonly import('../../../shared/workbench/tools').ToolTarget[]) {
    const project = session.snapshot()
    const base = structuredClone(project.files)
    const { paths, contexts } = programSelections(project, session.revision, { glxSelection: selection, selection: targets })
    const summary = paths.length || contexts.length > 1 ? { revision: session.revision, originals: paths, contexts } : contexts[0]!
    const names = new Map<string, string>()
    for (const path of [...Object.keys(base), ...Object.keys(media ?? {})]) checkPath(path, names)
    const root = await mkdtemp(join(await realpath(temporaryRoot), 'guoling-native-'))
    const copy = new GlxWorkingCopyBridge(root, session, base, await lstat(root), summary, new Map())
    try {
      for (const [path, data] of Object.entries(base)) {
        const file = join(root, path)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, data, { flag: 'wx', mode: 0o600 })
      }
      // Media stays with the driver's streaming owner, never a second inline asset.
      for (const [path, source] of Object.entries(media ?? {})) {
        const file = join(root, path)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, source.stream(), { flag: 'wx', mode: 0o600 })
        copy.media.set(path, source.digest)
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
    const names = new Map([...Object.keys(this.base), ...this.media.keys()].map(path => [pathKey(path), path]))
    const removed = new Set(Object.keys(this.base))
    const missingMedia = new Set(this.media.keys())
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
          if (missingMedia.delete(path)) {
            const digest = createHash('sha256')
            for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk)
            if (digest.digest('hex') !== this.media.get(path)) throw new Error('请通过媒体导入替换工程中的流式媒体。')
            continue
          }
          const value = await handle.readFile()
          const base = contentAt(this.base, path)
          if (same(value, base)) continue
          const text = typeof base === 'string' || base === undefined && /\.(?:html?|css|[cm]?js|json|csv|txt|vtt|svg)$/i.test(path)
          changes.push({ path, external: text ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value) : value })
        } finally { await handle.close() }
      }
    }
    await visit('')
    if (missingMedia.size) throw new Error('工作副本缺少工程中的流式媒体。')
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
    try {
      return { status: 'applied', paths, revision: await this.session.commit({ ...next, files }, revision) }
    } catch (error) {
      // The session validates the final file set and its live references before
      // installing anything. Media names can be indexed after the added file.
      if (error instanceof SourcePathError) {
        const change = pending.find(item => error.reason === 'missing-source'
          ? item.external === undefined && item.path === error.path
          : item.external !== undefined && (item.path === error.path || item.path === error.otherPath))
        if (!change) throw error
        const humanPath = change.path === error.path ? error.otherPath ?? change.path : error.path
        return { status: 'conflict', revision, pending, conflicts: [{ ...change, reason: error.reason,
          base: contentAt(this.base, change.path), humanPath, human: contentAt(next.files, humanPath) }] }
      }
      // A queued human edit can win after the three-way comparison. Preserve
      // the submitted branch without replaying a commit or dropping a file.
      if ((error as { code?: string })?.code !== 'stale-revision') throw error
      const latest = this.session.snapshot()
      return { status: 'conflict', revision: this.session.revision, pending,
        conflicts: pending.map(change => ({ ...change, reason: 'stale-revision',
          base: contentAt(this.base, change.path), human: contentAt(latest.files, change.path) })) }
    }
  }

  async release() {
    if (this.closed) return
    this.closed = true
    // Closing the owning GLX session may already have removed the entire tree.
    try { await this.verifyRoot() }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    await rm(this.root, { recursive: true, force: true, maxRetries: 3 })
  }
}
