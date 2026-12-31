import { publishNewFile, publicationIdentity } from './publishNewFile'
import { serializeExport } from './selectedExport'
import type { DocumentDeliveryServiceOptions, ExportTargetVersion } from './delivery/DocumentDeliveryService'
import { DocumentSaveFailure } from '../../shared/workbench/documentSave'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { isVideoFormat, type DeliveryFormat } from '../../shared/workbench/documentDelivery'
import type { DocumentHostService } from './DocumentHostService'
import type { ToolRunGrant } from '../../shared/workbench/tools'
import { isInsideRoot } from '../../shared/workbench/executionPermission'
import { startDirectory } from './execution/AgentFileService'

type FileAccess = ToolRunGrant['fileAccess']

async function authorizedPath(filename: string, scope: FileAccess, bindingDirectory?: string): Promise<string> {
  if (!path.isAbsolute(filename) || filename.includes('\u0000')) throw new Error('保存目标必须是有效绝对路径。')
  if (scope?.permission === 'read-only') throw new Error('只读任务不能创建保存目录。')
  const parent = path.dirname(path.resolve(filename))
  let ancestor = parent
  for (;;) {
    try { await fs.realpath(ancestor); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(ancestor) === ancestor) throw error
      ancestor = path.dirname(ancestor)
    }
  }
  const actualAncestor = await fs.realpath(ancestor)
  const projectedParent = path.resolve(actualAncestor, path.relative(ancestor, parent))
  if (!scope && ancestor !== parent) throw new Error('当前连接没有新建保存目录的授权。')
  if (scope?.permission === 'workspace') {
    if (!scope.workspaceRoot || !isInsideRoot(await fs.realpath(scope.workspaceRoot), projectedParent)) throw new Error('保存目录位于授权工作空间外。')
  }
  await fs.mkdir(parent, { recursive: true })
  const actualParent = await fs.realpath(parent)
  if (scope?.permission === 'workspace' && !isInsideRoot(await fs.realpath(scope.workspaceRoot!), actualParent)) throw new Error('保存目录实际位置已移到授权工作空间外。')
  if (!(await fs.lstat(actualParent)).isDirectory()) throw new Error('目标文件夹不可用')
  if (!scope && (!bindingDirectory || actualParent !== bindingDirectory)) {
    throw new Error('外部连接没有此导出目录的写入授权')
  }
  return path.join(actualParent, path.basename(filename))
}

async function preferredDirectory(scope: NonNullable<FileAccess>): Promise<string> {
  if (!scope.workspaceRoot) throw new Error('本次任务没有已冻结的工作空间目录')
  const preferred = startDirectory({ workspaceRoot: scope.workspaceRoot,
    conversationHomeRoot: scope.conversationHomeRoot, conversationHome: scope.conversationHome }).directory
  try { return await fs.realpath(preferred) }
  catch (error) {
    if (preferred === scope.workspaceRoot || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return fs.realpath(scope.workspaceRoot)
  }
}

export async function resolveSaveDestination(
  runId: string, snapshot: DocumentSnapshot, requested: string | undefined,
  fileAccess: (runId: string) => FileAccess,
): Promise<string | undefined> {
  const scope = fileAccess(runId)
  if (scope?.permission === 'read-only') throw new Error('只读任务不能保存文件')
  if (!requested && snapshot.binding.kind === 'file') {
    if (scope?.permission === 'workspace' && scope.workspaceRoot
      && !isInsideRoot(await fs.realpath(scope.workspaceRoot), await fs.realpath(path.dirname(snapshot.binding.path)))
      && scope.boundPaths?.[snapshot.documentId] !== snapshot.binding.path)
      throw new Error('文档文件绑定已移到工作空间外，请重新发起任务并批准')
    // Pin the exact binding. A concurrent Save As cannot redirect this queued save.
    return snapshot.binding.path
  }
  if (!scope && requested) throw new Error('外部连接只可保存原绑定文件')
  const base = requested && scope?.workspaceRoot ? scope.workspaceRoot : snapshot.binding.kind === 'file' ? path.dirname(snapshot.binding.path)
    : scope ? await preferredDirectory(scope) : null
  if (!base) throw new Error('未命名文档没有已授权的保存文件夹')
  const desired = requested ? path.resolve(base, requested)
    : path.join(base, snapshot.binding.kind === 'untitled' ? snapshot.binding.suggestedName : '')
  const bindingDirectory = snapshot.binding.kind === 'file' ? await fs.realpath(path.dirname(snapshot.binding.path)) : undefined
  return authorizedPath(desired, scope, bindingDirectory)
}

export async function resolveExportDestination(
  runId: string, snapshot: DocumentSnapshot, requested: string | undefined,
  suggestedName: string, format: DeliveryFormat, fileAccess: (runId: string) => FileAccess,
): Promise<string | null> {
  const scope = fileAccess(runId)
  if (scope?.permission === 'read-only') throw new Error('只读任务不能导出文件')
  // An external document grant authorizes reading/generating, not a new disk path.
  if (!scope) {
    if (requested) throw new Error('外部连接没有此导出目录的写入授权')
    return null
  }
  const base = snapshot.binding.kind === 'file' ? path.dirname(snapshot.binding.path) : await preferredDirectory(scope)
  // A second unnamed movie is a new delivery. Pick its name before rendering.
  // The writer still checks the actual destination under the file lease.
  const destination = async (filename: string) => {
    if (requested || !isVideoFormat(format)) return filename
    const { dir, name, ext } = path.parse(filename)
    let candidate = filename
    for (let n = 2; ; n++) {
      try { await fs.lstat(candidate) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return candidate
        throw error
      }
      candidate = path.join(dir, name + ' (' + n + ')' + ext)
    }
  }
  const desired = requested ? path.resolve(scope.workspaceRoot ?? base, requested) : path.join(base, suggestedName)
  if (!requested && snapshot.binding.kind === 'file' && scope.permission === 'workspace') {
    const bound = await fs.realpath(base)
    if (scope.workspaceRoot && !isInsideRoot(await fs.realpath(scope.workspaceRoot), bound)) {
      if (scope.boundPaths?.[snapshot.documentId] !== snapshot.binding.path)
        throw new Error('文档文件绑定已移到工作空间外，请重新发起任务并批准')
      // Only the original outside document could have received Engine approval.
      return destination(path.join(bound, suggestedName))
    }
  }
  return destination(await authorizedPath(desired, scope))
}

/** Resolve the renderer only for an explicit video or playback-page request. */
export function videoDeliveryBuilder(host: DocumentHostService): NonNullable<DocumentDeliveryServiceOptions['buildVideo']> {
  return async (snapshot, input, signal, render) => {
    const { prepareVideo, preparePlaybackHtml } = await import('./video/exportVideo.js')
    if (input.format === 'playback-html') return preparePlaybackHtml(host, snapshot, input, signal)
    const { app } = await import('electron')
    return prepareVideo(host, snapshot, input, signal, app.getPath('temp'), undefined, render)
  }
}

/** The byte writer alone knows whether the publication syscall was entered. */
async function publishExport(filename: string, bytes: Uint8Array | AsyncIterable<Uint8Array>, expected: ExportTargetVersion | undefined,
  signal?: AbortSignal, prepared?: (identity: string | null, sha256: string) => Promise<void>): Promise<{ fileVersion: string }> {
  const temporary = path.join(path.dirname(filename), `.${path.basename(filename)}.${randomUUID()}.tmp`)
  let enteringPublication = false, published = false, retain = false
  const check = async () => {
    if (!expected) return
    const current = await workbenchExportWriter.inspect(filename)
    if (current?.fileVersion !== expected.fileVersion
      || expected.publicationIdentity != null && current.publicationIdentity !== expected.publicationIdentity)
      throw Object.assign(new Error('导出目标已改变；原文件保留，请重新核对'), { code: 'export-version-conflict' })
  }
  try {
    signal?.throwIfAborted(); await check()
    const handle = await fs.open(temporary, 'wx')
    const hash = createHash('sha256')
    try {
      let written = 0
      for await (const chunk of (bytes instanceof Uint8Array ? [bytes] : bytes)) {
        signal?.throwIfAborted()
        await handle.writeFile(chunk)
        hash.update(chunk)
        written += chunk.byteLength
      }
      if (!written) throw new Error('导出字节大小无效')
      await handle.sync()
    } finally { await handle.close() }
    const fileVersion = hash.digest('hex')
    await prepared?.(await publicationIdentity(temporary), fileVersion)
    await check(); signal?.throwIfAborted()
    enteringPublication = true
    if (!expected) await publishNewFile(temporary, filename)
    else await fs.rename(temporary, filename)
    published = true
    return { fileVersion }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const knownRejection = ['EEXIST', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EXDEV', 'ENOENT', 'EBUSY', 'ENOTSUP', 'export-version-conflict'].includes(code ?? '')
    const phase = error instanceof DocumentSaveFailure ? error.publication
      : published || enteringPublication && !knownRejection ? 'unknown' : 'not-published'
    retain = phase === 'unknown'
    throw error instanceof DocumentSaveFailure ? error : new DocumentSaveFailure(phase, error)
  } finally {
    if (!retain) await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

export const workbenchExportWriter = {
  async writeStream(filename: string, chunks: AsyncIterable<Uint8Array>, expected: ExportTargetVersion | undefined, signal?: AbortSignal,
    prepared?: (identity: string | null, sha256: string) => Promise<void>): Promise<{ fileVersion: string }> {
    return serializeExport(filename, () => publishExport(filename, chunks, expected, signal, prepared))
  },
  async replaceExisting(filename: string, bytes: Uint8Array, expected: ExportTargetVersion, signal?: AbortSignal,
    prepared?: (identity: string | null) => Promise<void>): Promise<{ fileVersion: string }> {
    return serializeExport(filename, () => publishExport(filename, bytes, expected, signal, prepared))
  },
  async inspect(filename: string): Promise<{ fileVersion: string; sha256: string; publicationIdentity: string | null } | null> {
    let stat
    try { stat = await fs.lstat(filename, { bigint: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('导出目标不是普通文件')
    const identity = stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null
    const handle = await fs.open(filename, 'r')
    try {
      const before = await handle.stat({ bigint: true })
      if (before.dev !== stat.dev || before.ino !== stat.ino || before.size !== stat.size || before.mtimeNs !== stat.mtimeNs)
        throw new Error('导出目标在查证期间改变，请重新查询原操作')
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
      const digest = hash.digest('hex'), after = await handle.stat({ bigint: true })
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
        || await publicationIdentity(filename) !== identity) throw new Error('导出目标在查证期间改变，请重新查询原操作')
      return { fileVersion: digest, sha256: digest, publicationIdentity: identity }
    } finally { await handle.close() }
  },
  async writeNew(filename: string, bytes: Uint8Array, signal?: AbortSignal,
    prepared?: (identity: string | null) => Promise<void>): Promise<{ fileVersion: string }> {
    return serializeExport(filename, () => publishExport(filename, bytes, undefined, signal, prepared))
  },
}
