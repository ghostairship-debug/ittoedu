import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { directPlacementCount } from '../../core/v2/glxSourceUsage'
import { ArrowLeft, ArrowRight, Check, Ellipsis, FilePlus2, FileUp, FolderSync, GitFork, History, ImagePlus, Link2, Paintbrush, PanelBottom, PanelRight, Play, Redo2, RotateCcw, Save, Search, Send, SquarePen, StepForward, Undo2 } from 'lucide-react'
import { FitRow } from '../ui/FitRow'
import { DismissibleError } from '../ui/DismissibleError'
import { VideoExportButton, VideoExportDialog } from '../ui/VideoExportDialog'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { applyDocumentModelUpdate } from '../../shared/workbench/documentModelUpdate'
import { documentSourceReplacement } from '../../shared/document/sourceMerge'
import { blockOnPage, blocksForPage, entryPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import type { DocumentSnapshot, DocumentSnapshotHead } from '../../shared/workbench/document'
import type { GlxDocumentScope, GlxImportSource } from '../../shared/workbench/glxDesktop'
import type { Visit } from '../../shared/workbench/glxJourney'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { editorShortcut } from '../../shared/editorShortcuts'
import { HTML_AUTHORING_DATA_ID, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer } from '../../shared/html/htmlAuthoringRecords'
import { isEditorNativeHistoryEvent } from '../editing/inputFocus'
import type { DocumentTabsController, LessonDocumentEditorHandle } from '../lessonWorkspace/controller/useDocumentTabsController'
import { documentSaveLabel, draftSaveFailure } from '../lessonWorkspace/view/WorkspaceDocumentStatus'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { GlxMaterialsDialog } from './GlxMaterialsDialog'
import { checkGlxCutDestination, useGlxClipboard, finishGlxCut, type GlxClipboardSource } from './useGlxClipboard'
import { GlxTransferDialog } from './GlxTransferDialog'
import { GlxExternal } from './GlxExternal'
import { useGlxPresenter } from './GlxPresenter'
import { GlxDeliveryDialog } from './GlxDeliveryDialog'
import { GlxInspector, pageLayers, type GlxInspectorHandle } from './GlxInspector'
import { useGlxInspectorLayout } from './useGlxInspectorLayout'
import { GlxImageEditor } from './GlxImageEditor'
import { GlxOfficeEditor } from './GlxOfficeEditor'
import { GlxBitmapEditor } from './GlxBitmapEditor'
import { GlxMediaClip } from './GlxMediaClip'
import { GlxPageRail } from './GlxPageRail'
import { locateInnerPage, locateRequestedPage } from './glxInnerPages'
import { GlxPageObjects } from './GlxPageObjects'
import { GlxSurface, type GlxSurfaceProps } from './GlxSurface'
import { useGlxTrial } from './useGlxTrial'
import { useGlxScene, pageScene, inScene } from './useGlxScene'
import { useGlxSharedSource, GlxSharedUsage, type GlxSourcePlacement } from './GlxSharedEdit'
import { GlxMediaShelf, GlxMediaSlot, isGlxMedia } from './GlxMediaShelf'
import { GlxFlowMap } from './GlxFlowMap'
import { canResumeBehavior, locateFlowTarget } from './glxFlowTarget'
import type { FlowEdge } from './glxFlowSource'
import { GlxReachability } from './GlxReachability'
import { GlxAiDocument } from './useGlxAiFocus'
import { publicReadings } from './GlxBindingsObservation'
import { bindingAtPoint } from './GlxBindingsHtml'
import { officePreviewPage } from './glxOfficeReading'
import { GlxBindingsDialog, useOfficeReadingPoint, type GlxBindingSeed } from './GlxBindingsDialog'
import { GlxSourceEditor } from './GlxSourceEditor'
import { GlxLiveFrame } from './GlxLiveFrame'
import { GlxBehaviorEditor, type GlxBehaviorHandle } from './GlxBehaviorEditor'
import { useGlxInline, type GlxInlineHit } from './useGlxInline'
import { useGlxRecentPage } from './useGlxRecentPage'
import { pageFromView, sessionKey, usePageSessions, type PageTurn, type PageVisit, type SharedPage } from './glxPageSessions'
import { glxInlinePoint, useGlxAiCard } from './useGlxAiCard'
import { useGlxImageDrop } from './useGlxImageDrop'
import { GlxSearch } from './GlxSearch'
import { HtmlChangesDialog } from '../documentFiles/html/HtmlChangesDialog'
import { hasHtmlChanges } from '../documentFiles/html/htmlOriginalChanges'
import { GlxDemonstration, type StyleExample } from './GlxDemonstration'
import { useWorkbenchSurface } from '../lessonWorkspace/view/WorkbenchSurface'
import { GlxPlacementBehavior, type BehaviorMode } from './GlxPlacementBehavior'
import { canClickPlacement } from '../../shared/workbench/glxPlacementAction'
import { GlxInsertMenu } from './GlxInsertMenu'
import './glxWorkspace.css'

type Props = { documentId: string; active: boolean; workspaceDirectory?: string; api: DocumentHostAPI
  prepareSource?(source: GlxImportSource): Promise<GlxImportSource | undefined>
  reveal?: DocumentTabsController['glxTarget']
  onDirtyChange(dirty: boolean): void
}
type Hit = Parameters<GlxSurfaceProps['onOpen']>[1]
type FindCommand = { label: string; run(query?: string): void }
type SourceChange = { path: string; before?: string; after: string }
type SourceRange = { from: number; to: number }
type Focus = { path: string; originPageId?: string; textSource?: boolean; sourceRange?: SourceRange; size?: { width: number; height: number }; point?: Hit; blockId?: string; liveHost?: HTMLDivElement; ownerPageId?: string }
type View = { snapshot: DocumentSnapshot; project: ProjectData }
type SaveTarget = { saveAs: boolean; project?: { locked: boolean } }
type Frame = GlxDocumentScope & { path: string; pageId: string; blockId?: string }
const explain = (error: unknown) => error instanceof Error ? error.message : String(error)
const scopeOf = ({ documentId, epoch, revision }: DocumentSnapshot): GlxDocumentScope => ({ documentId, epoch, baseRevision: revision })

function GlxMoreCommands({ children }: { children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={trigger} type="button" className="glx-more-trigger" popoverTarget={id}
      aria-label="更多操作" title="更多操作"><Ellipsis />更多</button>
    <div id={id} className="glx-more-commands" role="group" aria-label="更多操作" popover="auto"
      onClickCapture={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button:enabled')) return
        // Let the action itself take focus if it opens an editor or dialog.
        event.currentTarget.hidePopover()
        trigger.current?.focus({ preventScroll: true })
      }}>
      {children}
    </div>
  </>
}

function HtmlChangesButton({ source, undoDepth, path, disabled, onClick }: {
  source: string; undoDepth: number; path: string; disabled: boolean; onClick(): void
}) {
  const changed = useMemo(() => hasHtmlChanges(source, undoDepth), [source, undoDepth])
  return changed ? <button className="glx-tool-label" disabled={disabled} title={'查看本次修改，单独恢复文字或位置 · ' + path}
    onClick={onClick}><History />本次修改</button> : null
}

function usePreview({ documentId, epoch, baseRevision, pageId, blockId, path }: Frame, editing: boolean, enabled = true, project?: ProjectData) {
  const [preview, setPreview] = useState<{url?: string; revision?: number; project?: ProjectData; error?: string}>({})
  const [attempt, retry] = useState(0)
  const [requested, requestFull] = useState<number>()
  const current = project?.files[path], previous = preview.project?.files[path]
  // Let the mounted editor try the committed change first. Its receipt
  // makes compiling and registering another copy of the program unnecessary.
  // A new mount always starts with a URL for the current document.
  const local = editing && !!preview.url && typeof previous === 'string' && typeof current === 'string' &&
    current !== previous && baseRevision !== requested
  useEffect(() => {
    if (!enabled || local || project && preview.url && preview.revision === baseRevision && preview.project === project) return
    let cancelled = false
    const glx = window.desktopAPI!.glx!
    void glx({ type: 'preview', documentId, epoch, baseRevision, pageId, blockId, path, editing })
      .then(url => { if (!cancelled) setPreview({url, revision: baseRevision, project}) }, error => { if (!cancelled) setPreview(old => ({ ...old, error: explain(error) })) })
    return () => { cancelled = true }
  }, [documentId, epoch, baseRevision, pageId, blockId, path, editing, enabled, project, attempt, local])
  return { ...preview, requestFull, retry: () => {
    requestFull(baseRevision)
    setPreview(current => ({ ...current, error: undefined }))
    retry(value => value + 1)
  } }
}

function Original({ project, active, playing, livePage, shared, stateId, onError, savingInline, ...frame }: Frame & {
  stateId?: string | null
  shared?: SharedPage
  savingInline: boolean
  project: ProjectData; active: boolean; playing: boolean; livePage: boolean; onError(message: string): void
}) {
  const html = /\.html?$/i.test(frame.path)
  // Keep the URL paired with its original source. The running frame may accept
  // a committed edit before the replacement program is ready for a full load.
  // All views of the same program share one compiled URL and storage origin.
  // The live owner follows pageId independently of the compilation slot.
  const owner = useRef(frame.pageId)
  if (shared && !project.deck.pages.some(p => p.id === owner.current && p.path === frame.path &&
    p.view?.group === shared.view.group)) owner.current = frame.pageId
  const loaded = usePreview(shared ? { ...frame, pageId: owner.current } : frame, html, active && !savingInline, project)
  const source = loaded.project?.files[frame.path]
  if (!loaded.url) return loaded.error ? <div className="glx-preview-error" data-path={frame.path} data-block={frame.blockId}>
    <DismissibleError message={loaded.error} />
    <button type="button" onClick={loaded.retry}>重新载入预览</button>
  </div>
    : <div className="glx-preparing">正在载入原件…</div>
  if (!html || typeof source !== 'string') return <iframe className="glx-frame" title={frame.path} sandbox="allow-scripts" src={loaded.url} />
  const awaiting = loaded.revision !== frame.baseRevision
  const next = project.files[frame.path]
  const committed = awaiting && typeof next === 'string' && next !== source
    ? { revision: frame.baseRevision, project, source: next } : undefined
  return <div className="glx-live-host" data-path={frame.path} data-block={frame.blockId}
    data-saving-inline={savingInline || undefined}
    data-awaiting={awaiting && !committed || undefined}>
    <GlxLiveFrame url={loaded.url} revision={loaded.revision!} source={source} project={loaded.project!} stateId={stateId} shared={shared}
      committed={committed} requestFull={loaded.requestFull} active={active && (!awaiting || !!committed)} playing={playing}
      livePage={livePage} onError={onError} pageId={frame.pageId} blockId={frame.blockId} path={frame.path} />
    <DismissibleError className="glx-load-failure" message={loaded.error}>
      未能载入完整预览。<button type="button" onClick={loaded.retry}>重新载入预览</button>
    </DismissibleError>
  </div>
}

function Source({ frame, ...props }: ComponentProps<typeof GlxSourceEditor> & { frame: Frame }) {
  const { url, error } = usePreview(frame, true, !props.liveHost && /\.html?$/i.test(frame.path))
  return <GlxSourceEditor {...props} ownerPageId={frame.blockId ? undefined : frame.pageId} previewUrl={url} buildError={error} />
}

/** This tab only projects committed snapshots. The host owns History and pending saves. */
export const GlxWorkspace = forwardRef<LessonDocumentEditorHandle, Props>(function GlxWorkspace(
  { api, documentId, active, workspaceDirectory, prepareSource, reveal, onDirtyChange }, ref) {
  const glx = window.desktopAPI!.glx!
  const workbench = useWorkbenchSurface()
  const [view, show] = useState<View>()
  const [example, setExample] = useState<{ id?: string; style?: StyleExample }>()
  const [lastStyle, setLastStyle] = useState<StyleExample>()
  const latest = useRef<View | undefined>(undefined)
  const [error, setError] = useState('')
  const [saveFailure, setSaveFailure] = useState<SaveTarget & { message: string; attempt: number }>()
  const failedSaveAs = !!saveFailure?.saveAs
  const retryProject = saveFailure?.project
  const [choosingDestination, setChoosingDestination] = useState(false)
  const choosing = useRef(false)
  const chooseDestination = useCallback((active: boolean) => {
    // The host only starts reporting "saving" after the native picker returns.
    // An autosave may already be draining inputs when the picker opens.
    choosing.current = active
    setChoosingDestination(active)
  }, [])
  const saveFailed = useCallback((target: SaveTarget, cause: unknown) => {
    setSaveFailure(previous => ({ ...target, message: explain(cause), attempt: (previous?.attempt ?? 0) + 1 }))
  }, [])
  const [locked, setLocked] = useState(false)
  const [autosave, setAutosave] = useState(false)
  const [suspended, suspend] = useState(false)
  const [preview, setPreview] = useState(false)
  const [previewRun, setPreviewRun] = useState(0)
  const [paused, setPaused] = useState<Visit>()
  const [deepPlay, setDeepPlay] = useState(false)
  const [picked, setPicked] = useState<GlxInlineHit>()
  const [behaviorMode, setBehaviorMode] = useState<BehaviorMode>()
  const inputOwners = useRef(new Set<string>())
  const inspectorEditor = useRef<GlxInspectorHandle>(null)
  const behaviorEditor = useRef<GlxBehaviorHandle>(null)
  const inlineEditor = useRef<{flush(): Promise<boolean>} | null>(null)
  const [rail, setRail] = useState(true)
  const [innerView, updateInnerView] = useState(0)
  const [panelWidth, resizePanel] = useState(268)
  const [dialog, setDialog] = useState<'deliver' | 'retry-project' | 'offline' | 'video' | 'bindings' | 'materials' | 'external' | 'transfer' | GlxSourcePlacement>()
  const [initialTransfer, setInitialTransfer] = useState<GlxClipboardSource>()
  const flowEditor = useRef<{flush(): Promise<boolean>}>(null)
  const svgEditor = useRef<{flush(): Promise<boolean>}>(null)
  const [externalPath, setExternalPath] = useState<string>()
  const [insertPoint, setInsertPoint] = useState<{ x: number; y: number; clientX: number; clientY: number }>()
  const [materialPoint, setMaterialPoint] = useState<{ x: number; y: number }>()
  const [routeId, setRouteId] = useState<string>()
  const [stopIndex, setStopIndex] = useState(0)
  const [current, setPage] = useState('')
  const [visit, setVisit] = useState<PageVisit>()
  const [bindingSeed, setBindingSeed] = useState<GlxBindingSeed>()
  const [frameCamera, setFrameCamera] = useState<{id?: string}>()
  const [map, setMap] = useState<{ pageId: string; pages: string[]; edge?: string; routes?: boolean }>()
  const [openTrigger, setOpenTrigger] = useState<FlowEdge>()
  const [returnMap, setReturnMap] = useState<typeof map>()
  const [pageSelection, setSelectedPages] = useState<string[]>([])
  const railChoice = useRef<string[]>([])
  const [rename, setRename] = useState(false)
  const [search, setSearch] = useState<'search' | 'check'>()
  const [commands, setCommands] = useState<FindCommand[]>([])
  const viewportStore = useMemo(() => new Map(), [documentId, view?.snapshot.epoch])
  const [blockSelection, select] = useState<string[]>([])
  const [cameraId, camera] = useState<string>()
  const snapshot = view?.snapshot, project = view?.project
  const pages = project?.deck.pages
  const page = pages?.find(p => p.id === current) ?? (project && entryPage(project))
  const pageId = page?.id
  // Undo and external edits can remove pages without a rail click. Keep
  // the surviving selection in click order for delivery and references.
  const selectedPages = useMemo(() => {
    if (!pageSelection.length) return pageSelection
    if (!pageId || !pages || !pageSelection.includes(pageId)) return []
    const available = new Set(pages.map(p => p.id))
    return pageSelection.filter(id => available.has(id))
  }, [pageSelection, pageId, pages])
  const retainedNotice = useMemo(() => {
    if (!project || !page) return
    let count = 0
    for (const path of new Set([page.path, ...blocksForPage(project, page.id).map(block => block.path)])) {
      const html = project.files[path]
      if (typeof html !== 'string' || !/\.html?$/i.test(path) || !html.includes(HTML_AUTHORING_DATA_ID)) continue
      try { count += Object.keys(readHtmlAuthoringRecords(refreshHtmlAuthoringConsumer(html))).length }
      catch { /* The preview itself reports malformed input. */ }
    }
    if (count) return '本页有 ' + count + ' 处旧手改尚未写入正文，仍保留在原稿中。预览和读者网页仅显示已转写的内容。'
  }, [page, project])
  const { stateId, scene, showAllLayers, onAllLayers, visibleInScene } = useGlxScene(project, pageId, preview)
  const currentPage = useRef<Visit | undefined>(undefined)
  currentPage.current = pageId ? { pageId, stateId, cameraId } : undefined
  const layers = useMemo(() => project && pageId ? pageLayers(project, pageId, stateId, showAllLayers) : undefined,
    [project, pageId, stateId, showAllLayers])
  const ids = useMemo(() => blockSelection.filter(id => layers?.visibleIds.has(id)), [blockSelection, layers])
  const [focus, setFocus] = useState<Focus>()
  const officeOpen = !!focus && !focus.textSource && /\.(docx|xlsx|pptx)$/i.test(focus.path)
  const mediaOpen = !!(project && focus?.blockId && (isGlxImage(focus.path) || isGlxMedia(project, focus.path)))
  const officeChat = !!workbench && !workbench.chatClosed && (workbench.assistantDock === 'right' || workbench.expanded)
  const surface = useRef(workbench)
  surface.current = workbench
  useLayoutEffect(() => {
    if (!active || !(officeOpen || mediaOpen) || !surface.current) return
    const { expanded: wasExpanded, setEditorChat, setExpanded } = surface.current
    setEditorChat?.({ chatClosed: mediaOpen, assistantDock: 'right' })
    if (officeOpen) setExpanded(true)
    return () => {
      setEditorChat?.()
      if (officeOpen) setExpanded(wasExpanded)
    }
  }, [active, officeOpen, mediaOpen])
  const [imageId, setImageId] = useState<string>()
  const [editing, showEditing] = useState(false)
  const [savingInline, setSavingInline] = useState(false)
  const dirtyInput = useRef(false)
  const markInput = useCallback((owner: string, dirty: boolean) => {
    const owners = inputOwners.current
    if (dirty) owners.add(owner)
    else owners.delete(owner)
    dirtyInput.current = owners.size !== 0
    showEditing(dirtyInput.current)
  }, [])
  const setEditing = useCallback((value: boolean) => markInput('original', value), [markInput])
  const inspectorDirty = useCallback((value: boolean) => markInput('inspector', value), [markInput])
  const behaviorDirty = useCallback((value: boolean) => markInput('behavior', value), [markInput])
  const flowDirty = useCallback((value: boolean) => markInput('flow', value), [markInput])
  const svgDirty = useCallback((value: boolean) => markInput('svg', value), [markInput])
  const inlineDirty = useCallback((value: boolean) => markInput('inline', value), [markInput])
  const editor = useRef<{flush(): Promise<boolean>; openSource?(path: string, range?: SourceRange): boolean
    activePath?(): string; drafts?(): Record<string, string>}>(null)
  const root = useRef<HTMLDivElement>(null)
  const { compact, inspector, setInspector } = useGlxInspectorLayout(root, !!pageId)
  const listeners = useRef(new Set<() => void>())
  const pending = useRef(new Set<Promise<unknown>>())
  const dirtyCallback = useRef(onDirtyChange)
  dirtyCallback.current = onDirtyChange
  const report = useCallback((error: unknown) => setError(explain(error)), [])
  const navigationIssue = useRef<{ message: string } | undefined>(undefined)
  const reportNavigation = useCallback((message: string) => {
    navigationIssue.current = { message }
    setError(message)
  }, [])
  const pendingHistory = useRef(new Set<string>())
  const pendingMotion = useRef<{ hit: GlxInlineHit; changes: SourceChange[] } | undefined>(undefined)
  const receive = useCallback((snapshot: DocumentSnapshot, operationId?: string) => {
    const old = latest.current
    if (snapshot.documentId !== documentId || old && (old.snapshot.epoch !== snapshot.epoch ||
      (old.snapshot.sequence ?? old.snapshot.revision) > (snapshot.sequence ?? snapshot.revision))) return
    // Delivery can save the same open project from a different entry point.
    if (old?.snapshot.saving && !snapshot.saving && !snapshot.saveError) setSaveFailure(undefined)
    const project = old && snapshot.revision === old.snapshot.revision ? old.project : modelToProjectData(snapshot.model)
    latest.current = { snapshot, project }
    // A change event can arrive before the command reply. Move the selection
    // with the exact submitted edit so its timeline never briefly unmounts.
    const motion = pendingMotion.current
    if (motion && old && old.project !== project && motion.hit.revision === old.snapshot.revision &&
        motion.changes.every(change => project.files[change.path] === change.after)) {
      setPicked(value => value === motion.hit ? { ...value, revision: snapshot.revision } : value)
    } else if (operationId && pendingHistory.current.has(operationId) && old && old.project !== project) {
      setPicked(value => {
        if (!value || value.revision !== old.snapshot.revision) return value
        const before = old.project.files[value.path], after = project.files[value.path]
        if (typeof before !== 'string' || typeof after !== 'string' ||
          !canResumeBehavior(before, after, value.hit)) return undefined
        return { ...value, revision: snapshot.revision }
      })
    }
    // Editing a shared original for just this placement and undoing it both
    // rebind the placement. Never keep the inspector pointed at the other copy.
    if (old && old.project !== project) setFocus(current => {
      if (!current?.blockId || current.textSource) return current
      const before = old.project.canvas.blocks.find(item => item.id === current.blockId)
      if (before?.path !== current.path) return current
      const block = project.canvas.blocks.find(item => item.id === current.blockId)
      if (!block || block.path === current.path) return current
      if (/\.(pptx|docx|xlsx)$/i.test(current.path) && /\.(pptx|docx|xlsx)$/i.test(block.path) ||
          isGlxImage(current.path) && isGlxImage(block.path) || isGlxMedia(old.project, current.path) && isGlxMedia(project, block.path))
        return { ...current, path: block.path }
      return current
    })
    show(latest.current)
    for (const listener of listeners.current) listener()
  }, [documentId])
  const refresh = useCallback(async () => {
    const current = latest.current?.snapshot
    if (current && api.readHead) {
      const { kind, projectId: _projectId, ...head } = await api.readHead(documentId)
      if (head.epoch === current.epoch && head.revision === current.revision && kind === current.model.kind) {
        const snapshot = { ...head, model: current.model }
        receive(snapshot)
        return snapshot
      }
    }
    const snapshot = await api.read(documentId)
    receive(snapshot)
    return snapshot
  }, [api, documentId, receive])
  const track = useCallback(async <T,>(task: Promise<T>) => {
    pending.current.add(task)
    try { return await task } finally { pending.current.delete(task) }
  }, [])
  const drain = useCallback(async () => {
    try {
      if (flowEditor.current && !await flowEditor.current.flush()) return false
      if (svgEditor.current && !await svgEditor.current.flush()) return false
      if (inlineEditor.current && !await inlineEditor.current.flush()) return false
      if (behaviorEditor.current && !await behaviorEditor.current.flush()) return false
      if (inspectorEditor.current && !await inspectorEditor.current.flush()) return false
      if (editor.current && !await editor.current.flush()) return false
      await Promise.all([...pending.current])
      await refresh()
      // A fresh keystroke can arrive while the host reads back the applied draft.
      if (dirtyInput.current) {
        setError('准备期间又有新输入，已保留在原件编辑器中。请确认后重试。')
        return false
      }
      return true
    } catch (e) { report(e); return false }
  }, [refresh, report])
  const save = useCallback(async (saveAs = false, onNeedsAttention?: () => void) => {
    if (choosing.current) return false
    if (saveAs) chooseDestination(true)
    // Compilation competes with persistence in the main process. Defer only
    // the full preview. The live frame can apply confirmed edits meanwhile.
    const inline = !saveAs && inputOwners.current.has('inline')
    if (inline) setSavingInline(true)
    try {
      if (!await drain() || (!saveAs && choosing.current)) return false
      if (saveAs && retryProject) {
        onNeedsAttention?.()
        setDialog('retry-project')
        return false
      }
      const current = latest.current!.snapshot
      const result = !saveAs && current.binding.kind === 'file' && api.saveKnownRevision
        ? await api.saveKnownRevision(documentId, current.epoch, current.revision)
        : await api.saveWithDialog(documentId, saveAs)
      if (!result) return false
      receive('model' in result ? result : { ...result, model: current.model })
      setSaveFailure(undefined)
      return true
    } catch (e) {
      // A cancelled retry must keep the previous target and its unsaved state.
      // A new failure, even with the same message, gets a fresh close button.
      saveFailed({ saveAs }, e)
      if (saveAs) onNeedsAttention?.()
      return false
    } finally {
      if (saveAs) chooseDestination(false)
      if (inline) setSavingInline(false)
    }
  }, [api, documentId, drain, receive, chooseDestination, retryProject, saveFailed])
  const history = useCallback(async (type: 'undo' | 'redo', fromEditor = false) => {
    // Native Office already flushed before requesting history. A second
    // drain would wait on the same history operation.
    if (!fromEditor && !await drain()) return
    const { snapshot } = latest.current!
    const operationId = crypto.randomUUID()
    pendingHistory.current.add(operationId)
    try {
      const result = await track(api.dispatch({ ...scopeOf(snapshot), actor: 'human', operationId, mutation: {type} }))
      if ('code' in result) throw new Error(result.message)
      // The subscription may already have applied this history step or a later
      // edit. Only read the whole project if the committed model is still missing.
      const current = latest.current?.snapshot
      if (result.status === 'applied' && current?.epoch === snapshot.epoch && current.revision >= result.revision) return
      const updated = await api.read(documentId)
      receive(updated, updated.epoch === snapshot.epoch && updated.revision === result.revision ? operationId : undefined)
    } finally {
      pendingHistory.current.delete(operationId)
    }
  }, [api, documentId, track, drain, receive])
  const session = useMemo(() => ({
    documentId,
    get committedDocument() { return latest.current?.snapshot },
    getSnapshot: () => ({ dirty: !!latest.current?.snapshot.dirty || dirtyInput.current }),
    subscribe: (fn: () => void) => { listeners.current.add(fn); return () => { listeners.current.delete(fn) } },
    drain,
    suspendForClose: () => suspend(true),
    resumeAfterCloseCancelled: () => suspend(false),
    dispose: () => { listeners.current.clear() },
  }), [documentId, drain])
  const insertGlx = useCallback(async (prepare: () => Promise<GlxImportSource | undefined>) => {
    const before = latest.current
    if (!before || focus || map || preview || dialog || suspended || before.snapshot.humanEditingBlocked)
      throw new Error('请先返回可编辑的工程画布。')
    const pageId = before.project.deck.pages.find(p => p.id === current)?.id ?? entryPage(before.project).id
    if (!pageId) throw new Error('请先选择放入原件的页面。')
    const source = await prepare()
    if (!source || root.current?.dataset.active !== 'true') return
    const blocks = before.project.canvas.blocks
    const blockId = ids.length === 1 && blocks.some(b => b.id === ids[0] && blockOnPage(b, pageId)) ? ids[0] : undefined
    const result = await track(glx({ type: 'insert', ...scopeOf(before.snapshot), source, pageId,
      blockId }))
    if (!result) return
    receive(result)
    // Adding a WebVTT track edits the selected player in place.
    const added = latest.current!.project.canvas.blocks.filter(b => b.pageId === pageId && !blocks.some(prior => prior.id === b.id))
    if (added.length) select(added.map(b => b.id))
  }, [current, ids, focus, map, preview, dialog, suspended, glx, receive, track])
  const openGlxSearch = useCallback((options?: FindCommand[]) => {
    const open = () => {
      if (options) setCommands(options)
      setSearch('search')
    }
    if (pending.current.size || dirtyInput.current && !editor.current?.openSource) void drain().then(ok => { if (ok) open() })
    else open()
  }, [drain])
  useImperativeHandle(ref, () => ({
    openGlxSearch,
    openGlxOffline: () => setDialog('offline'),
    insertGlx,
    applyGlxLayout: (preset: 'standard' | 'content' | 'developer') => {
      setRail(preset === 'standard')
      setInspector(preset === 'standard')
    },
    glxProject: () => latest.current?.project,
    glxSelectedPages: () => !focus && !picked && !ids.length && selectedPages.length > 1 ? selectedPages : [],
    glxOriginal: () => focus && !focus.ownerPageId && typeof latest.current?.project.files[focus.path] === 'string'
      ? focus.path : undefined,
    glxPoint: () => !focus && picked && picked.revision === latest.current?.snapshot.revision
      ? glxInlinePoint(root.current, picked, latest.current.project) : undefined,
    glxSelection() {
      const data = latest.current?.project
      if (!data) return
      const pageId = focus ? focus.ownerPageId : data.deck.pages.find(p => p.id === current)?.id ?? entryPage(data).id
      if (!pageId || !data.deck.pages.some(p => p.id === pageId)) return
      const front = focus ?? (picked?.revision === latest.current?.snapshot.revision ? picked : undefined)
      const blockIds = (front ? front.blockId ? [front.blockId] : [] : ids)
        .filter(id => data.canvas.blocks.some(b => blockOnPage(b, pageId) && b.id === id))
      return { pageId, blockIds }
    },
    session, getContextualEditTarget: () => null, flush: action => save(action === 'shortcut' && failedSaveAs), saveAs: onNeedsAttention => save(true, onNeedsAttention),
    async close() {
      if (!await drain()) return false
      try { return await api.closeWithDialog(documentId) }
      catch (e) { report(e); return false }
    },
    preserveDraft: () => drain(), preserveAndClose: () => drain(),
  }), [openGlxSearch, insertGlx, session, save, failedSaveAs, api, drain, documentId, report, current, ids, selectedPages, focus, picked, setInspector])
  // The paused page keeps its live iframe while the author visits another page.
  // Restore the matching overlay, without replaying any authored interaction.
  const heldScene = useCallback((id: string) => !preview && paused?.pageId === id ? paused.stateId : undefined,
    [preview, paused])
  useEffect(() => () => visit?.finish?.(false), [visit])
  const onPage = useCallback((id: string, turn?: PageTurn) => {
    const from = currentPage.current?.pageId
    const pages = latest.current?.project.deck.pages
    const target = pages?.find(p => p.id === id)
    const source = turn?.relative && pages?.find(p => p.id === from)
    const relative = source?.view && target?.view && sessionKey(source) === sessionKey(target) &&
      target.view.index - source.view.index === turn?.relative ? turn.relative : undefined
    const issue = navigationIssue.current
    let done = turn?.finish
    const finish = (ok:boolean) => {
      if (ok && issue && navigationIssue.current === issue) {
        navigationIssue.current = undefined
        setError(error => error === issue.message ? '' : error)
      }
      const callback = done
      done = undefined
      callback?.(ok)
    }
    if (!target?.view) finish(true)
    setVisit({ id, from: currentPage.current, follow: turn?.follow, relative, finish })
    // The original editor temporarily owns the live canvas frame. An
    // in-document turn moves that ownership too, without moving the DOM.
    if (target?.view && turn?.follow) setFocus(open => {
      if (!open?.liveHost || open.blockId || open.ownerPageId !== from || open.path !== target.path) return open
      const owner = pages?.find(p => p.id === from)
      if (!owner || sessionKey(owner) !== sessionKey(target)) return open
      return { ...open, ownerPageId:id, size:{ width:target.width, height:target.height } }
    })
    setOpenTrigger(undefined); setFrameCamera(undefined); setMap(undefined)
    setBehaviorMode(undefined); setPicked(undefined); setPage(id); setSelectedPages([]); select([]); scene(heldScene(id)); camera(undefined)
  }, [scene, heldScene])
  useEffect(() => {
    if (!active || !reveal || suspended) return
    let live = true
    const locate = async () => {
      if (!await drain() || !live) return
      const { target } = reveal
      const { project, snapshot } = latest.current!
      const destination = 'cell' in target ? target.embedded : target
      if (!destination || destination.projectId !== project.manifest.projectId)
        throw new Error('工程已更换，请重新查看文件关联。')
      const block = project.canvas.blocks.find(item => 'instanceId' in destination
        ? item.id === destination.instanceId : item.path === destination.assetId)
      const page = project.deck.pages.find(item => block ? item.id === block.pageId
        : 'instanceId' in destination ? item.id === destination.instanceId : item.path === destination.assetId)
      let source: Focus | undefined
      if ('cell' in target && target.embedded) {
        const path = target.embedded.assetId
        const data = await glx({ type: 'office', ...scopeOf(snapshot), action: 'office.inspect', input: { path } })
        if (!live) return
        if (data.binding.fileVersion !== target.version || data.inspection?.format !== 'xlsx')
          throw new Error('工作簿已变化，请重新查看文件关联。')
        const index = data.inspection.sheets.findIndex(sheet => !sheet.state && sheet.name === target.sheet)
        if (index < 0) throw new Error('当前工作簿中找不到可见的来源工作表。')
        source = { path, blockId: block?.id, ownerPageId: page?.id, point: { x: 0, y: 0, page: index, sheet: target.sheet, cell: target.cell } }
      }
      if (!page && !source) throw new Error('当前稿中找不到原来的位置，请核对工程中的修改。')
      if (dirtyInput.current || latest.current?.snapshot.revision !== snapshot.revision)
        throw new Error('编辑内容已改变，请确认当前稿后重新定位。')
      setPreview(false)
      if (page) onPage(page.id)
      if (block) select([block.id])
      setEditing(false)
      setFocus(source)
    }
    void locate().catch(reason => { if (live) report(reason) }).finally(() => { if (live) reveal.handled() })
    return () => { live = false }
  }, [active, reveal, suspended, drain, glx, onPage, report])
  useEffect(() => {
    const owner = crypto.randomUUID()
    let attached = true
    const stop = api.subscribe(event => {
      if (event.type === 'closed') {
        const last = latest.current
        if (last?.snapshot.documentId === event.documentId && last.snapshot.epoch === event.epoch)
          checkGlxCutDestination(last.snapshot, last.project, true)
        return
      }
      const header = event.type === 'changed' ? event.snapshot : event.head
      if (header.documentId !== documentId) return
      const current = latest.current?.snapshot
      if (event.type === 'changed') receive(event.snapshot, event.operationId)
      else if (event.type === 'updated' && current && current.epoch === event.head.epoch &&
        current.revision === event.baseRevision && current.sequence === event.baseSequence) {
        const { kind: _kind, projectId: _projectId, ...facts } = event.head
        try { receive({ ...facts, model: applyDocumentModelUpdate(current.model, event.model) }, event.operationId) }
        catch { void refresh().catch(e => { if (attached) report(e) }) }
      }
      else if (event.type === 'state' && latest.current && latest.current.snapshot.epoch === event.head.epoch &&
        latest.current.snapshot.revision === event.head.revision) {
        const { kind: _kind, projectId: _projectId, ...facts } = event.head
        receive({ ...facts, model: latest.current.snapshot.model })
      } else void refresh().catch(e => { if (attached) report(e) })
    })
    const flush = async () => {
      if (!await drain()) throw new Error('请先处理正在编辑的原件。')
    }
    const unregister = workbenchSelection.register(documentId, async () => { await flush(); return latest.current!.snapshot }, flush)
    void api.setInputOwner?.(documentId, owner, true).catch(report)
    void refresh().catch(report)
    return () => {
      attached = false
      stop()
      unregister()
      void api.setInputOwner?.(documentId, owner, false).catch(() => {})
    }
  }, [api, documentId, receive, refresh, report, drain])
  const dirty = !!snapshot?.dirty || editing
  useEffect(() => { dirtyCallback.current(dirty) }, [dirty])
  useEffect(() => {
    if (!snapshot || !autosave || suspended || choosingDestination || !snapshot.dirty || snapshot.saving || snapshot.saveError
      || snapshot.binding.kind !== 'file' || editing || error || saveFailure) return
    const timer = setTimeout(() => { if (!dirtyInput.current) void save() }, 900)
    return () => clearTimeout(timer)
  }, [autosave, suspended, choosingDestination, snapshot, error, saveFailure, editing, save])
  const pausedPage = paused && pages?.find(p => p.id === paused.pageId)
  const recentId = useGlxRecentPage(pageId, preview, snapshot?.epoch)
  const keepPage = pausedPage && pausedPage.id !== pageId ? pausedPage : pages?.find(p => p.id === recentId && p.id !== pageId)
  const ask = useGlxAiCard({ documentId, project, snapshot, root, active: active && !suspended && !map && !preview && !focus && !dialog, onPage, select })
  const pauseRun = useCallback(() => {
    if (pageId) setPaused({ pageId, stateId, cameraId })
    setPreview(false)
  }, [pageId, stateId, cameraId])
  const imageBlock = active && !suspended && !map && !preview && !dialog && !focus && !snapshot?.humanEditingBlocked
    && imageId && ids.length === 1 && ids[0] === imageId
    ? project?.canvas.blocks.find(b => visibleInScene(b) && b.id === imageId && !!pageId && blockOnPage(b, pageId) && !b.locked && !b.hidden && isGlxImage(b.path)) : undefined
  useEffect(() => {
    if (imageId && !imageBlock) setImageId(undefined)
  }, [imageId, imageBlock])
  useEffect(() => {
    if (active && !suspended && pageId) workbenchSelection.glxFocusChanged()
  }, [active, suspended, documentId, snapshot?.epoch, snapshot?.revision, pageId, ids, selectedPages, focus, picked])
  const trial = useGlxTrial({ root, paused: !!paused && paused.pageId === pageId, active: active && !suspended && preview, revision: snapshot?.revision,
    project, pageId, stateId, cameraId, onPage, onPause: dialog || search || focus ? undefined : pauseRun,
    camera, scene, report:reportNavigation, setPreviewRun })
  const turnPage = useCallback((id: string, relative?: 1 | -1) => {
    if (trial.canVisit(id)) onPage(id, { relative })
  }, [onPage, trial.canVisit])
  useEffect(() => {
    if (!active || suspended) return
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || dialog || search || focus || !root.current) return
      if (event.key === 'Escape' && map) {
        if (inputOwners.current.has('flow')) void drain().then(ok => { if (ok) setMap(undefined) })
        else setMap(undefined)
        return
      }
      if (event.key === 'Escape' && preview) { pauseRun(); return }
      if (event.target instanceof Element && event.target !== document.body && !root.current.contains(event.target) &&
          !(imageBlock && event.target.closest('.image-edit-panel--floating'))) return
      const shortcut = editorShortcut(event)
      if (shortcut === 'undo' || shortcut === 'redo') {
        if (isEditorNativeHistoryEvent(event)) return
        event.preventDefault()
        if (latest.current?.snapshot.humanEditingBlocked) return
        void history(shortcut).catch(report)
      } else if (!event.ctrlKey && !event.metaKey && preview && pages && page && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        if (root.current.querySelector('.glx-presenter') ||
          event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable=false])')) return
        const next = pages[pages.indexOf(page) + (event.key === 'ArrowRight' ? 1 : -1)]
        if (next) turnPage(next.id, event.key === 'ArrowRight' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [active, suspended, dialog, search, preview, map, history, drain, focus, imageBlock, pages, page, turnPage, pauseRun, report])

  const presenter = useGlxPresenter({ project, root, preview, paused: !!paused, runKey: previewRun, pageId, cameraId, stateId, onPage, onTurn: turnPage, camera, scene,
    onRoute: setRouteId, onStop: setStopIndex, report, begin: run => afterInputs(() => {
      if (map) setReturnMap({ ...map, routes: true })
      setMap(undefined); setPaused(undefined); setFrameCamera(undefined); setPicked(undefined); setPreview(true)
      run()
    }) })

  const officePoint = useOfficeReadingPoint(ids, pageId, stateId, cameraId, snapshot?.revision)
  const sessions = usePageSessions(pages, page, keepPage, presenter.pages, snapshot?.epoch, previewRun)
  const sharedSource = useGlxSharedSource(project)
  // The subscription normally delivers the edit before the reply. If the
  // reply wins the race or an event is missed, refresh the authoritative model.
  const acceptEdit = async (result: DocumentSnapshotHead | DocumentSnapshot) => {
    if ('model' in result) return receive(result)
    const current = latest.current?.snapshot
    if (current?.epoch !== result.epoch || current.revision !== result.revision) await refresh()
    else if (current.sequence !== result.sequence) receive({ ...result, model: current.model })
  }
  const commitSource = async (path: string, source: string, expectedRevision: number, placement: GlxSourcePlacement) => {
    const edit = await sharedSource.choose(placement, path)
    const before = latest.current?.snapshot
    if (!before || before.humanEditingBlocked || before.revision !== expectedRevision) throw new Error('原稿已更新，请重新定位这一处。')
    const original = latest.current!.project.files[path]
    const change = typeof original === 'string' && documentSourceReplacement(original, source)
    const content = change ? { source: change.text, range: { from: change.from, to: change.to } } : { source }
    const result = await track(glx({ type: 'source', ...scopeOf(before), path, ...content, edit, headOnly: true as const }))
    await acceptEdit(result)
    setError('')
    const current = latest.current!.project
    const target = placement.blockId
      ? current.canvas.blocks.find(b => b.id === placement.blockId)
      : current.deck.pages.find(p => p.id === placement.pageId)
    return { revision: result.revision, entry: target?.path }
  }
  const inline = useGlxInline({
    sourcePath: focus?.textSource ? focus.path : undefined,
    active: active && !preview && !map && !focus && !suspended && !search && !dialog && !imageBlock, project, pageId,
    revision: snapshot?.revision, readOnly: snapshot?.humanEditingBlocked, onDirtyChange: inlineDirty,
    onBindings: seed => openBindings({ ...seed, pageId }),
    onLocateSource: (path, range, blockId) => onOpen(path, undefined, blockId ?? null, range),
    onCommit: async (path, source, revision, placement) => {
      const before = project?.files[path]
      const { entry } = await commitSource(path, source, revision, placement)
      if (entry !== placement.path) { setLastStyle(undefined); setPicked(undefined) }
      else if (typeof before === 'string' && pageId && before !== source && /style\s*=|<style\b/i.test(source))
        setLastStyle({ path, before, after: source, pageId, blockId: placement.blockId })
    },
    onAsk: item => ask(item.blockId ? [item.blockId] : [], item.hint || item.hit.text?.trim().slice(0, 90) || (item.hit.imageIndex !== undefined ? `${item.path} · 图片 ${item.hit.imageIndex + 1}` : item.path),
      root.current?.querySelector<HTMLElement>('.glx-inline-outline')?.getBoundingClientRect(), { picked: item, stateId }),
    onBehavior: (item, mode) => { setBehaviorMode(mode); setPicked({ ...item, hit: { ...item.hit } }); select(item.blockId ? [item.blockId] : []) },
    onSelectWhole: item => {
      setPicked(undefined)
      select(item.blockId ? [item.blockId] : [])
    },
    onError: setError, onHit: value => {
      setBehaviorMode(undefined)
      if (!inputOwners.current.has('behavior')) setPicked(value)
      else void behaviorEditor.current?.flush().then(ok => { if (ok) setPicked(value) })
    }, onOpen: (path, point) => onOpen(path, point),
  })
  inlineEditor.current = inline
  useEffect(() => {
    if (!openTrigger || !active || !project || !snapshot || !root.current || focus || preview || pageId !== openTrigger.from) return
    const edge = openTrigger, source = project.files[edge.path]
    if (typeof source !== 'string') return
    // Observe the new page after mounting. Never synthesize the user's click to find an element.
    return locateFlowTarget(root.current, edge, source, target => {
      setOpenTrigger(undefined)
      if (snapshot.revision !== latest.current?.snapshot.revision) return
      if (target) {
        setPicked({ path: edge.path, blockId: edge.blockId, hit: target, revision: snapshot.revision })
        setBehaviorMode('action')
      } else {
        const range = edge.start === undefined ? undefined : { from: edge.start, to: edge.start + 1 }
        onOpen(edge.path, undefined, edge.blockId ?? null, range, edge.from)
      }
    })
  }, [openTrigger, active, project, pageId, focus, preview, snapshot?.revision])
  const images = useGlxImageDrop({
    root, active: active && !preview && !map && !focus && !suspended && !dialog && !search && !inline.editing && !snapshot?.humanEditingBlocked,
    project, pageId, stateId, snapshot, directory: workspaceDirectory, track, receive, onError: setError,
    onSelect: value => { setPicked(undefined); select(value) },
  })
  const clipboard = useGlxClipboard({
    root, project, pageId, stateId, snapshot, selected: ids, track, receive,
    onSelect: value => { setPicked(undefined); select(value) }, onError: setError,
    active: active && !preview && !map && !focus && !suspended && !dialog && !search && !inline.editing &&
      !imageBlock && !snapshot?.humanEditingBlocked,
    onTransfer: source => afterInputs(() => { setInitialTransfer(source); setMaterialPoint(undefined); setDialog('transfer') }),
    onLocate: (id, ids) => locate(id, undefined, ids),
  })
  if (!view || !project || !page || !pageId || !pages || !snapshot || !layers)
    return error ? <div className="glx-loading">
      <DismissibleError message={error} />
      <button type="button" onClick={() => { setError(''); void refresh().catch(report) }}>重新读取工程</button>
    </div> : <div className="glx-loading" role="status">正在打开工程…</div>
  const scope = scopeOf(snapshot)
  const index = pages.indexOf(page)
  function sharedPage(item: ProjectData['deck']['pages'][number], visible: boolean): SharedPage | undefined {
    if (!item.view) return
    return {
      view: item.view, visit: visible ? visit : undefined,
      changed(index, relative) {
        if (!visible || currentPage.current?.pageId !== item.id) return
        const target = pageFromView(pages!, item, index, preview ? relative : undefined)
        if (target && target.id !== item.id) {
          const arrived = target.view?.index === index && sessionKey(target) === sessionKey(item)
          if (!trial.follow(target.id, arrived)) onPage(item.id)
        } else updateInnerView(n => n + 1)
      },
      refused(index) {
        if (!visible || currentPage.current?.pageId !== item.id) return
        const actual = index === undefined ? undefined : pageFromView(pages!, item, index)
        const origin = visit?.id === item.id ? visit.from : undefined
        const previous = pages!.find(p => p.id === origin?.pageId)
        const other = previous && sessionKey(previous) !== sessionKey(item)
        const fallback = other ? previous : actual ?? previous ?? pages!.find(p => sessionKey(p) === sessionKey(item) && p.view?.index === 0)
        if (fallback && fallback.id !== item.id) onPage(fallback.id, { follow: !other })
        // A refused visit never left the original step or camera. Restore the
        // trial's view without replaying the action that led to it.
        if (preview && origin && fallback?.id === origin.pageId) {
          scene(origin.stateId)
          camera(origin.cameraId)
        }
        reportNavigation('网页未进入“' + item.title + '”。请先在试运行中完成原网页要求的操作，再选择此页。')
      },
    }
  }
  const localBlocks = layers.blocks
  const editProject = async (operations: ProjectEditInput['operations'], baseRevision = scope.baseRevision) =>
    acceptEdit(await track(glx({ type: 'project', ...scope, baseRevision, operations, headOnly: true as const })))
  const writeSources = async (changes: SourceChange[], baseRevision: number, operations?: ProjectEditInput['operations']) => {
    if (!changes.length && operations?.length) return editProject(operations, baseRevision)
    receive(await track(glx({ type: 'sources', ...scope, baseRevision, changes, operations: operations?.length ? operations : undefined })))
  }
  const onEdit = async (operations: ProjectEditInput['operations'], changes?: SourceChange[]) => {
    if (changes?.length) return writeSources(changes, scope.baseRevision, operations)
    await editProject(operations)
  }
  async function insert(mode: 'insert' | 'new' | 'import' | 'whole') {
    if (mode === 'insert' && prepareSource) return insertGlx(async () => {
      const path = await glx({ type: 'pick-original', includeCaptions: true })
      return path ? prepareSource({ path }) : undefined
    })
    const result = await track(mode === 'insert' ? glx({ type: 'insert', ...scope, pageId: pageId!, blockId: ids.length === 1 ? ids[0] : undefined })
      : glx({ type: 'add-page', ...scope, pageId: pageId!, importFile: mode !== 'new', ...(mode === 'whole' && { keepTogether: true }) }))
    if (!result) return
    receive(result)
    const after = latest.current!.project
    const added = after.deck.pages.find(p => !pages!.some(prior => prior.id === p.id))
    if (added) {
      if (after.deck.pages.length > pages!.length + 1) setRail(true)
      onPage(added.id)
    }
    else {
      const placed = after.canvas.blocks.filter(b => !project!.canvas.blocks.some(prior => prior.id === b.id))
      if (placed.length) select(placed.map(b => b.id))
    }
  }
  const blocked = suspended || !!snapshot.humanEditingBlocked
  const onReaderNavigation = blocked || preview ? undefined : (navigation: 'linear' | 'authored') =>
    onEdit([{ op: 'page.update', pageId, patch: {}, navigation }])
  const afterInputs = (action: () => void) => {
    if (!dirtyInput.current && !pending.current.size && !inline.editing) { action(); return }
    void drain().then(ok => { if (ok) action() })
  }
  const openExternal = (path: string) => {
    const open = () => { setExternalPath(path); setDialog('external') }
    if (editor.current?.openSource) open()
    else afterInputs(open)
  }
  const openMaterials = (point?: { x: number; y: number }) => afterInputs(() => {
    setMaterialPoint(point && { x: point.x, y: point.y })
    setDialog('materials')
  })
  const openBindings = (seed?: GlxBindingSeed) => afterInputs(() => {
    setBindingSeed(seed)
    setDialog('bindings')
  })
  const onOpen = (path: string, point?: Hit, placementId: string | null | undefined = point ? point.blockId ?? null : undefined, sourceRange?: SourceRange, fromPage?: string) => afterInputs(() => {
    if (blocked) return
    const from = pages.find(p => p.id === fromPage) ?? page
    const matches = blocksForPage(project, from.id).filter(b => b.path === path)
    const candidates = matches.filter(b => ids.includes(b.id))
    const block = placementId !== undefined ? matches.find(b => b.id === placementId)
      : candidates.length === 1 ? candidates[0] : matches.length === 1 ? matches[0] : undefined
    if ((isGlxImage(path) || isGlxMedia(project, path)) && matches.length) {
      if (!block) { setError('请在画布上双击要编辑的原件。'); return }
      if (block.locked || block.hidden || preview) return
      setError('')
      select([block.id])
      if (isGlxMedia(project, path) || window.desktopAPI?.mediaFiles && project.files[path] instanceof Uint8Array && /\.(?:png|jpe?g|webp|avif)$/i.test(path))
        setFocus({ path, blockId: block.id, ownerPageId: from.id })
      else setImageId(block.id)
      return
    }
    if (typeof project.files[path] !== 'string' && !/\.(xlsx|docx|pptx)$/i.test(path)) {
      setError('此原件可在预览中查看或播放，也可以从交付中提取。')
      return
    }
    // File access can start from the page, an explicit placement, or an unplaced source.
    const owner = block || from.path === path ? from : project.deck.pages.find(p => p.path === path)
    const placements = !owner ? project.canvas.blocks.filter(b => b.path === path) : []
    const placement = block ?? (placements.length === 1 ? placements[0] : undefined)
    const ownerPageId = owner?.id ?? placement?.pageId
    const size = placement ? { width: placement.frame.w, height: placement.frame.h }
      : owner ? { width: owner.width, height: owner.height } : undefined
    const sameHost = focus?.path === path && focus.blockId === placement?.id && focus.ownerPageId === ownerPageId
    const liveHost = (sameHost && focus?.liveHost) || Array.from(root.current?.querySelectorAll<HTMLDivElement>('.glx-live-host') ?? [])
      .find(host => host.dataset.path === path && host.dataset.block === placement?.id &&
        host.closest<HTMLElement>('[data-page-id]')?.dataset.pageId === ownerPageId &&
        host.querySelector('iframe') && typeof host.moveBefore === 'function')
    if (point && !point.sheet && point.page === undefined && /\.(xlsx|pptx)$/i.test(path)) {
      const shown = Array.from(root.current?.querySelectorAll<HTMLIFrameElement>('iframe.glx-frame[data-office-page]') ?? [])
        .find(frame => frame.title === path && frame.closest<HTMLElement>('[data-block-id]')?.dataset.blockId === placement?.id &&
          frame.closest<HTMLElement>('[data-page-id]')?.dataset.pageId === ownerPageId)?.dataset.officePage
      const page = officePreviewPage(shown)
      if (page !== undefined) point = { ...point, page }
    }
    setFocus({path, originPageId: from.id, textSource: typeof project.files[path] === 'string', point, size, sourceRange, blockId: placement?.id, ownerPageId, liveHost})
  })
  const inspect = (input: unknown) => glx({ type: 'office', ...scope, action: 'office.inspect', input })
  const edit = async (input: unknown, expectedRevision: number) => {
    const data = await track(glx({ type: 'office', ...scope, baseRevision: expectedRevision, action: 'office.edit', input }))
    await refresh()
    const current = latest.current
    const bytes = current?.snapshot.revision === data.revision && current.project.files[data.binding.path]
    return bytes instanceof Uint8Array ? { ...data, bytes } : data
  }
  const onBindings = async (bindings: ProjectData['bindings'], change?: {path:string; before:string; after:string}) => {
    receive(await track(glx({ type: 'bindings', ...scope, bindings, change })))
  }
  const closeEditor = () => { setEditing(false); setFocus(undefined); setDeepPlay(false) }
  const locate = (pid: string, id?: string, batch?: string[]) => {
    if (focus) closeEditor()
    setPreview(false)
    onPage(pid)
    const targets = batch ?? (id ? [id] : [])
    const initial = pageScene(project, pid, heldScene(pid))
    if (blocksForPage(project, pid).some(b => targets.includes(b.id) && !inScene(initial, b))) onAllLayers(true)
    select(targets)
  }
  const routeProps = {
    routeId, onRoute: (id?: string) => { setRouteId(id); setStopIndex(0) }, stopIndex, onStop: setStopIndex,
    onPresentRoute: presenter.start,
    onLocateCamera: (id: string) => afterInputs(() => {
      const target = project.canvas.cameras.find(c => c.id === id)
      if (!target) return setError('镜头已移除，请重新选择。')
      if (map) setReturnMap({ ...map, routes: true })
      locate(target.pageId)
      camera(id)
    }),
  }
  const viewProps = { project, pageId, readOnly: blocked || preview, selected: ids,
    onSelect: (value: string[], point?: Hit) => {
      const choose = () => {
        setBehaviorMode(undefined); inline.clearSelection(); setPicked(undefined); setSelectedPages([])
        officePoint.record(value, point)
        select(value)
      }
      if (inputOwners.current.has('behavior')) afterInputs(choose)
      else choose()
    }, onEdit, onOpen, cameraId, stateId, showAllLayers, onError: setError }
  const startRun = (fresh = false) => afterInputs(() => {
    setFrameCamera(undefined)
    if (!pausedPage || fresh) trial.reset()
    if (fresh) {
      setVisit(undefined)
      scene(undefined)
      camera(undefined)
      setPreviewRun(run => run + 1)
    }
    else if (pausedPage && paused) {
      if (pausedPage.id !== page.id) onPage(pausedPage.id)
      scene(paused.stateId); camera(paused.cameraId)
    }
    setPaused(undefined)
    setPicked(undefined)
    setPreview(true)
  })
  const showMap = (source = pageId, edge?: string) => afterInputs(() => {
    setDialog(undefined)
    setImageId(undefined)
    setMap({ pageId: source, pages: [], edge })
    setReturnMap(undefined)
  })
  const locateRoute = (id: string, edge?: string, block?: string) => {
    if (edge || !block) return showMap(id, edge)
    afterInputs(() => { setDialog(undefined); locate(id, block) })
  }
  const tryFrom = (id: string) => afterInputs(() => {
    if (!pages.some(p => p.id === id)) return setError('请重新选择试运行起点。')
    setDialog(undefined)
    if (map) setReturnMap(map)
    presenter.end()
    onPage(id)
    trial.reset()
    setPaused(undefined)
    setPreview(true)
  })
  const hit = picked?.revision === snapshot.revision ? picked : undefined
  const placementId = hit ? hit.blockId : ids.length === 1 ? ids[0] : undefined
  const host = localBlocks.find(b => b.id === placementId) ?? page
  const original = project.files[host.path]
  const compared = typeof dialog === 'object' ? project.files[dialog.path] : undefined
  const baseHtml = project.files[page.path]
  const activeHolder = () => {
    const parent = root.current?.querySelector<HTMLElement>('.glx-page-session:not([hidden]) .glx-surface-page')
    return placementId && parent
      ? Array.from(parent.querySelectorAll<HTMLElement>('[data-block-id]')).find(element => element.dataset.blockId === placementId)
      : parent ?? undefined
  }
  const surfaceInput = {
    ...inline.surface,
    onOriginalPointer: (...args: Parameters<typeof inline.surface.onOriginalPointer>) => {
      if (!inputOwners.current.has('behavior')) return inline.surface.onOriginalPointer(...args)
      void behaviorEditor.current?.flush()
      return true
    },
    onOriginalDoubleClick: (...args: Parameters<typeof inline.surface.onOriginalDoubleClick>) =>
      inputOwners.current.has('behavior') || inline.surface.onOriginalDoubleClick(...args),
  }
  const showBehavior = !preview && !focus && !inline.editing && !dialog && typeof original === 'string' &&
    /\.html?$/i.test(host.path) && (!hit || hit.path === host.path)
  async function withMotionSelection<T>(changes: SourceChange[], write: () => Promise<T>) {
    if (!hit) return write()
    const motion = { hit, changes }
    pendingMotion.current = motion
    try { return await write() } finally {
      if (pendingMotion.current === motion) pendingMotion.current = undefined
    }
  }
  const editBehavior = async (source: string) => {
    const result = await withMotionSelection([{ path: host.path, after: source }], () =>
      commitSource(host.path, source, snapshot.revision, { pageId, blockId: placementId, path: host.path }))
    if (hit && result.entry !== hit.path) setPicked(value => value === hit
      ? result.entry ? { ...hit, path: result.entry, revision: result.revision } : undefined
      : value)
  }
  const connect = async (id: string, target: string, options?: { back?: boolean; disabled?: boolean; cameraId?: string }) => {
    await onEdit([{ op: 'outlet.set', pageId, blockId: placementId, id,
      target: target || options?.back ? { pageId: target || undefined, ...options } : null }])
    if (hit && latest.current) setPicked({ ...hit, revision: latest.current.snapshot.revision })
  }
  const held = pageScene(project, pageId, heldScene(pageId))
  const layerPreview = !showAllLayers && stateId && stateId !== held?.id
    ? project.canvas.states.find(item => item.pageId === pageId && item.id === stateId) : undefined
  const saveLabel = editing ? '正在编辑' : documentSaveLabel(snapshot)
  const saveBusy = snapshot.saving || choosingDestination
  const retryLabel = failedSaveAs ? '重试另存' : saveFailure || snapshot.saveError ? '重试保存' : undefined
  const find = workbench?.openSearch ?? (() => openGlxSearch())
  const next = pages[index + 1], previous = pages[index - 1]
  const file = focus && (focus.textSource && typeof project.files[focus.path] !== 'string' ? '' : project.files[focus.path])
  const deepBlock = focus?.blockId ? project.canvas.blocks.find(b => b.id === focus.blockId && b.path === focus.path) : undefined
  const pickMedia = async (blockId: string, kind: 'replace' | 'captions', ownerPage = pageId) => {
    if (!await drain()) return
    const result = await track(glx({ type: 'insert', ...scopeOf(latest.current!.snapshot), pageId: ownerPage, blockId,
      replaceMedia: kind === 'replace', pickCaptions: kind === 'captions' }))
    if (result) receive(result)
  }
  const originalControls = { onClose: closeEditor, onDirtyChange: setEditing, onSave: () => save(failedSaveAs),
    canUndo: snapshot.undoDepth > 0, canRedo: snapshot.redoDepth > 0,
    onUndo: () => history('undo', true), onRedo: () => history('redo', true) }
  const editCurrent = <button className="glx-current-page" title="编辑本页" disabled={blocked}
    onClick={() => onOpen(page.path, undefined, null)}><SquarePen />编辑本页</button>
  const pagesButton = !map && <button title="页面与章节" aria-pressed={rail} onClick={() => setRail(!rail)}>
    <PanelBottom />{compact && '页面与章节'}
  </button>
  const secondarySave = failedSaveAs ? snapshot.binding.kind === 'file' && <button disabled={saveBusy}
    title={'写回原件 · ' + snapshot.binding.path} onClick={() => void save()}>保存原件</button>
    : <button disabled={saveBusy} onClick={() => void save(true)}>另存为</button>
  const otherRuns = !map && <>
    {pausedPage && <button className="glx-run-option" title={pausedPage.id === page.id ? '重新运行' : '从本页试运行'}
      onClick={() => startRun(true)}><StepForward />{pausedPage.id === page.id ? '重新运行' : '从本页试运行'}</button>}
    {(page.id !== entryPage(project).id || pausedPage) && <button className="glx-run-option" title="从头试运行" aria-label="从头试运行"
      onClick={() => tryFrom(entryPage(project).id)}><RotateCcw />从头试运行</button>}
  </>
  const tools = !map && <>
    <button className="glx-condense" title="插图" disabled={blocked} onClick={() => afterInputs(images.choose)}><ImagePlus />插图</button>
    <button className="glx-condense" disabled={blocked} title="放入 Office、网页、图片、音视频或为选中媒体添加字幕" onClick={() => afterInputs(() => void insert('insert').catch(report))}><FileUp />插入原件</button>
    <button className="glx-condense" disabled={blocked} title="导入网页为新页，自动拆分独立页面。保留连续排版可选「插入 → 整份网页」" onClick={() => afterInputs(() => void insert('import').catch(report))}><FilePlus2 />导入网页</button>
    {!compact && editCurrent}
    <button className="glx-condense" title="数据联动" disabled={blocked} onClick={() => {
      if (!hit) return openBindings(officePoint.seed(project, placementId, activeHolder()))
      const seed = bindingAtPoint(project, hit.path, hit.hit)
      openBindings(seed && { ...seed, pageId, blockId: hit.blockId })
    }}><Link2 />数据联动</button>
    <button className="glx-tool-label" disabled={blocked} title="取出工程、对照修改和合回"
      onClick={() => openExternal(host.path)}><FolderSync />来源与外改</button>
    {api.readOriginalHtml && typeof original === 'string' && /\.html?$/i.test(host.path) &&
      <HtmlChangesButton source={original} undoDepth={snapshot.undoDepth} path={host.path} disabled={!!blocked}
        onClick={() => afterInputs(() => setDialog({ path: host.path, pageId, blockId: placementId }))} />}
    {lastStyle && lastStyle.pageId === pageId && project.files[lastStyle.path] === lastStyle.after &&
      <button className="glx-tool-label" title="示范样式"
        onClick={() => setExample({ style: lastStyle, id: lastStyle.blockId })}><Paintbrush />示范样式</button>}
  </>
  return <GlxAiDocument.Provider value={active && !suspended ? documentId : undefined}>
  <div className="glx-workspace" data-flow={!!map} ref={root} data-preview={preview} data-inspector={inspector} data-active={active} inert={suspended || undefined}
    data-compact={compact} data-document-id={snapshot.documentId} data-revision={snapshot.revision} data-active-page={pageId} data-page-index={index}
    data-state-id={stateId} data-original={!!focus && !snapshot.humanEditingBlocked}>
    {sharedSource.prompt}
    <header className="glx-actions">
      {focus ? <>
        <button onClick={() => afterInputs(closeEditor)}><ArrowLeft />画布</button>
        <span className="glx-crumb">{project.manifest.title}　/　<strong title={focus.path}>
          {focus.textSource && focus.ownerPageId === pageId && !focus.blockId && focus.path === page.path
            ? '第 ' + (index + 1) + ' 页 · ' + page.title : focus.path}
        </strong></span>
        {focus.textSource && <GlxSharedUsage project={project} path={focus.path} expanded />}
        <span className="glx-spacer" />
        {officeOpen && workbench && <>
          <button aria-pressed={officeChat} onClick={() => officeChat ? workbench.setChatClosed?.(true) : workbench.expand()}>
            <Send />果铃 AI
          </button>
          {workbench.setAssistantDock && <button title={workbench.assistantDock === 'right' ? '将对话移到底部' : '将对话移到右侧'}
            onClick={() => { workbench.setAssistantDock?.(workbench.assistantDock === 'right' ? 'bottom' : 'right'); workbench.expand() }}>
            {workbench.assistantDock === 'right' ? <PanelBottom /> : <PanelRight />}
          </button>}
        </>}
        <button onClick={find} title="查找与替换 · Ctrl+K"><Search />查找</button>
        <button disabled={saveBusy} title={(retryLabel ?? saveLabel) + ' · Ctrl+S'} onClick={() => void save(failedSaveAs)}><Save />{retryLabel ?? (editing ? '应用并保存' : snapshot.dirty ? '保存' : '已保存')}</button>
      </> : !preview ? <>
        {compact && !map && editCurrent}
        <FitRow outerClassName="glx-command-slot" className="glx-commands" minScale={0.85}>
          {!compact && pagesButton}
          <button title="撤销" disabled={blocked || !snapshot.undoDepth} onClick={() => void history('undo').catch(report)}><Undo2 /></button>
          <button title="重做" disabled={blocked || !snapshot.redoDepth} onClick={() => void history('redo').catch(report)}><Redo2 /></button>
          {map ? <span className="glx-crumb">{project.manifest.title}　/　<strong>编排</strong></span> : <>
          <span className="glx-divider" />
          <GlxInsertMenu point={insertPoint} onMaterials={openMaterials} disabled={blocked} page={page} project={project}
            selected={ids} onEditText={item => { viewProps.onSelect([]); inline.selectObject(item, true) }}
            onReveal={id => afterInputs(() => void onEdit([{ op: 'block.update', blockId: id, patch: { hidden: false } }])
              .then(() => viewProps.onSelect([id])).catch(report))}
            onBlankOffice={format => afterInputs(() => void insertGlx(async () => ({ blankOffice: format })).catch(report))}
            onWholePage={() => afterInputs(() => void insert('whole').catch(report))}
            onInsert={(path, source, block) => afterInputs(() => {
              const shown = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
              const operations: ProjectEditInput['operations'] = [{ op: 'block.place', block }]
              if (shown?.visibleBlockIds) operations.push({ op: 'state.update', stateId: shown.id, patch: { visibleBlockIds: [...shown.visibleBlockIds, block.id] } })
              void writeSources([{ path, after: source }], latest.current!.snapshot.revision, operations)
                .then(() => viewProps.onSelect([block.id])).catch(report)
            })} />
          {!compact && tools}
          </>}
        </FitRow>
        {compact && !map && <GlxMoreCommands>
          {pagesButton}
          {tools}
          {secondarySave}
          {otherRuns}
        </GlxMoreCommands>}
        <label className="glx-auto"><input type="checkbox" checked={autosave} disabled={snapshot.binding.kind !== 'file'}
          onChange={event => setAutosave(event.target.checked)} />自动保存</label>
        {!workbench?.openSearch && <button onClick={find} title="查找、替换与检查 · Ctrl+K" aria-label="查找与替换"><Search /></button>}
        <button disabled={saveBusy} title={(retryLabel ?? saveLabel) + ' · Ctrl+S'} onClick={() => void save(failedSaveAs)}><Save />{retryLabel ?? (saveLabel === '已保存' ? '已保存' : '保存')}</button>
        {(!compact || map) && secondarySave}
        {map ? <button onClick={() => tryFrom(map.pageId)}><Play />从此页试运行</button> : <>
          <button title={pausedPage ? '继续 · ' + pausedPage.title : '试运行'} onClick={() => startRun()}><Play />{pausedPage ? '继续运行' : '试运行'}</button>
          {!compact && otherRuns}
        </>}
        <VideoExportButton onClick={() => afterInputs(() => setDialog('video'))} />
        <button className="glx-primary" title="交付作品、提取原件与嵌入 Office 外链" onClick={() => afterInputs(() => void glx({ type: 'protection', ...scopeOf(latest.current!.snapshot) })
          .then(value => { setLocked(value); setDialog('deliver') }).catch(report))}><Send />交付</button>
        {!map && <button title="原件与镜头" aria-pressed={inspector}
          onClick={() => inspector ? afterInputs(() => setInspector(false)) : setInspector(true)}>
          {compact ? '属性' : <PanelRight />}
        </button>}
      </> : <>
        {presenter.remote}
        {presenter.controls ?? <><button className="glx-turn" title="上一页" aria-label="上一页" disabled={!previous} onClick={() => turnPage(previous.id,-1)}><ArrowLeft />上一页</button>
        <span className="glx-count" title={page.title}><span>{index + 1} / {pages.length}</span><span>{page.title}</span></span>
        <button className="glx-turn" title="下一页" aria-label="下一页" disabled={!next} onClick={() => turnPage(next.id,1)}>下一页<ArrowRight /></button>
        {page.nextPageId && <button onClick={() => turnPage(page.nextPageId!)}>固定跳转</button>}</>}
        <span className="glx-spacer" />
        {trial.feedback && <span className="glx-trial-feedback" role="status" title={trial.feedback}>{trial.feedback}</span>}
        {!presenter.controls && <button className="glx-replay" title="重新运行" aria-label="重新运行" onClick={() => startRun(true)}><Play />重新运行</button>}
        <button className="glx-primary" title="返回编辑（Esc）" onClick={pauseRun}><Check />返回编辑</button>
      </>}
    </header>
    {!error && !saveFailure && <DismissibleError className="glx-banner" message={retainedNotice} />}
    <DismissibleError className="glx-banner" message={error} onDismiss={() => setError('')} />
    {saveFailure && <DismissibleError key={saveFailure.attempt} className="glx-banner document-save-notice"
        message={draftSaveFailure(snapshot.saveError ?? saveFailure.message, failedSaveAs)} dismissLabel="关闭保存提示">
        <button type="button" className="document-save-notice__retry" disabled={saveBusy} onClick={() => void save(failedSaveAs)}>{retryLabel}</button>
        {!failedSaveAs && <button type="button" disabled={saveBusy} onClick={() => void save(true)}>另存为</button>}
        <details><summary>技术详情</summary>{saveFailure.message}</details>
      </DismissibleError>}
    <div className="glx-stage" inert={!!focus || !!map || undefined}
      style={{ '--glx-inspector-width': panelWidth + 'px' } as React.CSSProperties}>
      <div className="glx-canvas-stack">
      {!preview && <div className="glx-breadcrumb">
        <button className="glx-map-open" aria-label="编排树" title="查看和调整页面、触发与路线"
          onClick={() => returnMap ? afterInputs(() => { setMap(returnMap); setReturnMap(undefined) }) : showMap()}>
          <GitFork size={14} />{returnMap ? '回编排' : '编排树'}
        </button>
        <button disabled={blocked} title="修改工程显示标题" onClick={() => afterInputs(() => setRename(true))}>{project.manifest.title}</button>
        <span aria-hidden>›</span>
        <strong>{index + 1}　{page.title}</strong>
        {inline.selectionCount || ids.length ? <span className="glx-selection-context" title={hit?.path ?? host.path}>
          已选 {inline.selectionCount || ids.length} 项
          {hit && <> · {hit.hit.text?.trim().replace(/\s+/g, ' ').slice(0, 36) || hit.hit.path.at(-1)?.name}
            {hit.confirmedField && ' · ' + (hit.confirmedField.key ?? '原文')}</>}
        </span> : null}
        {(inline.editing || !!hit || ids.length === 1) && <GlxSharedUsage project={project} path={hit?.path ?? host.path} />}
        {layerPreview && <button type="button" title="这里只切换放置图层，原网页保留现场。点击返回原来的图层"
          onClick={() => afterInputs(() => {
            const target = project.canvas.cameras.find(c => c.id === cameraId)?.blockId
            if (target && !localBlocks.some(b => b.id === target && inScene(held, b))) camera(undefined)
            scene(held?.id); select([]); setPicked(undefined); inline.clearSelection()
          })}>
          仅查看「{layerPreview.name}」图层 · 返回{held?.name ?? '原画面'}
        </button>}
        {pausedPage?.id === page.id && trial.unmanaged && <span className="glx-trial-feedback" role="status"
          title="自定义程序可能仍在运行，使用 AI 选区可引用这一帧">部分程序仍可能运行</span>}
        <span className="glx-spacer" />
        {ids.length === 1 && !hit && isGlxImage(host.path) && <button disabled={blocked}
          onClick={() => afterInputs(() => setImageId(ids[0]))} title="换图、裁切与调整图框">图片外观</button>}
        {ids.length === 0 && !hit && <button onClick={() => ask([], page.title)} title="以本页打开独立 AI 浮卡">问本页</button>}
        <GlxReachability project={project} pageId={pageId} trail={trial.trail} onLocate={locateRoute} onTry={tryFrom} />
        <button title="检查原件与引用" onClick={() => afterInputs(() => setSearch('check'))}>检查文件</button>
      </div>}
      <div className="glx-sheet">
        <GlxMediaShelf key={JSON.stringify([scope.epoch, previewRun])} project={project}>
        {sessions.map(item => {
          const visible = item.id === pageId
          return <div key={sessionKey(item)} className="glx-page-session" hidden={!visible}>
            <GlxSurface {...viewProps} {...(visible ? surfaceInput : {})} pageId={item.id} preview={visible && preview}
              routeId={routeId} onCamera={camera} onContextInsert={setInsertPoint}
              onContextEdit={item => { viewProps.onSelect([]); inline.selectObject(item, !!item.hit.text) }}
              hiddenBlockIds={visible ? presenter.hiddenBlockIds : undefined} shownBlockIds={visible ? presenter.shownBlockIds : undefined}
              frameCamera={visible ? frameCamera : undefined} viewportStore={viewportStore} onAsk={values => ask(values)}
              onBehavior={(id, mode) => { inline.clearSelection(); setPicked(undefined); select([id]); setBehaviorMode(mode) }}
              selected={visible ? ids : []} cameraId={visible ? cameraId : paused?.cameraId} stateId={visible ? stateId : paused?.stateId}
              renderFile={(path, blockId, shown = true) => isGlxMedia(project, path)
                ? <GlxMediaSlot {...scope} path={path} pageId={item.id} blockId={blockId} project={project}
                    media={snapshot.model.resources.glx?.media[path]} owner={visible}
                    playing={visible && preview && shown && active && !suspended} onError={setError} />
                : <Original key={JSON.stringify([scope.epoch, previewRun, blockId ? item.id : sessionKey(item), blockId, path])}
                  {...scope} project={project} savingInline={savingInline} shared={!blockId ? sharedPage(item, visible) : undefined}
                  stateId={visible ? stateId : paused?.stateId}
                  pageId={item.id} path={path} blockId={blockId} active={active && !suspended && (visible || !!(focus?.liveHost && focus.ownerPageId === item.id))}
                  livePage={shown && (visible && preview || paused?.pageId === item.id) || presenter.isLive(item.id, blockId)}
                  playing={visible && preview && shown || !!(deepPlay && focus?.liveHost && focus.ownerPageId === item.id && focus.blockId === blockId)}
                  onError={setError} />} />
          </div>
        })}
        </GlxMediaShelf>
        {showBehavior && <div className="glx-behavior-host"><GlxBehaviorEditor ref={behaviorEditor} onDirtyChange={behaviorDirty} key={JSON.stringify([pageId, placementId, host.path])}
          motionFiles={{ path: host.path, files: project.files, revision: snapshot.revision, onWrite: (changes, revision) =>
            withMotionSelection(changes, () => writeSources(changes, revision)) }}
          getFrame={() => activeHolder()?.querySelector<HTMLIFrameElement>(':scope > .glx-surface-original iframe.glx-frame')}
          gestures={{ fromFlow: !!returnMap && behaviorMode === 'action', cameras: project.canvas.cameras, states: project.canvas.states,
            variables: project.deck.variables, onTry: () => tryFrom(pageId), onPick: inline.pickTarget,
            onRelocate: next => {
              if (hit && latest.current) setPicked({ ...hit, hit: next, revision: latest.current.snapshot.revision })
            },
            cells: publicReadings(project, host.path).flatMap(({ label, sheet, occurrence, cells }) =>
              cells.map(target => ({ target, sheet, occurrence, label: label + ' · ' + sheet + '!' + target }))) }}
          mode={behaviorMode} source={original} hit={hit?.hit} pages={pages} pageId={pageId} outlets={host.outlets} disabled={blocked}
          sharedCount={directPlacementCount(project, host.path)}
          onSource={editBehavior} onOutlet={connect} onCode={() => onOpen(host.path, undefined, placementId ?? null)} /></div>}
        {!preview && !focus && !imageBlock && !blocked && !hit && 'frame' in host && !host.locked && canClickPlacement(host.path) &&
          behaviorMode && <div className="glx-behavior-host">
            <GlxPlacementBehavior ref={behaviorEditor} onDirtyChange={behaviorDirty} pageId={pageId} key={host.id} project={project} block={host} mode={behaviorMode}
              onClose={() => setBehaviorMode(undefined)} getElement={activeHolder}
              commit={onClick => onEdit([{ op: 'block.update', blockId: host.id, patch: { onClick } }])} />
          </div>}
      </div>
      <div className="glx-pages-slot" hidden={!rail}>
        <GlxPageRail project={project} pageId={pageId} readOnly={blocked || preview}
          selectedPages={selectedPages} onSelectPages={value => { railChoice.current = value; setSelectedPages(value) }} onLocate={locate} onCamera={camera} onState={scene}
          onInnerPage={(target, done) => afterInputs(() => {
            const source = project.files[page.path]
            if (typeof source !== 'string' || latest.current?.project.files[page.path] !== source) {
              done?.(false)
              return setError('原稿已更新，请从当前页带重新定位。')
            }
            viewProps.onSelect([])
            locateInnerPage(root.current, source, target, setError, () => updateInnerView(n => n + 1), done)
          })}
          onPage={id => {
            if (!inline.editing && inputOwners.current.size === 1 && inputOwners.current.has('inspector')) onPage(id)
            else afterInputs(() => {
              onPage(id)
              if (railChoice.current.includes(id)) setSelectedPages(railChoice.current)
            })
          }} onEdit={async (operations, changes) => {
            if (operations.length || changes?.length !== 1 || changes[0].path !== page.path) return onEdit(operations, changes)
            if ((dirtyInput.current || pending.current.size || inline.editing) && !await drain()) return
            await commitSource(page.path, changes[0].after, scope.baseRevision, { pageId, path: page.path })
          }} onError={setError} onAdd={() => insert('new')} />
      </div>
      </div>
      <div className="glx-split" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="属性栏宽度"
        aria-valuenow={panelWidth} aria-valuemin={232} aria-valuemax={440}
        onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          const right = event.currentTarget.parentElement!.getBoundingClientRect().right
          resizePanel(Math.min(440, Math.max(232, Math.round(right - event.clientX))))
        }}
        onDoubleClick={() => resizePanel(268)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            resizePanel(Math.min(440, Math.max(232, panelWidth + (event.key === 'ArrowLeft' ? 12 : -12))))
        }} />
      <GlxInspector {...viewProps} {...routeProps} layers={layers} inlineSelectionCount={inline.selectionCount} onAllLayers={onAllLayers} ref={inspectorEditor} scope={active && !suspended && !preview && !map && !dialog && !focus && inspector ? scope : undefined} onMaterials={openMaterials}
        key={JSON.stringify([documentId, snapshot.epoch])} recovery={{ api, documentId, epoch: snapshot.epoch }}
        pageObjects={!preview && !focus && !map && /\.html?$/i.test(page.path) && typeof baseHtml === 'string' &&
          !/^(\s*<!doctype[^>]*>)?(\s*<meta[^>]*>)*\s*$/i.test(baseHtml) &&
          <GlxPageObjects key={page.id} root={root} pageId={page.id} path={page.path} revision={snapshot.revision} view={innerView}
            onPick={item => afterInputs(() => { viewProps.onSelect([]); inline.selectObject(item) })} />}
        onMediaPick={pickMedia}
        onFrameCamera={id => setFrameCamera({ id })}
        onImportBackground={async background => {
          if (!await drain()) return
          const result = await track(glx({ type: 'insert', ...scopeOf(latest.current!.snapshot), pageId, background }))
          if (result) receive(result)
        }} onDemonstrate={id => setExample({ id })} selectedPages={selectedPages} onDirtyChange={inspectorDirty}
        onLocate={locate} onCamera={camera} onState={scene} />
    </div>
    {map && <div className="glx-map-stage">
      <GlxFlowMap editorRef={flowEditor} onDirtyChange={flowDirty} {...routeProps} initialRouteView={map.routes} project={project} pageId={pages.some(p => p.id === map.pageId) ? map.pageId : pageId}
        selectedPages={map.pages} onSelectPages={pages => setMap(prev => prev && { ...prev, pages })}
        edgeId={map.edge} onEdge={edge => setMap(prev => prev && { ...prev, edge })}
        onPage={id => setMap(prev => prev && { ...prev, pageId: id })}
        onClose={() => afterInputs(() => setMap(undefined))} onOpenPage={(id, block) => afterInputs(() => locate(id, block))} onPlay={tryFrom}
        onOpenTrigger={edge => {
          setReturnMap(map)
          locate(edge.from, edge.blockId)
          if (edge.kind === 'block') setBehaviorMode('action')
          else setOpenTrigger(edge)
        }}
        onOpenSource={(path, pid, block) => {
          if (pid) locate(pid, block)
          else setMap(undefined)
          onOpen(path, undefined, block ?? null, undefined, pid)
        }}
        onEdit={onEdit} onError={setError} readOnly={blocked} trail={trial.trail} />
    </div>}
    {inline.overlay}
    {images.overlay}
    {clipboard}
    {typeof dialog === 'object' && <HtmlChangesDialog api={api} snapshot={snapshot} path={dialog.path}
      liveTarget={hit?.path === dialog.path && hit.blockId === dialog.blockId ? hit.hit.live : undefined}
      source={typeof compared === 'string' ? compared : ''} disabled={blocked || typeof compared !== 'string'}
      onClose={() => setDialog(undefined)}
      onLocate={address => onOpen(dialog.path, undefined, dialog.blockId ?? null, address, dialog.pageId)}
      onRestore={async source => {
        const result = await commitSource(dialog.path, source, snapshot.revision, dialog)
        if (result.entry !== dialog.path) setDialog(undefined)
      }} />}
    {example && <GlxDemonstration project={project} snapshot={snapshot} pageId={pageId} id={example.id}
      example={example.style} onClose={() => setExample(undefined)} />}
    {rename && <GlxRename name={project.manifest.title} onClose={() => setRename(false)}
      commit={projectTitle => onEdit([{ op: 'page.update', pageId, patch: {}, projectTitle }])} />}
    <GlxSearch key={'search:' + documentId + ':' + snapshot.epoch} open={!!search} initialMode={search ?? 'search'} project={project}
      pageId={focus?.ownerPageId ?? pageId} selectedPages={focus ? undefined : selectedPages}
      activeSource={search && focus?.textSource ? editor.current?.activePath?.() ?? focus.path : undefined}
      previewRoot={root}
      revision={snapshot.revision} pausedPageId={pausedPage?.id} readOnly={blocked || preview}
      undoHead={snapshot.undoHead} drafts={search ? editor.current?.drafts?.() : undefined} commands={commands} onClose={() => setSearch(undefined)} onEdit={writeSources}
      onLocate={item => {
        if (item.binding) { openBindings(item.binding); return }
        if (item.innerPage && item.pageId) {
          const { pageId: targetPage, path, innerPage } = item
          return afterInputs(() => {
            const source = project.files[path]
            if (typeof source !== 'string' || latest.current?.project.files[path] !== source) return setError('原稿已更新，请重新检索。')
            const owner = pages.find(p => p.id === targetPage && p.path === path)
            if (owner?.view && (!('heading' in innerPage || 'panel' in innerPage || 'disclosure' in innerPage)
              || 'reveal' in innerPage && innerPage.reveal)) {
              const target = pageFromView(pages, owner, innerPage.index)
              if (target) return locate(target.id)
            }
            locate(targetPage)
            locateRequestedPage(root.current, targetPage, path, source, innerPage, setError, () => updateInnerView(n => n + 1))
          })
        }
        const sourceRange = item.from !== undefined ? { from: item.from, to: item.to ?? item.from } : undefined
        if ((sourceRange || !item.pageId && !item.cell) && editor.current?.openSource?.(item.path, sourceRange)) return
        if (item.pageId && !sourceRange && !item.cell) locate(item.pageId, item.blockId)
        if (sourceRange || !item.pageId || item.cell) {
          if (sourceRange && item.pageId && item.pageId !== pageId && !focus && !preview && !blocked) onPage(item.pageId)
          onOpen(item.path, item.cell ? { x: 0, y: 0, cell: item.cell, sheet: item.sheet } : undefined,
            item.blockId ?? (item.pageId ? null : undefined), sourceRange, item.pageId)
        }
      }} />
    {imageBlock && project.files[imageBlock.path] !== undefined && <GlxImageEditor key={imageBlock.id}
      stateId={stateId} onIsolate={id => { viewProps.onSelect([id]); setImageId(id) }}
      root={root} block={imageBlock} file={project.files[imageBlock.path]} revision={snapshot.revision} directory={workspaceDirectory}
      project={project} onChange={images.change} onWrite={writeSources} onBindings={openBindings} onSvgDirty={svgDirty} svgRef={svgEditor} onSave={() => save(failedSaveAs)}
      onBehavior={() => { setImageId(undefined); setPicked(undefined); setBehaviorMode('action') }}
      onClose={() => setImageId(undefined)} onSource={() => setFocus({ path: imageBlock.path, blockId: imageBlock.id, ownerPageId: imageBlock.pageId })} />}
    {dialog === 'materials' && <GlxMaterialsDialog stateId={stateId} project={project} snapshot={snapshot} pageId={pageId} point={materialPoint}
      selected={ids} workspaceDirectory={workspaceDirectory} onEdit={onEdit} track={track} receive={receive}
      onCrossProject={() => { setInitialTransfer(undefined); setDialog('transfer') }} onClose={() => setDialog(undefined)}
      onLocate={locate} onSelect={viewProps.onSelect} />}
    {dialog === 'transfer' && <GlxTransferDialog initial={initialTransfer} api={api} stateId={stateId} project={project} scope={scope} pageId={pageId} point={materialPoint}
      onClose={() => setDialog(initialTransfer ? undefined : 'materials')} onApply={async request => {
        const next = await track(glx({ type: 'transfer', ...scope, request }))
        receive(next)
        const after = latest.current!.project
        const first = after.deck.pages.find(p => !pages.some(old => p.id === old.id))
        setDialog(undefined)
        if (first) return locate(first.id)
        const added = after.canvas.blocks.filter(b => !project.canvas.blocks.some(old => old.id === b.id))
        const blockIds = added.map(b => b.id)
        viewProps.onSelect(blockIds)
        if (initialTransfer?.cut && request.source.cut && initialTransfer.documentId === request.source.documentId &&
          initialTransfer.baseRevision === request.source.baseRevision && initialTransfer.epoch === request.source.epoch &&
          initialTransfer.blockIds.every(id => request.source.blockIds.includes(id))) finishGlxCut(initialTransfer, {
            documentId: next.documentId, epoch: next.epoch, baseRevision: next.revision,
            pageId: page.id, blockIds, title: page.title, placements: JSON.stringify(added),
          })
      }} />}
    {dialog === 'external' && <GlxExternal scope={scope} project={project} path={externalPath ?? host.path}
      hasDraft={dirtyInput.current} onClose={() => setDialog(undefined)} onReceive={receive} track={track}
      onUndo={async () => {
        if (latest.current?.snapshot.revision !== scope.baseRevision) throw new Error('工程已更新，请从历史中核对要撤销的修改。')
        await history('undo', true)
      }} />}
    {dialog === 'video' && <VideoExportDialog snapshot={snapshot} onClose={() => setDialog(undefined)}
      page={(map && pages.find(item => item.id === map.pageId)) || page} firstPage={entryPage(project)} />}
    {dialog === 'offline' && <GlxDeliveryDialog offlineOnly project={project} files={[]} protectedByPassword={false}
      dirty={snapshot.dirty} revision={snapshot.revision} onReaderNavigation={onReaderNavigation} onClose={() => setDialog(undefined)}
      deliver={request => glx({ type: 'deliver', ...scope, request })} />}
    <GlxDeliveryDialog selectedPages={map?.pages ?? selectedPages} sourcePath={focus?.path ?? host.path} key={'delivery:' + documentId + ':' + snapshot.epoch}
      open={dialog === 'deliver' || dialog === 'retry-project'} project={project}
      retryProject={dialog === 'retry-project' ? retryProject : undefined} onPreparingProject={chooseDestination}
      pageId={pageId} trail={trial.trail} onRoute={locateRoute} onTry={tryFrom} onReaderNavigation={onReaderNavigation}
      onEmbedOffice={async input => { receive(await track(glx({ type: 'embed-office-links', ...scope, ...input }))) }}
      dirty={snapshot.dirty} onLocate={locate} onBindings={() => openBindings()} files={[...Object.keys(project.files), ...project.manifest.media ?? []]}
      documentId={documentId} epoch={snapshot.epoch} revision={snapshot.revision} workspaceDirectory={workspaceDirectory}
      protectedByPassword={locked} onClose={() => setDialog(undefined)}
      deliver={async request => {
        try {
          const receipt = await glx({ type: 'deliver', ...scope, request })
          if (request.type === 'project' && receipt) setSaveFailure(undefined)
          return receipt
        } catch (cause) {
          if (request.type === 'project') saveFailed({ saveAs: true, project: { locked: request.passphrase !== null } }, cause)
          throw cause
        }
      }} />
    {dialog === 'bindings' && <GlxBindingsDialog project={project} onEdit={onEdit} onBindings={onBindings}
      seed={bindingSeed} onLocate={(path, point) => {
        setDialog(undefined)
        onOpen(path, point, undefined)
      }} inspect={inspect} edit={edit} onClose={() => { setDialog(undefined); setBindingSeed(undefined) }} />}
    {focus && <section className="glx-deep" role="region" aria-label="原件编辑"
      style={snapshot.humanEditingBlocked ? { display: 'none' } : undefined}>
      {deepBlock && isGlxMedia(project, focus.path)
        ? <GlxMediaClip key={deepBlock.id} ref={editor} blockId={deepBlock.id} project={project}
          pageId={focus.ownerPageId ?? pageId} scope={scope} active={active && !suspended && !snapshot.humanEditingBlocked && !dialog}
          onReplace={() => pickMedia(deepBlock.id, 'replace', focus.ownerPageId ?? pageId)}
          onWrite={writeSources} {...originalControls} />
        : deepBlock && isGlxImage(focus.path) && file instanceof Uint8Array
        ? <GlxBitmapEditor key={deepBlock.id} ref={editor} block={deepBlock} bytes={file} project={project} documentId={documentId} directory={workspaceDirectory}
          revision={snapshot.revision} onChange={images.changeOriginal} {...originalControls}
          onPlacement={() => { closeEditor(); setImageId(deepBlock.id) }} />
        : typeof file === 'string' ? <Source key={focus.path} ref={handle => { editor.current = handle }} frame={{...scope, pageId: focus.ownerPageId ?? pageId, path: focus.path, blockId: focus.blockId}}
        project={project} onExternal={openExternal}
        onCommitSources={async (change, expectedRevision) => receive(await track(glx({ ...change, ...scope, baseRevision: expectedRevision })))}
        thumbnail={page.thumbnail}
        onThumbnail={!focus.blockId && focus.ownerPageId === pageId && focus.path === page.path
          ? async thumbnail => onEdit([{ op: 'page.update', pageId, patch: { thumbnail } }]) : undefined}
        onBindings={openBindings} liveHost={focus.liveHost} size={focus.size} sourceRange={focus.sourceRange} onPlaying={setDeepPlay}
        path={focus.path} source={file} revision={snapshot.revision} point={focus.point} onClose={closeEditor} onDirtyChange={setEditing}
        onOrganize={async picked => {
          const target = !focus.ownerPageId ? { kind: 'source-asset' as const, path: focus.path }
            : focus.blockId ? { kind: 'course-instance' as const, surfaceId: focus.ownerPageId, instanceId: focus.blockId }
              : { kind: 'course-surface' as const, surfaceId: focus.ownerPageId }
          const selection = captureSelection(snapshot, [target], focus.path)
          const focusText = picked
            ? `请优先处理我在预览中点选的文字，文字片段为 ${JSON.stringify(picked.text)}，画面中的位置为 ${JSON.stringify(picked.location)}。`
            : ''
          await workbenchSelection.addToDraft(selection,
            `请只整理当前工程的网页原件 ${JSON.stringify(focus.path)}，让重复文案和动态文字能在画布上逐项点选修改。${focusText}保留原有外观、交互、链接、数据与人工修改。直接整理标准源码，避免靠运行时覆盖文字。请说明可断开 AI 后复验的改字位置。`)
        }}
        onCommit={async (source, expectedRevision) => receive(await track(glx({ type: 'source', ...scope, baseRevision: expectedRevision, path: focus.path, source })))} />
        : <GlxOfficeEditor ref={editor} key={JSON.stringify([focus.path, focus.point?.sheet, focus.point?.page, focus.point?.cell, focus.point?.shapeId, focus.point?.paragraph, focus.blockId])} bytes={file} path={focus.path} point={focus.point}
          revision={snapshot.revision} inspect={inspect} edit={edit} {...originalControls}
          placement={deepBlock}
          project={project} pageId={focus.ownerPageId ?? pageId} originPageId={focus.originPageId ?? pageId} stateId={stateId} onBindings={openBindings}
          onPlace={async (operations, ids, expectedRevision, targetPageId, sources) => {
            if (sources?.length) await writeSources(sources, expectedRevision, operations)
            else await editProject(operations, expectedRevision)
            if (targetPageId !== pageId) onPage(targetPageId)
            select(ids)
            closeEditor()
          }}
          draftDirty={snapshot.dirty} active={active} />}
    </section>}
  </div>
  </GlxAiDocument.Provider>
})

function GlxRename({ name, commit, onClose }: { name: string; commit(next: string): Promise<void>; onClose(): void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [missing, setMissing] = useState(false)
  useEffect(() => { modal.current?.showModal(); modal.current?.querySelector('input')?.select() }, [])
  return <dialog ref={modal} className="glx-example" aria-label="修改工程显示标题" onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault()
      const next = String(new FormData(event.currentTarget).get('description') ?? '').trim()
      setMissing(!next)
      warn('')
      if (!next) return
      if (next === name) return onClose()
      setBusy(true)
      void commit(next).then(onClose, e => { warn(explain(e)); setBusy(false) })
    }}>
      <h3>工程显示标题</h3>
      <input name="description" aria-label="工程显示标题" defaultValue={name} disabled={busy} />
      <p>磁盘文件名、页名和正文保持不变。</p>
      {missing && <p role="alert">请填写工程标题。</p>}
      <DismissibleError message={error} onDismiss={() => warn('')} />
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button><button disabled={busy}>确定</button></footer>
    </form>
  </dialog>
}
