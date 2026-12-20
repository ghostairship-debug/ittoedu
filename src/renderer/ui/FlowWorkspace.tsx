import {mountFlowBodyResize} from './flow/flowBodyResize'
import {flowObjectCanWrap,prepareFlowObjectDrop,prepareFlowObjectFreeDrop,type FlowObjectDrop} from '../../core/course/courseFlowObjectDrop'
import { hostNavigationExplicitlyHidden } from '../../shared/contracts/playback-v1'
import { requestImageEdit } from '../editing/commands/objectContextMenu'
import { componentAuthorPaintStack, visibleComponentAuthorHit, type VisibleComponentAuthorHit } from '../components/componentAuthorHit'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CanvasViewControls, useCanvasHand } from './workspaces/CanvasViewControls'
import { ImageSafeAreaGuides } from './workspaces/ImageSafeAreaGuides'
import { useComponentAuthorInteraction, type AuthorElementPointer, type ComponentAuthorObjectPointer } from './workspaces/useComponentAuthorInteraction'
import type { ComponentEdit, ComponentFrame, CourseProjectV10, ComponentInstance, JsonValue } from '../../shared/contracts/component-platform'
import { owningContainer, componentDefinitionBuiltinKey, componentContainerForInstance, isComponentVisibleAtSurface, resolveComponentPresentation } from '../../shared/contracts/component-platform/project'
import { createFlowInlineStyleDefaults } from './flow/flowInlineStyleDefaults'
import { createFlowObjectVersions } from './flow/flowObjectVersions'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { renderDocumentText } from '../../shared/document/render'
import type { FlowTextContent } from '../../shared/document/content'
import { imageDataSchema, type ImageData } from '../../components/image/data'
import { useAssetObjectUrls } from './useAssetObjectUrls'
import { FlowMediaCropEditor } from './flow/FlowMediaCropEditor'
import { FlowMediaCaptionEditor } from './flow/FlowMediaCaptionEditor'
import { FlowBlockQuickActions, FlowBlockQuickMenu, flowBlockCommands, type FlowMediaKind } from './flow/FlowBlockQuickActions'
import type { FlowMediaToolPort } from './flow/flowMediaCommands'
import { patchCourseFlowMediaLayout, replaceCourseMediaAtTarget } from '../media/commitCourseMediaAuthoring'
import { capturedCourseViewIsCurrent, settleCourseComponentInput, type CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { DocumentContextSelection, DocumentSelection } from '../../shared/document/ports'
import { serializeDocumentMarkdown, type MarkdownDocument } from '../../shared/document/markdown'
import type { DocumentOperation } from '../document/editorSession'
import type { FlowParagraphBlockRect } from '../../shared/flowParagraphAnchors'
import { flowParagraphAnchorAt, flowParagraphAnchoredFrame } from '../../shared/flowParagraphAnchors'
import { isViewportComponent, projectTeacherControllerInstances, restoreTeacherControllerFrameEdits, createTeacherControllerHudGeometry, teacherControllerReferenceSize, type TeacherControllerHudGeometry } from '../../shared/teacherControllerViewportGeometry'
import { createFlowReadingNavigation, observeFlowReading } from '../../shared/flowReading'
import { resolveFlowChapterEntry } from '../../shared/flowChapterEntry'
import { FLOW_BODY_CSS, flowPaperPadding, flowScrollPadding, flowPaperMaxWidth, resolveFlowBodyWidth } from '../../shared/flowBodyPresentation'
import { resolveComponentBackground, resolveComponentSurfaceBackground } from '../../shared/contracts/component-platform/project'
import { ComponentBackgroundPaint } from '../components/ComponentBackgroundPaint'
import { resolveComponentOuterPresentation, applyComponentPresentationStyle } from '../../shared/componentPresentation'
import { SharedDocumentEditor, type SharedDocumentEditorHandle } from '../document'
import { prepareDocumentSelection, prepareDocumentTextEdit, requestDocumentSelection, type DocumentSelectionAdapter } from '../document/documentSelectionCommands'
import { createFlowBlockPaint } from './flow/flowBlockPaint'
import { observeFlowParagraphLayout, measureFlowParagraphLayout, flowFloatingModeEdits, flowContentClientMatrix, type FlowFloatingMode } from './flow/flowParagraphLayout'
import { flowPlacementEdits, flowReadingOrderEdits, flowBodyLayoutEdits } from '../../core/course/courseFlowEdits'
import { prepareCourseFlowColumns } from '../../core/course/courseFlowLayoutEdits'
import { projectFlowDocument,flowDocumentBlock } from '../componentPlatform/surfaces/flow/documentProjection'
import { flowSurface } from '../componentPlatform/surfaces/flow/model'
import { useCourseV10Runtime } from '../components/CourseV10RuntimeView'
import { componentPaintStyle } from '../../shared/componentPaintStyle'
import { applyComponentPaintStyle } from '../../player/components/componentPlacementStyle'
import { PlaybackViewSession } from '../../player/playbackViewSession'
import { EDITOR_PAGE_INSETS, formatPageInsets } from '../../shared/pageFrame'
import { NativeSelectionContext } from '../workbench/NativeSelectionContext'
import { proEditorRailController } from './proEditorRailController'
import { SlideLayerSelectionOverlay } from './workspaces/SlideLayerSelectionOverlay'
import type { MenuCommand } from '../editing/commands/CommandMenu'
import { FreeTransformGesture, freeSurfaceTargets, type FreeResizeHandle } from '../componentPlatform/surfaces/slide'
import { hitFreeGroupEdge, selectedFreeTargets, type FreeObjectTarget } from '../componentPlatform/surfaces/slide/targets'
import type { WorkspaceMediaDropHandler } from '../lessonWorkspace/workspaceMediaDrop'
import type { ImportedImageAsset } from '../project/assetManager'
import { selectActiveSlideContentEdit, useEditorStore } from '../store/editorStore'
import { captureCourseInstanceSelection, captureFlowSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { ElementAiButton } from '../workbench/elementCards/ElementAiCard'
import { TextAiButton } from '../workbench/elementCards/ElementTextCards'
import { frameContainsPoint, IDENTITY_MATRIX, invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix } from '../../core/components/geometry'
import { MIXED_GLOBAL_GEOMETRY, mixedGlobalGeometryEdits, type MixedGlobalGeometryRequest } from './workspaces/mixedGlobalGeometry'
import { WORKSPACE_MEDIA_DRAG_TYPE } from '../lessonWorkspace/workspaceMediaDrag'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { deliverWorkspaceMediaDrop } from '../lessonWorkspace/workspaceMediaDrop'
import { hasNativeMediaDrop, insertNativeMediaDrop } from '../app/useMediaImport'
import { insertComponentDefinitionAtTarget } from '../components/insertComponentPackages'
import type { DocumentContent } from '../../shared/document/content'
import type { DocumentResources } from '../../shared/document/resources'
import { createCourseDocumentClipboardContext, readCourseDocumentClipboardContext } from '../document/documentClipboardContext'
import { createFlowDocumentResourcePort, captureFlowPreparedDocumentResources,prepareFlowDocumentResourceTransaction, projectFlowPreparedResources, releaseFlowPreparedResources, retainedFlowPreparedResources, type FlowPreparedDocumentResources } from '../document/flowDocumentResources'
import { assertFlowStructureEditsAllowed, flowStructureDisabledReason } from '../authoring/flowStructureEdits'
import { registerFlowMenuCapture, registerFlowWorkspaceFlush, registerFlowWorkspaceDrain, registerFlowCaretFormat, registerFlowBlockFocus,
  registerFlowBlockSelection, captureFlowBlockFrame, type FlowBlockFocusRequest, type FlowMenuPageCapture } from '../document/flowWorkspaceRegistry'
import { flowFrameFromClientElement, flowPaperPoint, flowVisiblePaperRect } from './flow/flowOverlayPlacement'
import { allDocumentTextSlots, inlineComponentIds, documentInlineChildIds } from '../../shared/document/textInteraction'
import { FlowTextInteractionActions } from './flow/FlowTextInteractionActions'
import './flow/flowWorkspaceLayout.css'
import { mountComponentFlowToc } from '../../player/componentPlatform/flowToc'
import { settleRetainedContentInput, type RetainedContentInput } from '../authoring/acceptedContentInput'

export interface FlowWorkspaceProps {
  documentId: string
  project: CourseProjectV10
  surfaceId: string
  /** The parent canvas owns the frame, zoom and outer selection during direct text editing. */
  inline?: Parameters<SharedDocumentEditorHandle['focusAtClientPoint']>[0] & { scrollTop?: number; scrollLeft?: number }
  toolbarContainer?: HTMLElement | null
  viewControlsContainer?: HTMLElement | null
  readOnly?: boolean
  onDropWorkspaceMedia?: WorkspaceMediaDropHandler
  onSelectImageAsset(): Promise<ImportedImageAsset | null>
  onSelectMediaAsset?(kind: FlowMediaKind): Promise<ImportedImageAsset | null>
  onStatus?(message: string): void
}

// The paper's border/shadow belongs to the editor shell. Body text, controls,
// component paint and explicit project backgrounds keep their actual paint order.
const flowPaintBlocks = (element: Element) => element.matches('.flow-paper,[data-flow-content-selection]') ? false : undefined
const componentDropMime = 'application/x-courseware-element'

function flowAffordanceHost(element: HTMLElement): HTMLElement | null {
  // The reading carrier is outside ProseMirror's managed DOM. Paper and
  // viewport frames already provide their own stacking contexts.
  if (element.closest('.ProseMirror')) return element.closest('[data-flow-reading-paint]')
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hasAttribute('data-flow-overlay-id') || node.hasAttribute('data-flow-reading-paint')
      || node.dataset.componentPlacement === 'free' && node.style.transform && node.style.transform !== 'none') return node
  }
  return null
}

interface FlowCanvasPress {
  input: AuthorElementPointer
  latest: AuthorElementPointer
  capture: HTMLElement
  ended: boolean
  canceled: boolean
  instanceId?: string
  hit?: Promise<VisibleComponentAuthorHit | null>
}

interface FlowClientTarget {
  target: FreeObjectTarget
  element: HTMLElement
  origin: HTMLElement
  parentToOrigin: AffineMatrix
}

function flowClientTarget(target: FreeObjectTarget, element: HTMLElement, origin: HTMLElement): FlowClientTarget | null {
  const matrix = flowContentClientMatrix(element), originMatrix = flowContentClientMatrix(origin)
  if (!matrix || !originMatrix) return null
  const parentToClient = multiplyMatrices(matrix, invertMatrix(target.frame.transform))
  return { target: { ...target, parentToSurface: parentToClient }, element, origin,
    parentToOrigin: multiplyMatrices(invertMatrix(originMatrix), parentToClient) }
}

function freezeFlowPointer(event: React.PointerEvent<HTMLElement>): AuthorElementPointer {
  return { ...event, currentTarget: event.currentTarget, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() }
}

function flowFloatingFrame(instance: ComponentInstance, frame: ComponentFrame, paperWidth: number, rects: readonly FlowParagraphBlockRect[]): ComponentFrame {
  const placement = instance.flowPlacement
  if (placement?.space !== 'paper' || !placement.paragraphAnchor) return frame
  const anchored = flowParagraphAnchoredFrame(placement.paragraphAnchor, { x: frame.transform[4], y: frame.transform[5], width: frame.width, height: frame.height }, paperWidth, rects)
  return anchored ? { ...frame, transform: [frame.transform[0], frame.transform[1], frame.transform[2], frame.transform[3], anchored.x, anchored.y] } : frame
}

function flowFloatingFrameEdits(project: CourseProjectV10, id: string, displayed: ComponentFrame, shown: ComponentFrame,
  paperWidth: number, rects: readonly FlowParagraphBlockRect[]): ComponentEdit[] {
  if (shown.width === displayed.width && shown.height === displayed.height && shown.transform.every((value, index) => value === displayed.transform[index])) return []
  const instance = project.instances[id], stored = instance?.frame
  if (!stored) return []
  const moved = shown.transform[4] !== displayed.transform[4] || shown.transform[5] !== displayed.transform[5]
  const next: ComponentFrame = { ...stored, ...shown, transform: moved ? shown.transform
    : [shown.transform[0], shown.transform[1], shown.transform[2], shown.transform[3], stored.transform[4], stored.transform[5]] }
  const placement = instance.flowPlacement, owner = owningContainer(project, id)
  const surfaceId = owner?.kind === 'instance' && owner.instanceId
  if (!placement || !surfaceId || project.instances[surfaceId]?.container?.kind !== 'flow') return [{ type: 'frame.set', instanceId: id, frame: next }]
  const anchor = moved && placement.space === 'paper' && placement.paragraphAnchor
    ? flowParagraphAnchorAt({ x: next.transform[4], y: next.transform[5], width: next.width, height: next.height }, paperWidth, rects) : undefined
  return flowPlacementEdits(project, id, { kind: 'overlay', surfaceId, frame: next, placement: anchor ? { ...placement, paragraphAnchor: anchor } : placement })
}

/** Original paper/editor/chrome, projected directly from V10. The shared editor keeps text focus and IME. */
export function FlowWorkspace({ documentId, project, surfaceId, inline, toolbarContainer, viewControlsContainer, readOnly = false, onDropWorkspaceMedia, onSelectImageAsset, onSelectMediaAsset, onStatus }: FlowWorkspaceProps) {
  const runtime = useCourseV10Runtime()
  const bridge = useEditorStore(state => state.courseBridge)
  const inPlace = Boolean(inline)
  // A Flow body has no presentation states. Only the command addresses the
  // child surface. The bridge retains the current page, state and selection.
  const captureBodyTarget = (detached = false) => {
    const target = detached ? bridge.captureTarget(documentId) : bridge.captureOwnedTarget(documentId)
    return inPlace ? { ...target, surfaceId, activeStateId: null } : target
  }
  const interactionSelection = useEditorStore(state => state.courseView.activeDocumentId === documentId ? state.courseView.interactionSelection : null)
  const kernel = useEditorStore(state => state.courseKernel)
  const editingScope = useEditorStore(state => state.editingScope)
  const globalEditing = !readOnly && editingScope === 'global'
  const mimeTypes = useMemo(() => Object.fromEntries(Object.values(project.assets).map(asset => [asset.id, asset.mimeType ?? 'application/octet-stream'])), [project.assets])
  const assetUrls = useAssetObjectUrls(runtime.resources.assets, mimeTypes)
  const draft = useEditorStore(state => state.flowDocumentDrafts?.[documentId])
  const setDraft = useEditorStore(state => state.setFlowDocumentDraft)
  const setFlowContextSelection = useEditorStore(state => state.setFlowContextSelection)
  const editingInstance = useEditorStore(state => state.flowEditingInstance)
  const contentDraft = useEditorStore(state => {
    const edit = selectActiveSlideContentEdit(state)
    return edit?.target.documentId === documentId && edit.target.surfaceId === surfaceId ? edit : null
  })
  const beginContentEdit = useEditorStore(state => state.beginSlideDataEdit)
  const commitContentEdit = useEditorStore(state => state.commitSlideContentEdit)
  const surface = flowSurface(project, surfaceId)
  const layout = surface.flow?.layout ?? { widthMode: 'reading', readingWidth: 860, wideContentWidth: 1100 }
  const editor = useRef<SharedDocumentEditorHandle>(null), paper = useRef<HTMLElement>(null), scroll = useRef<HTMLDivElement>(null)
  const paperPointer = useRef<{ x: number; y: number } | null>(null)
  const objectPointer = useRef<{ instanceId: string; x: number; y: number } | null>(null)
  const canvasPress = useRef<FlowCanvasPress | null>(null)
  const lastCanvasHit = useRef<{ hit: VisibleComponentAuthorHit; x: number; y: number } | null>(null)
  const workspace=useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!workspace.current || inPlace || globalEditing || surface.flow?.layout.toc === 'hidden' || readOnly && hostNavigationExplicitlyHidden(project.playback)) return
    const navigation = runtime.navigation.editorPort()
    const toc = mountComponentFlowToc(workspace.current, surfaceId, project.rootIds.includes(surfaceId) ? navigation : navigation.forContainer?.(surfaceId) ?? navigation, {
      beforeNavigate: () => commitContentEdit(), onError: onStatus,
    })
    return () => toc.destroy()
  }, [inPlace, surfaceId, surface.flow?.layout.toc, runtime.navigation, commitContentEdit, onStatus, globalEditing, readOnly, project.playback?.hostNavigation])
  const observationMount=useRef<HTMLDivElement>(null),observationRoot=useRef<HTMLDivElement>(null),observationContent=useRef<HTMLDivElement>(null)
  const viewSession=useRef<PlaybackViewSession|null>(null)
  // A retiring portal must not mount the next page's editor and consume its chapter selection.
  const viewOwner = useMemo(() => ({ documentId, surfaceId, inPlace, world: runtime.world }), [documentId, surfaceId, inPlace, runtime.world])
  const [mountedView, setMountedView] = useState<{ owner: typeof viewOwner; host: HTMLElement } | null>(null)
  const observationHost = mountedView?.owner === viewOwner ? mountedView.host : null
  const readBaseScale = () => viewSession.current?.fitScale(surfaceId) ?? 1
  const readContentScale = () => {
    if (inPlace && workspace.current) {
      const matrix = flowContentClientMatrix(workspace.current)
      if (matrix) return Math.hypot(matrix[0], matrix[1])
    }
    return readBaseScale() * (viewSession.current?.state.zoom ?? 1)
  }
  const [viewport,setViewport]=useState({width:0,height:0})
  const [viewZoom, setViewZoom] = useState(1)
  const panTool = useCanvasHand(surfaceId, !readOnly)
  const viewControls = <CanvasViewControls {...panTool} zoom={viewZoom}
    changeZoom={delta => viewSession.current?.zoomTo(viewZoom + delta)} reset={() => viewSession.current?.reset()} />
  const [paperMinimumHeight, setPaperMinimumHeight] = useState(0)
  const [layoutBody, setLayoutBody] = useState<HTMLElement | null>(null)
  const [multiPreview, setMultiPreview] = useState<Readonly<Record<string, ComponentFrame>>>({})
  const [, refreshMultiSelection] = useState(0)
  const multiGesture = useRef<{
    captured: CapturedCourseTarget; pointerId: number; owner: HTMLElement; start: { x: number; y: number }; moved: boolean
    targets: { client: FlowClientTarget; gesture: FreeTransformGesture }[]
  } | null>(null)
  const [controllerPreview, setControllerPreview] = useState<Record<string, ComponentFrame>>({})
  const controllerGesture = useRef<{ pointerId: number; start: { x: number; y: number }; moved: boolean; captured: CapturedCourseTarget;
    capture: HTMLDivElement; original: CourseProjectV10; display: CourseProjectV10; viewport: TeacherControllerHudGeometry; offset: { x: number; y: number }; value: FreeTransformGesture; edits: ComponentEdit[] } | null>(null)
  const [, refreshNavigation] = useState(0)
  useEffect(() => runtime.navigation.subscribe?.(() => refreshNavigation(value => value + 1)), [runtime.navigation])
  useEffect(() => runtime.navigation.subscribePlacement?.(() => refreshNavigation(value => value + 1)), [runtime.navigation])
  const [formatHost, setFormatHost] = useState<HTMLDivElement | null>(null)
  const [formatHeight, setFormatHeight] = useState(0)
  useLayoutEffect(() => {
    if (inPlace || toolbarContainer || !formatHost) { setFormatHeight(0); return }
    const measure = () => setFormatHeight(formatHost.childElementCount ? Math.ceil(formatHost.getBoundingClientRect().height) + 8 : 0)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(formatHost)
    return () => observer.disconnect()
  }, [inPlace, toolbarContainer, formatHost])
  const [error, setError] = useState<string | null>(null)
  const [imageEditing, setImageEditing] = useState(false)
  const forwardFloatingPointer = (detail: Omit<ComponentAuthorObjectPointer, 'localPoint'>, point: { x: number; y: number }) => {
    const target = runtime.world.targetElement?.(detail.instanceId)?.closest('[data-flow-overlay-id]')
      ?? workspace.current?.querySelector(`[data-flow-overlay-id="${CSS.escape(detail.instanceId)}"]`)
    if (!target) return false
    target.dispatchEvent(new CustomEvent('flow-object-pointer', { detail: { ...detail, point,
      modifiers: { shift: detail.shiftKey, alt: detail.altKey, ctrl: detail.ctrlKey, meta: detail.metaKey } } }))
    return true
  }
  const authorInteraction = useComponentAuthorInteraction({ root: workspace, documentId, surfaceId,
    enabled: !readOnly && !inPlace, contextKey: globalEditing ? 'global' : 'body', selectImage: onSelectImageAsset, report: setError,
    affordanceHost: flowAffordanceHost,
    onObjectPointer: (detail, point) => {
      if (detail.phase && detail.pointerId !== undefined && flowDocumentBlock(project, surfaceId, detail.instanceId)) editor.current?.objectPointer({
        blockId: detail.instanceId, phase: detail.phase, pointerId: detail.pointerId, point, button: detail.button, modifiers: { shift: detail.shiftKey, alt: detail.altKey, ctrl: detail.ctrlKey, meta: detail.metaKey },
      })
      else if (detail.phase && detail.pointerId !== undefined) forwardFloatingPointer(detail, point)
    } })
  const selectedAuthorSpot = runtime.selectedInstanceIds.length === 1
    && authorInteraction.selectedSpot?.instanceId === runtime.selectedInstanceIds[0] ? authorInteraction.selectedSpot : undefined
  const contentOnlyBounds = selectedAuthorSpot && !authorInteraction.authorTarget ? authorInteraction.authorBounds() : null
  const [selection, setSelection] = useState<DocumentSelection | null>(null)
  const [crop, setCrop] = useState<{ target: CapturedCourseTarget; instance: ComponentInstance; data: ImageData } | null>(null)
  const [caption, setCaption] = useState<{ content: FlowTextContent; confirm(value: FlowTextContent): Promise<void>; cancel(): void } | null>(null)
  const [paperLayout, setPaperLayout] = useState<{ width: number; rects: readonly FlowParagraphBlockRect[] }>({ width: 0, rects: [] })
  const containerRoots = useRef(new Map<string, { root: ReturnType<typeof createRoot>; project: CourseProjectV10; render: typeof runtime.renderContainer; place(project: CourseProjectV10): void }>())
  const mediaSource = useWorkspaceMediaSource()
  const latest = useRef({ project, surfaceId, documentId, selection, runtime, mediaSource, globalEditing, readOnly })
  latest.current = { project, surfaceId, documentId, selection, runtime, mediaSource, globalEditing, readOnly }
  useLayoutEffect(() => {
    for (const [id, entry] of containerRoots.current) if (project.instances[id]?.container && (entry.project !== project || entry.render !== runtime.renderContainer)) {
      entry.project = project; entry.render = runtime.renderContainer; entry.place(project)
      entry.root.render(<>{entry.render(id, project, 'flow')}</>)
    }
  }, [project, runtime.renderContainer])
  const document = useMemo(() => projectFlowDocument(project, surfaceId), [project, surfaceId])
  // An empty Flow has no text position. Give PM a stable input line in its
  // projection only. The first actual input creates the formal block.
  const emptyBody = inPlace && !document.content.blocks.length
  const firstLine = useMemo(() => emptyBody ? crypto.randomUUID() : null, [documentId, surfaceId, emptyBody])
  const editorDocument = useMemo<MarkdownDocument>(() => firstLine
    ? { ...document, content: { blocks: [{ id: firstLine, type: 'paragraph', content: { inlines: [] } }] } }
    : document, [document, firstLine])
  const readObjectVersions = useMemo(() => createFlowObjectVersions(), [documentId, surfaceId])
  const objectVersions = useMemo(() => readObjectVersions(project, document.content.blocks, layout, paperLayout.width, surfaceId),
    [readObjectVersions, project, document, layout, paperLayout.width, surfaceId])
  const readInlineDefaults = useMemo(() => createFlowInlineStyleDefaults(), [documentId, surfaceId])
  const inlineDefaults = useMemo(() => readInlineDefaults(project, document.content.blocks), [readInlineDefaults, project, document])
  const renderReadingGroup = (instanceId: string, wrapper: HTMLElement, contentDOM: HTMLElement) => {
    const instance = project.instances[instanceId]
    if (!instance) return
    const presentation = resolveComponentOuterPresentation(project, instance, {
      placement: 'flow', purpose: 'author', inlineSize: paperLayout.width, flowLayout: layout,
    })
    wrapper.dataset.componentInstance = instanceId
    wrapper.dataset.componentFlowId = instanceId
    wrapper.dataset.componentPlacement = 'flow'
    applyComponentPaintStyle(wrapper, instance, project.definitions[instance.definitionId])
    applyComponentPresentationStyle(wrapper, { ...presentation.outerStyle, ...(instance.visible === false ? { display: 'none' } : {}) })
    // The PM contentDOM is the direct native layout holder. PM owns every child.
    applyComponentPresentationStyle(contentDOM, { ...presentation.childrenStyle, pointerEvents: 'auto' })
    runtime.onTargetElement(instanceId, wrapper)
  }
  useLayoutEffect(()=>{
    const mount=observationMount.current;if(!mount)return
    if (viewOwner.inPlace) {
      setMountedView({ owner: viewOwner, host: mount })
      // React removes the portal before the document editor's passive cleanup
      // releases its NodeViews. Park only this retiring body's live roots first.
      return () => viewOwner.world.beforeProjectionRemoval(mount)
    }
    const session=new PlaybackViewSession();viewSession.current=session
    setMountedView({ owner: viewOwner, host: session.mount(mount) })
    return()=>{viewSession.current=null;session.destroy()}
  },[viewOwner])
  const focusedBody = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!inline || !layoutBody || !editor.current || readOnly || focusedBody.current === layoutBody) return
    focusedBody.current = layoutBody
    if (scroll.current) {
      scroll.current.scrollTop = inline.scrollTop ?? 0
      scroll.current.scrollLeft = inline.scrollLeft ?? 0
    }
    if (!editor.current.focusAtClientPoint(inline)) {
      const last = editorDocument.content.blocks.at(-1)
      if (firstLine) editor.current.focusBlock(firstLine)
      else if (last?.type === 'paragraph') editor.current.focusEndParagraph()
      else if (last) editor.current.focusBlock(last.id)
    }
  }, [inline, layoutBody, readOnly, editorDocument, firstLine])
  useLayoutEffect(()=>{
    const session=viewSession.current,root=observationRoot.current,content=observationContent.current
    if(!observationHost || !root || !content)return
    if (!session) {
      runtime.onTargetElement(surfaceId, content)
      return () => runtime.onTargetElement(surfaceId, null, content)
    }
    session.register({id:surfaceId,kind:'flow',root,content,onObservationChange:()=>root.style.setProperty('--flow-observation-transform',content.style.transform),fitViewport:()=>{
      const shell=workspace.current?.closest<HTMLElement>('.workspace')
      return shell && shell.clientWidth > 0 && shell.clientHeight > 0
        ? {width:shell.clientWidth,height:shell.clientHeight}:session.state.viewport
    }});session.activate(surfaceId)
    root.style.setProperty('--flow-observation-transform',content.style.transform)
    // The formal Flow target owns the same live content/scroll projection used
    // by reading and runtime geometry. Child registrations alone omit this basis.
    runtime.onTargetElement(surfaceId, content)
    const view = runtime.containerViewState?.(surfaceId), element = scroll.current
    if (view) {
      if (view.zoom !== undefined) session.zoomTo(view.zoom)
      if (view.pan) session.panTo(view.pan)
      if (element) { element.scrollTop = view.scrollTop ?? 0; element.scrollLeft = view.scrollLeft ?? 0 }
    }
    const readingBody = () => paper.current?.querySelector<HTMLElement>('.ProseMirror')
    const readingTarget = (id: string) => paper.current?.querySelector<HTMLElement>(`[data-flow-block-id="${CSS.escape(id)}"],[data-component-instance="${CSS.escape(id)}"]`)
    const reading = createFlowReadingNavigation(() => {
      const body = readingBody(), host = scroll.current
      return body && host ? { scroll: host, body } : null
    }, (id, kind) => readingTarget(kind === 'chapter' ? resolveFlowChapterEntry(latest.current.project, surfaceId, id) : id))
    const release=runtime.registerObservation(surfaceId,{readZoom:()=>session.state.zoom,setZoom:zoom=>session.zoomTo(zoom),reset:()=>{
      reading.goToInstance(null)
      session.reset()
    },...reading})
    const unsubscribe=session.subscribe(()=>{
      setViewZoom(session.state.zoom)
      runtime.navigation.changed()
      const element=paper.current;if(!element)return
      const scale = session.fitScale(surfaceId) * session.state.zoom
      const next={width:element.getBoundingClientRect().width/scale,rects:measureFlowParagraphLayout(element,scale)}
      setPaperLayout(previous=>JSON.stringify(previous)===JSON.stringify(next) ? previous:next)
    })
    runtime.navigation.changed()
    return()=>{
      if (view) {
        const observation = session.state
        view.zoom = observation.zoom; view.pan = observation.pan
        if (element) { view.scrollTop = element.scrollTop; view.scrollLeft = element.scrollLeft }
      }
      unsubscribe();release();reading.dispose()
      runtime.onTargetElement(surfaceId, null, content)
    }
  },[observationHost,surfaceId,runtime.registerObservation,runtime.navigation,runtime.containerViewState,runtime.onTargetElement])
  useEffect(() => {
    const host = scroll.current
    if (host && layoutBody) return observeFlowReading(host, layoutBody, runtime.navigation.changed)
  }, [observationHost, layoutBody, runtime.navigation])
  useLayoutEffect(()=>{viewSession.current?.refreshBounds()},[project.revision,paperLayout,viewport,observationHost])
  useLayoutEffect(() => { setPaperMinimumHeight(0) }, [documentId, surfaceId])
  useLayoutEffect(() => {
    if (!inPlace && !readOnly && scroll.current) setPaperMinimumHeight(height => Math.max(height, scroll.current!.clientHeight * 2))
  }, [documentId, surfaceId, inPlace, readOnly, viewport, viewZoom, observationHost])
  useLayoutEffect(()=>{
    const element=workspace.current;if(!element)return
    const measure=()=>setViewport(previous=>{const next={width:element.clientWidth,height:Math.max(0,element.clientHeight-formatHeight)};return previous.width===next.width && previous.height===next.height ? previous:next})
    measure();const observer=new ResizeObserver(measure);observer.observe(element);return()=>observer.disconnect()
  },[formatHeight])
  useEffect(() => {
    if (editingInstance?.documentId === documentId && flowDocumentBlock(project,surfaceId,editingInstance.instanceId)) editor.current?.focusBlock(editingInstance.instanceId)
  }, [editingInstance, documentId, surfaceId])
  const preparedResources = useRef<readonly FlowPreparedDocumentResources[]>(draft?.surfaceId === surfaceId ? draft.preparedResources ?? [] : [])
  if (draft?.surfaceId === surfaceId && draft.preparedResources?.length) preparedResources.current = [...new Set([...preparedResources.current,...draft.preparedResources])]
  const composition = useRef<{ target: CapturedCourseTarget; next: MarkdownDocument | null; operation?: DocumentOperation; pending: ((accepted: boolean) => void)[] } | null>(null)
  const submissionSequence = useRef(0), appliedPreparations = useRef(new WeakSet<object>())
  type FlowInputValue = { document: MarkdownDocument; rangeProjection: DocumentOperation['rangeProjection']; prepared: readonly unknown[] }
  const failedInput = useRef<(RetainedContentInput<FlowInputValue> & { prepared: readonly FlowPreparedDocumentResources[] }) | undefined>(undefined)
  const releaseAccepted = (batches: readonly FlowPreparedDocumentResources[]) => {
    batches.forEach(batch => appliedPreparations.current.add(batch))
    releaseFlowPreparedResources(batches)
    preparedResources.current = preparedResources.current.filter(batch => !batches.includes(batch))
  }
  const settleBeforeExit = async () => {
    const previous = failedInput.current
    if (!previous) return true
    const outcome = await settleCourseComponentInput(previous.error)
    if (outcome === 'pending') return false
    if (outcome === 'applied') releaseAccepted(previous.prepared)
    if (failedInput.current === previous) failedInput.current = undefined
    return true
  }
  const preserveRejectedDraft=(target:CapturedCourseTarget,source:string,failure:unknown)=>{
    const message=failure instanceof Error ? failure.message:String(failure)
    setError(message)
    setDraft({surfaceId:target.surfaceId!,revision:target.project.revision,source,composing:false,preparedResources:retainedFlowPreparedResources(target,preparedResources.current),diagnostics:[{message,offset:0,endOffset:0,line:1,column:1}]},target.documentId)
  }
  const submitCaptured = async (next: MarkdownDocument, operation: DocumentOperation, target: CapturedCourseTarget): Promise<boolean> => {
    const sequence = ++submissionSequence.current
    const submittedSource = serializeDocumentMarkdown(next, 'flow')
    const value: FlowInputValue = { document: next, rangeProjection: operation.rangeProjection,
      prepared: operation.preparedResourceBatches ?? (operation.preparedResources === undefined ? [] : [operation.preparedResources]) }
    const current = () => {
      if (sequence !== submissionSequence.current || composition.current) return false
      const raw = useEditorStore.getState().flowDocumentDrafts?.[target.documentId]
      return !raw || raw.surfaceId !== target.surfaceId || raw.source === submittedSource
    }
    const complete = () => { if (current()) { setError(null); setDraft(null, target.documentId, target.surfaceId) } }
    const previous = failedInput.current
    if (previous) {
      try {
        const resolution = await settleRetainedContentInput(previous, value, bridge)
        if (resolution.outcome === 'pending') {
          if (current()) preserveRejectedDraft(target, serializeDocumentMarkdown(next, 'flow'), previous.error)
          return false
        }
        if (failedInput.current === previous) failedInput.current = undefined
        if (resolution.outcome === 'applied') {
          releaseAccepted(previous.prepared)
          target = resolution.target
          if (resolution.sameValue) { complete(); return true }
        } else target = previous.target
      } catch (failure) {
        if (current()) preserveRejectedDraft(target, serializeDocumentMarkdown(next, 'flow'), failure)
        return false
      }
    }
    let command: RetainedContentInput['command'] | undefined, prepared: readonly FlowPreparedDocumentResources[] = []
    try {
      if (target.surfaceId !== surfaceId) throw new Error('正文页面已切换，请重新编辑')
      const resources = [...new Set([...retainedFlowPreparedResources(target,preparedResources.current),
        ...value.prepared.filter(batch => !batch || typeof batch !== 'object' || !appliedPreparations.current.has(batch))])]
      const planned = prepareFlowDocumentResourceTransaction(target, surfaceId, next.content.blocks, resources, operation.rangeProjection, operation.changedBlockIds)
      assertFlowStructureEditsAllowed(target.editingProject, planned.edits, true)
      target = planned.target; prepared = planned.prepared
      command = bridge.capture(planned.edits, target, planned.readPaths)
      if (planned.edits.length) await bridge.editCaptured(command, operation.historyGroup)
      releaseAccepted(prepared)
      complete(); return true
    } catch (failure) {
      if (current()) preserveRejectedDraft(target, serializeDocumentMarkdown(next, 'flow'), failure)
      const retained = { error: failure, target, command: command ?? bridge.capture([], target), value, prepared }
      try {
        const resolution = await settleRetainedContentInput(retained, value, bridge)
        if (resolution.outcome === 'applied') { releaseAccepted(prepared); complete(); return true }
        if (resolution.outcome === 'pending' || !failedInput.current) failedInput.current = retained
      } catch {
        failedInput.current = retained
      }
      return false
    }
  }
  const submit = (next: MarkdownDocument, operation: DocumentOperation): Promise<boolean> => {
    const pending = composition.current
    if (pending) {
      pending.next = next; pending.operation = operation
      return new Promise(resolve => pending.pending.push(resolve))
    }
    try { return submitCaptured(next, operation, captureBodyTarget()) }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); return Promise.resolve(false) }
  }
  const flush = useCallback(() => {
    if (composition.current) return { ok: false, reason: '请完成当前中文输入后保存。' }
    const result = editor.current?.flush()
    if (result && !result.ready) return { ok: false, reason: result.diagnostics[0]?.message ?? '正文草稿尚未完成' }
    return { ok: true }
  }, [])
  const drain = useCallback(async () => {
    if (composition.current) return { ok: false, reason: '请完成当前中文输入后保存。' }
    const result = await editor.current?.drain()
    if (!result || result.ready) return { ok: true }
    const raw = useEditorStore.getState().flowDocumentDrafts?.[documentId]
    const preservable = editor.current?.canPreserveDraft() === true && raw?.surfaceId === surfaceId && raw.source === result.source
      && !raw.composing && !preparedResources.current.length
    return { ok: false, reason: result.diagnostics[0]?.message ?? '正文草稿尚未完成', preservable, surfaceId }
  }, [documentId, surfaceId])
  useEffect(() => registerFlowWorkspaceFlush(documentId, flush), [documentId, flush])
  useEffect(() => registerFlowWorkspaceDrain(documentId, drain), [documentId, drain])
  useEffect(() => registerFlowCaretFormat(documentId, style => editor.current?.applyInlineStyle(style) ?? false), [documentId])
  const paragraphObservation = useRef<{ stop: ReturnType<typeof observeFlowParagraphLayout>; paint: ReturnType<typeof createFlowBlockPaint> } | null>(null)
  useLayoutEffect(() => {
    const element = paper.current
    if (!element || !layoutBody) return
    const paint = createFlowBlockPaint(element, surfaceId, () => latest.current.project,
      (id, target) => latest.current.runtime.onTargetElement(id, target), update => editor.current?.paintProjection(update))
    const stop = observeFlowParagraphLayout(element, (rects, change) => {
      paint.retire(change.retired)
      const painted = new Set(paint.paint(change.paint))
      for (const target of change.moved) {
        const instance = latest.current.project.instances[target.dataset.flowBlockId!]
        if (instance && !instance.container && !painted.has(target))
          latest.current.runtime.onTargetElement(instance.id, target)
      }
      const nextLayout = { width: element.getBoundingClientRect().width / readContentScale(), rects }
      setPaperLayout(previous => previous.width === nextLayout.width && previous.rects === rects ? previous : nextLayout)
    }, readContentScale)
    paragraphObservation.current = { stop, paint }
    return () => { stop(); paint.destroy(); paragraphObservation.current = null }
  }, [documentId, surfaceId, layoutBody, observationHost])
  useLayoutEffect(() => {
    const observation = paragraphObservation.current
    const changed = observation?.paint.refresh()
    if (changed?.length) observation!.stop.invalidate(changed)
  }, [project])
  useEffect(() => {
    const capture = (captureInsertion = false): FlowMenuPageCapture => {
      const value = latest.current, scale=readContentScale(), width = (paper.current?.getBoundingClientRect().width ?? 0)/scale
      if (width <= 0) return { ok: false, reason: '正文尚未完成布局' }
      const paragraphRects = paper.current ? measureFlowParagraphLayout(paper.current,scale) : []
      const paperBox = paper.current?.getBoundingClientRect(), pointer = paperPointer.current
      const y = pointer && paperBox ? (pointer.y - paperBox.top) / scale : (scroll.current?.scrollTop ?? 0) + 28
      const selectedBlockId = value.runtime.selectedInstanceIds.find(id => flowDocumentBlock(value.project, value.surfaceId, id))
        ?? (value.selection?.kind === 'text' ? value.selection.head.blockId : null)
        ?? flowParagraphAnchorAt({ x: 36, y, width: 1, height: 1 }, width, paragraphRects)?.blockId ?? null
      let insertionSelection
      try { if (captureInsertion) insertionSelection = editor.current?.captureInsertionSelection(true) }
      catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) } }
      return { ok: true, documentId, epoch: bridge.read().documents.find(item => item.documentId === documentId)?.epoch,
        insertionSelection, projectId: value.project.id, revision: value.project.revision, locationId: surfaceId, surfaceId,
        generation: bridge.read().activation, selectedBlockId, selectionSignature: JSON.stringify(value.selection), paperWidth: width,
        bodyWidth: resolveFlowBodyWidth(layout, width), paragraphRects, paperViewport: flowVisiblePaperRect(paper.current, scroll.current),
        readFrame: id => flowFrameFromClientElement(value.runtime.world.contentElement(id) ?? value.runtime.world.targetElement(id), paper.current) }
    }
    return registerFlowMenuCapture(capture)
  }, [documentId, surfaceId, bridge, flush])
  useEffect(() => {
    if (inPlace || !observationHost) return
    const focus = (request: FlowBlockFocusRequest) => {
      const value = latest.current
      if (value.globalEditing || request.documentId !== documentId || request.surfaceId !== surfaceId || request.revision !== value.project.revision) return false
      const accepted = editor.current?.focusBlock(request.blockId) ?? false
      if (accepted) value.runtime.selectInstances([request.blockId], surfaceId)
      return accepted
    }
    const releaseFocus = registerFlowBlockFocus(focus)
    const releaseSelection = registerFlowBlockSelection(documentId, surfaceId, blockId => {
      if (latest.current.globalEditing || !latest.current.project.instances[blockId]) return false
      latest.current.runtime.selectInstances([blockId], surfaceId)
      editor.current?.selectBlock(blockId)
      paper.current?.querySelector<HTMLElement>(`[data-flow-block-id="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: 'nearest' })
      return true
    })
    return () => { releaseFocus(); releaseSelection() }
  }, [inPlace, documentId, surfaceId, project.revision, observationHost])
  // Gestures read the starting projection. The bridge detaches edits and their inputs at commit.
  const captureGestureTarget = () => captureBodyTarget()
  const edit = async (edits: ComponentEdit[], target = captureGestureTarget(), gesture = false) => {
    const ready = await drain()
    if (!ready.ok) { setError(ready.reason ?? '请先完成当前正文输入'); return }
    if (gesture && !capturedCourseViewIsCurrent(bridge.read(), target)) return
    try { assertFlowStructureEditsAllowed(target.editingProject, edits); await bridge.editCaptured(bridge.capture(edits,target)) }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const selectDocument = (value: DocumentSelection | null) => {
    if (latest.current.globalEditing) return
    setSelection(value)
    if (inPlace) return
    setFlowContextSelection(value)
    bridge.selectInteraction(documentId, value ? { kind: 'document', selection: value } : null, surfaceId)
  }
  const captureContextual = (): DocumentSelectionAdapter => {
    const current = bridge.read()
    const captured = { epoch: current.snapshot?.epoch, projectId: current.project?.id, activeStateId: inPlace ? null : current.activeStateId }
    return (snapshot, target) => {
    if (target.mode !== 'layout' || !target.selection) throw new Error('请回到正文选择内容后修改')
    if (snapshot.model.kind !== 'course-v10' || snapshot.epoch !== captured.epoch || snapshot.model.project.id !== captured.projectId
      || target.revision !== String(snapshot.revision)) throw new Error('正文选区已改变，请重新选择')
    if (target.selection.kind === 'text' || target.selection.kind === 'cells') return captureFlowSelection(snapshot, surfaceId, target, captured.activeStateId)
    const ids = [target.selection.blockId]
    return captureCourseInstanceSelection(snapshot, surfaceId, ids, target.label, captured.activeStateId)
    }
  }
  const contextual = async (target: DocumentContextSelection) => (await prepareDocumentSelection(documentId, target, captureContextual())).selection
  const clipboardContext = (_resources: DocumentResources, content: DocumentContent) => {
    const captured = captureFlowPreparedDocumentResources(captureBodyTarget(true),preparedResources.current)
    if (captured.surfaceId !== surfaceId) throw new Error('正文复制目标已切换')
    const roots: string[] = []
    const visit = (blocks: readonly import('../../shared/document/content').DocumentBlock[]) => {
      for (const block of blocks) {
        if (captured.project.instances[block.id]) roots.push(block.id)
        else if (block.type === 'section') visit(block.blocks)
        else if (block.type === 'course-instance' && block.blocks) visit(block.blocks)
      }
    }
    visit(content.blocks)
    return createCourseDocumentClipboardContext({ documentId: captured.documentId, project: captured.project, resources: captured.resources, roots })
  }
  const clipboardResourcePort = (context: unknown) => {
    const captured = captureBodyTarget(true)
    if (captured.surfaceId !== surfaceId) throw new Error('正文粘贴目标已切换')
    const source = readCourseDocumentClipboardContext(context)
    return createFlowDocumentResourcePort({ target: captured, source, pending: () => preparedResources.current,
      onPrepared: prepared => { preparedResources.current = [...preparedResources.current,prepared] },
      onDiscard: prepared => { preparedResources.current = preparedResources.current.filter(value=>value!==prepared) } })
  }
  const floating = globalEditing ? [] : surface.childIds.filter(id => project.instances[id]?.flowPlacement)
  const globals = project.rootIds.includes(surfaceId) || editingScope === 'global'
    ? [...project.global.underlay, ...project.global.overlay].filter(id=>isComponentVisibleAtSurface(project.instances[id],surfaceId)) : []
  const freeTargets = useMemo(() => freeSurfaceTargets(project, surfaceId), [project, surfaceId])
  const floatingRoots = new Set([...floating, ...globals])
  const isFloating = (id: string) => floatingRoots.has(id)
    || Boolean(freeTargets.find(target => target.instanceId === id)?.ancestors.some(parent => floatingRoots.has(parent)))
  const selectFloating = (id: string, extend = false) => {
    if (inPlace) return
    const selected = runtime.selectedInstanceIds.filter(isFloating)
    runtime.selectInstances(!extend ? [id] : selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id], surfaceId)
  }
  const multiTargets = interactionSelection?.kind === 'objects' && runtime.selectedInstanceIds.length > 1
    && runtime.selectedInstanceIds.every(isFloating) && runtime.selectedInstanceIds.every(id => !isViewportComponent(project, id))
    ? selectedFreeTargets(freeTargets, runtime.selectedInstanceIds).flatMap(target => {
      const element = runtime.world.targetElement?.(target.instanceId), root = element?.closest<HTMLElement>('[data-flow-overlay-id]')
      if (!element || !root?.parentElement) return []
      const frame = element === root ? flowFloatingFrame(project.instances[target.instanceId], target.frame, paperLayout.width, paperLayout.rects) : target.frame
      const client = flowClientTarget({ ...target, frame }, element, root.parentElement)
      return client ? [client] : []
    }) : []
  const multiSelection = multiTargets.length > 1
  const displayMultiTargets = multiGesture.current?.targets.flatMap(({ client }) => {
    const origin = flowContentClientMatrix(client.origin)
    return origin ? [{ ...client.target, frame: multiPreview[client.target.instanceId] ?? client.target.frame,
      parentToSurface: multiplyMatrices(origin, client.parentToOrigin) }] : []
  }) ?? multiTargets.map(client => client.target)
  const cancelMultiMove = useCallback(() => {
    const gesture = multiGesture.current
    if (!gesture) return
    multiGesture.current = null; setMultiPreview({})
    if (gesture.owner.hasPointerCapture?.(gesture.pointerId)) gesture.owner.releasePointerCapture(gesture.pointerId)
  }, [])
  useLayoutEffect(() => {
    const gesture = multiGesture.current
    if (gesture && (!multiSelection || !capturedCourseViewIsCurrent(bridge.read(), gesture.captured))) cancelMultiMove()
  })
  const moveMultiple = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = multiGesture.current, point = { x: event.clientX, y: event.clientY }
    if (!gesture || gesture.pointerId !== event.pointerId) return
    if (!capturedCourseViewIsCurrent(bridge.read(), gesture.captured)) { cancelMultiMove(); return }
    if (!gesture.moved && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 3) return
    gesture.moved = true
    const frames: Record<string, ComponentFrame> = {}
    for (const { client, gesture: movement } of gesture.targets) {
      const matrix = client.element.isConnected && flowContentClientMatrix(client.origin)
      if (!matrix || runtime.world.targetElement?.(client.target.instanceId) !== client.element) { cancelMultiMove(); return }
      const frame = movement.update(point, { shift: event.shiftKey, alt: event.altKey }, multiplyMatrices(matrix, client.parentToOrigin)).edits[0]
      if (frame?.type === 'frame.set' && frame.frame) frames[frame.instanceId] = frame.frame
    }
    setMultiPreview(frames)
    return frames
  }
  const teacherChrome = (id:string) => {
    return isViewportComponent(project, id)
  }
  const hudGeometry = createTeacherControllerHudGeometry({ referenceSize: teacherControllerReferenceSize(project), viewportRect: { x: 0, y: 0, width: Math.max(1, viewport.width), height: Math.max(1, viewport.height) } })
  useEffect(() => {
    const request = (event: Event) => {
      const input = (event as CustomEvent<MixedGlobalGeometryRequest>).detail
      if (!input || input.edits || input.documentId !== documentId || input.surfaceId !== surfaceId || !observationRoot.current?.isConnected || !observationContent.current) return
      const hudMatrix = flowContentClientMatrix(observationRoot.current), contentMatrix = flowContentClientMatrix(observationContent.current)
      if (!hudMatrix || !contentMatrix) return
      input.edits = mixedGlobalGeometryEdits(input.project, input.instanceIds, input.intent,
        multiplyMatrices(invertMatrix(hudMatrix), contentMatrix), hudGeometry, runtime.navigation)
    }
    window.addEventListener(MIXED_GLOBAL_GEOMETRY, request)
    return () => window.removeEventListener(MIXED_GLOBAL_GEOMETRY, request)
  }, [documentId, surfaceId, viewport.width, viewport.height, runtime.navigation, project])
  const controllerBaseProjection = projectTeacherControllerInstances(project, hudGeometry, runtime.navigation)
  const controllerProjection = Object.keys(controllerPreview).length ? { ...controllerBaseProjection,
    instances: Object.fromEntries(Object.entries(controllerBaseProjection.instances).map(([id, instance]) =>
      [id, controllerPreview[id] ? { ...instance, frame: controllerPreview[id] } : instance])) } : controllerBaseProjection
  const selectedControllerTargets = freeSurfaceTargets(controllerProjection, surfaceId).filter(target => interactionSelection?.kind !== 'author-field' && runtime.selectedInstanceIds.includes(target.instanceId)
    && teacherChrome(target.instanceId) && !flowStructureDisabledReason(project, target.instanceId))
  const controllerPointerMatrix = (): [number, number, number, number, number, number] => {
    const box = workspace.current?.getBoundingClientRect()
    return [1, 0, 0, 1, box?.left ?? 0, (box?.top ?? 0) + formatHeight]
  }
  const beginControllerResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const handle = event.target instanceof Element ? event.target.closest('[data-handle]')?.getAttribute('data-handle') : null
    if (readOnly || event.button !== 0 || !handle || !selectedControllerTargets.length) return
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId)
    controllerGesture.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, moved: false,
      capture: event.currentTarget, captured: captureGestureTarget(), original: project, display: controllerBaseProjection, viewport: hudGeometry,
      offset: runtime.navigation.placement?.() ?? { x: 0, y: 0 }, edits: [], value: new FreeTransformGesture({
        mode: handle === 'move' ? 'drag' : handle === 'rotate' ? 'rotate' : 'resize', handle: handle === 'rotate' || handle === 'move' ? undefined : handle as FreeResizeHandle,
        targets: selectedControllerTargets, pointer: { x: event.clientX, y: event.clientY }, surfaceToPointer: controllerPointerMatrix() }) }
  }
  const beginControllerDrag = (event: React.PointerEvent<HTMLDivElement>, instanceId: string) => {
    const targets = freeSurfaceTargets(controllerBaseProjection, surfaceId).filter(target => target.instanceId === instanceId)
    if (readOnly || event.button !== 0 || flowStructureDisabledReason(project, instanceId) || !targets.length) return
    event.preventDefault(); event.stopPropagation()
    controllerGesture.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, moved: false,
      capture: event.currentTarget, captured: captureGestureTarget(), original: project, display: controllerBaseProjection, viewport: hudGeometry,
      offset: runtime.navigation.placement?.() ?? { x: 0, y: 0 }, edits: [], value: new FreeTransformGesture({
        mode: 'drag', targets, pointer: { x: event.clientX, y: event.clientY }, surfaceToPointer: controllerPointerMatrix() }) }
  }
  const moveControllerResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = controllerGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    if (!gesture.moved && Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) < 3) return
    gesture.moved = true
    gesture.edits = gesture.value.update({ x: event.clientX, y: event.clientY }, { shift: event.shiftKey, alt: event.altKey }).edits
    setControllerPreview(Object.fromEntries(gesture.edits.flatMap(value => value.type === 'frame.set' && value.frame ? [[value.instanceId, value.frame]] : [])))
  }
  const finishControllerResize = (event: React.PointerEvent<HTMLDivElement>, cancel = false) => {
    const gesture = controllerGesture.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    if (!cancel) moveControllerResize(event)
    controllerGesture.current = null; setControllerPreview({})
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (!cancel && gesture.moved && gesture.edits.length) void edit(restoreTeacherControllerFrameEdits(gesture.edits, gesture.original,
      gesture.display, gesture.viewport, gesture.offset, runtime.navigation), gesture.captured)
  }
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      const gesture = controllerGesture.current
      if (event.key !== 'Escape' || !gesture) return
      event.preventDefault(); controllerGesture.current = null; setControllerPreview({})
      if (gesture.capture.hasPointerCapture?.(gesture.pointerId)) gesture.capture.releasePointerCapture(gesture.pointerId)
    }
    window.addEventListener('keydown', cancel, true)
    return () => { window.removeEventListener('keydown', cancel, true); const gesture = controllerGesture.current; controllerGesture.current = null; if (gesture?.capture.hasPointerCapture?.(gesture.pointerId)) gesture.capture.releasePointerCapture(gesture.pointerId) }
  }, [])
  const mediaKind = (instance: ComponentInstance,owner=project): FlowMediaKind | undefined => {
    const key = componentDefinitionBuiltinKey(owner.definitions[instance.definitionId])
    return key && ['guoling.image','guoling.video','guoling.audio'].includes(key) ? key.slice(8) as FlowMediaKind : undefined
  }
  const actions = (id: string) => {
    const target = { ...captureBodyTarget(true), instanceId:id, instanceIds:[id] }
    const instance = target.editingProject.instances[id]
    if (!instance) return null
    const kind = mediaKind(instance,target.editingProject)
    const structureDisabledReason = flowStructureDisabledReason(target.editingProject, id)
    const commit = async (edits: ComponentEdit[]) => {
      assertFlowStructureEditsAllowed(target.editingProject, edits)
      await kernel.editCaptured(kernel.capture(edits, target))
    }
    const safe = (promise: Promise<unknown>) => { void promise.catch(failure => setError(String(failure))) }
    const replace = () => {
      const picker = onSelectMediaAsset && kind ? onSelectMediaAsset(kind) : kind === 'image' ? onSelectImageAsset() : Promise.reject(new Error('媒体选择入口尚未接入'))
      void picker.then(item => { if (item) safe(replaceCourseMediaAtTarget(kernel,target,item)) }).catch(failure => setError(String(failure)))
    }
    const slide = componentContainerForInstance(target.editingProject, surfaceId)
    const commands = {
      moveToSlide: slide?.kind === 'slide' && instance.frame && flowObjectCanWrap(target.editingProject, id)
        ? () => safe((async () => {
          const ready = await drain()
          if (!ready.ok) throw new Error(ready.reason)
          const captured = captureBodyTarget()
          if (captured.surfaceId !== surfaceId) throw new Error('正文范围已改变')
          const edits = prepareFlowObjectFreeDrop(captured.editingProject, id, { kind: 'instance', instanceId: slide.id })
          assertFlowStructureEditsAllowed(captured.editingProject, edits)
          await bridge.editCaptured(bridge.capture(edits, captured), crypto.randomUUID())
          bridge.selectInstances(documentId, [id], slide.id, null)
        })()) : undefined,
      moveSelectedBlock(direction: 'up'|'down') {
        const edits = flowReadingOrderEdits(target.editingProject, id, direction)
        if (edits.length) safe(commit(edits))
      },
      deleteSelectedBlocks() { safe(commit([{type:'instance.remove',instanceId:id}])) },
    }
    const tools: FlowMediaToolPort | undefined = kind ? {
      openCrop: () => setCrop({target,instance,data:imageDataSchema.parse(instance.data)}),
      patchMedia: patch => {
        const pending = Promise.resolve().then(() => {
          if ((patch.width !== undefined || patch.wrap !== undefined) && structureDisabledReason) throw new Error(structureDisabledReason)
          return patchCourseFlowMediaLayout(kernel,target,id,patch)
        })
        safe(pending);return pending
      },
      openCaption: (content,draft) => {
        const opened = {content:content ?? {inlines:[]},confirm: async (value: FlowTextContent) => {
          await draft.confirm(value)
          setCaption(current => current === opened ? null : current)
        },cancel: () => {draft.cancel();setCaption(current => current === opened ? null : current)}}
        setCaption(opened)
      },
      convertToOverlay: () => {
        const frame = captureFlowBlockFrame(target, id)
        if (!frame) { setError('暂时无法读取对象在纸面的位置'); return }
        return safe(commit(flowPlacementEdits(target.editingProject, id, { kind: 'overlay', surfaceId, frame,
          placement: { space: 'paper', plane: 'overlay' }, origin: 'quickbar' })).then(() => selectFloating(id)))
      },
    } : undefined
    return { block:{instance,mediaKind:kind,structureDisabledReason},commands,replaceMedia:replace,mediaTools:tools,
      openProperties: () => {
        runtime.selectInstances([id], surfaceId)
        const state = useEditorStore.getState()
        state.setActiveTab('properties'); proEditorRailController.open('properties')
      } }
  }
  const background = resolveComponentSurfaceBackground(project,surface)
  const readPaperOffset = () => {
    const paperBox = paper.current?.getBoundingClientRect(), contentBox = observationContent.current?.getBoundingClientRect()
    const scale = readContentScale()
    return { x: paperBox && contentBox ? (paperBox.left - contentBox.left) / scale : 0,
      y: paperBox && contentBox ? (paperBox.top - contentBox.top) / scale : 0 }
  }
  const beginRegisteredSpot = authorInteraction.beginRegisteredSpot
  const sendCanvasPointer = (press: FlowCanvasPress, phase: 'start' | 'update' | 'end' | 'cancel', event: AuthorElementPointer) => {
    const instanceId = press.instanceId
    if (!instanceId) return false
    return forwardFloatingPointer({ instanceId, phase, pointerId: event.pointerId, button: event.button,
      shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey }, { x: event.clientX, y: event.clientY })
  }
  const trackCanvasPress = (event: React.PointerEvent<HTMLDivElement>, phase: 'update' | 'end' | 'cancel') => {
    const press = canvasPress.current
    if (!press || press.input.pointerId !== event.pointerId || press.ended) return
    press.latest = freezeFlowPointer(event)
    press.ended = phase !== 'update'; press.canceled = phase === 'cancel'
    if (press.instanceId) {
      sendCanvasPointer(press, phase, press.latest)
      if (press.ended) canvasPress.current = null
    }
    if (press.canceled) canvasPress.current = null
  }
  useEffect(() => {
    const cancel = () => {
      const press = canvasPress.current
      canvasPress.current = null; lastCanvasHit.current = null; cancelMultiMove()
      if (!press) return
      sendCanvasPointer(press, 'cancel', press.latest)
      if (press.capture.hasPointerCapture?.(press.input.pointerId)) press.capture.releasePointerCapture(press.input.pointerId)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel() }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true); cancel() }
  }, [documentId, surfaceId, readOnly, globalEditing, cancelMultiMove])
  const beginCanvasPress = (event: React.PointerEvent<HTMLDivElement>, target: Element) => {
    const root = workspace.current
    if (readOnly || contentDraft?.composing || !root?.contains(target) || event.button !== 0
      || target.closest('[data-handle],[data-component-professional-editor],.text-edit-toolbar,.selection-quick-bar,.canvas-view-controls,.document-block-handle,[data-flow-body-resize]')) return false
    const point = { x: event.clientX, y: event.clientY }
    const elements = componentAuthorPaintStack(root, point)
    const painter = elements.find(element => flowPaintBlocks(element) !== false)
    const owner = painter?.closest<HTMLElement>('[data-component-instance]')
    const ordinaryBodyHit = painter?.localName !== 'iframe' && owner?.closest('.ProseMirror') && owner.contains(target) && !target.closest('[data-flow-overlay-id]')
    if (ordinaryBodyHit) return false
    const visibleGroups = freeTargets.flatMap(group => {
      if (!group.ordinaryGroup || !isFloating(group.instanceId)) return []
      const element = runtime.world.targetElement?.(group.instanceId)
      const matrix = element?.getClientRects().length && flowContentClientMatrix(element)
      return matrix ? [{ ...group, parentToSurface: multiplyMatrices(matrix, invertMatrix(group.frame.transform)) }] : []
    })
    const groupEdge = hitFreeGroupEdge(visibleGroups, point)
    if (!owner && (!groupEdge || painter && !painter.closest('[data-component-background-paint]'))) return false

    event.preventDefault(); event.stopPropagation()
    const input = freezeFlowPointer(event), capture = event.currentTarget
    const press: FlowCanvasPress = { input, latest: input, capture, ended: false, canceled: false }
    const context = bridge.read()
    canvasPress.current = press
    capture.setPointerCapture?.(event.pointerId)
    press.hit = visibleComponentAuthorHit(root, point, id => runtime.world.contentElement?.(id), { elements, blocks: flowPaintBlocks }).then(hit => {
      if (canvasPress.current !== press || press.canceled || !root.isConnected) return null
      const current = bridge.read()
      if (current.activation !== context.activation || current.surfaceId !== context.surfaceId || current.activeStateId !== context.activeStateId
        || current.snapshot?.epoch !== context.snapshot?.epoch || current.editingContainerId !== context.editingContainerId) {
        canvasPress.current = null
        return null
      }
      const resolvedHit = hit ?? (groupEdge ? { instanceId: groupEdge.instanceId, authorKey: null } : null)
      if (resolvedHit) {
        lastCanvasHit.current = { hit: resolvedHit, ...point }
        if (authorInteraction.pointerFromElement({ ...input, released: press.ended, finalPointer: press.latest }, resolvedHit)) {
          canvasPress.current = null
          return resolvedHit
        }
        press.instanceId = resolvedHit.inlineChild?.instanceId ?? resolvedHit.instanceId
        if (sendCanvasPointer(press, 'start', input)) {
          sendCanvasPointer(press, press.ended ? 'end' : 'update', press.latest)
          if (press.ended) canvasPress.current = null
          return resolvedHit
        }
        const block = flowDocumentBlock(project, surfaceId, press.instanceId)
        if (block) editor.current?.selectBlock(press.instanceId)
        else runtime.selectInstances([press.instanceId], surfaceId)
      } else runtime.selectInstances([], surfaceId)
      canvasPress.current = null
      if (capture.hasPointerCapture?.(input.pointerId)) capture.releasePointerCapture(input.pointerId)
      return resolvedHit
    }).catch(failure => {
      if (canvasPress.current !== press) return null
      canvasPress.current = null
      if (capture.hasPointerCapture?.(input.pointerId)) capture.releasePointerCapture(input.pointerId)
      setError(failure instanceof Error ? failure.message : String(failure))
      return null
    })
    return true
  }
  const drop = (event: React.DragEvent<HTMLElement>) => {
    const resourceDrop = onDropWorkspaceMedia && event.dataTransfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE)
    const nativeDrop = hasNativeMediaDrop(event.dataTransfer)
    const component = event.dataTransfer.getData(componentDropMime)
    const componentId = component.startsWith('component:') ? component.slice('component:'.length) : null
    if (!resourceDrop && !nativeDrop && !componentId) return
    event.preventDefault(); event.stopPropagation()
    if (readOnly || !flush().ok || !paper.current) { setError('请先完成当前正文输入'); return }
    const position = flowPaperPoint(paper.current, { x: event.clientX, y: event.clientY })
    if (!position) { setError('暂时无法读取当前纸面位置'); return }
    const captured = captureBodyTarget(true)
    if (componentId) {
      const sourceInstanceId = event.dataTransfer.getData('application/x-courseware-component-source') || undefined
      void insertComponentDefinitionAtTarget(kernel, captured, componentId, undefined, { destination: 'paper', ...position, sourceInstanceId })
        .then(result => { if (!result.ok) setError(result.reason ?? '组件未插入') })
        .catch(failure => setError(failure instanceof Error ? failure.message : String(failure)))
      return
    }
    if (!resourceDrop) {
      void insertNativeMediaDrop(kernel, captured, Array.from(event.dataTransfer.files), { destination: 'paper', ...position })
        .then(result => { if (result.issues.length) setError(result.issues.join('\n')) })
        .catch(failure => setError(failure instanceof Error ? failure.message : String(failure)))
      return
    }
    const target = { documentId:captured.documentId, projectId:captured.project.id, revision:captured.project.revision, locationId:surfaceId, surfaceId, sessionGeneration:bridge.read().activation, captured }
    void deliverWorkspaceMediaDrop(event.dataTransfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), mediaSource, { surface: 'flow', destination: 'paper', ...position }, target, onDropWorkspaceMedia!,
      () => latest.current.documentId === documentId && latest.current.mediaSource.directory === mediaSource.directory)
      .then(result => { if (!result.ok) setError(result.reason ?? '媒体未插入') })
  }
  const selectedImageId = runtime.selectedInstanceIds.length === 1
    && componentDefinitionBuiltinKey(project.definitions[project.instances[runtime.selectedInstanceIds[0]]?.definitionId]) === 'guoling.image' ? runtime.selectedInstanceIds[0] : null
  const bodyImageId = selectedImageId && !isFloating(selectedImageId) ? selectedImageId : null
  const floatingActions = !selectedAuthorSpot && runtime.selectedInstanceIds.length === 1 && floating.includes(runtime.selectedInstanceIds[0])
    ? flowFloatingActions({ project, instanceId: runtime.selectedInstanceIds[0], paperWidth: paperLayout.width, paragraphRects: paperLayout.rects, readPaperOffset, onEdits: edit }) : null
  return <div ref={workspace} className="flow-workspace" data-testid="flow-workspace" data-flow-project-id={project.id} data-flow-surface-id={surfaceId}
    data-inline-flow={inPlace ? surfaceId : undefined}
    data-flow-location-id={surfaceId} data-observation-source={inPlace ? undefined : 'authoring'} data-observation-revision={project.revision}
    data-observation-project-id={project.id} data-observation-surface-id={surfaceId} data-observation-ready="true"
    style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', isolation: 'isolate' }}
    onContextMenuCapture={event => {
      if (inPlace) return
      const target = event.target instanceof Element ? event.target : null
      const instanceId = target?.closest<HTMLElement>('[data-component-instance]')?.dataset.componentInstance
      if (!instanceId || readOnly) return
      const key = componentDefinitionBuiltinKey(project.definitions[project.instances[instanceId]?.definitionId])
      if (key !== 'guoling.image' && authorInteraction.contextMenuFromElement(event)) return
      if (!isFloating(instanceId) || target?.closest('[data-component-professional-editor],.selection-quick-bar')) return
      event.preventDefault(); event.stopPropagation()
      selectFloating(instanceId)
      authorInteraction.openContextMenu({ x: event.clientX, y: event.clientY }, instanceId)
    }}
    onPointerDownCapture={event => {
      if (inPlace) return
      if (event.target instanceof Element && event.target.closest('.flow-pan-layer,.canvas-view-controls')) return
      lastCanvasHit.current = null
      const targetElement = event.target instanceof Element ? event.target : null
      const instanceId = targetElement?.closest<HTMLElement>('[data-component-instance]')?.dataset.componentInstance
      objectPointer.current = instanceId ? { instanceId, x: event.clientX, y: event.clientY } : null
      if (targetElement && paper.current?.contains(targetElement)) paperPointer.current = { x: event.clientX, y: event.clientY }
      if (targetElement && beginCanvasPress(event, targetElement)) return
      if (!contentDraft || contentDraft.target.documentId !== documentId || contentDraft.composing) return
      const target=event.target instanceof Element ? event.target : null
      if(target?.closest('[data-component-professional-editor],.text-edit-toolbar,.selection-quick-bar'))return
      void commitContentEdit().catch(failure=>setError(failure instanceof Error ? failure.message:String(failure)))
    }}
    onPointerMoveCapture={event => trackCanvasPress(event, 'update')}
    onPointerUpCapture={event => trackCanvasPress(event, 'end')}
    onPointerCancelCapture={event => trackCanvasPress(event, 'cancel')}
    onLostPointerCapture={event => trackCanvasPress(event, 'cancel')}
    onDoubleClickCapture={async incoming => {
      if (inPlace) return
      const target = incoming.target
      if(readOnly || !(target instanceof Element) || target.closest('[data-component-professional-editor],.flow-pan-layer,.canvas-view-controls'))return
      const event = { ...incoming, currentTarget: incoming.currentTarget,
        preventDefault: () => incoming.preventDefault(), stopPropagation: () => incoming.stopPropagation() }
      const last = lastCanvasHit.current
      let hit = last && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 3 ? last.hit : undefined
      const pending = canvasPress.current
      if (!hit && pending?.hit && Math.hypot(event.clientX - pending.input.clientX, event.clientY - pending.input.clientY) < 3) {
        incoming.preventDefault(); incoming.stopPropagation()
        const resolved = await pending.hit
        if (!resolved || lastCanvasHit.current?.hit !== resolved) return
        hit = resolved
      }
      if (hit && authorInteraction.doubleClickFromElement(event, hit)) return
      // PM captures the block gesture on its outer editor; Chromium can retarget
      // dblclick there. Retain the exact pointer-down object, never the last selection.
      const pointer = objectPointer.current
      const pointed = pointer && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 3 ? pointer.instanceId : undefined
      const id=hit?.inlineChild?.instanceId ?? hit?.instanceId ?? target.closest<HTMLElement>('[data-component-instance]')?.dataset.componentInstance ?? pointed
      const instance=id && project.instances[id]
      const kind=instance && componentDefinitionBuiltinKey(project.definitions[instance.definitionId])
      if (instance && kind === 'guoling.image') {
        event.preventDefault(); event.stopPropagation(); runtime.selectInstances([instance.id], surfaceId)
        const epoch = bridge.read().snapshot?.epoch
        if (epoch) requestImageEdit({ documentId, epoch, itemId: instance.id })
        return
      }
      if (!hit && target.closest('.ProseMirror') && !target.closest('[data-component-render],[data-component-runtime-root]')) return
      if(instance) {
        event.preventDefault(); event.stopPropagation()
        const content=runtime.world.contentElement?.(instance.id), matrix=content && flowContentClientMatrix(content)
        if(matrix) {
          const point=transformPoint(invertMatrix(matrix),{x:event.clientX,y:event.clientY})
          if(await beginRegisteredSpot(instance.id, point, undefined, undefined, undefined, true)) {
            event.preventDefault();event.stopPropagation()
            return
          }
        }
      }
      const block=instance && flowDocumentBlock(project,surfaceId,instance.id)
      if(!instance || block && block.type!=='course-instance')return
      if(kind!=='guoling.text' && kind!=='guoling.formula')return
      event.preventDefault();event.stopPropagation();runtime.selectInstances([instance.id],surfaceId)
      beginContentEdit(instance.id,'canvas')
    }}>
    {!inPlace && !readOnly && runtime.selectedInstanceIds.length > 0 && (Boolean(selectedAuthorSpot) || Boolean(bodyImageId) || runtime.selectedInstanceIds.every(isFloating))
      && <NativeSelectionContext documentId={documentId} revision={project.revision} surfaceId={surfaceId} itemIds={runtime.selectedInstanceIds} enabled textEditing={Boolean(contentDraft)} authorSpot={selectedAuthorSpot} authorBounds={authorInteraction.authorBounds} extraMenuItems={floatingActions?.menuItems}
        hideQuickBar={Boolean(bodyImageId) && interactionSelection?.kind === 'document'} ownsDocumentSelection={!bodyImageId} onImageEditingChange={setImageEditing}
        onCropImage={selectedImageId ? () => actions(selectedImageId)?.mediaTools?.openCrop?.() : undefined} >
        {floatingActions?.control}
      </NativeSelectionContext>}
    {!readOnly && authorInteraction.authorTarget && <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 9 }} onPointerDown={event => {
      const handle = event.target instanceof Element ? event.target.closest('[data-handle]')?.getAttribute('data-handle') : null
      if (!handle || contentDraft) return
      authorInteraction.beginTransform(event, handle === 'move' ? 'drag' : handle === 'rotate' ? 'rotate' : 'resize', handle === 'move' || handle === 'rotate' ? undefined : handle as FreeResizeHandle)
    }}><SlideLayerSelectionOverlay targets={[authorInteraction.authorTarget]} scale={1} surfaceToPointer={[1, 0, 0, 1, 0, 0]} movable={!contentDraft && !flowStructureDisabledReason(project, authorInteraction.authorTarget.instanceId)} resizable={!contentDraft && !flowStructureDisabledReason(project, authorInteraction.authorTarget.instanceId)} rotatable={!contentDraft && !flowStructureDisabledReason(project, authorInteraction.authorTarget.instanceId)} /></div>}
    {!readOnly && selectedControllerTargets.length > 0 && <div data-flow-controller-selection="true"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 8 }}
      onPointerDown={beginControllerResize} onPointerMove={moveControllerResize} onPointerUp={event => finishControllerResize(event)}
      onPointerCancel={event => finishControllerResize(event, true)} onLostPointerCapture={event => finishControllerResize(event, true)}>
      <SlideLayerSelectionOverlay targets={selectedControllerTargets} scale={1} surfaceToPointer={controllerPointerMatrix()} movable />
    </div>}
    {!readOnly && multiSelection && <div data-flow-multiple-selection="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 8 }}
      onPointerDown={event => {
        if (event.button !== 0 || contentDraft || !(event.target instanceof Element) || !event.target.closest('[data-handle="move"]')) return
        event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId)
        const start = { x: event.clientX, y: event.clientY }
        multiGesture.current = { captured: captureGestureTarget(), pointerId: event.pointerId, owner: event.currentTarget,
          start, moved: false, targets: multiTargets.map(client => ({ client, gesture: new FreeTransformGesture({ mode: 'drag', pointer: start,
            surfaceToPointer: client.target.parentToSurface, targets: [{ ...client.target, parentToSurface: IDENTITY_MATRIX }] }) })) }
      }} onPointerMove={moveMultiple} onPointerUp={event => {
        const gesture = multiGesture.current
        if (!gesture || gesture.pointerId !== event.pointerId) return
        const frames = moveMultiple(event)
        cancelMultiMove()
        if (frames) {
          const edits = gesture.targets.flatMap(({ client }) => {
            const frame = frames[client.target.instanceId]
            return frame ? flowFloatingFrameEdits(gesture.captured.editingProject, client.target.instanceId, client.target.frame, frame, paperLayout.width, paperLayout.rects) : []
          })
          if (edits.length) void edit(edits, gesture.captured, true)
        }
      }} onPointerCancel={cancelMultiMove} onLostPointerCapture={cancelMultiMove}>
      <SlideLayerSelectionOverlay targets={displayMultiTargets} scale={1} surfaceToPointer={IDENTITY_MATRIX}
        movable={!contentDraft && multiTargets.every(value => !flowStructureDisabledReason(project, value.target.instanceId))} resizable={false} rotatable={false} />
    </div>}
    {contentOnlyBounds && !readOnly && <div aria-hidden="true" data-flow-content-selection="true"
      style={{ position: 'fixed', zIndex: 9, pointerEvents: 'none', boxShadow: '0 0 0 1px #2563eb', ...contentOnlyBounds }} />}
    <div ref={setFormatHost} className="flow-document-format-host" style={{ left: 8, right: 8 }} />
    <div ref={observationMount} style={{position:'absolute',inset:`${formatHeight}px 0 0`}} data-page-insets={formatPageInsets(EDITOR_PAGE_INSETS)} data-page-backdrop="transparent" />
    {observationHost && createPortal(<div ref={observationRoot} data-flow-observation-root="true" style={inPlace ? { position: 'absolute', inset: 0 } : undefined}
      data-canvas-width={surface.designSize?.width ?? 1280} data-canvas-height={surface.designSize?.height ?? 720}>
    <ComponentBackgroundPaint background={project.rootIds.includes(surfaceId) ? resolveComponentBackground(project) : undefined} resolveAsset={id => assetUrls[id]} />
    <div ref={observationContent} data-playback-content="true" style={{position:'absolute',inset:0,transformOrigin:'0 0',zIndex:2}}>
    {!globalEditing && <div data-surface-background={surface.id} style={{ position: 'absolute', inset: 0, zIndex: 2, isolation: 'isolate', pointerEvents: 'none' }}><ComponentBackgroundPaint background={background} resolveAsset={id => assetUrls[id]} /></div>}
    <div ref={scroll} className="flow-workspace__scroll flow-media-query-root" data-testid="flow-workspace-scroll" data-flow-paper-scroll="true"
      onScroll={event => {
        const element = event.currentTarget
        if (multiSelection) refreshMultiSelection(value => value + 1)
        if (!inPlace && !readOnly && paper.current && element.scrollTop + element.clientHeight >= element.scrollHeight - element.clientHeight / 2)
          setPaperMinimumHeight(height => Math.max(height, paper.current!.offsetHeight) + element.clientHeight)
      }}
      style={{ display: globalEditing ? 'none' : undefined, position: 'relative', isolation: 'isolate', zIndex: 4, overflow: 'auto', height: '100%', padding: flowScrollPadding(layout) }}>
      <article ref={paper} className="flow-paper flow-body-content" data-testid="flow-paper" data-flow-reading-width={layout.readingWidth}
        onClick={event => { if (!inPlace && !readOnly && event.target === event.currentTarget) runtime.selectInstances([], surfaceId) }}
        onDoubleClick={event => { if (!readOnly && event.target === event.currentTarget) editor.current?.focusEndParagraph() }}
        onDragOver={event => {
          if (!readOnly && (onDropWorkspaceMedia && event.dataTransfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE)
            || event.dataTransfer.types.includes(componentDropMime) || hasNativeMediaDrop(event.dataTransfer))) {
            event.preventDefault(); event.dataTransfer.dropEffect = 'copy'
          }
        }}
        onDrop={drop} style={{ position: 'relative', isolation: 'isolate', width: '100%', maxWidth: flowPaperMaxWidth(layout), containerType: 'inline-size', minHeight: inPlace || readOnly ? '100%' : paperMinimumHeight || '200%', margin: '0 auto', padding: flowPaperPadding(layout), color: '#1f2937' }}>
        <style>{FLOW_BODY_CSS}</style>
        <div data-flow-reading-paint="true" style={{ position:'relative',zIndex:2 }}><SharedDocumentEditor key={`${documentId}/${surfaceId}`} ref={editor} cardDocumentId={documentId ?? undefined} document={editorDocument} revision={String(project.revision)} readOnly={readOnly || globalEditing || Boolean(contentDraft)} active={!globalEditing}
          quickBarViewport={inPlace ? workspace.current?.closest('.workspace') : undefined}
          objectRevision={objectVersions.revision} objectRevisionFor={objectVersions.forBlock} objectChangedIds={objectVersions.changedSince}
          onLayoutMount={setLayoutBody}
          beforeProjectionMutation={() => {
            if (inPlace) runtime.world.beforeProjectionRemoval(observationHost)
            else runtime.world.beforeProjectionMutation()
          }}
          afterProjectionMutation={()=>queueMicrotask(()=>runtime.world.afterProjectionMutation())}
          resolveImage={source => {const asset=Object.values(project.assets).find(asset=>asset.path===source);if(!asset)throw new Error(`素材引用不存在：${source}`);return {assetId:asset.id,source:{kind:'project'}}}}
          hiddenBlockIds={Object.values(project.instances).filter(instance => instance.visible === false).map(instance => instance.id)}
          inlineStyleDefaults={inlineDefaults}
          renderGroup={renderReadingGroup}
          isMultiColumnLayout={id => {
            const element = paper.current?.querySelector<HTMLElement>(`[data-flow-reading-group-content="${CSS.escape(id)}"]`)
            if (!element) return false
            const style = getComputedStyle(element)
            return style.display === 'grid' ? style.gridTemplateColumns.trim().split(/\s+/).length > 1
              : style.display === 'flex' && !style.flexDirection.startsWith('column')
          }}
          objectLayout={{
            read:id=>{const current=latest.current.project,instance=current.instances[id];return flowObjectCanWrap(current,id)?{wrap:instance.flowLayout?.wrap??'none',widthPercent:instance.flowLayout?.widthPercent}:null},
            begin:async sourceId=>{
              const ready=await drain();if(!ready.ok)throw new Error(ready.reason??'请先完成当前正文输入')
              const captured=captureGestureTarget()
              if(captured.surfaceId!==surfaceId||!flowObjectCanWrap(captured.editingProject,sourceId))throw new Error('拖动对象或正文范围已改变')
              return async drop=>{
                const current=latest.current;if(current.documentId!==documentId||current.surfaceId!==surfaceId)throw new Error('当前页面已切换，未移动对象')
                const edits=prepareFlowObjectDrop(captured.editingProject,surfaceId,drop)
                assertFlowStructureEditsAllowed(captured.editingProject,edits)
                const readPaths=[['instances',sourceId,'frame'],['instances',sourceId,'flowLayout'],['instances',drop.targetId,'data']]
                await bridge.editCaptured(bridge.capture(edits,captured,readPaths),crypto.randomUUID())
                if (!inPlace) current.runtime.selectInstances([sourceId],surfaceId)
              }
            }
          }}
          onColumns={async instanceIds => {
            const ready = await drain()
            if (!ready.ok) throw new Error(ready.reason ?? '请先完成当前正文输入')
            const target = captureBodyTarget(true)
            const prepared = prepareCourseFlowColumns(target.editingProject, { surfaceId, instanceIds })
            assertFlowStructureEditsAllowed(target.editingProject, prepared.edits)
            await bridge.editCaptured(bridge.capture(prepared.edits, target))
            if (!inPlace) latest.current.runtime.selectInstances([prepared.groupId], surfaceId)
          }}
          contextualCardSuppressed={imageEditing || !inPlace && interactionSelection?.kind !== 'document'}
          target="flow" blockMoveDisabledReason={id => flowStructureDisabledReason(project, id)} deferLayoutSource toolbarHost={toolbarContainer ?? formatHost} sourceDraft={draft?.surfaceId === surfaceId ? draft.source : undefined}
          sourceDiagnostics={draft?.surfaceId===surfaceId ? draft.diagnostics:undefined}
          clipboardContext={clipboardContext} clipboardResourcePort={clipboardResourcePort}
          onDiscardDraft={async () => {
            if (!await settleBeforeExit()) return false
            failedInput.current = undefined
            releaseFlowPreparedResources(preparedResources.current); preparedResources.current = []
            setDraft(null, documentId, surfaceId); setError(null); return true
          }}
          onPreserveDraft={async () => {
            if (!await settleBeforeExit()) return false
            if (composition.current || preparedResources.current.length) {
              setError('这份正文仍有正在输入的文字或尚未接入工程的素材，请先完成或撤销该次输入；原稿继续保留。')
              return false
            }
            if (!await useEditorStore.getState().courseInputs.prepare([documentId], 'preserve')) return false
            useEditorStore.getState().parkFlowDocumentDraft(documentId, surfaceId)
            failedInput.current = undefined; setError(null); return true
          }}
          onChange={submit} onUndo={async () => { const ready = await drain(); if (!ready.ok) throw new Error(ready.reason); await bridge.undo(documentId) }}
          onRedo={async () => { const ready = await drain(); if (!ready.ok) throw new Error(ready.reason); await bridge.redo(documentId) }}
          onDraft={(source, diagnostics) => {
            if (composition.current) return
            const owner = preparedResources.current.find(value=>value.target.documentId===documentId && value.target.surfaceId===surfaceId)?.target
            setDraft(diagnostics.length ? { surfaceId, revision: project.revision, source, diagnostics, composing:false,
              preparedResources:owner ? retainedFlowPreparedResources(owner,preparedResources.current) : [] } : null,documentId,surfaceId)
          }}
          onCompositionChange={(active, source) => {
            if (active) { ++submissionSequence.current; if (!composition.current) composition.current = { target: captureBodyTarget(), next: null, pending: [] }; setDraft({ surfaceId, revision: project.revision, source, diagnostics: [], composing: true },documentId) }
            else setTimeout(async () => {
              const pending = composition.current; composition.current = null
              if (!pending) return
              const accepted = pending.next && pending.operation ? await submitCaptured(pending.next, pending.operation, pending.target) : true
              if (accepted) setDraft(null,pending.target.documentId,pending.target.surfaceId)
              pending.pending.forEach(resolve => resolve(accepted))
            }, 0)
          }} onSelection={selectDocument}
          onContextualTargetChange={target => { if (target?.mode === 'layout') {
            // Passive selection observation must not drain or close a newly opened component draft.
            const capture = captureContextual()
            workbenchSelection.observeSnapshot(documentId, project.revision, bridge.read().snapshot, snapshot => capture(snapshot, target))
          } }}
          onContextualCommand={async (instruction, target) => { await requestDocumentSelection(documentId, target, instruction, captureContextual()) }}
          renderAiButton={(target, issue) => {
            if (target.selection?.kind === 'text' || target.selection?.kind === 'cells') return <TextAiButton documentId={documentId} selectionIdentity={JSON.stringify([project.revision,target.selection])}
              disabledReason={issue} start={() => prepareDocumentTextEdit(documentId, target, captureContextual())} />
            const id = target.selection?.kind === 'object' ? target.selection.blockId : null
            return id ? <ElementAiButton documentId={documentId} target={{ kind:'course-instance',surfaceId,instanceId:id }} label={target.label}
              disabledReason={issue} capture={() => contextual(target)} /> : undefined
          }}
          objectMenu={id => { const value=actions(id); return value ? flowBlockCommands(value.block,value.commands,value.replaceMedia,value.mediaTools) : [] }}
          renderTextActions={selection => <FlowTextInteractionActions project={project} surfaceId={surfaceId} selection={selection} drain={drain}
            commit={async (edits, revision) => { const target = captureBodyTarget(true); if (target.project.revision !== revision) throw new Error('正文在操作期间已改变，请重新选择'); await bridge.editCaptured(bridge.capture(edits, target)) }} select={id => runtime.selectInstances([id], surfaceId)} report={message => setError(message)} />}
          renderInline={(id, host) => runtime.world.attachProjection(id, { content: host, target: host, subtree: host })}
          renderQuickBarActions={target => { const id=target.selection?.kind === 'object' ? target.selection.blockId : null, value=id && actions(id); return value ? <FlowBlockQuickActions {...value}/> : null }}
          renderQuickBarMenu={target => { const id=target.selection?.kind === 'object' ? target.selection.blockId : null, value=id && actions(id); return value ? <FlowBlockQuickMenu {...value}/> : null }}
          renderObject={(block, host) => {
            let objectProject = project.instances[block.id] ? project : projectFlowPreparedResources(captureBodyTarget(), preparedResources.current)
            const shell = host.closest<HTMLElement>('[data-flow-block-id]') ?? host
            shell.dataset.componentFlowId = block.id
            shell.dataset.componentInstance = block.id
            shell.dataset.componentPlacement = 'flow'
            let instance = objectProject.instances[block.id]
            if (!instance) throw new Error(`正文引用的正式实例已不存在：${block.id}`)
            const ownsBody = () => {
              const current = latest.current, active = current.project.instances[block.id]
              return current.documentId === documentId && current.surfaceId === surfaceId
                && !(active ?? instance).flowPlacement
                && (!active || componentContainerForInstance(current.project, block.id)?.id === surfaceId)
            }
            if (!ownsBody()) return
            const bodyLayout = instance.flowLayout
            // A deferred React unmount must own a disposable target, never the
            // host that the NodeView will reuse for the next render.
            const content=instance.container ? window.document.createElement('div') : null
            if(content){Object.assign(content.style,{width:'100%',height:'100%'});host.append(content)}
            const children=!instance.container && instance.childIds?.length ? window.document.createElement('div') : null
            const root=content ? createRoot(content) : children ? createRoot(children) : null
            // Keep the stage with the NodeView. Reparenting its host on a data
            // refresh would blur the active input even if its portal survives.
            if (host.parentElement === shell) {
              const stage = window.document.createElement('div')
              shell.prepend(stage); stage.append(host)
            }
            const stage = host.parentElement!
            if(children) stage.append(children)
            let resize:ResizeObserver|undefined,resizeFrame=0,previewWidth:number|undefined
            let resizeControl:ReturnType<typeof mountFlowBodyResize<CapturedCourseTarget>>|undefined
            let presentation = resolveComponentOuterPresentation(objectProject, instance, { placement: 'flow', purpose: 'author', inlineSize: paperLayout.width, flowLayout: layout })
            const place=(nextProject?: CourseProjectV10)=>{
              if(nextProject){objectProject=nextProject;instance=nextProject.instances[block.id] ?? instance}
              const currentLayout=flowSurface(objectProject,surfaceId).flow?.layout ?? { widthMode:'reading' as const,readingWidth:860,wideContentWidth:1100 }
              const projected=previewWidth===undefined?instance:{...instance,flowLayout:{width:'content-width' as const,...instance.flowLayout,widthPercent:previewWidth}}
              const available=shell.parentElement?.clientWidth||paperLayout.width
              presentation=resolveComponentOuterPresentation(objectProject,projected,{placement:'flow',purpose:'author',inlineSize:available,availableInlineSize:available,flowLayout:currentLayout})
              applyComponentPresentationStyle(shell,presentation.outerStyle)
              presentation=resolveComponentOuterPresentation(objectProject,projected,{placement:'flow',purpose:'author',inlineSize:shell.clientWidth || available,availableInlineSize:available,flowLayout:currentLayout})
              applyComponentPresentationStyle(stage,presentation.stageStyle)
              applyComponentPresentationStyle(host,presentation.contentStyle)
              if(children)applyComponentPresentationStyle(children,presentation.childrenStyle)
              resizeControl?.sync()
            }
            place()
            if(typeof ResizeObserver!=='undefined'){
              let lastSize=''
              resize=new ResizeObserver(()=>{const size=[shell.clientWidth,shell.clientHeight,shell.parentElement?.clientWidth].join('/');if(size===lastSize)return;lastSize=size;if(!resizeFrame)resizeFrame=requestAnimationFrame(()=>{resizeFrame=0;place()})});resize.observe(shell);if(shell.parentElement)resize.observe(shell.parentElement)
            }
            if(!readOnly&&flowObjectCanWrap(objectProject,block.id))resizeControl=mountFlowBodyResize(shell,{
              enabled:()=>!latest.current.readOnly&&ownsBody()&&!flowStructureDisabledReason(latest.current.project,block.id),
              wrap:()=>instance.flowLayout?.wrap??'none',
              widthPercent:()=>previewWidth??instance.flowLayout?.widthPercent??(instance.flowLayout?.wrap&&instance.flowLayout.wrap!=='none'?48:100),
              begin:async()=>{const ready=await drain();if(!ready.ok)throw new Error(ready.reason);const captured=captureGestureTarget();if(captured.surfaceId!==surfaceId||!flowObjectCanWrap(captured.editingProject,block.id))throw new Error('正文对象已改变');return captured},
              preview:value=>{previewWidth=value;editor.current?.paintProjection(()=>place())},
              commit:async(value,captured)=>{const edits=flowBodyLayoutEdits(captured.editingProject,block.id,{widthPercent:Math.round(value*100)/100});assertFlowStructureEditsAllowed(captured.editingProject,edits);await bridge.editCaptured(bridge.capture(edits,captured),crypto.randomUUID())},
              report:message=>setError(message)
            })
            if (instance.container) {
              containerRoots.current.set(block.id, { root: root!, project: objectProject, render: runtime.renderContainer, place })
              root!.render(<>{runtime.renderContainer(block.id, objectProject, 'flow')}</>)
            }
            else if(children) {
              const inlineIds = new Set(allDocumentTextSlots(instance.data).flatMap(slot => inlineComponentIds(slot.content)))
              const documentInlineIds = new Set(documentInlineChildIds(objectProject, instance.id))
              root!.render(<>{instance.childIds!.filter(id => !inlineIds.has(id)
                && !(!objectProject.instances[id]?.frame && !objectProject.instances[id]?.flowPlacement && documentInlineIds.has(id))).map(id=>runtime.renderInstance(id,objectProject,presentation.childrenPlacement))}</>)
            }
            // PM/React own the view. World owns the delayed retained-root attachment.
            const releaseRuntime = runtime.world.attachProjection(block.id, {
              content: instance.container ? undefined : host, target: instance.container ? undefined : shell,
              subtree: stage, isCurrent: ownsBody, prepare: place, defer: true,
            })
            const note=block.type==='course-instance' && bodyLayout?.caption ? window.document.createElement('figcaption') : null
            if(note) {note.innerHTML=renderDocumentText(bodyLayout!.caption!);shell.append(note)}
            return () => {
              if(containerRoots.current.get(block.id)?.root===root)containerRoots.current.delete(block.id)
              releaseRuntime()
              resizeControl?.destroy();if(resizeFrame)cancelAnimationFrame(resizeFrame)
              resize?.disconnect()
              if(root)queueMicrotask(()=>root.unmount())
              content?.remove();children?.remove();note?.remove()
            }
          }} /></div>
        {!inPlace && !readOnly && <button type="button" aria-label="继续输入正文" title="点击继续输入正文" data-flow-document-end="true"
          onMouseDown={event => event.preventDefault()} onClick={() => editor.current?.focusEndParagraph()}
          style={{ display: 'block', width: '100%', minHeight: 80, padding: 0, border: 0, background: 'transparent', cursor: 'text' }} />}
        {error && <p role="alert">{error}</p>}
        {floating.filter(id => project.instances[id].flowPlacement?.space === 'paper').map(id => <FlowFloatingInstance key={id} project={project} instanceId={id}
          readObservationScale={readContentScale}
          externalPreview={multiPreview} selectedIds={interactionSelection?.kind === 'author-field' || multiSelection ? [] : runtime.selectedInstanceIds} editing={contentDraft?.instanceId === id} readOnly={readOnly} paperWidth={paperLayout.width} paragraphRects={paperLayout.rects}
          onSelect={selectFloating} captureTarget={captureGestureTarget} onEdits={(edits, captured) => edit(edits, captured, true)} onElement={runtime.onElement} onTargetElement={runtime.onTargetElement} />)}
      </article>
    </div>
    {floating.filter(id => project.instances[id].flowPlacement?.space === 'viewport').map(id => <FlowFloatingInstance key={id} project={project} instanceId={id}
      readObservationScale={readContentScale}
      externalPreview={multiPreview} selectedIds={interactionSelection?.kind === 'author-field' || multiSelection ? [] : runtime.selectedInstanceIds} editing={contentDraft?.instanceId === id} readOnly={readOnly} paperWidth={paperLayout.width} paragraphRects={paperLayout.rects}
      globalPlane={project.global.underlay.includes(id) ? 'underlay' : project.global.overlay.includes(id) ? 'overlay':undefined}
      viewport={{ width: viewport.width / readBaseScale(), height: viewport.height / readBaseScale() }}
      onSelect={selectFloating} captureTarget={captureGestureTarget} onEdits={(edits, captured) => edit(edits, captured, true)} onElement={runtime.onElement} onTargetElement={runtime.onTargetElement} />)}
    </div>
    {globals.map(id=><FlowFloatingInstance key={id} project={teacherChrome(id) ? controllerProjection : project} instanceId={id}
      readObservationScale={teacherChrome(id) ? undefined : readContentScale}
      externalPreview={multiPreview} selectedIds={interactionSelection?.kind === 'author-field' || multiSelection ? [] : runtime.selectedInstanceIds} editing={contentDraft?.instanceId === id} readOnly={readOnly} paperWidth={paperLayout.width} paragraphRects={paperLayout.rects}
      globalPlane={project.global.underlay.includes(id) ? 'underlay':'overlay'} viewport={teacherChrome(id) ? viewport : { width: viewport.width / readBaseScale(), height: viewport.height / readBaseScale() }}
      controllerDrag={{ start: beginControllerDrag, move: moveControllerResize, finish: finishControllerResize }}
      onSelect={selectFloating} captureTarget={captureGestureTarget} onEdits={(edits, captured) => edit(restoreTeacherControllerFrameEdits(edits, project, controllerProjection, hudGeometry,
        runtime.navigation.placement?.() ?? { x: 0, y: 0 }, runtime.navigation), captured, true)} onElement={runtime.onElement} onTargetElement={runtime.onTargetElement}/>)}
    </div>,observationHost)}
    {!readOnly && panTool.hand && observationHost && viewSession.current && createPortal(
      <FlowPanLayer session={viewSession.current} scroll={scroll.current} />, observationHost)}
    {!inPlace && !readOnly && (viewControlsContainer ? createPortal(viewControls, viewControlsContainer) : viewControls)}
    {authorInteraction.editor}
    {crop && <div className="flow-media-modal" style={{position:'absolute',inset:24,zIndex:20,background:'#fff',padding:24,overflow:'auto'}}><FlowMediaCropEditor instance={crop.instance} imageData={crop.data} url={assetUrls[crop.data.assetId]}
      onCancel={() => setCrop(null)} onConfirm={async patch => {
        const value=crop
        await kernel.editCaptured(kernel.capture([{type:'data.set',instanceId:value.instance.id,path:[],value:{...value.data,...patch} as unknown as JsonValue}],value.target))
        setCrop(current=>current===value ? null:current)
      }}/></div>}
    {caption && <FlowMediaCaptionEditor content={caption.content} resources={document.resources} onConfirm={caption.confirm} onCancel={caption.cancel} />}
  </div>
}

/** The zoomed viewport and the reading scroll remain in their own coordinate systems. */
function FlowPanLayer({ session, scroll }: { session: PlaybackViewSession; scroll: HTMLElement | null }) {
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null)
  const move = (event: React.PointerEvent) => {
    const start = pointer.current
    if (!start || start.id !== event.pointerId) return
    const { pan, zoom } = session.state
    const target = { x: pan.x + event.clientX - start.x, y: pan.y + event.clientY - start.y }
    if (zoom > 1) session.panTo(target)
    const applied = session.state.pan
    scroll?.scrollBy((applied.x - target.x) / zoom, (applied.y - target.y) / zoom)
    start.x = event.clientX
    start.y = event.clientY
  }
  return <div className="flow-pan-layer" aria-hidden="true"
    onPointerDown={event => {
      if (event.button !== 0 || pointer.current) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
    }}
    onPointerMove={move} onPointerUp={move}
    onLostPointerCapture={event => { if (pointer.current?.id === event.pointerId) pointer.current = null }}
    onWheel={event => { if (!event.ctrlKey) scroll?.scrollBy(event.deltaX, event.deltaY) }} />
}

interface FloatingPointer {
  phase: 'start' | 'update' | 'end' | 'cancel'
  instanceId: string
  pointerId: number
  point: { x: number; y: number }
  button?: number
  modifiers?: { shift?: boolean; alt?: boolean; ctrl?: boolean; meta?: boolean }
}

function FlowFloatingInstance({ project, instanceId, selectedIds, externalPreview, editing, readOnly, paperWidth, paragraphRects,
  onSelect, onEdits, captureTarget, onElement, onTargetElement, globalPlane, viewport, readObservationScale, controllerDrag }: {
  project: CourseProjectV10; instanceId: string; selectedIds: readonly string[]; editing?: boolean; readOnly: boolean; paperWidth: number; paragraphRects: readonly FlowParagraphBlockRect[]
  externalPreview: Readonly<Record<string, ComponentFrame>>
  onSelect(id: string, extend?: boolean): void; onEdits(edits: ComponentEdit[], captured?: CapturedCourseTarget): void; captureTarget(): CapturedCourseTarget
  onElement(id: string, element: HTMLElement | null, expectedDefault?: HTMLElement): void
  onTargetElement(id: string, element: HTMLElement | null, expectedDefault?: HTMLElement): void
  globalPlane?: 'underlay' | 'overlay'
  viewport?: { width: number; height: number }
  readObservationScale?(): number
  controllerDrag?: {
    start(event: React.PointerEvent<HTMLDivElement>, instanceId: string): void
    move(event: React.PointerEvent<HTMLDivElement>): void
    finish(event: React.PointerEvent<HTMLDivElement>, cancel?: boolean): void
  }
}) {
  const runtime = useCourseV10Runtime()
  const bridge = useEditorStore(state => state.courseBridge)
  const instance = project.instances[instanceId], placement = instance?.flowPlacement
  const controller = isViewportComponent(project, instanceId)
  const [preview, setPreview] = useState<{ instanceId: string; frame: ComponentFrame } | null>(null)
  const drag = useRef<{
    instanceId: string; pointerId: number; capture: HTMLElement; start: { x: number; y: number }; moved: boolean
    frame: ComponentFrame; shown: ComponentFrame; captured: CapturedCourseTarget
    value: FreeTransformGesture; element: HTMLElement; origin: HTMLElement; parentToOrigin: AffineMatrix
  } | null>(null)
  const remotePointer = useRef<(event: Event) => void>(() => {})
  const boundContent = useRef<HTMLDivElement | null>(null), boundTarget = useRef<HTMLDivElement | null>(null)
  const bind = useCallback((element: HTMLDivElement | null) => {
    const previous = boundContent.current; boundContent.current = element
    onElement(instanceId, element, element ? undefined : previous ?? undefined)
  }, [instanceId, onElement])
  const accept = useCallback((event: Event) => remotePointer.current(event), [])
  const target = useCallback((element: HTMLDivElement | null) => {
    const previous = boundTarget.current; boundTarget.current = element
    previous?.removeEventListener('flow-object-pointer', accept)
    element?.addEventListener('flow-object-pointer', accept)
    onTargetElement(instanceId, element, element ? undefined : previous ?? undefined)
  }, [instanceId, onTargetElement, accept])
  const cancelDrag = useCallback(() => {
    const current = drag.current
    if (!current) return
    drag.current = null
    setPreview(null)
    if (current.capture.hasPointerCapture?.(current.pointerId)) current.capture.releasePointerCapture(current.pointerId)
  }, [])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && drag.current) { event.preventDefault(); cancelDrag() } }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true); cancelDrag() }
  }, [cancelDrag, readOnly])
  useLayoutEffect(() => {
    if (drag.current && !capturedCourseViewIsCurrent(bridge.read(), drag.current.captured)) cancelDrag()
  })

  if (!instance?.frame) return null
  const originalFrame = instance.frame
  const frame = externalPreview[instanceId] ?? (preview?.instanceId === instanceId ? preview.frame : flowFloatingFrame(instance, originalFrame, paperWidth, paragraphRects))
  const owner = componentContainerForInstance(project, instanceId)
  const surfaceId = owner?.kind === 'flow' ? owner.id : undefined
  const transformTargets = freeSurfaceTargets(project, surfaceId ?? '').filter(value => value.instanceId === instanceId || value.ancestors.includes(instanceId))
  const selectedTargets = transformTargets.filter(value => selectedIds.includes(value.instanceId))
  const selected = selectedIds.includes(instanceId)
  const movable = (id: string) => !readOnly && !editing && !flowStructureDisabledReason(project, id)
  const begin = (event: React.PointerEvent<HTMLDivElement>, id: string, handle = 'move', remote = false) => {
    if (readOnly || event.button !== 0) return
    const transformTarget = transformTargets.find(value => value.instanceId === id)
    if (!transformTarget) return
    const extend = remote && event.shiftKey
    onSelect(id, extend)
    if (extend || !movable(id)) return
    const element = id === instanceId ? boundTarget.current : runtime.world.targetElement?.(id)
    const origin = boundTarget.current?.parentElement
    const shown = id === instanceId ? frame : transformTarget.frame
    const client = element && origin && flowClientTarget({ ...transformTarget, frame: shown }, element, origin)
    if (!client) return
    event.stopPropagation(); event.preventDefault()
    if (!remote) event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { instanceId: id, pointerId: event.pointerId, capture: event.currentTarget,
      start: { x: event.clientX, y: event.clientY }, moved: false, frame: shown,
      shown, captured: captureTarget(), element: client.element, origin: client.origin, parentToOrigin: client.parentToOrigin,
      value: new FreeTransformGesture({
        mode: handle === 'move' ? 'drag' : handle === 'rotate' ? 'rotate' : 'resize',
        handle: handle === 'move' || handle === 'rotate' ? undefined : handle as FreeResizeHandle,
        resizeMode: transformTarget.ordinaryGroup ? 'scale' : 'box',
        minimumBoxSize: { width: 12, height: 12 },
        targets: [{ ...transformTarget, frame: shown, parentToSurface: IDENTITY_MATRIX, ancestors: [] }],
        pointer: { x: event.clientX, y: event.clientY }, surfaceToPointer: client.target.parentToSurface,
      }),
    }
  }
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start || start.pointerId !== event.pointerId) return
    const element = start.instanceId === instanceId ? boundTarget.current : runtime.world.targetElement?.(start.instanceId)
    if (element !== start.element || !start.element.isConnected || !movable(start.instanceId)
      || !capturedCourseViewIsCurrent(bridge.read(), start.captured)) { cancelDrag(); return }
    if (!start.moved && Math.hypot(event.clientX - start.start.x, event.clientY - start.start.y) < 3) return
    const originMatrix = flowContentClientMatrix(start.origin)
    if (!originMatrix) return
    start.moved = true
    const edit = start.value.update({ x: event.clientX, y: event.clientY }, { shift: event.shiftKey, alt: event.altKey },
      multiplyMatrices(originMatrix, start.parentToOrigin)).edits[0]
    if (edit?.type === 'frame.set' && edit.frame) {
      start.shown = edit.frame
      setPreview({ instanceId: start.instanceId, frame: edit.frame })
    }
  }
  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancel = false) => {
    const start = drag.current
    if (!start || start.pointerId !== event.pointerId) return
    if (!cancel) moveDrag(event)
    if (drag.current !== start) return
    cancelDrag()
    if (cancel || !start.moved) return
    const edits = flowFloatingFrameEdits(start.captured.editingProject, start.instanceId, start.frame, start.shown, paperWidth, paragraphRects)
    if (edits.length) onEdits(edits, start.captured)
  }

  remotePointer.current = event => {
    const input = (event as CustomEvent<FloatingPointer>).detail, element = boundTarget.current
    if (!input || !element) return
    const pointer = { pointerId: input.pointerId, clientX: input.point.x, clientY: input.point.y, button: input.button ?? 0,
      shiftKey: input.modifiers?.shift, altKey: input.modifiers?.alt, ctrlKey: input.modifiers?.ctrl, metaKey: input.modifiers?.meta,
      currentTarget: element, preventDefault() {}, stopPropagation() {} } as React.PointerEvent<HTMLDivElement>
    if (controller) {
      if (input.phase === 'start') {
        onSelect(input.instanceId, input.modifiers?.shift)
        if (!input.modifiers?.shift) controllerDrag?.start(pointer, input.instanceId)
      }
      else if (input.phase === 'update') controllerDrag?.move(pointer)
      else controllerDrag?.finish(pointer, input.phase === 'cancel')
    } else if (input.phase === 'start') begin(pointer, input.instanceId, 'move', true)
    else if (input.phase === 'update') moveDrag(pointer)
    else finishDrag(pointer, input.phase === 'cancel')
  }
  const childFrames = transformTargets.flatMap(value => {
    if (value.instanceId === instanceId) return []
    const frame = externalPreview[value.instanceId] ?? (preview?.instanceId === value.instanceId ? preview.frame : undefined)
    return frame ? [[value.instanceId, { ...project.instances[value.instanceId], frame }]] : []
  })
  const displayProject = childFrames.length ? { ...project, instances: { ...project.instances, ...Object.fromEntries(childFrames) } } : project
  const selectionTarget = selectedTargets[0]
  const localTarget: FreeObjectTarget | undefined = selectionTarget && (selectionTarget.instanceId === instanceId
    ? { ...selectionTarget, frame: { ...frame, transform: [...IDENTITY_MATRIX] }, parentToSurface: IDENTITY_MATRIX }
    : { ...selectionTarget, frame: displayProject.instances[selectionTarget.instanceId].frame ?? selectionTarget.frame,
      parentToSurface: multiplyMatrices(invertMatrix(originalFrame.transform), selectionTarget.parentToSurface) })
  return <div ref={target} data-flow-overlay-id={instanceId} data-component-instance={instanceId} data-controller-authoring-id={controller ? instanceId : undefined} data-component-placement="free" data-playback-bounds="true"
    style={{ ...componentPaintStyle(instance, project.definitions[instance.definitionId]), position: 'absolute', left: 0, top: 0, width: frame.width, height: frame.height,
      transform: `${globalPlane && !controller ? 'var(--flow-observation-transform, translate(0px, 0px)) ' : ''}matrix(${frame.transform.join(',')})`, transformOrigin: '0 0', zIndex: globalPlane ? globalPlane === 'underlay' ? 1 : 6 : placement?.space === 'viewport' ? placement.plane === 'underlay' ? 3 : 5 : placement?.plane === 'underlay' ? 1 : 4,
      display: instance.visible === false ? 'none' : undefined, cursor: movable(instanceId) ? 'move' : undefined,
      outline: selected && (!localTarget || controller && !movable(instanceId)) ? '2px solid #2563eb' : undefined }}
    onPointerDown={event => {
      const handle = event.target instanceof Element ? event.target.closest('[data-handle]')?.getAttribute('data-handle') : null
      if (handle && localTarget && !controller) begin(event, localTarget.instanceId, handle)
    }}
    onPointerMove={moveDrag} onPointerUp={event => finishDrag(event)}
    onPointerCancel={event => finishDrag(event, true)} onLostPointerCapture={event => finishDrag(event, true)}
    onClickCapture={event => { if (!readOnly) { event.preventDefault(); event.stopPropagation() } }}>
    <div ref={bind} data-component-render={instanceId} style={{ width: '100%', height: '100%' }} />
    {!readOnly && <ImageSafeAreaGuides instance={{ ...instance, frame }} project={project} />}
    {instance.childIds?.map(id => runtime.renderInstance(id, displayProject, 'free'))}
    {!readOnly && !controller && localTarget && <SlideLayerSelectionOverlay targets={[localTarget]}
      scale={readObservationScale?.() ?? 1} movable={movable(localTarget.instanceId)} resizable={movable(localTarget.instanceId)} rotatable={movable(localTarget.instanceId)} />}
  </div>
}

function flowFloatingActions({ project, instanceId, paperWidth, paragraphRects, readPaperOffset, onEdits }: {
  project: CourseProjectV10; instanceId: string; paperWidth: number; paragraphRects: readonly FlowParagraphBlockRect[];
  readPaperOffset?(): { x: number; y: number }; onEdits(edits: ComponentEdit[]): void
}) {
  const instance = project.instances[instanceId], placement = instance?.flowPlacement
  const owner = instance && componentContainerForInstance(project, instanceId)
  if (!instance?.frame || !placement || owner?.kind !== 'flow') return null
  const disabled = flowStructureDisabledReason(project, instanceId)
  const stored = instance.frame
  const anchored = placement.space === 'paper' && placement.paragraphAnchor ? flowParagraphAnchoredFrame(placement.paragraphAnchor,
    { x: stored.transform[4], y: stored.transform[5], width: stored.width, height: stored.height }, paperWidth, paragraphRects) : null
  const frame = anchored ? { ...stored, transform: [...stored.transform.slice(0, 4), anchored.x, anchored.y] as typeof stored.transform } : stored
  const update = (value: typeof placement | null) => onEdits(flowPlacementEdits(project, instanceId, value ? { kind: 'overlay', surfaceId: owner.id, placement: value } : { kind: 'document', surfaceId: owner.id }))
  const changeMode = (mode: FlowFloatingMode) => {
    const measured = flowFloatingModeEdits(instanceId, frame, placement, mode, paperWidth, paragraphRects, readPaperOffset?.() ?? { x: 0, y: 0 })
    const nextFrame = measured.find(value => value.type === 'frame.set'), nextPlacement = measured.find(value => value.type === 'instance.flowPlacement.set')
    if (nextFrame?.type === 'frame.set' && nextFrame.frame && nextPlacement?.type === 'instance.flowPlacement.set' && nextPlacement.flowPlacement)
      onEdits(flowPlacementEdits(project, instanceId, { kind: 'overlay', surfaceId: owner.id, frame: nextFrame.frame, placement: nextPlacement.flowPlacement }))
  }
  const menuItems: MenuCommand[] = [
    { id: 'flow-floating.plane', label: placement.plane === 'overlay' ? '移到正文下方' : '移到正文上方', group: 'flow', disabledReason: disabled,
      run: () => update({ ...placement, plane: placement.plane === 'overlay' ? 'underlay' : 'overlay' }) },
    { id: 'flow-floating.body', label: '转为正文', group: 'flow', disabledReason: disabled, run: () => update(null) },
  ]
  return { menuItems, control: <select aria-label="浮层定位模式" disabled={Boolean(disabled)} title={disabled ?? undefined}
    value={placement.space === 'viewport' ? 'viewport' : placement.paragraphAnchor ? 'paragraph' : 'fixed'} onChange={event => changeMode(event.target.value as FlowFloatingMode)}>
    <option value="fixed">固定在纸面</option><option value="paragraph">随段落移动</option><option value="viewport">固定在视口</option>
  </select> }
}
