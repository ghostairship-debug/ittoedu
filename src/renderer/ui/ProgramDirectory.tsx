import { Bookmark, Calculator, GitBranch, List, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useProgramLocations, type ProgramPlace } from '../course/programLocations'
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

export function ProgramDirectory({ documentId, rootInstanceId }: { documentId: string | null; rootInstanceId: string }) {
  const { places, currentId, busy, activate } = useProgramLocations(documentId, rootInstanceId)
  const { activePanel } = useProEditorRailState()
  const [input, setInput] = useState('')
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (activePanel === 'structure') current.current?.scrollIntoView?.({ block: 'nearest' })
  }, [currentId, activePanel])
  const query = input.trim().replace(/\s+/g, ' ').toLowerCase()
  const rows = useMemo(() => directoryRows(places, query), [places, query])
  if (!places.length) return busy ? <small className="program-directory__status" role="status">正在读取目录…</small> : null
  const open = (id: string) => { if (!busy) void activate(id, input.trim() || undefined) }
  return <section className="program-directory" aria-label="程序目录" data-testid="program-directory" aria-busy={busy}>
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
    {rows.map(({ place, path, excerpt }) => {
      const Icon = placeIcons[place.kind]
      const active = place.id === currentId
      const detail = place.detail
      const match = excerpt !== detail ? excerpt : undefined
      const route = path.map(step => step.title)
      return <button key={place.id} type="button" className="program-directory__place"
        ref={active ? current : undefined} aria-current={active ? 'location' : undefined}
        data-place-id={place.id} data-kind={place.kind} disabled={busy} onClick={() => open(place.id)}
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
    })}
  </section>
}
