import { arrayMove } from '@dnd-kit/sortable'
import { lessonOrder } from '../../components/web/lessonPages'
import { componentSurface } from '../../shared/contracts/component-platform/project'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Globe2, MoreHorizontal, Plus, Trash2 } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react'
import type { ComponentSurface, CourseProjectV10, ProgramBookmark } from '../../shared/contracts/component-platform/project'
import type { CapturedComponentOperation, CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { siblingProgramLocation, useProgramLocations } from '../course/programLocations'
import { currentPageProgram, pageLocationEntries } from '../course/currentPageProgram'
import { ContextMenu, useContextMenu, type MenuCommand, type MenuPoint } from '../editing/commands/CommandMenu'
import { pageCardCommands, type NewPageKind } from '../editing/commands/pageCommands'
import { AddCourseContentMenu } from './AddCourseContentMenu'
import { useEditorStore } from '../store/editorStore'
import { LAST_COURSE_PAGE_REASON } from '../store/slices/courseStructureSlice'
import { ConfirmDialog } from './ConfirmDialog'
import { directoryRows } from './ProgramDirectory'
import { ProgramRouteShortcut } from './ProgramRoutePanel'
import { buildCourseTreeView, type CourseTreeNode } from './ScenePanel'
import { SceneStateButtons } from './SceneStateStrip'
import { SceneThumbnail } from './SceneThumbnail'
import { changeCourseEditingScope } from './courseEditingScope'
import './bottomSceneNavigator.css'

type NavigatorCard = { key: string; page: CourseTreeNode; number: number } & (
  | { kind: ComponentSurface['kind']; surface: Readonly<ComponentSurface> }
  | { kind: 'program'; surface?: never }
)
const deleteScopeName = (card: NavigatorCard) => card.kind === 'slide' ? '整个演示场景'
  : card.kind === 'flow' ? '流式页' : card.kind === 'spatial' ? '无限画布' : '整个程序'
const deleteScopeContents = (card: NavigatorCard) => card.kind === 'slide' ? '页内全部对象和命名状态'
  : card.kind === 'flow' ? '全部正文、对象和局部区域' : card.kind === 'spatial' ? '全部对象和镜头' : '全部程序内容'
/** The rail consumes the same actual root directory as the tree and runtime navigation. */
export function buildBottomSceneCards(project: CourseProjectV10): NavigatorCard[] {
  return buildCourseTreeView(project).pages.map((page, index) => {
    const surface = componentSurface(project, page.id), identity = { key: page.id, page, number: index + 1 }
    return surface ? { ...identity, kind: surface.kind, surface } : { ...identity, kind: 'program' }
  })
}

export { BottomSceneNavigator as CourseBottomNavigation }
const PAGE_DRAG_TYPE = 'application/x-guoling-page-card'

function PageProgramLocations({ project, documentId, page, selected }: {
  project: CourseProjectV10; documentId: string; page: string; selected: string | null
}) {
  const programs = pageLocationEntries(project, page)
  const owners = programs.filter(({ id }) => project.instances[id].authoring?.programBookmarks?.length)
  // One ordered list lives on the program which began the talk. Multiple
  // pre-existing routes have no recorded relative order and remain separate.
  const ownerOf = (id: string) => {
    if (owners.length === 1) return owners[0].id
    if (owners.some(owner => owner.id === id)) return id
    const referring = owners.filter(owner => project.instances[owner.id].authoring?.programBookmarks?.some(mark => mark.instanceId === id))
    return referring.length === 1 ? referring[0].id : id
  }
  const focused = currentPageProgram(project, page, selected)
  const activeOwner = focused && ownerOf(focused)
  const [cursor, setCursor] = useState<Record<string, number>>({})
  return programs.map(({ id, name }) => {
    const owner = ownerOf(id)
    return <ProgramLocationButtons key={id} documentId={documentId} rootId={id} owner={owner}
      name={programs.length > 1 ? name : undefined} showRoute={id === (owner === activeOwner ? focused : owner)}
      occurrence={cursor[owner] ?? -1} setOccurrence={index => setCursor(old => ({ ...old, [owner]: index }))}
      programName={dest => programs.find(p => p.id === dest)?.name} />
  })
}

function ProgramLocationButtons({ documentId, rootId, name, owner, showRoute, occurrence, setOccurrence, programName }: {
  name?: string; documentId: string; rootId: string; owner: string; showRoute: boolean; occurrence: number
  setOccurrence(index: number): void; programName(id: string): string | undefined
}) {
  const { places, currentId, busy, activate, marks, setMarks } = useProgramLocations(documentId, rootId, undefined, owner)
  const cameras = useEditorStore(s => s.courseView.editingProject?.instances[owner]?.authoring?.programCameras) ?? []
  const [picker, setPicker] = useState<{ label: '程序位置' | '讲解路线'; at: MenuPoint } | null>(null)
  // One destination can occur several times in a talk, each with its own name and order.
  const [renaming, setRenaming] = useState<number | null>(null)
  const current = useRef<HTMLButtonElement>(null)
  const rows = useMemo(() => directoryRows(places), [places])
  const selected = rows.find(row => row.place.id === currentId)
  const path = selected ? [...selected.path, selected.place] : []
  useEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [currentId, path.length, renaming, marks.length])
  if (!rows.length && (!marks.length || !showRoute)) return null
  const title = path.map(place => place.title).join(' → ')
  const target = selected && selected.place.stable !== false ? selected.place : null
  const matches = (mark?: ProgramBookmark) => !!mark && mark.kind !== 'camera' && !mark.unresolved
    && (mark.instanceId ?? owner) === rootId && mark.id === target?.id
  const index = marks[occurrence]?.kind === 'camera' || matches(marks[occurrence]) ? occurrence : marks.findIndex(matches)
  const mixed = marks.some(mark => mark.instanceId)
  const cameraOf = (mark: ProgramBookmark) => {
    if (mark.kind !== 'camera' || mark.instanceId) return
    const found = cameras.filter(frame => frame.id === mark.id)
    if (found.length === 1) return found[0]
  }
  const titleOf = (mark: ProgramBookmark) => mark.customTitle ? mark.title : cameraOf(mark)?.title ?? mark.title
  const labelOf = (mark: ProgramBookmark) => (mixed ? (programName(mark.instanceId ?? owner) ?? '缺失程序') + ' / ' : '')
    + (mark.kind === 'camera' ? '镜头 · ' : '') + titleOf(mark)
  const missing = (mark: ProgramBookmark) => mark.kind === 'camera' ? '原镜头已无法定位' : '原位置已无法定位'
  const placeCommands = (): MenuCommand[] => [
    ...rows.map(({ place, path }) => ({
      id: place.id,
      label: [...path, place].map(step => step.title).join(' → ') + (place.kind === 'scene' && place.detail ? ' · ' + place.detail : '') + (place.id === currentId ? '（当前）' : ''),
      run: () => {
        if (marks[occurrence]?.kind === 'camera') setOccurrence(-1)
        void activate(place.id)
      },
    })),
    { id: 'route.add', label: '加入讲解路线', group: 'route',
      disabledReason: target ? null : selected ? '此位置暂时无法稳定返回' : '请先选择一个位置',
      run: () => {
        if (!target) return
        setOccurrence(marks.length)
        void setMarks([...marks, { id: target.id, title: target.title, ...(owner !== rootId ? { instanceId: rootId } : {}) }])
      } },
  ]
  const reachable = (mark: ProgramBookmark) => !mark.unresolved && (mark.kind === 'camera' ? !!cameraOf(mark) : (mark.instanceId ?? owner) === rootId
    ? rows.some(row => row.place.id === mark.id && row.place.stable !== false)
    : !!siblingProgramLocation(documentId, mark.instanceId ?? owner, mark.id))
  function jump(i: number) {
    const mark = marks[i]
    if (!mark || !reachable(mark)) return
    setOccurrence(i)
    if (mark.kind === 'camera') return
    const dest = mark.instanceId ?? owner
    if (dest === rootId) void activate(mark.id)
    else void activate(mark.id, undefined, dest)
  }
  function routeStep(delta: -1 | 1) {
    const i = index + delta
    const mark = marks[i]
    const label = delta < 0 ? '上一个讲解位置' : '下一个讲解位置'
    const available = mark && reachable(mark)
    const Icon = delta < 0 ? ChevronLeft : ChevronRight
    return <button className="bottom-scene-card__tool" type="button" aria-label={label} disabled={busy || !available}
      title={mark ? available ? label + ' · ' + labelOf(mark) : missing(mark) : label}
      onClick={() => jump(i)}><Icon size={14} aria-hidden="true" /></button>
  }
  const routeCommands = (): MenuCommand[] => {
    const remove = (i: number) => {
      setOccurrence(i < index ? index - 1 : i === index ? -1 : index)
      void setMarks(marks.filter((_, k) => k !== i))
    }
    const move = (to: number) => {
      setOccurrence(to)
      void setMarks(arrayMove([...marks], index, to))
    }
    const items: MenuCommand[] = marks.map((mark, i) => ({
      id: 'route.jump.' + i, label: (i + 1) + ' · ' + labelOf(mark) + (i === index ? '（当前）' : ''),
      disabledReason: reachable(mark) ? null : missing(mark),
      run: () => jump(i),
    }))
    cameras.forEach((frame, i) => {
      const stop: ProgramBookmark = { kind: 'camera', id: frame.id, title: frame.title }
      items.push({ id: 'route.camera.' + i, label: '插入镜头 · ' + (i + 1) + ' ' + frame.title, group: 'camera',
        disabledReason: cameraOf(stop) ? null : missing(stop),
        run: () => {
          const at = index < 0 ? marks.length : index + 1
          setOccurrence(at)
          void setMarks([...marks.slice(0, at), stop, ...marks.slice(at)])
        } })
    })
    if (index >= 0) items.push(
      { id: 'route.rename', label: '重命名讲解位置', group: 'edit', run: () => setRenaming(index) },
      { id: 'route.before', label: '前移讲解位置', group: 'edit', disabledReason: index === 0 ? '已是第一项' : null, run: () => move(index - 1) },
      { id: 'route.after', label: '后移讲解位置', group: 'edit', disabledReason: index === marks.length - 1 ? '已是最后一项' : null, run: () => move(index + 1) },
      { id: 'route.remove', label: '移出讲解路线', group: 'remove', run: () => remove(index) },
    )
    marks.forEach((mark, i) => {
      if (!reachable(mark)) items.push({ id: 'route.remove.' + i, label: '移除失效位置 ' + (i + 1) + ' · ' + labelOf(mark), group: 'remove', run: () => remove(i) })
    })
    return items
  }
  const trigger = (label: '程序位置' | '讲解路线', text: string, hint: string) =>
    <button type="button" className="bottom-scene-card__child bottom-scene-card__location-picker"
      aria-label={'展开' + label} aria-haspopup="menu" aria-expanded={picker?.label === label} title={hint} disabled={busy}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        setPicker({ label, at: { x: rect.left, y: rect.top - 4, above: true } })
      }}>{name && (label === '程序位置' || !mixed) && name + ' · '}{text}<ChevronUp size={12} aria-hidden="true" /></button>
  return <div className="bottom-scene-card__locations" role="group" aria-label={name || "程序内部位置"} data-instance-id={rootId} aria-busy={busy}
    onClick={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}>
    {rows.length > 0 && trigger('程序位置', '位置 ' + rows.length, title || '查看程序位置')}
    {renaming === index && index >= 0 ? <RenameField label="讲解位置名称" value={titleOf(marks[index])}
      onCancel={() => setRenaming(null)} onCommit={name => {
        setRenaming(null)
        void setMarks(marks.map((mark, i) => i === index ? { ...mark, title: name, customTitle: true } : mark))
      }} /> : <div className="bottom-scene-card__state-list">
      {path.map((place, index) => <Fragment key={place.id}>
        {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
        <button type="button" className="bottom-scene-card__child" data-place-id={place.id} data-kind={place.kind}
          ref={place.id === currentId ? current : undefined} aria-current={place.id === currentId ? 'location' : undefined}
          title={place.detail || place.title} disabled={busy} onClick={() => void activate(place.id)}>{place.title}</button>
      </Fragment>)}
    </div>}
    {showRoute && marks.length > 1 && routeStep(-1)}
    {showRoute && marks.length > 0 && trigger('讲解路线', '路线 ' + (index < 0 ? '' : (index + 1) + '/') + marks.length, marks[index] ? titleOf(marks[index]) : '查看讲解路线')}
    {showRoute && marks.length > 1 && routeStep(1)}
    {picker && !busy && <ContextMenu at={picker.at} label={picker.label} onClose={() => setPicker(null)}
      items={picker.label === '程序位置' ? placeCommands() : routeCommands()} />}
  </div>
}

function RenameField({ label, value, onCommit, onCancel, blocked }: { label: string; value: string; onCommit(name: string): void; onCancel(): void; blocked?: boolean }) {
  const [draft, setDraft] = useState(value)
  const done = useRef(false)
  const finish = (commit: boolean) => {
    if (done.current || blocked) return
    done.current = true
    const name = draft.trim()
    if (commit && name && name !== value) onCommit(name)
    else onCancel()
  }
  return <input className="bottom-scene-card__rename" aria-label={label} value={draft} disabled={blocked} autoFocus onFocus={event => event.currentTarget.select()}
    onChange={event => setDraft(event.target.value)} onBlur={() => finish(true)} onKeyDown={event => {
      event.stopPropagation(); if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') { event.preventDefault(); finish(true) }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false) }
    }} />
}

export function BottomSceneNavigator({ documentId }: { documentId: string | null }) {
  const view = useEditorStore(state => state.courseView)
  const editingScope = useEditorStore(state => state.editingScope)
  const canvasMode = useEditorStore(state => state.canvasMode)
  const authorBlocked = canvasMode === 'run' || view.snapshot?.humanEditingBlocked === true
  const activeCameraId = useEditorStore(state => documentId && view.surfaceId
    ? state.spatialViewStates[documentId]?.[view.surfaceId]?.activeCameraFrameId ?? null : null)
  const track = useRef<HTMLOListElement>(null)
  const cards = useMemo(() => view.project ? buildBottomSceneCards(view.project) : [], [view.project])
  const presentationNumbers = useMemo(() => {
    const order = view.project && lessonOrder(view.project)
    if (!order?.some((id, index) => id !== cards[index]?.key)) return
    return new Map(order.map((id, index) => [id, index + 1]))
  }, [view.project, cards])
  const menu = useContextMenu()
  const [collapsed, setCollapsed] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renamingCamera, setRenamingCamera] = useState<{ surfaceId: string; frameId: string; title: string; target: CapturedCourseTarget } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ card: NavigatorCard; captured: CapturedComponentOperation } | null>(null)
  const [drag, setDrag] = useState<{ key: string; over: string | null } | null>(null)
  useEffect(() => { track.current?.querySelector<HTMLElement>('[data-current-card="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [view.rootInstanceId, view.surfaceId, view.activeDocumentId, collapsed, editingScope])
  if (!view.project || !cards.length || !documentId) return null
  const project = view.project
  const liveStore = (writing = false) => {
    const state = useEditorStore.getState()
    if (state.courseView.activeDocumentId !== documentId) { state.setError('文档已切换，请在当前 果铃工程重新选择页面。'); return null }
    if (writing && (state.canvasMode === 'run' || state.courseView.snapshot?.humanEditingBlocked)) return null
    return state
  }
  const goTo = async (node: CourseTreeNode) => {
    const state = liveStore()
    const project = state?.courseView.project
    if (!state || !project || !project.rootIds.includes(node.surfaceId) && !componentSurface(project, node.surfaceId)) return
    await state.navigateCourseView(() => {
      if (node.kind === 'container') {
        if (node.rootInstanceId && state.courseBridge.read().rootInstanceId !== node.rootInstanceId) state.courseBridge.selectSurface(documentId, node.rootInstanceId)
        state.courseBridge.enterContainer(documentId, node.surfaceId)
        state.setEditingScope('scene')
        return
      }
      state.courseBridge.selectSurface(documentId, node.surfaceId)
      state.setEditingScope('scene')
      if (node.instanceId) state.activateFlowHeading(node.surfaceId, node.instanceId)
      else if (node.frameId) state.activateSpatialCameraFrame(node.surfaceId, node.frameId)
      else if (node.kind === 'spatial-page') state.activateSpatialCameraFrame(node.surfaceId, null)
    })
  }
  const moveSurface = (surfaceId: string, toIndex: number) => {
    const ids = [...project.rootIds], from = ids.indexOf(surfaceId)
    if (from < 0 || toIndex < 0 || toIndex >= ids.length || toIndex === from) return
    ids.splice(from, 1); ids.splice(toIndex, 0, surfaceId)
    const state = liveStore(true)
    if (!state) return
    void state.reorderCourseSurfaces(ids)
  }
  const addPage = (kind: NewPageKind, surfaceId?: string) => {
    const state = liveStore(true)
    if (!state) return
    void state.addCourseContent(kind, { surfaceId: surfaceId ?? view.rootInstanceId ?? view.surfaceId ?? undefined })
  }
  const requestDelete = (card: NavigatorCard) => {
    const state = liveStore(true)
    if (!state) return
    try { setPendingDelete({ card, captured: state.captureCourseSurfaceDelete(card.key) }) }
    catch (error) { state.setError(error instanceof Error ? error.message : '删除目标已改变') }
  }
  const cardCommands = (card: NavigatorCard): MenuCommand[] => {
    const index = project.rootIds.indexOf(card.key)
    const kind = card.kind === 'slide' ? 'scene' : card.kind === 'program' ? 'program' : 'page'
    return pageCardCommands({ kind, index, count: cards.length, deleteBlocked: project.rootIds.length <= 1 ? LAST_COURSE_PAGE_REASON : null }, {
      addScene: () => addPage('scene', card.key),
      duplicate: () => { const state = liveStore(true); if (state) void state.duplicateCourseLocation(card.key) },
      rename: () => { if (liveStore(true)) setRenaming(card.key) }, remove: () => requestDelete(card), move: delta => moveSurface(card.key, index + delta),
    })
  }
  const renameCard = (card: NavigatorCard, name: string) => {
    const state = liveStore(true)
    if (!state) return
    void state.renameCourseLocation(card.key, name)
  }
  const captureCamera = (surfaceId: string): CapturedCourseTarget | null => {
    const state = liveStore(true)
    if (!state) return null
    try { const target = state.courseBridge.captureTarget(documentId); return { ...target, surfaceId, activeStateId: null, editingProject: target.project } }
    catch (error) { state.setError(error instanceof Error ? error.message : '镜头目标已改变'); return null }
  }
  const startCameraRename = (card: NavigatorCard, child: CourseTreeNode) => {
    const target = captureCamera(card.key)
    if (target && child.frameId) setRenamingCamera({ surfaceId: card.key, frameId: child.frameId, title: child.label, target })
  }
  const cameraCommands = (card: NavigatorCard, child: CourseTreeNode): MenuCommand[] => {
    const frames = card.surface?.spatial?.frames ?? []
    const index = frames.findIndex(frame => frame.id === child.frameId)
    const move = (delta: -1 | 1) => {
      const target = captureCamera(card.key)
      if (!target) return
      const ids = componentSurface(target.project, card.key)?.spatial?.frames?.map(frame => frame.id) ?? []
      const from = ids.findIndex(id => id === child.frameId)
      if (from >= 0 && ids[from + delta]) void liveStore(true)?.reorderSpatialCameraFrames(card.key, arrayMove(ids, from, from + delta), target)
    }
    return [
      { id: 'camera.rename', label: '重命名镜头', group: 'edit', run: () => startCameraRename(card, child) },
      { id: 'camera.before', label: '前移镜头', group: 'order', disabledReason: index <= 0 ? '已是第一个镜头' : null, run: () => move(-1) },
      { id: 'camera.after', label: '后移镜头', group: 'order', disabledReason: index >= frames.length - 1 ? '已是最后一个镜头' : null, run: () => move(1) },
      { id: 'camera.delete', label: '删除镜头', group: 'danger', danger: true, run: () => {
        const target = captureCamera(card.key)
        if (target && child.frameId) void liveStore()?.deleteSpatialCameraFrame(card.key, child.frameId, target)
      } },
    ]
  }
  const openMenu = (event: ReactMouseEvent, label: string, items: MenuCommand[]) => { event.preventDefault(); event.stopPropagation(); if (authorBlocked) return; menu.open({ x: event.clientX, y: event.clientY }, label, items) }
  const dropTarget = (card: NavigatorCard) => drag && drag.key !== card.key ? cards.find(candidate => candidate.key === drag.key) ?? null : null
  const dragProps = (card: NavigatorCard) => ({
    onDragStart: (event: ReactDragEvent) => { if (!liveStore(true)) { event.preventDefault(); return }; event.dataTransfer.setData(PAGE_DRAG_TYPE, card.key); event.dataTransfer.effectAllowed = 'move'; setDrag({ key: card.key, over: null }) },
    onDragOver: (event: ReactDragEvent) => { if (!event.dataTransfer.types.includes(PAGE_DRAG_TYPE) || !dropTarget(card)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; if (drag?.over !== card.key) setDrag(current => current ? { ...current, over: card.key } : current) },
    onDrop: (event: ReactDragEvent) => { event.preventDefault(); const dragged = dropTarget(card); setDrag(null); if (dragged) moveSurface(dragged.key, cards.indexOf(card)) },
    onDragEnd: () => setDrag(null),
    'data-drop-target': drag?.over === card.key || undefined,
  })
  const globalEditing = editingScope === 'global'
  const toggleLabel = collapsed ? '展开页面导航' : '收起页面导航'
  const currentSurface = view.surfaceId ? componentSurface(project, view.surfaceId) : undefined
  return <nav className="bottom-scene-nav" data-collapsed={collapsed} aria-label="场景与页面导航">
    <button type="button" className="bottom-scene-nav__scope" aria-label={globalEditing ? '返回当前内容' : '全局层（整课）'}
      aria-pressed={globalEditing} disabled={canvasMode === 'run'} title={canvasMode === 'run' ? '请先返回编辑模式' : globalEditing ? '返回进入全局层前的当前内容' : '编辑跨页面共用的全局元素'}
      onClick={() => { if (liveStore()) void changeCourseEditingScope(globalEditing ? 'scene' : 'global') }}>
      <Globe2 size={collapsed ? 15 : 18} aria-hidden="true" /><strong>{globalEditing ? '返回当前内容' : '全局层'}</strong>
    </button>
    <ol ref={track} className="bottom-scene-nav__track">
    {cards.map(card => {
      const active = (view.rootInstanceId ?? view.surfaceId) === card.key && editingScope !== 'global'
      const localActive = view.surfaceId === card.key && editingScope !== 'global'
      const locations = active && canvasMode !== 'run' && <PageProgramLocations key={JSON.stringify([documentId, card.key])}
        project={project} documentId={documentId} page={view.surfaceId ?? card.key} selected={view.selectedInstanceId} />
      const renamingCard = renaming === card.key
      const draggable = !authorBlocked && !renamingCard
      const children = card.kind === 'flow' || card.kind === 'program' ? card.page.children : card.page.children.flatMap(group => group.children)
      const cameraChild = localActive && activeCameraId ? children.find(child => child.frameId === activeCameraId) : undefined
      const nestedSlide = active && !localActive && currentSurface?.kind === 'slide' ? currentSurface : null
      const slideId = nestedSlide?.id ?? (card.kind === 'slide' ? card.key : null)
      const pageType = card.kind === 'slide' ? '演示页' : card.kind === 'flow' ? '流式布局' : card.kind === 'program' ? '程序' : '无限画布'
      const presentationNumber = presentationNumbers?.get(card.key)
      const number = String(card.number).padStart(2, '0')
      const position = presentationNumber ? `工程第 ${card.number} 张卡片，演示第 ${presentationNumber} 页` : undefined
      return <li key={card.key} className={'bottom-scene-card' + (card.kind !== 'slide' ? ' bottom-scene-card--' + card.kind : '') + (active ? ' bottom-scene-card--active' : '')}
        data-current-card={active} data-kind={card.kind} data-testid={(card.kind === 'slide' ? 'bottom-scene-' : card.kind === 'program' ? 'bottom-program-' : 'bottom-page-') + card.key}
        draggable={card.kind !== 'program' && draggable}
        onClick={event => { if (!(event.target as Element).closest('button, input')) goTo(card.page) }}
        onContextMenu={event => openMenu(event, card.kind === 'program' ? '程序操作' : '页面操作', cardCommands(card))} {...dragProps(card)}>
        <div className="bottom-scene-card__header" draggable={card.kind === 'program' && draggable}>
          {renamingCard ? <RenameField blocked={authorBlocked} label={card.kind === 'program' ? '程序名称' : '页面名称'} value={card.page.label} onCommit={name => { setRenaming(null); renameCard(card, name) }} onCancel={() => setRenaming(null)} /> :
            <button type="button" className="bottom-scene-card__main" aria-current={active ? 'page' : undefined}
              aria-label={position ? `${card.page.label}，${position}` : (card.kind === 'program' ? '程序 ' : '页面 ') + card.number + '：' + card.page.label}
              title={position ? `${card.page.label}（${pageType}）\n${position}` : card.page.label} onClick={() => goTo(card.page)}>
              {!collapsed && (card.kind === 'slide' ? <SceneThumbnail locationId={card.key} /> : <span className="bottom-scene-card__surface-mark" aria-hidden="true">{card.kind === 'flow' ? '文' : card.kind === 'program' ? '程' : '空'}</span>)}
              <span className="bottom-scene-card__identity">
                <small>{presentationNumber ? `卡片 ${number}` : number}{!collapsed && (presentationNumber ? ` · 演示 ${presentationNumber}` : ' · ' + pageType)}</small>
                <strong>{card.page.label}</strong>
              </span>
            </button>}
          {active && canvasMode !== 'run' && <ProgramRouteShortcut collapsed={collapsed} />}
          {!collapsed && <button type="button" className="bottom-scene-card__delete" aria-label={`删除${deleteScopeName(card)}：${card.page.label}`}
            title={project.rootIds.length <= 1 ? LAST_COURSE_PAGE_REASON : `删除${deleteScopeName(card)}及${deleteScopeContents(card)}`}
            disabled={authorBlocked || project.rootIds.length <= 1} onClick={() => requestDelete(card)}>
            <Trash2 size={13} aria-hidden="true" />
          </button>}
        </div>
        {!collapsed && (slideId ? <div className="bottom-scene-card__children">
          <SceneStateButtons key={slideId} documentId={documentId} surfaceId={slideId} nested={!!nestedSlide} />
          {locations}
        </div> : <div className="bottom-scene-card__children" role="group" aria-label={card.page.label + '的' + (card.kind === 'flow' ? '标题与章节' : card.kind === 'program' ? '位置与容器' : '镜头')}>
          {locations}
          {card.kind === 'spatial' && <>
            <button type="button" className="bottom-scene-card__tool" aria-label="从当前画面添加镜头" title="从当前画面添加镜头" disabled={authorBlocked || !localActive} onClick={() => {
              const target = captureCamera(card.key)
              if (target) void liveStore()?.addSpatialCameraFrameFromSession(card.key, target)
            }}><Plus size={13} /></button>
            <button type="button" className="bottom-scene-card__tool" aria-label="镜头操作" title="镜头操作" aria-haspopup="menu" disabled={authorBlocked || !localActive || !cameraChild}
              onClick={event => cameraChild && openMenu(event, '镜头操作', cameraCommands(card, cameraChild))}><MoreHorizontal size={13} /></button>
          </>}
          {card.kind === 'spatial' && children.length === 0 && <span className="bottom-scene-card__empty">暂无镜头</span>}
          {children.map(child => renamingCamera?.surfaceId === card.key && renamingCamera.frameId === child.frameId
            ? <RenameField blocked={authorBlocked} key={child.id} label="镜头名称" value={renamingCamera.title} onCommit={name => {
              const edit = renamingCamera; setRenamingCamera(null)
              void liveStore(true)?.renameSpatialCameraFrame(edit.surfaceId, edit.frameId, name, edit.target)
            }} onCancel={() => setRenamingCamera(null)} /> : <button key={child.id} type="button" className="bottom-scene-card__child" data-kind={child.kind}
            aria-current={active && (child.instanceId
              ? view.selectedInstanceId === child.instanceId || view.editingContainerId === child.instanceId
              : child === cameraChild) ? 'location' : undefined}
            title={child.label} onClick={() => goTo(child)}
            onDoubleClick={child.frameId ? () => startCameraRename(card, child) : undefined}
            onContextMenu={child.frameId ? event => openMenu(event, '镜头操作', cameraCommands(card, child)) : undefined}>
            {child.kind === 'flow-heading' ? '标题 · ' : child.kind === 'flow-section' ? '章节 · ' : child.kind === 'container' ? '容器 · ' : '镜头 · '}{child.label}</button>)}
        </div>)}
      </li>
    })}
  </ol>
  <AddCourseContentMenu compact disabled={authorBlocked} onAdd={addPage} />
  <button type="button" className="bottom-scene-nav__toggle" title={toggleLabel} aria-label={toggleLabel} aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
    {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
  </button>
  {menu.element}
  <ConfirmDialog open={pendingDelete !== null} title={pendingDelete ? `删除${deleteScopeName(pendingDelete.card)}？` : '删除整页？'} message={pendingDelete ? `“${pendingDelete.card.page.label}”的${deleteScopeContents(pendingDelete.card)}将被删除。此操作可以撤销。` : ''} confirmLabel={pendingDelete?.card.kind === 'program' ? '删除程序' : '删除整页'} danger onCancel={() => setPendingDelete(null)} onConfirm={() => {
    const pending = pendingDelete; setPendingDelete(null)
    if (pending) {
      const state = liveStore(true)
      if (!state) return
      void state.deleteCourseSurface(pending.card.key, pending.captured).catch(error => state.setError(error instanceof Error ? error.message : String(error)))
    }
  }} /></nav>
}
