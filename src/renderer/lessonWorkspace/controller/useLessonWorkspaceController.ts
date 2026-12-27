import { isNativeProjectFilename } from '../../../shared/nativeProjectFile'
import { fileCapabilities } from '../../../shared/workbench/sourceFileKind'
import type { OfficeFormat } from '../../../shared/workbench/officeFiles'
import { useEffect, useRef, useState } from 'react'
import { type LessonProject, type LessonWorkspace } from '../../../shared/lessonWorkspace'
import type { LessonDesktopRequest, LessonDesktopResult, LessonDirectoryEntry, WorkspaceFolderSelection } from '../../../shared/lessonDesktopContract'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { lessonProjectPath } from '../lessonConversationSelection'
import type { DocumentTabsController } from './useDocumentTabsController'
import type { GlxImportSource } from '../../../shared/workbench/glxDesktop'
import { openGlx } from '../../glx/openGlx'

export interface LessonWorkspaceControllerProps {
  lessonOperation(request: LessonDesktopRequest): Promise<LessonDesktopResult>
  onBeforeWorkspaceChange?(): Promise<void>
  tabs: DocumentTabsController
}

/** 目录上下文：整个工作空间或其下的一个项目文件夹。 */
export type DirectoryContext = { kind: 'workspace' } | { kind: 'project'; project: LessonProject }

const LAST_WORKSPACE_KEY = 'guoling-last-workspace'

export function useLessonWorkspaceController(props: LessonWorkspaceControllerProps) {
  const [workspace, setWorkspace] = useState<string | null>(null)
  const [standalone, setStandalone] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(null)
  const [lessons, setLessons] = useState<LessonWorkspace[]>([])
  const [lesson, setLesson] = useState<LessonWorkspace | null>(null)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState<{ file: LessonDirectoryEntry; navigation: string }>()
  const [importingCourse, setImportingCourse] = useState(false)
  const [treeVersion, setTreeVersion] = useState(0)
  const [explorerOpen, setExplorerOpen] = useState(true)
  const [mobilePane, setMobilePane] = useState<'navigation' | 'chat' | 'workbench'>('chat')
  const [projects, setProjects] = useState<LessonProject[]>([])
  const [activeDirectory, setActiveDirectory] = useState<DirectoryContext | null>(null)
  const [projectFolder, setProjectFolder] = useState<string | null>(null)
  const [projectName, setProjectName] = useState('')
  const [projectNotice, setProjectNotice] = useState<string | null>(null)
  const current = useRef({ lesson, lessons })
  current.current = { lesson, lessons }
  const workspaceGeneration = useRef(0), projectListing = useRef(0), projectPicker = useRef(0)
  const workspaceRef = useRef(workspace); workspaceRef.current = workspace
  const workspaceRestore = useRef<Promise<string> | null>(null)
  const latestRecentWrite = useRef<string[] | undefined>(undefined)
  const actionTicket = useRef(0)
  const courseImport = useRef<AbortController | null>(null)

  useEffect(() => {
    let live = true
    let navigation = captureCurrentNavigation()
    const startingRecent = latestRecentWrite.current
    workspaceRestore.current = props.lessonOperation({ operation: 'recent-workspaces' })
      .then(async result => {
        if (!live || startingRecent !== latestRecentWrite.current) return
        const list = result.recent ?? []
        setRecent(list)
        // 启动默认回到上一次的工作空间；无记录或记录已失效时留在着陆页。
        let last: string | null = null
        try { last = localStorage.getItem(LAST_WORKSPACE_KEY) } catch { last = null }
        const match = last ? list.find(item => normalized(item) === normalized(last)) : undefined
        if (match && navigation === captureCurrentNavigation()) {
          const opening = openWorkspace(match)
          // Only the restore's own synchronous navigation change belongs to the waiting file.
          navigation = captureCurrentNavigation()
          await opening
        }
      })
      .catch(reason => { if (live && navigation === captureCurrentNavigation()) setError((reason as Error).message) })
      .then(() => {
        if (live) workspaceRestore.current = null
        return navigation
      })
    return () => { live = false; ++workspaceGeneration.current; props.tabs.cancelNavigation(); courseImport.current?.abort(); courseImport.current = null }
  }, [props.lessonOperation])
  async function run(action: () => Promise<void>, preserveError = false) {
    const ticket = ++actionTicket.current
    setBusy(true)
    if (!preserveError) setError(null)
    try { await action() }
    catch (reason) { if (ticket === actionTicket.current && !(reason instanceof Error && reason.name === 'AbortError')) setError((reason as Error).message) }
    finally { if (ticket === actionTicket.current) setBusy(false) }
  }
  async function stopAndFlush() {
    await props.onBeforeWorkspaceChange?.()
    if (!(await props.tabs.drainAll())) throw new Error('请先在文档标签处理未保存稿或文件冲突，再切换课例。')
  }
  const captureCurrentNavigation = () => JSON.stringify([workspaceGeneration.current, props.tabs.captureNavigationIdentity()])
  function setWorkspaceContext(directory: string | null, nextLessons: LessonWorkspace[]) {
    workspaceRef.current = directory
    ++projectListing.current; ++projectPicker.current
    setWorkspace(directory); setStandalone(false); setSelectedDirectory(directory); setLessons(nextLessons); setLesson(null)
    setProjects([]); setActiveDirectory(null); setProjectNotice(null); setProjectFolder(null); setProjectName('')
  }
  function updateRecent(list: string[] | undefined) {
    if (!list) return
    latestRecentWrite.current = list
    setRecent(list)
  }
  async function openWorkspace(directory?: string | WorkspaceFolderSelection, create = false, onOpened?: () => void) {
    props.tabs.cancelNavigation()
    cancelImportGlx()
    const generation = ++workspaceGeneration.current
    await stopAndFlush()
    if (generation !== workspaceGeneration.current) return
    const result = await props.lessonOperation(typeof directory === 'object'
      ? { operation: 'open-workspace-folder', workspaceId: directory.workspaceId, entryId: directory.entryId }
      : directory ? { operation: 'open-workspace', directory } : { operation: 'choose-workspace', create })
    updateRecent(result.recent)
    if (generation !== workspaceGeneration.current || result.cancelled || !result.directory) return
    const listing = await props.lessonOperation({ operation: 'list-lessons', directory: result.directory })
    if (generation !== workspaceGeneration.current) return
    if (result.recent && latestRecentWrite.current !== result.recent &&
        !latestRecentWrite.current?.some(item => sameWorkspacePath(item, result.directory))) return
    try { localStorage.setItem(LAST_WORKSPACE_KEY, result.directory) } catch { /* 隐私模式等场景下无法持久化，忽略 */ }
    setWorkspaceContext(result.directory, listing.lessons ?? [])
    onOpened?.()
    try {
      await loadProjects(result.directory)
      if (generation !== workspaceGeneration.current) return
      // File navigation is independent of conversations. ExecutionAssistant owns
      // the current space's v2 conversations; never reopen a CLI thread here.
      setActiveDirectory({ kind: 'workspace' })
    }
    catch (reason) { if (generation === workspaceGeneration.current) setError((reason as Error).message) }
  }
  async function removeWorkspace(directory: string) {
    if (sameWorkspacePath(directory, workspaceRef.current)) {
      props.tabs.cancelNavigation()
      cancelImportGlx()
      const generation = ++workspaceGeneration.current
      await stopAndFlush()
      if (generation !== workspaceGeneration.current) return
    }
    const result = await props.lessonOperation({ operation: 'remove-workspace', directory })
    updateRecent(result.recent)
    try {
      if (sameWorkspacePath(localStorage.getItem(LAST_WORKSPACE_KEY), directory)) localStorage.removeItem(LAST_WORKSPACE_KEY)
    } catch { /* 隐私模式等场景下无法持久化，忽略 */ }
    if (sameWorkspacePath(directory, workspaceRef.current)) setWorkspaceContext(null, [])
  }
  async function loadProjects(root?: string) {
    const directory = root ?? workspaceRef.current
    if (!directory) return []
    const generation = workspaceGeneration.current, ownsList = sameWorkspacePath(directory, workspaceRef.current)
    const ticket = ownsList ? ++projectListing.current : projectListing.current
    const result = await props.lessonOperation({ operation: 'list-projects', directory })
    const loaded = result.projects ?? []
    if (ownsList && generation === workspaceGeneration.current && ticket === projectListing.current && sameWorkspacePath(directory, workspaceRef.current)) setProjects(loaded)
    return loaded
  }
  /** V3.1：新建项目先弹系统对话框选择文件夹位置（对话框内可直接新建文件夹），再回到内联确认条命名。 */
  async function pickProjectFolder() {
    const directory = workspace
    if (!directory) return
    const generation = workspaceGeneration.current, ticket = ++projectPicker.current
    const result = await props.lessonOperation({ operation: 'choose-project-directory', directory })
    if (generation !== workspaceGeneration.current || ticket !== projectPicker.current || result.cancelled || !result.directory) return
    const picked = result.directory
    const root = normalized(directory)
    const target = normalized(picked)
    if (target === root) { setError('项目文件夹不能就是工作空间根目录本身，请选择其中的文件夹'); return }
    if (!target.startsWith(`${root}/`)) { setError('项目文件夹必须位于当前工作空间内'); return }
    setProjectFolder(picked)
    setProjectName(picked.replace(/[\\/]$/, '').split(/[\\/]/).pop() || picked)
    setProjectNotice(null)
  }
  function cancelProjectPick() { ++projectPicker.current; setProjectFolder(null); setProjectName(''); setProjectNotice(null) }
  async function createLessonProject() {
    const directory = workspace
    if (!directory || !projectName.trim() || !projectFolder) return
    const generation = workspaceGeneration.current, listing = ++projectListing.current
    const result = await props.lessonOperation({ operation: 'create-project', directory, name: projectName.trim(), path: projectFolder })
    if (generation !== workspaceGeneration.current) return
    if (!result.project) throw new Error('项目尚未创建')
    if (result.projects) { if (listing === projectListing.current) setProjects(result.projects) }
    else await loadProjects(directory)
    if (generation !== workspaceGeneration.current) return
    setProjectFolder(null); setProjectName('')
    setProjectNotice(`已创建项目：${result.project.normalizedPath}`)
  }
  async function removeProject(project: LessonProject) {
    const directory = workspace
    if (!directory) return
    const generation = workspaceGeneration.current, listing = ++projectListing.current
    const result = await props.lessonOperation({ operation: 'remove-project', directory, path: project.normalizedPath })
    if (generation !== workspaceGeneration.current) return
    const remaining = result.projects ?? []
    if (listing === projectListing.current) setProjects(remaining)
    const key = normalized(project.normalizedPath)
    setActiveDirectory(current => current?.kind === 'project' && normalized(current.project.normalizedPath) === key ? { kind: 'workspace' } : current)
  }
  function openDirectoryContext(target: DirectoryContext) { setActiveDirectory(target) }
  async function activate(next: LessonWorkspace | null, path = next ? lessonProjectPath(next) : undefined, title?: string) {
    props.tabs.cancelNavigation()
    const generation = workspaceGeneration.current
    const navigation = captureCurrentNavigation()
    await stopAndFlush()
    if (generation !== workspaceGeneration.current || !path && navigation !== captureCurrentNavigation()) return false
    const api = window.desktopAPI?.glx
    if (!api) throw new Error('工程服务尚未连接。')
    const opened = path ? await openGlx(path) : await api({ type: 'new', ...(title && { title }) })
    if (!opened) return false
    // An explicit open that has already reached Main keeps its tab. The later
    // navigation still owns the visible document and lesson.
    const foreground = navigation === captureCurrentNavigation()
    props.tabs.attachGlx(opened, foreground)
    if (!foreground) return false
    setStandalone(true)
    setMobilePane('workbench')
    setLesson(next)
    return true
  }
  async function createLesson() {
    if (!selectedDirectory || !name.trim()) return
    const result = await props.lessonOperation({ operation: 'create-lesson', directory: selectedDirectory, name: name.trim() })
    if (!result.lesson) throw new Error('课例目录尚未创建')
    setLessons(currentLessons => [...currentLessons.filter(item => item.identity.lessonId !== result.lesson!.identity.lessonId), result.lesson!])
    setCreating(false); setName(''); setTreeVersion(value => value + 1)
    await activate(result.lesson)
  }
  async function createOffice(format: OfficeFormat, name?: string) {
    if (!workspaceRef.current) {
      let selected = false
      await openWorkspace(undefined, false, () => { selected = true })
      if (!selected) return false
    }
    const directory = workspaceRef.current, generation = workspaceGeneration.current
    if (!directory) return false
    const result = await props.lessonOperation({
      operation: 'create-office', format, directory, ...(name ? { name } : {}),
      openPaths: props.tabs.tabs.map(tab => tab.path).filter(Boolean),
    })
    if (result.cancelled || generation !== workspaceGeneration.current) return false
    if (!result.createdFile) throw new Error('未收到 Office 文件的新建结果，请先刷新工作空间。')
    setTreeVersion(value => value + 1)
    const { path, name: filename } = result.createdFile
    const { openKind } = fileCapabilities(filename)
    if (openKind !== 'word' && openKind !== 'spreadsheet' && openKind !== 'presentation') throw new Error('文件已创建，请从工作空间打开。')
    await props.tabs.openTab({ path, name: filename, kind: openKind, lesson: current.current.lesson })
    if (generation !== workspaceGeneration.current) return false
    setMobilePane('workbench')
    return true
  }
  // Start tracking after openTab/activate has claimed its navigation. A later
  // navigation leaves the incoming file open, without replacing the user's view.
  async function waitForFile(file: LessonDirectoryEntry, request: Promise<unknown>) {
    const pending = { file, navigation: captureCurrentNavigation() }
    // File reads have their own progress. They must not lock unrelated
    // actions such as renaming an already open tab or cancelling its dialog.
    setBusy(false)
    setOpening(pending)
    try {
      await request
      return pending.navigation === captureCurrentNavigation()
    } catch (error) {
      if (!(error instanceof Error) || error.name === 'AbortError' || unsupportedTextEncoding(error) || error.message.includes(file.name)) throw error
      throw new Error(`未能打开「${file.name}」。${error.message}`)
    } finally {
      setOpening(current => current === pending ? undefined : current)
    }
  }
  function backgroundOpen() {
    if (!opening || opening.navigation !== captureCurrentNavigation()) return
    props.tabs.cancelNavigation()
    setOpening(undefined)
  }
  async function openFile(entry: LessonDirectoryEntry) {
    const restoring = !workspaceRef.current && workspaceRestore.current
    if (restoring && await restoring !== captureCurrentNavigation()) return
    await run(async () => {
      const generation = workspaceGeneration.current
      if (isNativeProjectFilename(entry.name)) {
        const existing = props.tabs.tabs.find(tab => tab.glx && sameWorkspacePath(tab.path, entry.path))
        if (existing) { props.tabs.setActiveTab(existing.id); setMobilePane('workbench'); return }
        const known = current.current.lessons.find(item =>
          normalized(item.identity.normalizedDirectory) === normalized(entry.path)
          || (lessonProjectPath(item) ? normalized(lessonProjectPath(item)!) === normalized(entry.path) : false))
        await waitForFile(entry, activate(known ?? null, entry.path))
        return
      }
      const capability = fileCapabilities(entry.name)
      if (capability.openKind === 'blocked') throw new Error(`不能从果铃运行可执行文件或系统快捷方式：${entry.name}`)
      // 代码、配置和无扩展名文本与 Markdown 共用正式文档会话；内容仍由 Driver 验证。
      if (capability.openKind === 'document' || capability.openKind === 'media') {
        const lesson = current.current.lesson
        try {
          const request = props.tabs.openTab({ path: entry.path, name: entry.name, kind: capability.openKind, lesson })
          if (await waitForFile(entry, request)) setMobilePane('workbench')
        } catch (error) {
          if (generation !== workspaceGeneration.current) return
          if (!/\.txt$/i.test(entry.name) || !unsupportedTextEncoding(error)) throw error
          const result = await props.lessonOperation({ operation: 'open-external', path: entry.path })
          if (result.opened === false) throw new Error(`无法用系统应用打开 ${entry.name}：${result.openError ?? '没有可用的关联程序'}`)
          throw new Error(`${entry.name} 不是 UTF-8 编码的文本文件，已用系统程序打开`)
        }
        return
      }
      if (capability.openKind === 'presentation' || capability.openKind === 'word' || capability.openKind === 'spreadsheet') {
        // Office creates its own visible pending tab before reading the file.
        const request = props.tabs.openTab({ path: entry.path, name: entry.name, kind: capability.openKind, lesson: current.current.lesson })
        setMobilePane('workbench')
        await request
        return
      }
      // 已知的其他文档、素材或二进制交给系统关联程序；不执行程序或快捷方式。
      const result = await props.lessonOperation({ operation: 'open-external', path: entry.path })
      if (result.opened === false) throw new Error(`无法用系统应用打开 ${entry.name}：${result.openError ?? '没有可用的关联程序'}`)
    }, Boolean(restoring))
  }
  const newStandaloneProject = (title?: string) => activate(null, undefined, title)
  async function prepareGlxSource(source: GlxImportSource): Promise<GlxImportSource | undefined> {
    if (!('path' in source)) return source
    const { path, embedded } = source
    const tab = props.tabs.tabs.find(t => sameWorkspacePath(t.path, path))
    if (tab?.kind === 'media' && tab.dirty) {
      const [mediaDraft] = props.tabs.captureMediaDrafts(path, 'file')
      if (!mediaDraft) throw new Error('请先确认当前图片编辑，再重新导入。')
      return { mediaDraft }
    }
    if (tab && /\.(docx|xlsx|pptx)$/i.test(path)) {
      const captured = await props.tabs.captureOfficeForImport(tab.id, { background: true })
      const officeDraft = captured?.officeSnapshot?.binding ?? captured?.pptxSnapshot?.binding
      if (!officeDraft) throw new Error('请先等待当前 Office 原件就绪。')
      return { officeDraft }
    }
    if (!tab?.documentId) return source
    if (!await props.tabs.drainAll([tab.documentId])) return
    const snapshot = await window.desktopAPI?.documents?.read(tab.documentId)
    if (!snapshot) throw new Error('请重新打开当前原件。')
    return { documentId: tab.documentId, epoch: snapshot.epoch, ...(embedded && { embedded }) }
  }
  async function importGlx(source?: GlxImportSource | { name: string; bytes: Uint8Array }) {
    const api = window.desktopAPI?.glx
    if (!api) throw new Error('原件导入服务尚未连接。')
    props.tabs.cancelNavigation()
    cancelImportGlx()
    const controller = new AbortController()
    const navigation = captureCurrentNavigation()
    const isCurrent = () => !controller.signal.aborted && navigation === captureCurrentNavigation()
    courseImport.current = controller
    setImportingCourse(true)
    try {
      if (!source) {
        const path = await api({ type: 'pick-original' })
        if (!path || !isCurrent()) return false
        source = { path }
      }
      const prepared = 'bytes' in source ? source : await prepareGlxSource(source)
      if (!isCurrent() || !prepared) return false
      if ('path' in prepared && /\.ppt$/i.test(prepared.path)) {
        controller.signal.addEventListener('abort', () => {
          void window.desktopAPI?.legacyPpt?.({ operation: 'cancel' }).catch(() => undefined)
        }, { once: true })
      }
      const opened = 'bytes' in prepared
        ? await api({ type: 'import-ppt', ...prepared })
        : await api({ type: 'import', source: prepared })
      if (!opened) return false
      if (!isCurrent() || !await props.tabs.focusDocument(opened.documentId)) {
        await window.desktopAPI?.documents?.close(opened.documentId, true)
        return false
      }
      setStandalone(true)
      setMobilePane('workbench')
      setLesson(null)
      return true
    } finally {
      if (courseImport.current === controller) { courseImport.current = null; setImportingCourse(false) }
    }
  }
  function cancelImportGlx() {
    if (courseImport.current) {
      courseImport.current.abort()
      courseImport.current = null
      props.tabs.cancelNavigation()
    }
    setImportingCourse(false)
  }
  return {
    state: { workspace, standalone, recent, selectedDirectory, lessons, lesson, name, creating, error, busy, importingCourse, treeVersion, explorerOpen, mobilePane, projects, activeDirectory, projectFolder, projectName, projectNotice,
      openingFile: opening && opening.navigation === captureCurrentNavigation() ? opening.file : undefined },
    actions: {
      captureNavigationIdentity: () => String(workspaceGeneration.current),
      dismissError: () => setError(null),
      backgroundOpen,
      newCourse: newStandaloneProject, importGlx, prepareGlxSource, cancelImportGlx, run, openWorkspace, removeWorkspace, activate: async (next: LessonWorkspace) => { await activate(next) }, createLesson, createOffice, openFile, newStandaloneProject,
      loadProjects, createLessonProject, removeProject, pickProjectFolder, cancelProjectPick, openDirectoryContext,
      setSelectedDirectory, setName, setCreating, refreshTree: () => { if (workspace) { setSelectedDirectory(workspace); setTreeVersion(value => value + 1) } },
      setExplorerOpen, setMobilePane,
      setProjectName, setProjectNotice,
    },
  }
}

function unsupportedTextEncoding(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'DesktopAPIError:TEXT_ENCODING_UNSUPPORTED') return true
  return 'code' in error && (error as { code?: unknown }).code === 'TEXT_ENCODING_UNSUPPORTED'
}

function normalized(value: string) { return normalizeWorkspacePath(value) }
