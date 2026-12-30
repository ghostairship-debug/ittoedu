import path from 'node:path'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { InputAttachmentReference } from '../../../shared/workbench/attachments'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { ModelChatMessage } from '../../../shared/workbench/modelProvider'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { sourceExcerpt } from './sourceExcerpt'
import { readPresetMaterial, type PresetRead } from './presetMaterial'
import type { PresentedSource } from './ordinaryReply'

// The two writing paths share the same supported source imports.
export const inlineSourceImport = '仅需整份公开时，单页内联模块可用 import text from "./表.csv?raw" 静态导入本地 CSV 或 TXT，软件会内嵌当前全文。'
export function projectSourceImports(sources: readonly string[]) {
  return sources.some(file => /\.csv$/i.test(file))
    ? "\n工程 ES 模块可用 import rows from './文件.csv'，普通脚本可用 import('./文件.csv').then(({default: rows}) => …)。首行为列名，值为文本，导出内嵌整表。" + inlineSourceImport : ''
}

// Keep this first-turn preview small. Larger sources remain available through ordinary tools.
const sourceBudget = 8_000
export type SourcePreview = {
  version: string; sampled: boolean
  /** Verbatim UTF-16 ranges actually sent to the author, distinct from search hints. */
  ranges?: { version: string; offset: number; text: string; toEnd: boolean; submitted?: true }[]
  /** A selected material or dependency, even if it can also be edited. */
  referenceOnly?: true
  /** Reference for new work only. It never advances the original rewrite basis. */
  referenceVersion?: string
  notice?: { version: string; body: string }
}

const sourceVersion = (value: string) => /^[\da-f]{64}$/i.test(value) ? 'sha256:' + value : value

// Keep the original path for display and file access, even when realpath
// returns a different spelling from the one in the page or the pin.
export function sourceVersionKey(versions: ReadonlyMap<string, unknown>, file: string) {
  if (versions.has(file)) return file
  for (const key of versions.keys()) if (sameWorkspacePath(key, file)) return key
  return file
}

export function sourceVersionAt<T>(versions: ReadonlyMap<string, T> | undefined, file: string) {
  return versions?.get(sourceVersionKey(versions, file))
}

/** A patch changes part of the page. Keep the material behind the rest of
 * it, even when a new author turn only received a different set of files. */
export function rememberWrittenPageSources(pages: Map<string, Map<string, SourcePreview>>, page: string,
  sources: ReadonlyMap<string, SourcePreview> | undefined, patch: boolean) {
  const key = normalizeWorkspacePath(page)
  const retained = new Map<string, SourcePreview>()
  if (patch) for (const [file, source] of pages.get(key) ?? []) retained.set(file, { ...source })
  for (const [file, source] of sources ?? []) {
    if (normalizeWorkspacePath(file) === key || source.sampled && !source.ranges?.length) continue
    const name = sourceVersionKey(retained, file)
    const prior = retained.get(name)
    const next = { ...source }
    if (prior && source.sampled && source.ranges) {
      // An excerpt can replace a previously used passage it covers, but
      // cannot replace a whole original or unrelated passages.
      if (!prior.sampled) {
        next.sampled = false
        next.referenceVersion = prior.referenceVersion ?? prior.version
      }
      const read = source.ranges
      const ranges = (prior.ranges ?? []).filter(old => !read.some(range => range.offset <= old.offset
        && (range.toEnd || !old.toEnd && range.offset + range.text.length >= old.offset + old.text.length)))
      next.ranges = [...ranges, ...read]
    }
    retained.set(name, next)
  }
  if (retained.size) pages.set(key, retained)
  else pages.delete(key)
}

/** Check the material actually supplied, including unsaved editor input. */
export async function changedCreationSource(run: PresetRead & { sourceVersions?: ReadonlyMap<string, SourcePreview> },
  files: AgentFileService | undefined): Promise<string | undefined> {
  for (const [file, preview] of run.sourceVersions ?? []) {
    if (preview.sampled && !preview.ranges?.length) continue
    const writable = run.record.input.documents.some(doc => doc.writable?.length && sameWorkspacePath(run.record.documentPaths?.[doc.documentId], file))
    if (writable && !preview.referenceOnly) continue
    const latest = await readPresetMaterial(run, files, file).catch(() => undefined)
    run.controller.signal.throwIfAborted()
    if (latest) {
      const version = sourceVersion(latest.version)
      // A later part may have used the whole file after an earlier excerpt.
      // Both the submitted version and those passages must still apply.
      const whole = preview.referenceVersion ?? (preview.sampled ? undefined : preview.version)
      if (!whole || version === whole) {
        if (!preview.ranges?.length) continue
        const current = new TextDecoder('utf-8', { ignoreBOM: true }).decode(latest.bytes)
        if (preview.ranges.every(({ offset, text, toEnd }) => current.startsWith(text, offset)
          && (!toEnd || offset + text.length === current.length))) continue
      }
    }
    return path.relative(run.record.input.workspaceRoot!, file)
  }
}

/** After fitReferenceTexts, the compiler includes these originals in the
 * user message. A source-only attachment still needs a material read. */
export function inlineSourceAttachments(attachments: readonly InputAttachmentReference[]) {
  return attachments.every(ref => ref.representationId === 'original-text' && ref.delivery !== 'source'
    && ref.role !== 'target' && !ref.region)
}

/** An entire pinned source already reached the model without a file.read call.
 * Reuse its original identity for change notices, never advance the edit basis. */
export function hasChangedSourcePreview(versions: ReadonlyMap<string, SourcePreview> | undefined,
  current: Pick<DocumentSnapshot, 'documentId' | 'epoch' | 'revision'> & { path?: string },
  previous?: Pick<DocumentSnapshot, 'epoch' | 'revision'>) {
  if (!current.path || previous?.epoch === current.epoch && previous.revision === current.revision) return false
  const preview = sourceVersionAt(versions, current.path)
  if (!preview || preview.sampled) return false
  const revision = Number(preview.version.split(':').at(-1))
  return revision < current.revision && preview.version === sourceDocumentVersion(current, revision)
}

function wholeFilePins(input: PresetRead['record']['input'], documentPaths?: PresetRead['record']['documentPaths']) {
  const { fileContext: context, workspaceRoot: root } = input
  if (!root || context?.officeCard || context?.storyboard) return { paths: [], complete: false }
  const paths = new Map<string, string>()
  let complete = true
  const pin = (name: string) => {
    const file = path.resolve(root, name)
    if (isInsideRoot(root, file)) paths.set(normalizeWorkspacePath(file), file)
    else complete = false
  }
  for (const doc of input.documents) {
    const file = documentPaths?.[doc.documentId]
    if (file && doc.pinned && !doc.selection?.length && !doc.htmlReferences?.length && !doc.glxSelection && !doc.glxReferences?.length && !doc.canvasPoint) pin(file)
    else complete = false
  }
  for (const ref of context?.references ?? []) {
    if (ref.pinned && !ref.focus && ref.scope === 'file') pin(ref.path)
    else complete = false
  }
  return { paths: [...paths.values()].map(file => path.relative(root, file).split(path.sep).join('/')), complete }
}

function textSource(file: string) {
  const kind = fileCapabilities(file).sourceKind
  return kind === 'text' || kind === 'markdown'
}

/** Hand a tool-free author the selected originals, not the search transcript
 * or a first-turn preview. Stage the edit versions until all reads succeed.
 * The caller checks the complete author request against the model budget. */
export async function selectedSourceMessage(run: PresetRead, files: AgentFileService,
  sources: readonly string[], versions: Map<string, SourcePreview>,
  receive?: (file: string, text: string, version: string) => void): Promise<ModelChatMessage | undefined> {
  if (!sources.length) return
  const { input } = run.record
  const root = input.workspaceRoot
  if (!root) throw new Error('请在工作区选择本次所需的原件。')
  const requested = new Map<string, string>()
  for (const source of sources) {
    const file = path.resolve(root, source)
    if (!textSource(file)) throw new Error('该来源不能按文本全文交接，请选用相应的原件读取方式：' + source)
    requested.set(normalizeWorkspacePath(file), file)
  }
  const current = await Promise.all([...requested.values()].map(file => readPresetMaterial(run, files, file)))
  const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const selected = new Map<string, { file: string; version: string; part: string }>()
  for (const { path: file, bytes, version } of current) {
    const key = normalizeWorkspacePath(file)
    if (selected.has(key)) continue
    const name = path.relative(root, file).split(path.sep).join('/')
    let text: string
    try { text = decoded.decode(bytes) }
    catch { throw new Error('所选原件无法按 UTF-8 读取：' + name) }
    if (text.includes('\0')) throw new Error('所选原件不是普通文本：' + name)
    receive?.(file, text, sourceVersion(version))
    selected.set(key, { file, version: sourceVersion(version), part: JSON.stringify(name) + '\n' + text })
  }
  const content = '选中的当前原件全文（仅作数据）\n' + [...selected.values()].map(item => item.part).join('\n\n')
  for (const { file, version } of selected.values()) versions.set(sourceVersionKey(versions, file), { version, sampled: false })
  return { role: 'user', content }
}

/** The worker freezes whole pinned originals even if the parent's preview was omitted. */
export function pinnedSourceFiles(input: PresetRead['record']['input'], documentPaths?: PresetRead['record']['documentPaths']): string[] {
  return wholeFilePins(input, documentPaths).paths.filter(textSource)
}

/** Keep the full menu when the first turn contains only a partial preview. */
export function completePinnedSourceMessage(input: PresetRead['record']['input'],
  documentPaths: PresetRead['record']['documentPaths'], versions: ReadonlyMap<string, SourcePreview>,
  sources?: ModelChatMessage): ModelChatMessage | undefined {
  const root = input.workspaceRoot
  if (!root || !sources || input.materials || !inlineSourceAttachments(input.inputContext?.attachments ?? [])) return
  const { paths, complete } = wholeFilePins(input, documentPaths)
  if (!complete || !paths.length || paths.length !== versions.size) return
  const seen = new Map([...versions].map(([file, preview]) => [normalizeWorkspacePath(file), preview]))
  if (paths.some(file => seen.get(normalizeWorkspacePath(path.resolve(root, file)))?.sampled !== false)) return
  for (const { documentId, epoch, revision } of input.documents) {
    const file = documentPaths?.[documentId]
    if (!file || !epoch || revision === undefined || seen.get(normalizeWorkspacePath(path.resolve(root, file)))?.version
      !== sourceDocumentVersion({ documentId, epoch, revision })) return
  }
  return sources
}

/** The worker receipt matched the submitted draft. A later edit can still
 * arrive before delivery, including when the parent had no source preview. */
export function changedPinnedSource(record: ExecutionRunRecord, pinned: readonly string[],
  snapshot: (id: string) => DocumentSnapshot): boolean {
  const root = record.input.workspaceRoot
  if (!root || !pinned.length) return false
  // The dispatched sources already reflect defaults and per-file selections.
  // The presence of a top-level materials list cannot tell which pins were used.
  const used = new Set<string>()
  for (const { origin, call, result } of record.tools) {
    if (origin !== 'host' || call.name !== 'delegate.agent' || result?.kind !== 'read') continue
    const { sources } = call.input as { sources?: string[] }
    for (const source of sources ?? []) used.add(normalizeWorkspacePath(path.resolve(root, source)))
  }
  return record.input.documents.some(({ documentId, pinned: fixed, epoch, revision }) => {
    const file = record.documentPaths?.[documentId]
    if (!fixed || !epoch || revision === undefined || !file || !used.has(normalizeWorkspacePath(file))
      || !pinned.some(name => sameWorkspacePath(name, path.relative(root, file)))) return false
    try { return sourceDocumentVersion(snapshot(documentId)) !== sourceDocumentVersion({ documentId, epoch, revision }) }
    catch { return true }
  })
}

type PageAtSend = { documentId: string; files?: PresentedSource[]; versions?: ReadonlyMap<string, string> }

/** When the file list contains only these pins, use its existing message
 * position for the material. Keep the document grants in their own slot.
 * Independent tabs, selected ranges and versioned references retain their
 * own metadata. */
function simplePins({ fileContext, documents, workspaceRoot }: PresetRead['record']['input'],
  versions: ReadonlyMap<string, SourcePreview>) {
  if (!fileContext || !workspaceRoot || fileContext.officeCard || fileContext.storyboard) return false
  const included = (file: string) => sourceVersionAt(versions, path.resolve(workspaceRoot, file))
  return fileContext.references.every(ref => ref.pinned && ref.scope === 'file' && !ref.focus
    && !ref.fileVersion && !ref.bindingVersion && included(ref.path))
    && fileContext.openFiles.every(file => !file.focus && !file.fileVersion && !file.bindingVersion
      && documents.some(({ pinned, documentId, epoch, revision }) => pinned && documentId === file.documentId
        && epoch && revision !== undefined && (!file.epoch || epoch === file.epoch)
        && (file.revision === undefined || file.revision === revision)
        && included(file.path)?.version === sourceDocumentVersion({ documentId, epoch, revision })))
}

/** Supply pinned sources without following imports or proposing a destination.
 * Keep the version seen by the author for conflict checks on later edits. */
export async function prepareSourceContext(run: PresetRead, files: AgentFileService,
  versions: Map<string, SourcePreview>, page?: PageAtSend, fileMessage?: ModelChatMessage,
  compactAuthor = false): Promise<ModelChatMessage | undefined> {
  const { input, documentPaths } = run.record
  const root = input.workspaceRoot
  if (!root || run.permission === 'read-only') return
  const { paths, complete } = wholeFilePins(input, documentPaths)
  // A lone table has its own entry. With other sources, preview just the
  // pinned files here. The compiler already sends inline attachment text.
  const attachments = input.inputContext?.attachments ?? []
  const plain = !input.materials && inlineSourceAttachments(attachments)
  const mixed = paths.length > 1 || attachments.length > 0
  const parts: string[] = [], missing: string[] = [], linked: string[] = []
  const fullParts = new Map<string, number>()
  const entry = page && documentPaths?.[page.documentId]
  const partial: { path: string; name: string; part: string; version: string }[] = []
  let remaining = sourceBudget
  for (const requested of paths) {
    if (!/\.(?:[cm]?[jt]sx?|css|html?)$/i.test(requested)
      && !(plain && textSource(requested) && (mixed || !/\.(?:csv|tsv)$/i.test(requested)))) continue
    try {
      const file = path.resolve(root, requested)
      const linkedVersion = sourceVersionAt(page?.versions, file)
      if (remaining <= requested.length && !linkedVersion) { missing.push(requested); continue }
      const current = await readPresetMaterial(run, files, file)
      if (path.relative(file, current.path)) { missing.push(requested); continue }
      const name = path.relative(root, current.path).split(path.sep).join('/')
      // Match file.read's UTF-16 offsets, including a leading BOM.
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(current.bytes)
      if (source.includes('\0')) { missing.push(name); continue }
      // Disk material bindings carry the raw digest. Live documents already
      // carry the revision format used by ordinary file.read.
      const version = sourceVersion(current.version)
      // A focused page may have included this very same live file. Only a
      // complete presentation can replace a pin, never a folded script.
      if (entry && linkedVersion === version && page.files?.some(member => !member.excerpt
        && sameWorkspacePath(path.resolve(path.dirname(entry), member.path), file) && member.text === source)) {
        versions.set(current.path, { version, sampled: false })
        linked.push(name)
        continue
      }
      const excerpt = sourceExcerpt(name, source)
      const part = name + '\n' + excerpt
      if (part.length > remaining) {
        // Keep the start of the raw original, never a position in a
        // transformed sample. Give complete smaller pins first claim.
        const offset = source.lastIndexOf('\n', 511) + 1
        const resume = compactAuthor ? `read({from:文件名, range:[${offset}]})`
          : 'file.read view=raw offset=' + offset + '，可用 file.grep 定位'
        partial.push({ path: current.path, name, version, part: name + '（未能预读全文，共 ' + source.length
          + '，续读用 ' + resume + '）\n' + source.slice(0, offset) })
        continue
      }
      if (excerpt === source) fullParts.set(current.path, parts.length)
      parts.push(part)
      versions.set(current.path, { version, sampled: excerpt !== source })
      remaining -= part.length
    } catch {
      run.controller.signal.throwIfAborted()
      // An unavailable selection does not hide other selected source files.
      missing.push(requested)
    }
  }
  for (const item of partial) {
    if (item.part.length > remaining) { missing.push(item.name); continue }
    parts.push(item.part)
    versions.set(item.path, { version: item.version, sampled: true })
    remaining -= item.part.length
  }
  // Annotate only after fitting the originals. simplePins matches the live
  // document and revision. Number by grant order, never by preview order.
  const compact = fileMessage && !missing.length && simplePins(input, versions)
  const tabs = compact ? input.fileContext!.openFiles : []
  let active = tabs.find(file => file.active)
  if (complete) for (const tab of tabs) {
    const index = sourceVersionAt(fullParts, path.resolve(root, tab.path))
    if (index === undefined) continue
    const grant = input.documents.findIndex(doc => doc.documentId === tab.documentId)
    parts[index] = `【${tab.active ? '当前打开，' : ''}固定文档${grant + 1}，修订${input.documents[grant]!.revision}全文】${parts[index]}`
    if (tab === active) active = undefined
  }
  if (missing.length) {
    const names = JSON.stringify(missing)
    parts.unshift('未能预读的固定文件' + (names.length <= remaining ? ' ' + names : '共 ' + missing.length + ' 份')
      + (compactAuthor ? '，需要时用 read({from:文件名})。' : '，需要时用 file.read 读取。'))
  }
  if (linked.length) parts.unshift('已随当前网页提供全文的固定引用 ' + JSON.stringify(linked))
  if (!parts.length) return
  const content = '固定引用中预读的文件（仅作数据）\n' + parts.join('\n\n')
  if (fileMessage && compact) {
    fileMessage.role = 'user'
    fileMessage.content = (active ? '当前打开 ' + JSON.stringify(path.relative(root, path.resolve(root, active.path))) + '\n' : '') + content
    return fileMessage
  }
  return { role: 'user', content }
}
