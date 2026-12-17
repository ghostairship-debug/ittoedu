import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type CollisionDetection,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Box,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  ImageIcon,
  Layers3,
  Lock,
  Square,
  Trash2,
  Type,
  Unlock,
  Video,
  SlidersHorizontal,
  Sigma,
  Table,
  BarChart3,
  Globe,
  Folder,
  Volume2,
  Code2,
  TextCursorInput,
  ListChecks,
  PanelTop,
  FileText,
  Zap,
  MessageSquare,
} from 'lucide-react'
import { componentSurface, containerChildIds, owningContainer, type ComponentFlowPlacement } from '../../shared/contracts/component-platform/project'
import { componentIsLocked } from '../composition/crossSurfaceCommands'
import { isOrdinaryEditingGroup } from '../documents/containerEditingContext'
import { resolveWorkspaceRoute } from './workspaces/WorkspaceRouteContext'
import { ProgramLayers } from './ProgramLayers'
import { componentDefinitionPresentation, componentInstanceDisplayName } from './properties/componentDefinitionPresentation'
import { flowBodyIds } from '../componentPlatform/surfaces/flow/documentProjection'
import {
  selectEditingScope,
  useEditorStore,
} from '../store/editorStore'

const nodeIcon = {
  'guoling.text': Type,
  'guoling.formula': Sigma,
  'guoling.image': ImageIcon,
  'guoling.video': Video,
  'guoling.shape': Square,
  'guoling.navigation': SlidersHorizontal,
  'guoling.table': Table,
  'guoling.chart': BarChart3,
  'guoling.audio': Volume2,
  'guoling.web': Globe,
  'guoling.html-program': Globe,
  'guoling.group': Folder,
  'guoling.input': TextCursorInput,
  'guoling.choice': ListChecks,
  'guoling.disclosure': ChevronDown,
  'guoling.popover': PanelTop,
  'guoling.document-block': FileText,
  'guoling.interactions': Zap,
  'guoling.feedback': MessageSquare,
  'guoling.visibility': Eye,
  source: Code2,
  behavior: Zap,
  component: Box,
} as const

interface NodesTabRowNode {
  id: string
  /** Keep the original rename seed separate from a derived content preview. */
  name: string
  displayName: string
  type: string
  typeLabel: string
  visible: boolean
  locked: boolean
}

interface SortableNodeProps {
  node: NodesTabRowNode
  selected: boolean
  children?: ReactNode
  dragDisabled?: boolean
  sourceLabel?: string
  impactLabel?: string
  dropTarget?: ReactNode
  bodyPlane?: ComponentFlowPlacement['plane']
  onMoveAcrossBody?: () => void
  onSelect(additive: boolean): void
  onDelete(): void
  onDuplicate(): void
  onRename(name: string): void
  onToggleVisible(): void
  onToggleLocked(): void
}

function SortableNode({
  node,
  selected,
  children,
  dragDisabled,
  sourceLabel,
  impactLabel,
  dropTarget,
  bodyPlane,
  onMoveAcrossBody,
  onSelect,
  onDelete,
  onDuplicate,
  onRename,
  onToggleVisible,
  onToggleLocked,
}: SortableNodeProps) {
  const Icon = node.type in nodeIcon
    ? nodeIcon[node.type as keyof typeof nodeIcon]
    : Box
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState(node.name)
  const selectTimerRef = useRef<number | null>(null)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: node.id, disabled: node.locked || dragDisabled })

  useEffect(() => setDraftName(node.name), [node.name])
  useEffect(() => () => {
    if (selectTimerRef.current !== null) window.clearTimeout(selectTimerRef.current)
  }, [])

  const commitName = () => {
    const nextName = draftName.trim()
    if (nextName && nextName !== node.name) onRename(nextName)
    else setDraftName(node.name)
    setEditing(false)
  }

  const sortable = {
    ref: setNodeRef,
    style: { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.55 : 1 },
  }
  const row = (
    <div
      {...(children ? {} : sortable)}
      className={`node-item${selected ? ' node-item--selected' : ''}${bodyPlane ? ' node-item--flow-plane' : ''}`}
      data-testid={`node-item-${node.id}`}
    >
      <button
        type="button"
        className="drag-handle"
        title="拖动调整前后层级"
        aria-label={`调整“${node.displayName}”层级`}
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} />
      </button>
      <span className="node-type-icon" title={node.typeLabel}>
        <Icon size={15} />
      </span>
      {editing ? (
        <input
          autoFocus
          className="node-name-input"
          value={draftName}
          maxLength={80}
          aria-label={`重命名“${node.displayName}”`}
          onChange={(event) => setDraftName(event.target.value)}
          onBlur={commitName}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              setDraftName(node.name)
              setEditing(false)
            }
          }}
        />
      ) : (
        <div className={`node-label${sourceLabel || dropTarget ? ' node-label--with-source' : ''}`}>
          <span
            className="node-name"
            title={`${node.displayName}（双击改名，Ctrl / Shift 单击可多选）`}
            onClick={(event) => {
              const additive = event.ctrlKey || event.metaKey || event.shiftKey
              // Synthetic/keyboard activation and additive selection cannot be
              // mistaken for rename, so keep those paths immediate. A real
              // primary click is briefly deferred so the second click can claim
              // the gesture for in-place rename before selecting the layer opens
              // the Properties tab and unmounts this list.
              if (event.detail === 0 || additive) {
                onSelect(additive)
                return
              }
              if (selectTimerRef.current !== null) {
                window.clearTimeout(selectTimerRef.current)
              }
              selectTimerRef.current = window.setTimeout(() => {
                selectTimerRef.current = null
                onSelect(false)
              }, 250)
            }}
            onDoubleClick={(event) => {
              event.preventDefault()
              if (selectTimerRef.current !== null) {
                window.clearTimeout(selectTimerRef.current)
                selectTimerRef.current = null
              }
              setEditing(true)
            }}
          >
            {node.displayName}
          </span>
          {dropTarget ?? (sourceLabel ? (
            <small className="node-source" data-testid={`node-source-${node.id}`}>
              {sourceLabel}
              {impactLabel ? ` · ${impactLabel}` : ''}
            </small>
          ) : null)}
        </div>
      )}
      <button
        type="button"
        className="icon-button"
        title={node.visible ? '隐藏图层' : '显示图层'}
        aria-label={`${node.visible ? '隐藏' : '显示'}“${node.displayName}”`}
        onClick={onToggleVisible}
      >
        {node.visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <button
        type="button"
        className="icon-button"
        title={node.locked ? '解锁图层' : '锁定图层'}
        aria-label={`${node.locked ? '解锁' : '锁定'}“${node.displayName}”`}
        onClick={onToggleLocked}
      >
        {node.locked ? <Lock size={14} /> : <Unlock size={14} />}
      </button>
      {bodyPlane && onMoveAcrossBody ? (
        <button
          type="button"
          className="icon-button"
          data-testid={`flow-move-across-body-${node.id}`}
          title={bodyPlane === 'overlay' ? '移到正文下方' : '移到正文上方'}
          aria-label={`${bodyPlane === 'overlay' ? '移到正文下方' : '移到正文上方'}“${node.displayName}”`}
          onClick={onMoveAcrossBody}
        >
          {bodyPlane === 'overlay' ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
        </button>
      ) : null}
      <button
        type="button"
        className="icon-button"
        title="复制图层"
        aria-label={`复制“${node.displayName}”`}
        onClick={onDuplicate}
      >
        <Copy size={14} />
      </button>
      <button
        type="button"
        className="icon-button icon-button--danger"
        title="删除节点"
        aria-label={`删除“${node.displayName}”`}
        onClick={onDelete}
      >
        <Trash2 size={14} />
      </button>
    </div>
  )
  // Fields move with their owner and never become separate drag targets.
  return children ? <div {...sortable}>{row}{children}</div> : row
}

const FLOW_BODY_BOUNDARY_ID = 'flow-body-boundary'

// Keep the ordinary row as a sorting target. Only a deliberate drop on the
// smaller label changes owners, including inside an empty container.
function LayerDestination({ id, label }: { id: string; label: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'layer-into-' + id, data: { into: id } })
  return <span ref={setNodeRef} data-testid={'layer-into-' + id}
    title="拖入图层，保持当前画面位置"
    style={{ display: 'inline-block', padding: '3px 5px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      background: isOver ? 'var(--accent)' : 'var(--accent-soft)', color: isOver ? 'white' : 'var(--accent)' }}>
    {label}
  </span>
}

const layerCollision: CollisionDetection = args => {
  if (args.pointerCoordinates) {
    const into = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter(item => item.data.current?.into) })
    if (into.length) return into
  }
  return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(item => !item.data.current?.into) })
}

function FlowBodyBoundaryRow() {
  const { isOver, setNodeRef } = useDroppable({ id: FLOW_BODY_BOUNDARY_ID })
  return (
    <div
      ref={setNodeRef}
      className={`node-item flow-body-boundary${isOver ? ' flow-body-boundary--over' : ''}`}
      data-testid="flow-body-boundary"
      aria-label="Flow 正文合成边界"
    >
      <span aria-hidden="true" />
      <span className="node-type-icon" title="正文">
        <Type size={15} />
      </span>
      <div className="node-label node-label--with-source">
        <span className="node-name">正文</span>
        <small className="node-source">全部 FlowBlock · 跟随稿纸</small>
      </div>
    </div>
  )
}

export function NodesTab() {
  const view = useEditorStore(state => state.courseView)
  const scope = useEditorStore(selectEditingScope)
  const selectNode = useEditorStore(state => state.selectNode)
  const setActiveTab = useEditorStore(state => state.setActiveTab)
  const deleteNode = useEditorStore(state => state.deleteNode)
  const duplicateNode = useEditorStore(state => state.duplicateNode)
  const updateNode = useEditorStore(state => state.updateNode)
  const reorderNodes = useEditorStore(state => state.reorderNodes)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const project = view.editingProject
  const route = resolveWorkspaceRoute({ project, surfaceId: view.surfaceId, rootInstanceId: view.rootInstanceId })
  const program = route.kind === 'program' ? project?.instances[route.rootInstanceId] : undefined
  const surface = project && view.surfaceId ? componentSurface(project, view.surfaceId) : undefined
  if (!project || (!surface && !program)) return <div className="nodes-tree" data-testid="nodes-tab"><div className="empty-state">当前没有可编辑页面</div></div>
  const title = surface?.title ?? program?.name ?? project.title
  const showProgram = program && scope !== 'global'
  const flowPage = surface?.kind === 'flow' && scope !== 'global'
  const flowOverlays = (plane: 'overlay' | 'underlay') =>
    surface?.childIds.filter(id => project.instances[id]?.flowPlacement?.plane === plane) ?? []
  const flowBody=flowPage?flowBodyIds(project,surface.id):[]
  const groups = [
    {id:'global-overlay',label:'全局 Overlay',ids:project.global.overlay},
    ...(scope==='global'?[]:flowPage?[
      {id:'surface-overlay',label:'正文上方',ids:flowOverlays('overlay')},
      {id:'flow-body',label:'正文',ids:flowBody},
      {id:'surface-underlay',label:'正文下方',ids:flowOverlays('underlay')},
    ] : surface ? [{ id: 'surface', label: title, ids: surface.childIds }] : [
      { id: 'program', label: '程序内容', ids: [] },
      { id: 'program-children', label: '程序中的组件', ids: program?.childIds ?? [] },
    ]),
    {id:'global-underlay',label:'全局 Underlay',ids:project.global.underlay},
  ]
  const allIds=groups.filter(group=>group.id!=='flow-body').flatMap(group=>group.ids)
  // A nested reading region has the same stacking contract as a top-level
  // document. Keep reading peers in reading order, without layer drag targets.
  const freeChildren = (id: string) => {
    const item = project.instances[id], ids = item?.childIds ?? []
    return item?.container?.kind === 'flow' ? ids.filter(child => project.instances[child]?.flowPlacement) : ids
  }
  const sortableIds=allIds.flatMap(function collect(id:string):string[]{ return [id,...freeChildren(id).flatMap(collect)] })
  const updatePlacement=(id:string,plane:'underlay'|'overlay')=>{
    const state=useEditorStore.getState(),target=state.courseKernel.captureTarget(),item=target.project.instances[id]
    if(!item?.flowPlacement) return
    void state.courseKernel.editCaptured(state.courseKernel.capture([{type:'instance.flowPlacement.set',instanceId:id,flowPlacement:{...item.flowPlacement,plane}}],target)).catch(error=>state.setError(error instanceof Error?error.message:String(error)))
  }
  const onDragEnd=({active,over}:DragEndEvent)=>{
    if(!over || active.id===over.id) return
    const into = over.data.current?.into
    if (into) {
      if (active.id !== into) useEditorStore.getState().moveCandidateLayerOwner(String(active.id), into, true)
      return
    }
    const owner = owningContainer(project,String(active.id))
    const from=project.instances[String(active.id)],to=project.instances[String(over.id)]
    if(flowPage&&from?.flowPlacement && String(over.id)==='flow-body-boundary') {
      updatePlacement(String(active.id),from.flowPlacement.plane==='overlay'?'underlay':'overlay');return
    }
    if (!owner || !from || !to) return
    if (!containerChildIds(project, owner).includes(to.id)) {
      if (to.flowPlacement && (to.flowPlacement.plane !== 'overlay' || to.flowPlacement.space !== 'paper')) {
        useEditorStore.getState().setError('跨区移动请拖到正文上方。')
        return
      }
      useEditorStore.getState().moveCandidateLayerOwner(from.id, to.id)
      return
    }
    if(from.flowPlacement?.plane!==to.flowPlacement?.plane||from.flowPlacement?.space!==to.flowPlacement?.space) { useEditorStore.getState().setError('不同正文平面或定位的浮层需要分别调整'); return }
    const visual=containerChildIds(project,owner).filter(id=>project.instances[id]?.flowPlacement?.plane===from.flowPlacement?.plane&&project.instances[id]?.flowPlacement?.space===from.flowPlacement?.space).reverse()
    const next=arrayMove(visual,visual.indexOf(String(active.id)),visual.indexOf(String(over.id))).reverse()
    reorderNodes(next)
  }
  const renderItem=(id:string,depth:number,slideContent:boolean,reading=false):ReactNode=>{
    const item=project.instances[id]
    if(!item) return null
    const definition=project.definitions[item.definitionId]
    const presentation=componentDefinitionPresentation(definition)
    const node={id,name:item.name??presentation.title,displayName:componentInstanceDisplayName(item,definition),type:presentation.iconType,
      typeLabel:`${presentation.title} · ${presentation.category}`,visible:item.visible!==false,locked:item.locked===true}
    const showFields = slideContent && node.visible &&
      (presentation.builtinKey === 'guoling.web' || presentation.builtinKey === 'guoling.html-program')
    const dropLabel = item.container ? item.container.kind === 'flow' ? '移入正文上方' : '移入区域'
      : isOrdinaryEditingGroup(project, id) ? '移入编组' : undefined
    const children = freeChildren(id).slice().reverse()
    const nestedFlow = item.container?.kind === 'flow'
    const childLayer = (child:string) => renderItem(child,depth+1,slideContent && node.visible && !item.container,reading)
    return <div key={id} style={depth?{paddingLeft:depth*16}:undefined}>
      <SortableNode node={node} dragDisabled={reading || componentIsLocked(project,id)} selected={view.interactionSelection?.kind!=='author-field'&&view.selectedInstanceIds.includes(id)} sourceLabel={reading?'随文内容':item.flowPlacement?.space==='viewport'?'钉在视口':item.flowPlacement?'跟随稿纸':depth?'内部对象':undefined}
        dropTarget={dropLabel && !reading && scope !== 'global' && !componentIsLocked(project,id) ? <LayerDestination id={id} label={dropLabel}/> : undefined}
        {...(flowPage&&item.flowPlacement?{bodyPlane:item.flowPlacement.plane,onMoveAcrossBody:()=>updatePlacement(id,item.flowPlacement!.plane==='overlay'?'underlay':'overlay')}:{})}
        onSelect={additive=>{selectNode(id,additive);if(additive)setActiveTab('layers')}}
        onDelete={()=>deleteNode(id)} onDuplicate={()=>duplicateNode(id)} onRename={name=>updateNode(id,{name})}
        onToggleVisible={()=>updateNode(id,{visible:!node.visible})} onToggleLocked={()=>updateNode(id,{locked:!node.locked})}>
        {showFields && <ProgramLayers key={view.activeDocumentId} itemId={id}
          nested={{ name: node.displayName, defaultExpanded: surface?.childIds.length === 1 && !depth }} />}
      </SortableNode>
      {nestedFlow ? <>
        {children.filter(child=>project.instances[child].flowPlacement?.plane === 'overlay').map(childLayer)}
        {flowBodyIds(project,id).map(child=>renderItem(child,depth+1,false,true))}
        {children.filter(child=>project.instances[child].flowPlacement?.plane === 'underlay').map(childLayer)}
      </> : children.map(childLayer)}
    </div>
  }
  const selectBody=(id:string,additive:boolean)=>{
    selectNode(id,additive)
    if(additive)setActiveTab('layers')
    const root=[...document.querySelectorAll<HTMLElement>('[data-flow-project-id]')].find(element=>element.dataset.flowProjectId===project.id&&element.dataset.flowSurfaceId===view.surfaceId)
    const target=root&&[...root.querySelectorAll<HTMLElement>('[data-flow-block-id],[data-component-instance]')].find(element=>element.dataset.flowBlockId===id||element.dataset.componentInstance===id)
    target?.scrollIntoView?.({block:'nearest',inline:'nearest'})
  }
  // Reading order is not z-order: these entries locate content without a free-layer drag handle.
  const renderBodyItem=(id:string,depth=0):ReactNode=>{
    const item=project.instances[id]
    if(!item||project.definitions[item.definitionId]?.role==='behavior')return null
    const presentation=componentDefinitionPresentation(project.definitions[item.definitionId])
    const Icon=presentation.iconType in nodeIcon?nodeIcon[presentation.iconType as keyof typeof nodeIcon]:Box
    const name=componentInstanceDisplayName(item,project.definitions[item.definitionId])
    return <div key={id} role="none">
      <button type="button" role="treeitem" className={'node-item node-item--flow-content'+(view.interactionSelection?.kind!=='author-field'&&view.selectedInstanceIds.includes(id)?' node-item--selected':'')}
        aria-label={name} aria-level={depth+1} aria-selected={view.interactionSelection?.kind!=='author-field'&&view.selectedInstanceIds.includes(id)}
        data-testid={`flow-content-item-${id}`} style={{paddingLeft:8+depth*16,width:'100%',textAlign:'left',gridTemplateColumns:'20px minmax(0,1fr) auto auto'}}
        onClick={event=>selectBody(id,event.shiftKey||event.ctrlKey||event.metaKey)}>
        <Icon size={15} aria-hidden="true"/><span className="node-name">{name}</span>
        {item.visible===false&&<EyeOff size={13} aria-label="已隐藏"/>}{componentIsLocked(project,id)&&<Lock size={13} aria-label="已锁定"/>}
      </button>
      {!item.container&&item.childIds?.length?<div role="group">{item.childIds.map(child=>renderBodyItem(child,depth+1))}</div>:null}
    </div>
  }
  return <div className="nodes-tree" data-testid="nodes-tab">
    <div className="tree-root" onClick={()=>selectNode(null)}><ChevronDown size={14}/><Layers3 size={15}/><span>{scope==='global'?'全局元素':title}</span>
      {view.selectedInstanceIds.length>0&&<span className="tree-selection-count">已选 {view.interactionSelection?.kind === 'author-fields' ? view.interactionSelection.fields.length : view.selectedInstanceIds.length}</span>}</div>
    {!allIds.length&&!flowPage&&!showProgram?<div className="empty-state">当前还没有对象<br/>从“元素”面板加入内容</div>:<DndContext sensors={sensors} collisionDetection={layerCollision} onDragEnd={onDragEnd}>
      {scope !== 'global' && sortableIds.length > allIds.length &&
        <LayerDestination id={surface?.id ?? program!.id} label={flowPage ? '移到当前页正文上方' : '移到当前页顶层'} />}
      <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
        <div className="nodes-list">{groups.map(group => {
          if (group.id === 'program' && program) {
            return <ProgramLayers key={JSON.stringify([view.activeDocumentId, program.id])} itemId={program.id} />
          }
          if (group.id === 'flow-body') return <section key={group.id} className="nodes-layer-group" data-testid="nodes-layer-group-flow-body">
            <FlowBodyBoundaryRow/><div role="tree" aria-label="Flow 正文内容">{group.ids.map(id=>renderBodyItem(id))}</div>
          </section>
          if (!group.ids.length) return null
          return <section key={group.id} className="nodes-layer-group" data-testid={`nodes-layer-group-${group.id}`}>
            <h3 className="nodes-layer-group__title">{group.label}</h3>
            {group.ids.slice().reverse().map(id=>renderItem(id, 0, group.id === 'surface' && route.kind === 'slide'))}
          </section>
        })}</div>
      </SortableContext>
    </DndContext>}
    {!showProgram && <div className="tree-order-note">{flowPage?'正文内部顺序在稿纸中编辑；浮层可移到正文上方或下方，同一定位和平面内可拖动排序。':'列表最上方就是同一归属的最上层；隐藏对象仍可从这里显示，锁定对象仍可选择。'}</div>}
  </div>
}
