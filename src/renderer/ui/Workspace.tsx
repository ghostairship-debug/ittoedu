import type { ImportedImageAsset } from '../project/assetManager'
import type { MediaImportItem } from '../app/useMediaImport'
import { deliverWorkspaceMediaDrop, type WorkspaceMediaDropHandler } from '../lessonWorkspace/workspaceMediaDrop'
import { WORKSPACE_MEDIA_DRAG_TYPE } from '../lessonWorkspace/workspaceMediaDrag'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { courseInsertionViewPlacement } from '../media/commitCourseMediaAuthoring'
import { FlowWorkspaceConnector } from './workspaces/FlowWorkspaceConnector'
import { ProgramImageScope } from './ProgramImageScope'
import { SlideWorkspaceConnector } from './workspaces/SlideWorkspaceConnector'
import { SpatialWorkspaceConnector } from './workspaces/SpatialWorkspaceConnector'
import { useWorkspaceRoute } from './workspaces/WorkspaceRouteContext'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { selectActiveSlideContentEdit, selectEditingScope, useEditorStore } from '../store/editorStore'
import { containerEditingPath, directPageRegion, globalContainerEditingLocation, isOrdinaryEditingGroup, resolveGroupSelectionIntent } from '../documents/containerEditingContext'
import { componentDefinitionBuiltinKey, componentIsLocked, componentSurface, hasEmbeddedDocumentView, isComponentVisibleAtSurface } from '../../shared/contracts/component-platform/project'
import type { ComponentFrame, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { useCourseV10Runtime } from '../components/CourseV10RuntimeView'
import { requestComponentAuthorHit, visibleComponentAuthorHit } from '../components/componentAuthorHit'
import { useComponentAuthorInteraction } from './workspaces/useComponentAuthorInteraction'
import { authorFieldFromSpot, authorFieldIdentity } from '../documents/interactionSelection'
import { useProgramLocations } from '../course/programLocations'
import { useContextMenu } from '../editing/commands/CommandMenu'
import type { ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import { NativeSelectionContext } from '../workbench/NativeSelectionContext'
import { frameCorners, IDENTITY_MATRIX, invertMatrix, multiplyMatrices, transformPoint, translationMatrix, type GeometryPoint } from '../../core/components/geometry'
import { authorSpotEditCapabilities } from '../componentPlatform/surfaces/slide/authorSpots'
import { FreeTransformGesture, hitFreeGroupEdge, measuredFreeTarget, type FreeResizeHandle } from '../componentPlatform/surfaces/slide'
import { useEmbeddedOfficeEditor } from './workspaces/EmbeddedOfficeEditor'
import { selectedRoots } from '../../core/course/courseObjectEdits'
import { capturedCourseViewIsCurrent, type CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { flowContentClientMatrix } from './flow/flowParagraphLayout'
import { useInlineFlowEditor } from './flow/useInlineFlowEditor'
import { pageFlowDrag, SlideFlowDropGuide, type SlideFlowPreview } from './flow/slideFlowDrop'
import { selectionHandleGesture, SlideLayerSelectionOverlay, spatialSelectionBounds, spatialSelectionClip } from './workspaces/SlideLayerSelectionOverlay'
import { OBJECT_EDIT_EVENT, requestImageEdit } from '../editing/commands/objectContextMenu'
import { useSlideNativeTextEditor } from './workspaces/useSlideNativeTextEditor'
import { componentInstanceDisplayName } from './properties/componentDefinitionPresentation'
import { CourseNavigationControls, ExpandRegionButton } from './workspaces/CourseNavigationControls'
import { CanvasEditableOutlines } from './workspaces/CanvasEditableOutlines'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'

interface WorkspaceProps {
  onAddImage(x?: number, y?: number): void
  onAddVideo(x?: number, y?: number): void
  onSelectImageAsset(): Promise<ImportedImageAsset | null>
  onSelectMediaAsset?(kind: 'image' | 'audio' | 'video'): Promise<MediaImportItem | null>
  onDropWorkspaceMedia?: WorkspaceMediaDropHandler
}

export function Workspace({
  onAddImage,
  onAddVideo,
  onSelectImageAsset,
  onSelectMediaAsset,
  onDropWorkspaceMedia,
}: WorkspaceProps) {
  const route = useWorkspaceRoute()
  const view = useEditorStore(state => state.courseView)
  const retainedInputs = useEditorStore(state => state.retainedSlideContentEdits)
  const retained = (retainedInputs ?? []).filter(record => record.documentId === view.activeDocumentId)
  const selected = view.project?.instances[view.selectedInstanceId ?? '']
  const bridge = useEditorStore(state => state.courseBridge)
  const sharedLocation = view.project && selected?.container ? globalContainerEditingLocation(view.project, selected.id) : null
  const canEnterSelected = Boolean(selected?.container && view.project && view.rootInstanceId && containerEditingPath(view.project, view.rootInstanceId, selected.id) && (!sharedLocation || sharedLocation.path.every(id => isComponentVisibleAtSurface(view.project!.instances[id], view.rootInstanceId ?? ''))))
  const editingPlane = view.editingPlane ?? sharedLocation?.plane
  const editingPath = !view.editingContainerId && sharedLocation ? sharedLocation.path.filter(id => view.project?.instances[id]?.container) : view.editingPath ?? []
  const editingLabels = editingPath.map(id => {
    const instance = view.project?.instances[id]
    if (instance?.name == null && id === view.rootInstanceId && view.project?.title != null) return view.project.title
    return componentInstanceDisplayName(instance, instance ? view.project?.definitions[instance.definitionId] : undefined)
  })
  const scopeLabel = (editingPlane ? editingPlane === 'underlay' ? '共享底层 / ' : '共享浮层 / ' : '') + editingLabels.join(' / ')
  const inlineRegion = directPageRegion(view.project, view.surfaceId ?? view.rootInstanceId ?? null, selected?.id)
  const enterContainer = (id: string) => {
    void useEditorStore.getState().navigateCourseView(documentId => {
      bridge.enterContainer(documentId, id); useEditorStore.getState().setEditingScope('scene')
    })
  }
  const scopeControls = view.activeDocumentId && (view.editingContainerId || canEnterSelected && !inlineRegion) ? <nav aria-label="容器编辑位置" className="canvas-container-path">
    {view.editingContainerId && <button type="button" data-testid="container-edit-return" onClick={() => {
      const documentId = view.activeDocumentId!
      void useEditorStore.getState().navigateCourseView(() => {
        const returnShared = view.editingPlane && (view.editingPath?.length ?? 0) <= 1
        bridge.leaveContainer(documentId)
        if (returnShared) useEditorStore.getState().setEditingScope('global')
        if (returnShared) bridge.selectInstances(documentId, [view.editingContainerId!])
      })
    }}>返回上层</button>}
    <span title={scopeLabel}>{scopeLabel}</span>
    {canEnterSelected && !inlineRegion && selected && selected.id !== view.surfaceId &&
      <button type="button" data-testid="container-edit-enter" onClick={() => enterContainer(selected.id)}>进入容器编辑</button>}
  </nav> : null
  const retainedView = retained.length ? <details className="canvas-retained-text">
    <summary>保留的文字原稿（{retained.length}）</summary>
    <p>这些输入尚未应用，当前内容可以继续编辑。可复制原文后在对应位置接续。</p>
    {retained.map((record, index) => {
      const payload = record.payload && typeof record.payload === 'object' && !Array.isArray(record.payload) ? record.payload : {}
      const raw = typeof payload.spotText === 'string' ? payload.spotText : JSON.stringify(payload.spotValue ?? payload.data ?? record.payload, null, 2)
      return <label key={`${record.key}:${index}`} style={{ display: 'block' }}>原稿 {index + 1}
        <textarea readOnly aria-label={`保留的文字原稿 ${index + 1}`} value={raw} rows={4} style={{ width: '100%' }} />
      </label>
    })}
  </details> : null
  const hasHeader = Boolean(scopeControls || retainedView)
  const frame = (content: ReactNode) => <div data-container-editor-frame="" style={{ display: 'grid', gridTemplateRows: hasHeader ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)', minWidth: 0, minHeight: 0 }}>
    {hasHeader && <div>{scopeControls}{retainedView}</div>}{content}
  </div>
  if (route.kind === 'conflict') {
    return (
      <main className="workspace" data-testid="workspace-route-conflict" role="alert">
        <p className="property-hint">{route.message}</p>
      </main>
    )
  }
  if (route.kind === 'program') return frame(<ProgramWorkspace rootInstanceId={route.rootInstanceId}
    expandRegion={canEnterSelected && inlineRegion && <ExpandRegionButton region={inlineRegion} onExpand={enterContainer} />}
    onSelectImageAsset={onSelectImageAsset} onDropWorkspaceMedia={onDropWorkspaceMedia} />)
  if (route.kind === 'flow') return frame(<FlowWorkspaceConnector onDropWorkspaceMedia={onDropWorkspaceMedia} onSelectImageAsset={onSelectImageAsset} onSelectMediaAsset={onSelectMediaAsset} />)
  if (route.kind === 'spatial') return frame(<SpatialWorkspaceConnector onDropWorkspaceMedia={onDropWorkspaceMedia} onSelectImageAsset={onSelectImageAsset} />)
  return frame(
    <SlideWorkspaceConnector
      onAddImage={onAddImage}
      onAddVideo={onAddVideo}
      onSelectImageAsset={onSelectImageAsset}
      onDropWorkspaceMedia={onDropWorkspaceMedia}
    />
  )
}

function ProgramEditHint({ documentId, rootId, spot }: {
  documentId: string; rootId: string; spot?: ComponentAuthorSpot | null
}) {
  const { sharedPlaces, activate, currentId, places } = useProgramLocations(documentId, rootId)
  const menu = useContextMenu()
  const shared = sharedPlaces(spot)
  if (shared.length > 1 && spot) return <>
    <button type="button" className="program-edit-hint" data-testid="program-shared-scope"
      aria-haspopup="menu" aria-expanded={menu.isOpen} title="查看共用位置，点击可跳转"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        menu.open({ x: rect.left, y: rect.bottom + 4 }, '共用这段文字的位置', shared.map(place => {
          const parent = places.find(p => p.id === place.parentId)
          return { id: place.id, label: (parent ? parent.title + ' → ' : '') + place.title + (place.id === currentId ? '（当前）' : ''),
            run: () => void activate(place.id, spot.displayText ?? String(spot.initialValue)) }
        }))
      }}>这段文字由 {shared.length} 个位置共用，修改会同步生效 ▾</button>
    {menu.element}
  </>
  if (authorInlineGraphic(spot)) return <span role="status" className="program-edit-hint">{spot?.textStyle?.fill
    ? '已选中图形的一部分，可在属性中改填充颜色'
    : '拖动整图，拉动角点缩放，切到试运行操作图形'}</span>
  if (spot?.kind === 'image' && spot.binding?.kind === 'dom' && !spot.sourceRegion)
    return <ProgramImageScope documentId={documentId} spot={spot} />
  if (spot?.geometry?.textBlock) return <span role="status" className="program-edit-hint">拖动整块，双击只改这一处文字，按 Esc 完成编辑</span>
  return <span role="status" className="program-edit-hint">从空白处拖动框选，拖动对象移位，双击编辑，按 Esc 完成编辑</span>
}

function programBox(points: readonly GeometryPoint[]) {
  const x = points.map(point => point.x), y = points.map(point => point.y)
  const left = Math.min(...x), top = Math.min(...y)
  return { left, top, width: Math.max(...x) - left, height: Math.max(...y) - top }
}

function programAffordanceHost(element: HTMLElement) {
  return element.closest<HTMLElement>('[data-component-container-preview], .workspace--program')
}

/** A program consumes the actual workspace viewport and the existing component runtime. */
function ProgramWorkspace({ rootInstanceId, expandRegion, onSelectImageAsset, onDropWorkspaceMedia }: { rootInstanceId: string; expandRegion?: ReactNode } & Pick<WorkspaceProps, 'onSelectImageAsset' | 'onDropWorkspaceMedia'>) {
  const runtime = useCourseV10Runtime()
  const canvasMode = useEditorStore(state => state.canvasMode)
  const view = useEditorStore(state => state.courseView), bridge = useEditorStore(state => state.courseBridge)
  const root = useRef<HTMLElement>(null), viewport = useRef<HTMLDivElement>(null)
  const source = useWorkspaceMediaSource(), latestSource = useRef(source)
  latestSource.current = source
  // A program's full-size iframe owns its own drag events. Keep the drop on
  // this page only while the file tree is dragging a supported source.
  const [receivingMedia, setReceivingMedia] = useState(false)
  const acceptsMedia = canvasMode === 'edit' && !!onDropWorkspaceMedia
  useEffect(() => {
    if (!acceptsMedia) return
    const start = (event: DragEvent) => setReceivingMedia(!!event.dataTransfer?.types.includes(WORKSPACE_MEDIA_DRAG_TYPE))
    const end = () => { setReceivingMedia(false); inline.clearImage() }
    document.addEventListener('dragstart', start)
    // Keep the target mounted through React's bubbling drop handler.
    document.addEventListener('dragend', end, true)
    return () => {
      document.removeEventListener('dragstart', start)
      document.removeEventListener('dragend', end, true)
      end()
    }
  }, [acceptsMedia])
  const contentDraft = useEditorStore(selectActiveSlideContentEdit)
  const [, refreshNavigation] = useState(0)
  useEffect(() => runtime.navigation.subscribe(() => refreshNavigation(value => value + 1)), [runtime.navigation])
  const [preview, setPreview] = useState<Record<string, ComponentFrame>>({})
  const [flowPreview, setFlowPreview] = useState<SlideFlowPreview>()
  const [marquee, setMarquee] = useState<ReturnType<typeof programBox> | null>(null)
  const objectPointer = useRef<{ pointerId: number; start: GeometryPoint; latest: GeometryPoint; ended: boolean; cancelled: boolean;
    target?: CapturedCourseTarget; gesture?: FreeTransformGesture; host?: HTMLElement; moved: boolean; shift?: boolean; alt?: boolean;
    flowDrag?: ReturnType<typeof pageFlowDrag>; flow?: SlideFlowPreview; marquee?: 'root' | 'empty' } | null>(null)
  const state = () => useEditorStore.getState()
  const objectId = (id: string) => {
    const current = bridge.read()
    return id === rootInstanceId ? id : resolveGroupSelectionIntent(current.editingProject ?? runtime.project, rootInstanceId, id)?.instanceId ?? null
  }
  const targetElement = (id: string) => {
    const target = runtime.world.targetElement?.(id)
    const frame = target?.closest<HTMLElement>('[data-component-instance]')
    return frame?.dataset.componentInstance === id ? frame : target
      ?? [...(viewport.current?.querySelectorAll<HTMLElement>('[data-component-instance]') ?? [])].find(element => element.dataset.componentInstance === id)
  }
  const context = JSON.stringify([runtime.documentId, view.snapshot?.epoch, rootInstanceId, canvasMode])
  const office = useEmbeddedOfficeEditor(targetElement, context)
  const inline = useInlineFlowEditor({ documentId: runtime.documentId, project: runtime.project, pageId: rootInstanceId,
    selectedIds: runtime.selectedInstanceIds, context, host: targetElement, onSelectImageAsset, onStatus: message => state().setError(message) })
  const mapping = () => viewport.current && flowContentClientMatrix(viewport.current) || IDENTITY_MATRIX
  // The program root fills its viewport. Its measured box is not an author frame.
  const wholeTarget = (id: string, project: CourseProjectV10 = runtime.project) =>
    id === rootInstanceId ? null : measuredFreeTarget(project, id, targetElement(id))
  const nativeTarget = (id: string) => {
    const target = wholeTarget(id, bridge.read().editingProject ?? runtime.project), box = viewport.current?.getBoundingClientRect()
    return target && box ? { ...target, parentToSurface: multiplyMatrices(translationMatrix(-box.left, -box.top), target.parentToSurface) } : null
  }
  const resolveVisibleAt = async (point: GeometryPoint) => {
    const project = bridge.read().editingProject ?? runtime.project
    const groups = Object.keys(project.instances).flatMap(id => {
      const target = isOrdinaryEditingGroup(project, id) && wholeTarget(id, project)
      return target ? [target] : []
    })
    const group = hitFreeGroupEdge(groups, point)
    const hit = await visibleComponentAuthorHit(viewport.current, point, id =>
      hasEmbeddedDocumentView(project.instances[id]) ? null : runtime.world.contentElement?.(id))
    return hit ?? (group ? { instanceId: group.instanceId, authorKey: null } : null)
  }
  const nativeText = useSlideNativeTextEditor({ project: runtime.project, surfaceId: runtime.surfaceId ?? rootInstanceId,
    readProject: () => bridge.read().editingProject ?? runtime.project, resolveTarget: nativeTarget,
    edit: contentDraft?.source === 'canvas' && !contentDraft.authorSpot ? contentDraft : null,
    fieldIsCurrent: identity => authorInteraction.fieldIsCurrent(identity),
    begin: id => state().beginSlideDataEdit(id), update: (...args) => state().updateSlideDataDraft(...args),
    setComposing: active => state().setSlideTextEditComposing(active),
    updateSpot: (...args) => state().updateSlideSpotDraft(...args), commitInput: () => state().commitSlideContentInput(),
    commit: () => state().commitSlideContentEdit(), cancel: () => state().cancelTextEdit(), preserve: () => state().retainTextEdit(),
    undo: () => { void state().undo() }, redo: () => { void state().redo() }, host: () => viewport.current,
    report: message => state().setError(message), onSelectField: (spot, activate, read) => authorInteraction.selectNativeField(spot, activate, read),
  }, `${runtime.documentId}:${rootInstanceId}`)
  const captureNative = (id: string, client: GeometryPoint) => {
    const box = viewport.current?.getBoundingClientRect()
    return box ? nativeText.capture(id, { x: client.x - box.left, y: client.y - box.top }, client) : null
  }
  // A continuous page is its own surface. Use the painted runs, not their
  // shared drag geometry, so a box can select two words inside one button.
  const fieldBoxes = (ids?: Set<string>) => {
    const content = runtime.world.contentElement?.(rootInstanceId)
    const matrix = content && flowContentClientMatrix(content)
    if (!matrix) return []
    return runtime.world.authorSpots().flatMap(spot => {
      if (spot.instanceId !== rootInstanceId || spot.readingState === 'hidden'
        || ids && !ids.has(authorFieldIdentity(rootInstanceId, spot))) return []
      const points = frameCorners(spot.localBounds, matrix)
      return [{ spot, points, box: programBox(points) }]
    })
  }
  const selectBox = async (bounds: ReturnType<typeof programBox>, target: CapturedCourseTarget) => {
    const candidates = fieldBoxes().filter(({ points, spot }) => points.every(point =>
      point.x >= bounds.left && point.x <= bounds.left + bounds.width && point.y >= bounds.top && point.y <= bounds.top + bounds.height)
      && authorSpotEditCapabilities(runtime.project, spot, runtime.resources).content).map(({ spot }) => spot)
    const dom = (spot: ComponentAuthorSpot) => spot.binding?.kind === 'dom' || spot.sourceRegion?.kind === 'data'
    const local = candidates.filter(dom)
    const content = runtime.world.contentElement?.(rootInstanceId)
    const hit = local.length && content ? await requestComponentAuthorHit(content, { x: 0, y: 0 }, local.flatMap(spot => spot.authorKey ?? [])) : undefined
    if (objectPointer.current || !capturedCourseViewIsCurrent(bridge.read(), target)) return
    const visible = hit?.paintedKeys && new Set(hit.paintedKeys)
    const fields = candidates.filter(spot => !visible || !dom(spot) || spot.authorKey && visible.has(spot.authorKey))
    if (fields.length === 1) bridge.selectAuthorSpot(runtime.documentId, fields[0]!, runtime.surfaceId)
    else bridge.selectInteraction(runtime.documentId, fields.length ? {
      kind: 'author-fields', instanceId: rootInstanceId, fields: fields.map(authorFieldFromSpot),
    } : null, runtime.surfaceId)
  }
  const releaseObjectPointer = ({ host, pointerId }: NonNullable<typeof objectPointer.current>) => {
    host?.removeAttribute('data-object-dragging')
    if (host?.hasPointerCapture?.(pointerId)) host.releasePointerCapture(pointerId)
  }
  const cancelObjectPointer = () => {
    const pointer = objectPointer.current
    objectPointer.current = null; setPreview({}); setMarquee(null); setFlowPreview(undefined)
    if (!pointer) return
    pointer.cancelled = true
    releaseObjectPointer(pointer)
  }
  const moveObjectPointer = (point: GeometryPoint, modifiers: { shift?: boolean; alt?: boolean } = {}) => {
    const pointer = objectPointer.current
    if (!pointer || pointer.cancelled) return
    pointer.latest = point; pointer.shift = modifiers.shift; pointer.alt = modifiers.alt
    pointer.moved ||= Math.hypot(point.x - pointer.start.x, point.y - pointer.start.y) >= 3
    if ((!pointer.gesture && !pointer.marquee) || !pointer.moved) return
    if (!pointer.target || !capturedCourseViewIsCurrent(bridge.read(), pointer.target)) { cancelObjectPointer(); return }
    if (pointer.marquee) { setMarquee(programBox([pointer.start, point])); return }
    if (!pointer.gesture) return
    if (pointer.flowDrag) {
      const flow = pointer.flow = pointer.flowDrag.move(point, mapping(), modifiers.alt)
      setFlowPreview(flow)
      if (pointer.flowDrag.press) return
      if (flow?.kind === 'line' && flow.active) { setPreview({ [flow.drop.sourceId]: flow.preview }); return }
    }
    setPreview(Object.fromEntries(pointer.gesture.update(point, modifiers).edits.flatMap(edit => edit.type === 'frame.set' && edit.frame ? [[edit.instanceId, edit.frame]] : [])))
  }
  const finishObjectPointer = (point: GeometryPoint, modifiers: { shift?: boolean; alt?: boolean } = {}) => {
    const pointer = objectPointer.current
    if (!pointer) return
    moveObjectPointer(point, modifiers); pointer.ended = true
    if (!pointer.target) return
    objectPointer.current = null; setPreview({}); setMarquee(null); setFlowPreview(undefined)
    releaseObjectPointer(pointer)
    if (!capturedCourseViewIsCurrent(bridge.read(), pointer.target)) return
    if (pointer.marquee) {
      if (pointer.moved) void selectBox(programBox([pointer.start, point]), pointer.target).catch(error => state().setError(String(error)))
      else bridge.selectInstances(runtime.documentId, pointer.marquee === 'empty' ? [] : [rootInstanceId], runtime.surfaceId)
      return
    }
    if (!pointer.moved || !pointer.gesture) return
    if (pointer.flowDrag) {
      try {
        const drop = pointer.flowDrag.drop(pointer.flow)
        if (drop) {
          const target = pointer.target
          void bridge.editCaptured(bridge.capture(drop.edits, target), crypto.randomUUID()).then(() => {
            if (capturedCourseViewIsCurrent(bridge.read(), target)) bridge.selectInstances(runtime.documentId, [drop.selectId], runtime.surfaceId)
          }).catch(error => state().setError(String(error)))
          return
        }
      } catch (error) { state().setError(String(error)); return }
      if (pointer.flowDrag.press) return
    }
    const edits = pointer.gesture.update(point, modifiers).edits.filter(edit => edit.type !== 'frame.set'
      || JSON.stringify(edit.frame) !== JSON.stringify(pointer.target!.editingProject.instances[edit.instanceId]?.frame))
    if (edits.length) void bridge.editCaptured(bridge.capture(edits, pointer.target), crypto.randomUUID()).catch(error => state().setError(String(error)))
  }
  const startObjectPointer = (pointerId: number, point: GeometryPoint, ended = false) => {
    cancelObjectPointer()
    const pointer: NonNullable<typeof objectPointer.current> = { pointerId, start: point, latest: point, ended, cancelled: false, moved: false }
    objectPointer.current = pointer
    return pointer
  }
  const beginObjectPointer = (pointer: NonNullable<typeof objectPointer.current>, id: string, fromHandle = false,
    mode: 'drag' | 'resize' | 'rotate' = 'drag', handle?: FreeResizeHandle, additive = false) => {
    void state().navigateCourseView(documentId => {
      if (pointer.cancelled || objectPointer.current !== pointer || documentId !== runtime.documentId) return
      const current = bridge.read(), project = current.editingProject ?? runtime.project
      if (!project.instances[id]) return
      const selected = current.interactionSelection?.kind === 'objects' ? current.interactionSelection.instanceIds : []
      if (additive) {
        bridge.selectInstances(documentId, selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id], runtime.surfaceId)
        cancelObjectPointer()
        return
      }
      const ids = fromHandle ? selected : [id]
      if (id === rootInstanceId && !fromHandle) pointer.marquee ??= 'root'
      else if (!fromHandle) bridge.selectInstances(documentId, ids, runtime.surfaceId)
      const targets = selectedRoots(project, ids).flatMap(value => {
        const target = !componentIsLocked(project, value) && wholeTarget(value, project)
        return target ? [target] : []
      })
      pointer.target = bridge.captureOwnedTarget(documentId)
      if (mode === 'drag' && targets.length === 1)
        pointer.flowDrag = pageFlowDrag(pointer.target.editingProject, rootInstanceId, targets[0].instanceId, id => targetElement(id) ?? null, pointer.start, fromHandle)
      if (targets.length) pointer.gesture = new FreeTransformGesture({ targets, mode, handle, pointer: pointer.start, surfaceToPointer: IDENTITY_MATRIX })
      if (pointer.ended) finishObjectPointer(pointer.latest, pointer)
      else {
        pointer.host = viewport.current ?? undefined
        pointer.host?.setPointerCapture?.(pointer.pointerId)
        // A handle starts on the outer canvas. A sibling iframe can otherwise
        // consume the move and release even after gotpointercapture.
        if (fromHandle || pointer.flowDrag) pointer.host?.setAttribute('data-object-dragging', '')
        moveObjectPointer(pointer.latest, pointer)
      }
    }).catch(error => { cancelObjectPointer(); state().setError(String(error)) })
  }
  const editObject = (rawId: string, client?: GeometryPoint) => {
    const id = objectId(rawId), instance = id && runtime.project.instances[id]
    if (!id || !instance || componentIsLocked(runtime.project, id)) return
    if (hasEmbeddedDocumentView(instance)) {
      void state().navigateCourseView(documentId => {
        bridge.selectInstances(documentId, [id], runtime.surfaceId)
        office.open(instance, client)
      })
      return
    }
    if (componentDefinitionBuiltinKey(runtime.project.definitions[instance.definitionId]) === 'guoling.image') {
      bridge.selectInstances(runtime.documentId, [id], runtime.surfaceId)
      const epoch = bridge.read().snapshot?.epoch
      if (epoch) requestImageEdit({ documentId: runtime.documentId, epoch, itemId: id })
      return
    }
    const native = id === rawId && client ? captureNative(id, client) : null
    if (native) { void authorInteraction.beginNative(id, native); return }
    void state().navigateCourseView(documentId => {
      bridge.selectInstances(documentId, [id], runtime.surfaceId)
      if (instance.container) {
        if (!client || !inline.open(id, client)) bridge.enterContainer(documentId, id)
      }
      else if (['guoling.text', 'guoling.formula'].includes(componentDefinitionBuiltinKey(runtime.project.definitions[instance.definitionId]) ?? '')) {
        bridge.selectInstances(documentId, [id], runtime.surfaceId); state().beginSlideDataEdit(id)
      }
    }).catch(error => state().setError(String(error)))
  }
  const authorInteraction = useComponentAuthorInteraction({ root, documentId: runtime.documentId, surfaceId: runtime.surfaceId ?? null,
    enabled: canvasMode === 'edit', selectImage: onSelectImageAsset, report: message => state().setError(message), wholeInstanceEditor: false, workspaceOwnsObjectSelection: true,
    resolveObjectTarget: objectId, onObjectDoubleClick: editObject, affordanceHost: programAffordanceHost,
    onObjectPointer: (detail, point) => {
      if (detail.phase === 'start') {
        const id = objectId(detail.instanceId)
        if (id) {
          const pointer = startObjectPointer(detail.pointerId ?? 0, point, detail.released)
          if (detail.empty) pointer.marquee = 'empty'
          beginObjectPointer(pointer, id, false, 'drag', undefined, detail.shiftKey && !detail.empty)
        }
      }
      else if (detail.phase === 'update') moveObjectPointer(point, { shift: detail.shiftKey, alt: detail.altKey })
      else if (detail.phase === 'end') finishObjectPointer(point, { shift: detail.shiftKey, alt: detail.altKey })
      else if (detail.phase === 'cancel') cancelObjectPointer()
    } })
  useEffect(() => {
    const current = nativeText.resolveSelection(view.interactionSelection)
    if (current) authorInteraction.selectNativeField(current.spot, current.activate, current.read)
  }, [view.interactionSelection, runtime.project.revision, view.activeGroupId])
  const pointerHandlers = useRef({ moveObjectPointer, finishObjectPointer, cancelObjectPointer })
  pointerHandlers.current = { moveObjectPointer, finishObjectPointer, cancelObjectPointer }
  useEffect(() => {
    // A released press may still be awaiting a paint hit or input commit.
    // A later sidebar click can reuse the same pointer ID before it resolves.
    const isPressed = (event: PointerEvent) => {
      const pointer = objectPointer.current
      return pointer?.pointerId === event.pointerId && !pointer.ended
    }
    const move = (event: PointerEvent) => { if (isPressed(event)) pointerHandlers.current.moveObjectPointer({ x: event.clientX, y: event.clientY }, { shift: event.shiftKey, alt: event.altKey }) }
    const end = (event: PointerEvent) => { if (isPressed(event)) pointerHandlers.current.finishObjectPointer({ x: event.clientX, y: event.clientY }, { shift: event.shiftKey, alt: event.altKey }) }
    const cancel = (event: PointerEvent) => { if (isPressed(event)) pointerHandlers.current.cancelObjectPointer() }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && objectPointer.current) { event.preventDefault(); event.stopImmediatePropagation(); pointerHandlers.current.cancelObjectPointer() } }
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', cancel, true); window.addEventListener('lostpointercapture', cancel, true); window.addEventListener('keydown', escape, true)
    return () => { pointerHandlers.current.cancelObjectPointer(); window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', cancel, true); window.removeEventListener('lostpointercapture', cancel, true); window.removeEventListener('keydown', escape, true) }
  }, [])
  useEffect(() => { cancelObjectPointer() }, [canvasMode, rootInstanceId, runtime.documentId])
  useEffect(() => { runtime.setPlaying(canvasMode === 'run') }, [runtime.setPlaying, canvasMode])
  useEffect(() => {
    const element = root.current
    if (!element || canvasMode !== 'edit') return
    const edit = (event: Event) => { const id = (event as CustomEvent<{ itemId: string }>).detail?.itemId; if (id && runtime.project.instances[id]) { event.preventDefault(); editObject(id) } }
    element.addEventListener(OBJECT_EDIT_EVENT, edit); return () => element.removeEventListener(OBJECT_EDIT_EVENT, edit)
  }, [canvasMode, runtime.project, view.activeGroupId])
  const fields = view.interactionSelection?.kind === 'author-fields' && view.interactionSelection.instanceId === rootInstanceId
    ? new Set(view.interactionSelection.fields.map(field => authorFieldIdentity(rootInstanceId, field))) : undefined
  const selectedBoxes = fields ? fieldBoxes(fields) : []
  const selectionBounds = () => {
    if (!fields) return authorInteraction.authorBounds()
    const corners = fieldBoxes(fields).flatMap(({ points }) => points)
    return corners.length ? programBox(corners) : null
  }
  const authorTarget = authorInteraction.authorTarget, authorBounds = authorInteraction.authorBounds()
  const fieldTransformable = Boolean(authorTarget && authorInteraction.selectedSpot && !componentIsLocked(runtime.project, authorInteraction.selectedSpot.instanceId) && !contentDraft)
  const selectedTargets = view.interactionSelection?.kind === 'objects' ? view.interactionSelection.instanceIds.flatMap(id => {
    const target = objectPointer.current?.gesture?.targets.find(value => value.instanceId === id) ?? wholeTarget(id)
    return target ? [{ ...target, frame: preview[id] ?? target.frame }] : []
  }) : []
  const clipPath = spatialSelectionClip(view.selectedInstanceIds, targetElement)
  const movable = selectedTargets.length > 0 && selectedTargets.every(target => !componentIsLocked(runtime.project, target.instanceId)) && !contentDraft
  const shownProject = Object.keys(preview).length ? { ...runtime.project, instances: { ...runtime.project.instances,
    ...Object.fromEntries(Object.entries(preview).map(([id, frame]) => [id, { ...runtime.project.instances[id], frame }])) } } : runtime.project
  const inContent = (target: EventTarget | null): target is Element => target instanceof Element
    && Boolean(viewport.current?.contains(target)) && !target.closest('[data-component-professional-editor],[data-inline-flow],.canvas-plain-text-editor,.selection-quick-bar,.text-edit-toolbar')
  return <main ref={root} tabIndex={-1} className="workspace workspace--program" data-testid="program-workspace"
    onPointerDownCapture={event => {
      if (inline.active && event.target instanceof Element && event.target.closest('[data-inline-flow]')) {
        if (event.button === 0 && !event.shiftKey && inline.isGraphic(event.target)) {
          event.preventDefault(); event.stopPropagation()
          if (inline.flush()) beginObjectPointer(startObjectPointer(event.pointerId, { x: event.clientX, y: event.clientY }), inline.active.id)
        }
        return
      }
      const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle as FreeResizeHandle | 'move' | 'rotate' | undefined
      if (handle && canvasMode === 'edit') {
        const intent = selectionHandleGesture(handle)
        if (authorTarget) authorInteraction.beginTransform(event, intent.mode, intent.handle)
        else if (movable && selectedTargets[0]) {
          event.preventDefault(); event.stopPropagation()
          beginObjectPointer(startObjectPointer(event.pointerId, { x: event.clientX, y: event.clientY }), selectedTargets[0].instanceId, true, intent.mode, intent.handle)
        }
        return
      }
      if (!inContent(event.target) || canvasMode !== 'edit' || event.button !== 0) return
      event.preventDefault(); event.stopPropagation()
      if (!inline.flush()) return
      const point = { x: event.clientX, y: event.clientY }, pointer = startObjectPointer(event.pointerId, point), initial = bridge.captureOwnedTarget(runtime.documentId)
      const input = { ...event, currentTarget: viewport.current!, preventDefault() {}, stopPropagation() {} }
      void resolveVisibleAt(point).then(hit => {
        if (objectPointer.current !== pointer || !capturedCourseViewIsCurrent(bridge.read(), initial)) return
        if (hit?.authorKey && !event.shiftKey && authorInteraction.pointerFromElement({
          ...input, released: pointer.ended, finalPointer: { clientX: pointer.latest.x, clientY: pointer.latest.y, shiftKey: pointer.shift, altKey: pointer.alt },
        }, hit)) { objectPointer.current = null; return }
        const id = hit && objectId(hit.instanceId)
        if (id) beginObjectPointer(pointer, id, false, 'drag', undefined, event.shiftKey)
        else { pointer.marquee = 'empty'; beginObjectPointer(pointer, rootInstanceId) }
      }).catch(error => { if (objectPointer.current === pointer) cancelObjectPointer(); state().setError(String(error)) })
    }}
    onClickCapture={event => { if (canvasMode === 'edit' && inContent(event.target)) { event.preventDefault(); event.stopPropagation() } }}
    onDoubleClickCapture={async event => { if (canvasMode === 'edit' && inContent(event.target)) {
      cancelObjectPointer()
      event.preventDefault(); event.stopPropagation()
      const point = { x: event.clientX, y: event.clientY }, visible = await resolveVisibleAt(point)
      if (!visible || bridge.read().activeDocumentId !== runtime.documentId) return
      if (visible.authorKey && authorInteraction.doubleClickFromElement(event, visible)) return
      editObject(visible.inlineChild?.instanceId ?? visible.instanceId, point)
    } }}
    onContextMenuCapture={async event => { if (canvasMode === 'edit' && inContent(event.target)) {
      event.preventDefault(); event.stopPropagation()
      const point = { x: event.clientX, y: event.clientY }, initial = bridge.captureOwnedTarget(runtime.documentId)
      const hit = await resolveVisibleAt(point)
      if (!hit || !capturedCourseViewIsCurrent(bridge.read(), initial) || authorInteraction.contextMenuFromElement(event, hit)) return
      const id = objectId(hit.instanceId)
      if (id) void state().navigateCourseView(documentId => {
        bridge.selectInstances(documentId, [id], runtime.surfaceId)
        authorInteraction.openContextMenu(point, id)
      })
    } }}
    style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', minWidth: 0, minHeight: 0, flex: 1 }}>
    <NativeSelectionContext documentId={runtime.documentId} revision={runtime.project.revision} surfaceId={runtime.surfaceId ?? rootInstanceId}
      itemIds={runtime.selectedInstanceIds} enabled={canvasMode === 'edit'} textEditing={Boolean(contentDraft || office.editor || inline.active)}
      authorSpot={authorInteraction.selectedSpot} authorBounds={selectionBounds} bounds={id => {
        const element = targetElement(id), rect = spatialSelectionBounds(element) ?? element?.getBoundingClientRect()
        return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
      }} />
    <CourseNavigationControls canvasMode={canvasMode} navigation={runtime.navigation.editorPort()}
      beforeNavigate={() => state().commitTextEdit()} onCanvasModeChange={mode => {
        void useEditorStore.getState().commitTextEdit().then(() => useEditorStore.getState().setCanvasMode(mode))
          .catch(error => useEditorStore.getState().setError(String(error)))
      }} resetPlayback={async playing => {
        await state().commitTextEdit()
        await runtime.resetPlayback(playing)
      }} report={message => state().setError(message)}>
      <button type="button" onClick={() => runtime.selectInstances([rootInstanceId])}>选择程序</button>
      {canvasMode === 'edit' && expandRegion}
      {canvasMode === 'edit' && (movable && selectedTargets.length === 1
        ? <span role="status" className="program-edit-hint">{selectedTargets[0]?.resizeMode === 'viewport'
          ? '已选整件，拖边线移位，拉角调整网页大小，Shift 等比缩放'
          : '已选整件，拖动选框边线移位，拉动角点缩放'}</span>
        : <ProgramEditHint documentId={runtime.documentId} rootId={rootInstanceId} spot={authorInteraction.selectedSpot} />)}
    </CourseNavigationControls>
    <div ref={viewport} data-program-viewport={canvasMode} style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' }}
      onDragOver={event => {
        if (canvasMode !== 'edit' || !onDropWorkspaceMedia || !event.dataTransfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE)) return
        event.preventDefault(); event.dataTransfer.dropEffect = 'copy'
        inline.previewImage(event)
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) inline.clearImage() }}
      onDrop={event => {
        if (canvasMode !== 'edit' || !onDropWorkspaceMedia || !event.dataTransfer.types.includes(WORKSPACE_MEDIA_DRAG_TYPE)) return
        event.preventDefault(); event.stopPropagation()
        inline.clearImage()
        if (!inline.flush()) return
        const matrix = flowContentClientMatrix(event.currentTarget)
        if (!matrix) { state().setError('暂时无法读取当前画布位置'); return }
        const point = transformPoint(invertMatrix(matrix), { x: event.clientX, y: event.clientY })
        const captured = bridge.captureOwnedTarget(runtime.documentId)
        const { container } = courseInsertionViewPlacement(captured, { scope: selectEditingScope(state()), plane: captured.editingPlane })
        const flowImageDrop = selectEditingScope(state()) !== 'global' ? inline.imageLane(event)?.drop : undefined
        void deliverWorkspaceMediaDrop(event.dataTransfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), source, { surface: 'program', ...point, container, flowImageDrop },
          { captured, documentId: runtime.documentId, projectId: captured.project.id, revision: captured.project.revision,
            locationId: rootInstanceId, surfaceId: captured.surfaceId, sessionGeneration: view.activation }, onDropWorkspaceMedia,
          () => source.directory === latestSource.current.directory && source.files === latestSource.current.files)
          .then(result => { if (!result.ok) state().setError(result.reason ?? '文件未插入') })
      }}>
      {runtime.project.global.underlay.map(id => runtime.renderInstance(id, shownProject, 'free'))}
      {runtime.renderInstance(rootInstanceId, shownProject, 'program', (id, project, placement) =>
        inline.active?.id === id ? inline.editor : runtime.renderContainer(id, project, placement))}
      {runtime.project.global.overlay.map(id => runtime.renderInstance(id, shownProject, 'free'))}
      {acceptsMedia && receivingMedia && <div aria-hidden="true" style={{ position: 'absolute', inset: 0, zIndex: 1000 }} />}
      {canvasMode === 'edit' && <CanvasEditableOutlines project={runtime.project} surfaceId={runtime.surfaceId ?? rootInstanceId}
        outlineHost={targetElement} surfaceElement={viewport}
        targets={Object.keys(runtime.project.instances).flatMap(id => { const target = nativeTarget(id); return target ? [target] : [] })}
        selection={view.interactionSelection} />}
      {canvasMode === 'edit' && nativeText.editor}
      {flowPreview && <SlideFlowDropGuide preview={flowPreview} mapping={mapping()} />}
      {inline.imageGuide}
      {canvasMode === 'edit' && marquee && <div aria-hidden="true" style={{ position: 'fixed', ...marquee, pointerEvents: 'none',
        background: '#2563eb22', border: '1px solid var(--accent)' }} />}
      {canvasMode === 'edit' && !contentDraft && selectedBoxes.map(({ spot, box }) =>
        <span key={spot.id} aria-hidden="true" data-author-field-identity={authorFieldIdentity(rootInstanceId, spot)}
          style={{ position: 'fixed', ...box, outline: '1px solid var(--accent)', pointerEvents: 'none' }} />)}
      {/* The field lives in a child realm. Its AI card follows the same
          measured selection as the handles, never the viewport-sized root. */}
      {canvasMode === 'edit' && !contentDraft && authorBounds && authorInteraction.selectedSpot &&
        <span aria-hidden="true" data-author-field-identity={authorFieldIdentity(authorInteraction.selectedSpot.instanceId, authorInteraction.selectedSpot)}
          style={{ position: 'fixed', ...authorBounds, pointerEvents: 'none' }} />}
      {canvasMode === 'edit' && !inline.active && (authorTarget ? <SlideLayerSelectionOverlay targets={[authorTarget]} scale={1} surfaceToPointer={IDENTITY_MATRIX} clipPath={clipPath}
        movable={fieldTransformable} resizable={fieldTransformable} rotatable={fieldTransformable} />
        : authorBounds ? <div data-program-field-selection="" aria-hidden="true" style={{ position: 'fixed', ...authorBounds, border: '1px solid var(--accent)', pointerEvents: 'none' }} />
          : selectedTargets.length > 0 ? <SlideLayerSelectionOverlay targets={selectedTargets} scale={1} surfaceToPointer={IDENTITY_MATRIX} clipPath={clipPath}
            movable={movable} resizable={movable} rotatable={movable} /> : null)}
    </div>
    {authorInteraction.editor}
    {office.editor}
  </main>
}
