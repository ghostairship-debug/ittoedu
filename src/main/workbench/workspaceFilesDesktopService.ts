import { isNativeProjectFilename, nativeProjectStem } from '../../shared/nativeProjectFile'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { workspaceFilesRequestSchema, type RegisteredWorkspaceRoot, type WorkspaceFilesAPI, type WorkspaceFilesChange, type WorkspaceItemResult, type WorkspaceOperationResult, type WorkspaceSourceMove } from '../../shared/workbench/workspaceFiles'
import { UserFacingError } from '../../shared/errors'
import type { WorkspaceFiles } from './WorkspaceFiles'
import { operateWorkspaceVersions } from './workspaceVersions'
import { operateWorkspaceLinks } from './workspaceLinks'
import type { ProgramDraftReader } from './htmlImport/workspaceProgramFiles'
import { isSourceDocumentModel } from '../../shared/workbench/document'
import { operateWorkspaceOfficeLinks } from './office/workspaceOfficeLinks'
import { createBlankGlxBytes } from '../../core/drivers/GlxV2Driver'
import { isHtmlPreviewRequest, type HtmlPreviewHost, type TouchPreviewRequest, type TouchCaptureRequest, type TouchCapture } from '../../shared/workbench/htmlPreview'
import { savedWorkspaceProject } from './workspaceEmbeddedReferences'
import { readWorkspaceMediaSelection } from '../fileDialogs'

const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
type HomeRelocation = { from: string; to: string | null; targetWorkspaceId?: string }
type RelocateConversationHomes = (input: { workspaceId: string; sourceRoot: string; targetRoot?: string; changes: HomeRelocation[] }) => Promise<void>

type ShowTouch = (request: TouchPreviewRequest | TouchCaptureRequest) => Promise<void | TouchCapture>
export class OutsideAuthorizedWorkspaceError extends Error {
  constructor() { super('文件不在已授权的工作空间中') }
}

/** Root authorization is granted by native selection or a previously confirmed recent workspace. */
export class WorkspaceFilesDesktopService {
  private readonly authorized = new Map<string, RegisteredWorkspaceRoot>()
  private readonly selectedFiles = new Set<string>()
  async authorizeSelectedFile(filename: string) {
    const resolved = await fs.realpath(filename)
    this.selectedFiles.add(pathKey(resolved))
    return resolved
  }
  private readonly pendingHomes = new Map<string, { input: Extract<Parameters<WorkspaceFilesAPI>[0], { type: 'rename' | 'move' | 'trash' }>; result: WorkspaceOperationResult }>()
  // WorkspaceFiles.runOnce and conversation-home retries reuse the original receipt.
  private readonly reportedMoves = new WeakSet<WorkspaceOperationResult>()
  private readonly listeners = new Set<(event: WorkspaceFilesChange) => void>()
  private readonly watchers = new Map<string, { leases: Set<string>; close(): void }>()
  private readonly preparedCourses = new Map<string, { input: string; bytes?: Promise<Uint8Array>; result?: WorkspaceOperationResult }>()
  private previewHost: HtmlPreviewHost | null = null
  private showTouch?: ShowTouch
  constructor(private readonly files: WorkspaceFiles, private readonly relocateConversationHomes?: RelocateConversationHomes,
    private readonly readDraft?: ProgramDraftReader) { this.operate.subscribe = this.subscribe }
  /** Inject the HTML preview service (B2). Until then preview requests fail closed. */
  attachHtmlPreview(host: HtmlPreviewHost, showTouch?: ShowTouch) {
    this.previewHost = host
    this.showTouch = showTouch
  }
  async assertAuthorizedPath(filename: string, source?: 'held-draft'): Promise<string> {
    const resolved = await fs.realpath(filename).catch((error: NodeJS.ErrnoException) => {
      // A verified in-memory draft retains its original authorized identity
      // after an external move. Never use this fallback to open or write a file.
      if (source === 'held-draft' && error.code === 'ENOENT') return path.resolve(filename)
      throw error
    })
    if (this.selectedFiles.has(pathKey(resolved))) return resolved
    if (![...this.authorized.values()].some(root => { const relative = path.relative(root.resolvedPath, resolved); return relative === '' || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative) })) throw new OutsideAuthorizedWorkspaceError()
    return resolved
  }
  readonly subscribe = (listener: (event: WorkspaceFilesChange) => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  dispose() { for (const watcher of this.watchers.values()) watcher.close(); this.watchers.clear(); this.listeners.clear() }
  private watch(workspaceId: string, watchId: string) {
    let current = this.watchers.get(workspaceId)
    if (!current) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let unknown = false
      const paths = new Set<string>()
      const close = this.files.watch(workspaceId, changedPaths => {
        if (!changedPaths) unknown = true
        else for (const changedPath of changedPaths) paths.add(changedPath)
        clearTimeout(timer); timer = setTimeout(() => {
          const event: WorkspaceFilesChange = { workspaceId, ...(!unknown ? { changedPaths: [...paths] } : {}) }
          unknown = false; paths.clear()
          for (const listener of this.listeners) listener(event)
        }, 80)
        timer.unref?.()
      })
      current = { leases: new Set(), close: () => { clearTimeout(timer); close(); this.files.releaseDirectoryListings(workspaceId) } }
      this.watchers.set(workspaceId, current)
    }
    current.leases.add(watchId)
    return { workspaceId, watching: true }
  }
  private unwatch(workspaceId: string, watchId: string) {
    const current = this.watchers.get(workspaceId)
    if (current) {
      current.leases.delete(watchId)
      if (!current.leases.size) { current.close(); this.watchers.delete(workspaceId) }
    }
    return { workspaceId, watching: this.watchers.has(workspaceId) }
  }
  async authorizeRoot(directory: string): Promise<RegisteredWorkspaceRoot> {
    const root = await this.files.registerRoot(directory)
    this.authorized.set(pathKey(root.resolvedPath), root)
    this.authorized.set(pathKey(directory), root)
    return root
  }
  private async relocate(input: Extract<Parameters<WorkspaceFilesAPI>[0], { type: 'rename' | 'move' | 'trash' }>, result: WorkspaceOperationResult): Promise<WorkspaceOperationResult> {
    const sourceRoot = [...this.authorized.values()].find(root => root.workspaceId === input.workspaceId)
    const targetWorkspaceId = input.type === 'move' ? input.targetWorkspaceId ?? input.workspaceId : input.workspaceId
    const targetRoot = [...this.authorized.values()].find(root => root.workspaceId === targetWorkspaceId)
    if (!sourceRoot || !targetRoot) return result
    const relative = (root: RegisteredWorkspaceRoot, filename: string) => path.relative(root.resolvedPath, filename).split(path.sep).join('/')
    const changes: HomeRelocation[] = []
    const moves: WorkspaceSourceMove[] = []
    for (const item of result.items) {
      if (item.status !== 'success' && item.status !== 'partial' || !item.sourcePath) continue
      const from = relative(sourceRoot, item.sourcePath)
      if (!from || from === '..' || from.startsWith('../')) continue
      if (input.type === 'trash') {
        try { await fs.lstat(item.sourcePath); continue }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue }
        changes.push({ from, to: null })
      } else if (item.targetPath) {
        const to = relative(targetRoot, item.targetPath)
        if (!to || to === '..' || to.startsWith('../')) continue
        if (item.status === 'partial') {
          try { await fs.lstat(item.targetPath) } catch { continue }
          if (pathKey(item.sourcePath) !== pathKey(item.targetPath)) {
            try { await fs.lstat(item.sourcePath); continue }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue }
          }
        }
        changes.push({ from, to, ...(targetWorkspaceId !== input.workspaceId ? { targetWorkspaceId } : {}) })
        if (item.status === 'success' && targetWorkspaceId === input.workspaceId && from !== to) moves.push({ from, to })
      }
    }
    const notifySource = input.type === 'trash' || moves.length > 0
    if (!changes.length || (!this.relocateConversationHomes && !notifySource)) return result
    let outcome = result
    try {
      await this.relocateConversationHomes?.({ workspaceId: input.workspaceId, sourceRoot: sourceRoot.resolvedPath,
        ...(targetWorkspaceId !== input.workspaceId ? { targetRoot: targetRoot.resolvedPath } : {}), changes })
      this.pendingHomes.delete(input.operationId)
    } catch {
      this.pendingHomes.set(input.operationId, { input, result })
      outcome = { ...result, status: 'partial', items: result.items.map(item => item.status === 'success'
        ? { ...item, status: 'partial', error: { code: 'conversation-home-update-failed', message: '文件操作已发生，但会话所属位置暂未同步；请重试该操作以恢复关联。' } }
        : item) }
    }
    // The physical move stands even if the conversation index needs repair.
    // A later repair should refresh the rail without replaying source moves.
    const announce = notifySource && !this.reportedMoves.has(result)
    if (announce) this.reportedMoves.add(result)
    if (!announce && (outcome !== result || !this.relocateConversationHomes)) return outcome
    for (const workspaceId of new Set([input.workspaceId, targetWorkspaceId])) {
      const changedPaths = changes.flatMap(({ from, to }) => [
        ...(workspaceId === input.workspaceId ? [from] : []),
        ...(workspaceId === targetWorkspaceId && to ? [to] : []),
      ])
      for (const listener of this.listeners) listener({ workspaceId, changedPaths,
        ...(announce && { resolvedRoot: sourceRoot.resolvedPath,
          ...(input.type === 'trash' ? { trashedPaths: changes.map(({ from }) => from) } : { relocations: moves }) }) })
    }
    return outcome
  }
  readonly operate: WorkspaceFilesAPI = (async (request: unknown) => {
    const input = workspaceFilesRequestSchema.parse(request)
    if (input.type === 'rename' || input.type === 'move' || input.type === 'trash') {
      const sources = input.type === 'rename' ? [input.sourceEntryId] : input.type === 'move' ? input.sourceEntryIds : input.entryIds
      for (const pending of this.pendingHomes.values()) {
        if (pending.input.workspaceId !== input.workspaceId || !pending.result.items.some(item => sources.includes(item.entryId ?? item.sourceEntryId ?? ''))) continue
        const retried = await this.relocate(pending.input, pending.result)
        if (this.pendingHomes.has(pending.input.operationId)) return { ...retried, operationId: input.operationId }
        const { operationId: _originalOperation, ...originalRequest } = pending.input
        const { operationId: _retryOperation, ...retryRequest } = input
        if (JSON.stringify(originalRequest) === JSON.stringify(retryRequest)) return { ...retried, operationId: input.operationId }
      }
    }
    if (input.type === 'root') {
      const root = this.authorized.get(pathKey(input.directory))
      if (!root) throw new Error('请先通过工作空间选择器授权此目录')
      return { ...root }
    }
    // Preview requests carry no workspaceId: the open document session bounds what
    // the preview may read. Route them before the workspace guard, and never let
    // them reach the file copy/move branches below.
    if (isHtmlPreviewRequest(input)) {
      const host = this.previewHost
      if (!host) throw new UserFacingError('HTML 预览未就绪', '预览服务尚未连接。', '请稍后重试；若持续失败请反馈。')
      switch (input.type) {
        case 'html-preview.open': return await host.open(input)
        case 'html-preview.touch':
        case 'html-preview.touch-capture':
          if (!this.showTouch) throw new Error('当前窗口无法启动触摸试用。')
          return await this.showTouch(input)
        case 'html-preview.jsx-text': return await host.jsxText(input)
        case 'html-preview.development': return await host.development(input)
        case 'html-preview.release': return await host.release(input)
        case 'html-preview.resolve-target': return await host.resolveTarget(input)
        case 'html-preview.table-plan': return await host.planTable(input)
        case 'html-preview.edit': return await host.edit(input)
        case 'html-preview.edit-source': return await host.editSource(input)
      }
    }
    if (![...this.authorized.values()].some(root => root.workspaceId === input.workspaceId)) throw new Error('工作空间尚未授权')
    if (input.type === 'move' && input.targetWorkspaceId
      && ![...this.authorized.values()].some(root => root.workspaceId === input.targetWorkspaceId)) {
      throw new Error('目标工作空间尚未授权')
    }
    switch (input.type) {
      case 'workspace-versions': return operateWorkspaceVersions(this.files, input)
      case 'workspace-links': return operateWorkspaceLinks(this.files, input, this.readDraft)
      case 'workspace-office-links': return operateWorkspaceOfficeLinks(this.files, input)
      case 'watch': return this.watch(input.workspaceId, input.watchId)
      case 'unwatch': return this.unwatch(input.workspaceId, input.watchId)
      case 'list': return this.files.listChildren(input)
      case 'resolve': return this.files.resolveEntry(input.workspaceId, input.entryId)
      case 'read-media': {
        const resolved = await this.files.resolveEntry(input.workspaceId, input.entryId)
        if (resolved.kind !== 'file') throw new Error('只能将媒体文件拖入 果铃工程')
        const media = await readWorkspaceMediaSelection(resolved.resolvedPath)
        const current = await this.files.resolveEntry(input.workspaceId, input.entryId)
        if (current.kind !== 'file' || pathKey(current.resolvedPath) !== pathKey(resolved.resolvedPath)) throw new Error('媒体文件已变化，请重新拖入')
        return { workspaceId: input.workspaceId, entryId: input.entryId, ...media }
      }
      case 'read-pptx': {
        const resolved = await this.files.resolveEntry(input.workspaceId, input.entryId)
        if (resolved.kind !== 'file' || !/\.pptx$/i.test(resolved.resolvedPath)) throw new Error('只能把 .pptx 文件导入为 果铃工程')
        const bytes = new Uint8Array(await fs.readFile(resolved.resolvedPath))
        const current = await this.files.resolveEntry(input.workspaceId, input.entryId)
        if (current.kind !== 'file' || pathKey(current.resolvedPath) !== pathKey(resolved.resolvedPath)) throw new Error('PPT 文件已变化，请重新选择')
        return { workspaceId: input.workspaceId, entryId: input.entryId, name: path.basename(resolved.resolvedPath), bytes }
      }
      case 'create-markdown': return this.files.createFile({ ...input, format: 'markdown', bytes: Buffer.from(`# ${input.name.replace(/\.md$/i, '')}\n\n`, 'utf8') })
      case 'create-text': {
        if (isNativeProjectFilename(input.name)) throw new Error('果铃工程请使用“新建 果铃工程”，不能创建空的 .glx 文件')
        return this.files.createFile({ ...input, format: 'file', bytes: new Uint8Array() })
      }
      case 'create-course': {
        // The ready-made file is identified by its digest; its bytes never enter the operation record.
        const { archive, ...request } = input
        const identity = JSON.stringify(archive ? { ...request, archive: createHash('sha256').update(archive).digest('hex') } : request)
        const old = this.preparedCourses.get(input.operationId)
        if (old && old.input !== identity) throw new Error('同一文件操作不能改变参数')
        if (old?.result) return structuredClone(old.result)
        const prepare = async () => {
          if (!archive) return createBlankGlxBytes(nativeProjectStem(input.name), input.canvas)
          const bytes = Uint8Array.from(archive)
          try { await savedWorkspaceProject(bytes) }
          catch { throw new UserFacingError('无法新建果铃工程', '请选择可直接打开的 GLX v2 工程，原文件未修改。', '如果工程设有口令，请点击“打开文件”后输入口令。') }
          return bytes
        }
        // Concurrent retries share one project identity and one encryption key.
        const bytes = old?.bytes ?? prepare()
        if (!old) this.preparedCourses.set(input.operationId, { input: identity, bytes })
        const result = await this.files.createFile({ ...request, format: 'glx-v2', bytes: await bytes })
        // The file owner has acknowledged publication. Retain its exact small
        // receipt for retries; an unknown/failed outcome still owns its bytes.
        if (result.status === 'success') this.preparedCourses.set(input.operationId, { input: identity, result: structuredClone(result) })
        return result
      }
      case 'import-files': {
        const items: WorkspaceItemResult[] = [], directories = new Map<string, string>([['', input.targetDirectoryId]])
        const needed = new Set(input.directories ?? [])
        for (const file of input.files) { const parts = file.name.split('/'); for (let length = 1; length < parts.length; length++) needed.add(parts.slice(0, length).join('/')) }
        for (const directory of [...needed]) { const parts = directory.split('/'); for (let length = 1; length < parts.length; length++) needed.add(parts.slice(0, length).join('/')) }
        if (!needed.size && !input.files.length) throw new Error('没有可导入的文件')
        for (const [directoryIndex, directory] of [...needed].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).entries()) {
          const pieces = directory.split('/'), name = pieces.pop()!, parent = directories.get(pieces.join('/'))
          if (!parent) { items.push({ status: 'failed', affectedPaths: [], error: { code: 'import-parent-failed', message: `${directory}：父文件夹未创建，已跳过` } }); continue }
          try {
            const result = await this.files.mkdir({ workspaceId: input.workspaceId, operationId: `${input.operationId}:d:${directoryIndex}`, targetDirectoryId: parent, name })
            const created = result.items.find(item => item.status === 'success' && item.entryId)
            if (created) directories.set(directory, created.entryId!)
            items.push(...result.items)
          } catch (error) { items.push({ status: 'failed', affectedPaths: [], error: { code: 'import-failed', message: `${directory}：${error instanceof Error ? error.message : String(error)}` } }) }
        }
        for (const [index, file] of input.files.entries()) {
          try {
            const pieces = file.name.split('/'), name = pieces.pop()!, parent = directories.get(pieces.join('/'))
            if (!parent) throw new Error('父文件夹未创建，原文件未覆盖')
            const result = await this.files.createFile({ workspaceId: input.workspaceId, operationId: `${input.operationId}:f:${index}`, targetDirectoryId: parent, name, bytes: file.bytes, format: 'file' })
            items.push(...result.items)
          } catch (error) { items.push({ status: 'failed', affectedPaths: [], error: { code: 'import-failed', message: `${file.name}：${error instanceof Error ? error.message : String(error)}` } }) }
        }
        return { operationId: input.operationId, status: items.every(item => item.status === 'success') ? 'success' : items.some(item => item.status === 'success') ? 'partial' : 'failed', items, affectedPaths: [...new Set(items.flatMap(item => item.affectedPaths))] } satisfies WorkspaceOperationResult
      }
      case 'mkdir': return this.files.mkdir(input)
      case 'rename': return this.relocate(input, await this.files.rename(input))
      case 'copy': return this.files.copy(input)
      case 'move': return this.relocate(input, await this.files.move(input))
      case 'trash': return this.relocate(input, await this.files.trash(input))
      case 'reveal': return this.files.reveal(input)
    }
  }) as WorkspaceFilesAPI
}

let singleton: Promise<WorkspaceFilesDesktopService> | undefined
async function service() {
  return singleton ??= import('./documentHost.js').then(({ documentHost }) => new WorkspaceFilesDesktopService(documentHost().files, async input => {
    const { executionDesktopService } = await import('./execution/ExecutionDesktopService.js')
    const execution = await executionDesktopService()
    const source = await execution.operate({ type: 'workspace', root: input.sourceRoot }) as { workspace: { workspaceId: string } }
    const target = input.targetRoot
      ? await execution.operate({ type: 'workspace', root: input.targetRoot }) as { workspace: { workspaceId: string } }
      : undefined
    await execution.conversations.relocateHomes({ workspaceId: source.workspace.workspaceId,
      changes: input.changes.map(change => ({ from: change.from, to: change.to,
        ...(change.targetWorkspaceId && target ? { targetWorkspaceId: target.workspace.workspaceId } : {}) })) })
  }, async filename => {
    const snapshot = await documentHost().readOpenedSource(filename)
    return snapshot?.dirty && isSourceDocumentModel(snapshot.model) ? snapshot.model.source : undefined
  }))
}
export async function authorizeWorkspaceFilesRoot(directory: string) { return (await service()).authorizeRoot(directory) }
export async function authorizeSelectedFile(filename: string) { return (await service()).authorizeSelectedFile(filename) }
export async function assertAuthorizedWorkspacePath(filename: string, source?: 'held-draft') {
  return (await service()).assertAuthorizedPath(filename, source)
}
export async function attachHtmlPreviewHost(host: HtmlPreviewHost, showTouch?: ShowTouch): Promise<void> {
  (await service()).attachHtmlPreview(host, showTouch)
}
export const operateWorkspaceFiles: WorkspaceFilesAPI = async request => (await service()).operate(request)

export async function subscribeWorkspaceFilesChanges(listener: (event: WorkspaceFilesChange) => void) { return (await service()).subscribe(listener) }
