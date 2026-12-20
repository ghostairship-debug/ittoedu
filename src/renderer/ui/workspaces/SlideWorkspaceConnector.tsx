import { useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAssetObjectUrls } from '../useAssetObjectUrls'
import { pendingPropertyWrites } from '../properties/PropertyControls'
import type { ImportedImageAsset } from '../../project/assetManager'
import type { WorkspaceMediaDropHandler } from '../../lessonWorkspace/workspaceMediaDrop'
import { selectActiveSlideContentEdit, useEditorStore } from '../../store/editorStore'
import { programPlot } from '../../course/programWorkbookPlot'
import { useCourseV10Runtime } from '../../components/CourseV10RuntimeView'
import { SlideLocationWorkspace, type SlideWorkspaceSnapshot, type SlideWorkspacePorts } from './SlideLocationWorkspace'
import { insertNativeMediaDrop } from '../../app/useMediaImport'
import { insertTextAndEdit } from '../../app/insertTextAndEdit'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { componentContainers } from '../../../shared/contracts/component-platform/project'
import { componentBackgroundAssetIds } from '../../../shared/componentBackgroundPaint'

interface SlideWorkspaceConnectorProps {
  onAddImage(x?: number, y?: number): void
  onAddVideo(x?: number, y?: number): void
  onSelectImageAsset(): Promise<ImportedImageAsset | null>
  onDropWorkspaceMedia?: WorkspaceMediaDropHandler
}
/** Original Slide entry point, consuming the document Bridge and persistent R0 world. */
export function SlideWorkspaceConnector(props: SlideWorkspaceConnectorProps) {
  const { workbookTabs } = useWorkspaceMediaSource()
  const runtime = useCourseV10Runtime()
  const runtimeRef = useRef(runtime); runtimeRef.current = runtime
  const backgroundAssets = useMemo(() => {
    const files: Record<string, Uint8Array> = {}, mimeTypes: Record<string, string> = {}
    const ids = new Set([...componentBackgroundAssetIds(runtime.project.background),
      ...componentContainers(runtime.project).flatMap(surface => componentBackgroundAssetIds(surface.background))])
    for (const id of ids) {
      const bytes = runtime.resources.assets[id]
      if (!bytes) continue
      files[id] = bytes
      mimeTypes[id] = runtime.project.assets[id]?.mimeType ?? 'application/octet-stream'
    }
    return { files, mimeTypes }
  }, [runtime.project, runtime.resources.assets])
  const assetUrls = useAssetObjectUrls(backgroundAssets.files, backgroundAssets.mimeTypes)
  const assetUrlsRef = useRef(assetUrls); assetUrlsRef.current = assetUrls
  const source = useEditorStore(useShallow(state => ({
    courseView: state.courseView, canvasMode: state.canvasMode,
    contentEdit: selectActiveSlideContentEdit(state), drawTool: state.slideDrawTool, editingScope: state.editingScope, backgroundPreview: state.previewBackgroundColor,
  })))
  const read = (): SlideWorkspaceSnapshot => {
    const state = useEditorStore.getState(), view = state.courseBridge.read()
    return {
      project: view.activeDocumentId === runtime.documentId ? runtimeRef.current.project : null,
      resources: runtimeRef.current.resources,
      documentId: view.activeDocumentId, epoch: view.snapshot?.epoch, surfaceId: view.surfaceId, selectedInstanceIds: view.selectedInstanceIds,
      interactionSelection: view.interactionSelection,
      rootInstanceId: view.rootInstanceId, editingContainerId: view.editingContainerId, activeGroupId: view.activeGroupId,
      activation: view.activation, activeStateId: view.activeStateId,
      canvasMode: state.canvasMode, contentEdit: selectActiveSlideContentEdit(state), drawTool: state.slideDrawTool, assetUrls: assetUrlsRef.current, editingScope: state.editingScope,
    }
  }
  const snapshot: SlideWorkspaceSnapshot = {
    project: source.courseView.activeDocumentId === runtime.documentId ? runtime.project : null,
    resources: runtime.resources,
    documentId: source.courseView.activeDocumentId, epoch: source.courseView.snapshot?.epoch, surfaceId: source.courseView.surfaceId, selectedInstanceIds: source.courseView.selectedInstanceIds,
    interactionSelection: source.courseView.interactionSelection,
    rootInstanceId: source.courseView.rootInstanceId, editingContainerId: source.courseView.editingContainerId, activeGroupId: source.courseView.activeGroupId,
    activation: source.courseView.activation, activeStateId: source.courseView.activeStateId,
    canvasMode: source.canvasMode, contentEdit: source.contentEdit, drawTool: source.drawTool, assetUrls, editingScope: source.editingScope,
  }
  useEffect(() => {
    runtime.setPlaying(source.canvasMode === 'run')
  }, [runtime.setPlaying, source.canvasMode])
  const ports = useMemo<SlideWorkspacePorts>(() => {
    const state = () => useEditorStore.getState()
    const report = (message: string) => state().setStatus(message)
    const safe = (result: unknown) => { void Promise.resolve(result).catch(error => report(error instanceof Error ? error.message : String(error))) }
    const navigation = runtime.navigation.editorPort()
    const localContainerId = runtime.surfaceId && !runtime.project.rootIds.includes(runtime.surfaceId) ? runtime.surfaceId : null
    return {
      read, report,
      capture: documentId => state().courseBridge.captureTarget(documentId ?? runtime.documentId),
      captureGestureTarget: documentId => state().courseBridge.captureOwnedTarget(documentId ?? runtime.documentId),
      commit: async (edits, target, group) => {
        const bridge = state().courseBridge, command = bridge.capture(edits, target)
        // Pointerdown may still be applying a workbook edit. Preserve undo order
        // while keeping the original gesture's target and conflict checks.
        const earlier = pendingPropertyWrites(target.documentId)
        if (earlier.length) await Promise.all(earlier)
        return bridge.editCaptured(command, group)
      },
      edit: (edits, group) => runtime.edit(edits, group),
      select: ids => runtime.selectInstances(ids),
      selectCanvas: (ids, groupId, point) => {
        const { courseView: view, courseBridge } = state()
        const { snapshot, surfaceId, activeStateId } = view
        // Keep this paint observation with the click, never re-read the inspector at send time.
        const hit = point && ids.length === 1 ? programPlot(runtimeRef.current.project.instances[ids[0]!]) : undefined
        courseBridge.selectInstances(runtime.documentId, ids, undefined, groupId,
          point && snapshot?.documentId === runtime.documentId && surfaceId
            ? { x: point.x, y: point.y, surfaceId, stateId: activeStateId, epoch: snapshot.epoch, revision: snapshot.revision,
              ...(hit && { plot: { mark: hit.mark, rendered: hit.rendered } }) } : undefined)
      },
      selectAuthorSpot: spot => state().courseBridge.selectAuthorSpot(runtime.documentId, spot),
      selectSurface: id => state().courseBridge.selectSurface(runtime.documentId, id),
      enterGroup: id => state().navigateCourseView(documentId => state().courseBridge.enterGroup(documentId, id)),
      leaveGroup: () => state().navigateCourseView(documentId => state().courseBridge.leaveGroup(documentId)),
      enterContainer: id => state().navigateCourseView(documentId => {
        state().courseBridge.enterContainer(documentId, id); state().setEditingScope('scene')
      }),
      resetPlayback: async playing => {
        if (!state().courseView.snapshot?.humanEditingBlocked) await state().commitSlideContentEdit()
        const current = runtimeRef.current, scope = state().courseView.surfaceId
        await current.resetPlayback(playing, scope && !current.project.rootIds.includes(scope) ? scope : undefined)
        if (state().courseView.activeDocumentId !== runtime.documentId) runtime.setPlaying(false)
      },
      setCanvasMode: mode => state().setCanvasMode(mode),
      setDrawTool: tool => state().setSlideDrawTool(tool),
      paste: () => { safe(state().pasteNodes()) }, selectAll: () => state().selectAllNodes(),
      beginTextEdit: id => state().beginSlideDataEdit(id),
      beginSpotEdit: (spot, target) => state().beginSlideSpotEdit(spot, target, () => runtime.world.authorSpots().find(current =>
        current.instanceId === spot.instanceId && current.kind === spot.kind
        && (spot.authorKey ? current.authorKey === spot.authorKey && JSON.stringify(current.scope ?? {}) === JSON.stringify(spot.scope ?? {})
          : current.id === spot.id && current.mountGeneration === spot.mountGeneration))),
      updateSpotDraft: (value, composing) => state().updateSlideSpotDraft(value, composing),
      authorSpots: () => runtime.world.authorSpots(), subscribeAuthorSpots: runtime.world.subscribeAuthorSpots,
      previewAuthorSpot: (id, geometry) => runtime.world.previewAuthorSpot(id, geometry),
      teacherController: localContainerId ? navigation.forContainer?.(localContainerId) ?? navigation : navigation,
      containerViewState: runtime.containerViewState,
      renderContainer: (id, project) => runtimeRef.current.renderInstance(id, project),
      registerObservation: runtime.registerObservation,
      navigationChanged: runtime.navigation.changed,
      updateDataDraft: (data, composing, height, width, rangeProjection, historyGroup, layoutReady) => state().updateSlideDataDraft(data, composing, height, width, rangeProjection, historyGroup, layoutReady),
      setTextComposing: active => state().setSlideTextEditComposing(active),
      commitTextEdit: () => state().commitSlideContentEdit(), cancelTextEdit: () => state().cancelTextEdit(),
      commitTextInput: () => state().commitSlideContentInput(),
      preserveTextEdit: () => state().retainTextEdit(),
      undo: () => { safe(state().undo()) }, redo: () => { safe(state().redo()) },
      onElement: runtime.onElement, onTargetElement: runtime.onTargetElement,
      addTextNode: (x, y, intent) => safe(intent === 'edit' ? insertTextAndEdit(x, y) : state().addTextNode(x, y)),
      addFormulaNode: (x, y) => safe(state().addFormulaNode(x, y)),
      addRectangleNode: (x, y) => safe(state().addRectangleNode(x, y)),
      addShapeNode: (type, x, y) => safe(state().addShapeNode(type, x, y)),
      addTableNode: (x, y) => safe(state().addTableNode(x, y)),
      addChartNode: (type, x, y) => safe(state().addChartNode(type, x, y)),
      addExternalComponentNode: (id, x, y, preset, sourceInstanceId) => safe(state().addExternalComponentNode(id, x, y, preset, sourceInstanceId)),
      drawShapeNode: (input, target) => safe(state().drawSlideShapeNode(input, target)),
    }
  }, [runtime.documentId, runtime.world, runtime.navigation, runtime.onElement, runtime.onTargetElement, runtime.selectInstances, runtime.edit, runtime.resetPlayback, runtime.registerObservation, runtime.containerViewState, runtime.surfaceId])
  return <SlideLocationWorkspace snapshot={snapshot} ports={ports} documentId={snapshot.documentId} {...props}
    onDropNativeMedia={(files, at, target) => {
      const owner = useEditorStore.getState()
      void insertNativeMediaDrop(owner.courseKernel, target, files, at, workbookTabs)
        .then(result => { if (result.issues.length) ports.report(result.issues.join('\n')) })
        .catch(error => ports.report(String(error)))
    }} />
}
