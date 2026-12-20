import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Bookmark, Calculator, GitBranch, GripVertical, List, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
    state.courseView.editingProject?.instances[rootInstanceId]?.locked)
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
  if (!places.length) return busy ? <small className="program-directory__status" role="status">正在读取目录…</small> : null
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
    {rows.length === 0 && <small className="program-directory__status" role="status">此程序中没有匹配的内容</small>}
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
  </section>
}
