import { AlignHorizontalJustifyStart, Baseline, ChevronsDownUp, ChevronsUpDown, Crop, Eye, EyeOff, Film, ImageIcon, Lock, MessageSquarePlus, PaintBucket, Play, Repeat, Scan, Sigma, SlidersHorizontal, Square, Type, Unlock, VolumeX } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { isStrokeOnlyShapeType } from '../../shared/contracts/native-v1'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'
import { useCourseEditorActions } from '../documents/CourseEditorActionsContext'
import { selectionObjectCommands } from '../composition/selection/selectionObjectCommands'
import { useContextMenu, type MenuCommand } from '../editing/commands/CommandMenu'
import { IMAGE_FIT_LABEL, multiObjectCommands, singleObjectCommands, type SingleObjectState } from '../editing/commands/objectCommands'
import { OBJECT_CONTEXT_MENU_EVENT, OBJECT_EDIT_EVENT, IMAGE_EDIT_EVENT, requestAuthorFieldAction, requestObjectEdit, type ImageEditRequest, type ObjectContextMenuRequest } from '../editing/commands/objectContextMenu'
import { ImageEditControls, ImageEditPanel } from '../editing/image/ImageEditPanel'
import { WorkspaceImagePicker } from '../editing/image/WorkspaceImagePicker'
import { replaceCourseImageAtTarget } from '../media/commitCourseMediaAuthoring'
import { ImageCropOverlay } from '../editing/crop/ImageCropOverlay'
import { SlideLightActions, slideLightMenuItems } from '../editing/quickbar/SlideLightActions'
import type { SlideLightCommand } from '../editing/commands/slideLightCommands'
import { ElementAiButton } from './elementCards/ElementAiCard'
import { elementCardKey } from './elementCards/elementCardController'
import { placeQuickBar, rotatedBoundingBox, unionBoxes, visibleBounds, type QuickBarAnchor, type QuickBarBounds, type QuickBarRect } from '../editing/quickbar/placeQuickBar'
import { QuickBarAiButton, QuickBarButton, QuickBarColorButton, QuickBarLabel, QuickBarMenu, QuickBarPopoverButton, QuickBarSeparator, SelectionQuickBar } from '../editing/quickbar/SelectionQuickBar'
import { usePointerGesture } from '../editing/quickbar/usePointerGesture'
import { usePropertiesContext } from '../ui/properties/PropertiesContextAdapter'
import type { PropertiesContext } from '../ui/properties/PropertiesContext'
import type { FlowPropertiesContext } from '../ui/properties/FlowPropertiesPanel'
import type { PropertiesItemView, PropertiesPatch } from '../ui/properties/SlideNativePropertiesPanel'
import { captureSelection, captureCourseInstanceSelection, captureCourseAuthorField, captureCourseAuthorFields, usePinnedSelection, workbenchSelection } from './SelectionContextController'
import type { ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import { authorFieldIdentity, interactionSelectionIdentity, selectedTextNeighbors, selectionMatchesSpot } from '../documents/interactionSelection'
import { courseAuthorFieldTarget } from '../../core/tools/ToolTargets'
import { readRuntimeAuthorSpots, useRuntimeLightEditView } from '../composition/runtime/runtimeLightEditCommands'
import { RuntimePageTextList } from './RuntimePageText'
import './selectionContext.css'
import { directPageRegion, parentEditingGroup } from '../documents/containerEditingContext'
import { courseAdjustmentDraft } from '../documents/courseAdjustment'
import { useEditorStore } from '../store/editorStore'
import { proEditorRailController } from '../ui/proEditorRailController'
import { frameCorners, multiplyMatrices, type AffineMatrix } from '../../core/components/geometry'
import { componentParentMatrix } from '../composition/crossSurfaceCommands'
import { componentIsLocked, owningContainer } from '../../shared/contracts/component-platform/project'
import { officeViewLabel } from '../composition/officeViewLabel'
import { TextFormatActions, textFormatTogglePatch } from '../editing/quickbar/TextFormatActions'
import { editorShortcut, type TextFormatShortcut } from '../../shared/editorShortcuts'
import { isEditorTextInputEvent } from '../course/editorActionRouting'
import { authorSpotFormatView, authorSpotStylePatch } from '../componentPlatform/surfaces/slide/authorSpotFormatting'
import { authorSpotImageEdits, authorSpotStyleEdits } from '../../core/components/authoring/componentAuthorEdits'
import { slideLightObjectCommands } from '../editing/commands/slideLightCommands'

type ObjectProperties = Extract<PropertiesContext, { kind: 'slide-native' | 'multi-selection' }>
type GlobalProperties = Extract<PropertiesContext, { kind: 'course-global' }>
type GlobalObjectProperties = GlobalProperties & { readonly selected: NonNullable<GlobalProperties['selected']> }
/** One selected object, whichever surface owns it. */
interface SingleObject { view: PropertiesItemView; patch(patch: PropertiesPatch): void; replaceImage?: () => void; editText?: () => void; disabledReason: string | null; controller?: boolean }
type Box = QuickBarRect & { rotation?: number }

/** The Store selection and the document selection must identify the same objects. */
export function matchesObjectProperties(context: PropertiesContext, itemIds: readonly string[]): context is ObjectProperties {
  if (context.kind === 'slide-native') return itemIds.length === 1 && context.view.id === itemIds[0]
  if (context.kind !== 'multi-selection' || itemIds.length < 2 || context.items.length !== itemIds.length) return false
  const ids = new Set(context.items.map(item => item.id))
  return ids.size === itemIds.length && itemIds.every(id => ids.has(id))
}
/** A global-layer object (the teacher controller among them) selected alone. */
function matchesGlobalObject(context: PropertiesContext, itemIds: readonly string[]): context is GlobalObjectProperties {
  return context.kind === 'course-global' && context.mode === 'selected' && itemIds.length === 1 && context.selected?.view.id === itemIds[0]
}
/** A Flow paper object selected alone, as the properties context reports it. */
function matchesFlowOverlay(context: PropertiesContext, itemIds: readonly string[]): context is FlowPropertiesContext {
  return (context.kind === 'flow-page' || context.kind === 'flow-block' || context.kind === 'flow-component') && itemIds.length === 1 && context.native?.view.id === itemIds[0]
}

import { stepFontSize } from '../../shared/fontSizeStep'
export { stepFontSize } from '../../shared/fontSizeStep'
/** Usual clearance for a rotation handle above the frame. */
const ROTATION_HANDLE_CLEARANCE = 34
const OBJECT_BAR_ROW = { width: 0, height: 34 } // Fixed row height in quickBar.css, before measuring its width.

function run(action: () => unknown, onError: (message: string) => void) {
  try { void Promise.resolve(action()).catch(error => onError(error instanceof Error ? error.message : String(error))) }
  catch (error) { onError(error instanceof Error ? error.message : String(error)) }
}

/** What an element's AI card calls it: the start of its text, else its name. */
function elementLabel(view: PropertiesItemView): string {
  const text = view.type === 'text' ? view.text.replace(/\s+/g, ' ').trim().slice(0, 16) : ''
  return text || view.name || '所选对象'
}

/** Type-specific common actions of one selected object; everything else stays in the editor. */
function ObjectActions({ view, patch, replaceImage, editText, extra = {} }: { view: PropertiesItemView; patch(patch: PropertiesPatch): void; replaceImage?: () => void; editText?: () => void; extra?: Pick<SingleObjectState, 'editFormula' | 'crop' | 'fit' | 'replaceVideo'> }) {
  if (view.type === 'text') {
    return <TextFormatActions view={view} patch={patch} editText={editText} />
  }
  if (view.type === 'formula') return <>
    {extra.editFormula && <QuickBarButton label="编辑公式" icon={<Sigma size={14} />} onClick={extra.editFormula} />}
    <QuickBarColorButton label="公式颜色" icon={<Baseline size={14} />} value={view.style.color} onPick={color => { if (color) patch({ style: { color } }) }} />
  </>
  if (view.type === 'image') {
    const { crop, fit } = extra
    return <>
      {replaceImage && <QuickBarButton label="替换图片" text="替换" icon={<ImageIcon size={14} />} onClick={replaceImage} />}
      {crop && <QuickBarButton label={crop.disabledReason ?? '裁剪'} text="裁剪" icon={<Crop size={14} />} disabled={Boolean(crop.disabledReason)} onClick={crop.run} />}
      {fit && <QuickBarPopoverButton label="显示方式" text={IMAGE_FIT_LABEL[fit.value].replace(/（.*）/, '')} icon={<Scan size={14} />} popoverLabel="显示方式" popupRole="menu">
        {close => <div className="selection-quick-bar__menu" role="menu" aria-label="显示方式">
          {(['contain', 'cover', 'stretch'] as const).map(mode => <button key={mode} type="button" role="menuitemradio" aria-checked={fit.value === mode}
            onMouseDown={event => event.preventDefault()} onClick={() => { close(); if (fit.value !== mode) fit.set(mode) }}>{IMAGE_FIT_LABEL[mode]}</button>)}
        </div>}
      </QuickBarPopoverButton>}
    </>
  }
  if (view.type === 'video') return <>
    {extra.replaceVideo && <QuickBarButton label="替换视频" text="替换" icon={<Film size={14} />} onClick={extra.replaceVideo} />}
    <QuickBarButton label="自动播放" icon={<Play size={14} />} pressed={view.autoplay} onClick={() => patch({ autoplay: !view.autoplay })} />
    <QuickBarButton label="循环播放" icon={<Repeat size={14} />} pressed={view.loop} onClick={() => patch({ loop: !view.loop })} />
    <QuickBarButton label="静音" icon={<VolumeX size={14} />} pressed={view.muted} onClick={() => patch({ muted: !view.muted })} />
  </>
  if (view.type === 'shape') return <>
    {!isStrokeOnlyShapeType(view.shapeType) && <QuickBarColorButton label="填充颜色" icon={<PaintBucket size={14} />} value={view.style.fillColor} onPick={fillColor => { if (fillColor) patch({ solidFillColor: fillColor }) }} />}
    <QuickBarColorButton label={isStrokeOnlyShapeType(view.shapeType) ? '线条颜色' : '边框颜色'} icon={<Square size={14} />} value={view.style.borderColor} onPick={borderColor => { if (borderColor) patch({ style: { borderColor } }) }} />
  </>
  return null
}

const MULTI_ALIGN = [['left', '左对齐'], ['center', '水平居中'], ['right', '右对齐'], ['top', '顶对齐'], ['middle', '垂直居中'], ['bottom', '底对齐']] as const
const sortedIds = (ids: readonly string[]) => JSON.stringify([...ids].sort())

export function NativeSelectionContext({ documentId, revision, surfaceId, locationId: legacyLocationId, itemIds, stateId, sceneItemIds = [], enabled, bounds, authorBounds, textEditing = false, ownsDocumentSelection = true, authorSpot, children, extraMenuItems = [], onCropImage, hideQuickBar = false, onImageEditingChange }: {
  documentId?: string | null; revision: number; surfaceId?: string | null; locationId?: string | null; itemIds: readonly string[]; stateId?: string | null; sceneItemIds?: readonly string[]; enabled: boolean
  bounds?(itemId: string): Box | null
  /** Current field geometry, resolved by the owning workspace; never the enclosing object's frame. */
  authorBounds?(): Box | null
  authorSpot?: ComponentAuthorSpot
  /** The current input owner supplies this same quick bar while its content is edited. */
  textEditing?: boolean
  /** Whether this control reports the document's current selection; Flow's text selection reports its own. */
  ownsDocumentSelection?: boolean
  /** Surface-specific actions join the current selection's one bar. */
  children?: ReactNode
  extraMenuItems?: readonly MenuCommand[]
  onCropImage?(): void
  hideQuickBar?: boolean
  onImageEditingChange?(editing: boolean): void
}) {
  const locationId = surfaceId ?? legacyLocationId
  const pageText = useRuntimeLightEditView(itemIds.length === 1 ? itemIds[0]! : '')
  const courseView = useEditorStore(state => state.courseView)
  const interaction = courseView.activeDocumentId === documentId ? courseView.interactionSelection : null
  const selectedField = interaction?.kind === 'author-field' ? { ...interaction.field, instanceId: interaction.instanceId } : undefined
  const selectedFields = interaction?.kind === 'author-fields' ? interaction : undefined
  const selectedAuthor = authorSpot && selectionMatchesSpot(interaction, authorSpot) ? authorSpot : undefined
  const authorIdentity = selectedField || selectedFields ? interactionSelectionIdentity(interaction) : ''
  const selectedFieldValue = selectedAuthor ?? selectedField
  const graphic = authorInlineGraphic(selectedFieldValue)
  const fieldLabel = graphic ? `所选 ${graphic} 图形` : selectedField?.kind === 'text' ? '所选内部文字' : '所选内部图片'
  const marker = useRef<HTMLSpanElement>(null)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const actions = useCourseEditorActions()
  const context = usePropertiesContext({ onReplaceImage: () => actions?.replaceImage() })
  const project = useEditorStore(state => state.courseView.project)
  const editingProject = useEditorStore(state => state.courseView.editingProject)
  const globalCount = project ? itemIds.filter(id => {
    let owner = owningContainer(project, id)
    while (owner?.kind === 'instance') owner = owningContainer(project, owner.instanceId)
    return owner?.kind === 'global'
  }).length : 0
  const globalNotice = globalCount ? globalCount === itemIds.length
    ? '全局元素，修改会影响所有场景'
    : `含全局元素（${globalCount} 项），修改全局元素会影响所有场景` : null
  useSyncExternalStore(workbenchSelection.subscribe, workbenchSelection.readVersion)
  const pinned = usePinnedSelection(documentId)
  const gesture = usePointerGesture(root)
  const [pinnedBoxes, setPinnedBoxes] = useState<Box[]>([])
  const [{ anchor, rotationHandles }, setPlacement] = useState<{ anchor: QuickBarRect | null; rotationHandles: QuickBarRect[] }>({ anchor: null, rotationHandles: [] })
  const [view, setView] = useState<QuickBarBounds | null>(null)
  const [notice, setNotice] = useState('')
  // The image being cropped in place (M21); any change of selection ends it.
  const [cropping, setCropping] = useState<string | null>(null)
  const [imageEditing, setImageEditing] = useState(false)
  const barSuspended = gesture || cropping !== null || imageEditing
  const showBar = enabled && !textEditing && !hideQuickBar && !barSuspended
  useEffect(() => { onImageEditingChange?.(imageEditing); return () => onImageEditingChange?.(false) }, [imageEditing, onImageEditingChange])
  const ids = JSON.stringify(itemIds), sceneIds = JSON.stringify(sceneItemIds)
  const formatShortcut = useRef<{ identity?: string; toggle(key: TextFormatShortcut, fromInput: boolean): void } | null>(null)
  formatShortcut.current = null
  useLayoutEffect(() => { setRoot(marker.current?.closest('main') ?? null) }, [])
  useEffect(() => {
    if (!root) return
    const keydown = (event: KeyboardEvent) => {
      const owner = formatShortcut.current, key = editorShortcut(event)
      if (!owner || event.defaultPrevented || key !== 'bold' && key !== 'italic' && key !== 'underline') return
      const target = event.target instanceof Element ? event.target : null
      const plain = target?.closest('.canvas-plain-text-editor')
      if (plain) {
        // Professional inputs can carry the identity on their surrounding
        // author-field host. A different field never borrows this selection.
        if (!owner.identity || target?.closest('[data-author-field-identity]')?.getAttribute('data-author-field-identity') !== owner.identity) return
      } else if (isEditorTextInputEvent(event) || target?.closest('.ProseMirror,[contenteditable="true"]')) return
      event.preventDefault(); event.stopPropagation(); owner.toggle(key, Boolean(plain))
    }
    // The current workspace selection already owns these format actions. Read
    // its scoped key before the plain input suppresses browser rich formatting.
    root.addEventListener('keydown', keydown, true)
    return () => root.removeEventListener('keydown', keydown, true)
  }, [root])
  // Right-click: the workspace selects what is under the pointer and asks for that selection's menu (M21).
  const contextMenu = useContextMenu()
  const menuRequestState = useRef<{ ids: string; identity: string; items: MenuCommand[] }>({ ids: '[]', identity: '', items: [] })
  useEffect(() => {
    if (!root) return
    const request = (event: Event) => {
      const detail = (event as CustomEvent<ObjectContextMenuRequest>).detail
      const current = menuRequestState.current
      if (!detail || sortedIds(detail.itemIds) !== current.ids || !current.items.length) return
      if ((detail.selectionIdentity ?? '') !== current.identity) return
      event.preventDefault()
      contextMenu.open({ x: detail.x, y: detail.y }, '对象操作', [...(detail.extra ?? []), ...current.items])
    }
    root.addEventListener(OBJECT_CONTEXT_MENU_EVENT, request)
    return () => root.removeEventListener(OBJECT_CONTEXT_MENU_EVENT, request)
  }, [root, contextMenu.open])
  useLayoutEffect(() => {
    // Menu commands belong to the selection that opened them. A keyboard
    // selection change or tab/state switch ends that menu before it can run.
    contextMenu.close()
    setNotice(''); setCropping(null); setImageEditing(false)
  }, [documentId, locationId, ids, stateId, enabled, authorIdentity, contextMenu.close])
  useEffect(() => {
    if (!documentId || !ownsDocumentSelection || !enabled) return
    return workbenchSelection.registerSelectionClearer(documentId, targets => {
      const owner = useEditorStore.getState(), current = owner.courseView.interactionSelection
      if (owner.courseView.activeDocumentId !== documentId) return
      if (current?.kind === 'author-fields') {
        const rootId = owner.courseView.surfaceId ?? owner.courseView.rootInstanceId
        if (!rootId) return
        const remaining = targets ? current.fields.filter(field => {
          const target = courseAuthorFieldTarget(rootId, { ...field, instanceId: current.instanceId }, owner.courseView.activeStateId)
          return !targets.some(value => JSON.stringify(value) === JSON.stringify(target))
        }) : []
        if (remaining.length !== current.fields.length) owner.courseBridge.selectInteraction(documentId,
          remaining.length > 1 ? { ...current, fields: remaining } : remaining.length
            ? { kind: 'author-field', field: remaining[0]!, instanceId: current.instanceId } : null)
        return
      }
      if (current?.kind === 'author-field') {
        let target: ReturnType<typeof courseAuthorFieldTarget> | undefined
        const rootId = owner.courseView.surfaceId ?? owner.courseView.rootInstanceId
        try { if (rootId) target = courseAuthorFieldTarget(rootId, { ...current.field, instanceId: current.instanceId }, owner.courseView.activeStateId) } catch { return }
        if (!targets || target && targets.some(value => JSON.stringify(value) === JSON.stringify(target))) owner.courseBridge.selectInteraction(documentId, null)
        return
      }
      const removed = targets?.flatMap(target => target.kind === 'course-instance' && !target.authorField && !target.dataPath && target.from === undefined && target.to === undefined ? [target.instanceId] : target.kind === 'course-object' ? [target.itemId] : []) ?? []
      owner.selectNodes(targets ? owner.courseView.selectedInstanceIds.filter(id => !removed.includes(id)) : [])
    })
  }, [documentId, ownsDocumentSelection, enabled])
  useEffect(() => {
    if (!documentId || !ownsDocumentSelection) return
    workbenchSelection.observeSnapshot(documentId, revision, courseView.snapshot, snapshot => {
      if (!enabled || !locationId) return null
      const point = interaction?.kind === 'objects' && interaction.point
      if (point && point.surfaceId === locationId && point.stateId === (stateId ?? null)
        && point.epoch === snapshot.epoch && point.revision === snapshot.revision) {
        const capture = itemIds.length ? captureCourseInstanceSelection(snapshot, locationId, itemIds, undefined, stateId)
          : captureSelection(snapshot, [{ kind: 'course-surface', surfaceId: locationId }], '当前页面')
        const { plot, ...position } = point
        const rendered = plot?.rendered
        return { ...capture, canvasPoint: { ...position, ...(typeof rendered === 'string' && rendered.length <= 512 && { rendered }) } }
      }
      if (!itemIds.length) return null
      if (selectedFields) return captureCourseAuthorFields(snapshot, locationId, selectedFields, stateId)
      if (!selectedFieldValue) return captureCourseInstanceSelection(snapshot, locationId, itemIds, undefined, stateId)
      const capture = captureCourseAuthorField(snapshot, locationId, selectedFieldValue, stateId)
      if (selectedAuthor?.kind === 'text' && !selectedAuthor.sourceRegion) {
        const neighbors = selectedTextNeighbors(selectedAuthor, readRuntimeAuthorSpots(documentId, selectedAuthor.instanceId))
        if (neighbors) capture.textNeighbors = { ...neighbors, revision, epoch: snapshot.epoch }
      }
      return capture
    })
  }, [documentId, revision, locationId, ids, stateId, enabled, ownsDocumentSelection, authorIdentity, interaction, courseView.snapshot])
  useLayoutEffect(() => {
    if (!root) return
    const selectedPinned = pinned?.targets.filter(t => t.kind === 'course-instance' && t.surfaceId === locationId && (t.stateId ?? null) === (stateId ?? null)) ?? []
    const handles = root.getElementsByClassName('teacher-controller-overlay__handle')
    const locate = (id: string): Box | null => {
      const explicit = bounds?.(id)
      if (explicit) return explicit
      // A teacher controller is anchored where it is shown (collapsed, kept in view), not at its stored full frame.
      const element = [...root.querySelectorAll<HTMLElement>('[data-controller-authoring-id]')].find(element => element.dataset.controllerAuthoringId === id)
        ?? [...root.querySelectorAll<HTMLElement>('[data-component-instance]')].find(element => element.dataset.componentInstance === id)
        ?? [...root.querySelectorAll<HTMLElement>('[data-layer-item-id]')].find(element => element.dataset.layerItemId === id)
      const rect = element?.getBoundingClientRect()
      return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
    }
    const locateField = (identity: string): Box | null => {
      const element = [...root.querySelectorAll<HTMLElement>('[data-author-field-identity]')].find(value => value.dataset.authorFieldIdentity === identity)
      const rect = element?.getBoundingClientRect()
      return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
    }
    const paint = () => {
      const nextView = visibleBounds(root)
      setView(previous => JSON.stringify(previous) === JSON.stringify(nextView) ? previous : nextView)
      const nextPinned = selectedPinned.flatMap(target => {
        if (target.kind !== 'course-instance') return []
        const precise = target.authorField || target.dataPath || target.from !== undefined || target.to !== undefined
        const identity = target.authorField ? authorFieldIdentity(target.instanceId, target.authorField)
          : target.dataPath && target.fieldScope !== 'flowLayout' && target.from === undefined && target.to === undefined ? authorFieldIdentity(target.instanceId, { kind: 'text', dataPath: target.dataPath, fieldScope: target.fieldScope ?? 'data', initialValue: '' }) : ''
        const box = precise ? identity ? (identity === authorIdentity ? authorBounds?.() : null) ?? locateField(identity) : null : locate(target.instanceId)
        return box ? [box] : []
      })
      setPinnedBoxes(previous => JSON.stringify(previous) === JSON.stringify(nextPinned) ? previous : nextPinned)
      const fieldBox = authorIdentity ? authorBounds?.() ?? locateField(authorIdentity) : null
      const nextAnchor = authorIdentity ? fieldBox ? rotatedBoundingBox(fieldBox) : null : unionBoxes(itemIds.flatMap(id => { const box = locate(id); return box ? [rotatedBoundingBox(box)] : [] }))
      // Read the rendered handles alongside the selection only when the bar will flip below it.
      const rotationHandles: QuickBarRect[] = []
      if (nextAnchor && showBar && placeQuickBar(nextAnchor, nextView, OBJECT_BAR_ROW, 8, ROTATION_HANDLE_CLEARANCE).placement === 'below') {
        for (const handle of handles) {
          if (handle.getAttribute('data-handle') !== 'rotate') continue
          const { left, top, width, height } = handle.getBoundingClientRect()
          if (width && height) rotationHandles.push({ left, top, width, height })
        }
      }
      const placement = { anchor: nextAnchor, rotationHandles }
      setPlacement(previous => JSON.stringify(previous) === JSON.stringify(placement) ? previous : placement)
    }
    paint(); window.addEventListener('resize', paint); window.addEventListener('scroll', paint, true); root.addEventListener('playback-view-change', paint)
    const observer = new MutationObserver(paint); observer.observe(root, { childList: true, subtree: true })
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(paint)
    resized?.observe(root)
    return () => { observer.disconnect(); resized?.disconnect(); window.removeEventListener('resize', paint); window.removeEventListener('scroll', paint, true); root.removeEventListener('playback-view-change', paint) }
  }, [root, pinned, locationId, stateId, sceneIds, ids, bounds, authorBounds, authorIdentity, showBar])
  const selection = enabled && !authorIdentity && itemIds.length && matchesObjectProperties(context, itemIds) ? context : null
  const overlay = enabled && !authorIdentity && matchesFlowOverlay(context, itemIds) ? context : null
  const global = enabled && !authorIdentity && !overlay && matchesGlobalObject(context, itemIds) ? context : null
  const report = (message: string) => setNotice(message)
  let single: SingleObject | null = null
  if (selection?.kind === 'slide-native') single = { view: selection.view, disabledReason: selection.disabledReason,
    patch: value => run(() => selection.commands.patch(value), report),
    replaceImage: actions ? () => run(selection.commands.replaceImage, report) : undefined,
    editText: selection.contentEditingEnabled ? () => run(() => selection.commands.text.beginEdit('canvas'), report) : undefined }
  else if (global) single = { view: global.selected.view, disabledReason: global.disabledReason,
    patch: value => run(() => global.commands.patch(value), report),
    replaceImage: actions ? () => run(global.commands.replaceImage, report) : undefined,
    editText: global.selected.contentEditingEnabled && global.selected.view.type === 'text' ? () => run(() => global.commands.text.beginEdit('canvas'), report) : undefined,
    controller: Boolean(global.selected.controllerComponent) }
  else if (overlay) {
    const native = overlay.native
    if (native) {
      const view = native.view
      single = { view, disabledReason: native.disabledReason, patch: value => run(() => native.commands.patch(value), report),
        editText: native.contentEditingEnabled ? () => run(() => native.commands.text.beginEdit('canvas'), report) : undefined,
        replaceImage: actions ? () => run(native.commands.replaceImage, report) : undefined }
    }
  }
  useEffect(() => {
    if (!enabled || textEditing) return
    const available = selectedField?.kind === 'image' ? !graphic && Boolean(selectedAuthor) && !(project && componentIsLocked(project, selectedField.instanceId))
      : single?.view.type === 'image' && !single.disabledReason && !single.view.locked && single.view.visible
    if (!available) return
    const edit = (event: Event) => {
      const requested = (event as CustomEvent<{ itemId: string }>).detail
      if (selectedField || requested?.itemId !== single?.view.id) return
      event.preventDefault(); setImageEditing(true)
    }
    const imageEdit = (event: Event) => {
      const requested = (event as CustomEvent<ImageEditRequest>).detail
      if (requested?.documentId !== documentId || requested.epoch !== courseView.snapshot?.epoch || requested.itemId !== itemIds[0]
        || (requested.selectionIdentity ?? '') !== authorIdentity) return
      setImageEditing(true)
    }
    root?.addEventListener(OBJECT_EDIT_EVENT, edit); window.addEventListener(IMAGE_EDIT_EVENT, imageEdit)
    return () => { root?.removeEventListener(OBJECT_EDIT_EVENT, edit); window.removeEventListener(IMAGE_EDIT_EVENT, imageEdit) }
  }, [root, enabled, documentId, courseView.snapshot?.epoch, ids, authorIdentity, selectedAuthor, textEditing, single?.view, single?.disabledReason, project, graphic])
  // Commands report a failure next to the bar instead of throwing into React.
  const guarded = (items: MenuCommand[]): MenuCommand[] => items.map(item => ({ ...item, run: () => run(item.run, report) }))
  // This render's document and scope stay fixed while preparation drains its pending input.
  const captureSelected = async () => {
    if (!documentId || !locationId) throw new Error('文档尚未就绪，请重新选择。')
    const selectedIds = [...itemIds]
    const snapshot = await workbenchSelection.prepare(documentId)
    if (selectedFields) return captureCourseAuthorFields(snapshot, locationId, selectedFields, stateId)
    if (!selectedFieldValue) return captureCourseInstanceSelection(snapshot, locationId, selectedIds, undefined, stateId)
    const capture = captureCourseAuthorField(snapshot, locationId, selectedFieldValue, stateId)
    if (selectedFieldValue.kind === 'text' && locationId === selectedFieldValue.instanceId) {
      const spots = readRuntimeAuthorSpots(documentId, locationId).filter(s => s.kind === 'text'
        && s.scope?.['document:path'] === selectedFieldValue.scope?.['document:path'])
      const current = spots.findIndex(s => selectionMatchesSpot(interaction, s))
      if (current !== -1) {
        // Keep the actual question and choice from this view. Never persist
        // the learner's activity into the document or infer a writable target from it.
        const visible = spots.flatMap((s, i) => {
          if (current === i || s.readingState === 'hidden') return []
          const text = String(s.displayText ?? s.initialValue).trim().replace(/\s+/g, ' ')
          if (!text) return []
          const state = s.readingState === 'selected' ? '已选' : s.readingState === 'current' ? '当前' : ''
          return [{ text: state ? text + ' [' + state + ']' : text, i, priority: state ? 0
            : s.binding?.path.some(step => /^h[1-6]$/.test(step.tag)) ? 1 : 2 }]
        }).sort((a, b) => a.priority - b.priority || Math.abs(a.i - current) - Math.abs(b.i - current))
        capture.visibleContext = visible.slice(0, 28).sort((a, b) => a.i - b.i).map(s => s.text).join(' · ').slice(0, 1200)
      }
    }
    return capture
  }
  // One object has its own AI card (M15); several objects still go to the assistant as one request.
  const office = itemIds.length === 1 ? officeViewLabel(project?.instances[itemIds[0]!]) : undefined
  let authorTarget: ReturnType<typeof courseAuthorFieldTarget> | undefined
  try { if (selectedFieldValue && locationId) authorTarget = courseAuthorFieldTarget(locationId, selectedFieldValue, stateId) } catch { /* Report the unavailable local address without widening to the object. */ }
  const localAi = selectedField && !authorTarget ? <QuickBarButton label="此处没有可编辑的精确作者地址" text="AI" disabled onClick={() => {}} /> : (selectedField || single) && documentId && locationId && itemIds.length === 1
    ? <ElementAiButton documentId={documentId} target={authorTarget ?? { kind: 'course-instance', surfaceId: locationId, instanceId: itemIds[0]!, stateId: stateId ?? null }} label={selectedField ? fieldLabel : office ?? elementLabel(single!.view)} capture={captureSelected} />
    : <QuickBarAiButton targetLabel={selectedFields ? `所选 ${selectedFields.fields.length} 处内容` : itemIds.length > 1 ? `所选 ${itemIds.length} 个对象` : '所选对象'}
      onSubmit={async instruction => { await workbenchSelection.request(await captureSelected(), instruction) }} />
  const { snapshot, recentAdjustment } = courseView
  const canReference = snapshot && snapshot.documentId === documentId && locationId && (!selectedField || authorTarget)
  const sample = recentAdjustment && !courseView.pending && !courseView.error && !stateId && !authorIdentity
    && recentAdjustment.surfaceId === locationId && itemIds.length === 1 && recentAdjustment.instanceId === itemIds[0] ? recentAdjustment : null
  const addToDraft = (demonstrate = false) => run(() => {
    if (!snapshot || !locationId) return
    const capture = selectedFields ? captureCourseAuthorFields(snapshot, locationId, selectedFields, stateId)
      : selectedFieldValue ? captureCourseAuthorField(snapshot, locationId, selectedFieldValue, stateId)
      : captureCourseInstanceSelection(snapshot, locationId, itemIds, undefined, stateId)
    const page = project?.rootIds.indexOf(locationId) ?? -1
    const name = single ? project?.instances[single.view.id]?.name || elementLabel(single.view) : capture.label
    const label = page >= 0 && !globalCount ? `第 ${page + 1} 页 · ${name}` : name
    return workbenchSelection.addToDraft({ ...capture, label }, demonstrate && sample ? courseAdjustmentDraft(sample, label) : '')
  }, report)
  const ai = <>{localAi}
    {canReference && <QuickBarButton label="加入对话" icon={<MessageSquarePlus size={15} />} onClick={() => addToDraft()} />}
    {canReference && sample && <QuickBarButton label="把这次调整交给 AI" text="示范给 AI" onClick={() => addToDraft(true)} />}
  </>
  let content: ReactNode = null
  // The selection's right-click menu: the whole list, from the same definitions as the bar's "⋯".
  let contextItems: MenuCommand[] = []
  if (selectedFields) {
    content = <><QuickBarLabel>所选 {selectedFields.fields.length} 处内容</QuickBarLabel>{ai}</>
  } else if (selectedField) {
    const fieldProject = editingProject ?? project
    const locked = Boolean(fieldProject && componentIsLocked(fieldProject, selectedField.instanceId))
    const disabledReason = locked ? '对象已锁定' : !selectedAuthor ? '此处字段尚未显示，请定位到原位置后编辑' : null
    const fieldAction = () => run(() => {
      if (disabledReason) throw new Error(disabledReason)
      if (!documentId || !courseView.snapshot || !requestAuthorFieldAction({ documentId, epoch: courseView.snapshot.epoch,
        selectionIdentity: authorIdentity, action: 'edit' })) throw new Error('此处字段暂时无法打开，请重新选择')
    }, report)
    const selectWhole = () => {
      if (documentId) useEditorStore.getState().courseBridge.selectInstances(documentId, [selectedField.instanceId], locationId)
    }
    contextItems = guarded([
      ...(graphic ? [] : [{ id: 'author-field.edit', label: selectedField.kind === 'text' ? '编辑此处文字' : '编辑此处图片', group: 'content', run: fieldAction, disabledReason }]),
      { id: 'author-field.select-owner', label: '选择整个组件', group: 'selection', run: selectWhole },
    ])
    const localView = selectedAuthor?.kind === 'text' && fieldProject ? authorSpotFormatView(fieldProject, selectedAuthor) : null
    const patchLocal = (patch: PropertiesPatch | TextFormatShortcut, spot = selectedAuthor) => run(async () => {
      const owner = useEditorStore.getState(), target = owner.courseKernel.captureTarget(documentId!)
      if (!spot || owner.courseView.activeDocumentId !== documentId || target.epoch !== courseView.snapshot?.epoch
        || (target.surfaceId ?? target.rootInstanceId) !== locationId || target.activeStateId !== (stateId ?? null) || target.instanceId !== spot.instanceId
        || target.selectionIdentity !== authorIdentity || interactionSelectionIdentity(owner.courseView.interactionSelection) !== authorIdentity)
        throw new Error('当前文字选择已改变，请重新选择')
      if (componentIsLocked(target.editingProject, spot.instanceId)) throw new Error('对象已锁定')
      const currentView = authorSpotFormatView(target.editingProject, spot)
      if (!currentView) throw new Error('此片段由程序共享排版，请在组件源码中修改格式')
      const edits = authorSpotStyleEdits(target.editingProject, spot, authorSpotStylePatch(spot, currentView,
        typeof patch === 'string' ? textFormatTogglePatch(currentView, patch) : patch))
      await owner.courseKernel.editCaptured(owner.courseKernel.capture(edits, target))
    }, report)
    if (enabled && ownsDocumentSelection && localView && !disabledReason) formatShortcut.current = {
      identity: authorIdentity, toggle: (key, fromInput) => run(async () => {
        let spot = selectedAuthor
        const owner = useEditorStore.getState(), draft = owner.slideContentEdit
        if (fromInput && draft) {
          if (draft.target.documentId !== documentId || !draft.authorSpot || authorFieldIdentity(draft.instanceId, draft.authorSpot) !== authorIdentity)
            throw new Error('当前输入位置已改变，请重新选择')
          spot = undefined
          await owner.commitSlideContentEdit(documentId!, accepted => { spot = accepted })
          if (!spot) throw new Error('此处输入尚未完成，格式未修改')
        }
        patchLocal(key, spot)
      }, report),
    }
    const localCommands = slideLightObjectCommands({ isText: true, locked, clickBindable: false, sounds: [], locations: [] })
      .filter(command => command.kind === 'line-spacing' && localView?.lineSpacing)
    content = <>
      {localView && !disabledReason ? <>
        <TextFormatActions view={localView} patch={patchLocal} alignment={localView.alignment} highlight={localView.highlight} editText={fieldAction} />
        <SlideLightActions commands={localCommands} fontFamily={localView.style.fontFamily} lineSpacing={localView.style.lineSpacing}
          backgroundColor={null} onRun={command => patchLocal({ style: command.kind === 'font' ? { fontFamily: String(command.value) } : { lineSpacing: Number(command.value) } })} onError={report} />
      </> : <>
        <QuickBarLabel>{disabledReason ?? fieldLabel}</QuickBarLabel>
        {!graphic && <QuickBarButton label={selectedField.kind === 'text' ? '编辑此处文字' : '编辑此处图片'} text="编辑" disabled={Boolean(disabledReason)} onClick={fieldAction} />}
      </>}
      {selectedField.instanceId !== locationId && fieldProject?.instances[selectedField.instanceId]?.frame &&
        <QuickBarButton label="选择整个组件" text="选整件" onClick={selectWhole} />}
      <QuickBarSeparator />{ai}<QuickBarMenu items={contextItems} />
    </>
  } else if (single) {
    const node = single.view, patch = single.patch
    const owner = editingProject && owningContainer(editingProject, node.id)
    const region = owner?.kind === 'instance' && directPageRegion(editingProject, locationId ?? null, owner.instanceId)
    const item = editingProject?.instances[node.id]
    if (enabled && ownsDocumentSelection && node.type === 'text' && !single.disabledReason && !node.locked && node.visible)
      formatShortcut.current = { toggle: key => patch(textFormatTogglePatch(node, key)) }
    // Cropping and replacing a video are Slide-page tools for now (M21).
    const slidePage = selection?.kind === 'slide-native' && !selection.spatialMode
    const slideLight = slidePage && !office && !single.disabledReason ? actions?.slideLight : undefined
    const lightSelection = slideLight?.readSelection()
    const lightTarget = lightSelection?.object
    const lightView = lightTarget?.itemId === node.id ? slideLight?.viewObject(lightTarget) : null
    const pageTarget = lightView ? lightSelection?.page : null
    const pageView = pageTarget ? slideLight?.viewPage(pageTarget) : null
    const lightCommands = lightView ? [...lightView.commands, ...(pageView?.commands ?? [])] : []
    const runLight = (command: SlideLightCommand) => {
      if (command.kind === 'scene-background' || command.kind === 'audio-import') {
        if (!pageTarget) throw new Error('页面已切换，请重新选择')
        return slideLight!.runPage(pageTarget, command)
      }
      if (!lightTarget) throw new Error('对象已切换，请重新选择')
      return slideLight!.runObject(lightTarget, command)
    }
    const lightMenu = slideLightMenuItems(lightCommands, runLight)
    const objectState: SingleObjectState = { locked: node.locked, ownLocked: node.ownLocked, visible: node.visible, disabledReason: single.disabledReason,
      setLocked: (locked: boolean) => patch({ locked }), setVisible: (visible: boolean) => patch({ visible }),
      // The main action matches the quick bar's button for the type: 编辑文字 for text, 编辑公式 for formulas, 替换图片 and
      // 裁剪 for images, 替换视频 for videos.
      editText: node.type === 'text' ? single.editText : undefined,
      // The canvas opens its formula editor on request, as a double-click does.
      editFormula: node.type === 'formula' && single.editText ? () => { if (!root || !requestObjectEdit(root, node.id)) report('公式编辑器现在打不开，请双击公式再试。') } : undefined,
      replaceImage: node.type === 'image' ? single.replaceImage : undefined,
      crop: node.type === 'image' && bounds && slidePage
        ? { run: () => setCropping(node.id), disabledReason: Math.abs(((node.rotation % 360) + 540) % 360 - 180) > 0.000001 ? '旋转的图片请先把旋转归零再裁剪' : null } : undefined,
      fit: node.type === 'image' ? { value: node.fit, set: fit => patch({ fit }) } : undefined,
      replaceVideo: node.type === 'video' && slidePage && actions?.replaceVideo ? () => actions.replaceVideo?.() : undefined,
    }
    const ports = selectionObjectCommands.portsFor(itemIds[0]!)
    const collapsed = node.type === 'external-component' && node.props.collapsible === true && node.props.defaultCollapsed === true
    const toggleCollapsed = () => { if (node.type === 'external-component') patch({ props: { ...node.props, collapsible: true, defaultCollapsed: !collapsed } }) }
    contextItems = guarded(single.controller && node.type === 'external-component' ? [
      // The teacher controller: how playback starts it, and hiding or locking it in place.
      { id: 'controller.toggle', label: collapsed ? '展开（播放时默认展开）' : '收起（播放时默认收起）', group: 'controller', run: toggleCollapsed,
        disabledReason: single.disabledReason ?? (node.locked ? '对象已锁定，请先解锁' : null) },
      node.visible ? { id: 'object.hide', label: '隐藏', group: 'state', run: () => patch({ visible: false }), disabledReason: single.disabledReason }
        : { id: 'object.show', label: '显示', group: 'state', run: () => patch({ visible: true }), disabledReason: single.disabledReason },
      (node.ownLocked ?? node.locked) ? { id: 'object.unlock', label: '解锁', group: 'state', run: () => patch({ locked: false }), disabledReason: single.disabledReason }
        : { id: 'object.lock', label: '锁定', group: 'state', run: () => patch({ locked: true }), disabledReason: single.disabledReason },
    ] : singleObjectCommands(objectState, ports, { primary: true }))
    if (lightMenu.length) contextItems = [...contextItems, ...guarded(lightMenu)]
    if (single.disabledReason) content = <><span title={single.disabledReason}><QuickBarLabel>此处不可编辑</QuickBarLabel></span><QuickBarSeparator />{ai}</>
    // A hidden object stays selected until the selection moves on, so it can be shown again in place.
    else if (!node.visible) content = <><QuickBarLabel>已隐藏</QuickBarLabel><QuickBarButton label="显示" text="显示" icon={<Eye size={14} />} onClick={() => patch({ visible: true })} /><QuickBarSeparator />{ai}</>
    else if (node.locked) content = <><QuickBarLabel>{node.ownLocked ? '已锁定' : '父组已锁定'}</QuickBarLabel>{node.ownLocked && <QuickBarButton label="解锁" text="解锁" icon={<Unlock size={14} />} onClick={() => patch({ locked: false })} />}<QuickBarSeparator />{ai}</>
    else if (office) {
      const edit = () => {
        if (!root || !requestObjectEdit(root, node.id)) report('请双击原件进入编辑。')
      }
      const label = '编辑 ' + office
      contextItems = [{ id: 'office.edit', group: 'primary', label, run: edit }, ...contextItems]
      content = <>
        <QuickBarButton label={label} text={label} onClick={edit} />
        <QuickBarSeparator />{ai}<QuickBarMenu items={contextItems} />
      </>
    }
    else if (single.controller && node.type === 'external-component') {
      content = <>
        <QuickBarLabel>教师控制台</QuickBarLabel>
        <QuickBarButton label={collapsed ? '展开（播放时默认展开）' : '收起（播放时默认收起）'} text={collapsed ? '展开' : '收起'}
          icon={collapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
          onClick={toggleCollapsed} />
        <QuickBarButton label="隐藏" text="隐藏" icon={<EyeOff size={14} />} onClick={() => patch({ visible: false })} />
        <QuickBarButton label="锁定" text="锁定" icon={<Lock size={14} />} onClick={() => patch({ locked: true })} />
        <QuickBarSeparator />{ai}
      </>
    }
    else {
      content = <>
        <ObjectActions view={node} patch={patch} replaceImage={single.replaceImage} editText={single.editText} extra={objectState} />
        {lightView && <SlideLightActions commands={node.type === 'text' ? lightCommands.filter(command => command.kind !== 'font') : lightCommands} fontFamily={lightView.fontFamily}
          lineSpacing={lightView.lineSpacing} backgroundColor={pageView?.backgroundColor ?? null}
          onRun={runLight} onError={report} />}
        {pageText && (pageText.entries.length > 0 || pageText.pageCopy.length > 0) && <QuickBarPopoverButton label="页面文字" text="页面文字" icon={<Type size={14} />} popoverLabel="页面文字">
          {() => <RuntimePageTextList itemId={node.id} onError={report} />}
        </QuickBarPopoverButton>}
        {node.type !== 'table' && node.type !== 'chart' && node.type !== 'input' && node.type !== 'external-component' && <QuickBarSeparator />}
        {ai}<QuickBarMenu items={guarded([...extraMenuItems, ...singleObjectCommands(objectState, ports), ...lightMenu])} />
      </>
    }
    if (locationId && region && item?.frame && !item.flowPlacement?.paragraphAnchor
      && (region.container?.kind === 'spatial' || item.flowPlacement) && node.visible && !single.disabledReason && !node.locked)
      content = <><QuickBarButton label="移到当前页顶层" text="移到当前页顶层"
        onClick={() => useEditorStore.getState().moveCandidateLayerOwner(node.id, locationId, true)} />{content}</>
  } else if (selection?.kind === 'multi-selection') {
    const commands = selection.commands
    const unlocked = selection.items.filter(item => !item.locked).length
    const allHidden = selection.items.every(item => !item.visible)
    const show = () => run(() => commands.setVisible(true), report)
    const items = guarded(multiObjectCommands({
      count: selection.items.length, unlocked, allHidden, duplicate: commands.duplicate, remove: commands.remove,
      distribute: axis => commands.distribute(axis), setLocked: locked => commands.setLocked(locked), setVisible: visible => commands.setVisible(visible),
    }, selectionObjectCommands))
    const alignReason = selection.unavailableReason ?? (unlocked < 2 ? '至少需要 2 个未锁定对象' : null)
    contextItems = [...items, ...guarded(MULTI_ALIGN.map(([mode, label]): MenuCommand => ({
      id: `objects.align.${mode}`, label, group: 'align', run: () => commands.align(mode), disabledReason: alignReason,
    })))]
    content = <>
      <QuickBarLabel>已选 {selection.items.length} 项{allHidden ? '（已隐藏）' : ''}</QuickBarLabel>
      {allHidden ? <QuickBarButton label="全部显示" text="显示" icon={<Eye size={14} />} onClick={show} />
        : selection.unavailableReason ? <span title={selection.unavailableReason}><QuickBarLabel>部分操作不可用</QuickBarLabel></span>
        : <QuickBarPopoverButton label="对齐" icon={<AlignHorizontalJustifyStart size={14} />} disabled={unlocked < 2} popupRole="menu">
          {close => <div className="selection-quick-bar__menu" role="menu" aria-label="对齐">
            {MULTI_ALIGN.map(([mode, label]) => <button key={mode} type="button" role="menuitem" onMouseDown={event => event.preventDefault()}
              onClick={() => { close(); run(() => commands.align(mode), report) }}>{label}</button>)}
          </div>}
        </QuickBarPopoverButton>}
      <QuickBarSeparator />{ai}<QuickBarMenu items={items} />
    </>
  }
  if (enabled && !textEditing && !selectedField && editingProject && itemIds.length) {
    const implementation = itemIds.length === 1 ? editingProject.instances[itemIds[0]!] : undefined
    const definition = implementation && (implementation.implementationOverride ?? editingProject.definitions[implementation.definitionId]?.implementation)
    const intent = itemIds.length > 1 ? 'group' as const : definition?.kind === 'builtin' && definition.key === 'guoling.group' ? 'ungroup' as const : null
    if (intent) {
      const label = intent === 'group' ? '组合' : '解除组合', reason = selectionObjectCommands.groupReason(intent)
      const command: MenuCommand = { id: 'object.'+intent, label, group:'structure', disabledReason:reason, run:()=>selectionObjectCommands.group(intent) }
      contextItems.push(...guarded([command]))
      content = <>{content}<QuickBarButton label={reason ? label+'：'+reason : label} text={label} disabled={Boolean(reason)} onClick={()=>run(command.run,report)} /></>
    }
  }
  if (enabled && !textEditing && !selectedFields && editingProject && documentId && itemIds.length === 1) {
    const member = itemIds[0]!
    const group = parentEditingGroup(editingProject, locationId ?? courseView.rootInstanceId ?? null, member)
    if (group) contextItems.push(...guarded([{ id: 'object.select-group', label: '选择整组', group: 'selection', run: async () => {
      const owner = useEditorStore.getState()
      await owner.navigateCourseView(activeDocumentId => {
        const current = owner.courseBridge.read()
        if (activeDocumentId === documentId && current.surfaceId === courseView.surfaceId
          && current.selectedInstanceIds.length === 1 && current.selectedInstanceIds[0] === member
          && current.editingProject && parentEditingGroup(current.editingProject, locationId ?? current.rootInstanceId ?? null, member) === group)
          owner.courseBridge.selectInstances(documentId, [group], locationId)
      })
    } }]))
  }
  menuRequestState.current = { ids: sortedIds(itemIds), identity: authorIdentity, items: [...guarded([...extraMenuItems]), ...contextItems] }
  if (!enabled) return null
  // The in-place crop of the selected image, drawn over the canvas while it runs (M21).
  const cropView = cropping && single?.view.type === 'image' && single.view.id === cropping ? single.view : null
  const cropScreen = cropView ? bounds?.(cropView.id) ?? anchor : null
  const cropSource = cropView ? selectionObjectCommands.imageSource(cropView.assetId) : null
  const cropPatch = single?.patch
  const cropProject = useEditorStore.getState().courseView.editingProject, cropFrame = cropView && cropProject?.instances[cropView.id]?.frame
  let cropMatrix: AffineMatrix | undefined
  if (cropView && cropScreen && cropProject && cropFrame) {
    const parent = componentParentMatrix(cropProject, cropView.id), corners = frameCorners(cropFrame, parent)
    const left = Math.min(...corners.map(point => point.x)), top = Math.min(...corners.map(point => point.y))
    const scaleX = cropScreen.width / (Math.max(...corners.map(point => point.x)) - left), scaleY = cropScreen.height / (Math.max(...corners.map(point => point.y)) - top)
    cropMatrix = multiplyMatrices([scaleX, 0, 0, scaleY, cropScreen.left - left * scaleX, cropScreen.top - top * scaleY], multiplyMatrices(parent, cropFrame.transform))
  }
  const cropElement = cropView && cropScreen && cropSource && cropPatch ? <ImageCropOverlay screen={cropScreen}
    sourceToClient={cropMatrix}
    image={{ frame: { x: cropView.x, y: cropView.y, width: cropView.width, height: cropView.height,
      transform: cropFrame?.transform }, crop: cropView.crop, fit: cropView.fit,
      cropX: cropView.cropX, cropY: cropView.cropY, flipX: cropView.flipX, flipY: cropView.flipY, source: { width: cropSource.width, height: cropSource.height } }}
    source={{ bytes: cropSource.bytes, mimeType: cropSource.mimeType }}
    onCommit={result => { setCropping(null); cropPatch({ x: result.frame.x, y: result.frame.y, width: result.frame.width, height: result.frame.height, crop: result.crop, fit: 'stretch', cropX: .5, cropY: .5 }) }}
    onCancel={() => setCropping(null)} /> : null
  const barAnchor: QuickBarAnchor | null = anchor && rotationHandles.length ? { ...anchor, rotationHandles } : anchor
  const fieldCardKey = enabled && !textEditing && documentId && selectedAuthor && authorTarget && elementCardKey(documentId, authorTarget)
  return <span ref={marker} className="native-selection-context" aria-hidden="true">
    {/* Child-frame fields may have no host DOM node. Publish the same measured selection as the bar,
        separately from author-field nodes so a missing measurement cannot read back its old bounds. */}
    {fieldCardKey && anchor && <span key={JSON.stringify([fieldCardKey, anchor])} data-element-card-anchor={fieldCardKey}
      style={{ position: 'fixed', ...anchor, pointerEvents: 'none' }} />}
    {pinnedBoxes.map((box, index) => <span key={index} aria-hidden="true" data-pinned-object="true" className="native-selection-context__pinned"
      style={{ left: box.left, top: box.top, width: box.width, height: box.height, transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined }} />)}
    {content && !textEditing && !hideQuickBar && <SelectionQuickBar label="选中对象快捷工具" anchor={barAnchor} bounds={view} suspended={barSuspended} selectionKey={`${documentId}:${locationId}:${stateId}:${ids}:${authorIdentity}`} aboveOffset={ROTATION_HANDLE_CLEARANCE}>
      {globalNotice && <><QuickBarLabel>{globalNotice}</QuickBarLabel><QuickBarSeparator /></>}
      {content}
      {children}
      {!selectedFields && <QuickBarButton label="属性" icon={<SlidersHorizontal size={14} />} onClick={() => {
        proEditorRailController.open('properties')
      }} />}
      {notice && <span role="alert" className="selection-quick-bar__notice" title={notice}>{notice}</span>}
    </SelectionQuickBar>}
    {contextMenu.element}
    {cropElement}
    {imageEditing && !cropping && !graphic && <ImageEditPanel anchor={anchor} bounds={view} close={() => setImageEditing(false)}>
      {single?.view.type === 'image' ? <ImageEditControls image={single.view} patch={single.patch} replace={single.replaceImage}
        canRotate={Boolean((editingProject ?? project)?.instances[single.view.id]?.frame) && overlay?.native?.frameEditingEnabled !== false}
        crop={onCropImage ? () => { setImageEditing(false); onCropImage() } : (bounds || anchor) && (editingProject ?? project)?.instances[single.view.id]?.frame ? () => setCropping(single.view.id) : undefined}
        cropDisabledReason={!onCropImage && Math.abs(((single.view.rotation % 360) + 540) % 360 - 180) > 0.000001 ? '旋转的图片请先把旋转归零再裁剪' : null}
        close={() => setImageEditing(false)} /> : selectedField?.kind === 'image' ? <ImageEditControls close={() => setImageEditing(false)}
          replace={selectedAuthor && !(project && componentIsLocked(project, selectedField.instanceId)) ? () => run(() => {
            if (!documentId || !courseView.snapshot || !requestAuthorFieldAction({ documentId, epoch: courseView.snapshot.epoch, selectionIdentity: authorIdentity, action: 'replace-image' }))
              throw new Error('此处图片已变化，请重新选择')
          }, report) : undefined}>
          <p>{selectedAuthor ? '此处支持替换图片；其他显示属性由组件源码控制。' : '此处图片尚未显示，请定位到原位置后编辑。'}</p>
        </ImageEditControls> : null}
      {enabled && documentId && (selectedAuthor?.kind === 'image' || !selectedField && single?.view.type === 'image'
        && single.replaceImage && !single.disabledReason) && <WorkspaceImagePicker
        key={JSON.stringify([documentId, snapshot?.epoch, locationId, stateId, itemIds, authorIdentity])}
        source={selectedAuthor?.initialValue ?? (single?.view.type === 'image' ? single.view.assetId : undefined)}
        label="从图片成果选择" apply={async image => {
          const owner = useEditorStore.getState(), kernel = owner.courseKernel, target = kernel.captureTarget(documentId)
          if (owner.courseView.activeDocumentId !== documentId || target.epoch !== snapshot?.epoch
            || (target.surfaceId ?? target.rootInstanceId) !== locationId || target.activeStateId !== (stateId ?? null)
            || !target.instanceId || target.instanceId !== itemIds[0] || componentIsLocked(target.editingProject, target.instanceId))
            throw new Error('图片位置已变化或被锁定，请重新选择。')
          if (!selectedField) return replaceCourseImageAtTarget(kernel, target, image)
          if (!selectedAuthor || target.selectionIdentity !== authorIdentity) throw new Error('此处图片已变化，请重新选择。')
          const edits = authorSpotImageEdits(target.editingProject, selectedAuthor, image, target.resources)
          await kernel.editCaptured(kernel.capture(edits, target))
        }} />}
      {notice && <p role="alert">{notice}</p>}
    </ImageEditPanel>}
  </span>
}
