import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { Copy, List, Pencil, Trash2, X } from 'lucide-react'
import { blocksForPage, id, type ProjectData } from '../../core/v2/guolingProject'
import { independentPages } from '../../core/v2/independentPages'
import { sourceUsages } from '../../core/v2/glxSourceUsage'
import { HtmlPageStrip } from '../editing/HtmlPageStrip'
import { sharedPageImport } from '../../core/v2/sharedPageImport'
import { pageActionTitle } from '../editing/htmlPageStructure'
import type { ProgramRoutes } from '../../shared/html/programRoutes'
import { removalImpact, removePages, type Page, type RailEdit, type Redirect } from './glxPageOperations'
import { GlxPageTemplate } from './GlxPageTemplate'
import { stepThumbnails } from './glxRepresentative'
import { observeInnerOutline, readingHeadings, type InnerPageTarget } from './glxInnerPages'
import type { HtmlPanel } from '../../shared/html/v2/htmlPanelNavigation'

export interface PageLocator {
  onLocate?(pageId: string, blockId: string): void
  onCamera?(id: string): void
  onState?(id: string): void
  onInnerPage?(target: InnerPageTarget, done?: (ok: boolean) => void): void
}

interface Actions extends PageLocator {
  project: ProjectData
  page: Page
  ids: string[]
  onEdit: RailEdit
  close(): void
  run(commit: () => Promise<void>, next?: string): void
  restrictions: { copy?: string; remove?: string }
  readOnly?: boolean
}

export function DeletePages({ project, impact, onEdit, close, run }: Actions & {
  impact: ReturnType<typeof removalImpact>
}) {
  const { remaining, removed, incoming, shared, unchecked, removedCameras, next, newEntry } = impact
  const [choices, setChoices] = useState<Redirect[]>([])
  const [entry, setEntry] = useState(newEntry)
  const options = (group?: string) => remaining.filter(p => !group || p.view?.group === group).map(p => <option key={p.id} value={p.id}>{project.deck.pages.indexOf(p) + 1} · {p.title}</option>)
  const cameras = project.canvas.cameras.filter(c => remaining.some(p => p.id === c.pageId))
  return <div className="glx-rail-pop glx-rail-removal" role="dialog" aria-label="删除影响">
    <div><strong>删除 {removed.map(p => p.title).join('、')}</strong><button onClick={close} aria-label="取消删除"><X size={14} /></button></div>
    {entry && <label>新的入口页<select aria-label="新的入口页" value={entry} onChange={e => setEntry(e.target.value)}>{options()}</select></label>}
    {incoming.map((link, index) => <label key={index}>
      <span>{link.label} → {removed.find(p => p.id === link.target)?.title}</span>
      <select aria-label={'处理来链 ' + (index + 1)} defaultValue="" onChange={e => {
        const changed = choices.slice()
        const camera = cameras.find(c => c.id === e.target.selectedOptions[0]?.dataset.camera)
        changed[index] = camera ? { pageId: camera.pageId, cameraId: camera.id } : e.target.value
        setChoices(changed)
      }}>
        <option value="" disabled={!!link.view}>{link.view ? '请选择新目标' : link.click?.emphasis ? '解除跳转，保留强调' : '解除'}</option>
        {options(link.view?.group)}
        {(link.click || link.outlet || link.gesture) && !!cameras.length && <optgroup label="改接到镜头">
          {cameras.map(c => <option key={c.id} value={'camera:' + c.id} data-camera={c.id}>
            {remaining.find(p => p.id === c.pageId)?.title} · {c.name}
          </option>)}
        </optgroup>}
      </select>
    </label>)}
    {!!removedCameras.length && <p>同时删除镜头　{removedCameras.map(c => c.name).join('、')}</p>}
    {!!shared.size && <p>保留仍被使用的原件　{[...shared].join('、')}</p>}
    {!!unchecked.size && <p>以下程序的动态跳转未验证，保留原逻辑　{[...unchecked].join('、')}</p>}
    <div><button onClick={close}>取消</button><button className="glx-rail-danger" disabled={incoming.some((link, i) => link.view && !choices[i])} onClick={() => run(() => {
      const { operations, changes } = removePages(project, impact, choices, entry)
      return changes.length ? onEdit(operations, changes) : onEdit(operations)
    }, next?.id)}>确认删除</button></div>
  </div>
}

/** Reading anchors, nested menu choices and line cues stay with the page.
 * Top-level views use only the normal cards and page operations. */
export function PageContents({ source, program, page, readOnly, onEdit, run, onInnerPage, rail }:
  Pick<Actions, 'page' | 'readOnly' | 'onEdit' | 'run' | 'onInnerPage'> &
  { source: string; program?: ProgramRoutes; rail: RefObject<HTMLElement | null> }) {
  const [open, show] = useState(false)
  const thumbnails = useMemo(() => open && !page.view && program?.previewFunction ? stepThumbnails(source, program) : [],
    [open, page.view, source, program])
  const [outline, setOutline] = useState<{ source: string; items: HtmlPanel[] }>()
  const live = !!onInnerPage && !program?.previewFunction && /<script\b/i.test(source)
  const headings = useMemo(() => !program && !page.view && onInnerPage ? readingHeadings(source) : [],
    [source, page.view, program, !!onInnerPage])
  useEffect(() => {
    const root = rail.current?.closest<HTMLElement>('.glx-workspace')
    if (live && !readOnly && root && !headings[0]?.reveal)
      return observeInnerOutline(root, source, items => setOutline({ source, items }))
  }, [live, readOnly, rail, source, headings])
  if (readOnly || !onInnerPage) return null
  const panels = outline?.source === source ? outline.items : []
  const nested = page.view?.kind === 'menu' && panels.some(p => p.owner)
  const anchors = panels.map((item, index) => ({ item, index })).filter(({ item }) =>
    !page.view || item.kind === 'segment' || item.kind === 'heading' || nested)
  const steps = !page.view && program?.previewFunction ? program.pages : []
  if (!anchors.length && !steps.length && !headings.length) return null
  const label = nested ? '本页分组' : '本页内容'
  return <>
    <button type="button" aria-expanded={open} title={label} aria-label={label} onClick={() => show(!open)}><List size={15}/></button>
    {open && <div className="glx-rail-pop glx-page-contents" role="dialog" aria-label={label}
      onKeyDown={e => { if (e.key === 'Escape') { show(false); e.stopPropagation() } }}>
      <div><strong>{label}</strong><button aria-label="关闭本页内容" onClick={() => show(false)}><X size={14}/></button></div>
      {nested ? <HtmlPageStrip nested source={source} items={panels} onLocate={index => onInnerPage({ index, panel: panels[index] })}
        onChange={async after => run(() => onEdit([], [{ path: page.path, before: source, after }]))} />
        : <nav aria-label={panels[0]?.kind === 'menu' ? '网页入口' : panels[0]?.kind === 'tab' ? '网页页签' : '本页内容'}>
          {anchors.map(({ item, index }) => <button className="glx-rail-anchor" key={index} disabled={item.disabled}
            title={pageActionTitle(item)} aria-current={item.active ? 'page' : undefined}
            onClick={() => onInnerPage({ index, panel: item })}>{item.title}</button>)}
          {steps.map((item, index) => <div key={item.id}>
            <button className="glx-rail-anchor" title={'按原程序翻页 · ' + item.title}
              onClick={() => onInnerPage({ index })}>{item.title}</button>
            {thumbnails[index] && <button type="button" aria-label={'用作缩略图 · ' + item.title}
              onClick={() => run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: { thumbnail: thumbnails[index] } }]))}>用作缩略图</button>}
          </div>)}
          {headings.map((h, index) => <button className="glx-rail-anchor" key={index} title={(h.reveal ? '按原程序翻页 · ' : '滚动至 · ') + h.heading.title}
            onClick={() => onInnerPage(h)}>定位 · {h.heading.title}</button>)}
        </nav>}
    </div>}
  </>
}

export function PageDetails({ page, project, readOnly, onLocate, onCamera, onState, close, run, onEdit, settings, ids, reveal, restrictions,
  rename, remove, entry, duplicate, setEntry }: Actions & {
    settings: ReactNode
    reveal(): void
    rename(): void; remove(): void; entry: boolean; duplicate(): void; setEntry(): void
  }) {
  const source = project.files[page.path]
  const [template, setTemplate] = useState(false)
  const blocks = blocksForPage(project, page.id)
  function locate(action: () => void) { reveal(); action() }
  const uses = useMemo(() => sourceUsages(project, page.path), [project, page.path])
  const shared = useMemo(() => !page.view && ids.length === 1 && typeof source === 'string'
    ? sharedPageImport(page, source) : undefined, [page, source, ids.length])
  function expand() {
    if (!shared) return
    const start = project.deck.pages.indexOf(page)
    const operations: Parameters<RailEdit>[0] = shared.map((item, i) => i
      ? { op: 'page.add', index: start + i, page: item }
      : { op: 'page.update', pageId: page.id, patch: { title: item.title, view: item.view } })
    run(() => onEdit(operations), page.id)
  }
  const parts = useMemo(() => !page.view && ids.length === 1 && uses.length === 1 && typeof source === 'string' && /\.html?$/i.test(page.path)
    ? independentPages(page.path, source, [...Object.keys(project.files), ...project.manifest.media ?? []],
      name => typeof project.files[name] === 'string' ? project.files[name] : undefined, true)
    : undefined, [source, project, page, ids.length, uses.length])
  function separate() {
    if (!parts || typeof source !== 'string') return
    const { width, height, chapter, chapterPath } = page
    const start = project.deck.pages.indexOf(page)
    const operations: Parameters<RailEdit>[0] = parts.map((part, i) => {
      const title = id.safeParse(part.title).data ?? '第 ' + (i + 1) + ' 页'
      if (i === 0) return { op: 'page.update', pageId: page.id, patch: { title },
        ...(project.deck.pages.length === 1 && { navigation: 'linear' as const }) }
      return { op: 'page.add', index: start + i, page: {
        id: crypto.randomUUID(), title, width, height, chapter, chapterPath, path: part.path,
      } }
    })
    run(() => onEdit(operations, parts.map(({ path, html }, i) =>
      i ? { path, after: html } : { path, before: source, after: html })), page.id)
  }
  if (template && ids.length === 1) return <GlxPageTemplate key={page.id} {...{ page, project, readOnly, onEdit, run }} copyIssue={restrictions.copy}
    onBack={() => setTemplate(false)} />
  return <div className="glx-rail-pop glx-rail-details" role="dialog" aria-label="页面选项">
    <div><strong>{ids.length > 1 ? '已选 ' + ids.length + ' 页'
      : '第 ' + (project.deck.pages.findIndex(item => item.id === page.id) + 1) + ' 页 · ' + page.title}</strong>
      <button onClick={close} aria-label="关闭页面选项"><X size={14} /></button></div>
    <div>
      {ids.length === 1 && <button disabled={readOnly} onClick={rename}><Pencil size={13} />改名</button>}
      <button disabled={readOnly || !!restrictions.copy} title={restrictions.copy} onClick={duplicate}><Copy size={13} />复制</button>
      {ids.length === 1 && <button disabled={readOnly} onClick={() => setTemplate(true)}>套用模板</button>}
      {ids.length === 1 && <button disabled={readOnly || entry} onClick={setEntry}>{entry ? '当前入口' : '设为入口页'}</button>}
      <button disabled={readOnly || !!restrictions.remove || project.deck.pages.length === ids.length} title={restrictions.remove} onClick={remove}><Trash2 size={13} />删除</button>
    </div>
    {settings}
    {ids.length === 1 && <>
    <p>{page.path}{uses.length > 1 && ' · 原件共用 ' + uses.length + ' 处'}</p>
    {shared && <button className="glx-rail-anchor" disabled={readOnly} onClick={expand}
      title="保留一份网页和运行状态，每个画面可单独选择和编排。现有图层留在第一页。">展开为 {shared.length} 个页面</button>}
    {parts && <button className="glx-rail-anchor" disabled={readOnly} onClick={separate}
      title="按原有分节拆出独立网页，沿用原资源。其他放置留在首页，可一次撤销。">
      按分节拆为 {parts.length} 页{project.deck.pages.length === 1 ? '，启用读者翻页' : ''}</button>}
    {onLocate && blocks.map(b => <button className="glx-rail-anchor" key={b.id} onClick={() => locate(() => onLocate(page.id, b.id))}>
      定位 · {b.name || b.path}{b.shared ? ' · 共享' : ''}</button>)}
    {onCamera && project.canvas.cameras.filter(c => c.pageId === page.id).map(c =>
      <button className="glx-rail-anchor" key={c.id} onClick={() => locate(() => onCamera(c.id))}>镜头 · {c.name}</button>)}
    {onState && project.canvas.states.filter(s => s.pageId === page.id).map(s =>
      <button className="glx-rail-anchor" key={s.id} onClick={() => locate(() => onState(s.id))}>已有步骤 · {s.name}</button>)}
    </>}
  </div>
}
