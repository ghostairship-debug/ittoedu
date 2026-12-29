import { officeFileFormat } from '../../../core/tools/AgentFileTools'
import { resourceContentSha256 } from '../../../shared/resourceContent'
import { blankOfficeContent } from '../office/blankOfficeContent'
import { applyOfficeContentOffThread } from '../office/officeContentWorker'
import { documentDigest } from '../../../core/documents/documentDigest'
import { literalTextMatches } from '../../../core/tools/literalTextSearch'
import { htmlLocalText } from '../../../core/tools/htmlLocalText'
import { MODEL_DELIVERY_BYTES, modelJsonBytes, modelTextEnd } from '../../../core/tools/modelDeliveryBudget'
import { parseOrdinaryProjectInput } from '../../../core/tools/ordinaryProject'
import { applyTextPatches, matchTextPatches, nativeFrameEdit, type FilePatch } from '../../../core/tools/textPatchMatch'
import { readProjectSection, type ProjectData, type ProjectSessionPort } from '../../../core/v2/guolingProject'
import { isSourcePath, pathKey, sourceIndex } from '../../../core/v2/projectPaths'
import type { ModelToolCall, ToolResult } from '../../../shared/workbench/tools'
import { isBinaryAsset } from './GlxV2ProjectAdapter'
import { mergeGlxSource } from '../../../shared/html/v2/mergeGlxSource'
import { mergeTextOverrides } from '../../../shared/html/mergeTextOverrides'
import { writeHtmlTextOverrides } from '../../../shared/html/liveEdit'

const read = (data: unknown): ToolResult => ({ kind: 'read', data })
const failure = (code: string, message: string): ToolResult => ({ kind: 'error', code, message })
const conflict = () => failure('version-conflict', '工程源码已改变，请读取当前稿。')
const emptyBytes = new Uint8Array()
const binaryName = (path: string) => /\.glx$/i.test(path) || isBinaryAsset(path, emptyBytes)
const budget = MODEL_DELIVERY_BYTES - 1024

// A version names one current source, so unrelated layout edits need not
// invalidate a replacement. The actual commit still compares the project revision.
function fileVersion(project: ProjectData, path: string, content: string) {
  return documentDigest([project.manifest.projectId, path, content])
}

type ReadOriginal = (from: string) => Promise<Uint8Array>
type ReadBasis = (path: string) => { revision: number; source: string } | undefined
type Mutation = { path: string; expectedVersion?: string } &
  ({ mode: 'create' | 'replace'; content?: string; from?: string; kind?: string } | FilePatch)

/** Also used by the local comparison view. Constructing the proposal has no side effects. */
export function proposedGlxSource(path: string, basis: string, input: Mutation) {
  if ('mode' in input) return input.content
  return applyTextPatches(basis, matchTextPatches(basis, input, /\.html?$/i.test(path)))
}

async function change(session: ProjectSessionPort, project: ProjectData, beforeRevision: number,
  input: Mutation, path: string, exists: boolean, original?: string, readOriginal?: ReadOriginal, readBasis?: ReadBasis) {
  const create = 'mode' in input && input.mode === 'create'
  if (create && exists) return failure('already-exists', '该路径已有文件，未覆盖原稿。')
  if (!create && !exists) return failure('not-found', '未找到工程文件。')
  if (create) {
    try { sourceIndex([...Object.keys(project.files), ...project.manifest.media ?? [], path]) }
    catch { return failure('invalid-source-path', '该路径与已有的文件或目录冲突。') }
  }
  const prior = !create && original !== undefined && (!input.expectedVersion || input.expectedVersion !== fileVersion(project, path, original))
    ? readBasis?.(path) : undefined
  const basis = prior?.source ?? original
  if (input.expectedVersion && (basis === undefined || input.expectedVersion !== fileVersion(project, path, basis)))
    return conflict()
  const format = create && officeFileFormat({ path })
  if (format && !input.content) {
    if (input.kind && input.kind !== format || input.from && officeFileFormat({ path: input.from }) !== format)
      return failure('invalid-source', 'Office 原件与目标路径的格式不一致。')
    if (input.from && !readOriginal) return failure('not-authorized', '没有工作区原件读取权限。')
    const bytes = input.from ? await readOriginal!(input.from)
      : (await applyOfficeContentOffThread(undefined, blankOfficeContent(format))).bytes
    const version = resourceContentSha256(bytes)
    const revision = await session.commit({ ...project, files: { ...project.files, [path]: bytes } }, beforeRevision, { path, version })
    return read({ path, beforeRevision, revision, version, status: 'applied' })
  }
  if (binaryName(path) || exists && original === undefined) return failure('binary-source', '不能用文本操作替换二进制原件或媒体。')
  if ('mode' in input && !create && !input.expectedVersion && input.content !== original)
    return failure('version-required', '整份替换请传入该文件的 file.read 结果 version 作为 expectedVersion，或用 file.patch 指定原文。')
  const html = /\.html?$/i.test(path)
  let content: string | undefined, mergedFrame = false
  try {
    const frame = html && original !== undefined && ('mode' in input || prior) && nativeFrameEdit(original, basis ?? original, input)
    mergedFrame = !!frame
    content = frame ? applyTextPatches(original!, [frame]) : proposedGlxSource(path, basis ?? '', input)
  } catch (error) { return failure('patch-conflict', error instanceof Error ? error.message : String(error)) }
  if (content === undefined) return failure('invalid-source', '文本原件需要 content。')
  if (/[\0\ud800-\udfff]/u.test(content)) return failure('invalid-source', '正文不能包含空字节或被截断的 Unicode 字符。')
  let overrideNotice: string | undefined
  try {
    if (!mergedFrame && prior && original !== undefined && prior.source !== original && content !== original) {
      // The reader may be absent from author input or newer in the live file.
      // Merge native fields only. Never replay stale instance edits from AI.
      const native = (source: string) => html ? writeHtmlTextOverrides(source, []) : source
      content = mergeGlxSource(path, native(prior.source), native(original), native(content))
      if (content === undefined) return { kind: 'error', code: 'version-conflict',
        message: '原件同处已有修改或无法定位，已保留当前稿。请重新读取后再编辑。',
        data: { kind: 'glx-source-conflict', path, baseRevision: prior.revision, currentRevision: beforeRevision } } as const
    }
    // The durable receipt must identify the merged source, including the
    // hand edits in the actual head, even if they arrived after file.read.
    if (html && original !== undefined) {
      const merged = mergeTextOverrides(original, content)
      if (merged) { content = merged.source; overrideNotice = merged.notice }
    }
  } catch (error) { return failure('patch-conflict', error instanceof Error ? error.message : String(error)) }
  const version = fileVersion(project, path, content)
  const revision = await session.commit({ ...project, files: { ...project.files, [path]: content } }, beforeRevision, { path, version })
  return read({ path, beforeRevision, revision, version, ...(overrideNotice && { notice: overrideNotice }),
    status: content === original ? 'unchanged' : 'applied' })
}

/** Search pages count hits, while each hit's coordinates refer to UTF-16 in
 * the actual file. Multiple query terms can begin at the same coordinate. */
function search(project: ProjectData, paths: string[], query: string | string[], offset: number, limit = 20) {
  const matches = []
  let skip = offset, used = 0
  for (const path of paths) {
    const source = project.files[path]
    if (typeof source !== 'string' || binaryName(path)) continue
    let cursor: ReturnType<typeof literalTextMatches> | undefined
    let version: string | undefined
    do {
      cursor = literalTextMatches(source, query, { offset: cursor?.offset, pending: cursor?.pending,
        line: cursor?.line, lineStart: cursor?.lineStart, limit: 64 })
      for (const match of cursor.matches) {
        if (skip) { skip--; continue }
        version ??= fileVersion(project, path, source)
        const hit = { ...match, path, version, range: { from: match.offset, to: match.offset + match.matchLength } }
        used += modelJsonBytes(hit) + 1
        if (matches.length >= limit || matches.length && used > budget)
          return { query, matches, offset, hasMore: true, nextOffset: offset + matches.length }
        matches.push(hit)
      }
    } while (cursor.truncated)
  }
  return { query, matches, offset, hasMore: false }
}

/** The gateway selects and authorizes a single session. No disk resolution,
 * workspace fallback or additional copy of the editable project lives here. */
export async function executeGlxSourceTool(session: ProjectSessionPort, call: ModelToolCall, readOriginal?: ReadOriginal, readBasis?: ReadBasis): Promise<ToolResult> {
  const input = parseOrdinaryProjectInput(call.name, call.input)
  const revision = session.revision
  const project = session.snapshot()
  const version = 'glx:' + project.manifest.projectId + ':' + revision
  if ('section' in input) return read({ revision, version, section: input.section, content: readProjectSection(project, input.section) })
  const names = [...Object.keys(project.files), ...project.manifest.media ?? []]
  const directory = call.name === 'file.list' || call.name === 'file.grep'
  const root = directory && (!input.path || input.path === '.' || input.path === './')
  const raw = input.path?.replace(/^\.\//, '') ?? ''
  const requested = directory ? raw.replace(/\/$/, '') : raw
  if (!root && !isSourcePath(requested))
    return failure('invalid-source-path', '请使用工程内的相对路径，工程关系通过 file.read 的 section 读取、project.edit 修改。')
  const key = root ? '' : pathKey(requested)
  const existing = names.find(name => pathKey(name) === key)
  const path = existing ?? requested
  const value = existing && Object.hasOwn(project.files, existing) ? project.files[existing] : undefined
  const source = typeof value === 'string' && !binaryName(path) ? value : undefined
  if ('mode' in input || 'oldText' in input || 'edits' in input)
    return change(session, project, revision, input, path, !!existing, source, readOriginal, readBasis)

  const { offset = 0, limit, query } = input
  const paths = () => (existing ? [existing] : names.filter(name => !key || pathKey(name).startsWith(key + '/'))).sort()
  if (call.name === 'file.list') {
    const term = typeof query === 'string' ? pathKey(query) : ''
    const filtered = paths().filter(name => !term || pathKey(name).includes(term))
    const files = []
    let used = 0
    for (const name of filtered.slice(offset, offset + (limit ?? 100))) {
      const file = project.files[name]
      const type = !Object.hasOwn(project.files, name) ? 'media' : typeof file === 'string' && !binaryName(name) ? 'text' : 'binary'
      const item = { path: name, type }
      used += modelJsonBytes(item) + 1
      if (files.length && used > budget) break
      files.push(item)
    }
    const end = offset + files.length, hasMore = end < filtered.length
    return read({ revision, version, files, total: filtered.length, offset, hasMore, ...(hasMore && { nextOffset: end }) })
  }

  if (existing && source === undefined) {
    const office = /\.(?:docx|pptx|xlsx)$/i.test(path)
    return read({ revision, version, path, type: value === undefined ? 'media' : 'binary',
      note: office ? '使用 office.inspect 读取工程原件，path=' + JSON.stringify('project:' + path) : '此原件不提供文本读写。' })
  }
  const current = source === undefined ? version : fileVersion(project, path, source)
  if ('version' in input && input.version && input.version !== current && input.version !== version) return conflict()
  if (query) return read({ revision, version: current, ...(path && { path }), offsetUnit: 'match', ...search(project, paths(), query, offset, limit) })
  if (source === undefined) return failure('not-found', '未找到工程文件。')
  if (offset > source.length) return failure('invalid-offset', '起始位置超出文件长度。')
  if (/[\uDC00-\uDFFF]/.test(source[offset] ?? '')) return failure('invalid-offset', '起始位置不能截断字符。')
  const localText = !offset && /\.html?$/i.test(path) ? htmlLocalText(source) : undefined
  const available = localText ? budget - modelJsonBytes({ localText }) : budget
  let end = modelTextEnd(source, offset, Math.min(source.length, offset + (limit ?? source.length)), available)
  if (end === offset && offset < source.length) end = Math.min(offset + (source.codePointAt(offset)! > 0xffff ? 2 : 1), source.length)
  const hasMore = end < source.length
  return read({ path, revision, version: current, content: source.slice(offset, end), total: source.length, ...(localText && { localText }),
    offset, offsetUnit: 'utf-16-code-unit', complete: !offset && !hasMore, hasMore, ...(hasMore && { nextOffset: end }) })
}
