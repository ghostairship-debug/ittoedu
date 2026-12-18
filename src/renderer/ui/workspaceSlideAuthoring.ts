import { componentContainers } from '../../shared/contracts/component-platform/project'
import { frameContainsPoint, frameToSpaceMatrix, invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix, type GeometryPoint } from '../../core/components/geometry'
import { isComponentVisibleAtSurface, type ComponentFrame, type ComponentEdit, type CourseProjectV10 } from '../../shared/contracts/component-platform'
import { normalizeElbowLineAuthoring, normalizeStraightLineAuthoring, resolveNativeLinePoints } from '../../shared/nativeLineGeometry'
import type { NativeLineGeometry } from '../../shared/contracts/native-v1/types'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { inlineSpatialRegion, resolveGroupSelectionIntent } from '../documents/containerEditingContext'
import { prepareFlowObjectDrop, prepareFlowObjectFreeDrop } from '../../core/course/courseFlowObjectDrop'
import { slideFlowFreeFrame, slideFlowInsertion, slideFlowPress, type SlideFlowPress, type SlideFlowPreview } from './flow/slideFlowDrop'
import { spatialWorldTargets } from '../componentPlatform/surfaces/spatial/targets'
import { spatialWorldClientMatrix } from '../../player/components/runtime/componentClientMatrix'
import { FreeTransformGesture, freeSurfaceTargets, hitFreeObject, marqueeFreeTargets, multiSelectionDragTargets, sameFreeTarget, selectedFreeTargets,
  type FreeObjectTarget, type FreeResizeHandle, type FreeSnapGuide } from '../componentPlatform/surfaces/slide'

export interface SlideAuthoringPointer { x: number; y: number; additive?: boolean; altKey?: boolean; shiftKey?: boolean }
/** The original down intent survives a content ACK without repeating its screen hit. */
export type SlideWorkspacePointerHit = ({ kind: 'object'; instanceId: string } | { kind: 'blank' }) & { activeGroupId?: string | null }
interface SlideSpatialProjection { host(id: string): HTMLElement | null; mapping(): AffineMatrix }
export interface SlideWorkspaceAuthoringState { project: CourseProjectV10; surfaceId: string; documentId: string; selectedInstanceIds: readonly string[]; activeStateId?: string | null; activeGroupId?: string | null; editingScope?: 'scene' | 'global'; spatial?: SlideSpatialProjection }
export interface SlideWorkspaceAuthoringPorts {
  read(): SlideWorkspaceAuthoringState | null
  capture(): CapturedCourseTarget
  select(ids: readonly string[]): void
  selectCanvas?(ids: readonly string[], groupId: string | null): void
  host?(id: string): HTMLElement | null
  commit(edits: ComponentEdit[], target: CapturedCourseTarget, historyGroup: string): Promise<unknown>
  report(message: string): void
}
export interface SlideWorkspaceAuthoringResult {
  preview: Record<string, ComponentFrame>
  guides: readonly FreeSnapGuide[]
  marquee: { start: GeometryPoint; end: GeometryPoint } | null
  flow?: SlideFlowPreview
  bodyObject?: string
}

/** Reframe a moved endpoint in its original affine parent space, preserving the opposite endpoint. */
export function proposeSlideLineHandle(target: FreeObjectTarget, geometry: NativeLineGeometry, handle: 'start' | 'end' | 'elbow', at: GeometryPoint) {
  const local = transformPoint(invertMatrix(frameToSpaceMatrix(target.frame, target.parentToSurface)), at)
  const points = resolveNativeLinePoints(geometry, target.frame.width, target.frame.height)
  const start = handle === 'start' ? local : points[0]!, end = handle === 'end' ? local : points.at(-1)!
  const value = geometry.kind === 'straight' ? normalizeStraightLineAuthoring(start, end)
    : normalizeElbowLineAuthoring(start, end, geometry.axis, handle === 'elbow'
      ? geometry.axis === 'horizontal' ? local.x : local.y
      : geometry.position * (geometry.axis === 'horizontal' ? target.frame.width : target.frame.height))
  if (!value) return null
  const frame: ComponentFrame = { width: value.frame.width, height: value.frame.height,
    transform: [...multiplyMatrices(target.frame.transform, [1, 0, 0, 1, value.frame.x, value.frame.y])] }
  return { frame, geometry: value.lineGeometry }
}

/** Keep world frames in their authored parent. Only their live camera and viewport
 * are projected into the page, in the same paint order as the owning region. */
export function slideWorkspaceTargets(project: CourseProjectV10, surfaceId: string, spatial?: SlideSpatialProjection) {
  const page = freeSurfaceTargets(project, surfaceId)
  if (!spatial || !project.instances[surfaceId]?.childIds?.some(id => project.instances[id]?.container?.kind === 'spatial')) return page
  return page.flatMap(target => {
    const area = inlineSpatialRegion(project, surfaceId, target.instanceId)
    if (!area) return [target]
    const world = spatial.host(area.id)?.querySelector<HTMLElement>('[data-component-spatial-world]')
    const camera = spatialWorldClientMatrix(world)
    if (!camera) return [target]
    const toPage = multiplyMatrices(invertMatrix(spatial.mapping()), camera)
    const children = spatialWorldTargets(project, area.id).map(child => ({
      ...child, parent: child.ancestors.length ? child.parent : { kind: 'instance' as const, instanceId: area.id },
      ancestors: [area.id, ...child.ancestors], parentToSurface: multiplyMatrices(toPage, child.parentToSurface),
    }))
    return [target, ...children]
  })
}

/** Derived eligibility. Hidden or locked ancestors protect the whole branch. */
export function listSlideWorkspaceHitTargets(state: SlideWorkspaceAuthoringState | null, at?: GeometryPoint): FreeObjectTarget[] {
  if (!state) return []
  return slideWorkspaceTargets(state.project, state.surfaceId, state.spatial).filter(target => {
    const root = target.ancestors[0] ?? target.instanceId
    const global = state.project.global.underlay.includes(root) || state.project.global.overlay.includes(root)
    if (state.editingScope === 'global' && !global) return false
    const area = inlineSpatialRegion(state.project, state.surfaceId, target.ancestors[0])
    if (at && area?.frame && !frameContainsPoint(area.frame, at)) return false
    return [target.instanceId, ...target.ancestors].every(id => {
      const instance = state.project.instances[id]
      return instance && isComponentVisibleAtSurface(instance, area && id !== area.id ? area.id : state.surfaceId)
    })
  })
}
const empty = (): SlideWorkspaceAuthoringResult => ({ preview: {}, guides: [], marquee: null })
const point = (pointer: SlideAuthoringPointer) => ({ x: pointer.x, y: pointer.y })
const CLICK_SLOP = 3

/** The mature workspace owns chrome/pan. This service only proposes affine edits. */
export function createSlideWorkspaceAuthoringController(ports: SlideWorkspaceAuthoringPorts) {
  type ClickTarget = { instanceId: string; groupId: string | null }
  const selectOne = ({ instanceId, groupId }: ClickTarget) => {
    if (ports.selectCanvas) ports.selectCanvas([instanceId], groupId)
    else ports.select([instanceId])
  }
  let gesture: { target: CapturedCourseTarget; value: FreeTransformGesture; edits: ComponentEdit[]; origin: GeometryPoint; moved: boolean; click?: ClickTarget
    dragId?: string; press?: SlideFlowPress } | null = null
  let marquee: { start: GeometryPoint; extend: readonly string[]; target: CapturedCourseTarget } | null = null
  let output = empty()
  const cancelGesture = () => { gesture = null; marquee = null; output = empty(); return output }
  const captureHit = (pointer: SlideAuthoringPointer, surfaceToPointer: AffineMatrix): SlideWorkspacePointerHit => {
    const state = ports.read()
    const at = transformPoint(invertMatrix(surfaceToPointer), point(pointer))
    const leaf = hitFreeObject(listSlideWorkspaceHitTargets(state, at), at, surfaceToPointer)
    return leaf ? { kind: 'object', instanceId: leaf.instanceId, activeGroupId: state?.activeGroupId ?? null }
      : { kind: 'blank', activeGroupId: state?.activeGroupId ?? null }
  }
  const pointerDown = (pointer: SlideAuthoringPointer, surfaceToPointer: AffineMatrix, handle?: FreeResizeHandle | 'rotate' | 'move', capturedHit?: SlideWorkspacePointerHit) => {
    const state = ports.read()
    if (!state) return cancelGesture()
    if (capturedHit && 'activeGroupId' in capturedHit && (capturedHit.activeGroupId ?? null) !== (state.activeGroupId ?? null)) {
      ports.report('编辑层级已改变，已取消原来的选择手势')
      return cancelGesture()
    }
    const targets = listSlideWorkspaceHitTargets(state)
    const at = transformPoint(invertMatrix(surfaceToPointer), point(pointer))
    let ids = [...state.selectedInstanceIds]
    const locked = (target: FreeObjectTarget) => [target.instanceId, ...target.ancestors].some(id => state.project.instances[id]?.locked)
    let selected: FreeObjectTarget[] | undefined, click: ClickTarget | undefined
    if (!handle) {
      const intent = capturedHit ?? captureHit(pointer, surfaceToPointer)
      if (intent.kind === 'blank') {
        marquee = { start: at, extend: pointer.additive ? ids : [], target: ports.capture() }
        if (!pointer.additive) ports.select([])
        return output = { ...empty(), marquee: { start: at, end: at } }
      }
      const resolved = resolveGroupSelectionIntent(state.project, state.surfaceId, intent.instanceId)
      if (!resolved) {
        ports.report('最初选择的对象已不存在或离开当前编辑范围')
        return cancelGesture()
      }
      if (pointer.additive) {
        ids = ids.includes(intent.instanceId) ? ids.filter(id => id !== intent.instanceId) : [...ids, intent.instanceId]
        ports.select(ids)
        return output = empty()
      }
      const leaf = targets.find(target => target.instanceId === intent.instanceId)
      const selectedGroup = leaf?.ancestors.find(id => ids.includes(id) && !inlineSpatialRegion(state.project, state.surfaceId, id))
      selected = selectedGroup ? selectedFreeTargets(targets, ids).filter(target => !locked(target))
        : multiSelectionDragTargets(targets, ids, intent.instanceId, locked)
      if (selected) click = resolved
      else { ids = [intent.instanceId]; selectOne(resolved) }
    }
    selected ??= selectedFreeTargets(targets, ids).filter(target => !locked(target))
    if (!selected.length) return cancelGesture()
    const single = (!handle || handle === 'move') && selected.length === 1 && selected[0].parent.kind !== 'global' ? selected[0] : undefined
    const id = single?.instanceId
    const press = id && !handle && ports.host && state.project.instances[id].container?.kind === 'flow'
      ? slideFlowPress(state.project, state.surfaceId, id, ports.host(id), pointer) : undefined
    // Moving a member on the canvas keeps its parent. An insertion would
    // detach it, so only offer the enclosing composition to the reading order.
    const area = inlineSpatialRegion(state.project, state.surfaceId, single?.ancestors[0])
    const dragId = area ? undefined : single?.ancestors[0] ?? id
    const snapTargets = targets.filter(target => inlineSpatialRegion(state.project, state.surfaceId, target.ancestors[0])?.id === area?.id)
    gesture = { target: ports.capture(), origin: point(pointer), moved: false, click, dragId: press?.sourceId ?? dragId, press, edits: [], value: new FreeTransformGesture({
      mode: handle === 'rotate' ? 'rotate' : handle && handle !== 'move' ? 'resize' : 'drag', handle: handle === 'rotate' || handle === 'move' ? undefined : handle,
      targets: selected, pointer: point(pointer), surfaceToPointer, snapTargets,
      designSize: area ? undefined : componentContainers(state.project).find(surface => surface.id === state.surfaceId)?.designSize,
    }) }
    return output = empty()
  }
  const pointerMove = (pointer: SlideAuthoringPointer, surfaceToPointer: AffineMatrix) => {
    if (marquee) {
      const end = transformPoint(invertMatrix(surfaceToPointer), point(pointer))
      return output = { ...empty(), marquee: { start: marquee.start, end } }
    }
    if (!gesture) return output
    if (!gesture.moved && Math.hypot(pointer.x - gesture.origin.x, pointer.y - gesture.origin.y) < CLICK_SLOP) return output
    gesture.moved = true
    const { dragId, target, press } = gesture
    const flow = dragId && ports.host && target.surfaceId && !pointer.altKey
      ? slideFlowInsertion(target.editingProject, target.surfaceId, ports.host, dragId, pointer, press) : undefined
    if (press) {
      const rect = ports.host?.(press.bodyId)?.getBoundingClientRect()
      const outside = rect && (pointer.x < rect.left || pointer.x > rect.right || pointer.y < rect.top || pointer.y > rect.bottom)
      return output = { ...empty(), flow: outside ? { kind: 'free', frame: slideFlowFreeFrame(press, pointer, surfaceToPointer) } : flow }
    }
    const proposal = gesture.value.update(point(pointer), { shift: pointer.shiftKey, alt: pointer.altKey }, surfaceToPointer)
    gesture.edits = proposal.edits
    if (flow?.active) return output = { ...empty(), flow, preview: { [flow.drop.sourceId]: flow.preview } }
    const preview: Record<string, ComponentFrame> = {}
    for (const edit of proposal.edits) if (edit.type === 'frame.set' && edit.frame) preview[edit.instanceId] = edit.frame
    return output = { preview, guides: proposal.guides, marquee: null, flow }
  }
  const pointerUp = async (pointer: SlideAuthoringPointer, surfaceToPointer: AffineMatrix) => {
    if (marquee) {
      const state = ports.read(), at = transformPoint(invertMatrix(surfaceToPointer), point(pointer))
      if (state && state.documentId === marquee.target.documentId && state.surfaceId === marquee.target.surfaceId
        && (state.activeGroupId ?? null) === (marquee.target.activeGroupId ?? null))
        {
          const ids = [...new Set([...marquee.extend, ...marqueeFreeTargets(listSlideWorkspaceHitTargets(state), marquee.start, at, state.activeGroupId)])]
          const isClick = Math.hypot(at.x - marquee.start.x, at.y - marquee.start.y) < CLICK_SLOP
          if (ports.selectCanvas) ports.selectCanvas(ids, isClick && !ids.length ? null : state.activeGroupId ?? null)
          else ports.select(ids)
        }
      return cancelGesture()
    }
    pointerMove(pointer, surfaceToPointer)
    const current = gesture, state = ports.read(), flow = output.flow
    cancelGesture()
    if (current?.press && !current.moved) return output = { ...empty(), bodyObject: current.press.sourceId }
    if (!current || !state || !(current.moved ? current.edits.length || current.press : current.click)) return output
    const latest = listSlideWorkspaceHitTargets(state)
    if (state.documentId !== current.target.documentId || state.surfaceId !== current.target.surfaceId ||
      (state.activeGroupId ?? null) !== (current.target.activeGroupId ?? null) ||
      state.activeStateId !== undefined && state.activeStateId !== current.target.activeStateId ||
      !current.value.targets.every(original => {
        const now = latest.find(target => target.instanceId === original.instanceId)
        return now && sameFreeTarget(original, now) && [now.instanceId, ...now.ancestors].every(id => !state.project.instances[id]?.locked)
      })) {
      ports.report('对象或父级位置已改变，已取消本次拖动')
      return output
    }
    if (!current.moved && current.click) { selectOne(current.click); return output }
    try {
      const project = current.target.editingProject
      if (flow?.kind === 'line' && flow.active) {
        await ports.commit(prepareFlowObjectDrop(project, flow.bodyId, flow.drop), current.target, crypto.randomUUID())
        selectOne({ instanceId: flow.bodyId, groupId: null })
      } else if (current.press) {
        if (flow?.kind !== 'free') return output
        const edits = prepareFlowObjectFreeDrop(project, current.press.sourceId, { kind: 'instance', instanceId: state.surfaceId }, flow.frame)
        await ports.commit(edits, current.target, crypto.randomUUID())
        selectOne({ instanceId: current.press.sourceId, groupId: null })
      } else await ports.commit(current.edits, current.target, crypto.randomUUID())
    }
    catch (error) { ports.report(error instanceof Error ? error.message : String(error)) }
    return output
  }
  return { captureHit, pointerDown, pointerMove, pointerUp, cancelGesture,
    ownsCurrentGesture() { const current=ports.read();return Boolean(gesture && current && current.documentId===gesture.target.documentId && current.surfaceId===gesture.target.surfaceId && (current.activeGroupId ?? null)===(gesture.target.activeGroupId ?? null)) },
    contextTarget(pointer: GeometryPoint, surfaceToPointer: AffineMatrix) {
      const state = ports.read(), at = transformPoint(invertMatrix(surfaceToPointer), pointer)
      const leaf = hitFreeObject(listSlideWorkspaceHitTargets(state, at), at, surfaceToPointer)
      const intent=state && leaf && resolveGroupSelectionIntent(state.project,state.surfaceId,leaf.instanceId)
      if(!intent)return null
      if(!state!.selectedInstanceIds.includes(intent.instanceId)){
        if(ports.selectCanvas)ports.selectCanvas([intent.instanceId],intent.groupId);else ports.select([intent.instanceId])
      }
      return intent.instanceId
    },
  }
}
