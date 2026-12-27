import { officeFocus } from '../../workbench/officeFocus'
import { captureMarkdownSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentTabInfo } from '../../../shared/workbench/desktop'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ContextualEditTarget } from '../../../shared/document/ports'
import type { LessonDocumentEditorHandle as SourceEditor } from '../../documentFiles/LessonDocumentEditor'
import type { RecoverableDocumentFilePort } from '../../documentFiles/documentFileSession'
import type { LessonWorkspace } from '../../../shared/lessonWorkspace'
import type { MediaFileEditorHandle } from '../../documentFiles/media/MediaFileEditor'
import type { FileArtifactBinding, MediaFileDraftInput, MediaFileSnapshot, MediaFilesRequest } from '../../../shared/workbench/mediaFiles'
import type { DocxPreviewSnapshot, PptxPreviewRequest, PptxPreviewSnapshot } from '../../../shared/workbench/officePreview'
import type { PptxObjectEdit, OfficeEditContent } from '../../../shared/workbench/officeFiles'
import type { OfficeDocumentRequest, OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeEditorHandle } from '../../documentFiles/office/officeEditorHandle'
import type { GlxImportSource } from '../../../shared/workbench/glxDesktop'
import type { WorkspaceCellTarget, WorkspaceObjectTarget, WorkspaceWordTarget } from '../../../shared/workbench/workspaceLinks'

export type GlxDestination = WorkspaceObjectTarget | WorkspaceCellTarget
type OfficeDestination = { id: string } | WorkspaceCellTarget | WorkspaceWordTarget

// Desktop Ctrl+S and window-captured Ctrl+Shift+S / Ctrl+W bypass
// a dialog's own key handler. Native modals and the delivery form own
// shortcuts even during a focus change. Cached panels must have focus.
function documentShortcutsBlocked() {
  return !!document.activeElement?.closest('[aria-modal=true]:not([hidden])') ||
    !!document.querySelector('dialog[open], .glx-delivery[aria-modal=true]:not([hidden])')
}

// Only tab lifecycle and the last committed view are shared between text and GLX.
export type LessonDocumentEditorHandle = Omit<SourceEditor, 'session'> & {
  openGlxSearch?(commands?: Array<{ label: string; run(query?: string): void }>): void
  openGlxOffline?(): void
  applyGlxLayout?(preset: 'standard' | 'content' | 'developer'): void
  insertGlx?(source: () => Promise<GlxImportSource | undefined>): Promise<void>
  glxOriginal?(): string | undefined
  glxSelection?(): { pageId: string; blockIds: string[] } | undefined
  glxProject?(): import('../../../core/v2/guolingProject').ProjectData | undefined
  glxSelectedPages?(): string[]
  glxPoint?(): { surfaceId: string; stateId?: string | null; revision: number; x: number; y: number; rendered: string } | undefined
  session: Pick<SourceEditor['session'], 'documentId' | 'committedDocument' | 'subscribe' | 'drain' | 'dispose'
    | 'suspendForClose' | 'resumeAfterCloseCancelled'> & { getSnapshot(): { dirty: boolean } }
}

export type LessonFileTab = {
  id: string
  glx?: boolean
  documentId?: string
  replyTitle?: string
  path: string
  name: string
  kind: 'document' | 'material' | 'media' | 'presentation' | 'word' | 'spreadsheet'
  mediaSnapshot?: MediaFileSnapshot
  pptxSnapshot?: PptxPreviewSnapshot
  docxSnapshot?: DocxPreviewSnapshot
  docxProgress?: string
  officeSnapshot?: OfficeDocumentSnapshot
  officePending?: boolean
  officeSaveAsPending?: boolean
  officeSaveAsFailure?: string
  officeStale?: boolean
  officeMessage?: string
  officeError?: string
  officeInputDirty?: boolean
  officeAutoSave?: boolean
  /** Each close request should refocus the prompt, even after a failed save. */
  officeClosePending?: number
  officeCloseLocked?: boolean
  officeWindowSuspended?: boolean
  dirty: boolean
  lesson: LessonWorkspace | null
}

export interface ActiveDocumentTarget {
  name: string
  getEditor(): LessonDocumentEditorHandle | null
  getContextualEditTarget(): ContextualEditTarget | null
}
export interface DocumentTabsController {
  setDocumentVisible(visible: boolean): void
  createMarkdown(name?: string): Promise<void>
  createText(name?: string): Promise<void>
  createHtml(name?: string): Promise<void>
  tabs: LessonFileTab[]
  activeTab: string
  /** Reads the existing navigation request identity without starting a navigation. */
  captureNavigationIdentity(): string
  cancelNavigation(): void
  setActiveTab(tab: string): void
  attachGlx(snapshot: DocumentSnapshot, foreground: boolean): void
  focusDocument(documentId: string, replyTitle?: string): Promise<void | boolean>
  openTab(tab: Omit<LessonFileTab, 'dirty' | 'id' | 'documentId'>): Promise<void>
  closeTab(tab: LessonFileTab): Promise<boolean>
  removeTab(path: string): void
  registerEditor(path: string, editor: LessonDocumentEditorHandle | null): void
  editorRef(path: string): (editor: LessonDocumentEditorHandle | null) => void
  mediaEditorRef(id: string): (editor: MediaFileEditorHandle | null) => void
  mediaFiles(request: MediaFilesRequest): Promise<MediaFileSnapshot>
  updateMediaSnapshot(id: string, snapshot: MediaFileSnapshot): void
  reloadPptx(id: string): Promise<PptxPreviewSnapshot>
  editPptx(id: string, edits: PptxObjectEdit[], chartText?: 'linked'): Promise<void>
  commitPptx(id: string, binding: FileArtifactBinding, bytes: Uint8Array): Promise<PptxPreviewSnapshot>
  officeEditorRef(id: string): (editor: OfficeEditorHandle | null) => void
  movePptxHistory(id: string, action: 'undo' | 'redo'): Promise<void>
  reloadDocx(id: string): Promise<DocxPreviewSnapshot | undefined>
  cancelDocxPreview(id: string): void
  reloadOffice(id: string): Promise<OfficeDocumentSnapshot>
  editOffice(id: string, binding: FileArtifactBinding, content: OfficeEditContent): Promise<OfficeDocumentSnapshot>
  moveOfficeHistory(id: string, action: 'undo' | 'redo'): Promise<OfficeDocumentSnapshot>
  updateDirty(path: string, dirty: boolean): void
  flushAll(): Promise<boolean>
  prepareOfficeFiles(paths: readonly string[]): Promise<boolean>
  captureOfficeForImport(id: string, options?: { background?: boolean }): Promise<LessonFileTab | null>
  revealGlx(path: string, target: GlxDestination): void
  glxTarget?: { tabId: string; target: GlxDestination; handled(): void }
  revealOfficeField(path: string, target: OfficeDestination): Promise<void>
  officeFieldTarget?: { tabId: string; handled(): void } & OfficeDestination
  saveOffice(id: string): Promise<boolean>
  saveOfficeAs(id: string): Promise<boolean>
  setOfficeAutoSave(id: string, enabled: boolean): void
  resolveOfficeClose(id: string, choice: 'save' | 'discard' | 'cancel'): Promise<boolean>
  saveActiveDocument(): Promise<'document' | 'none'>
  saveTab(id: string, asCopy?: boolean, onNeedsAttention?: () => void): Promise<boolean | undefined>
  drainAll(documentIds?: readonly string[]): Promise<boolean>
  captureMediaDrafts(source: string, kind: 'file' | 'directory'): MediaFileDraftInput[]
  preserveAll(mode?: 'save' | 'preserve', documentIds?: readonly string[], canFinalize?: () => boolean): Promise<boolean>
  hasDirtyInputs(documentIds?: readonly string[]): boolean
  suspendForClose(documentIds?: readonly string[], phase?: 'final' | 'office'): void
  resumeAfterCloseCancelled(documentIds?: readonly string[]): void
  closeAll(): Promise<boolean>
  disposeDocuments(): Promise<void>
  activeDocumentTarget(): ActiveDocumentTarget | undefined
  selectionChanged(path: string): void
  sendContextualCommand(path: string, instruction: string, target: ContextualEditTarget): void
}

// Queued React updates must not close over an editor handle and its document snapshots.
function linkTabDocument(id: string, documentId: string) {
  return (current: LessonFileTab[]) => current.map(tab => tab.id === id ? { ...tab, documentId } : tab)
}

/** Owns only transient document-tab state and document-session lifecycles. */
export function useDocumentTabsController({ documentPort, mediaFiles }: {
  documentPort: RecoverableDocumentFilePort
  mediaFiles?(request: MediaFilesRequest): Promise<MediaFileSnapshot>
}): DocumentTabsController {
  const [tabs, setTabs] = useState<LessonFileTab[]>([])
  const [activeTab, setActiveState] = useState('')
  const [glxTarget, setGlxTarget] = useState<DocumentTabsController['glxTarget']>()
  const [officeFieldTarget, setOfficeFieldTarget] = useState<DocumentTabsController['officeFieldTarget']>()
  // Switching to Studio or chat keeps live editors mounted, without giving hidden files keyboard commands.
  const documentVisible = useRef(true)
  const activeTabRef = useRef(activeTab)
  function setActive(id: string) {
    if (id !== activeTabRef.current) { setOfficeFieldTarget(undefined); setGlxTarget(undefined) }
    activeTabRef.current = id
    setActiveState(id)
  }
  function revealGlx(path: string, target: GlxDestination) {
    const tab = tabsRef.current.find(item => item.id === activeTabRef.current && item.glx && normalized(item.path) === normalized(path))
    if (!tab) return
    const request = { tabId: tab.id, target, handled() {
      setGlxTarget(previous => previous === request ? undefined : previous)
    } }
    setGlxTarget(request)
  }
  const navigation = useRef(0)
  function cancelNavigation() { ++navigation.current }
  function setActiveTab(id: string) {
    cancelNavigation()
    setActive(id)
  }
  const tabsRef = useRef(tabs); tabsRef.current = tabs
  const subscriptions = useRef(new Map<string, () => void>())
  const documents = useRef(new Map<string, LessonDocumentEditorHandle>())
  const editorRefs = useRef(new Map<string, (editor: LessonDocumentEditorHandle | null) => void>())
  const mediaEditors = useRef(new Map<string, MediaFileEditorHandle>())
  const mediaEditorRefs = useRef(new Map<string, (editor: MediaFileEditorHandle | null) => void>())
  const mediaFilesRef = useRef(mediaFiles); mediaFilesRef.current = mediaFiles
  const officeReadTokens = useRef(new Map<string, number>())
  const docxRequests = useRef(new Map<string, string>())
  const latestOfficeBindings = useRef(new Map<string, FileArtifactBinding>())
  const officeMutations = useRef(new Map<string, Promise<unknown>>())
  const officeEditors = useRef(new Map<string, OfficeEditorHandle>())
  const officeReads = useRef(new Map<string, Set<Promise<unknown>>>())
  const officeClosing = useRef(new Set<string>())
  const officeCloseAttempts = useRef(new Set<string>())
  const officeAutoSaveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const officeSaves = useRef(new Map<string, Promise<boolean>>())
  const officeAutoSaveSuspended = useRef(false)
  const officeEditorRefs = useRef(new Map<string, (editor: OfficeEditorHandle | null) => void>())
  function officeEditorRef(id: string) {
    let callback = officeEditorRefs.current.get(id)
    if (!callback) { callback = editor => { if (editor) officeEditors.current.set(id, editor); else officeEditors.current.delete(id) }; officeEditorRefs.current.set(id, callback) }
    return callback
  }
  const requestMediaFiles = async (request: MediaFilesRequest) => {
    const api = mediaFilesRef.current ?? window.desktopAPI?.mediaFiles
    if (!api) throw new Error('媒体文件服务尚未连接')
    return api(request)
  }
  const [, updateSelection] = useState(0)
  function selectionChanged(path: string) { if (path === activeTab) updateSelection(value => value + 1) }
  async function sendContextualCommand(path: string, instruction: string, target: ContextualEditTarget) {
    const editor = documents.current.get(path)
    const documentId = editor?.session.documentId
    if (!documentId) throw new Error('当前文档尚未就绪')
    const snapshot = await workbenchSelection.prepare(documentId)
    await workbenchSelection.request(captureMarkdownSelection(snapshot, target), instruction, true)
  }

  async function flushAll() {
    if (!await saveDirtyOfficeTabs()) return false
    // 保存期间的重渲染会删/增注册表键，按 await 前的快照遍历，一次调用只判一次。
    for (const [filename, editor] of [...documents.current]) {
      if (!(await editor.flush())) { setActiveTab(tabsRef.current.find(tab => tab.id === filename)?.id ?? filename); return false }
    }
    for (const [id, editor] of [...mediaEditors.current]) {
      if (!await editor.flush()) { setActiveTab(id); return false }
    }
    // 标签仍标记未保存、注册表里却没有活编辑器时 flush 无从执行：必须按未保存拒绝切换，
    // 否则该标签会被静默移除、当前稿丢失（V02 冲突用例 :62 的红点即此分支缺失）。
    const unregistered = tabsRef.current.find(tab => tab.dirty && (tab.kind === 'document' && !documents.current.has(tab.id) || tab.kind === 'media' && !mediaEditors.current.has(tab.id)))
    if (unregistered) { setActiveTab(unregistered.id); return false }
    return true
  }
  /** Menu actions keep the chosen tab's identity even when it is in the background. */
  async function saveTab(id: string, asCopy = false, onNeedsAttention?: () => void): Promise<boolean | undefined> {
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab || tab.kind === 'material') return
    if (isOfficeTab(tab)) return asCopy ? saveOfficeAs(id, onNeedsAttention) : saveOffice(id)
    const editor = tab.kind === 'media' ? mediaEditors.current.get(id) : documents.current.get(id)
    if (!editor) return
    return asCopy ? editor.saveAs(onNeedsAttention) : editor.flush()
  }
  // Ctrl+S preserves a pending Save As retry for this document only.
  // Explicit tab menu and lifecycle saves still use their own save choice.
  function savePrimary(tab: LessonFileTab) {
    if (tab.kind === 'document') return documents.current.get(tab.id)?.flush('shortcut')
    if (tab.kind === 'media') return mediaEditors.current.get(tab.id)?.flush('shortcut')
    return saveTab(tab.id, Boolean(tab.officeSaveAsFailure))
  }
  async function saveActiveDocument(): Promise<'document' | 'none'> {
    if (!documentVisible.current || documentShortcutsBlocked()) return 'none'
    const tab = tabsRef.current.find(item => item.id === activeTab)
    if (!tab) return 'none'
    if (tab.kind === 'material') return 'none'
    const saved = await savePrimary(tab)
    if (saved === undefined) throw new Error('当前文件尚未就绪，请稍后重试保存')
    if (!saved && isOfficeTab(tab)) throw new Error('当前 Office 修改尚未保存，请处理编辑区提示')
    return 'document'
  }
  async function disposeDocuments() {
    cancelNavigation()
    for (const id of docxRequests.current.keys()) cancelOfficeRead(id)
    officeReadTokens.current.clear(); latestOfficeBindings.current.clear()
    for (const tab of tabsRef.current) {
      clearOfficeAutoSave(tab.id)
      if (isOfficeTab(tab) && !await resolveOfficeClose(tab.id, 'save')) throw new Error('Office 文件尚未关闭。')
    }
    for (const editor of documents.current.values()) editor.session.dispose()
    documents.current.clear()
    mediaEditors.current.clear()
    for (const stop of subscriptions.current.values()) stop()
    subscriptions.current.clear()
    tabsRef.current = []; setTabs([])
    setActive('')
  }
  async function closeAll() {
    if (!(await flushAll())) return false
    await disposeDocuments()
    return true
  }
  async function preserveAll(mode: 'save' | 'preserve' = 'preserve', documentIds?: readonly string[], canFinalize?: () => boolean) {
    if (canFinalize?.() === false) return false
    if (!documentIds && !await (mode === 'save' ? saveDirtyOfficeTabs() : drainOfficeInputs())) return false
    // 同 flushAll：preserveDraft 期间的重渲染会删/增注册表键，必须按 await 前的快照遍历。
    for (const [filename, editor] of [...documents.current]) {
      if (documentIds && (!editor.session.documentId || !documentIds.includes(editor.session.documentId))) continue
      if (canFinalize?.() === false) return false
      const ready = await editor.preserveDraft(mode)
      if (canFinalize?.() === false) return false
      if (!ready) { setActiveTab(tabsRef.current.find(tab => tab.id === filename)?.id ?? filename); return false }
      // Once confirmed, this editor must stay settled while later files prepare.
      if (canFinalize) editor.session.suspendForClose()
    }
    for (const [id, editor] of documentIds ? [] : [...mediaEditors.current]) {
      if (canFinalize?.() === false) return false
      const ready = await (mode === 'save' ? editor.flush() : editor.preserveDraft())
      if (canFinalize?.() === false) return false
      if (!ready) { setActiveTab(id); return false }
      if (canFinalize && !editor.suspendForClose('finalize')) { setActiveTab(id); return false }
    }
    const unregistered = !documentIds && tabsRef.current.find(tab => tab.kind === 'media' && tab.dirty && !mediaEditors.current.has(tab.id))
    if (unregistered) { setActiveTab(unregistered.id); return false }
    return true
  }
  function hasDirtyInputs(documentIds?: readonly string[]): boolean {
    return tabsRef.current.some(tab => tab.dirty && (!documentIds || tab.documentId && documentIds.includes(tab.documentId)))
      || [...documents.current.values()].some(editor => editor.session.getSnapshot().dirty
        && (!documentIds || editor.session.documentId && documentIds.includes(editor.session.documentId)))
  }
  function suspendForClose(documentIds?: readonly string[], phase: 'final' | 'office' = 'final') {
    if (phase === 'final') {
      for (const editor of documents.current.values()) if (!documentIds || editor.session.documentId && documentIds.includes(editor.session.documentId)) editor.session.suspendForClose()
      if (!documentIds) for (const editor of mediaEditors.current.values()) editor.suspendForClose()
    }
    if (!documentIds && !officeAutoSaveSuspended.current) {
      officeAutoSaveSuspended.current = true
      for (const id of officeAutoSaveTimers.current.keys()) clearOfficeAutoSave(id)
      flushSync(() => { for (const tab of tabsRef.current) if (isOfficeTab(tab)) updateOfficeTab(tab.id, current => ({ ...current, officeWindowSuspended: true })) })
    }
  }
  function resumeAfterCloseCancelled(documentIds?: readonly string[]) {
    for (const editor of documents.current.values()) if (!documentIds || editor.session.documentId && documentIds.includes(editor.session.documentId)) editor.session.resumeAfterCloseCancelled()
    if (!documentIds) for (const editor of mediaEditors.current.values()) editor.resumeAfterCloseCancelled()
    if (!documentIds) {
      officeAutoSaveSuspended.current = false
      flushSync(() => { for (const tab of tabsRef.current) if (isOfficeTab(tab)) updateOfficeTab(tab.id, current => ({ ...current, officeWindowSuspended: false })) })
      for (const tab of tabsRef.current) scheduleOfficeAutoSave(tab.id)
    }
  }
  function attachSourceTab(snapshot: DocumentSnapshot | DocumentTabInfo, requested?: Partial<Pick<LessonFileTab, 'path' | 'name' | 'lesson' | 'replyTitle'>>) {
    const id = snapshot.documentId
    if (tabsRef.current.some(tab => tab.id === id)) return
    const path = snapshot.binding.kind === 'file' ? snapshot.binding.path : requested?.path ?? ''
    const name = snapshot.binding.kind === 'file' ? path.split(/[\\/]/).pop()! : requested?.name ?? snapshot.binding.suggestedName
    // The document host owns the source. Replace only its read-only preview, after opening succeeded.
    const preview = path && tabsRef.current.find(tab => isSvgPreview(tab) && normalized(tab.path) === normalized(path))
    const opened: LessonFileTab = { id, documentId: id, path, name, kind: 'document', dirty: snapshot.dirty,
      ...(!path && requested?.replyTitle && { replyTitle: requested.replyTitle }),
      ...(('model' in snapshot ? snapshot.model.resources.glx : snapshot.glx) && { glx: true }),
      lesson: requested?.lesson ?? (preview ? preview.lesson : null) }
    const attach = (current: LessonFileTab[]) => {
      if (current.some(tab => tab.id === id)) return current
      if (preview && current.some(tab => tab.id === preview.id)) return current.map(tab => tab.id === preview.id ? opened : tab)
      return [...current, opened]
    }
    if (preview) {
      mediaEditors.current.delete(preview.id)
      mediaEditorRefs.current.delete(preview.id)
      if (activeTabRef.current === preview.id) setActive(id)
    }
    tabsRef.current = attach(tabsRef.current)
    setTabs(attach)
  }
  async function openTab(tab: Omit<LessonFileTab, 'dirty' | 'id' | 'documentId'>) {
    const ticket = ++navigation.current
    const existing = tabsRef.current.find(item => tab.path && normalized(item.path) === normalized(tab.path))
    if (existing && !(tab.kind === 'document' && isSvgPreview(existing))) { setActiveTab(existing.id); return }
    if (tab.kind === 'presentation' || tab.kind === 'word' || tab.kind === 'spreadsheet') {
      const id = crypto.randomUUID()
      const opened: LessonFileTab = { ...tab, id, dirty: false, officePending: true, officeWindowSuspended: officeAutoSaveSuspended.current,
        officeMessage: tab.kind === 'word' ? '正在打开 Word 文稿…' : tab.kind === 'spreadsheet' ? '正在打开 Excel 工作簿…' : '正在载入演示文稿…' }
      tabsRef.current = [...tabsRef.current, opened]
      setTabs(current => current.some(item => item.id === id) ? current : [...current, opened])
      if (ticket === navigation.current) setActive(id)
      // Keep the tab and its retry/close controls visible during first-use setup.
      await readOfficeTab(id).catch(() => {})
      return
    }
    if (tab.kind === 'document') {
      const documents = documentPort.documents
      const snapshot = await (documents?.openForTab?.(tab.path) ?? documents?.open(tab.path))
      if (!snapshot) throw new Error('文档服务尚未连接')
      attachSourceTab(snapshot, tab)
      if (ticket === navigation.current) setActive(snapshot.documentId)
      return
    }
    const mediaSnapshot = tab.kind === 'media' ? await requestMediaFiles({ type: 'media-file.open-path', path: tab.path }) : undefined
    const filename = mediaSnapshot?.binding.path ?? tab.path
    const alreadyOpened = mediaSnapshot && tabsRef.current.find(item => normalized(item.path) === normalized(filename))
    if (alreadyOpened) { if (ticket === navigation.current) setActiveTab(alreadyOpened.id); return }
    const id = crypto.randomUUID()
    const opened = { ...tab, path: filename, id, mediaSnapshot, dirty: false }
    if (mediaSnapshot) tabsRef.current = [...tabsRef.current, opened]
    setTabs(current => current.some(item => item.id === id) ? current : [...current, opened])
    if (ticket === navigation.current) setActive(id)
  }
  async function createSource(name: string, format: 'markdown' | 'text' | 'html') {
    const api = documentPort.documents
    if (!api) throw new Error('文档服务尚未连接')
    const ticket = ++navigation.current
    const kind = format === 'html' ? 'text' : format
    const extension = format === 'markdown' ? '.md' : format === 'html' ? '.html' : '.txt'
    const hasExtension = format === 'html' ? /\.html?$/i.test(name) : name.toLowerCase().endsWith(extension)
    const title = hasExtension ? name : `${name || '未命名文档'}${extension}`
    const snapshot = await api.create({ kind, source: '', resources: { assets: {}, components: {} } }, title)
    setTabs(current => [...current, { id: snapshot.documentId, documentId: snapshot.documentId, path: '', name: title, kind: 'document', dirty: snapshot.dirty, lesson: null }])
    if (ticket === navigation.current) setActive(snapshot.documentId)
  }
  const createMarkdown = (name = '未命名 MD 文档') => createSource(name, 'markdown')
  const createText = (name = '未命名 TXT 文档') => createSource(name, 'text')
  const createHtml = (name = '未命名 HTML 网页') => createSource(name, 'html')
  function attachGlx(snapshot: DocumentSnapshot, foreground: boolean) {
    if (!snapshot.model.resources.glx) throw new Error('暂不支持旧版 .glx 文件，请打开 GLX v2 工程。')
    attachSourceTab(snapshot)
    if (foreground) setActive(snapshot.documentId)
  }
  async function focusDocument(documentId: string, replyTitle?: string) {
    const api = documentPort.documents
    if (!api) throw new Error('文档服务尚未连接')
    const ticket = ++navigation.current
    const snapshot = await api.read(documentId)
    if (ticket !== navigation.current) return false
    attachSourceTab(snapshot, { replyTitle })
    setActive(documentId)
    return true
  }
  async function closeTab(tab: LessonFileTab) {
    if (isOfficeTab(tab)) {
      if (officeAutoSaveSuspended.current) return false
      // A disk write can precede its clean snapshot. Wait for that save only,
      // then check for newer edits without reclaiming focus after navigation.
      const ticket = navigation.current, saving = officeSaves.current.get(tab.id)
      const saved = saving ? await saving : true
      if (officeAutoSaveSuspended.current) return false
      const current = tabsRef.current.find(item => item.id === tab.id)
      if (!current) return true
      if (current.dirty || officeMutations.current.has(tab.id)) {
        clearOfficeAutoSave(tab.id)
        updateOfficeTab(tab.id, item => ({ ...item, officeClosePending: (item.officeClosePending ?? 0) + 1 }))
        if (ticket === navigation.current) setActiveTab(tab.id)
        return false
      }
      return saved && resolveOfficeClose(tab.id, 'save')
    }
    if (tab.kind === 'media') {
      const editor = mediaEditors.current.get(tab.id)
      if (!editor && tab.dirty) return false
      if (editor && !await editor.close()) { setActiveTab(tab.id); return false }
    } else {
      const editor = documents.current.get(tab.id)
      if (!editor && tab.kind === 'document') return false
      if (editor && !(await editor.close())) { setActiveTab(tab.id); return false }
    }
    removeTab(tab.id)
    return true
  }
  function removeTab(id: string) {
    clearOfficeAutoSave(id)
    cancelOfficeRead(id); latestOfficeBindings.current.delete(id)
    mediaEditors.current.delete(id); officeEditors.current.delete(id); officeEditorRefs.current.delete(id)
    editorRefs.current.delete(id); mediaEditorRefs.current.delete(id)
    documents.current.delete(id); subscriptions.current.get(id)?.(); subscriptions.current.delete(id)
    const index = tabsRef.current.findIndex(item => item.id === id)
    const remaining = tabsRef.current.filter(item => item.id !== id)
    tabsRef.current = remaining; setTabs(remaining)
    if (activeTabRef.current === id) setActiveTab((remaining[index] ?? remaining.at(-1))?.id ?? '')
  }
  function registerEditor(id: string, editor: LessonDocumentEditorHandle | null) {
    subscriptions.current.get(id)?.(); subscriptions.current.delete(id)
    if (!editor) { documents.current.delete(id); return }
    documents.current.set(id, editor)
    const follow = () => {
      if (documents.current.get(id) !== editor) return
      const documentId = editor.session.documentId
      if (!documentId || !tabsRef.current.some(tab => tab.id === id && tab.documentId !== documentId)) return
      const link = linkTabDocument(id, documentId)
      tabsRef.current = link(tabsRef.current)
      setTabs(link)
    }
    subscriptions.current.set(id, editor.session.subscribe(follow)); follow()
  }
  useEffect(() => documentPort.documents?.subscribe(event => {
    if (event.type === 'closed') return
    const snapshot = event.type === 'changed' ? event.head ?? event.snapshot : event.head
    const filename = snapshot.binding.kind === 'file' ? snapshot.binding.path : ''
    const name = snapshot.binding.kind === 'file' ? filename.split(/[\\/]/).pop() ?? filename : snapshot.binding.suggestedName
    const tab = tabsRef.current.find(item => item.documentId === snapshot.documentId || documents.current.get(item.id)?.session.documentId === snapshot.documentId)
    if (!tab || tab.path === filename && tab.name === name) return
    setTabs(current => current.map(item => item.id === tab.id ? { ...item, documentId: snapshot.documentId, path: filename, name, replyTitle: undefined } : item))
  }), [documentPort.documents])
  useEffect(() => window.desktopAPI?.onMediaArtifactBindingChanged?.(({ before, binding, officeDraftSave }) => {
    const matches = (current: MediaFileSnapshot['binding']) => normalized(current.path) === normalized(before.path)
      && current.fileVersion === before.fileVersion && current.bindingVersion === before.bindingVersion
    if (officeDraftSave) {
      // Disk publication changes the disk binding before save confirmation.
      // Only the tool's later acknowledgement identifies the exact saved draft.
      if (!matches(binding)) return
      for (const tab of tabsRef.current) {
        const latest = latestOfficeBindings.current.get(tab.id)
        if (!latest || !matches(latest)) continue
        if (tab.officeStale || officeReads.current.has(tab.id)) {
          // An earlier edit may still be loading a pre-save dirty snapshot.
          if (!officeMutations.current.has(tab.id)) void readOfficeTab(tab.id).catch(() => {})
        } else {
          const snapshot = tab.officeSnapshot ?? tab.pptxSnapshot
          if (snapshot?.draftDirty && matches(snapshot.binding)) publishOfficeSnapshot(tab.id, { ...snapshot, draftDirty: false })
        }
      }
      return
    }
    const rebound = new Set<string>()
    for (const [id, editor] of mediaEditors.current) if (matches(editor.binding())) { editor.rebind(binding); rebound.add(id) }
    const affected = tabsRef.current.filter(tab => (tab.kind === 'presentation' || tab.kind === 'word' || tab.kind === 'spreadsheet')
      && normalized(tab.path) === normalized(before.path))
    for (const tab of affected) latestOfficeBindings.current.set(tab.id, binding)
    const ids = new Set(affected.map(tab => tab.id)), contentChanged = before.fileVersion !== binding.fileVersion
    const relocate = (current: LessonFileTab[]) => current.map(tab => {
      if (tab.kind === 'media' && tab.mediaSnapshot && (rebound.has(tab.id) || matches(tab.mediaSnapshot.binding)))
        return { ...tab, path: binding.path, name: binding.path.split(/[\\/]/).pop() ?? tab.name, mediaSnapshot: { ...tab.mediaSnapshot, binding } }
      if (!ids.has(tab.id)) return tab
      // A changed file needs new bytes/inspection as one snapshot. Never attach
      // the new writer version to the old rendered or editable content.
      return { ...tab, path: binding.path, name: binding.path.split(/[\\/]/).pop() ?? tab.name,
        ...(contentChanged ? { officeStale: true } : {
          ...(tab.pptxSnapshot ? { pptxSnapshot: { ...tab.pptxSnapshot, binding } } : {}),
          ...(tab.docxSnapshot ? { docxSnapshot: { ...tab.docxSnapshot, binding } } : {}),
          ...(tab.officeSnapshot ? { officeSnapshot: { ...tab.officeSnapshot, binding } } : {}),
        }) }
    })
    tabsRef.current = relocate(tabsRef.current)
    setTabs(relocate)
    for (const tab of affected) if (contentChanged && !officeMutations.current.has(tab.id)) void readOfficeTab(tab.id).catch(() => {})
  }), [])
  useEffect(() => window.desktopAPI?.onDocxPreviewProgress?.(({ requestId, message }) => {
    const id = [...docxRequests.current].find(([, current]) => current === requestId)?.[0]
    if (id) updateOfficeTab(id, tab => ({ ...tab, docxProgress: message }))
  }), [])
  useEffect(() => () => {
    cancelNavigation()
    for (const id of docxRequests.current.keys()) cancelOfficeRead(id)
    for (const stop of subscriptions.current.values()) stop()
    for (const id of officeAutoSaveTimers.current.keys()) clearOfficeAutoSave(id)
  }, [])
  /**
   * 每个 path 一个身份稳定的 ref 回调。内联 `ref={editor => registerEditor(tab.path, editor)}` 每次
   * 重渲染都是新函数，React 会先用 null 调旧回调（delete）再用实例调新回调（set）——同键被删后重新插入，
   * 在 Map 的键序里移到末尾，正在 await 中遍历它的循环就会反复回访同一条目（V02 冲突用例的不收敛根因）。
   * flushAll/preserveAll 的快照遍历是止血，这里消除抖动本身。
   */
  function editorRef(path: string) {
    let callback = editorRefs.current.get(path)
    if (!callback) {
      callback = (editor: LessonDocumentEditorHandle | null) => registerEditor(path, editor)
      editorRefs.current.set(path, callback)
    }
    return callback
  }
  function mediaEditorRef(id: string) {
    let callback = mediaEditorRefs.current.get(id)
    if (!callback) {
      callback = editor => { if (editor) mediaEditors.current.set(id, editor); else mediaEditors.current.delete(id) }
      mediaEditorRefs.current.set(id, callback)
    }
    return callback
  }
  function updateMediaSnapshot(id: string, snapshot: MediaFileSnapshot) {
    updateOfficeTab(id, tab => ({ ...tab, mediaSnapshot: snapshot, path: snapshot.binding.path,
      name: snapshot.binding.path.split(/[\\/]/).pop() ?? tab.name, dirty: false }))
  }
  function updateOfficeTab(id: string, change: (tab: LessonFileTab) => LessonFileTab) {
    const update = (current: LessonFileTab[]) => {
      const next = current.map(tab => tab.id === id ? change(tab) : tab)
      return next.some((tab, index) => tab !== current[index]) ? next : current
    }
    tabsRef.current = update(tabsRef.current); setTabs(update)
  }
  function cancelOfficeRead(id: string) {
    officeReadTokens.current.set(id, (officeReadTokens.current.get(id) ?? 0) + 1)
    cancelDocxPreview(id)
  }
  function cancelDocxPreview(id: string) {
    const requestId = docxRequests.current.get(id)
    if (!requestId) return
    docxRequests.current.delete(id)
    updateOfficeTab(id, tab => ({ ...tab, docxProgress: undefined }))
    void window.desktopAPI?.cancelDocxPreview?.({ requestId }).catch(() => {})
  }
  function publishOfficeSnapshot(id: string, snapshot: PptxPreviewSnapshot | DocxPreviewSnapshot | OfficeDocumentSnapshot, previousPath?: string) {
    const tab = tabsRef.current.find(item => item.id === id), latest = latestOfficeBindings.current.get(id)
    if (!tab || normalized(tab.path) !== normalized(previousPath ?? snapshot.binding.path)
      || latest && latest.bindingVersion > snapshot.binding.bindingVersion) throw new Error('文件标签或版本已改变，请重新载入当前原件')
    latestOfficeBindings.current.set(id, snapshot.binding)
    officeFocus.updateBinding(snapshot.binding.path, snapshot.binding)
    updateOfficeTab(id, current => ({ ...current,
      ...(previousPath === undefined ? {} : { docxSnapshot: undefined, officeSaveAsFailure: undefined }),
      ...('pdfBytes' in snapshot ? { docxSnapshot: snapshot } : snapshot.inspection?.format === 'docx' || snapshot.inspection?.format === 'xlsx'
        ? { officeSnapshot: snapshot as OfficeDocumentSnapshot } : { pptxSnapshot: snapshot as PptxPreviewSnapshot }),
      path: snapshot.binding.path, name: snapshot.binding.path.split(/[\\/]/).pop() ?? current.name,
      ...('pdfBytes' in snapshot ? {} : { dirty: Boolean(current.officeInputDirty || snapshot.draftDirty) }),
      officeStale: false, officeError: undefined,
    }))
    scheduleOfficeAutoSave(id)
  }
  function readOfficeTab(id: string): Promise<PptxPreviewSnapshot | OfficeDocumentSnapshot> {
    if (officeClosing.current.has(id)) return Promise.reject(new Error('Office 文件标签正在关闭'))
    let pending = officeReads.current.get(id)
    if (!pending) { pending = new Set(); officeReads.current.set(id, pending) }
    const reads = pending
    const read = loadOfficeTab(id)
    reads.add(read)
    return read.finally(() => {
      reads.delete(read)
      if (!reads.size) officeReads.current.delete(id)
    })
  }
  async function loadOfficeTab(id: string): Promise<PptxPreviewSnapshot | OfficeDocumentSnapshot> {
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab || tab.kind !== 'presentation' && tab.kind !== 'word' && tab.kind !== 'spreadsheet') throw new Error('Office 文件标签已关闭')
    cancelOfficeRead(id)
    const ticket = officeReadTokens.current.get(id)!
    updateOfficeTab(id, current => ({ ...current, officePending: true, officeError: undefined,
      officeMessage: tab.kind === 'word' ? '正在打开 Word 文稿…' : tab.kind === 'spreadsheet' ? '正在打开 Excel 工作簿…' : '正在载入演示文稿…' }))
    try {
      const snapshot = tab.kind === 'presentation'
        ? await window.desktopAPI?.pptxPreview?.({ type: 'pptx-preview.open', path: tab.path, draft: true })
        : await window.desktopAPI?.officeDocument?.({ type: 'office-document.open', path: tab.path, draft: true })
      if (!snapshot) throw new Error('Office 原件服务尚未连接')
      if (officeReadTokens.current.get(id) !== ticket) throw new Error('此载入已被更新的请求取代')
      publishOfficeSnapshot(id, snapshot)
      return snapshot
    } catch (reason) {
      if (officeReadTokens.current.get(id) === ticket) updateOfficeTab(id, current => ({ ...current,
        officeError: `${current.pptxSnapshot || current.docxSnapshot || current.officeSnapshot ? '未能取得最新原件，当前仍显示上一次内容。' : ''}${reason instanceof Error ? reason.message : String(reason)}`,
      }))
      throw reason
    } finally {
      if (officeReadTokens.current.get(id) === ticket) {
        updateOfficeTab(id, current => ({ ...current, officePending: false, officeMessage: undefined }))
      }
    }
  }
  async function reloadPptx(id: string): Promise<PptxPreviewSnapshot> {
    if (tabsRef.current.find(tab => tab.id === id)?.kind !== 'presentation') throw new Error('演示文稿标签已关闭')
    return await readOfficeTab(id) as PptxPreviewSnapshot
  }
  async function reloadDocx(id: string): Promise<DocxPreviewSnapshot | undefined> {
    const tab = tabsRef.current.find(item => item.id === id)
    if (tab?.kind !== 'word') throw new Error('Word 文件标签已关闭')
    cancelDocxPreview(id)
    const requestId = crypto.randomUUID(); docxRequests.current.set(id, requestId)
    updateOfficeTab(id, current => ({ ...current, docxProgress: '正在准备 Word 版式预览…' }))
    try {
      const snapshot = await window.desktopAPI?.docxPreview?.({ type: 'docx-preview.open', path: tab.path, requestId })
      if (docxRequests.current.get(id) !== requestId) return
      if (!snapshot) throw new Error('分页对照服务尚未连接')
      updateOfficeTab(id, current => ({ ...current, docxSnapshot: snapshot }))
      return snapshot
    } catch (error) {
      if (docxRequests.current.get(id) === requestId) throw error
    } finally {
      if (docxRequests.current.get(id) === requestId) {
        docxRequests.current.delete(id)
        updateOfficeTab(id, current => ({ ...current, docxProgress: undefined }))
      }
    }
  }
  async function reloadOffice(id: string): Promise<OfficeDocumentSnapshot> {
    const tab = tabsRef.current.find(item => item.id === id)
    if (tab?.kind !== 'word' && tab?.kind !== 'spreadsheet') throw new Error('Office 编辑标签已关闭')
    return await readOfficeTab(id) as OfficeDocumentSnapshot
  }
  async function mutateOffice(id: string, request: Exclude<OfficeDocumentRequest, { type: 'office-document.open' | 'office-document.close' }>): Promise<OfficeDocumentSnapshot> {
    if (officeClosing.current.has(id)) throw new Error('Office 文件标签正在关闭')
    if (officeMutations.current.has(id)) throw new Error('上一项原件修改尚未完成')
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab?.officeSnapshot || tab.officePending || tab.officeStale || !window.desktopAPI?.officeDocument)
      throw new Error('请等待原件就绪；当前输入已保留')
    cancelOfficeRead(id)
    updateOfficeTab(id, current => ({ ...current, officePending: true, officeError: undefined, officeMessage: request.type === 'office-document.save' ? '正在保存原件…' : '正在更新草稿…' }))
    const work = Promise.resolve().then(async () => {
      try {
        const snapshot = await window.desktopAPI!.officeDocument!(request)
        if (!snapshot) throw new Error('未收到 Office 草稿快照。')
        publishOfficeSnapshot(id, snapshot); return snapshot
      } catch (reason) {
        updateOfficeTab(id, current => ({ ...current, officeError: reason instanceof Error ? reason.message : String(reason) }))
        throw reason
      } finally {
        officeMutations.current.delete(id)
        updateOfficeTab(id, current => ({ ...current, officePending: false, officeMessage: undefined }))
        if (tabsRef.current.find(current => current.id === id)?.officeStale) void readOfficeTab(id).catch(() => {})
      }
    })
    officeMutations.current.set(id, work)
    return work
  }
  async function editOffice(id: string, binding: FileArtifactBinding, content: OfficeEditContent) {
    return mutateOffice(id, { type: 'office-document.edit', binding, content })
  }
  async function moveOfficeHistory(id: string, action: 'undo' | 'redo') {
    if (!await drainOfficeInputs(id)) throw new Error('当前输入尚未保存')
    const binding = tabsRef.current.find(tab => tab.id === id)?.officeSnapshot?.binding
    if (!binding) throw new Error('Office 文件尚未就绪')
    return mutateOffice(id, { type: action === 'undo' ? 'office-document.undo' : 'office-document.redo', binding })
  }
  async function mutatePptx(id: string, request: Extract<PptxPreviewRequest, { type: 'pptx-preview.edit' | 'pptx-preview.commit' | 'pptx-preview.undo' | 'pptx-preview.redo' | 'pptx-preview.save' }>): Promise<PptxPreviewSnapshot> {
    if (officeClosing.current.has(id)) throw new Error('Office 文件标签正在关闭')
    if (officeMutations.current.has(id)) throw new Error('上一项原件修改尚未完成，请稍后重试')
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab?.pptxSnapshot || tab.officePending || tab.officeStale || !window.desktopAPI?.pptxPreview)
      throw new Error('请等原件最新版本载入后再修改；当前输入已保留')
    cancelOfficeRead(id)
    updateOfficeTab(id, current => ({ ...current, officePending: true, officeError: undefined, officeMessage: request.type === 'pptx-preview.save' ? '正在保存原件…' : '正在更新草稿…' }))
    // Install the pending owner before invoking IPC: its binding event can arrive
    // before the invoke response and must not launch a competing reload.
    const work = Promise.resolve().then(async () => {
      try { const snapshot = await window.desktopAPI!.pptxPreview!(request); publishOfficeSnapshot(id, snapshot); return snapshot }
      catch (reason) {
        updateOfficeTab(id, current => ({ ...current,
          officeError: reason instanceof Error ? reason.message : String(reason) }))
        throw reason
      } finally {
        officeMutations.current.delete(id)
        updateOfficeTab(id, current => ({ ...current, officePending: false, officeMessage: undefined }))
        if (tabsRef.current.find(current => current.id === id)?.officeStale) void readOfficeTab(id).catch(() => {})
      }
    })
    officeMutations.current.set(id, work)
    return work
  }
  async function editPptx(id: string, edits: PptxObjectEdit[], chartText?: 'linked') {
    const binding = tabsRef.current.find(tab => tab.id === id)?.pptxSnapshot?.binding
    if (!binding) throw new Error('演示文稿尚未就绪')
    await mutatePptx(id, { type: 'pptx-preview.edit', binding, content: { format: 'pptx', edits, chartText } })
  }
  async function commitPptx(id: string, binding: FileArtifactBinding, bytes: Uint8Array) {
    return mutatePptx(id, { type: 'pptx-preview.commit', binding, bytes: Uint8Array.from(bytes) })
  }
  async function movePptxHistory(id: string, action: 'undo' | 'redo') {
    const previous = officeMutations.current.get(id)
    if (previous) await previous
    const tab = tabsRef.current.find(item => item.id === id)
    if (tab?.officeInputDirty) throw new Error('当前输入尚未同步，请完成编辑后重试。')
    const binding = tab?.pptxSnapshot?.binding
    if (!binding) throw new Error('演示文稿尚未就绪')
    await mutatePptx(id, { type: action === 'undo' ? 'pptx-preview.undo' : 'pptx-preview.redo', binding })
  }
  function clearOfficeAutoSave(id: string) {
    const timer = officeAutoSaveTimers.current.get(id)
    if (timer) clearTimeout(timer)
    officeAutoSaveTimers.current.delete(id)
  }
  function scheduleOfficeAutoSave(id: string) {
    clearOfficeAutoSave(id)
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab?.officeAutoSave || !tab.dirty || tab.officeSaveAsFailure || tab.officeClosePending || officeAutoSaveSuspended.current) return
    officeAutoSaveTimers.current.set(id, setTimeout(() => {
      officeAutoSaveTimers.current.delete(id)
      void saveOffice(id, true)
    }, 800))
  }
  function setOfficeAutoSave(id: string, enabled: boolean) {
    updateOfficeTab(id, tab => ({ ...tab, officeAutoSave: enabled }))
    scheduleOfficeAutoSave(id)
  }
  async function saveOffice(id: string, automatic = false): Promise<boolean> {
    const existing = officeSaves.current.get(id)
    const capture = officeEditors.current.get(id)?.flushForSave
    if (existing && (!capture || tabsRef.current.find(tab => tab.id === id)?.officeSaveAsPending)) {
      const completed = await existing
      const tab = tabsRef.current.find(item => item.id === id)
      if (!tab || tab.officeError || (!completed && (!tab.dirty || tab.officeSaveAsFailure))) return false
      // A second save must drain even a currently clean-looking tab: history
      // may still be in progress before it publishes its new draft snapshot.
      if (officeSaves.current.get(id) === existing) officeSaves.current.delete(id)
      return saveOffice(id, automatic)
    }
    const publish = async () => {
      const mutation = officeMutations.current.get(id)
      if (mutation) try { await mutation } catch { return false }
      const tab = tabsRef.current.find(item => item.id === id)
      if (!tab || automatic && (!tab.officeAutoSave || tab.officeSaveAsFailure || tab.officeClosePending || officeAutoSaveSuspended.current)) return false
      try {
        if (tab.pptxSnapshot?.draftDirty) await mutatePptx(id, { type: 'pptx-preview.save', binding: tab.pptxSnapshot.binding })
        if (tab.officeSnapshot?.draftDirty) await mutateOffice(id, { type: 'office-document.save', binding: tab.officeSnapshot.binding })
        return true
      } catch { return false }
    }
    const saving = Promise.resolve().then(async () => {
      clearOfficeAutoSave(id)
      // A spreadsheet can keep receiving native input during calculation.
      // Capture each save at the keystroke, with the disk write in the same
      // sequence as Enter. Closing and other consumers still drain all input.
      const written = capture ? await capture(publish) : await drainOfficeInputs(id, automatic) && await publish()
      if (!written) return false
      const tab = tabsRef.current.find(item => item.id === id)
      if (tab && !tab.dirty && tab.officeSaveAsFailure) updateOfficeTab(id, current => ({ ...current, officeSaveAsFailure: undefined }))
      return !!tab && !tab.dirty
    })
    officeSaves.current.set(id, saving)
    try { return await saving }
    finally { if (officeSaves.current.get(id) === saving) officeSaves.current.delete(id) }
  }
  async function saveOfficeAs(id: string, onNeedsAttention?: () => void): Promise<boolean> {
    const saveAs = window.desktopAPI?.saveFileArtifactAs
    if (!saveAs || officeSaves.current.has(id)) return false
    const saving = Promise.resolve().then(async () => {
      clearOfficeAutoSave(id)
      if (!await drainOfficeInputs(id)) return false
      const tab = tabsRef.current.find(item => item.id === id)
      const binding = tab?.pptxSnapshot?.binding ?? tab?.officeSnapshot?.binding
      if (!tab || !binding || tab.officePending || tab.officeStale || officeClosing.current.has(id)) return false
      updateOfficeTab(id, current => ({ ...current, officePending: true, officeSaveAsPending: true, officeError: undefined, officeMessage: '正在另存…' }))
      try {
        const result = await saveAs({ kind: 'office', binding, openPaths: tabsRef.current.map(item => item.path).filter(Boolean) })
        if (!result || result.kind !== 'office') return false
        cancelOfficeRead(id)
        publishOfficeSnapshot(id, result.snapshot, tab.path)
        return true
      } catch (reason) {
        updateOfficeTab(id, current => ({ ...current, officeSaveAsFailure: reason instanceof Error ? reason.message : String(reason) }))
        onNeedsAttention?.()
        return false
      } finally {
        updateOfficeTab(id, current => ({ ...current, officePending: false, officeSaveAsPending: false, officeMessage: undefined }))
      }
    })
    officeSaves.current.set(id, saving)
    try { return await saving }
    finally {
      officeSaves.current.delete(id)
      scheduleOfficeAutoSave(id)
    }
  }
  async function saveDirtyOfficeTabs() {
    // A structural command can be in flight before its first dirty snapshot is
    // published. Drain every editor and mutation before choosing what to save.
    for (const pending of [...officeSaves.current.values()]) if (!await pending) return false
    if (!await drainOfficeInputs()) return false
    for (const tab of tabsRef.current.filter(item => isOfficeTab(item) && item.dirty)) {
      if (!await saveOffice(tab.id)) return false
    }
    return officeSaves.current.size === 0 && officeMutations.current.size === 0 && !tabsRef.current.some(tab => isOfficeTab(tab)
      && (tab.dirty || tab.officeInputDirty || tab.officePending))
  }
  async function resolveOfficeClose(id: string, choice: 'save' | 'discard' | 'cancel'): Promise<boolean> {
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab) return true
    if (officeAutoSaveSuspended.current) return false
    if (choice === 'cancel') {
      if (officeCloseAttempts.current.has(id)) return false
      updateOfficeTab(id, current => ({ ...current, officeClosePending: undefined }))
      scheduleOfficeAutoSave(id)
      return false
    }
    if (officeCloseAttempts.current.has(id)) return false
    officeCloseAttempts.current.add(id)
    flushSync(() => updateOfficeTab(id, current => ({ ...current, officeCloseLocked: true })))
    try {
      if (choice === 'save' && tab.dirty && !await saveOffice(id)) return false
      await officeSaves.current.get(id)
      await officeMutations.current.get(id)?.catch(() => undefined)
      officeClosing.current.add(id)
      cancelOfficeRead(id)
      // Cancellation suppresses stale renderer results. Wait for every open
      // already sent to Main before removing its working session.
      await Promise.allSettled([...(officeReads.current.get(id) ?? [])])
      const current = tabsRef.current.find(item => item.id === id)
      if (!current) return true
      await window.desktopAPI?.officeDocument?.({ type: 'office-document.close', path: current.path, discard: choice === 'discard' })
      removeTab(id)
      return true
    } catch (reason) {
      updateOfficeTab(id, current => ({ ...current, officePending: false, officeMessage: undefined,
        officeError: reason instanceof Error ? reason.message : String(reason) }))
      return false
    } finally {
      officeClosing.current.delete(id)
      officeCloseAttempts.current.delete(id)
      updateOfficeTab(id, current => ({ ...current, officeCloseLocked: false }))
    }
  }
  async function drainOfficeInputs(id?: string, background = false): Promise<boolean> {
    for (const [currentId, editor] of [...officeEditors.current]) if (!id || id === currentId) {
      if (!await editor.flush()) { if (!background) setActiveTab(currentId); return false }
    }
    for (const [currentId, pending] of [...officeMutations.current]) if (!id || id === currentId) {
      try { await pending } catch { if (!background) setActiveTab(currentId); return false }
    }
    const dirty = tabsRef.current.find(tab => isOfficeTab(tab) && tab.officeInputDirty && (!id || id === tab.id))
    if (!dirty) return true
    updateOfficeTab(dirty.id, tab => ({ ...tab, officeError: '请先应用或取消对象面板中的修改，再关闭或切换工作空间。' }))
    if (!background) setActiveTab(dirty.id)
    return false
  }
  async function prepareOfficeFiles(paths: readonly string[], background = false): Promise<boolean> {
    const selected = new Set(paths.map(normalized))
    // Freeze file identities before waiting: a later tab click must neither skip
    // a captured Office draft nor add the newly focused file to this submission.
    const ids = tabsRef.current.filter(tab => selected.has(normalized(tab.path))
      && (tab.kind === 'presentation' || tab.kind === 'word' || tab.kind === 'spreadsheet')).map(tab => tab.id)
    for (const id of ids) if (!await drainOfficeInputs(id, background)) return false
    // Earlier files remain editable while a later file is saving. Refuse this
    // submission if a captured draft changed again; do not silently send an
    // older disk version or loop while the user is still typing.
    for (const id of ids) {
      const tab = tabsRef.current.find(item => item.id === id)
      if (!tab) return false
      if (tab.officeInputDirty || tab.officePending || officeMutations.current.has(id)) {
        if (!background) setActiveTab(id)
        return false
      }
    }
    return true
  }
  async function captureOfficeForImport(id: string, { background = false } = {}): Promise<LessonFileTab | null> {
    const before = tabsRef.current.find(tab => tab.id === id)
    const ticket = navigation.current
    if (!before || (!background && activeTabRef.current !== id) || !await prepareOfficeFiles([before.path], background)) return null
    // Flush can replace the binding. Read it from the live owner, never a captured render.
    const tab = tabsRef.current.find(item => item.id === id)
    if (!tab || tab.path !== before.path || ticket !== navigation.current || (!background && activeTabRef.current !== id)
      || tab.officeClosePending || tab.officeCloseLocked || tab.officeWindowSuspended || tab.officeSaveAsPending) return null
    if (tab.officeStale) throw new Error('当前文件版本已改变，请重新读取再导入。')
    return tab
  }
  async function revealOfficeField(path: string, target: OfficeDestination) {
    const tab = tabsRef.current.find(item => item.id === activeTabRef.current && normalized(item.path) === normalized(path))
    if (!tab || !isOfficeTab(tab)) return
    const current = await captureOfficeForImport(tab.id)
    if (!current?.officeSnapshot && !current?.pptxSnapshot) return
    const request = { tabId: tab.id, ...target, handled() {
      setOfficeFieldTarget(previous => previous === request ? undefined : previous)
    } }
    setOfficeFieldTarget(request)
  }
  function updateDirty(path: string, dirty: boolean) {
    // A pending layout must not replace the editor after new input arrived.
    if (dirty) cancelDocxPreview(path)
    updateOfficeTab(path, tab => {
      const clearNotice = !dirty && tab.officeError === '请先应用或取消对象面板中的修改，再关闭或切换工作空间。'
      if (isOfficeTab(tab)) {
        const hasChanges = dirty || Boolean(tab.officeSnapshot?.draftDirty || tab.pptxSnapshot?.draftDirty)
        return tab.officeInputDirty === dirty && tab.dirty === hasChanges && !clearNotice ? tab
          : { ...tab, officeInputDirty: dirty, dirty: hasChanges, ...(clearNotice ? { officeError: undefined } : {}) }
      }
      return tab.dirty === dirty && !clearNotice ? tab : { ...tab, dirty, ...(clearNotice ? { officeError: undefined } : {}) }
    })
    scheduleOfficeAutoSave(path)
  }
  function activeDocumentTarget(): ActiveDocumentTarget | undefined {
    const tab = tabs.find(item => item.id === activeTab && item.kind === 'document')
    return tab ? {
      name: tab.name,
      getEditor: () => documents.current.get(tab.id) ?? null,
      getContextualEditTarget: () => documents.current.get(tab.id)?.getContextualEditTarget() ?? null,
    } : undefined
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!documentVisible.current || event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey)) return
      const tab = tabsRef.current.find(item => item.id === activeTab)
      if (!tab) return
      const key = event.key.toLowerCase()
      if (key !== 'w' && (key !== 's' || tab.kind === 'material')) return
      event.preventDefault()
      if (key === 's') event.stopPropagation()
      if (documentShortcutsBlocked()) return
      if (key === 'w') void closeTab(tab)
      else void (event.shiftKey ? saveTab(tab.id, true) : savePrimary(tab))
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [activeTab])
  const drainAll = async (documentIds?: readonly string[]) => {
    if (!documentIds && !await drainOfficeInputs()) return false
    for (const editor of [...documents.current.values()]) {
      if (documentIds && !documentIds.includes(editor.session.documentId ?? '')) continue
      if (!await editor.session.drain()) return false
    }
    if (!documentIds) for (const [id, editor] of [...mediaEditors.current]) {
      if (!await editor.drain()) { setActiveTab(id); return false }
    }
    return true
  }
  function captureMediaDrafts(source: string, kind: 'file' | 'directory'): MediaFileDraftInput[] {
    const parent = normalized(source).replace(/\/$/, '')
    const drafts: MediaFileDraftInput[] = []
    for (const tab of tabsRef.current) if (tab.kind === 'media') {
      const editor = mediaEditors.current.get(tab.id)
      const filename = normalized(editor?.binding().path ?? tab.path)
      if (kind === 'file' ? filename !== parent : filename !== parent && !filename.startsWith(`${parent}/`)) continue
      if (!editor) throw new Error('媒体编辑器尚未连接，当前稿已保留')
      drafts.push(editor.captureCopyDraft())
    }
    return drafts
  }
  return { tabs, activeTab, saveTab, revealGlx, glxTarget, revealOfficeField, officeFieldTarget, setDocumentVisible(visible) { documentVisible.current = visible }, captureNavigationIdentity: () => String(navigation.current), cancelNavigation, createMarkdown, createText, createHtml, setActiveTab, attachGlx, focusDocument, openTab, closeTab, removeTab, registerEditor, editorRef, mediaEditorRef, mediaFiles: requestMediaFiles, updateMediaSnapshot, reloadPptx, editPptx, commitPptx, officeEditorRef, movePptxHistory, reloadDocx, cancelDocxPreview, reloadOffice, editOffice, moveOfficeHistory, updateDirty, flushAll, prepareOfficeFiles, captureOfficeForImport, saveOffice, saveOfficeAs, setOfficeAutoSave, resolveOfficeClose, saveActiveDocument, drainAll, captureMediaDrafts, preserveAll, hasDirtyInputs, suspendForClose, resumeAfterCloseCancelled, closeAll, disposeDocuments, activeDocumentTarget, selectionChanged, sendContextualCommand }
}

function isOfficeTab(tab: LessonFileTab) {
  return tab.kind === 'presentation' || tab.kind === 'word' || tab.kind === 'spreadsheet'
}

function isSvgPreview(tab: LessonFileTab) {
  const content = tab.mediaSnapshot?.content
  return tab.kind === 'media' && !tab.dirty && content?.kind === 'image' && !content.editable && content.mimeType === 'image/svg+xml'
}
function normalized(value: string) { return value.replace(/\\/g, '/').toLowerCase() }
