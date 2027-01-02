import { DismissibleError } from '../../ui/DismissibleError'
import { HtmlPageStrip } from '../../editing/HtmlPageStrip'
import { useHtmlInnerPages } from './useHtmlInnerPages'
import { inspectDOMPages } from '../../../shared/html/htmlDOMPages'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type PointerEvent as ReactPointerEvent, type ClipboardEvent as ReactClipboardEvent } from 'react'
import { editorShortcut } from '../../../shared/editorShortcuts'
import { entryStyleChanges } from '../../../shared/html/developmentEntryStyles'
import { HtmlTimelineBar, type TimelineFlushResult } from './HtmlTimelineBar'
import { HtmlMultiSelection } from './HtmlMultiSelection'
import { hotspotStyleEdits, multiStyleEdits, pictureStyleEdits, svgStyleEdits } from './htmlVisualEdits'
import { observedTextPatch } from '../../../shared/html/observedText'
import { hasHtmlTextOverrides, liveField } from '../../../shared/html/liveEdit'
import { inputText } from '../../../shared/html/preview/contracts'
import { applyStyles } from './HtmlDevelopmentService'
import { previewSandbox } from '../../../shared/html/localForms'
import { isEditorTextInputEvent, isEditorTextInputTarget } from '../../editing/inputFocus'
import { decodeHtmlEntities } from '../../../shared/html/htmlSourceScanner'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import type { HtmlElementProbe, HtmlPreviewEditOutcome, HtmlPreviewLease, HtmlTextStyleRange } from '../../../shared/workbench/htmlPreview'
import { htmlPreviewBindingVersion } from '../../../shared/workbench/htmlPreview'
import { HtmlLightEditOverlay } from './HtmlLightEditOverlay'
import { HtmlChangesDialog } from './HtmlChangesDialog'
import { hasHtmlChanges } from './htmlOriginalChanges'
import { commitHtmlSource, type EditedModule, type OpenScript } from './commitHtmlSource'
import { htmlViewportPoints, probeLabel, registerHtmlInspection, resolveHtmlProbe } from './htmlRegionTargets'
import { HtmlElementInspector, prepareHtmlSourceCard } from './HtmlElementInspector'
import { openTextCard, type CardTargetView } from '../../workbench/elementCards/ElementTextCards'
import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import { HtmlPreviewController, type HtmlPreviewGesture, type HtmlSelectedTarget, type HtmlReloadField } from './htmlPreviewController'
import type { HtmlTextDrafts } from './htmlTextDrafts'
import './htmlPreview.css'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { commitProgramEdit, programModules } from './htmlProgramSources'
import { editInlineViteText } from './HtmlJsxTextEditor'
import { programTextReader, type ProgramTextChoice, type ProgramTextHit } from '../../../shared/html/programTextBindings'
import { LocalAuthorTransformGesture, type FreeResizeHandle } from '../../../shared/html/authorTransform'
import { frameToSpaceMatrix, transformPoint } from '../../../shared/affineGeometry'
import type { HtmlFrame, HtmlSelectedObject, ComponentAuthorGeometry } from '../../../shared/html/preview/contracts'
import { captureSelection, workbenchSelection } from '../../workbench/SelectionContextController'
import { canAddressHtmlField, htmlFieldAddress, HtmlLocationAiButton, HtmlLocationCardButton, htmlLocationQuote } from './HtmlTargetAiButton'
import { QuickBarButton, QuickBarLabel, SelectionQuickBar } from '../../editing/quickbar/SelectionQuickBar'
import { htmlElementLabel, htmlObjectsFocus } from './htmlReferenceFocus'
import { HtmlPinnedReferences } from './HtmlPinnedReferences'
import { authorInlineGraphic } from '../../../shared/html/inlineGraphic'
import { htmlNodePath, htmlTargetFromPreview, htmlTargetNode, sourceElementStyleChange, sourceTextChange, type HtmlEditingTarget } from './htmlEditingTarget'
import { CanvasPlainTextEditor, type CanvasPlainTextEditorHandle, type InlineTextHistory, type PlainTextSelectionIntent } from '../../ui/CanvasPlainTextEditor'
import { canFormatHtmlText, HtmlSelectionToolbar, type HtmlSelectionToolbarHandle } from './HtmlSelectionToolbar'
import { Check, CodeXml, Hand, History, MoreHorizontal, MousePointer2, PanelsTopLeft, Pencil, RotateCw, Smartphone, X } from 'lucide-react'
import { useDismissableDetails } from '../../ui/useDismissableDetails'
import { useDocumentCanvas } from '../DocumentCanvas'
import { useHtmlImageDrop } from './useHtmlImageDrop'
import { useHtmlCanvasDrag } from './useHtmlCanvasDrag'
import { HtmlFrameHistory, framePosition } from './htmlFrameHistory'

const HtmlStructureEditor = lazy(() => import('./HtmlStructureEditor').then(module => ({ default: module.HtmlStructureEditor })))

type Patch = Extract<HtmlPreviewEditOutcome, { status: 'applied' }>['patch']
type InlineSubmission = {
  target: HtmlSelectedTarget
  source: string
  value: string
  composing: boolean
  resume?: () => void
  result: Promise<string | null>
}
const targetStamp = (target: HtmlEditingTarget, loadId: string) => `${loadId}:${target.revision}:${target.source?.kind ?? ''}:${target.source?.from ?? ''}:${target.source?.to ?? ''}:${target.authorKey ?? ''}`

function previewAssets({ assets, components }: DocumentSnapshot['model']['resources']) {
  if (!Object.keys(components).length) return assets
  const files = { ...assets }
  for (const [dir, entries] of Object.entries(components)) {
    for (const [path, bytes] of Object.entries(entries)) if (/\.html?$/i.test(path)) files[dir + '/' + path] = bytes
  }
  return files
}

// Moving a child-frame text box reports kind 'text', but a style-only
// replay changes CSS without renewing the selection at its new position.
function replaysText(patch: Patch) {
  return patch.kind === 'text' && (!patch.liveStyle || Boolean(patch.live))
}

/** Patch a selected text node only when the canonical change is exactly that source span. */
function selectedTextChange(before: string, after: string, selected: HtmlSelectedTarget | null,
  revision: number, analysis: HtmlSourceAnalysis): { patch: Patch; beforeValue: string } | null {
  if (!selected || selected.report.kind !== 'text' || selected.resolved.status !== 'editable') return null
  const locator = selected.resolved.locator
  const span = locator.valueSpan
  if (!span || locator.revision !== revision - 1 || locator.targetKind !== 'text'
    || before.slice(span.start, span.end) !== locator.expectedRaw) return null
  const prefix = before.slice(0, span.start), suffix = before.slice(span.end)
  if (!after.startsWith(prefix) || !after.endsWith(suffix)) return null
  const rawEnd = after.length - suffix.length
  if (rawEnd < span.start) return null
  const raw = after.slice(span.start, rawEnd)
  const scan = analysis.scan
  if (raw && !scan.tokens.some(token => token.kind === 'text'
    && token.span.start <= span.start && token.span.end >= rawEnd)) return null
  return { patch: { handle: selected.report.handle, kind: 'text',
    value: decodeHtmlEntities(raw.replace(/\r\n?/g, '\n')) }, beforeValue: selected.report.rawText }
}

export interface HtmlPreviewPaneProps {
  lease: HtmlPreviewLease
  liveDraft?: { current: { loadId: string; revision: number } | null }
  documents?: DocumentHostAPI
  committed: DocumentSnapshot
  analysis?: HtmlSourceAnalysis
  tabId: string
  viewPosition?: { current: { index: number; scroll: number } }
  insertedFigure?: { revision: number; from: number }
  textDrafts: HtmlTextDrafts
  onInlineDraftChange?(id: number | undefined): void
  onInlineHistoryChange?(history: InlineTextHistory | null): void
  programInput?: { current: (() => Promise<boolean>) | null }
  timelineInput?: { current: (() => Promise<TimelineFlushResult>) | null }
  onUndo(): void
  onRedo(): void
  onSave?(): void
  /** True while the preview tab is shown; stale source refreshes on activation. */
  active?: boolean
  sourceOpen?: boolean
  toolbarLeading?: ReactNode
  pendingSourceDraft?: boolean
  /** A structure operation may proceed after unapplied text is durably retained. */
  preserveTextDrafts?(): Promise<boolean>
  onReloadRequest?(): void
  reloadIssue?: string | null
  entryUpdate?: 'styles' | 'reload'
  target?: HtmlEditingTarget | null
  onTargetChange?(target: HtmlEditingTarget | null): void
  onOpenDocument?(path: string): Promise<void>
  onModuleEdit?(module: EditedModule): void
  onScriptUpdate?(before: OpenScript, after: OpenScript): void
  onRevealSource?(address: HtmlSourceAddress): void
}

/** Keeps one sandbox frame mounted across canonical text revisions. */
export function HtmlPreviewPane({ lease, liveDraft, documents, committed, analysis: providedAnalysis, viewPosition, insertedFigure, textDrafts, onInlineDraftChange, onInlineHistoryChange, programInput, timelineInput, onUndo, onRedo, onSave, active = true, toolbarLeading,
  pendingSourceDraft = false, preserveTextDrafts, onReloadRequest, reloadIssue, entryUpdate, target, onTargetChange, onOpenDocument, onModuleEdit, onScriptUpdate, onRevealSource, sourceOpen }: HtmlPreviewPaneProps) {
  const retainedDrafts = useSyncExternalStore(textDrafts.subscribe, textDrafts.read)
  const moreMenu = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(moreMenu)
  const reloadHint = useId()
  const frame = useRef<HTMLIFrameElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const controller = useRef<HtmlPreviewController | null>(null)
  const selectedTarget = useRef<HtmlSelectedTarget | null>(null)
  const appliedJsx = useRef<{ report: HtmlSelectedTarget['report']; value: string } | null>(null)
  const activeRef = useRef(active); activeRef.current = active
  const targetPublisher = useRef(onTargetChange); targetPublisher.current = onTargetChange
  const currentTarget = useRef(target); currentTarget.current = target
  const synchronizingTarget = useRef(false)
  const locatedTarget = useRef<string | null>(null)
  const currentRevision = useRef(committed.revision); currentRevision.current = committed.revision
  const source = committed.model.kind === 'text' ? committed.model.source : ''
  const analysis = useMemo(() => providedAnalysis?.source === source ? providedAnalysis : new HtmlSourceAnalysis(source), [providedAnalysis, source])
  const latestSource = useRef(source)
  const assets = useMemo(() => previewAssets(committed.model.resources), [committed.model.resources])
  const latestAssets = useRef(assets)
  const latestAnalysis = useRef(analysis)
  const [history] = useState(() => new HtmlFrameHistory())
  const latestPosition = useRef(framePosition(committed))
  // An answer can arrive after the author clicks another field. Keep only
  // the resolved hits in this frame/revision, never search by visible text.
  const textHits = useRef(new Map<string, HtmlSelectedTarget>())
  const localView = useRef({ index: 0, scroll: 0 })
  const view = viewPosition ?? localView
  const restoreAfterLoad = useRef<{ index: number; scroll: number } | null>(view.current.index || view.current.scroll ? view.current : null)
  const fieldAfterLoad = useRef<HtmlReloadField | undefined>(undefined)
  const editModeRef = useRef(false)
  const [selected, setSelected] = useState<HtmlSelectedTarget | null>(null)
  const [objects, setObjects] = useState<HtmlSelectedObject[]>()
  const objectFocus = useMemo(() => objects?.length ? htmlObjectsFocus(objects) : undefined, [objects])
  const [chosenField, setChosenField] = useState<ProgramTextChoice>()
  const [inspectedText, setInspectedText] = useState<HtmlSelectedTarget | null>(null)
  const [inspectedProbe, setInspectedProbe] = useState<HtmlElementProbe | null>(null)
  const [issue, setIssue] = useState<string | null>(null)
  const [responsiveNotice, setResponsiveNotice] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<string[]>([])
  const [dismissedProject, setDismissedProject] = useState<string>()
  const projectHint = lease.development && !lease.development.running && dismissedProject !== lease.loadId
  const [hand, setHand] = useState(false)
  const [page, setPage] = useState(0)
  const [pageCount, setPageCount] = useState(0)
  const [ambiguous, setAmbiguous] = useState(false)
  const [stale, setStale] = useState(false)
  // A saved script does not invalidate the live entry. Keep its state even while
  // this tab is hidden, and distinguish save completion from edits/access changes.
  const [scriptChanges, setScriptChanges] = useState<Array<{ loadId: string; name: string; status: string }>>([])
  const [editedModule, setEditedModule] = useState<{ path: string; name: string }>()
  const dependencyOwners = useRef(new Map<string, string>())
  useEffect(() => {
    const { localScripts, localData, loadId } = lease
    const owners = dependencyOwners.current = new Map(lease.openScripts?.map(script => [script.name, script.documentId]))
    if ((!localScripts?.length && !localData?.length) || lease.development?.running) return
    const drafts = new Set<string>()
    for (const { name, opened } of localData ?? []) if (opened) {
      owners.set(name, opened.documentId)
      if (opened.dirty) drafts.add(opened.documentId)
    }
    const saving = new Set<string>()
    const openedScripts = new Map(lease.openScripts?.map(script => [script.documentId, script]))
    const scriptNotice = (name: string, status: string | null) => setScriptChanges(current => {
      const others = current.filter(item => item.loadId !== loadId || item.name !== name)
      return status ? [...others, { loadId, name, status }] : others
    })
    return (documents ?? window.desktopAPI?.documents)?.subscribe(event => {
      const head = event.type === 'closed' ? event : event.type === 'changed' ? event.snapshot : event.head
      const loaded = openedScripts.get(head.documentId)
      if (loaded?.epoch === head.epoch) {
        const file = localScripts?.find(item => item.name === loaded.name)
        // Keep the source actually running in this frame, but retire save and
        // history actions once its session leaves the page's referenced path.
        if (!('binding' in head) || head.binding.kind !== 'file' || !file || !sameWorkspacePath(file.path, head.binding.path)) {
          openedScripts.delete(head.documentId)
          owners.delete(loaded.name)
          onScriptUpdate?.(loaded, { ...loaded, dirty: false, undoDepth: 0, redoDepth: 0 })
          if (loaded.dirty) scriptNotice(loaded.name, event.type === 'closed' ? '的草稿已关闭' : '已另存，网页仍引用原文件')
        } else if (loaded.dirty && !head.dirty && !head.saving && !head.saveError && head.revision >= loaded.revision) {
          // Undo can return to the saved file without a save event.
          const newer = head.revision > loaded.revision
          const clean = { ...loaded, dirty: false, ...(newer && { undoDepth: 0, redoDepth: 0 }) }
          openedScripts.set(head.documentId, clean)
          onScriptUpdate?.(loaded, clean)
          if (newer && !saving.has(head.documentId) && head.binding.version !== file.version) scriptNotice(loaded.name, '当前稿已变化')
        }
      }
      if (!('binding' in head)) {
        if (drafts.delete(head.documentId)) setStale(true)
        saving.delete(head.documentId)
        for (const [name, id] of owners) if (id === head.documentId) owners.delete(name)
        return
      }
      const { binding } = head
      const data = localData?.find(item => binding.kind === 'file' && sameWorkspacePath(item.path, binding.path))
      if (data) {
        owners.set(data.name, head.documentId)
        if (!head.dirty) drafts.delete(head.documentId)
        // Even while an earlier revision is saving, the preview and export
        // should read the new draft when this page is next shown.
        if (event.type !== 'state' && (data.opened?.documentId !== head.documentId
          || data.opened.epoch !== head.epoch || data.opened.revision < head.revision)) setStale(true)
        return
      }
      // Save As moves the session, not the reference in the page.
      const moved = localData?.find(item => item.opened?.documentId === head.documentId && item.opened.epoch === head.epoch)
      if (moved) {
        owners.delete(moved.name)
        drafts.delete(head.documentId)
        setStale(true)
      }
      if (head.saving) { saving.add(head.documentId); return }
      if (binding.kind !== 'file' || !binding.version) return
      const script = localScripts?.find(item => sameWorkspacePath(item.path, binding.path))
      if (!script) return
      owners.set(script.name, head.documentId)
      // Disk reconciliation has no dispatch operationId. Its accepted revision
      // can include unsaved edits absent from the HTML owner's disk snapshot.
      if (event.type !== 'state' && event.type !== 'closed' && (head.undoHead?.actor === 'agent' && head.undoHead.operationId === event.operationId
        || head.undoHead?.actor === 'external' && !event.operationId)) {
        if (loaded?.epoch !== head.epoch || loaded.revision < head.revision) setStale(true)
        return
      }
      if (!saving.delete(head.documentId) || head.saveError) return
      scriptNotice(script.name, binding.version !== script.version ? '已保存' : null)
    })
    // Script status changes belong to this load. Re-subscribing on every
    // save would restore closed owners and lose other in-flight saves.
  }, [documents, lease.loadId, lease.localScripts, lease.localData, lease.development?.running, onScriptUpdate])
  const [frameReady, setFrameReady] = useState(false)
  const [modePending, setModePending] = useState(false)
  const [modeIssue, setModeIssue] = useState<string | null>(null)
  const [editMode, setEditMode] = useState(false)
  const [contentEditing, setContentEditing] = useState(false)
  // A caption can frame a selected element or a partial source range.
  // Neither gives the caption a whole-field rewrite target.
  const sourceSelection = selected?.report.kind === 'text' && selected.resolved.status === 'editable'
    && target?.revision === selected.resolved.locator.revision ? target.source : undefined
  const span = selected?.resolved.status === 'editable' ? selected.resolved.locator.valueSpan : undefined
  const locatingPartialText = sourceSelection && (sourceSelection.kind !== 'text'
    || sourceSelection.from !== span?.start || sourceSelection.to !== span?.end)
  const fieldSelection = inspectedText ?? (editMode && !contentEditing && !locatingPartialText ? selected : null)
  useLayoutEffect(() => {
    if (!active) return
    const id = committed.documentId
    if (fieldSelection?.resolved.status === 'editable' && fieldSelection.resolved.locator.revision === committed.revision && canAddressHtmlField(fieldSelection)) {
      if (fieldSelection.report.kind === 'text') textHits.current.set(fieldSelection.report.handle, fieldSelection)
      workbenchSelection.observeSnapshot(id, committed.revision, committed, snapshot => {
        const address = htmlFieldAddress(snapshot, fieldSelection)
        if (authorInlineGraphic(address.record)) return null
        return captureSelection(snapshot, [address], address.field === 'src' ? '所选图片' : '所选文字')
      })
    } else if (workbenchSelection.getManual(id)?.targets[0]?.kind === 'html-author-field') {
      workbenchSelection.setManual(id, null)
    }
  }, [active, fieldSelection, committed])
  const contentEditingRef = useRef(false)
  const finishInlineRef = useRef<(value: string, retainSelection?: boolean) => Promise<boolean>>(async () => true)
  const handleGestureRef = useRef<(gesture: HtmlPreviewGesture, target: HtmlSelectedTarget) => void>(() => {})
  const [inlineSelection, setInlineSelection] = useState<PlainTextSelectionIntent | undefined>(undefined)
  const [selectedWord, setSelectedWord] = useState<{ handle: string; text: string; range: HtmlTextStyleRange }>()
  const inlineSubmitting = useRef<InlineSubmission | null>(null)
  const clipboardWrite = useRef<Promise<void> | null>(null)
  const clipboardScope = useRef({})
  const [composition, setComposition] = useState<{ target: HtmlSelectedTarget; source: string; leftPage: boolean } | null>(null)
  const inlineComposing = composition !== null
  const inlineEditor = useRef<CanvasPlainTextEditorHandle>(null)
  const selectionCommands = useRef<HtmlSelectionToolbarHandle>(null)
  const selectAllOnEdit = useRef(false)
  useLayoutEffect(() => {
    if (contentEditing && selectAllOnEdit.current && inlineEditor.current) {
      selectAllOnEdit.current = false
      inlineEditor.current.selectAll()
    }
  }, [contentEditing])
  useEffect(() => {
    if (!active) return
    const clear = workbenchSelection.registerSelectionClearer(committed.documentId, () => controller.current?.clearSelection())
    return () => {
      clear()
      if (workbenchSelection.getManual(committed.documentId)?.targets[0]?.kind === 'html-author-field')
        workbenchSelection.setManual(committed.documentId, null)
    }
  }, [committed.documentId, active])
  useEffect(() => {
    if (!active) return
    const view: CardTargetView = {
      root: () => frame.current,
      retainCard: target => frameReady && target.kind === 'html-author-field' ? controller.current?.retainCard(target.authorKey,
        target.field === 'text' && target.source ? { ...target.source, record: target.record, source: latestSource.current } : undefined) : undefined,
      rect: target => target.kind === 'html-author-field' ? controller.current?.cardRect(target.authorKey) ?? null : null,
      select: target => target.kind === 'html-author-field' ? controller.current?.selectAuthor(target.authorKey) ?? false : false,
    }
    return workbenchSelection.registerTargetView(committed.documentId, view)
  }, [committed.documentId, active, frameReady, lease.leaseId, lease.loadId])
  const [inspecting, setInspecting] = useState(false)
  const [picked, setPicked] = useState<HtmlElementProbe[]>()
  const [pickSerial, setPickSerial] = useState(0)
  const inspectorButton = useRef<HTMLButtonElement>(null)
  const [appliedSelection, setAppliedSelection] = useState<{ documentId: string; epoch: string; revision: number; probe: HtmlElementProbe }>()
  // The document update and command receipt can arrive in either order. The picker
  // itself is retired on a source change, while this toolbar survives a preview reload.
  useEffect(() => {
    if (!appliedSelection) return
    const { documentId, epoch, revision, probe } = appliedSelection
    if (!active || documentId !== committed.documentId || epoch !== committed.epoch) { setAppliedSelection(undefined); return }
    if (committed.revision < revision) return
    // Inspector commands can change the text, but never the path, id or classes.
    const address = committed.revision === revision && resolveHtmlProbe(analysis, { ...probe, directText: '' })?.address
    if (!address) {
      setAppliedSelection(undefined)
      setIssue('属性操作已完成，原元素位置已变化。请重新拾取后再交给 AI。')
      return
    }
    let live = true
    void prepareHtmlSourceCard(committed, analysis, address, probeLabel(probe) + ' 元素源码').then(value => {
      if (!live || !inspectorButton.current) return
      openTextCard(value, inspectorButton.current, JSON.stringify([documentId, epoch, revision, address.from, address.to]))
    }).catch(error => {
      if (live) setIssue('属性操作已完成，未能打开 AI 修改卡。' + (error instanceof Error ? error.message : String(error)))
    }).finally(() => { if (live) setAppliedSelection(undefined) })
    return () => { live = false }
  }, [appliedSelection, active, committed.documentId, committed.epoch, committed.revision, analysis])
  const inspectorSource = useRef<HtmlSourceAddress | null>(null)
  const inspectable = frameReady && !stale && !modeIssue && !modePending && !pendingSourceDraft && !retainedDrafts.length
  const canInspect = active && inspectable
  // Keep the inspector's chosen layer, clue and local fields in the hidden
  // preview only while viewing that very range. A new draft retires it.
  const sameOrigin = !!inspectorSource.current && target?.revision === committed.revision &&
    target.source?.from === inspectorSource.current.from && target.source.to === inspectorSource.current.to
  const keepInspector = canInspect || !!(sourceOpen && inspectable && sameOrigin)
  const pickedLocation = canInspect && editMode && !selected && !inspecting ? picked?.find(probe => probe.renderedLocation) : undefined
  useEffect(() => {
    const iframe = frame.current, broker = controller.current
    if (!canInspect || !iframe || !broker) return
    return registerHtmlInspection(iframe, { broker, analysis })
  }, [canInspect, analysis, committed.revision, lease.loadId])
  useEffect(() => {
    setPicked(undefined)
    if (!keepInspector) setInspecting(false)
  }, [keepInspector, committed.revision])
  const [structureOpen, setStructureOpen] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const historyApi = documents ?? window.desktopAPI?.documents
  const changesAvailable = useMemo(() => hasHtmlChanges(source, committed.undoDepth, analysis.scan.tokens),
    [source, committed.undoDepth, analysis])
  const pendingChanges = pendingSourceDraft || !!retainedDrafts.length || contentEditing || committed.humanEditingBlocked
  const startWriting = !source && !pendingChanges && !lease.development?.running && onRevealSource
    ? () => onRevealSource({ kind: 'text', from: 0, to: 0 }) : undefined
  const [structureMounted, setStructureMounted] = useState(false)
  const [gestureFrame, setGestureFrame] = useState<(HtmlFrame & { parentToInstance?: HtmlFrame['transform'] }) | null>(null)
  const transform = useRef<{ pointerId: number; authorKey: string; broker: HtmlPreviewController; gesture: LocalAuthorTransformGesture;
    keyboard?: { x: number; y: number }
    target: HtmlSelectedTarget; origin: { x: number; y: number }; started: boolean; frame: HtmlFrame | null; geometry: ComponentAuthorGeometry | null } | null>(null)
  const transformFrame = useRef(0)
  const [phone, setPhone] = useState(false)
  const [openingTouch, setOpeningTouch] = useState(false)
  const showTouch = async () => {
    if (moreMenu.current) moreMenu.current.open = false
    setOpeningTouch(true)
    try {
      const { documentId, epoch, revision, binding } = await workbenchSelection.prepare(committed.documentId)
      await window.desktopAPI.workspaceFiles!({ type: 'html-preview.touch', documentId, epoch, revision,
        bindingVersion: htmlPreviewBindingVersion(binding) })
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setOpeningTouch(false) }
  }
  const canvasBusy = contentEditing || inspecting || !!transform.current
  const [stage, setStage] = useState<{ width: number; height: number }>()
  const canvas = useDocumentCanvas(phone ? { width: 390, height: 844 } : stage, hand, canvasBusy)
  const imageDrop = useHtmlImageDrop({
    frame, broker: controller, analysis, committed, view: canvas, scroll: view,
    enabled: canInspect && !contentEditing && !inspecting && !hand,
    // Undo belongs to the document after a drop, even from the file tree.
    focus: () => container.current?.focus({ preventScroll: true }),
    record(change) {
      return history.place(framePosition(committed), change)
    },
    issue: setIssue,
  })
  const transformPointIntent = useRef<{ x: number; y: number; shift: boolean; alt: boolean } | null>(null)
  const cancelTransform = () => {
    if (transformFrame.current) cancelAnimationFrame(transformFrame.current)
    transformFrame.current = 0; transformPointIntent.current = null
    const current = transform.current
    if (current) current.broker.previewGeometry(current.authorKey, null)
    transform.current = null; setGestureFrame(null)
  }
  useEffect(() => { if (!active || !selected) cancelTransform() }, [active, selected?.report.handle])
  useEffect(() => () => {
    if (transformFrame.current) cancelAnimationFrame(transformFrame.current)
    transformFrame.current = 0; transformPointIntent.current = null
    const current = transform.current; if (current) current.broker.previewGeometry(current.authorKey, null); transform.current = null
  }, [])
  const beginTransformAt = (point: { x: number; y: number }, pointerId: number, target: HtmlSelectedTarget,
    mode: 'drag' | 'resize' | 'rotate', handle?: FreeResizeHandle) => {
    const geometry = target.report.geometry, authorKey = target.report.authoring?.authorKey, iframe = frame.current
    if (!geometry || !authorKey || !iframe || !controller.current || transform.current || target.resolved.status !== 'editable') return false
    if (target.report.scriptCreated && target.report.live &&
      (!target.report.liveBox?.movable || mode === 'rotate' && !target.report.liveBox.rotatable)) return false
    const box = iframe.getBoundingClientRect(), sx = box.width / iframe.offsetWidth, sy = box.height / iframe.offsetHeight
    try {
      transform.current = { pointerId, authorKey, broker: controller.current, geometry: null, frame: null, target, origin: point, started: false,
        gesture: new LocalAuthorTransformGesture({ geometry, kind: target.report.kind, mode,
          ...(mode === 'resize' ? { handle: handle ?? 'se' } : {}), rootToSurface: [1, 0, 0, 1, 0, 0],
          surfaceToPointer: pointerId === -1 ? [1, 0, 0, 1, 0, 0]
            : [sx, 0, 0, sy, box.left + iframe.clientLeft * sx, box.top + iframe.clientTop * sy],
          pointer: point }) }
      return true
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)); cancelTransform(); return false }
  }
  const beginTransform = (event: ReactPointerEvent<HTMLButtonElement>, mode: 'drag' | 'resize' | 'rotate', handle?: FreeResizeHandle) => {
    if (!selected || contentEditing || event.button !== 0) return
    if (!beginTransformAt({ x: event.clientX, y: event.clientY }, event.pointerId, selected, mode, handle)) return
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId)
    // Chromium may route the first move to the separate frame before the
    // pending capture takes effect. Disable its hit testing on this press,
    // not on the first animation frame. In-page drags still use the frame.
    setGestureFrame(selected.report.geometry!.frame)
  }
  const previewTransform = (point: { x: number; y: number; shift: boolean; alt: boolean }) => {
    const current = transform.current
    if (!current) return
    if (!current.started && Math.hypot(point.x - current.origin.x, point.y - current.origin.y) < 3) return
    current.started = true
    const result = current.gesture.update(point, { shift: point.shift, alt: point.alt })
    current.geometry = result.geometry
    current.frame = result.frame
    setGestureFrame(result.frame)
    // Changing a box size can reflow its grid/flex parent. Only use the
    // measured frame for the overlay, never as the basis of the next delta.
    const reflow = current.gesture.mode === 'resize' && (result.geometry.width || result.geometry.height)
    current.broker.previewGeometry(current.authorKey, result.geometry, reflow ? measured => {
      setGestureFrame(previous => previous === result.frame
        ? { ...measured.frame, parentToInstance: measured.parentToInstance } : previous)
    } : undefined)
  }
  const updateTransform = (event: ReactPointerEvent) => {
    if (!transform.current || event.pointerId !== transform.current.pointerId) return
    transformPointIntent.current = { x: event.clientX, y: event.clientY, shift: event.shiftKey, alt: event.altKey }
    if (!transformFrame.current) transformFrame.current = requestAnimationFrame(() => {
      transformFrame.current = 0
      const point = transformPointIntent.current; transformPointIntent.current = null
      if (point) previewTransform(point)
    })
    event.preventDefault(); event.stopPropagation()
  }
  const finishTransformAt = async (point: { x: number; y: number; shift: boolean; alt: boolean }, pointerId: number) => {
    const current = transform.current
    if (!current || pointerId !== current.pointerId) return
    if (transformFrame.current) cancelAnimationFrame(transformFrame.current)
    transformFrame.current = 0; transformPointIntent.current = null
    // The pointerup point is authoritative even if the last preview frame was not sent.
    previewTransform(point)
    transform.current = null
    try {
      if (current.geometry && Object.keys(current.geometry).length) {
        const result = await current.broker.editGeometry(current.geometry, current.target, current.frame ?? undefined)
        if (result?.status === 'rejected') setIssue('对象已变化，位置未应用；请重新选择。')
      } else current.broker.previewGeometry(current.authorKey, null)
    } catch (reason) { setIssue(reason instanceof Error ? reason.message : String(reason)) }
    finally { if (!transform.current) setGestureFrame(null) }
  }
  const finishTransform = async (event: ReactPointerEvent) => {
    if (!transform.current || event.pointerId !== transform.current.pointerId) return
    event.preventDefault(); event.stopPropagation()
    await finishTransformAt({ x: event.clientX, y: event.clientY, shift: event.shiftKey, alt: event.altKey }, event.pointerId)
  }
  function pickPreview(event: React.MouseEvent<HTMLIFrameElement>) {
    if (!event.nativeEvent.isTrusted || event.button !== 0 || !active || !editMode || !inspectable || hand || contentEditing) return
    const [point] = htmlViewportPoints(event.currentTarget, [{ x: event.clientX, y: event.clientY }])
    if (!point) return
    event.preventDefault()
    controller.current?.pickAt(point, event.type === 'dblclick' ? 'edit' : 'select', event.ctrlKey || event.metaKey)
  }
  // A zoomed-out page can also be boxed from the surrounding canvas.
  const marginDrag = useRef<{ id: number; x: number; y: number; additive: boolean } | null>(null)
  const [marginBox, setMarginBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  function cancelMarginDrag() {
    marginDrag.current = null
    setMarginBox(null)
  }
  function trackMargin(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.type === 'pointerdown') {
      if (!editMode || !canInspect || hand || canvasBusy || event.button !== 0 || event.target !== event.currentTarget) return
      event.preventDefault()
      container.current?.focus({ preventScroll: true })
      event.currentTarget.setPointerCapture(event.pointerId)
      marginDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, additive: event.ctrlKey || event.metaKey }
      setMarginBox({ left: 0, top: 0, width: 0, height: 0 })
      return
    }
    const start = marginDrag.current
    if (start?.id !== event.pointerId) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const left = Math.min(event.clientX, start.x) - bounds.left, top = Math.min(event.clientY, start.y) - bounds.top
    const width = Math.abs(event.clientX - start.x), height = Math.abs(event.clientY - start.y)
    const moved = Math.max(width, height) >= 4
    if (event.type === 'pointermove') return setMarginBox({ left, top, width, height })
    cancelMarginDrag()
    if (event.type !== 'pointerup') return
    if (!moved) { if (!start.additive) controller.current?.clearSelection(); return }
    controller.current?.pickAt({ x: (left - canvas.left) / canvas.scale, y: (top - canvas.top) / canvas.scale,
      width: width / canvas.scale, height: height / canvas.scale }, 'marquee', start.additive)
  }
  const canvasDrag = useHtmlCanvasDrag(canInspect && editMode && !hand && !inspecting && !contentEditing,
    selected, committed, documents, setIssue)
  handleGestureRef.current = (gesture, target) => {
    const iframe = frame.current
    if (!iframe || !iframe.offsetWidth || !iframe.offsetHeight) return
    if (canvasDrag.gesture(gesture, target) || imageDrop.gesture(gesture, target)) return
    const box = iframe.getBoundingClientRect(), sx = box.width / iframe.offsetWidth, sy = box.height / iframe.offsetHeight
    const point = { x: box.left + (gesture.x + iframe.clientLeft) * sx, y: box.top + (gesture.y + iframe.clientTop) * sy,
      shift: gesture.shift, alt: gesture.alt }
    if (gesture.phase === 'start') beginTransformAt(point, gesture.pointerId, target, 'drag')
    else if (gesture.phase === 'cancel') cancelTransform()
    else if (gesture.phase === 'end') void finishTransformAt(point, gesture.pointerId)
    else previewTransform(point)
  }
  const selectedBox = (() => {
    if (objects?.length) {
      const left = Math.min(...objects.map(({ rect }) => rect.x)), top = Math.min(...objects.map(({ rect }) => rect.y))
      const right = Math.max(...objects.map(({ rect }) => rect.x + rect.width)), bottom = Math.max(...objects.map(({ rect }) => rect.y + rect.height))
      return { left: canvas.left + left * canvas.scale, top: canvas.top + top * canvas.scale,
        width: (right - left) * canvas.scale, height: (bottom - top) * canvas.scale, points: undefined }
    }
    const geometry = selected?.report.geometry
    if (!geometry) {
      const rect = selected?.report.groupRect ?? selected?.report.rect ?? pickedLocation?.rect
      if (!rect) return null
      return { left: canvas.left + rect.x * canvas.scale, top: canvas.top + rect.y * canvas.scale,
        width: rect.width * canvas.scale, height: rect.height * canvas.scale, points: undefined }
    }
    const local = canvasDrag.frame ?? gestureFrame ?? geometry.frame
    const matrix = canvasDrag.frame?.transform ?? frameToSpaceMatrix(local, gestureFrame?.parentToInstance ?? geometry.parentToInstance)
    const points = [{ x: 0, y: 0 }, { x: local.width, y: 0 }, { x: local.width, y: local.height }, { x: 0, y: local.height }].map(point => transformPoint(matrix, point))
    const xs = points.map(point => canvas.left + point.x * canvas.scale)
    const ys = points.map(point => canvas.top + point.y * canvas.scale)
    const left = Math.min(...xs), top = Math.min(...ys)
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top, points: xs.map((x, index) => ({ x: x - left, y: ys[index]! - top })) }
  })()
  useEffect(() => {
    if (!active) return
    const onTrustedHistory = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      if (!detail || typeof detail !== 'object' || !('url' in detail)
        || typeof detail.url !== 'string' || detail.url.split('#', 1)[0] !== lease.url) return
      if ('direction' in detail && detail.direction === 'undo') onUndo()
      else if ('direction' in detail && detail.direction === 'redo') onRedo()
    }
    window.addEventListener('courseware:html-preview-history', onTrustedHistory)
    return () => window.removeEventListener('courseware:html-preview-history', onTrustedHistory)
  }, [active, lease.url, onUndo, onRedo])
  const refreshPreservingView = () => {
    if (!frame.current) return
    setFrameReady(false)
    setModeIssue(null)
    setModePending(editModeRef.current)
    setEditMode(false)
    restoreAfterLoad.current = { ...view.current }
    history.clear()
    textHits.current.clear()
    clipboardWrite.current = null
    clipboardScope.current = {}
    setSelected(null); setObjects(undefined)
    controller.current?.beginReload()
    if (onReloadRequest) onReloadRequest()
    else frame.current.src = lease.url
    setStale(false)
  }

  useEffect(() => {
    const iframe = frame.current
    if (!iframe) return
    setFrameReady(false)
    setModeIssue(null)
    setModePending(editModeRef.current)
    setEditMode(false)
    latestSource.current = source
    latestPosition.current = framePosition(committed)
    latestAssets.current = assets
    latestAnalysis.current = analysis
    textHits.current.clear()
    history.clear()
    clipboardWrite.current = null
    clipboardScope.current = {}
    const resume = appliedJsx.current
    appliedJsx.current = null
    setStage(undefined)
    const instance = new HtmlPreviewController(iframe, lease, {
      onFilmStage: setStage,
      hasProgramWriter(target) {
        const result = programFor.current(target.report)
        return !!result?.field || !!result?.choices.length && target.resolved.status === 'editable'
          && target.resolved.locator.liveText !== 'display'
      },
      onInspectionLost() { setPicked(undefined); setPickSerial(n => n + 1) },
      onInspectionMoved(rect) {
        setPicked(current => current?.map(probe => probe.renderedLocation ? { ...probe, rect } : probe))
      },
      onTarget(target, message, probes, objects) {
        setObjects(objects)
        setPicked(probes)
        if (probes) setPickSerial(n => n + 1)
        const changed = target?.report.handle !== selectedTarget.current?.report.handle
        if (changed) setChosenField(undefined)
        if (changed && !synchronizingTarget.current) appliedJsx.current = null
        // A cleared field can still be waiting for its post-write refresh.
        // Its receipt owns the old draft, never the next field's editor.
        if (changed) { inlineSubmitting.current?.resume?.(); inlineSubmitting.current = null }
        if (changed || target?.resolved.status !== 'editable') selectAllOnEdit.current = false
        if (!synchronizingTarget.current) {
          if (target) {
            const value = htmlTargetFromPreview(target, target.resolved.status === 'editable' ? target.resolved.locator.revision : currentRevision.current)
            // A frame report locates the existing source selection. Only a
            // new canvas hit can select the caption instead of its parent.
            const prior = currentTarget.current
            const locatingSource = !target.intent && prior?.revision === value.revision && target.report.kind === 'text'
              && (prior.source?.kind === 'element' || prior.source?.kind === 'text' && value.source?.kind === 'text'
                && value.source.from <= prior.source.from && value.source.to >= prior.source.to)
            if (!locatingSource) {
              locatedTarget.current = targetStamp(value, lease.loadId)
              targetPublisher.current?.(value)
            }
          } else if (selectedTarget.current) { locatedTarget.current = null; targetPublisher.current?.(null) }
        }
        selectedTarget.current = target
        setInlineSelection(target?.report.selection)
        setSelected(target)
        setIssue(message ?? null)
        // A selected HTML field has a keyboard owner too. Repeated target
        // refreshes must not pull focus out of a toolbar or another input.
        const focused = iframe.ownerDocument.activeElement
        if (objects?.length && !isEditorTextInputTarget(focused) || probes?.some(probe => probe.renderedLocation)
          || target && (focused === iframe && target.intent || changed && !isEditorTextInputTarget(focused)))
          container.current?.focus({ preventScroll: true })
      },
      onReady(count, isAmbiguous) {
        setScriptChanges(current => current.filter(item => item.loadId === lease.loadId))
        setDiagnostics([])
        instance.setVisibility(activeRef.current)
        setPageCount(count); setAmbiguous(isAmbiguous); setStale(false)
        setFrameReady(true)
        setModePending(editModeRef.current)
        instance.setEditMode(editModeRef.current, activeRef.current && !resume ? fieldAfterLoad.current : undefined)
        fieldAfterLoad.current = undefined
        if (resume && editModeRef.current && lease.development?.currentDraft)
          instance.resumeSourceText(resume.report, resume.value)
        const restore = restoreAfterLoad.current
        if (restore) { restoreAfterLoad.current = null; instance.restore(restore.index, restore.scroll) }
      },
      onDiagnostics: setDiagnostics,
      onEditModeReady(enabled) {
        if (enabled !== editModeRef.current) return
        setEditMode(enabled)
        setModePending(false)
        setModeIssue(null)
      },
      onEditModeError(message) { setModePending(false); setModeIssue(message); setSelected(null) },
      onPage(index, scroll) {
        // Scroll notifications share this event. Retire hits only across pages.
        if (index !== view.current.index) {
          clipboardScope.current = {}
          // Scripted pagination can precede compositionend. Retire the hit now
          // but keep the composing DOM until its final input reaches the draft.
          setComposition(input => input && !input.leftPage ? { ...input, leftPage: true } : input)
          instance.clearSelection()
        }
        view.current = { index, scroll }; setPage(index)
      },
      onEditing(operationId) { history.begin(operationId, latestPosition.current) },
      onApplied(revision, patch, beforeValue, operationId) {
        if (patch.lineBreaks && frame.current)
          void applyStyles(frame.current, lease.loadId, [], [patch.lineBreaks.forward]).catch(() => setStale(true))
        if (patch.rewroteResponsive) setResponsiveNotice('已把旧备用图指向新图（可撤销）')
        history.applied(operationId, revision, { patch, beforeValue })
      },
      onEditSettled(operationId) { if (history.needsRefreshOnSettle(operationId)) setStale(true) },
      onPatchMismatch() { setStale(true) },
      onSelection(handle, selection) { if (selectedTarget.current?.report.handle === handle) setInlineSelection(selection) },
      onContentEditing(editing) {
        if (!editing) setSelectedWord(undefined)
        const wasEditing = contentEditingRef.current
        contentEditingRef.current = editing; setContentEditing(editing)
        const focused = document.activeElement, input = container.current?.querySelector('.canvas-plain-text-editor__inline')
        if (wasEditing && !editing && (focused === input || document.activeElement === document.body)) container.current?.focus({ preventScroll: true })
      },
      async beforeTargetChange() {
        const previous = selectedTarget.current
        if (!contentEditingRef.current || previous?.report.kind !== 'text') return true
        return finishInlineRef.current(textDrafts.find(previous, latestSource.current)?.value ?? inputText(previous.report), false)
      },
      onGesture(gesture, target) { handleGestureRef.current(gesture, target) },
      onImageDrag(origin, cancelled) { imageDrop.fromPreview.current(origin, cancelled) },
      onImageFileDrag(point, file) { imageDrop.fileDrag.current(point, file) },
    })
    controller.current = instance
    return () => {
      inlineSubmitting.current?.resume?.()
      inlineSubmitting.current = null
      instance.dispose()
      if (controller.current === instance) controller.current = null
    }
    // The lease/load owns the frame. A source revision is reconciled below.
  }, [lease.leaseId, lease.loadId])

  useEffect(() => {
    const instance = controller.current
    // A script, stylesheet or data file can change without touching the entry
    // HTML. Full snapshots also clone unchanged buffers across IPC.
    const previousAssets = latestAssets.current
    latestAssets.current = assets
    if (assets !== previousAssets && (Object.keys(assets).length !== Object.keys(previousAssets).length
      || Object.entries(assets).some(([name, bytes]) => {
        const before = previousAssets[name]
        // An open dependency's own event drives the reload in either arrival
        // order. A disk-only update must not restart that live draft again.
        if (before && committed.undoHead?.actor === 'external' && dependencyOwners.current.has(name)) return false
        return before !== bytes && (before?.length !== bytes.length || bytes.some((value, i) => value !== before[i]))
      }))) {
      fieldAfterLoad.current = locatingPartialText ? undefined : instance?.fieldForReload()
      latestSource.current = source
      latestPosition.current = framePosition(committed)
      latestAnalysis.current = analysis
      instance?.updateCommitted(committed, analysis)
      setStale(true)
      return
    }
    const previous = latestSource.current
    const before = latestPosition.current, after = framePosition(committed)
    if (!instance || source === previous) {
      latestPosition.current = after
      instance?.updateCommitted(committed, analysis)
      return
    }
    // Switching to source blurs the inline editor. Its patch reaches the frame
    // even while hidden, so consume that snapshot on either side of the receipt.
    // Leave subsequent source edits for reconciliation when the preview returns.
    const submitted = history.observe(before, committed)
    if (!active && !submitted) {
      instance.updateCommitted(committed, analysis)
      if ((!frameReady || lease.development?.running) && !lease.development?.currentDraft) setStale(true)
      return
    }
    const prior = latestAnalysis.current.source === previous ? latestAnalysis.current : new HtmlSourceAnalysis(previous)
    latestPosition.current = after
    if (submitted || prior.authoring.source === analysis.authoring.source) {
      latestSource.current = source
      latestAnalysis.current = analysis
      instance.updateCommitted(committed, analysis)
      return
    }
    let patchedText = false
    const { reverse, forward } = history.replay(before, after, source)
    if (reverse && 'image' in reverse) instance.placeImage(reverse.image.reverse)
    else if (forward && 'image' in forward) instance.placeImage(forward.image.forward)
    else if (reverse) {
      patchedText = replaysText(reverse.patch)
      if (reverse.patch.lineBreaks && frame.current)
        void applyStyles(frame.current, lease.loadId, [], [reverse.patch.lineBreaks.reverse]).catch(() => setStale(true))
      instance.patch({ ...reverse.patch, value: reverse.beforeValue, expected: reverse.patch.value, authoringRecords: analysis.authoring.authoringRecords,
        ...(reverse.patch.runs && { runs: reverse.patch.runs.map(run => ({ ...run, expected: run.value, value: run.expected })) }),
        ...(reverse.patch.videoBefore && { video: reverse.patch.videoBefore }),
        ...(reverse.patch.liveStyle && { liveStyle: { frame: reverse.patch.liveStyle.frame,
          css: reverse.patch.liveStyle.expected, expected: reverse.patch.liveStyle.css } }),
        ...(reverse.patch.format && { format: { ...reverse.patch.format, reverse: true } }) })
      setResponsiveNotice(null)
    } else if (forward) {
      patchedText = replaysText(forward.patch)
      if (forward.patch.lineBreaks && frame.current)
        void applyStyles(frame.current, lease.loadId, [], [forward.patch.lineBreaks.forward]).catch(() => setStale(true))
      instance.patch({ ...forward.patch, expected: forward.beforeValue, authoringRecords: analysis.authoring.authoringRecords })
    } else {
      let exact = selectedTextChange(previous, source, selectedTarget.current, committed.revision, analysis)
      for (const hit of textHits.current.values()) {
        if (exact) break
        exact = selectedTextChange(previous, source, hit, committed.revision, analysis)
      }
      const unselected = !exact && sourceTextChange(prior, analysis)
      if (exact) {
        patchedText = true
        instance.patch({ ...exact.patch, expected: exact.beforeValue })
        history.remember(before, after, exact)
      } else if (unselected) {
        instance.patch(unselected)
        patchedText = true
      } else if (!lease.development?.currentDraft) {
        // Keep the program running across a local edit, undo or redo. The
        // frame rechecks the live record or style before applying a change.
        const canPatch = frameReady && !lease.development?.running
        const element = canPatch && sourceElementStyleChange(prior, analysis)
        const inline = element ? [element] : canPatch && (prior.scan.tokens.some(t => t.name === 'style') || source.includes('id="gl-live-style"'))
          ? entryStyleChanges(previous, source, prior.scan, analysis.scan) : null
        const field = locatingPartialText ? undefined : instance.fieldForReload(committed.undoHead?.operationId)
        const reload = () => {
          if (controller.current !== instance) return
          fieldAfterLoad.current = field
          setStale(true)
        }
        if (inline && frame.current) {
          if (inline.length) void applyStyles(frame.current, lease.loadId, [], inline,
            instance.takeGeometryPreview(committed.undoHead?.operationId)).catch(reload)
        } else {
          const patch = canPatch && observedTextPatch(prior.authoring.source, analysis.authoring.source)
          if (patch) {
            patchedText = true
            void instance.patchWriter(patch).then(applied => { if (!applied) reload() }, reload)
          } else reload()
        }
      }
    }
    latestSource.current = source
    latestAnalysis.current = analysis
    textHits.current.clear()
    instance.updateCommitted(committed, analysis, patchedText)
  }, [committed, source, active])

  // Patches and undo need no resource requests. Main's most recent file
  // read may therefore predate the revision reconciled by this live frame.
  useEffect(() => {
    if (!liveDraft || lease.bindingVersion !== 0 || !active || !frameReady || stale || latestSource.current !== source) return
    liveDraft.current = { loadId: lease.loadId, revision: committed.revision }
    return () => { liveDraft.current = null }
  }, [liveDraft, active, frameReady, stale, lease.loadId, lease.bindingVersion, source, committed.revision])

  useEffect(() => {
    controller.current?.setVisibility(active)
  }, [active, frameReady, lease.leaseId, lease.loadId])
  // Reveal this insertion in its own loaded revision once, without turning
  // the generated figure into a source selection or overriding a later jump.
  const shownFigure = useRef<typeof insertedFigure>(undefined)
  useEffect(() => {
    if (!insertedFigure || shownFigure.current === insertedFigure) return
    const { revision, from } = insertedFigure
    if (!active || committed.revision > revision || target?.revision === revision) {
      shownFigure.current = insertedFigure
      return
    }
    if (!frameReady || lease.revision !== revision || committed.revision !== revision) return
    shownFigure.current = insertedFigure
    const figure = analysis.nodes.find(node => node.name === 'figure' && node.address?.from === from)
    const path = figure && htmlNodePath(analysis.structure.roots, figure.key)
    if (path) controller.current?.selectSource(path, null)
  }, [active, frameReady, lease.revision, committed.revision, analysis, insertedFigure, target])
  useEffect(() => {
    const instance = controller.current
    if (sameOrigin && target && keepInspector) {
      locatedTarget.current = targetStamp(target, lease.loadId)
      if (active) inspectorSource.current = null
      return
    }
    if (!active || !target) { locatedTarget.current = null; return }
    if (!frameReady || target.revision !== committed.revision || !instance) return
    const stamp = targetStamp(target, lease.loadId)
    if (locatedTarget.current === stamp) return
    locatedTarget.current = stamp
    // A source/group selection retires the former field popover without
    // publishing a second author target from this disposable view.
    synchronizingTarget.current = true
    try { instance.clearSelection() } finally { synchronizingTarget.current = false }
    if (target.source) {
      const node = htmlTargetNode(target, analysis.nodes, committed.revision)
      const path = node && htmlNodePath(analysis.structure.roots, node.key)
      if (node && path) instance.selectSource(path, ['img', 'svg', 'canvas', 'video'].includes(node.name) ? 'image' : node.kind === 'text' ? 'text' : null, node.value)
    } else if (target.authorKey) instance.selectAuthor(target.authorKey)
  }, [active, frameReady, target, analysis, committed.revision, lease.loadId, sameOrigin, keepInspector])
  useEffect(() => {
    if (active && stale && !inlineComposing && !contentEditing) refreshPreservingView()
  }, [active, stale, inlineComposing, contentEditing, lease.url])

  const detached = useMemo(() => Object.entries(analysis.authoring.authoringRecords).flatMap(([key, { binding, overrides }]) =>
    binding.textRevision || Object.keys(overrides).length
      ? [binding.textRevision?.text ?? overrides.text ?? binding.path.at(-1)?.attributes?.id ?? key] : []), [analysis])
  const selectedOverrides = selected?.report.authoring && analysis.authoring.authoringRecords[selected.report.authoring.authorKey]?.overrides
  const liveText = selected?.resolved.status === 'editable' && selected.resolved.locator.liveText
  const dynamic = selected?.report.kind === 'text' && selected.resolved.status === 'editable'
    && (!!selected.resolved.locator.authoring || !!selected.report.observedText)
  // A program can expose a record even without a JSX literal, for example
  // through a linked script. Resolve once per hit for both input and toolbar.
  const lookupProgram = useMemo(() => {
    const html = analysis.authoring.source
    let read: ReturnType<typeof programTextReader> | undefined
    const results = new WeakMap<HtmlSelectedTarget['report'], { field: ProgramTextHit | undefined; choices: ProgramTextChoice[] }>()
    return (report: HtmlSelectedTarget['report']) => {
      const result = results.get(report)
      if (result) return result
      // The child has its own reader. An existing local edit also owns its
      // value. Neither should be rebound to a program in the outer document.
      if (report.authoring?.record.scope?.['html:frame'] || report.live && hasHtmlTextOverrides(html)
        && liveField(html, report.live, { nativeOnly: true })?.override) return
      const choices: ProgramTextChoice[] = []
      const field = (read ??= programTextReader(html, programModules(html, committed, lease)))(report, choices)
      const value = { field, choices: field ? [] : choices }
      results.set(report, value)
      return value
    }
  }, [analysis, committed.model, lease])
  const programFor = useRef(lookupProgram)
  programFor.current = lookupProgram
  const program = selected && !selected.report.paragraph && dynamic && (!liveText || liveText === 'program' || liveText === 'display')
    && selectedOverrides?.text === undefined && !lease.development?.running
    ? lookupProgram(selected.report) : undefined
  // Geometry and draft updates can rebuild the candidates for the same hit.
  // Match the data address in the same source, never the caption or object reference.
  const programField = program?.field ?? (chosenField && program?.choices.find(choice =>
    choice.id === chosenField.id && choice.key === chosenField.key &&
    choice.file.path === chosenField.file.path && choice.file.text === chosenField.file.text))
  const finishInline = (value: string, retainSelection?: boolean): Promise<string | null> => {
    if (inlineSubmitting.current) return inlineSubmitting.current.result
    const target = selectedTarget.current, broker = controller.current
    if (!target || target.report.kind !== 'text' || !broker) return Promise.resolve(value)
    const inputSource = latestSource.current
    textDrafts.change(target, inputSource, value)
    const complete = () => {
      // A double click in playback owns just this input. Retire its selection
      // on completion unless a toolbar action or another hit is taking over.
      if (!editModeRef.current && retainSelection === undefined) { broker.clearSelection(); return }
      // A handoff retires the input without selecting its old address again.
      // The controller publishes the next target after this owner has settled.
      broker.setContentEditing(false)
      if (retainSelection === false) { contentEditingRef.current = false; setContentEditing(false) }
    }
    if (value === inputText(target.report)) { complete(); return Promise.resolve(value) }
    const field = target.report.handle === selected?.report.handle && programField
    const viteText = lease.development?.running && target.report.jsxCall && target.resolved.status === 'editable'
      && target.resolved.locator.authoring && !target.report.observedText
    if (target.report.observedText && (target !== selected || !field || !('observed' in field) || stale
      || target.resolved.status !== 'editable' || target.resolved.locator.revision !== committed.revision)) {
      setIssue('未能确认这处文字的当前来源，输入已保留。请重新选择文字。')
      return Promise.resolve(null)
    }
    if (!field && program?.choices.length && liveText !== 'display') {
      setIssue('这处文字有多个可能来源。请在工具条选择程序数据，输入已保留。')
      return Promise.resolve(null)
    }
    const submit = async (): Promise<string | null> => {
      let destination = target, submitted = value
      for (;;) {
        let revision: number | undefined
        if (viteText) {
          const edited = await editInlineViteText(lease, target.report, submitted)
          if (!edited) {
            setIssue('未能定位这次调用的独立文字。输入已保留，请刷新当前稿或在“改源文字”中核对来源。')
            return null
          }
          setEditedModule(edited)
          onModuleEdit?.(edited)
          broker.patch({ handle: target.report.handle, kind: 'text', expected: target.report.rawText, value: submitted })
        } else if (field) {
          if (target.report.observedText && !await broker.currentWriter(target)) break
          const result = await commitProgramEdit(committed, lease, field.file, 'label' in field
            ? { kind: 'field', id: field.id, key: field.key, value: submitted } : { field, value: submitted }, true)
          if (result.notice) setIssue(result.notice)
          if (result.reload) setStale(true)
        } else {
          const result = await broker.editText(submitted, destination)
          if (result.status === 'rejected' && result.detail) { setIssue(result.detail); return null }
          if (result.status === 'rejected') break
          revision = result.revision
        }
        // More input can arrive while the document is accepting the previous
        // value. Keep the editor alive and use only its newly confirmed address.
        if (inlineSubmitting.current === pending && pending.composing)
          await new Promise<void>(resume => { pending.resume = resume })
        if (pending.value === submitted) {
          textDrafts.applied(target, inputSource, submitted)
          if (inlineSubmitting.current === pending) complete()
          return submitted
        }
        const current = selectedTarget.current
        if (inlineSubmitting.current !== pending || !current || current.report.handle !== target.report.handle
          || inputText(current.report) !== submitted || current.resolved.status !== 'editable'
          || current.resolved.locator.revision !== revision) break
        destination = current
        submitted = pending.value
      }
      if (inlineSubmitting.current === pending) setIssue('这处文字尚未应用，原稿已保留；可重新定位，其他内容可继续编辑。')
      return null
    }
    const pending: InlineSubmission = { target, source: inputSource, value, composing: false,
      result: textDrafts.submitInline(target, inputSource, submit).catch(() => {
        if (inlineSubmitting.current === pending) setIssue('这处文字尚未应用，原稿已保留；可稍后重试或在源码中修改。')
        return null
      }).finally(() => { if (inlineSubmitting.current === pending) inlineSubmitting.current = null }) }
    inlineSubmitting.current = pending
    return pending.result
  }
  finishInlineRef.current = async (value, retain) => (await finishInline(value, retain)) !== null
  const canReadPage = active && frameReady && !stale && !modeIssue
  const pagesReady = canReadPage && editMode && !modePending
  const inner = useHtmlInnerPages(frame, lease.loadId, canReadPage, committed.revision, setIssue, pagesReady)
  const usesSections = pagesReady && pageCount > 0 && (!inner.items.length || inner.items[0].kind === 'heading')
  const sections = useMemo(() => {
    if (!usesSections) return
    const result = inspectDOMPages(source, undefined, 'sections')
    return result?.kind === 'sections' && result.pages.length === pageCount ? result.pages : undefined
  }, [usesSections, source, pageCount])
  const entries = sections ? sections.map((p, i) => ({ kind: 'sections' as const, title: p.title, active: i === page }))
    : pagesReady ? inner.items : []
  useLayoutEffect(() => {
    if (!active) return
    return () => workbenchSelection.setHtmlFocus(committed.documentId, null)
  }, [active, committed.documentId])
  useLayoutEffect(() => {
    if (!active) return
    const { documentId, epoch, revision } = committed
    if (!canReadPage) { workbenchSelection.setHtmlFocus(documentId, null); return }
    const current = inner.page
    const probe = pickedLocation ?? inspectedProbe
    const location = probe ? { probe } : fieldSelection ? { target: fieldSelection } : undefined
    // A DOM observation supplements an exact field when available. It never
    // turns a runtime-only element into a source range or broadens a write.
    workbenchSelection.setHtmlFocus(documentId, {
      epoch, revision,
      page: pageCount > 1 && (!current || current.count === 1)
        ? { index: page, count: pageCount, title: current?.title || '当前页', text: current?.text }
        : current ?? { index: 0, count: 1, title: '当前页' },
      ...(objectFocus ? { element: objectFocus }
        : location && { element: { label: htmlElementLabel(location), location: htmlLocationQuote(location).slice(0, 8192) } }),
    })
  }, [active, canReadPage, committed, inner.page, pageCount, page, inspectedProbe, pickedLocation, fieldSelection, objectFocus])
  const leavePageSelection = () => {
    controller.current?.clearSelection()
    setHand(false)
    setInspecting(false)
  }
  const locatePage = async (index: number) => {
    const instance = controller.current
    const current = selectedTarget.current
    if (contentEditingRef.current && current?.report.kind === 'text' &&
        !await finishInlineRef.current(textDrafts.find(current, source)?.value ?? inputText(current.report), false)) return
    if (instance !== controller.current) return
    leavePageSelection()
    if (sections) instance?.navigate(index)
    else await inner.locate(index)
  }
  const setEditing = async (next: boolean) => {
    if (inlineComposing) return
    // The mode button is disabled during the switch. Return history shortcuts
    // to the pane before that blur, without taking focus on a later frame ACK.
    if (!next) container.current?.focus({ preventScroll: true })
    const target = selectedTarget.current
    if (contentEditingRef.current && target?.report.kind === 'text') { const value = textDrafts.find(target, source)?.value ?? inputText(target.report); await finishInline(value) }
    // A failed field remains in its document draft owner; it does not own the
    // preview mode. The business program is enabled only after the real ACK.
    editModeRef.current = next; setModeIssue(null); setModePending(true); setSelected(null); controller.current?.setEditMode(next)
  }
  const departing = composition?.leftPage ? composition : null
  const inlineTarget = departing?.target ?? (contentEditing ? selected : null)
  const inlineSource = departing?.source ?? source
  const inlineDraft = inlineTarget?.report.kind === 'text' && inlineTarget.resolved.status === 'editable'
    ? textDrafts.find(inlineTarget, inlineSource) : undefined
  useLayoutEffect(() => {
    // Save and blur share one pending submission. The active field must
    // receive its preview patch before recovery retires its saved draft.
    // A hidden or stale frame has no current hit. Its static input can
    // still be recovered against the original source span.
    if (!programInput || !active || departing || !inlineDraft || stale && !liveText && !program) return
    programInput.current = () => inlineComposing ? Promise.resolve(false) : finishInlineRef.current(inlineDraft.value)
    return () => { programInput.current = null }
  }, [programInput, active, departing, inlineDraft, inlineComposing, stale, liveText, program])
  // A style or geometry override alone still allows a source-backed text edit.
  const displayOnly = selected?.report.kind === 'text' && selected.resolved.status === 'editable'
    && liveText !== 'source' && (Boolean(selected.resolved.locator.authoring) || selectedOverrides?.text !== undefined)
  const visibleDraftId = active && !departing && !issue ? inlineDraft?.id : undefined
  useLayoutEffect(() => {
    onInlineDraftChange?.(visibleDraftId)
    return () => onInlineDraftChange?.(undefined)
  }, [visibleDraftId, onInlineDraftChange])
  const editHint = hand ? '拖动画布，按 Esc 返回' : inspecting ? '拖动元素或图组，单击查看属性，按 Esc 退出'
    : editMode ? '双击编辑，Ctrl 多选，空白处拖动框选，完成编辑后恢复交互' : '点「编辑」拖对象，双击改字，拖图到段落旁绕排'
  const inlineRect = inlineTarget?.report.paragraph?.rect ?? inlineTarget?.report.rect
  const inlineBox = inlineRect && { left: canvas.left + inlineRect.x * canvas.scale,
    top: canvas.top + inlineRect.y * canvas.scale, transform: `scale(${canvas.scale})`, transformOrigin: 'top left' }
  const dynamicBox = selected?.report.scriptCreated && selected.report.live
  const canTransform = Boolean(!canvasDrag.frame && selected?.report.geometry && selectedBox && selected.resolved.status === 'editable'
    && selected.report.authoring?.authorKey && (!dynamicBox || selected.report.liveBox?.movable))
  const canRotate = canTransform && (!dynamicBox || selected?.report.liveBox?.rotatable)
  const handlePosition = (handle: FreeResizeHandle) => {
    const corners = selectedBox?.points
    if (!corners) return { left: -5, top: -5 }
    const indexes = { nw: [0, 0], n: [0, 1], ne: [1, 1], e: [1, 2], se: [2, 2], s: [2, 3], sw: [3, 3], w: [3, 0] }[handle]
    const a = corners[indexes[0]!]!, b = corners[indexes[1]!]!
    // Keep the whole handle outside the text. A handle over the last glyph
    // can intercept the second press of a double click on a short line.
    const outward = (to: number, direction: number) => {
      const x = corners[to]!.x - corners[0]!.x, y = corners[to]!.y - corners[0]!.y
      const factor = direction * 6 / (Math.hypot(x, y) || 1)
      return { x: x * factor, y: y * factor }
    }
    const u = outward(1, handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0)
    const v = outward(3, handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0)
    return { left: (a.x + b.x) / 2 - 5 + u.x + v.x, top: (a.y + b.y) / 2 - 5 + u.y + v.y }
  }
  const handleCursor = (handle: FreeResizeHandle) => {
    const point = handlePosition(handle), box = selectedBox
    if (!box) return 'default'
    const direction = Math.round(Math.atan2(point.top + 5 - box.height / 2, point.left + 5 - box.width / 2) / (Math.PI / 4))
    return `${['ew', 'nwse', 'ns', 'nesw'][(direction % 4 + 4) % 4]}-resize`
  }
  const finishContentEditing = () => {
    if (inlineComposing) return
    const target = selectedTarget.current
    if (target?.report.kind === 'text') void finishInline(textDrafts.find(target, source)?.value ?? inputText(target.report))
    else controller.current?.setContentEditing(false)
  }
  const prepareSelectedTarget = async () => {
    const captured = selectedTarget.current
    if (!captured) throw new Error('对象已变化，请重新选择。')
    const draft = textDrafts.find(captured, latestSource.current)?.value ?? inputText(captured.report)
    const value = contentEditingRef.current && captured.report.kind === 'text' ? await finishInline(draft, true) : draft
    if (value === null) throw new Error('文字尚未应用，输入已保留。')
    const current = selectedTarget.current
    if (!current || current.report.handle !== captured.report.handle) throw new Error('对象已变化，请重新选择；输入已保留。')
    if (inputText(current.report) !== value || current.resolved.status === 'editable' && current.resolved.locator.revision !== currentRevision.current) {
      const refreshed = await controller.current?.refreshSelectedTarget(current.report.paragraph ? current.report : { ...current.report, rawText: value })
      if (!refreshed || refreshed.resolved.status !== 'editable') throw new Error('源码已变化，请重新选择；输入已保留。')
      return refreshed
    }
    return current
  }
  const quickBar = (() => {
    if (!selectedBox || !canvas.viewport.ref.current) return null
    const rect = canvas.viewport.ref.current.getBoundingClientRect()
    return { anchor: { left: rect.left + selectedBox.left, top: rect.top + selectedBox.top, width: selectedBox.width, height: selectedBox.height },
      bounds: { left: Math.max(0, rect.left), top: Math.max(0, rect.top), right: Math.min(window.innerWidth, rect.right), bottom: Math.min(window.innerHeight, rect.bottom) } }
  })()
  const ownsSelectedClipboard = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const range = window.getSelection()
    const nativeRange = range?.toString() && container.current?.contains(range.anchorNode) && container.current.contains(range.focusNode)
    return active && editMode && !hand && !contentEditing && !inlineComposing && !event.defaultPrevented && !isEditorTextInputEvent(event.nativeEvent)
      && !nativeRange && selectedTarget.current?.report.kind === 'text'
  }
  const applySelectedText = (value: string) => {
    const captured = selectedTarget.current, broker = controller.current
    if (captured?.report.groupRect && !captured.report.paragraph) {
      setIssue('这段文字有多种格式，双击要修改的部分即可编辑。')
      return
    }
    const scope = clipboardScope.current
    if (!captured || !broker || captured.resolved.status !== 'editable' || captured.resolved.locator.liveText === 'none') return
    const perform = async () => {
      if (controller.current !== broker || !activeRef.current || clipboardScope.current !== scope) return
      const current = selectedTarget.current
      if (!editModeRef.current || contentEditingRef.current || current?.report.handle !== captured.report.handle || current.resolved.status !== 'editable') {
        setIssue('文字位置已变化，修改未应用；请重新选择。'); return
      }
      if (current.report.observedText || current.resolved.locator.liveText === 'program') { await finishInlineRef.current(value, true); return }
      const result = await broker.editText(value, current)
      if (result.status === 'rejected' && clipboardScope.current === scope) setIssue('文字位置已变化，修改未应用；请重新选择。')
    }
    // A cut receipt refreshes this same handle's formal revision. Preserve a
    // following paste until that existing controller handoff has completed.
    const pending = (clipboardWrite.current ? clipboardWrite.current.then(perform) : perform())
      .catch(error => { if (controller.current === broker && clipboardScope.current === scope) setIssue(error instanceof Error ? error.message : '文字修改未应用，请重试。') })
      .finally(() => { if (clipboardWrite.current === pending) clipboardWrite.current = null })
    clipboardWrite.current = pending
  }
  const copySelected = (event: ReactClipboardEvent<HTMLDivElement>, cut = false) => {
    if (!ownsSelectedClipboard(event)) return
    const captured = selectedTarget.current!
    if (cut && (captured.resolved.status !== 'editable' || captured.resolved.locator.liveText === 'none')) return
    // Clipboard storage must succeed before the canonical cut can remove text.
    try { event.clipboardData.setData('text/plain', captured.report.groupRect ? captured.report.displayText ?? captured.report.rawText : captured.report.rawText) }
    catch (error) { setIssue(error instanceof Error ? error.message : '未能写入剪贴板，文字保持不变。'); return }
    event.preventDefault(); event.stopPropagation()
    if (cut) applySelectedText('')
  }
  return <div ref={container} className="html-preview-pane" tabIndex={-1} onPointerMove={updateTransform} onPointerUp={event => void finishTransform(event)}
    onCopy={event => copySelected(event)} onCut={event => copySelected(event, true)} onPaste={event => {
      if (!ownsSelectedClipboard(event) || selectedTarget.current?.resolved.status !== 'editable' || liveText === 'none') return
      const text = event.clipboardData.getData('text/plain')
      if (!text) return
      event.preventDefault(); event.stopPropagation(); applySelectedText(text)
    }} onPointerCancel={cancelTransform} onBlur={() => {
      if (transform.current?.keyboard) cancelTransform()
    }} onKeyUp={event => {
      const current = transform.current
      if (!current?.keyboard || !event.key.startsWith('Arrow')) return
      event.preventDefault(); event.stopPropagation()
      void finishTransformAt({ ...current.keyboard, shift: false, alt: false }, current.pointerId)
    }} onKeyDown={event => {
      if (!active || event.defaultPrevented || inlineComposing || event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape' && hand) { event.preventDefault(); event.stopPropagation(); setHand(false); return }
      if (event.key === 'Escape' && marginDrag.current) { event.preventDefault(); event.stopPropagation(); cancelMarginDrag(); return }
      if (event.key === 'Escape' && transform.current) cancelTransform()
      if (hand || isEditorTextInputEvent(event.nativeEvent)) return
      if (editMode && canTransform && selected && !contentEditing && event.target === container.current
        && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.startsWith('Arrow')) {
        event.preventDefault(); event.stopPropagation()
        // Accumulate key repeats in unzoomed page pixels and commit on keyup,
        // so a held arrow is one undoable gesture.
        if (!transform.current) beginTransformAt({ x: 0, y: 0 }, -1, selected, 'drag')
        const current = transform.current
        if (!current || current.pointerId !== -1) return
        const point = current.keyboard ??= { x: 0, y: 0 }
        const step = event.shiftKey ? 10 : 1
        if (event.key === 'ArrowUp') point.y -= step
        if (event.key === 'ArrowDown') point.y += step
        if (event.key === 'ArrowLeft') point.x -= step
        if (event.key === 'ArrowRight') point.x += step
        current.started = true
        previewTransform({ ...point, shift: false, alt: false })
        return
      }
      const shortcut = editorShortcut(event)
      if (!editMode && (event.target !== container.current || shortcut !== 'undo' && shortcut !== 'redo')) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); controller.current?.clearSelection(); return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedTarget.current?.report.kind === 'text' && selectedTarget.current.resolved.status === 'editable') {
        event.preventDefault(); event.stopPropagation(); applySelectedText(''); return
      }
      if (shortcut === 'undo' || shortcut === 'redo') {
        event.preventDefault(); event.stopPropagation()
        if (shortcut === 'undo') onUndo(); else onRedo()
      } else if (shortcut === 'bold' || shortcut === 'italic' || shortcut === 'underline') {
        if (canFormatHtmlText(selectedTarget.current)) { event.preventDefault(); event.stopPropagation(); selectionCommands.current?.toggleFormat(shortcut) }
      } else if (shortcut === 'select-all' && selectedTarget.current?.report.kind === 'text' && selectedTarget.current.resolved.status === 'editable') {
        event.preventDefault(); event.stopPropagation()
        if (inlineEditor.current) inlineEditor.current.selectAll()
        else { selectAllOnEdit.current = true; controller.current?.beginContentEditing() }
      }
    }}>
    <div className="html-preview-pane__bars" role="toolbar" aria-label="HTML 分页">
      {toolbarLeading && <div className="document-toolbar html-document-editor__toolbar">{toolbarLeading}</div>}
      <div className="document-toolbar html-preview-pane__toolbar">
        <button type="button" title={hand ? '按 Esc 退出平移' : '拖动画布查看其他区域'} aria-label="平移画布" aria-pressed={hand}
          disabled={contentEditing || inspecting} onClick={() => setHand(!hand)}><Hand size={16} />平移</button>
        <button type="button" className="html-preview-pane__edit" aria-pressed={editMode} disabled={!frameReady || modePending || inlineComposing || Boolean(modeIssue)}
          title={editMode ? `完成编辑，恢复网页交互。${editHint}` : startWriting ? '切到源码输入文字或 HTML' : '双击普通文字可直接修改。要拖动对象或编辑控件，点此进入编辑模式。'}
          onClick={() => {
            setHand(false); setInspecting(false)
            if (!editModeRef.current && startWriting) startWriting()
            else void setEditing(!editModeRef.current)
          }}>{modePending ? '切换中…' : editMode ? <><Check className="html-preview-pane__detail" size={16} />完成编辑</> : <><Pencil size={15} />编辑</>}</button>
        <button ref={inspectorButton} type="button" aria-label="拾取元素" aria-pressed={inspecting} disabled={!canInspect || contentEditing}
          title={contentEditing || pendingSourceDraft || retainedDrafts.length ? '请先完成当前输入' : '拾取元素 · 直接调整容器、图形等元素，定位相关源码'}
          onClick={() => {
            controller.current?.clearSelection()
            setHand(false)
            setStructureOpen(false)
            setInspecting(value => !value)
          }}><MousePointer2 size={16} /><span>拾取<span className="html-preview-pane__detail">元素</span></span></button>
        <button type="button" aria-label="结构与样式" title="结构与样式" aria-pressed={structureOpen} onClick={() => { setHand(false); setInspecting(false); setStructureMounted(true); setStructureOpen(value => !value) }}>
          <PanelsTopLeft size={16} /><span>结构<span className="html-preview-pane__detail">与样式</span></span>
        </button>
        {pageCount > 1 && !entries.length && <div className="html-preview-pane__pages" role="group" aria-label="页面导航">
          <button type="button" disabled={page === 0} onClick={() => controller.current?.navigate(page - 1)}>上一页</button>
          <span>{page + 1} / {pageCount}</span>
          <button type="button" disabled={page >= pageCount - 1} onClick={() => controller.current?.navigate(page + 1)}>下一页</button>
        </div>}
        {historyApi && changesAvailable && <button type="button" disabled={pendingChanges}
          title="查看本次修改，单独恢复网页文字或位置" onClick={() => setShowChanges(true)}>
          <History className="html-preview-pane__detail" size={16} />本次修改
        </button>}
        <div className="html-preview-pane__display">
          <button type="button" aria-label="手机尺寸预览" aria-pressed={phone} disabled={canvasBusy}
            title={phone ? '返回桌面尺寸' : '手机尺寸预览（390 × 844）'}
            onClick={() => {
              controller.current?.clearSelection()
              canvas.fitToWindow()
              setPhone(value => !value)
            }}><Smartphone size={16} /><span className="html-preview-pane__detail">手机</span></button>
          {canvas.controls}
          <details ref={moreMenu} className="html-preview-pane__more" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }}>
            <summary aria-label="预览更多操作" title="更多预览操作和编辑提示"><MoreHorizontal size={17} /></summary>
            <div>
              <button type="button" aria-describedby={reloadHint} onClick={() => {
                const menu = moreMenu.current
                if (menu) {
                  menu.open = false
                  menu.querySelector('summary')?.focus({ preventScroll: true })
                }
                refreshPreservingView()
              }}><RotateCw size={15} />重新加载预览</button>
              <span id={reloadHint}>会重置网页运行进度，保留文档修改和未发送的输入。</span>
              <button type="button" disabled={canvasBusy || openingTouch} onClick={() => void showTouch()}>
                <Smartphone size={15} />触摸试用</button>
              <span>在独立窗口用鼠标模拟手机触摸。保留最近一次触摸位置，可用助手的“选区”附图。关窗清空试用进度。</span>
              <span role="status">{editHint}</span>
            </div>
          </details>
        </div>
      </div>
    </div>
    <HtmlPageStrip source={source} items={entries} disabled={!pagesReady || inlineComposing || pendingSourceDraft || !!committed.humanEditingBlocked}
      onLocate={i => void locatePage(i)} onChange={async next => {
        await commitHtmlSource(committed, next, documents)
        leavePageSelection()
      }} />
    {showChanges && historyApi && <HtmlChangesDialog api={historyApi} snapshot={committed} source={source}
      liveTarget={selected && (liveText === 'source' || liveText === 'display') && !selected.report.authoring?.record.scope?.['html:frame']
        && selected.report.live?.text === selected.report.rawText
        ? selected.report.live : undefined}
      disabled={pendingChanges} onClose={() => setShowChanges(false)} onLocate={onRevealSource}
      onRestore={async next => { await commitHtmlSource(committed, next, historyApi) }} />}
    {ambiguous && <span className="html-preview-pane__notice" role="status">分页结构不明确，按连续页面预览。</span>}
    {responsiveNotice && <p role="status" className="html-preview-pane__notice">{responsiveNotice}</p>}
    {editedModule && <p role="status" className="html-preview-pane__notice">
      已改到 {editedModule.name} 当前稿。{onModuleEdit && '点“保存网页和脚本”一起保存。'}在源码标签撤销，导出时选择“构建当前稿”。
      {onOpenDocument && <button type="button" onClick={() => void onOpenDocument(editedModule.path)}>打开源码</button>}
      <button type="button" onClick={() => setEditedModule(undefined)}>知道了</button>
    </p>}
    {!!detached.length && <details className="html-preview-pane__notice">
      <summary>{detached.length} 处旧手改仍保留在文档中，尚未写入网页正文。展开核对</summary>
      {detached.map((text, i) => <p key={i}>{text || '（空文字）'}</p>)}
    </details>}
    <DismissibleError className="html-preview-pane__notice" message={issue} onDismiss={() => setIssue(null)} />
    {modeIssue ? <DismissibleError className="html-preview-pane__notice" message={modeIssue}>
      <button type="button" onClick={refreshPreservingView}>重新连接预览</button>
    </DismissibleError> : !frameReady && <p role="status" className="html-preview-pane__notice">
      正在连接预览…
      <button type="button" onClick={refreshPreservingView}>重新连接预览</button>
    </p>}
    <DismissibleError className="html-preview-pane__notice" message={reloadIssue}>
      <button type="button" onClick={refreshPreservingView}>重试预览</button>
    </DismissibleError>
    {entryUpdate && frameReady && <p role="status" className="html-preview-pane__notice">
      {entryUpdate === 'styles' ? '入口样式已修改。点“更新样式”可保留当前交互。'
        : '入口已修改，预览仍在运行上一版。点“刷新当前稿”载入新版本，页面输入和选择会重置。'}
    </p>}
    {stale && !inlineComposing && !contentEditing && <div role="status" className="html-preview-pane__notice">
      源码已从其他编辑入口变化。<button type="button" onClick={refreshPreservingView}>刷新预览</button>
    </div>}
    {scriptChanges.length > 0 && <div role="status" className="html-preview-pane__notice">
      {scriptChanges.map(item => item.name + ' ' + item.status).join('、')}，预览仍在运行旧版脚本。
      重新加载会重置页面内的计数、输入等运行状态，也可稍后从“更多”重载。
      <button type="button" onClick={refreshPreservingView}>重载并采用当前稿</button>
    </div>}
    {frameReady && !stale && (projectHint || diagnostics.length > 0) && <div className="html-preview-pane__notice html-preview-pane__diagnostics">
      <span role="status" title={diagnostics.join(' · ')}>预览提示　{projectHint && <>已识别 Vite 工程。当前直接预览 HTML，尚未接入开发服务。确认工程可信后，点“预览当前稿”加载工程。 </>}
        {diagnostics.join(' · ')}</span>
      <button type="button" aria-label="关闭预览提示" onClick={() => {
        if (projectHint) setDismissedProject(lease.loadId)
        setDiagnostics([])
      }}>关闭</button>
    </div>}
    <div className="html-preview-pane__workspace">
      <div className="html-preview-pane__body document-canvas" {...canvas.viewport}
        style={{ cursor: editMode && canInspect && !hand && !canvasBusy ? 'default' : undefined }}
        onPointerDownCapture={trackMargin} onPointerMoveCapture={trackMargin} onPointerUpCapture={trackMargin}
        onPointerCancelCapture={trackMargin} onLostPointerCaptureCapture={trackMargin}>
        {marginBox && Math.max(marginBox.width, marginBox.height) >= 4 && <div data-html-marquee="" style={{ ...marginBox, position: 'absolute', pointerEvents: 'none',
          boxSizing: 'border-box', border: '1px dashed #187569', background: '#209a891a', zIndex: 10 }} />}
        <iframe ref={frame} data-document-id={committed.documentId} data-epoch={committed.epoch}
          data-revision={canReadPage ? lease.revision : undefined} data-linked-source-version={lease.linkedSourceVersion} title="HTML 预览" src={lease.url} sandbox={previewSandbox} referrerPolicy="no-referrer"
          allowFullScreen={source.includes('guoling/film')} onPointerDown={pickPreview} onDoubleClick={pickPreview}
          data-authoring-active={editMode || modePending || contentEditing || inspecting || hand || undefined}
          style={{ pointerEvents: hand || marginBox || modePending || modeIssue || gestureFrame && transform.current?.gesture.mode !== 'drag'
            ? 'none' : undefined, left: canvas.left, top: canvas.top,
            width: canvas.width, height: canvas.height, transform: `scale(${canvas.scale})` }}
          onLoad={() => controller.current?.frameLoaded()} onError={() => { setModePending(false); setModeIssue('预览未能加载。可重新连接或切换源码，文档和输入均保留。') }} />
        {active && startWriting && !hand && !inspecting && !stale && <button type="button"
          className="html-preview-empty" onClick={startWriting} aria-label="开始编写网页">
          <span><Pencil size={17} aria-hidden="true" />开始编写网页</span>
          <small>这页还是空白的。点此输入文字或粘贴 HTML。</small>
        </button>}
        {active && editMode && frameReady && !stale && <HtmlPinnedReferences key={lease.loadId}
          committed={committed} frame={frame} controller={controller} view={canvas} />}
        {imageDrop.overlay}
        {(inspecting || picked && !selected && !pickedLocation && editMode) && keepInspector && <HtmlElementInspector key={lease.loadId + ':' + committed.revision + ':' + pickSerial}
          initial={picked} frame={frame} view={canvas} analysis={analysis} committed={committed} lease={lease}
          onTextTarget={setInspectedText} onProbe={setInspectedProbe}
          close={() => {
            if (inspecting && container.current?.querySelector('.html-inspector:focus-within')) inspectorButton.current?.focus({ preventScroll: true })
            setInspecting(false)
            setPicked(undefined)
          }}
          continueWithAi={(revision, probe) => {
            setInspecting(false); setPicked(undefined)
            setAppliedSelection({ documentId: committed.documentId, epoch: committed.epoch, revision, probe })
          }}
          select={address => {
            const value = address ? { revision: committed.revision, source: address } : null
            locatedTarget.current = value ? targetStamp(value, lease.loadId) : null
            targetPublisher.current?.(value)
          }}
          reveal={onRevealSource ? address => { inspectorSource.current = address; onRevealSource(address) } : undefined} />}
        {objectFocus && objects && active && editMode && !hand && quickBar && <HtmlMultiSelection {...quickBar}
          objects={objects} canvas={canvas} onClear={() => controller.current?.clearSelection()}
          onPick={(point, intent, additive) => controller.current?.pickAt(point, intent, additive)}
          onPreview={changes => {
            try { controller.current?.previewVisual(changes && multiStyleEdits(objects, changes)) }
            catch (error) { controller.current?.previewVisual(null); setIssue(error instanceof Error ? error.message : String(error)) }
          }}
          onApply={async changes => {
            try {
              const result = await controller.current!.editVisual(multiStyleEdits(objects, changes))
              if (result.status === 'rejected') setIssue(result.detail || '所选对象已变化，请重新选择。')
            } catch (error) { controller.current?.previewVisual(null); setIssue(error instanceof Error ? error.message : String(error)) }
          }}>
          <HtmlLocationCardButton committed={committed} element={objectFocus} />
        </HtmlMultiSelection>}
        {selectedBox && !objects?.length && active && editMode && <div aria-label="HTML 对象选框"
          style={{ left: selectedBox.left, top: selectedBox.top, width: selectedBox.width, height: selectedBox.height,
            position: 'absolute', border: selectedBox.points ? undefined : '1px solid var(--accent)', pointerEvents: 'none', boxSizing: 'border-box', zIndex: 10 }}>
          {selectedBox.points && <svg width="100%" height="100%" style={{ position: 'absolute', overflow: 'visible' }} aria-hidden="true">
            <polygon points={selectedBox.points.map(point => `${point.x},${point.y}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1" />
          </svg>}
          {canTransform && !hand && !contentEditing && (['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map(handle => <button key={handle} type="button"
            aria-label={`缩放 HTML 对象 ${handle}`} onPointerDown={event => beginTransform(event, 'resize', handle)}
            onLostPointerCapture={() => { if (transform.current) cancelTransform() }}
            style={{ position: 'absolute', ...handlePosition(handle),
              width: 10, height: 10, padding: 0, border: '1px solid var(--accent)', background: 'var(--panel-bg)', pointerEvents: 'auto',
              cursor: handleCursor(handle), touchAction: 'none' }} />)}
          {canRotate && !hand && !contentEditing && <button type="button" aria-label="旋转 HTML 对象"
            title="拖动旋转，按住 Shift 每次 15°。选中对象后按方向键微调位置。"
            onPointerDown={event => beginTransform(event, 'rotate')}
            onLostPointerCapture={() => { if (transform.current) cancelTransform() }}
            style={{ position: 'absolute', left: handlePosition('se').left + 15, top: handlePosition('se').top + 5,
              width: 21, height: 21, display: 'grid', placeItems: 'center', borderRadius: '50%', color: 'white',
              background: 'var(--accent)', border: '1px solid var(--panel-bg)', padding: 0, pointerEvents: 'auto',
              cursor: 'grab', touchAction: 'none' }}><RotateCw size={13} /></button>}
        </div>}
        {quickBar && canvasDrag.toolbar?.(quickBar)}
        {pickedLocation && quickBar && !hand && <SelectionQuickBar {...quickBar} label="HTML 对象快捷工具条" selectionKey={String(pickSerial)}>
          <QuickBarLabel>画面对象</QuickBarLabel>
          <QuickBarButton label="查看元素来源" text="来源" icon={<CodeXml size={14} />}
            onClick={() => setInspecting(true)} />
          <HtmlLocationAiButton committed={committed} probe={pickedLocation} />
        </SelectionQuickBar>}
        {!canvasDrag.frame && selected && quickBar && active && (editMode || contentEditing) && !hand && !(contentEditing && selected.report.kind === 'image') && <HtmlSelectionToolbar
          partialSource={locatingPartialText} displayOnly={displayOnly && !programField} programField={programField?.key}
          programChoices={program?.choices} onChooseField={choice => { setChosenField(choice); setIssue(null) }}
          key={selected.report.handle} onOpenDocument={onOpenDocument && ((path, value) => {
            if (value !== undefined && selectedTarget.current?.report.handle === selected.report.handle)
              appliedJsx.current = { report: selected.report, value }
            return onOpenDocument(path)
          })} commands={selectionCommands} target={selected} committed={committed} lease={lease} {...quickBar} editing={contentEditing} composing={inlineComposing}
          onInspect={picked && canInspect ? () => { controller.current?.clearSelection(); setPicked(picked) } : undefined}
          selectDrawing={path => controller.current?.selectSource(path, 'image')}
          style={{ ...selected.report.textStyle, ...selected.report.authoring?.record.overrides.style, ...selectedOverrides?.style }}
          draft={contentEditing && !departing ? inlineDraft?.value : undefined}
          range={contentEditing && (!displayOnly || !!liveText) && selectedWord?.handle === selected.report.handle ? selectedWord.range : undefined}
          onEdit={() => contentEditing ? finishContentEditing() : controller.current?.beginContentEditing()} prepareTarget={prepareSelectedTarget}
          onStyle={async (patch, range) => {
            const target = await prepareSelectedTarget()
            if (range && (target.report.handle !== selectedWord?.handle || inputText(target.report) !== selectedWord.text))
              throw new Error('选中文字已变化，请重新选择。')
            return controller.current!.editStyle(patch, target, range)
          }} />}
        {inlineTarget?.report.kind === 'text' && inlineTarget.resolved.status === 'editable' && inlineBox && active && <div data-component-professional-editor="" aria-hidden={departing ? true : undefined}
          onSelect={event => {
            const editor = event.currentTarget, selection = editor.ownerDocument.getSelection()
            if (!selection?.rangeCount || departing) return
            const range = selection.getRangeAt(0)
            if (!editor.contains(range.commonAncestorContainer)) return
            const text = editor.textContent ?? '', length = range.toString().length
            if (!length || length === text.length) { setSelectedWord(undefined); return }
            // Capture before a font or color input takes focus. Pasting may
            // leave several text nodes inside the plain-text editor.
            const prefix = editor.ownerDocument.createRange()
            prefix.selectNodeContents(editor); prefix.setEnd(range.startContainer, range.startOffset)
            const from = prefix.toString().length
            setSelectedWord({ handle: inlineTarget.report.handle, text, range: { from, to: from + length } })
          }}
          style={{ ...inlineBox, position: 'absolute', zIndex: 20, pointerEvents: departing ? 'none' : 'auto', opacity: departing ? 0 : undefined }}>
          <CanvasPlainTextEditor key={inlineTarget.report.handle} editorRef={inlineEditor} presentation="inline" bounds={{ x: 0, y: 0, width: inlineRect!.width, height: inlineRect!.height }}
            onInlineHistoryChange={departing ? undefined : onInlineHistoryChange}
            onFormatShortcut={!departing && canFormatHtmlText(inlineTarget) ? format => selectionCommands.current?.toggleFormat(format) : undefined}
            multiline label="编辑此处文字" textStyle={inlineTarget.report.paragraph?.style ?? inlineTarget.report.textStyle}
            textRuns={inlineTarget.report.paragraph?.runs} selectionIntent={departing ? undefined : inlineSelection} initialCaret={inlineTarget.report.selection?.anchor}
            value={inlineSubmitting.current?.value ?? inlineDraft?.value ?? inputText(inlineTarget.report)}
            onDraftChange={(value, composing) => {
              setSelectedWord(undefined)
              setComposition(input => composing ? input ?? { target: inlineTarget, source: inlineSource, leftPage: false } : null)
              const pending = inlineSubmitting.current
              if (pending && !departing && pending.target.report.handle === inlineTarget.report.handle) {
                pending.value = value
                pending.composing = composing
                textDrafts.change(pending.target, pending.source, value, true)
                if (!composing) { pending.resume?.(); pending.resume = undefined }
              } else textDrafts.change(inlineTarget, inlineSource, value)
            }}
            onCommit={value => { if (!departing && selectedTarget.current?.report.handle === inlineTarget.report.handle) void finishInline(value) }}
            onCancel={finishContentEditing} />
        </div>}
        {selected && selectedBox && selected.report.kind !== 'text' && editMode && contentEditing && <HtmlLightEditOverlay target={selected} committed={committed} lease={lease} imageBox={selectedBox}
          key={selected.report.handle} active={active} onUndo={onUndo} onRedo={onRedo} onSave={onSave}
          pageLabel={entries.find(item => item.active)?.title ?? ('第 ' + (page + 1) + ' 页')}
          pageText={inner.page?.text?.slice(0, 3800)}
          onLayers={layers => controller.current!.editPictureLayers(layers, selected)}
          onHotspots={moves => controller.current!.editVisual(hotspotStyleEdits(selected.report, moves), selected)}
          position={{ left: selectedBox.left, top: selectedBox.top + selectedBox.height + 4 }}
          value={textDrafts.find(selected, source)?.value ?? selected.report.rawText}
          onValue={value => textDrafts.change(selected, source, value)}
          onText={async value => {
            const result = await controller.current!.editText(value)
            if (result.status === 'applied' || result.status === 'unchanged') textDrafts.applied(selected, source, value)
            return result
          }} onImage={image => controller.current!.editImage(image, selected)}
          onVideo={change => controller.current!.editVideo(change, selected)}
          onPreview={patch => controller.current?.previewVisual(patch && pictureStyleEdits(selected.report, patch))}
          onSvg={patch => controller.current!.editVisual(svgStyleEdits({ target: selected.report.live, svgPaint: selected.report.svgPaint }, patch), selected)}
          onStyle={patch => selected.report.live && !selected.report.authoring?.record.scope?.['html:frame']
            ? controller.current!.editVisual(pictureStyleEdits(selected.report, patch), selected)
            : controller.current!.editStyle(patch, selected)}
          onClose={() => {
            container.current?.focus({ preventScroll: true })
            controller.current?.setContentEditing(false)
          }} />}
      </div>
      {structureMounted && <Suspense fallback={structureOpen && active ? <p role="status">正在加载结构与样式…</p> : null}>
        <HtmlStructureEditor committed={committed} lease={lease} analysis={analysis} active={active && structureOpen} target={target ?? null}
          onScriptChange={refreshPreservingView} onOpenDocument={onOpenDocument}
          onTargetChange={(value, node, path) => {
            controller.current?.clearSelection()
            targetPublisher.current?.(value)
            if (path) controller.current?.selectSource(path, ['img', 'svg', 'canvas', 'video'].includes(node.name) ? 'image' : node.kind === 'text' ? 'text' : null, node.value)
          }}
          pendingDraft={pendingSourceDraft} beforeSourceEdit={async () => !retainedDrafts.length || await preserveTextDrafts?.() === true} loading={!frameReady} />
      </Suspense>}
    </div>
    <HtmlTimelineBar key={committed.epoch} broker={frameReady ? controller.current : null} committed={committed}
      analysis={analysis} documents={documents} disabled={!canInspect} report={setIssue} timelineInput={timelineInput} />
  </div>
}
