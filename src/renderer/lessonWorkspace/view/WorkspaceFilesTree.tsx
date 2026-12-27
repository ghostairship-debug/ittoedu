import { DismissibleError } from '../../ui/DismissibleError'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import { canImportGlx } from '../../../shared/workbench/glxDesktop'
import { createPortal } from 'react-dom'
import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type DragEvent } from 'react'
import { Check, ChevronDown, ChevronRight, File, Folder, History, Plus, RotateCw, Search, X } from 'lucide-react'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { LessonDesktopRequest, LessonDesktopResult, LessonDirectoryEntry } from '../../../shared/lessonDesktopContract'
import { type RegisteredWorkspaceRoot, type WorkspaceFilesAPI, type WorkspaceFilesRequest, type WorkspaceListItem, type WorkspaceOperationResult } from '../../../shared/workbench/workspaceFiles'
import type { SaveDirectoryContext } from '../../../shared/workbench/desktop'
import './WorkspaceFilesTree.css'
import { computeDefaultName, normalizeNewFilename, getStemSelectionRange, uniqueFilename, type CreateFileType } from '../workspaceFilesNaming'
import { REVEAL_IN_EXPLORER_EVENT, takePendingReveal, type RevealInExplorerDetail } from '../../workbench/revealInExplorer'
import { SLIDE_CANVAS_PRESETS } from '../../../shared/slideCanvas'
import { snapshotWorkspaceDrop } from './workspaceDropFiles'
import { parseWorkspaceEntryDrag, WORKSPACE_ENTRIES_DRAG_TYPE, writeWorkspaceEntryDrag } from '../workspaceMediaDrag'
import { CommandMenuItems, ContextMenu, moveMenuFocus } from '../../editing/commands/CommandMenu'
import { explorerContextCommands, explorerNewCommands, type ExplorerCommandPorts } from './explorerCommands'
import type { WorkspaceLinkTarget } from '../../../shared/workbench/workspaceLinks'
import { useWorkspaceMediaSource } from '../workspaceMediaSourceContext'
import { WorkspaceVersionsDialog, type WorkspaceVersionTarget } from './WorkspaceVersionsDialog'
import { WorkspaceLinksDialog } from './WorkspaceLinksDialog'
import { WorkspaceEntryIcon, WorkspaceEntryName, WorkspaceFileResults } from './WorkspaceFileResults'
import { useWorkbenchSurface } from './WorkbenchSurface'

/** The header stays fixed as the file tree scrolls. Its controls still belong to this tree. */
export const WorkspaceFileToolsHost = createContext<HTMLDivElement | null>(null)

export type WorkspaceFileTarget = WorkspaceLinkTarget | 'source'
type Entry = Extract<WorkspaceListItem, { status: 'accessible' }>
type Dialog = 'create-markdown' | 'create-course' | 'create-text' | 'create-html' | 'mkdir' | 'rename' | 'copy' | 'move' | 'trash'
type Row = { entry: Entry; parentId: string }
type DirectoryLoad = { dirty: boolean; task: Promise<WorkspaceListItem[]> }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function sameEntries(left: readonly WorkspaceListItem[] | undefined, right: readonly WorkspaceListItem[]): boolean {
  return Boolean(left && left.length === right.length && left.every((entry, index) => {
    const next = right[index]!
    return entry.status === next.status && entry.name === next.name && (entry.status === 'accessible'
      ? next.status === 'accessible' && entry.entryId === next.entryId && entry.kind === next.kind
      : next.status === 'blocked' && entry.reason === next.reason)
  }))
}
export function WorkspaceFilesTree({ directory, files, operation, refreshVersion = 0, currentFilePath, onFile, onDirectory, onOpenFolder, onScope, onSaveDirectoryChange, onImportGlx }: {
  directory: string; files: WorkspaceFilesAPI; operation?(request: LessonDesktopRequest): Promise<LessonDesktopResult>; refreshVersion?: number
  currentFilePath?: string
  onFile(entry: LessonDirectoryEntry, target?: WorkspaceFileTarget): void
  onDirectory(path: string): void
  onOpenFolder?(workspaceId: string, entryId: string): void
  onScope?(path: string, kind: 'folder' | 'file', workspaceId?: string): void
  onSaveDirectoryChange?(directory: SaveDirectoryContext | null): void
  onImportGlx?(path?: string): void
}) {
  const toolsHost = useContext(WorkspaceFileToolsHost)
  const search = useWorkbenchSurface()?.fileSearch
  const searchInput = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [earlyEnter, setEarlyEnter] = useState(false)
  const [searchVersion, setSearchVersion] = useState(0)
  const term = query.trim().replace(/\\/g, '/').toLocaleLowerCase()
  useLayoutEffect(() => {
    if (!search) return
    search.current = text => {
      if (text !== undefined) setQuery(text)
      requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select() })
    }
    return () => { search.current = null }
  }, [search])
  const [root, setRoot] = useState<RegisteredWorkspaceRoot>()
  const [pages, setPages] = useState<Record<string, WorkspaceListItem[]>>({})
  const [expanded, setExpanded] = useState(new Set<string>()), [selection, setSelection] = useState(new Set<string>())
  const [anchor, setAnchor] = useState<string>(), [parentId, setParentId] = useState<string>()
  const [dialog, setDialog] = useState<Dialog>(), [name, setName] = useState('')
  const [panel, setPanel] = useState<{ kind: 'versions'; targets: WorkspaceVersionTarget[] } | { kind: 'links'; entry: Entry }>()
  // One Slide canvas size per course, chosen when the course is created (M19).
  const [canvasPreset, setCanvasPreset] = useState<string>(SLIDE_CANVAS_PRESETS[0]!.id)
  const [destination, setDestination] = useState<string>(), [destinations, setDestinations] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState<string | { file: string; message: string }>('')
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('')
  const [results, setResults] = useState<WorkspaceOperationResult & { dropFolder?: string }>(), [retry, setRetry] = useState<WorkspaceFilesRequest>()
  const [clipboard, setClipboard] = useState<{ workspaceId: string; ids: string[]; type: 'copy' | 'move' }>()
  const [copyVersion, setCopyVersion] = useState<'disk' | 'current'>('disk')
  const [menu, setMenu] = useState<{ x: number; y: number; trigger?: HTMLElement; sourceEntryId?: string; sourceName?: string }>()
  const [dropTarget, setDropTarget] = useState<{ id: string; external: boolean }>()
  const active = useRef<RegisteredWorkspaceRoot | undefined>(undefined), epoch = useRef(0), lock = useRef<number | null>(null)
  const scopeTicket = useRef(0)
  const saveDirectoryListener = useRef(onSaveDirectoryChange); saveDirectoryListener.current = onSaveDirectoryChange
  const directoryLoads = useRef(new Map<string, DirectoryLoad>())
  const pagesRef = useRef(pages); pagesRef.current = pages
  const expandedRef = useRef(expanded); expandedRef.current = expanded
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const createMenu = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(createMenu)
  // The pane clips its content, so the create options open at a fixed window position.
  const [createAt, setCreateAt] = useState<{ left: number; top: number }>()
  const dialogRef = useRef<HTMLElement>(null), dialogReturnFocus = useRef<HTMLElement | null>(null)
  const nameInput = useRef<HTMLInputElement>(null), confirmButton = useRef<HTMLButtonElement>(null)
  const dialogTarget = useRef<{ workspaceId: string; generation: number; sourceEntryIds: string[]; directoryEntryId?: string } | null>(null)
  const rows: (Row & { path: string })[] = []
  const flatten = (id: string, prefix = '') => {
    for (const entry of pages[id] ?? []) if (entry.status === 'accessible') {
      const path = prefix + entry.name
      rows.push({ entry, parentId: id, path })
      if (entry.kind === 'directory' && expanded.has(entry.entryId)) flatten(entry.entryId, path + '/')
    }
  }
  if (root) flatten(root.rootEntryId)
  // The tab marks a visible file. Tree actions still follow keyboard focus and explicit selection.
  const prefix = root?.resolvedPath.replace(/[\\/]+$/, '')
  const rootName = prefix?.split(/[\\/]/).at(-1) || root?.resolvedPath
  const directoryName = (id: string) => id === root?.rootEntryId ? rootName : rows.find(row => row.entry.entryId === id)?.path
  const dropFolder = (id: string) => id === root?.rootEntryId ? `根目录 · ${rootName}` : directoryName(id)
  const isCurrentFile = (path: string) => Boolean(root && sameWorkspacePath(currentFilePath, `${prefix}/${path}`))
  const currentId = currentFilePath && root && rows.find(({ entry, path }) =>
    entry.kind === 'file' && isCurrentFile(path))?.entry.entryId
  const selected = rows.filter(row => selection.has(row.entry.entryId)), single = selected.length === 1 ? selected[0].entry : undefined
  const targetDirectory = parentId ?? root?.rootEntryId
  const load = useCallback((id: string, current: RegisteredWorkspaceRoot, generation = epoch.current, refresh = false): Promise<WorkspaceListItem[]> => {
    const key = `${current.workspaceId}:${id}`
    const pending = directoryLoads.current.get(key)
    if (pending) { if (refresh) pending.dirty = true; return pending.task }
    const flight: DirectoryLoad = { dirty: false, task: undefined! }
    flight.task = (async () => {
      for (;;) {
        flight.dirty = false
        const entries: WorkspaceListItem[] = []; let cursor: string | undefined
        try {
          do {
            const page = await files({ type: 'list', workspaceId: current.workspaceId, directoryEntryId: id, limit: 200, ...(cursor ? { cursor } : {}) })
            entries.push(...page.entries); cursor = page.nextCursor
          } while (cursor && generation === epoch.current)
        } catch (reason) {
          // A real directory change invalidates the remaining page addresses.
          // Restart that directory only, rather than merging two snapshots.
          if (cursor && /目录内容已变化/.test(message(reason)) && generation === epoch.current) continue
          throw reason
        }
        if (generation !== epoch.current) return entries
        if (flight.dirty) continue
        if (!sameEntries(pagesRef.current[id], entries)) {
          pagesRef.current = { ...pagesRef.current, [id]: entries }
          setPages(value => generation !== epoch.current || sameEntries(value[id], entries) ? value : { ...value, [id]: entries })
        }
        return entries
      }
    })().finally(() => { if (directoryLoads.current.get(key) === flight) directoryLoads.current.delete(key) })
    directoryLoads.current.set(key, flight)
    return flight.task
  }, [files])
  useEffect(() => {
    const generation = ++epoch.current
    setQuery('')
    directoryLoads.current.clear()
    setPanel(undefined); setMenu(undefined)
    lock.current = null; dialogTarget.current = null
    const watchId = crypto.randomUUID()
    let watched: RegisteredWorkspaceRoot | undefined
    const releaseWatch = (current: RegisteredWorkspaceRoot) => { void files({ type: 'unwatch', workspaceId: current.workspaceId, watchId }).catch(() => {}) }
    active.current = undefined; saveDirectoryListener.current?.(null); setRoot(undefined); setPages({}); setExpanded(new Set()); setSelection(new Set()); setDialog(undefined); setClipboard(undefined); setError(''); setResults(undefined); setBusy(false)
    pagesRef.current = {}; expandedRef.current = new Set()
    void files({ type: 'root', directory }).then(async current => {
      if (generation !== epoch.current) return
      active.current = current; setRoot(current); setParentId(current.rootEntryId)
      saveDirectoryListener.current?.({ workspaceId: current.workspaceId, directoryEntryId: current.rootEntryId })
      await load(current.rootEntryId, current, generation)
      if (generation !== epoch.current) return
      try {
        watched = current
        await files({ type: 'watch', workspaceId: current.workspaceId, watchId })
        if (generation !== epoch.current) releaseWatch(current)
      } catch { if (generation === epoch.current) setNotice('自动监视不可用，可使用刷新恢复文件列表') }
    }).catch(reason => { if (generation === epoch.current) setError(message(reason)) })
    return () => { epoch.current++; active.current = undefined; if (watched) releaseWatch(watched); saveDirectoryListener.current?.(null) }
  }, [directory, files, load])
  const refresh = useCallback(async (changedPaths?: readonly string[]) => {
    const current = active.current
    if (!current) return
    const generation = epoch.current
    const windows = /^[A-Za-z]:[\\/]/.test(current.resolvedPath) || current.resolvedPath.startsWith('\\\\')
    const key = (value: string) => windows ? value.toLowerCase() : value
    const changed = changedPaths && new Set(changedPaths.map(value => key(value.replace(/\\/g, '/'))))
    const parents = changed && new Set([...changed].map(value => value.split('/').slice(0, -1).join('/')))
    const completed = new Set<string>()
    for (;;) {
      if (generation !== epoch.current) return
      const directories = new Map<string, number>()
      const visit = (id: string, relative: string, depth: number, movedAncestor = false) => {
        const moved = movedAncestor || Boolean(relative && changed?.has(key(relative)))
        if ((id === current.rootEntryId || expandedRef.current.has(id)) && (!changed || parents?.has(key(relative)) || moved)) directories.set(id, depth)
        for (const entry of pagesRef.current[id] ?? []) if (entry.status === 'accessible' && entry.kind === 'directory') {
          visit(entry.entryId, relative ? `${relative}/${entry.name}` : entry.name, depth + 1, moved)
        }
      }
      visit(current.rootEntryId, '', 0)
      const pending = [...directories].filter(([id]) => !completed.has(id))
      if (!pending.length) return
      const depth = Math.min(...pending.map(([, value]) => value))
      // Rebuild paths after each parent layer. An external rename may report
      // only its new name, while the same entry handle remains expanded.
      await Promise.all(pending.filter(([, value]) => value === depth).map(async ([id]) => {
        try { await load(id, current, generation, true) }
        catch (reason) {
          if (generation !== epoch.current) return
          if (id === current.rootEntryId) throw reason
          setExpanded(value => { const next = new Set(value); next.delete(id); return next })
        }
        completed.add(id)
      }))
    }
  }, [load])
  const refreshRef = useRef(refresh); refreshRef.current = refresh
  useEffect(() => { const generation = epoch.current; void refresh().catch(reason => { if (generation === epoch.current) setError(message(reason)) }) }, [refreshVersion, refresh])
  const subscribe = window.desktopAPI?.onWorkspaceFilesChanged ?? files.subscribe
  useEffect(() => subscribe?.(event => {
    if (event.workspaceId !== active.current?.workspaceId) return
    const generation = epoch.current
    if (searchInput.current?.value.trim()) setSearchVersion(value => value + 1)
    void refreshRef.current(event.changedPaths).catch(reason => { if (generation === epoch.current) setError(message(reason)) })
  }), [subscribe])
  // Compatibility for read-only test/embedded ports without a push subscription; desktop uses the watcher.
  useEffect(() => { if (subscribe) return; const timer = setInterval(() => { void refreshRef.current().catch(() => {}) }, 2500); return () => clearInterval(timer) }, [subscribe])
  const creating = dialog === 'mkdir' || dialog?.startsWith('create-')
  const naming = dialog === 'rename' || creating
  const failure = results && results.status !== 'success' && results.status !== 'cancelled' ? results : undefined
  const close = () => {
    if (naming) setResults(undefined)
    dialogTarget.current = null; setDialog(undefined); setRetry(undefined); setMenu(undefined); setError('')
  }
  useLayoutEffect(() => {
    // Confirm is disabled while a request runs. Chromium drops focus to the body.
    if (busy || !(failure || error)) return
    if (document.activeElement === document.body || document.activeElement === confirmButton.current) nameInput.current?.focus()
  }, [busy, failure, error])
  useLayoutEffect(() => {
    if (dialog) {
      const input = nameInput.current
      if (input) {
        input.focus()
        if (dialog !== 'rename') {
          const [start, end] = getStemSelectionRange(input.value)
          input.setSelectionRange(start, end)
        }
        return
      }
      dialogRef.current?.querySelector<HTMLElement>('input, select, button:not(:disabled)')?.focus()
      return
    }
    const previous = dialogReturnFocus.current
    dialogReturnFocus.current = null
    if (previous) requestAnimationFrame(() => {
      if (previous.isConnected) previous.focus()
      else buttons.current.get(anchor ?? '')?.focus()
    })
  }, [dialog, anchor])
  const openResolved = useCallback((file: LessonDirectoryEntry, openFile = onFile) => {
    setError(previous => typeof previous !== 'string' && sameWorkspacePath(previous.file, file.path) ? '' : previous)
    openFile(file)
  }, [onFile])
  const open = async (entry: Entry, openFile = onFile) => {
    if (!root) return
    const generation = epoch.current, currentRoot = root
    const resolved = await files({ type: 'resolve', workspaceId: root.workspaceId, entryId: entry.entryId })
    if (generation !== epoch.current || active.current?.workspaceId !== currentRoot.workspaceId) return
    if (entry.kind === 'file') openResolved({ name: entry.name, kind: 'file', path: resolved.resolvedPath }, openFile)
    else { onDirectory(resolved.resolvedPath); setExpanded(value => new Set([...value, entry.entryId])); await load(entry.entryId, currentRoot, generation) }
  }
  const openExternal = async () => {
    const target = menu, currentRoot = root, generation = epoch.current
    if (!target?.sourceEntryId || !currentRoot || lock.current !== null) return
    setMenu(undefined)
    if (!operation) { setError('当前界面不能调用系统应用'); return }
    if (!fileCapabilities(target.sourceName ?? '').externalOpenAllowed) { setError('不能从果铃运行可执行文件或系统快捷方式'); return }
    const current = () => generation === epoch.current && active.current?.workspaceId === currentRoot.workspaceId
    lock.current = generation; setBusy(true); setError(''); setNotice(`正在请求系统应用打开 ${target.sourceName ?? '文件'}…`)
    try {
      const resolved = await files({ type: 'resolve', workspaceId: currentRoot.workspaceId, entryId: target.sourceEntryId })
      if (!current()) return
      const result = await operation({ operation: 'open-external', path: resolved.resolvedPath })
      if (!current()) return
      if (result.opened === false) throw new Error(result.openError ?? '没有可用的关联程序')
      setNotice(`已请求系统应用打开 ${target.sourceName ?? '文件'}`)
    } catch (reason) {
      if (current()) { setNotice(''); setError(`无法用系统应用打开 ${target.sourceName ?? '文件'}：${message(reason)}`) }
    } finally {
      if (lock.current === generation) lock.current = null
      if (current()) setBusy(false)
    }
  }
  const choose = (row: Row, event?: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>) => {
    const directoryEntryId = row.entry.kind === 'directory' ? row.entry.entryId : row.parentId
    setMenu(undefined); setParentId(directoryEntryId)
    if (root) onSaveDirectoryChange?.({ workspaceId: root.workspaceId, directoryEntryId })
    // A collapsed folder or cleared selection leaves no visible range to extend.
    const from = event?.shiftKey && anchor && selection.has(anchor) ? rows.findIndex(value => value.entry.entryId === anchor) : -1
    if (from >= 0) {
      const to = rows.findIndex(value => value.entry.entryId === row.entry.entryId)
      setSelection(new Set(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(value => value.entry.entryId)))
    } else {
      if (event?.ctrlKey || event?.metaKey) setSelection(value => { const next = new Set(value); if (next.has(row.entry.entryId)) next.delete(row.entry.entryId); else next.add(row.entry.entryId); return next })
      else setSelection(new Set([row.entry.entryId]))
      setAnchor(row.entry.entryId)
    }
    const ticket = ++scopeTicket.current
    if (root && onScope) {
      const generation = epoch.current
      void files({ type: 'resolve', workspaceId: root.workspaceId, entryId: row.entry.entryId })
        .then(value => { if (ticket === scopeTicket.current && generation === epoch.current) onScope(value.resolvedPath, row.entry.kind === 'file' ? 'file' : 'folder', root.workspaceId) })
        .catch(reason => { if (ticket === scopeTicket.current && generation === epoch.current) setError(message(reason)) })
    }
  }
  const browse = async (id: string) => {
    if (!root) return
    const generation = epoch.current, target = dialogTarget.current
    const current = () => generation === epoch.current && target === dialogTarget.current
    setDestination(id); await load(id, root)
    if (!current()) return
    const page: Entry[] = []; let cursor: string | undefined
    do {
      const next = await files({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: id, cursor, limit: 200 })
      if (!current()) return
      page.push(...next.entries.filter((entry): entry is Entry => entry.status === 'accessible' && entry.kind === 'directory')); cursor = next.nextCursor
    } while (cursor)
    setDestinations(value => [...value, ...page.filter(entry => !value.some(item => item.id === entry.entryId)).map(entry => ({ id: entry.entryId, name: entry.name }))])
  }
  // A location and a selection for a local version both use the tree's
  // paginated handles. Looking up a file does not open or select its folder.
  const findItem = useCallback(async (current: RegisteredWorkspaceRoot, path: string, generation: number, refresh = false) => {
    const segments = path.split('/')
    const ancestorIds: string[] = []
    let currentDirId = current.rootEntryId
    const windows = /^[A-Za-z]:[\\/]/.test(current.resolvedPath) || current.resolvedPath.startsWith('\\\\')
    for (const [i, segment] of segments.entries()) {
      const match = (e: WorkspaceListItem): e is Entry => e.status === 'accessible' &&
        (e.name === segment || windows && e.name.toLowerCase() === segment.toLowerCase())
      let found = !refresh ? pagesRef.current[currentDirId]?.find(match) : undefined
      if (!found) found = (await load(currentDirId, current, generation)).find(match)
      if (generation !== epoch.current) return
      if (!found) throw new Error('未在资源管理器中找到：' + path)
      if (i === segments.length - 1) return { targetEntry: found, ancestorIds, currentDirId }
      if (found.kind !== 'directory') throw new Error('路径包含非文件夹：' + segment)
      ancestorIds.push(found.entryId)
      currentDirId = found.entryId
    }
  }, [load])
  const revealItem = useCallback(async (detail: RevealInExplorerDetail, focusFolder = false) => {
    const ticket = ++scopeTicket.current
    const currentRoot = active.current
    if (!currentRoot) { setNotice('工作空间未就绪'); return }
    if (detail.workspaceId && detail.workspaceId !== currentRoot.workspaceId) { setNotice('目标文件位于其他工作空间'); return }
    let requestedPath = (detail.path ?? '').replace(/\\/g, '/').trim()
    if (/^(?:[A-Za-z]:\/|\/)/.test(requestedPath)) {
      const rootPath = currentRoot.resolvedPath.replace(/\\/g, '/').replace(/\/+$/, '')
      const compare = (value: string) => /^[A-Za-z]:\//.test(rootPath) || rootPath.startsWith('//') ? value.toLowerCase() : value
      if (compare(requestedPath.replace(/\/+$/, '')) === compare(rootPath)) requestedPath = ''
      else if (compare(requestedPath).startsWith(`${compare(rootPath)}/`)) requestedPath = requestedPath.slice(rootPath.length + 1)
      else {
        if (detail.open && detail.kind === 'file') {
          openResolved({ name: requestedPath.split('/').pop() ?? requestedPath, kind: 'file', path: detail.path ?? requestedPath })
        } else setNotice('目标文件位于当前工作空间之外')
        return
      }
    }
    const cleanPath = requestedPath.replace(/^\/+|\/+$/g, '')
    if (!cleanPath) {
      onScope?.(currentRoot.resolvedPath, 'folder', currentRoot.workspaceId)
      setSelection(new Set()); setParentId(currentRoot.rootEntryId)
      onSaveDirectoryChange?.({ workspaceId: currentRoot.workspaceId, directoryEntryId: currentRoot.rootEntryId })
      setMenu(undefined)
      requestAnimationFrame(() => { document.querySelector<HTMLElement>('.workspace-tree-root')?.scrollIntoView?.({ block: 'nearest' }) })
      return
    }
    const generation = epoch.current
    const file = detail.open && detail.kind === 'file' ? currentRoot.resolvedPath.replace(/[\\/]+$/, '') + '/' + cleanPath : undefined
    const match = await findItem(currentRoot, cleanPath, generation).catch(reason => {
      if (generation !== epoch.current || ticket !== scopeTicket.current) return
      if (file) setError({ file, message: message(reason) })
      else setNotice(message(reason))
    })
    if (!match || generation !== epoch.current || ticket !== scopeTicket.current) return
    const { targetEntry, ancestorIds, currentDirId } = match
    if (ancestorIds.length > 0) setExpanded(prev => new Set([...prev, ...ancestorIds]))
    const directoryEntryId = targetEntry.kind === 'directory' ? targetEntry.entryId : currentDirId
    setParentId(directoryEntryId)
    onSaveDirectoryChange?.({ workspaceId: currentRoot.workspaceId, directoryEntryId })
    setSelection(new Set([targetEntry.entryId]))
    setAnchor(targetEntry.entryId)
    setMenu(undefined)
    try {
      const resolved = await files({ type: 'resolve', workspaceId: currentRoot.workspaceId, entryId: targetEntry.entryId })
      if (ticket === scopeTicket.current && generation === epoch.current) {
        onScope?.(resolved.resolvedPath, targetEntry.kind === 'file' ? 'file' : 'folder', currentRoot.workspaceId)
        if (detail.open && targetEntry.kind === 'file') openResolved({ name: targetEntry.name, kind: 'file', path: resolved.resolvedPath })
      }
    } catch (reason) {
      if (ticket === scopeTicket.current && generation === epoch.current) setError(file ? { file, message: message(reason) } : message(reason))
    }
    if (ticket !== scopeTicket.current || generation !== epoch.current) return
    const scrollTarget = () => {
      const element = buttons.current.get(targetEntry!.entryId) ?? document.querySelector<HTMLElement>(`[data-entry-id="${targetEntry!.entryId}"]`)
      if (focusFolder && (document.activeElement === document.body || document.activeElement === searchInput.current)) {
        element?.focus({ preventScroll: true })
      }
      element?.scrollIntoView?.({ block: 'nearest' })
    }
    scrollTarget()
    requestAnimationFrame(() => { if (ticket === scopeTicket.current && generation === epoch.current) scrollTarget() })
  }, [files, findItem, onScope, onSaveDirectoryChange, openResolved])
  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<RevealInExplorerDetail>
      if (custom.detail && active.current) { takePendingReveal(); setQuery(''); void revealItem(custom.detail) }
    }
    window.addEventListener(REVEAL_IN_EXPLORER_EVENT, handler)
    return () => window.removeEventListener(REVEAL_IN_EXPLORER_EVENT, handler)
  }, [revealItem])
  // A request made while the explorer was closed is revealed once the workspace root is ready.
  useEffect(() => {
    if (!root) return
    const pending = takePendingReveal()
    if (pending) void revealItem(pending)
  }, [root, revealItem])

  const begin = async (type: Dialog, targets = selected) => {
    if (type === 'trash') { if (root && targets.length) await run({ type: 'trash', operationId: crypto.randomUUID(), workspaceId: root.workspaceId, entryIds: targets.map(row => row.entry.entryId) }); return }
    dialogReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogTarget.current = root ? { workspaceId: root.workspaceId, generation: epoch.current,
      sourceEntryIds: targets.map(row => row.entry.entryId), directoryEntryId: targetDirectory } : null
    const target = dialogTarget.current, generation = epoch.current
    setMenu(undefined); setError(''); setNotice(''); setResults(undefined); setRetry(undefined)
    if (type === 'rename') {
      setName(targets[0]?.entry.name ?? '')
      setDialog(type)
    } else if (type === 'create-markdown' || type === 'create-course' || type === 'create-text' || type === 'create-html' || type === 'mkdir') {
      const targetDir = targetDirectory
      let entries = targetDir ? pagesRef.current[targetDir] : undefined
      if (!entries && targetDir && root) {
        entries = await load(targetDir, root)
        if (generation !== epoch.current || target !== dialogTarget.current) return
      }
      setName(type === 'create-html' ? uniqueFilename('新建 HTML 文档', '.html', entries) : computeDefaultName(type, entries))
      if (type === 'create-course') setCanvasPreset(SLIDE_CANVAS_PRESETS[0]!.id)
      setDialog(type)
    } else {
      setName('')
      setDialog(type)
    }
    if ((type === 'copy' || type === 'move') && root) { setCopyVersion('disk'); setDestinations([{ id: root.rootEntryId, name: directory }]); await browse(root.rootEntryId) }
  }
  const run = async (request: WorkspaceFilesRequest) => {
    if (!root || !('workspaceId' in request) || request.workspaceId !== active.current?.workspaceId || lock.current === epoch.current) return
    const generation = epoch.current
    lock.current = generation; setBusy(true); setError(''); setResults(undefined); setMenu(undefined); setRetry(undefined)
    try {
      const result = await files(request) as WorkspaceOperationResult
      if (generation !== epoch.current) return
      const imported = request.type === 'import-files'
      setResults(imported ? { ...result, dropFolder: dropFolder(request.targetDirectoryId) } : result)
      const choices = result.items.filter(item => item.error?.code === 'resource-choice-required').map(item => item.sourceEntryId).filter((id): id is string => !!id)
      if (choices.length && (request.type === 'copy' || request.type === 'move')) { setRetry({ ...request, sourceEntryIds: choices }); setDialog(request.type) }
      setNotice(imported ? '' : result.status === 'success' ? '文件操作已完成' : result.status === 'cancelled' ? '操作已取消，原文件保留' : '')
      const successes = new Set(result.items.filter(item => item.status === 'success').map(item => item.sourceEntryId))
      if ((request.type === 'move' || request.type === 'trash') && successes.size) {
        // A watcher can populate the destination before refreshing the source.
        // Remove moved handles from cached pages before loading their new location.
        setPages(value => Object.fromEntries(Object.entries(value).map(([id, entries]) => [id,
          entries.filter(entry => entry.status !== 'accessible' || !successes.has(entry.entryId))])))
      }
      if (request.type === 'trash') setSelection(value => new Set([...value].filter(id => !successes.has(id))))
      if (request.type === 'move' || request.type === 'copy' || request.type === 'create-markdown' || request.type === 'create-course' || request.type === 'create-text' || request.type === 'mkdir' || request.type === 'import-files') {
        setExpanded(value => new Set([...value, request.targetDirectoryId])); await load(request.targetDirectoryId, root)
        if (generation !== epoch.current) return result
        if (request.type === 'move') { setParentId(request.targetDirectoryId); onSaveDirectoryChange?.({ workspaceId: root.workspaceId, directoryEntryId: request.targetDirectoryId }) }
      }
      if (request.type === 'move') setClipboard(value => value ? { ...value, ids: value.ids.filter(id => !successes.has(id)) } : value)
      try { await refresh() }
      finally {
        if (generation === epoch.current && result.status === 'success') {
          setDialog(undefined)
          if (request.type === 'create-markdown' || request.type === 'create-course' || request.type === 'create-text') {
            const item = result.items.find(i => i.status === 'success' && i.targetPath)
            if (item?.targetPath) {
              const createdName = item.targetPath.split(/[/\\]/).pop() ?? request.name
              onFile({ name: createdName, kind: 'file', path: item.targetPath })
            }
          }
        }
      }
      return result
    } catch (reason) { if (generation === epoch.current) setError(message(reason)) }
    finally { if (lock.current === generation) lock.current = null; if (generation === epoch.current) setBusy(false) }
  }
  const common = () => ({ operationId: crypto.randomUUID(), workspaceId: root!.workspaceId })
  const submit = () => {
    if (!root || !dialog) return
    const captured = dialogTarget.current
    if (!captured || captured.workspaceId !== root.workspaceId || captured.generation !== epoch.current) {
      setError('原文件操作目标已失效，请重新打开操作。'); return
    }
    if (dialog === 'mkdir' || dialog.startsWith('create-')) {
      const filename = dialog === 'create-html' ? (/\.html?$/i.test(name.trim()) ? name.trim() : `${name.trim()}.html`) : normalizeNewFilename(dialog as CreateFileType, name)
      const preset = SLIDE_CANVAS_PRESETS.find(item => item.id === canvasPreset) ?? SLIDE_CANVAS_PRESETS[0]!
      if (dialog === 'create-course') void run({ type: 'create-course', ...common(), targetDirectoryId: captured.directoryEntryId!, name: filename, canvas: { width: preset.width, height: preset.height } })
      else void run({ type: dialog === 'create-html' ? 'create-text' : dialog as 'mkdir' | 'create-markdown' | 'create-text', ...common(), targetDirectoryId: captured.directoryEntryId!, name: filename })
    } else if (dialog === 'rename' && captured.sourceEntryIds.length === 1) void run({ type: 'rename', ...common(), sourceEntryId: captured.sourceEntryIds[0]!, name: name.trim() })
    else if (dialog === 'copy' || dialog === 'move') void run({ type: dialog, ...common(), sourceEntryIds: captured.sourceEntryIds, targetDirectoryId: destination ?? root.rootEntryId, ...(dialog === 'copy' ? { sourceVersion: copyVersion } : {}) })
    else if (dialog === 'trash') void run({ type: 'trash', ...common(), entryIds: captured.sourceEntryIds })
  }
  const copy = (type: 'copy' | 'move', targets = selected) => {
    if (!root || !targets.length) return
    setClipboard({ workspaceId: root.workspaceId, ids: targets.map(row => row.entry.entryId), type })
    setMenu(undefined)
    setNotice(type === 'copy' ? `已复制 ${targets.length} 项，请选择目标文件夹后粘贴` : `已剪切 ${targets.length} 项，粘贴成功前原件保持不变`)
  }
  const paste = (id = targetDirectory) => {
    if (root && clipboard?.ids.length && clipboard.workspaceId === root.workspaceId && id)
      void run({ type: clipboard.type, ...common(), sourceEntryIds: clipboard.ids, targetDirectoryId: id })
  }
  const copyPath = async () => { if (!root || !selected.length) return; const entries = await Promise.all(selected.map(row => files({ type: 'resolve', workspaceId: root.workspaceId, entryId: row.entry.entryId }))); await navigator.clipboard.writeText(entries.map(entry => entry.resolvedPath).join('\n')); setNotice('已复制文件路径'); setMenu(undefined) }
  const toggleFolder = (id: string) => {
    const opening = !expanded.has(id)
    setExpanded(value => {
      const next = new Set(value)
      if (opening) next.add(id)
      else next.delete(id)
      return next
    })
    if (opening && active.current) void load(id, active.current).catch(reason => setError(message(reason)))
  }
  const keyboard = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement
    if (busy || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || target.closest('input,textarea,select,[contenteditable=true]')) return
    const ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase()
    const entryId = target.closest('.workspace-tree-row')?.querySelector<HTMLElement>('[data-entry-id]')?.dataset.entryId
    const index = rows.findIndex(row => row.entry.entryId === entryId)
    const current = rows[index]
    const consume = () => { event.preventDefault(); event.stopPropagation() }
    const focus = (row?: Row) => {
      if (!row) return
      choose(row, event)
      buttons.current.get(row.entry.entryId)?.focus()
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && rows.length) {
      consume()
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1)
      focus(rows[Math.max(0, Math.min(rows.length - 1, to))])
      return
    }
    if (current && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      consume()
      const right = event.key === 'ArrowRight', id = current.entry.entryId
      if (current.entry.kind === 'directory' && expanded.has(id) !== right) toggleFolder(id)
      else if (!right) focus(rows.find(row => row.entry.entryId === current.parentId))
      else if (rows[index + 1]?.parentId === id) focus(rows[index + 1])
      return
    }
    if (ctrl && key === 'a') {
      consume()
      setSelection(new Set(rows.map(row => row.entry.entryId)))
      return
    }
    if (!current) {
      if (ctrl && key === 'v' && target.closest('.workspace-tree-root')) { consume(); paste(root?.rootEntryId) }
      return
    }
    // Tabbing moves focus independently of selection. Never act on a different
    // row just because it was the last one clicked. Keep explicit groups intact.
    const targets = selection.has(current.entry.entryId) ? selected : [current]
    const selectForAction = () => {
      consume()
      if (!selection.has(current.entry.entryId)) choose(current)
    }
    if (event.key === 'F2' && targets.length === 1) { selectForAction(); void begin('rename', targets) }
    else if (event.key === 'Delete') { selectForAction(); void begin('trash', targets) }
    else if (ctrl && (key === 'c' || key === 'x')) { selectForAction(); copy(key === 'x' ? 'move' : 'copy', targets) }
    else if (ctrl && key === 'v') { selectForAction(); paste(current.entry.kind === 'directory' ? current.entry.entryId : current.parentId) }
    else if (event.key === 'Enter' && target.hasAttribute('data-entry-id')) {
      selectForAction()
      void open(current.entry).catch(reason => setError(message(reason)))
    }
  }
  const searchKeyboard = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const input = searchInput.current
    if (!input || !query) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setEarlyEnter(false); setQuery(''); input.focus()
      return
    }
    if (!term || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return
    const results = input.closest('.workspace-files-tree')?.querySelector('.workspace-file-results-list')
    if (!results) return
    const hits = [...results.querySelectorAll<HTMLButtonElement>(':scope > button')]
    if (!hits.length) {
      // A key pressed before results exist is feedback only. Never queue an open.
      if (event.key === 'Enter' && event.target === input && results.getAttribute('aria-busy') === 'true') {
        event.preventDefault()
        setEarlyEnter(true)
      }
      return
    }
    if (event.key === 'Enter') {
      if (event.target === input) { event.preventDefault(); setEarlyEnter(false); hits[0].click() }
      return
    }
    event.preventDefault(); event.stopPropagation()
    const index = hits.indexOf(event.target as HTMLButtonElement)
    if (event.key === 'ArrowDown') hits[Math.min(hits.length - 1, index + 1)].focus()
    else if (index === 0) input.focus()
    else hits[index < 0 ? hits.length - 1 : index - 1].focus()
  }
  const drop = async (event: DragEvent, id: string) => {
    event.preventDefault(); event.stopPropagation(); setDropTarget(undefined)
    if (!root || busy) return
    try {
      const raw = event.dataTransfer.getData(WORKSPACE_ENTRIES_DRAG_TYPE)
      if (raw) {
        const data = parseWorkspaceEntryDrag(raw)!
        if (data.workspaceId !== root.workspaceId) throw new Error('请在同一工作空间内移动，跨空间可使用系统拖入复制')
        if (data.ids.includes(id)) throw new Error('不能移入自身文件夹')
        await run({ type: 'move', ...common(), sourceEntryIds: data.ids, targetDirectoryId: id })
      } else {
        const snapshot = await snapshotWorkspaceDrop(event.dataTransfer)
        if (!snapshot.files.length && !snapshot.directories.length) return
        await run({ type: 'import-files', ...common(), targetDirectoryId: id, ...snapshot })
      }
    } catch (reason) { setError(message(reason)) }
  }
  const droppable = (id: string) => ({
    onDragOver: (event: DragEvent) => {
      const external = !event.dataTransfer.types.includes(WORKSPACE_ENTRIES_DRAG_TYPE)
      if (external && !event.dataTransfer.types.includes('Files')) return
      event.preventDefault(); event.stopPropagation()
      event.dataTransfer.dropEffect = external ? 'copy' : 'move'
      setDropTarget(previous => previous?.id === id && previous.external === external ? previous : { id, external })
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTarget(previous => previous?.id === id ? undefined : previous)
    },
    onDrop: (event: DragEvent) => { void drop(event, id) },
  })
  const closeCreateMenu = () => {
    const details = createMenu.current
    if (!details?.open) return
    details.open = false
    details.querySelector('summary')?.focus({ preventScroll: true })
  }
  const action = (type: Dialog) => { closeCreateMenu(); void begin(type).catch(reason => setError(message(reason))) }
  // One definition per operation (M21): the right-click menu and the 新建 menu show the same items.
  const blocked = !root ? '工作空间未就绪' : busy ? '正在处理文件…' : null
  const { placeOriginal } = useWorkspaceMediaSource()
  const canPlace = single?.kind === 'file' && canImportGlx(single.name)
  const capability = single?.kind === 'file' && single.entryId === menu?.sourceEntryId ? fileCapabilities(single.name) : undefined
  const versions = () => {
    closeCreateMenu()
    setPanel({ kind: 'versions', targets: selected.flatMap(({ entry, path }) =>
      entry.kind === 'file' ? [{ entryId: entry.entryId, path }] : []) })
  }
  const commandPorts: ExplorerCommandPorts = {
    versions,
    openFolder: single?.kind === 'directory' && root && onOpenFolder
      ? () => onOpenFolder(root.workspaceId, single.entryId) : undefined,
    editSvgSource: single && capability?.openKind === 'media' && capability.sourceKind === 'text'
      ? () => { void open(single, file => onFile(file, 'source')).catch(reason => setError(message(reason))) } : undefined,
    placeOriginal: canPlace && root && placeOriginal ? {
      label: '放入当前 GLX',
      run: () => placeOriginal(root.workspaceId, single.entryId),
    } : undefined,
    links: single?.kind === 'file' && /\.(xlsx|docx|pptx|glx|design\.json|html?|css|m?js|json|png|jpe?g|webp|gif|svg|woff2?|mp4|mp3)$/i.test(single.name)
      ? () => setPanel({ kind: 'links', entry: single }) : undefined,
    importGlx: onImportGlx && menu && (!menu.sourceEntryId || (single && capability && (canImportGlx(single.name) || /\.ppt$/i.test(single.name)))) ? () => {
      setMenu(undefined)
      if (!menu.sourceEntryId) onImportGlx()
      else if (single) void open(single, file => onImportGlx(file.path)).catch(reason => setError(message(reason)))
    } : undefined,
    create: type => action(type),
    openExternal: () => { void openExternal() },
    rename: () => action('rename'), copy: () => copy('copy'), cut: () => copy('move'), paste,
    copyTo: () => action('copy'), moveTo: () => action('move'), trash: () => action('trash'),
    copyPath: () => { void copyPath().catch(reason => setError(message(reason))) },
    reveal: () => { if (single && root) void run({ type: 'reveal', ...common(), entryId: single.entryId }) },
  }
  const renderEntries = (id: string): React.ReactNode => <ul role="group" className="lesson-directory-tree">{(pages[id] ?? []).map(entry => entry.status === 'blocked' ? <li className="workspace-tree-blocked" key={`blocked:${entry.name}`}><File size={16} aria-hidden="true" /><span title={`${entry.name}（无法访问）`}>{entry.name}（无法访问）</span></li> : <li role="treeitem" aria-selected={selection.has(entry.entryId)} aria-expanded={entry.kind === 'directory' ? expanded.has(entry.entryId) : undefined} key={entry.entryId} data-kind={entry.kind} data-open={expanded.has(entry.entryId)}>
    <div className="workspace-tree-row" data-drop={dropTarget?.id === entry.entryId} {...(entry.kind === 'directory' ? droppable(entry.entryId) : {})}
      onContextMenu={event => {
        event.preventDefault(); event.stopPropagation()
        if (!selection.has(entry.entryId)) choose({ entry, parentId: id })
        setMenu({ x: event.clientX, y: event.clientY, trigger: buttons.current.get(entry.entryId),
          ...(entry.kind === 'file' ? { sourceEntryId: entry.entryId, sourceName: entry.name } : {}) })
      }}>
      {entry.kind === 'directory' && <button type="button" className="workspace-tree-toggle"
        aria-label={`${expanded.has(entry.entryId) ? '折叠' : '展开'} ${entry.name}`}
        onClick={() => toggleFolder(entry.entryId)}><ChevronRight size={14} /></button>}
      <button type="button" className="lesson-tree-row" data-entry-id={entry.entryId} title={entry.name} aria-label={entry.name} aria-pressed={selection.has(entry.entryId)}
        aria-current={entry.entryId === currentId ? 'page' : undefined}
        ref={element => { if (element) buttons.current.set(entry.entryId, element); else buttons.current.delete(entry.entryId) }} draggable={!busy}
        onDragStart={event => writeWorkspaceEntryDrag(event.dataTransfer, root!.workspaceId, selection.has(entry.entryId) ? selected.map(row => row.entry) : [entry])}
        onClick={event => choose({ entry, parentId: id }, event)} onDoubleClick={() => { void open(entry).catch(reason => setError(message(reason))) }}>
        <WorkspaceEntryIcon name={entry.name} folder={entry.kind === 'directory'} expanded={expanded.has(entry.entryId)} />
        <WorkspaceEntryName name={entry.name} folder={entry.kind === 'directory'} />
        {entry.entryId === currentId && <small className="workspace-tree-current" aria-hidden="true">当前</small>}
        {selection.has(entry.entryId) && <Check className="workspace-tree-check" size={13} strokeWidth={2.5} aria-hidden="true" />}
      </button>
    </div>{entry.kind === 'directory' && expanded.has(entry.entryId) && renderEntries(entry.entryId)}
  </li>)}</ul>
  const rootButton = root && <button type="button" className="workspace-tree-root" aria-label="工作空间根目录" aria-pressed={selection.size === 0 && targetDirectory === root.rootEntryId} title={root.resolvedPath} onKeyDown={toolsHost ? keyboard : undefined} data-drop={dropTarget?.id === root.rootEntryId} {...droppable(root.rootEntryId)} onClick={() => { ++scopeTicket.current; onScope?.(root.resolvedPath, 'folder', root.workspaceId); setSelection(new Set()); setParentId(root.rootEntryId); onSaveDirectoryChange?.({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId }); setMenu(undefined) }}
    onContextMenu={event => { event.preventDefault(); setSelection(new Set()); setParentId(root.rootEntryId); setMenu({ x: event.clientX, y: event.clientY, trigger: event.currentTarget }) }}>{!toolsHost && <Folder size={16} aria-hidden="true" />}<span>{toolsHost ? '工作空间文件' : rootName}</span></button>
  const fileActions = (
    <div role="toolbar" aria-label="文件管理" className="workspace-files-primary-actions">
      <details ref={createMenu} className="workspace-files-create-menu" onToggle={event => {
        if (event.currentTarget.open) event.currentTarget.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true })
        else setCreateAt(undefined)
      }}>
        <summary aria-label="新建文件或文件夹" aria-haspopup="menu" title="新建文件或文件夹" onClick={event => {
          if (createMenu.current?.open) return
          const rect = event.currentTarget.getBoundingClientRect()
          setCreateAt({ left: Math.max(0, Math.min(rect.left, window.innerWidth - 200)), top: rect.bottom + 4 })
        }}><Plus size={15} aria-hidden="true" />{!toolsHost && <><span>新建</span><ChevronDown size={12} aria-hidden="true" /></>}</summary>
        <div className="workspace-files-create-options command-menu" role="menu" aria-label="新建" style={createAt} onKeyDown={moveMenuFocus}>
          <CommandMenuItems items={explorerNewCommands(blocked, commandPorts)} onRun={item => item.run()} />
        </div>
      </details>
      <button type="button" title="刷新文件列表" aria-label="刷新" disabled={busy || !root} onClick={() => { setSearchVersion(value => value + 1); void refresh().catch(reason => setError(message(reason))) }}><RotateCw size={14} aria-hidden="true" />{!toolsHost && <span>刷新</span>}</button>
      <button type="button" title="本地版本 · 保存选中文件或查看历史" aria-label="本地版本" aria-haspopup="dialog"
        disabled={busy || !root} onClick={versions}><History size={15} aria-hidden="true" /></button>
    </div>
  )
  const creationTarget = creating ? dialogTarget.current?.directoryEntryId : undefined
  const creationPath = creationTarget && directoryName(creationTarget)
  const dialogKeyboard = (event: KeyboardEvent) => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape' && !busy) { event.preventDefault(); close() }
    else if (event.key === 'Tab') {
      const controls = [...(dialogRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)') ?? [])]
      const first = controls[0], last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    } else if (event.key === 'Enter' && event.target === nameInput.current && !busy && !retry && name.trim()) {
      event.preventDefault(); submit()
    }
  }
  const destinationFolder = results?.dropFolder
  const importSummary = destinationFolder && <bdi className="workspace-file-drop-folder" title={destinationFolder}>
    <WorkspaceEntryName name={destinationFolder} folder />
  </bdi>
  const firstImportedName = results?.items[0]?.targetPath?.split(/[\\/]/).pop()
  const feedback = <>
    {notice && <p role="status">{busy ? '正在处理文件…' : notice}</p>}{busy && !notice && <p role="status">正在处理文件…</p>}
    <DismissibleError message={typeof error === 'string' ? error : error.message} onDismiss={() => setError('')} />
    {results?.status === 'success' && destinationFolder && <div role="status" className="workspace-file-drop-result workspace-file-drop-success">
      <div><strong>已导入 {results.items.length === 1 && firstImportedName ? firstImportedName : `${results.items.length} 项`}</strong>{importSummary}</div>
      <button type="button" aria-label="关闭文件操作结果" onClick={() => setResults(undefined)}><X size={15} aria-hidden="true" /></button>
    </div>}
    {failure && <DismissibleError key={failure.operationId}
      className={destinationFolder ? 'workspace-file-drop-result' : undefined}
      message={destinationFolder ? (failure.status === 'partial' ? '部分导入完成' : '导入未完成')
        : (failure.status === 'partial' ? '部分文件已完成，请查看逐项结果' : '文件操作未完成')}
      dismissLabel="关闭文件操作结果">
      {importSummary}
      <ul className="workspace-file-results" aria-label="文件操作结果">{failure.items.map((item, index) => {
        const filename = item.sourcePath?.split(/[\\/]/).pop() ?? item.targetPath?.split(/[\\/]/).pop() ?? '文件'
        const reason = destinationFolder && item.error?.code === 'same-name-conflict'
          ? '同名未覆盖。请将拖入项改名后重试。' : item.error?.message
        return <li key={index} data-status={item.status}>{filename}：{item.status === 'success' ? '已完成' : reason ?? (item.status === 'cancelled' ? '已取消' : '未完成')}</li>
      })}</ul>
    </DismissibleError>}
  </>
  return <div className="workspace-files-tree" aria-busy={busy}>
    {toolsHost ? createPortal(<>
      {rootButton ?? <strong>工作空间文件</strong>}
      {fileActions}
    </>, toolsHost) : fileActions}
    <div className="workspace-file-search">
      <Search size={14} aria-hidden="true" />
      <input type="search" ref={searchInput} placeholder="搜索文件或路径" aria-label="搜索工作空间文件" value={query}
        onChange={event => { setEarlyEnter(false); setQuery(event.target.value) }} onBlur={() => setEarlyEnter(false)}
        onKeyDown={searchKeyboard} />
    </div>
    {!dialog && destinationFolder && feedback}
    {root && term && <WorkspaceFileResults key={JSON.stringify([root.workspaceId, term])}
      revision={`${searchVersion}:${refreshVersion}`} isCurrentFile={isCurrentFile} searchInput={searchInput}
      root={root} files={files} term={term} earlyEnter={earlyEnter} onKeyDown={searchKeyboard} select={hit => {
        if (hit.kind === 'folder') setQuery('')
        void revealItem({ workspaceId: root.workspaceId, path: hit.path, kind: hit.kind, open: hit.kind === 'file' }, hit.kind === 'folder')
      }} />}
    {!dialog && !destinationFolder && feedback}
    {root && panel?.kind === 'versions' && <WorkspaceVersionsDialog files={files} workspaceId={root.workspaceId} targets={panel.targets}
      onOpenCopy={onOpenFolder && (entryId => { setPanel(undefined); onOpenFolder(root.workspaceId, entryId) })}
      onClose={() => setPanel(undefined)} onReveal={path => {
        setPanel(undefined)
        void revealItem({ workspaceId: root.workspaceId, path, kind: 'folder' }).catch(reason => setError(message(reason)))
      }} />}
    {root && panel?.kind === 'links' && <WorkspaceLinksDialog root={root} workspaceId={root.workspaceId} files={files}
      onPlaceBook={placeOriginal && (embedded => {
        setPanel(undefined)
        placeOriginal(root.workspaceId, panel.entry.entryId, embedded)
      })}
      entry={panel.entry} onOpen={onFile} onClose={() => setPanel(undefined)} onVersions={async paths => {
        const generation = epoch.current
        const targets = await Promise.all(paths.map(async path => {
          const item = await findItem(root, path, generation, true)
          if (item?.targetEntry.kind !== 'file') throw new Error('请重新确认要保存的文件 ' + path)
          return { entryId: item.targetEntry.entryId, path }
        }))
        if (generation === epoch.current) setPanel(current => current === panel ? { kind: 'versions', targets } : current)
      }} />}
    <div role="tree" aria-label="工作空间文件" hidden={!!term} aria-multiselectable="true" onKeyDown={keyboard} onContextMenu={event => { if (!root || (event.target instanceof Element && event.target.closest('.lesson-tree-row, .workspace-tree-root'))) return; event.preventDefault(); setSelection(new Set()); setParentId(root.rootEntryId); setMenu({ x: event.clientX, y: event.clientY }) }}>
      {!toolsHost && rootButton}
      {root && pages[root.rootEntryId]?.length === 0 && <p className="workspace-folder-empty" role="status">
        文件夹为空，点“＋”新建
      </p>}
      {root && renderEntries(root.rootEntryId)}
    </div>
    {dropTarget?.external && <div role="status" className="workspace-file-drop-preview">
      松开复制到 <bdi>{dropFolder(dropTarget.id)}</bdi>
    </div>}
    {menu && <ContextMenu at={menu} label="文件菜单" onClose={() => { setMenu(undefined); menu.trigger?.focus({ preventScroll: true }) }}
      items={explorerContextCommands({ blocked, selected: selected.length, externalFile: Boolean(menu.sourceEntryId), externalBlocked: !operation ? '当前界面不能调用系统应用' : menu.sourceName && !fileCapabilities(menu.sourceName).externalOpenAllowed ? '不能从果铃运行可执行文件或系统快捷方式' : null, clipboard: clipboard?.ids.length ?? 0 }, commandPorts)} />}
    {dialog && <section ref={dialogRef} className="workspace-file-dialog" role="dialog" aria-modal="true" aria-label="文件操作" onKeyDown={dialogKeyboard}>
      {creationPath && <p className="workspace-file-location"><span>新建位置</span><bdi>{creationPath}</bdi></p>}
      {dialog === 'create-course' && <label>画布尺寸<select aria-label="画布尺寸" value={canvasPreset} onChange={event => setCanvasPreset(event.target.value)}>
        {SLIDE_CANVAS_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}（{preset.width}×{preset.height}）</option>)}
      </select></label>}
      {naming && <label>名称<input ref={nameInput} autoFocus aria-label="文件名称" value={name} onChange={event => setName(event.target.value)} onFocus={event => { if (dialog !== 'rename') { const [start, end] = getStemSelectionRange(event.currentTarget.value); event.currentTarget.setSelectionRange(start, end) } }} /></label>}
      {(dialog === 'copy' || dialog === 'move') && <><label>目标文件夹<select aria-label="目标文件夹" value={destination} onChange={event => { void browse(event.target.value).catch(reason => setError(message(reason))) }}>{destinations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><p>选择文件夹后可继续进入其子目录。</p></>}
      {dialog === 'copy' && !retry && <label>复制内容<select aria-label="复制内容" value={copyVersion} onChange={event => setCopyVersion(event.target.value as 'disk' | 'current')}><option value="disk">磁盘版本</option><option value="current">当前稿（不保存源文件）</option></select></label>}
      {feedback}
      {results?.items.some(item => item.error?.code === 'same-name-conflict') && single && (dialog === 'copy' || dialog === 'move') && <button type="button" disabled={busy} onClick={() => action('rename')}>先重命名当前文件</button>}
      {retry ? <><p>未完成的文档引用本地附件。连同资源复制到目标目录，源素材会保留。已完成项不会重复操作。</p><button type="button" disabled={busy} onClick={() => { if (retry.type === 'move' || retry.type === 'copy') void run({ ...retry, operationId: crypto.randomUUID(), resourcePolicy: 'copy' }) }}>连同资源继续</button></> : <button type="button" ref={confirmButton} disabled={busy || (naming && !name.trim())} onClick={submit}>确认</button>}
      <button type="button" disabled={busy} onClick={close}>取消</button>
    </section>}
  </div>
}
