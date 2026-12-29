import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, CornerDownRight,
  Ellipsis, Flag, FolderPlus, LayoutGrid, ListTree, LocateFixed, Pencil, Plus, Search, Trash2, X, type LucideIcon,
} from 'lucide-react'
import { chapterMembers, chapterOperations, usesToc, type ChapterAction } from '../../core/v2/chapterOperations'
import { entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { inspectProgramRoutes } from '../../shared/html/programRoutes'
import { duplicatePages, movePages, pageRestrictions, removalImpact, type Page, type RailEdit } from './glxPageOperations'
import { DeletePages, PageDetails, PageContents, type PageLocator } from './GlxRailActions'
import { GlxPageThumbnail } from './GlxPageThumbnail'
import { useGlxPageIndex } from './glxSharedPageSource'
import { PageDemoButton, PageDemoSettings } from './GlxPageDemo'
import { TeacherSettings } from './GlxTeacher'
import './GlxPageRail.css'

interface Props extends PageLocator {
  project: ProjectData
  pageId: string
  selectedPages?: string[]
  onSelectPages?(ids: string[]): void
  thumbnails?: Readonly<Record<string, string>>
  readOnly?: boolean
  onPage(pageId: string): void
  onEdit: RailEdit
  onAdd(): Promise<void>
  onError(message: string): void
}

const chapterOf = (page: Page) => page.chapterPath ?? (page.chapter ? [page.chapter] : [])
type View = 'strip' | 'list' | 'grid' | 'collapsed'
type Editing = { kind: 'page' | 'section' | 'new' | 'child' | 'options'; id: string }
type Drag = { ids: string[]; over?: string; after?: boolean }

function action(Icon: LucideIcon, label: string, click: () => void, disabled = false, reason?: string) {
  return <button type="button" aria-label={label} title={reason || label} disabled={disabled} onClick={click}>
    <Icon size={15} aria-hidden />
  </button>
}

export function GlxPageRail(props: Props) {
  const { project, pageId, readOnly, onPage, onEdit, onAdd, onError, selectedPages, onSelectPages } = props
  const { deck } = project, { pages } = deck
  const { order, duplicateTitles } = useMemo(() => {
    const order = new Map<string, number>(), titles = new Set<string>(), duplicateTitles = new Set<string>()
    pages.forEach((item, i) => {
      order.set(item.id, i)
      if (titles.has(item.title)) duplicateTitles.add(item.title)
      titles.add(item.title)
    })
    return { order, duplicateTitles }
  }, [pages])
  const index = order.get(pageId) ?? 0, page = pages[index], entry = entryPage(project)
  const current = useRef<HTMLButtonElement>(null), anchor = useRef(page.id)
  const rail = useRef<HTMLFieldSetElement>(null)
  const pageList = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>('strip')
  const [search, setSearch] = useState('')
  const [folded, fold] = useState<string[]>([])
  const [localIds, setIds] = useState<string[]>([])
  const [editing, setEditing] = useState<Editing>()
  // Start the actual preview (or its revision patch) before indexing the
  // original for thumbnails and structural actions. IDs, title and order
  // always come from the current deck; only the picture can lag one render.
  const ready = useGlxPageIndex(project.files, page.view ? page.path : undefined)
  const [indexed, markIndexed] = useState<ProjectData | null>(null)
  useEffect(() => {
    if (ready) startTransition(() => markIndexed(project))
  }, [ready, project])
  const prepared = ready && indexed === project || editing?.kind === 'options'
  const previous = useMemo(() => !prepared && indexed && indexed.manifest.projectId === project.manifest.projectId
    ? new Map(indexed.deck.pages.map(p => [p.id, p])) : undefined, [indexed, prepared, project.manifest.projectId])
  const [deletion, setDeletion] = useState<{ project: ProjectData; impact: ReturnType<typeof removalImpact> }>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<Drag>()
  const { ids, selectedIds } = useMemo(() => {
    const chosen = new Set(selectedPages ?? localIds)
    const ids = chosen.has(page.id) ? pages.filter(p => chosen.has(p.id)).map(p => p.id) : [page.id]
    return { ids, selectedIds: new Set(ids) }
  }, [selectedPages, localIds, pages, page.id])
  const multiple = ids.length > 1
  const expanded = view === 'grid' || view === 'list'
  const query = expanded ? search.trim().toLocaleLowerCase() : ''
  // A page number should not match the random digits in a web import's directory.
  const pageNumber = /^\d+$/.test(query) ? Number(query) : undefined
  const matches = (item: Page) => [item.title, ...chapterOf(item)].some(text => text.toLocaleLowerCase().includes(query))
    || (pageNumber === undefined ? item.path.toLocaleLowerCase().includes(query) : order.get(item.id)! + 1 === pageNumber)

  function close() { setEditing(undefined); setDeletion(undefined) }
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 5500)
    return () => window.clearTimeout(timer)
  }, [notice])
  function switchView(next: View) {
    close()
    if (next === 'strip') setSearch('')
    setView(next)
  }
  const lastPage = useRef({ id: page.id, title: page.title, index })
  const revealOnExpand = useRef(false)
  const wasRenaming = useRef(false)
  function revealPage() { current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }
  useLayoutEffect(() => {
    if (!pageList.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(revealPage)
    observer.observe(pageList.current)
    return () => observer.disconnect()
  }, [view])
  useLayoutEffect(() => {
    const last = lastPage.current
    lastPage.current = { id: page.id, title: page.title, index }
    // Searching never changes the selection. Keep a page visible after an
    // explicit move or rename takes it out of the current results.
    if (revealOnExpand.current || last.id !== page.id || last.title !== page.title || last.index !== index) {
      if (query && !matches(page)) setSearch('')
      unfoldCurrent()
    }
    revealPage()
  }, [page.id, page.title, index, view, query, folded])
  useLayoutEffect(() => {
    if (editing?.kind === 'page') wasRenaming.current = true
    else if (wasRenaming.current && !busy && current.current) {
      wasRenaming.current = false
      if (document.activeElement === document.body) current.current.focus({ preventScroll: true })
    }
  }, [editing, busy, query, folded])
  useEffect(() => {
    if (!deletion) return
    if (deletion.project !== project || !deletion.impact.removed.some(p => p.id === page.id)) close()
  }, [page.id, deletion, project])

  function choose(id: string, selected = [id], direct = false) {
    close()
    if (id !== page.id || direct && page.view) onPage(id)
    setIds(selected); onSelectPages?.(selected)
  }
  function select(id: string, event?: MouseEvent) {
    if (event?.shiftKey) {
      const a = order.get(anchor.current) ?? index, b = order.get(id)!
      choose(id, pages.slice(Math.min(a, b), Math.max(a, b) + 1).map(p => p.id))
    } else if (event?.ctrlKey || event?.metaKey) {
      const values = selectedIds.has(id) ? ids.filter(i => i !== id) : [...ids, id]
      choose(values.at(-1) ?? id, values.length ? values : [id])
      anchor.current = id
    } else {
      anchor.current = id; choose(id, [id], !!event)
    }
  }
  async function run(commit: () => Promise<void>, next?: string, selected?: string[], keepOptions = false) {
    if (busy || readOnly) return
    setBusy(true)
    try {
      await commit()
      if (!keepOptions) close()
      if (next) { anchor.current = next; choose(next, selected) }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  const chapter = (change: ChapterAction) => run(() => onEdit(chapterOperations(deck, change)))
  function move(selection: string[], gap: number, chapterPath?: string[]) {
    const operations = movePages(pages, selection, gap, chapterPath)
    if (!operations.length) return
    void run(() => onEdit(operations), selection.includes(page.id) ? page.id : selection[0], selection)
  }
  function duplicate(selection: string[]) {
    const issue = !prepared && pageRestrictions(project, selection).copy
    if (issue) return setNotice(issue)
    const { operations, copies } = duplicatePages(project, selection)
    void run(() => onEdit(operations), copies[0], copies)
  }
  function remove(selection: string[]) {
    if (!selection.length || selection.length === pages.length) return
    const issue = !prepared && pageRestrictions(project, selection).remove
    if (issue) return setNotice(issue)
    try {
      const impact = removalImpact(project, selection)
      close()
      if (impact.removed.some(p => p.view) || impact.incoming.length || impact.newEntry || impact.removedCameras.length || selection.length > 1) {
        setDeletion({ project, impact })
      } else void run(async () => {
        await onEdit([{ op: 'page.remove', pageId: selection[0] }])
        setNotice([impact.shared.size ? '保留共享原件 ' + [...impact.shared].join('、') : '',
          impact.unchecked.size ? '动态跳转未验证 ' + [...impact.unchecked].join('、') : ''].filter(Boolean).join(' · '))
      }, impact.next?.id)
    } catch (e) { onError(e instanceof Error ? e.message : String(e)) }
  }
  const setEntry = () => run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: {}, entry: true }]))
  const rename = (id: string) => { if (!readOnly) { select(id); setEditing({ kind: 'page', id }) } }
  function nameForm(label: string, initial: string, submit: (value: string) => void) {
    return <form className="glx-rail-name" key={label} inert={readOnly} onSubmit={event => {
      event.preventDefault()
      const name = event.currentTarget.querySelector('input')!.value.trim()
      if (name) submit(name)
      else onError('请输入名称')
    }}>
      <input aria-label={label} placeholder={label} defaultValue={initial} autoFocus required
        onFocus={event => event.currentTarget.select()}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) close()
        }} />
      <button type="submit" aria-label="确定" title="确定"><Check size={15} /></button>
      {action(X, '取消', close)}
    </form>
  }
  function dropAfter(event: DragEvent<HTMLButtonElement>, i: number) {
    const rect = event.currentTarget.getBoundingClientRect()
    const relative = view === 'list' ? event.clientY - rect.top - rect.height / 2 : event.clientX - rect.left - rect.width / 2
    return relative ? relative > 0 : order.get(drag!.ids[0])! < i
  }
  function row(id: string) {
    const i = order.get(id)!, item = pages[i], active = id === page.id
    const prior = previous?.get(id)
    const options = () => {
      if (editing?.kind === 'options' && editing.id === id) { close(); return }
      if (selectedIds.has(id) && multiple) choose(id, ids)
      else select(id)
      setEditing({ kind: 'options', id })
    }
    return <div key={id} className="glx-rail-card">
      <button type="button" ref={active ? current : undefined} className="glx-rail-page" data-page-id={id}
        aria-current={active ? 'page' : undefined} aria-pressed={selectedIds.has(id)} title={item.title}
        data-drop={drag?.over === id ? drag.after ? 'after' : 'before' : undefined} draggable={!busy && !readOnly}
        onClick={event => select(id, event)} onDoubleClick={() => expanded ? switchView('strip') : rename(id)}
        onContextMenu={event => { event.preventDefault(); options() }}
        onDragStart={event => {
          event.dataTransfer.setData('application/x-guoling-page', id)
          event.dataTransfer.effectAllowed = 'move'
          setDrag({ ids: selectedIds.has(id) ? ids : [id] })
        }}
        onDragOver={event => {
          if (!drag) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const after = dropAfter(event, i)
          if (drag.over !== id || drag.after !== after) setDrag({ ...drag, over: id, after })
        }}
        onDrop={event => {
          if (!drag) return
          event.preventDefault(); event.stopPropagation()
          setDrag(undefined)
          move(drag.ids, i + Number(dropAfter(event, i)))
        }}
        onDragEnd={() => setDrag(undefined)}>
        <GlxPageThumbnail page={prior ?? item} project={prior && indexed ? indexed : project} thumbnail={props.thumbnails?.[id]} />
        <span className="glx-rail-label">
          <span className="glx-rail-number">{i + 1}
            {entry.id === id && <Flag size={12} aria-label="入口页" />}
            {item.nextPageId && <CornerDownRight size={12} aria-label="已设跳转" />}</span>
          <span className="glx-rail-text">{item.title}</span>
        </span>
      </button>
      <button type="button" title="页面选项"
        aria-label={'页面选项 · ' + (duplicateTitles.has(item.title) ? '第 ' + (i + 1) + ' 页 · ' : '') + item.title} onClick={options}>
        <Ellipsis size={15} aria-hidden />
      </button>
    </div>
  }

  // Equal chapter names can identify different runs after reordering.
  const sections = new Map<string, { path: string[]; ids: string[] }>()
  let chapterMenu: ReactNode
  const foldedKeys = new Set(folded)
  function tree(nodes: typeof deck.toc, parent: number[] = [], names: string[] = [], hidden = false): ReactNode {
    return nodes.map((node, i) => {
      const { chapter: name, pageIds, children } = node
      const at = [...parent, i], key = at.join('.') + ':' + name
      if (!name) return hidden ? null : pageIds.filter(id => !query || matches(pages[order.get(id)!])).map(row)
      const path = [...names, name]
      const members = chapterMembers(node)
      sections.set(key, { path, ids: members })
      const collapsed = !query && foldedKeys.has(key)
      // Keep nested chapter destinations available even when their cards are hidden.
      const content = children ? tree(children, at, path, hidden || collapsed)
        : hidden || collapsed ? null : pageIds.filter(id => !query || matches(pages[order.get(id)!])).map(row)
      if (hidden) return null
      if (query && !members.some(id => matches(pages[order.get(id)!]))) return null
      const open = editing?.kind === 'section' && editing.id === key
      if (open) chapterMenu = <div className="glx-rail-pop" role="dialog" aria-label="管理章节">
        {nameForm('章节名称', name, value => chapter({ type: 'rename', at, name: value }))}
        <div className="glx-rail-actions">
          {action(ArrowUp, '上移章节', () => chapter({ type: 'move', at, parent, index: i - 1 }), i === 0)}
          {action(ArrowDown, '下移章节', () => chapter({ type: 'move', at, parent, index: i + 1 }), i === nodes.length - 1)}
          {action(Trash2, '解散章节并保留页面', () => chapter({ type: 'remove', at }))}
        </div>
      </div>
      return <section key={key}>
        <div className="glx-rail-chapter-head">
          {action(collapsed ? ChevronRight : ChevronDown, (collapsed ? '展开章节 · ' : '收起章节 · ') + name,
            () => fold(collapsed ? folded.filter(k => k !== key) : [...folded, key]), !!query)}
          <button type="button" className="glx-rail-chapter" disabled={readOnly} title={'管理章节 · ' + name}
            aria-expanded={open} onClick={() => setEditing(open ? undefined : { kind: 'section', id: key })}>
            <span className="glx-rail-text">{name}</span>
          </button>
        </div>
        {!collapsed && content}
      </section>
    })
  }
  function assignChapter(key: string) {
    if (key === 'child') return setEditing({ kind: 'child', id: page.id })
    const target = sections.get(key)
    if (!target || !multiple && target.ids.includes(page.id)) {
      void run(() => onEdit(ids.map(pageId => ({ op: 'page.update', pageId, patch: { chapterPath: target?.path ?? [] } }))))
    } else move(ids, order.get(target.ids.at(-1)!)! + 1, target.path)
  }
  const list = view === 'collapsed' ? null : tree(deck.toc)
  function unfoldCurrent() {
    revealOnExpand.current = view === 'collapsed'
    if (revealOnExpand.current) return
    const next = folded.filter(key => !sections.get(key)?.ids.includes(page.id))
    if (next.length !== folded.length) fold(next)
  }
  function locateCurrent() {
    if (!expanded) switchView('strip')
    setSearch('')
    unfoldCurrent()
    requestAnimationFrame(() => current.current?.focus())
  }
  const path = chapterOf(page)
  const selected = [...sections].find(([, section]) => section.path.length === path.length && section.ids.includes(page.id))
  const adding = editing?.id === page.id && (editing.kind === 'new' || editing.kind === 'child')
  const source = project.files[page.path]
  // The current page and the original are separate identities. The shared
  // view is already on the rail, so never build a second program navigator.
  const program = useMemo(() => prepared && !page.view && typeof source === 'string' && /\.html?$/i.test(page.path)
    ? inspectProgramRoutes(source) : undefined, [page.path, page.view, source, prepared])
  const restrictions = useMemo(() => prepared ? pageRestrictions(project, ids) : { copy: undefined, remove: undefined },
    [project, ids, prepared])
  const commands = { ...props, page, ids, close, run, restrictions }
  const states = project.canvas.states.filter(s => s.pageId === page.id)
  const representative = !multiple && (states.length > 0 || !!page.thumbnail) && <div className="glx-rail-line">
    <span>缩略图</span><select aria-label="缩略图代表画面" disabled={readOnly}
      value={page.thumbnail ? page.thumbnail.kind === 'state' ? 'state/' + page.thumbnail.id : 'original' : ''}
      onChange={event => {
        const id = event.target.value.slice('state/'.length)
        void run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: { thumbnail: id ? { kind: 'state', id } : null } }]),
          undefined, undefined, true)
      }}>
      <option value="">默认画面</option>
      {page.thumbnail && page.thumbnail.kind !== 'state' && <option value="original" disabled>
        {page.thumbnail.kind === 'element' ? '原件内页' : '原件提要'} · {page.thumbnail.id}
      </option>}
      {states.map(s => <option key={s.id} value={'state/' + s.id}>{s.name}</option>)}
    </select>
  </div>
  const settings = (expanded || editing?.kind === 'options') && <><div className="glx-rail-line">
    <span>章节</span><select aria-label="所属章节" title="批量归章" disabled={readOnly} value={multiple ? 'batch' : selected?.[0] ?? ''}
      onChange={event => assignChapter(event.target.value)}>
      {multiple && <option value="batch" disabled>批量归章</option>}
      <option value="">无章节</option>
      {[...sections].map(([value, section]) => <option key={value} value={value}>
        {section.path.join(' / ')} · {order.get(section.ids[0])! + 1}
      </option>)}
      {!!path.length && <option value="child">新建子章节…</option>}
    </select>
    {action(FolderPlus, '新建章节', () => setEditing({ kind: 'new', id: page.id }), readOnly)}
    <span>跳转</span><select aria-label="固定跳转" title="固定跳转" disabled={readOnly || multiple} value={page.nextPageId ?? ''} onChange={event => {
      const nextPageId = event.target.value || null
      void run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: { nextPageId } }]))
    }}>
      <option value="">未指定</option>
      {pages.map((p, i) => <option key={p.id} value={p.id} disabled={p.id === page.id}>{i + 1} · {p.title}</option>)}
    </select>
    {action(CornerDownRight, '跳至固定页', () => select(page.nextPageId!), !page.nextPageId)}
  </div>
  <div className="glx-rail-line glx-reader-options">
    <TeacherSettings deck={deck} disabled={readOnly} apply={teacher =>
      void run(() => onEdit([{op:'page.update',pageId:page.id,patch:{},teacher}]))} />
    <label title="读者目录"><input type="checkbox" aria-label="读者目录" disabled={readOnly} checked={usesToc(deck)} onChange={event => {
      const showToc = event.target.checked
      void run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: {}, showToc }]))
    }} />读者目录</label>
    {pages.length > 1 && <label title="为读者显示上一页、下一页和已设的固定跳转">
      <input type="checkbox" disabled={readOnly} checked={deck.navigation !== 'authored'} onChange={event => {
        const navigation = event.target.checked ? 'linear' : 'authored'
        void run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: {}, navigation }]))
      }} />读者翻页</label>}
  </div></>
  return <fieldset ref={rail} className="glx-page-rail" data-view={view} aria-label="页面管理" disabled={busy} aria-busy={busy}
    onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.stopPropagation()
        if (editing || deletion) close()
        else switchView('strip')
      }
    }}>
    <div className="glx-rail-head">
      <div>
        {action(LayoutGrid, '页面总览', () => switchView(view === 'grid' ? 'strip' : 'grid'))}
        {action(ListTree, '章节与页序', () => switchView(view === 'list' ? 'strip' : 'list'))}
        {action(view === 'strip' ? ChevronDown : ChevronUp, view === 'collapsed' ? '展开页带' : expanded ? '返回页带' : '收起页带',
          () => switchView(view === 'strip' ? 'collapsed' : 'strip'))}
      </div>
      <div>
        {action(ChevronLeft, '上一页', () => select(pages[index - 1].id), index === 0)}
        <span>{index + 1} / {pages.length}</span>
        {action(ChevronRight, '下一页', () => select(pages[index + 1].id), index === pages.length - 1)}
        {(prepared || page.view) && !expanded && !multiple && typeof source === 'string' && /\.html?$/i.test(page.path) &&
          (!page.view || page.view.kind === 'menu' || page.view.kind === 'tab') &&
          <PageContents key={page.id} rail={rail} source={source} program={program} page={page} readOnly={readOnly}
            onEdit={onEdit} run={run} onInnerPage={props.onInnerPage} />}
        {!!page.demo && <PageDemoButton key={page.id} {...props} page={page} program={program} />}
      </div>
      {view !== 'strip' && <button type="button" className="glx-rail-current" onClick={locateCurrent}
        title={'定位当前页 · 第 ' + (index + 1) + ' 页 · ' + page.title} aria-label="定位当前页">
        <LocateFixed size={14} aria-hidden />
        <span className="glx-rail-text">{query && !matches(page) ? '显示当前页' : '当前页'} · {page.title}</span>
      </button>}
      {expanded && <label><Search size={15} /><input type="search" aria-label="搜索页面和章节" placeholder="按页码、页名或章节搜索"
        value={search} onChange={e => setSearch(e.target.value)} /></label>}
      {multiple && <button className="glx-rail-clear" title="取消多选" onClick={() => select(page.id)}>已选 {ids.length} 页 <X size={12} /></button>}
    </div>
    {view !== 'collapsed' && <>
      <div ref={pageList} className="glx-rail-tree" title="Ctrl 增减选择 · Shift 连选 · 拖动调序" onWheel={event => {
        if (expanded || event.deltaX || event.ctrlKey) return
        event.currentTarget.scrollLeft += event.deltaY
      }}>{list}
        {query && !pages.some(matches) && <span>未找到符合条件的页面</span>}
      </div>
      <div className="glx-rail-controls">
        <div className="glx-rail-actions">
          {action(Plus, '添加空白页', () => run(onAdd), readOnly)}
          {action(ArrowUp, '上移页面', () => move(ids, order.get(ids[0])! - 1), readOnly || ids[0] === pages[0].id)}
          {action(ArrowDown, '下移页面', () => move(ids, order.get(ids.at(-1)!)! + 2), readOnly || ids.at(-1) === pages.at(-1)!.id)}
          {action(Pencil, '重命名页面', () => rename(page.id), readOnly || multiple)}
          {action(Copy, '复制页面', () => duplicate(ids), readOnly || !!restrictions.copy, restrictions.copy)}
          {expanded && action(Flag, '设为入口页', setEntry, readOnly || entry.id === page.id || multiple)}
          {action(Trash2, '删除页面', () => remove(ids), readOnly || !!restrictions.remove || ids.length === pages.length, restrictions.remove)}
        </div>
        {expanded && settings}
      </div>
    </>}
    {chapterMenu}
    {editing?.kind === 'page' && <div className="glx-rail-pop">
      <strong>重命名第 {(order.get(editing.id) ?? index) + 1} 页</strong>
      {nameForm('页面名称', pages[order.get(editing.id) ?? index].title, title =>
        run(() => onEdit([{ op: 'page.update', pageId: editing.id, patch: { title } }])))}
    </div>}
    {adding && <div className="glx-rail-pop">
      {nameForm(editing.kind === 'child' ? '子章节名称' : '新章节名称', '', name =>
        chapter({ type: 'add', path: [...(editing.kind === 'child' ? path : []), name], pageIds: ids }))}
    </div>}
    {editing?.kind === 'options' && editing.id === page.id && <PageDetails {...commands} settings={<>{!expanded && settings}{representative}
      {!multiple && <PageDemoSettings {...props} page={page} program={program} run={commit => void run(commit, undefined, undefined, true)} />}</>}
      reveal={() => switchView('strip')} run={(commit, next) => void run(commit, next, undefined, !next)}
      rename={() => rename(page.id)} duplicate={() => duplicate(ids)} remove={() => remove(ids)}
      entry={entry.id === page.id} setEntry={setEntry} />}
    {deletion && <DeletePages {...commands} impact={deletion.impact} />}
    {!!notice && !editing && !deletion && <div className="glx-rail-pop glx-rail-notice" role="status">
      <span title={notice}>{notice}</span>{action(X, '关闭页面提示', () => setNotice(''))}
    </div>}
  </fieldset>
}
