import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Copy, CornerDownRight,
  Folder, FolderPlus, GripVertical, Pencil, Plus, Trash2, X, type LucideIcon,
} from 'lucide-react'
import { chapterMembers, chapterOperations, usesToc, type ChapterAction } from '../../core/v2/chapterOperations'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { copyPath } from './glxCopyPath'
import './GlxPageRail.css'

type Page = ProjectData['deck']['pages'][number]
type Operations = ProjectEditInput['operations']
interface Props {
  project: ProjectData
  pageId: string
  readOnly?: boolean
  onPage(pageId: string): void
  onEdit(operations: Operations): Promise<void>
  onAdd(): Promise<void>
  onError(message: string): void
}

const chapterOf = (page: Page) => page.chapterPath ?? (page.chapter ? [page.chapter] : [])

function action(Icon: LucideIcon, label: string, click: () => void, disabled = false) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={click}>
    <Icon size={15} aria-hidden />
  </button>
}

export function GlxPageRail({ project, pageId, readOnly, onPage, onEdit, onAdd, onError }: Props) {
  const { deck } = project, { pages } = deck
  const order = new Map(pages.map((p, i) => [p.id, i]))
  const index = order.get(pageId) ?? 0, page = pages[index]
  const current = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState<{ kind: 'page' | 'section' | 'new' | 'child'; id: string }>()
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<{ id: string; over?: string }>()
  useEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest' }) }, [page.id, index])

  async function run(commit: () => Promise<void>, next?: string) {
    if (busy || readOnly) return
    setBusy(true)
    try {
      await commit()
      setEditing(undefined)
      if (next) onPage(next)
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  function select(id: string) {
    setEditing(undefined)
    onPage(id)
  }
  const chapter = (change: ChapterAction) => run(() => onEdit(chapterOperations(deck, change)))
  const update = (patch: { nextPageId?: string | null; chapterPath?: string[] }) =>
    run(() => onEdit([{ op: 'page.update', pageId: page.id, patch }]))
  function move(id: string, to: number) {
    if (order.get(id) === to) return
    void run(() => onEdit([{ op: 'page.move', pageId: id, index: to }]), id)
  }
  function duplicate() {
    const newPageId = crypto.randomUUID()
    void run(() => onEdit([
      { op: 'page.duplicate', pageId: page.id, newPageId, path: copyPath(project, page.path) },
      { op: 'page.update', pageId: newPageId, patch: { title: page.title + ' 副本' } },
    ]), newPageId)
  }
  function remove() {
    const next = pages[index + 1] ?? pages[index - 1]
    if (next) void run(() => onEdit([{ op: 'page.remove', pageId: page.id }]), next.id)
  }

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
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) setEditing(undefined)
        }} />
      <button type="submit" aria-label="确定" title="确定"><Check size={15} /></button>
      {action(X, '取消', () => setEditing(undefined))}
    </form>
  }

  function row(id: string) {
    const i = order.get(id)!, item = pages[i], active = id === page.id
    const drop = drag?.over === id && drag.id !== id ? (order.get(drag.id)! < i ? 'after' : 'before') : undefined
    const rename = () => setEditing({ kind: 'page', id })
    return <div key={id}>
      <button type="button" ref={active ? current : undefined} className="glx-rail-page"
        aria-current={active ? 'page' : undefined} title={item.title} data-drop={drop} draggable={!busy && !readOnly}
        onClick={() => select(id)} onDoubleClick={readOnly ? undefined : rename}
        onDragStart={event => {
          event.dataTransfer.setData('application/x-guoling-page', id)
          event.dataTransfer.effectAllowed = 'move'
          setDrag({ id })
        }}
        onDragOver={event => {
          if (!drag) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          if (drag.over !== id) setDrag({ id: drag.id, over: id })
        }}
        onDrop={event => {
          if (!drag) return
          event.preventDefault()
          event.stopPropagation()
          setDrag(undefined)
          move(drag.id, i)
        }}
        onDragEnd={() => setDrag(undefined)}>
        <span className="glx-rail-number">{i + 1}</span>
        <span className="glx-rail-text">{item.title}</span>
        {item.nextPageId && <CornerDownRight size={13} aria-label="已设跳转" />}
        <GripVertical className="glx-rail-grip" size={14} aria-hidden />
      </button>
      {editing?.kind === 'page' && editing.id === id &&
        nameForm('页面名称', item.title, title => run(() => onEdit([{ op: 'page.update', pageId: id, patch: { title } }])))}
    </div>
  }

  // Separate runs with the same name are distinct destinations. Join the
  // chosen run at its end instead of making another run beside the source.
  const sections = new Map<string, { path: string[]; ids: string[] }>()
  function tree(nodes: typeof deck.toc, parent: number[] = [], names: string[] = []): ReactNode {
    return nodes.map((node, i) => {
      const { chapter: name, pageIds, children } = node
      const at = [...parent, i], key = at.join('.') + ':' + name
      const open = editing?.kind === 'section' && editing.id === key
      if (!name) return pageIds.map(row)
      const path = [...names, name]
      sections.set(key, { path, ids: chapterMembers(node) })
      return <section key={key}>
        <button type="button" className="glx-rail-chapter" disabled={readOnly} title={'管理章节 · ' + name}
          aria-expanded={open} onClick={() => setEditing(open ? undefined : { kind: 'section', id: key })}>
          <Folder size={14} /><span className="glx-rail-text">{name}</span><Pencil size={12} />
        </button>
        {open && <div className="glx-rail-chapter-edit" inert={readOnly}>
          {nameForm('章节名称', name, value => chapter({ type: 'rename', at, name: value }))}
          <div className="glx-rail-actions">
            {action(ArrowUp, '上移章节', () => chapter({ type: 'move', at, parent, index: i - 1 }), i === 0)}
            {action(ArrowDown, '下移章节', () => chapter({ type: 'move', at, parent, index: i + 1 }), i === nodes.length - 1)}
            {action(Trash2, '解散章节并保留页面', () => chapter({ type: 'remove', at }))}
          </div>
        </div>}
        {children ? tree(children, at, path) : pageIds.map(row)}
      </section>
    })
  }

  function assignChapter(key: string) {
    if (key === 'child') return setEditing({ kind: 'child', id: page.id })
    const target = sections.get(key)
    if (!target || target.ids.includes(page.id)) return update({ chapterPath: target?.path ?? [] })
    const last = order.get(target.ids.at(-1)!)!
    return run(() => onEdit([{ op: 'page.move', pageId: page.id, chapterPath: target.path, index: last + Number(index > last) }]))
  }
  const list = tree(deck.toc)
  const path = chapterOf(page)
  const selected = [...sections].find(([, section]) => section.path.length === path.length && section.ids.includes(page.id))
  const adding = editing?.id === page.id && (editing.kind === 'new' || editing.kind === 'child')
  return <fieldset className="glx-page-rail" aria-label="页面管理" disabled={busy} aria-busy={busy}>
    <div className="glx-rail-head">
      <strong>页面</strong><span>{index + 1} / {pages.length}</span>
      {action(Plus, '添加空白页', () => run(onAdd), readOnly)}
    </div>
    <div className="glx-rail-tree">{list}</div>
    <div className="glx-rail-controls">
      <div className="glx-rail-actions">
        {action(ArrowUp, '上移页面', () => move(page.id, index - 1), readOnly || index === 0)}
        {action(ArrowDown, '下移页面', () => move(page.id, index + 1), readOnly || index === pages.length - 1)}
        {action(Pencil, '重命名页面', () => setEditing({ kind: 'page', id: page.id }), readOnly)}
        {action(Copy, '复制页面', duplicate, readOnly)}
        {action(Trash2, '删除页面', remove, readOnly || pages.length === 1)}
      </div>
      <div className="glx-rail-line">
        章节
        <select aria-label="所属章节" disabled={readOnly} value={selected?.[0] ?? ''} onChange={event => assignChapter(event.target.value)}>
          <option value="">无章节</option>
          {[...sections].map(([value, section]) => <option key={value} value={value}>
            {section.path.join(' / ')} · {order.get(section.ids[0])! + 1}
          </option>)}
          {!!path.length && <option value="child">新建子章节…</option>}
        </select>
        {action(FolderPlus, '新建章节', () => setEditing({ kind: 'new', id: page.id }), readOnly)}
      </div>
      {adding && nameForm(editing.kind === 'child' ? '子章节名称' : '新章节名称', '', name =>
        chapter({ type: 'add', path: [...(editing.kind === 'child' ? path : []), name], pageIds: [page.id] }))}
      <div className="glx-rail-line">
        跳转
        <select aria-label="固定跳转" disabled={readOnly} value={page.nextPageId ?? ''} onChange={event => update({ nextPageId: event.target.value || null })}>
          <option value="">按页序翻页</option>
          {pages.map((p, i) => <option key={p.id} value={p.id} disabled={p.id === page.id}>{i + 1} · {p.title}</option>)}
        </select>
        {action(CornerDownRight, '跳至固定页', () => select(page.nextPageId!), !page.nextPageId)}
      </div>
      <div className="glx-rail-line">
        <label><input type="checkbox" disabled={readOnly} checked={usesToc(deck)} onChange={event => {
          const showToc = event.target.checked
          void run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: {}, showToc }]))
        }} />读者目录</label>
        {action(ChevronLeft, '上一页', () => select(pages[index - 1].id), index === 0)}
        {action(ChevronRight, '下一页', () => select(pages[index + 1].id), index === pages.length - 1)}
      </div>
    </div>
  </fieldset>
}
