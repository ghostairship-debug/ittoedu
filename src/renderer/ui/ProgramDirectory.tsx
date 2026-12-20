import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Bookmark, Calculator, GitBranch, GripVertical, List, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { prepareWebAuthoringRecordEdits } from '../../components/web/authoringRecords'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import { captureProgramTarget, pageLocationPrograms } from '../course/currentPageProgram'
import { useProgramLocations, type ProgramPlace } from '../course/programLocations'
import { reorderProgramChapter } from '../course/programRouteChapters'
import { useEditorStore } from '../store/editorStore'
import { useProEditorRailState } from './proEditorRailController'
import './programDirectory.css'

const placeIcons = { section: List, scene: GitBranch, bookmark: Bookmark, trial: Calculator }

/** Keep both routes when their labels or shared options agree. Only the place id navigates. */
export function directoryRows(places: readonly ProgramPlace[], query = '') {
  const ids = new Set(places.map(place => place.id))
  const children = new Map<string | undefined, ProgramPlace[]>()
  for (const place of places) {
    const parent = place.parentId && ids.has(place.parentId) ? place.parentId : undefined
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(place)
  }
  const rows: { place: ProgramPlace; path: ProgramPlace[]; excerpt?: string }[] = []
  const matches = (text: string) => text.replace(/\s+/g, ' ').toLowerCase().includes(query)
  function visit(parent: string | undefined, path: ProgramPlace[]) {
    for (const place of children.get(parent) ?? []) {
      if (!query || matches(place.title)) rows.push({ place, path })
      else {
        const excerpt = place.texts.find(matches) ?? (place.detail && matches(place.detail) ? place.detail : undefined)
        if (excerpt) rows.push({ place, path, excerpt })
      }
      visit(place.id, [...path, place])
    }
  }
  visit(undefined, [])
  return rows
}

function highlight(text: string, query: string, shorten = true) {
  if (!query) return text
  const line = text.replace(/\s+/g, ' ')
  const start = line.toLowerCase().indexOf(query)
  if (start < 0) return line
  const end = start + query.length
  return <>{shorten && start > 5 ? '…' + line.slice(start - 4, start) : line.slice(0, start)}
    <mark>{line.slice(start, end)}</mark>{line.slice(end)}</>
}

// Records can share a DOM address across program states. Search the saved edits
// independently of live destinations, without replaying the steps that led there.
type CopyDraft = { instanceId: string; authorKey: string; original: ComponentAuthorRecord; view: CourseV10ViewState; text: string }
function LocalCopy({ instanceId, authorKey, record, query, editable, draft, setDraft }: {
  draft?: CopyDraft; setDraft: (next?: CopyDraft) => void
  instanceId: string; authorKey: string; record: ComponentAuthorRecord; query: string; editable: boolean
}) {
  const finish = async () => {
    if (!draft || !editable) return
    const { original, text, view: before } = draft
    if (text === original.overrides.text) return setDraft(undefined)
    const state = useEditorStore.getState()
    const saved = await state.navigateCourseView(async documentId => {
      const live = useEditorStore.getState()
      const view = live.courseBridge.read()
      const target = captureProgramTarget(live.courseBridge, documentId, instanceId)
      const project = target.editingProject
      if (documentId !== before.activeDocumentId || view.snapshot?.epoch !== before.snapshot?.epoch ||
        view.rootInstanceId !== before.rootInstanceId || view.surfaceId !== before.surfaceId || view.activeStateId !== before.activeStateId ||
        live.canvasMode !== 'edit' || live.editingScope === 'global' || view.snapshot?.humanEditingBlocked ||
        !view.rootInstanceId || !pageLocationPrograms(project, view.surfaceId ?? view.rootInstanceId).includes(instanceId) ||
        componentIsLocked(project, instanceId) || !project.instances[instanceId].authoring?.records?.[authorKey])
        throw new Error('当前无法编辑这条文字，请重新选择。')
      const edits = prepareWebAuthoringRecordEdits(project, {
        instanceId, authorKey, kind: 'text', scope: original.scope, binding: original.binding,
        initialValue: original.overrides.text!, bindingStatus: 'unmounted'
      }, { text })
      await live.courseBridge.editCaptured(live.courseBridge.capture(edits, target))
    })
    if (saved) setDraft(undefined)
  }
  return <div className="program-directory__copy">
    <small>原文{record.binding.context?.map(c => c.value).filter(Boolean).map((text, i) => <span key={i}> · {text}</span>)}</small>
    <small>{highlight(record.binding.baseline, query, false)}</small>
    {draft ? <>
      <textarea aria-label="局部显示文字" autoFocus value={draft.text} disabled={!editable}
        onChange={event => setDraft({ ...draft, text: event.currentTarget.value })}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) setDraft(undefined)
        }} />
      <div><button type="button" disabled={!editable} onClick={finish}>完成编辑</button>
        <button type="button" onClick={() => setDraft(undefined)}>取消</button></div>
    </> : <>
      <span>{highlight(record.overrides.text!, query, false)}</span>
      {editable && <button type="button" onClick={() => setDraft({ instanceId, authorKey, original: record, view: useEditorStore.getState().courseView, text: record.overrides.text! })}>修改这条文字</button>}
    </>}
  </div>
}

function ChapterRow({ place, children }: { place: ProgramPlace; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: place.id })
  return <div ref={setNodeRef} className="course-page-tree__row"
    style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? .55 : 1 }}>
    <button type="button" className="drag-handle" title="拖动调整同级章节的阅读顺序" aria-label={'拖动章节「' + place.title + '」'}
      {...attributes} {...listeners}><GripVertical size={15} /></button>
    {children}
  </div>
}

export function ProgramDirectory({ documentId, rootInstanceId, name, otherPageId }: {
  name?: string; documentId: string | null; rootInstanceId: string; otherPageId?: string
}) {
  const { places, currentId, busy, activate } = useProgramLocations(documentId, rootInstanceId, otherPageId)
  const { activePanel } = useProEditorRailState()
  const running = useEditorStore(state => state.canvasMode === 'run')
  const blocked = useEditorStore(state => state.courseView.snapshot?.humanEditingBlocked ||
    state.editingScope === 'global' || !state.courseView.editingProject ||
    componentIsLocked(state.courseView.editingProject, rootInstanceId))
  const drag = useRef<((event: DragEndEvent) => void) | undefined>(undefined)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const [input, setInput] = useState('')
  const current = useRef<HTMLButtonElement>(null)
  const previous = useRef(currentId)
  useEffect(() => {
    // Reloading a program after a reorder temporarily clears its locations.
    // Rediscovering the first scene is not a request to leave the route editor.
    if (activePanel === 'structure' && previous.current) current.current?.scrollIntoView?.({ block: 'nearest' })
    previous.current = currentId
  }, [currentId, activePanel])
  const query = input.trim().replace(/\s+/g, ' ').toLowerCase()
  const rows = useMemo(() => directoryRows(places, query), [places, query])
  const records = useEditorStore(state => state.courseView.activeDocumentId === documentId
    ? state.courseView.editingProject?.instances[rootInstanceId]?.authoring?.records : undefined)
  const copies = useMemo(() => Object.entries(records ?? {}).filter(([, record]) =>
    record.kind === 'text' && record.overrides.text !== undefined && !record.scope?.['document:path']), [records])
  // A concurrent edit can remove the search match. Keep the user's draft
  // on its original record until the write succeeds or they cancel.
  const [pending, setDraft] = useState<CopyDraft>()
  const draft = pending?.instanceId === rootInstanceId && pending.view.activeDocumentId === documentId ? pending : undefined
  const found = draft ? [[draft.authorKey, draft.original] as const] : query ? copies.filter(([key, record]) =>
    !rows.some(row => row.place.id === 'field:' + key) &&
    [record.binding.baseline, record.overrides.text!].some(text => text.replace(/\s+/g, ' ').toLowerCase().includes(query))) : []
  if (!places.length && !copies.length && !draft) return busy ? <small className="program-directory__status" role="status">正在读取目录…</small> : null
  const open = (id: string) => { if (!busy && !running) void activate(id, input.trim() || undefined) }
  const chapters = otherPageId || running || blocked || query ? [] : places.filter(place => place.chapter)
  const start = () => {
    const view = useEditorStore.getState().courseView
    drag.current = ({ active, over }) => {
      const from = chapters.find(place => place.id === active.id)?.chapter
      const to = chapters.find(place => place.id === over?.id)?.chapter
      if (from && to && from !== to) void reorderProgramChapter(view, rootInstanceId, from, to)
    }
  }
  return <section className="program-directory" aria-label={name ? name + " · 程序目录" : "程序目录"} data-instance-id={rootInstanceId} data-testid="program-directory" aria-busy={busy}>
    {name && <strong>{name}</strong>}
    <label className="add-search"><Search size={14} aria-hidden="true" />
      <input type="search" aria-label="搜索程序内容" placeholder="搜索标题或正文" value={input}
        onChange={event => setInput(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Escape' || input || event.nativeEvent.isComposing) event.stopPropagation()
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') setInput('')
          if (event.key === 'Enter' && query && rows.length) open(rows[0].place.id)
        }} />
    </label>
    {query && !rows.length && !found.length && <small className="program-directory__status" role="status">此程序中没有匹配的内容</small>}
    {chapters.length > 0 && <small className="program-directory__status">拖动同级章节改变阅读顺序。重载后试填内容可能重置。</small>}
    {running ? <small className="program-directory__status">切回编辑可查看其他位置，不影响试运行进度。</small>
      : rows.some(row => row.place.kind === 'scene') && <small className="program-directory__status">场景仅供编辑查看，试运行会接着原来的进度。</small>}
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={start} onDragCancel={() => { drag.current = undefined }}
      onDragEnd={event => { drag.current?.(event); drag.current = undefined }}>
    <SortableContext items={chapters.map(place => place.id)} strategy={verticalListSortingStrategy}>
    {rows.map(({ place, path, excerpt }) => {
      const Icon = placeIcons[place.kind]
      const active = place.id === currentId
      const detail = place.detail
      const match = excerpt !== detail ? excerpt : undefined
      const route = path.map(step => step.title)
      const button = <button key={place.id} type="button" className="program-directory__place"
        ref={active ? current : undefined} aria-current={active ? 'location' : undefined}
        data-place-id={place.id} data-kind={place.kind} disabled={busy || running} onClick={() => open(place.id)}
        style={{ paddingLeft: 6 + (query ? 0 : Math.min(path.length, 4) * 10) }}
        title={[[...route, place.title].join(' › '), match, detail].filter(Boolean).join('\n')}>
        <Icon size={13} aria-hidden="true" />
        <span className="course-page-tree__identity">
          {query && route.length > 0 && <small>{route.join(' › ')}</small>}
          <span>{highlight(place.title, query)}</span>
          {match && <small>{highlight(match, query)}</small>}
          {detail && <small className="program-directory__detail">{highlight(detail, query, place.kind !== 'trial')}</small>}
        </span>
      </button>
      return place.chapter && chapters.length ? <ChapterRow key={place.id} place={place}>{button}</ChapterRow> : button
    })}
    </SortableContext>
    </DndContext>
    {found.length > 0 && <small className="program-directory__status">手改文字 · 请到对应画面核对效果</small>}
    {found.map(([key, record]) => <LocalCopy key={JSON.stringify([documentId, rootInstanceId, key])}
      instanceId={rootInstanceId} authorKey={key} record={record} draft={draft} setDraft={setDraft} query={query} editable={!blocked && !running && !otherPageId} />)}
  </section>
}
