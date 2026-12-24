import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { ArrowLeft, ArrowRight, Copy, ListOrdered, Trash2, X } from 'lucide-react'
import type { ProgramRouteEdit, ProgramRoutes } from '../../shared/html/programRoutes'
import { htmlPageStructure, pageActionTitle, sectionOutline, type OutlineEntry, type PageStructure } from './htmlPageStructure'
import { analyzeHtmlPages } from './pageAnalysis'
import './htmlPageStrip.css'

interface Props {
  source: string
  items: readonly OutlineEntry[]
  program?: ProgramRoutes
  disabled?: boolean
  copies?: number
  nested?: boolean
  onLocate(index: number): void
  onChange(after: string): Promise<void>
}

export function HtmlPageStrip({ source, items: original, program, disabled, copies = 1, nested, onLocate, onChange }: Props) {
  const [manage, setManage] = useState(!!nested)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [deletion, setDeletion] = useState<{ source: string; id: string; redirect: Record<string, string> }>()
  const drag = useRef<{ source: string; index: number } | undefined>(undefined)
  const flow = useMemo(() => sectionOutline(source, original, manage), [source, original, manage])
  const items: readonly OutlineEntry[] = flow?.items ?? original
  const kind = items[0]?.kind
  const owner = items[0] && 'owner' in items[0] ? items[0].owner : undefined
  const labels = JSON.stringify([kind, owner, items.filter(x => x.kind === kind).map(x => x.title)])
  // Navigation comes from the running page. Do not hold up that first paint
  // or a text patch while deriving independent copy/delete/order controls.
  const background = !nested && !program && source.length >= 256 * 1024 && !!kind
    && kind !== 'heading' && kind !== 'segment' && kind !== 'sections'
  const request = useMemo(() => background ? {} : undefined, [background, source, labels])
  const [loaded, setLoaded] = useState<{ request: object; labels: string; value?: Omit<PageStructure, 'update'> }>()
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    analyzeHtmlPages(source, items, controller.signal).then(value => setLoaded({ request, labels, value }), () => {
      if (!controller.signal.aborted) setLoaded({ request, labels })
    })
    return () => controller.abort()
  }, [request])
  const local = useMemo(() => request ? undefined : htmlPageStructure(source, items, program), [request, source, labels, program])
  const structure = request ? loaded?.labels === labels ? loaded.value : undefined : local
  if (!kind || kind === 'heading' && items.length === 1) return null
  const pages = structure?.pages
  const locked = !!disabled || busy || !!request && loaded?.request !== request
  const fixed = structure?.orderIssue
  const resizeIssue = fixed || structure?.structureIssue
  const noun = nested ? '分组' : '内页'
  const numbered = kind === 'program' || kind === 'reveal' || kind === 'sections'
  const label = kind === 'menu' ? '网页入口' : kind === 'tab' ? '网页页签' :
    kind === 'slide' ? '编辑内页' : kind === 'reveal' ? '演示内页' :
    flow ? '分节 ' + pages?.length : numbered ? '内页 ' + items.length + (copies > 1 ? ' · 原件共用 ' + copies + ' 处' : '') : '网页标题'
  const removing = deletion?.source === source ? deletion : undefined
  const incoming = structure?.fixed?.filter(f => f.target === removing?.id && f.pageId !== removing?.id) ?? []
  async function submit(edit: ProgramRouteEdit) {
    if (!structure || locked) return
    setBusy(true)
    setIssue('')
    try {
      const next = (local ?? htmlPageStructure(source, items, program))?.update(edit, removing?.redirect)
      if (!next || next === source) throw new Error('无法同步修改原网页的页序或关联跳转，已保留原稿。')
      await onChange(next)
      setDeletion(undefined)
    } catch (e) { setIssue(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  function move(index: number, to: number) {
    if (!pages || fixed || index === to || to < 0 || to >= pages.length) return
    const ids = pages.map(p => p.id)
    ids.splice(to, 0, ...ids.splice(index, 1))
    void submit({ kind: 'order', ids })
  }
  function drop(event: DragEvent<HTMLDivElement>, index: number, commit: boolean) {
    const from = drag.current
    if (!from || from.source !== source || locked || !pages || fixed) return
    event.preventDefault()
    event.stopPropagation()
    const box = event.currentTarget.getBoundingClientRect()
    const after = nested ? event.clientY > box.top + box.height / 2 : event.clientX > box.left + box.width / 2
    if (!commit) { event.currentTarget.dataset.drop = after ? 'after' : 'before'; return }
    delete event.currentTarget.dataset.drop
    drag.current = undefined
    move(from.index, index + Number(after) - Number(from.index < index))
  }
  return <div className={nested ? 'html-page-strip glx-page-groups' : 'html-page-strip'}>
    {!nested && <strong>{label}</strong>}
    {!nested && pages && <button type="button" className="html-page-manage" aria-pressed={manage}
      title={manage ? '返回内页导航' : '管理内页 · 拖动排序、复制或删除'} disabled={locked}
      onClick={() => { setManage(!manage); setDeletion(undefined); setIssue('') }}>
      <ListOrdered size={15} />{manage ? '完成管理' : '管理内页'}</button>}
    {issue && <button type="button" className="html-page-warning" role="alert" onClick={() => setIssue('')}>{issue}<X size={14}/></button>}
    <nav aria-label={nested ? '本页分组' : label} onWheel={e => { if (!nested && !e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY }}>
      {manage && resizeIssue && <span className="html-page-note">{resizeIssue}</span>}
      {items.map((item, position) => {
        const index = position - (structure?.start ?? 0)
        const p = item.kind === kind ? pages?.[index] : undefined
        const canDrag = !!p && !fixed && !locked
        const copyIssue = resizeIssue || p?.copyIssue || (!p?.copyId ? '此页尚不支持独立复制' : '')
        const deleteIssue = resizeIssue || p?.deleteIssue || (pages?.length === 1 ? '需保留至少一页' :
          !p?.copyId && !p?.copyIssue ? '此页尚不支持删除' : '')
        return <div key={p ? 'page:' + p.id : 'link:' + position} draggable={canDrag}
          onDragStart={e => {
            if (!canDrag) return
            drag.current = { source, index }
            e.dataTransfer.setData('application/x-guoling-inner-page', p!.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragEnd={e => { drag.current = undefined; delete e.currentTarget.dataset.drop }}
          onDragOver={e => { if (p) drop(e, index, false) }}
          onDragLeave={e => { delete e.currentTarget.dataset.drop }}
          onDrop={e => { if (p) drop(e, index, true) }}>
          <button type="button" disabled={disabled || busy || item.disabled} aria-current={item.active ? 'page' : undefined}
            title={pageActionTitle(item)} onClick={() => { setDeletion(undefined); onLocate(flow?.positions[position] ?? position) }}>
            <span className="glx-rail-text">{item.kind === 'segment' ? '段落 · ' : numbered && item.kind === kind ? position + 1 + ' · ' : ''}{item.title}</span>
          </button>
          {p && pages && (manage || kind === 'program' && !fixed) && <>
            <button type="button" title={fixed || (nested ? '前移分组 · ' : '前移内页 · ') + p.title} aria-label={'将第 ' + (index + 1) + (nested ? ' 组前移' : ' 页前移')}
              disabled={locked || !index || !!fixed} onClick={() => move(index, index - 1)}><ArrowLeft size={13} /></button>
            <button type="button" title={fixed || (nested ? '后移分组 · ' : '后移内页 · ') + p.title} aria-label={'将第 ' + (index + 1) + (nested ? ' 组后移' : ' 页后移')}
              disabled={locked || index === pages.length - 1 || !!fixed} onClick={() => move(index, index + 1)}><ArrowRight size={13} /></button>
          </>}
          {manage && p && pages && <>
            <button type="button" title={copyIssue || '复制' + noun + ' · ' + p.title} aria-label={'复制' + noun + ' · ' + p.title}
              disabled={locked || !!copyIssue} onClick={() => void submit({ kind: 'duplicate', id: p.id })}><Copy size={13}/></button>
            <button type="button" title={deleteIssue || '删除' + noun + ' · ' + p.title} aria-label={'删除' + noun + ' · ' + p.title}
              disabled={locked || !!deleteIssue} onClick={() => setDeletion({ source, id: p.id, redirect: {} })}><Trash2 size={13}/></button>
            {removing?.id === p.id && <span className="html-page-confirm">
              {incoming.map((f, n) => <label key={f.key}>{f.label}
                <select aria-label={'改接跳转 ' + (n + 1)} value={removing.redirect[f.key] ?? ''}
                  onChange={e => setDeletion({ ...removing, redirect: { ...removing.redirect, [f.key]: e.target.value } })}>
                  <option disabled value="">改接至…</option>
                  {pages.filter(q => q.id !== p.id).map(q => <option value={q.id} key={q.id}>{q.title}</option>)}
                </select>
              </label>)}
              <button type="button" disabled={locked || incoming.some(f => !removing.redirect[f.key])}
                onClick={() => void submit({ kind: 'delete', id: p.id })}>确认删除{noun}</button>
              <button type="button" aria-label={'取消删除' + noun} onClick={() => setDeletion(undefined)}><X size={14}/></button>
            </span>}
          </>}
        </div>
      })}
    </nav>
  </div>
}
