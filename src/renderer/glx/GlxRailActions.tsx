import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Copy, GripVertical, Pencil, Trash2, X } from 'lucide-react'
import { blocksForPage, id, type ProjectData } from '../../core/v2/guolingProject'
import { independentPages } from '../../core/v2/independentPages'
import { sourceUsages } from '../../core/v2/glxSourceUsage'
import { applyProgramRouteEdit, applyProgramRouteEdits, type ProgramRoutes, type ProgramRouteEdit } from '../../shared/html/programRoutes'
import { removalImpact, removePages, type Page, type RailEdit, type Redirect } from './glxPageOperations'
import { GlxPageTemplate } from './GlxPageTemplate'
import { stepThumbnails, type Thumbnail } from './glxRepresentative'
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
  readOnly?: boolean
}

export function DeletePages({ project, impact, onEdit, close, run }: Actions & {
  impact: ReturnType<typeof removalImpact>
}) {
  const { remaining, removed, incoming, shared, unchecked, removedCameras, next, newEntry } = impact
  const [choices, setChoices] = useState<Redirect[]>([])
  const [entry, setEntry] = useState(newEntry)
  const options = remaining.map(p => <option key={p.id} value={p.id}>{project.deck.pages.indexOf(p) + 1} · {p.title}</option>)
  const cameras = project.canvas.cameras.filter(c => remaining.some(p => p.id === c.pageId))
  return <div className="glx-rail-pop glx-rail-removal" role="dialog" aria-label="删除影响">
    <div><strong>删除 {removed.map(p => p.title).join('、')}</strong><button onClick={close} aria-label="取消删除"><X size={14} /></button></div>
    {entry && <label>新的入口页<select aria-label="新的入口页" value={entry} onChange={e => setEntry(e.target.value)}>{options}</select></label>}
    {incoming.map((link, index) => <label key={index}>
      <span>{link.label} → {removed.find(p => p.id === link.target)?.title}</span>
      <select aria-label={'处理来链 ' + (index + 1)} defaultValue="" onChange={e => {
        const changed = choices.slice()
        const camera = cameras.find(c => c.id === e.target.selectedOptions[0]?.dataset.camera)
        changed[index] = camera ? { pageId: camera.pageId, cameraId: camera.id } : e.target.value
        setChoices(changed)
      }}>
        <option value="">{link.click?.emphasis ? '解除跳转，保留强调' : '解除'}</option>
        {options}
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
    <div><button onClick={close}>取消</button><button className="glx-rail-danger" onClick={() => run(() => {
      const { operations, changes } = removePages(project, impact, choices, entry)
      return changes.length ? onEdit(operations, changes) : onEdit(operations)
    }, next?.id)}>确认删除</button></div>
  </div>
}

function InnerStrip({ label, children }: { label: string; children: ReactNode }) {
  return <nav className="glx-inner-strip" aria-label={label}>
    <strong>{label}</strong>
    <div onWheel={e => { if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY }}>{children}</div>
  </nav>
}

export function ProgramPages({ source, program, path, readOnly, onEdit, run, copies, onInnerPage, strip, rail, onThumbnail }:
  Pick<Actions, 'readOnly' | 'onEdit' | 'run' | 'onInnerPage'> &
  { source: string; program: ProgramRoutes | undefined; path: string; copies: number; strip?: boolean; rail?: RefObject<HTMLElement | null>
    onThumbnail?(target: Thumbnail): void }) {
  const thumbnails = useMemo(() => program && onThumbnail ? stepThumbnails(source, program) : [], [program, source, !!onThumbnail])
  const showHeadings = !program && !!onInnerPage
  const headings = useMemo(() => showHeadings ? readingHeadings(source) : [], [showHeadings, source])
  // Removing the strip while a local edit is being acknowledged changes
  // canvas zoom under the pointer. Keep this page's last outline visible,
  // but only let the current frame's confirmed entries navigate.
  const live = !!rail && !!onInnerPage && !program?.previewFunction && !headings[0]?.reveal
  const version = useMemo(() => live && /<script\b/i.test(source) ? {} : undefined, [live, source, readOnly])
  const [outline, setOutline] = useState<{ path: string; version: object; items: HtmlPanel[] }>()
  const panels = version && outline?.path === path ? outline.items : []
  const pending = readOnly || version !== outline?.version
  useEffect(() => {
    const root = rail?.current?.closest<HTMLElement>('.glx-workspace')
    if (version && root && !readOnly)
      return observeInnerOutline(root, source, items => setOutline({ path, version, items }))
  }, [version, path, rail, source, readOnly])
  const [toRemove, setRemove] = useState('')
  const [redirect, setRedirect] = useState<Record<string, string>>({})
  const from = useRef<string | undefined>(undefined)
  const menu = panels[0]?.kind === 'menu'
  const slides = panels[0]?.kind === 'slide'
  if (live && (menu || panels.length > 1) && (!program || strip && (menu || slides || panels[0].kind === 'tab'))) {
    if (!strip) return <details className="glx-rail-program">
      <summary>网页内页与区域 · {panels.length}</summary>
      {panels.map((panel, index) => <button key={index} className="glx-rail-anchor" type="button" disabled={pending || panel.disabled}
        onClick={() => onInnerPage?.({ index, panel })}>定位 · {panel.title}</button>)}
    </details>
    return <InnerStrip label={menu ? '网页入口' : slides ? '编辑内页' : panels[0].kind === 'tab' ? '网页页签' : '网页标题'}>
      {panels.map((panel, index) => <button key={index} type="button" disabled={pending || panel.disabled} aria-current={panel.active ? 'page' : undefined}
        title={(panel.disabled ? '请先在试用中满足原网页条件，暂停后再定位 · ' :
          panel.kind === 'slide' ? '仅切换编辑视图，试用时恢复原页 · ' :
          panel.kind === 'menu' ? '点击原网页入口 · ' : panel.kind === 'tab' ? '打开原页签 · ' : '滚动至 · ') + panel.title}
        onClick={() => onInnerPage?.({ index, panel })}>
        <span className="glx-rail-text">{panel.kind === 'segment' && '段落 · '}{panel.title}</span>
      </button>)}
    </InnerStrip>
  }
  if (!program && !strip && headings.length) return <details className="glx-rail-program">
    <summary>{headings[0].reveal ? '演示内页' : '标题与区域'} · {headings.length}</summary>
    {headings.map((target, i) => <button key={i} className="glx-rail-anchor" type="button" disabled={readOnly}
      onClick={() => onInnerPage?.(target)}>定位 · {target.heading.title}</button>)}
  </details>
  if (!program || program.pages.length < 2) return headings.length < 2 ? null :
    <InnerStrip label={headings[0].reveal ? '演示内页' : '网页标题'}>{headings.map((target, i) =>
      <button key={i} type="button" disabled={readOnly} title={(target.reveal ? '按原程序翻页 · ' : '滚动至 · ') + target.heading.title}
        onClick={() => onInnerPage?.(target)}><span className="glx-rail-text">
          {target.reveal && (target.index + 1) + ' · '}{target.heading.title}
        </span></button>)}</InnerStrip>
  const ids = program.pages.map(p => p.id)
  const incoming = program.fixed.filter(f => f.target === toRemove && f.pageId !== toRemove)
  function submit(edit: ProgramRouteEdit) {
    run(async () => {
      // Reconnect known call sites before removing the record, then persist
      // the final source once. Numeric targets move with the remaining pages.
      const fixed = edit.kind === 'delete' && incoming.length
        ? applyProgramRouteEdits(source, incoming.map(f => ({ kind: 'fixed', key: f.key, target: redirect[f.key] }))) : source
      const after = fixed && applyProgramRouteEdit(fixed, edit, 'html')
      if (!after) throw new Error('内页来源已改变，请核对当前稿的页序。')
      await onEdit([], [{ path, before: source, after }])
      setRemove('')
    })
  }
  function move(id: string, to: number) {
    const i = ids.indexOf(id)
    if (i < 0 || to === i || to < 0 || to >= ids.length) return
    const order = ids.slice()
    order.splice(i, 1)
    order.splice(to, 0, id)
    submit({ kind: 'order', ids: order })
  }
  const canLocate = !!program.previewFunction && !!onInnerPage
  const canResize = !readOnly && !program.orderIssue && !program.structureIssue
  const rows = program.pages.map((p, i) => <div key={p.id} draggable={!readOnly && !program.orderIssue}
      onDragStart={e => { from.current = p.id; e.dataTransfer.setData('application/x-guoling-inner-page', p.id) }}
      onDragEnd={() => { from.current = undefined }}
      onDragOver={e => {
        if (!from.current) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const after = strip ? e.clientX > rect.left + rect.width / 2 : e.clientY > rect.top + rect.height / 2
        e.currentTarget.dataset.drop = after ? 'after' : 'before'
      }}
      onDragLeave={e => { delete e.currentTarget.dataset.drop }}
      onDrop={e => {
        if (!from.current) return
        e.preventDefault(); e.stopPropagation()
        delete e.currentTarget.dataset.drop
        const rect = e.currentTarget.getBoundingClientRect()
        const after = strip ? e.clientX > rect.left + rect.width / 2 : e.clientY > rect.top + rect.height / 2
        move(from.current, i + Number(after) - Number(ids.indexOf(from.current) < i))
      }}>
      {strip ? <>
        <button type="button" title={canLocate ? '按原程序翻页 · ' + p.title : '原程序未提供可直接定位的翻页函数'}
          disabled={readOnly || !canLocate} onClick={() => onInnerPage?.({ index: i })}>
          <span className="glx-rail-text">{i + 1} · {p.title}</span>
        </button>
        <button type="button" title={program.orderIssue || '前移内页 · ' + p.title} aria-label={'将第 ' + (i + 1) + ' 页前移'}
          disabled={readOnly || !i || !!program.orderIssue} onClick={() => move(p.id, i - 1)}><ArrowLeft size={13} /></button>
        <button type="button" title={program.orderIssue || '后移内页 · ' + p.title} aria-label={'将第 ' + (i + 1) + ' 页后移'}
          disabled={readOnly || i === ids.length - 1 || !!program.orderIssue} onClick={() => move(p.id, i + 1)}><ArrowRight size={13} /></button>
      </> : <>
      <GripVertical size={13} /><span>{canLocate ? <button className="glx-rail-anchor" type="button"
        aria-label={'定位内页 · ' + p.title} disabled={readOnly} onClick={() => onInnerPage?.({ index: i })}>
        {i + 1} · {p.title}</button> : <>{i + 1} · {p.title}</>}</span>
      <button title="上移内页" disabled={readOnly || !i || !!program.orderIssue} onClick={() => move(p.id, i - 1)}><ArrowUp size={13} /></button>
      <button title="下移内页" disabled={readOnly || i === ids.length - 1 || !!program.orderIssue} onClick={() => move(p.id, i + 1)}><ArrowDown size={13} /></button>
      <button title="复制内页" disabled={!canResize || !p.copyId} onClick={() => submit({ kind: 'duplicate', id: p.id })}><Copy size={13} /></button>
      {onThumbnail && thumbnails[i] && <button type="button" disabled={readOnly}
        aria-label={'用作缩略图 · ' + p.title} onClick={() => onThumbnail(thumbnails[i]!)}>缩略图</button>}
      <button title={p.deleteIssue || '删除内页'} disabled={!canResize || !p.copyId || !!p.deleteIssue}
        onClick={() => { setRedirect({}); setRemove(toRemove === p.id ? '' : p.id) }}><Trash2 size={13} /></button>
      {toRemove === p.id && <>
        {incoming.map((f, n) => <label key={f.key}>{f.label}
        <select aria-label={'内页来链 ' + (n + 1)} value={redirect[f.key] ?? ''}
          onChange={e => setRedirect({ ...redirect, [f.key]: e.target.value })}>
          <option disabled value="">改接至…</option>
          {program.pages.filter(q => q.id !== p.id).map(q => <option value={q.id} key={q.id}>{q.title}</option>)}
        </select>
        </label>)}
        <button disabled={readOnly || incoming.some(f => !redirect[f.key])} onClick={() => submit({ kind: 'delete', id: p.id })}>确认删除内页</button>
      </>}
      </>}
    </div>)
  const usage = copies > 1 ? ' · 原件共用 ' + copies + ' 处' : ''
  if (strip) return <InnerStrip label={'内页 ' + ids.length + usage}>{rows}</InnerStrip>
  return <details className="glx-rail-program">
    <summary>程序内页 · {ids.length} 页{usage}</summary>
    {(program.orderIssue || program.structureIssue) && <p>{program.orderIssue || program.structureIssue}</p>}
    {rows}
  </details>
}

export function PageDetails({ page, program, project, readOnly, onLocate, onCamera, onState, onInnerPage, rail, close, run, onEdit, settings, ids, reveal,
  rename, remove, entry, duplicate, setEntry }: Actions & {
    program: ProgramRoutes | undefined
    settings: ReactNode
    rail?: RefObject<HTMLElement | null>
    reveal(): void
    rename(): void; remove(): void; entry: boolean; duplicate(): void; setEntry(): void
  }) {
  const source = project.files[page.path]
  const [template, setTemplate] = useState(false)
  const blocks = blocksForPage(project, page.id)
  function locate(action: () => void) { reveal(); action() }
  const uses = useMemo(() => sourceUsages(project, page.path), [project, page.path])
  const parts = useMemo(() => ids.length === 1 && uses.length === 1 && typeof source === 'string' && /\.html?$/i.test(page.path)
    ? independentPages(page.path, source, [...Object.keys(project.files), ...project.manifest.media ?? []],
      name => typeof project.files[name] === 'string' ? project.files[name] : undefined, true)
    : undefined, [source, project, page.path, ids.length, uses.length])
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
  if (template && ids.length === 1) return <GlxPageTemplate key={page.id} {...{ page, project, readOnly, onEdit, run }}
    onBack={() => setTemplate(false)} />
  return <div className="glx-rail-pop glx-rail-details" role="dialog" aria-label="页面选项">
    <div><strong>{ids.length > 1 ? '已选 ' + ids.length + ' 页' : page.title}</strong><button onClick={close} aria-label="关闭页面选项"><X size={14} /></button></div>
    <div>
      {ids.length === 1 && <button disabled={readOnly} onClick={rename}><Pencil size={13} />改名</button>}
      <button disabled={readOnly} onClick={duplicate}><Copy size={13} />复制</button>
      {ids.length === 1 && <button disabled={readOnly} onClick={() => setTemplate(true)}>套用模板</button>}
      {ids.length === 1 && <button disabled={readOnly || entry} onClick={setEntry}>{entry ? '当前入口' : '设为入口页'}</button>}
      <button disabled={readOnly || project.deck.pages.length === ids.length} onClick={remove}><Trash2 size={13} />删除</button>
    </div>
    {settings}
    {ids.length === 1 && <>
    <p>{page.path}{uses.length > 1 && ' · 原件共用 ' + uses.length + ' 处'}</p>
    {parts && <button className="glx-rail-anchor" disabled={readOnly} onClick={separate}
      title="按原有分节拆出独立网页，沿用原资源。其他放置留在首页，可一次撤销。">
      按分节拆为 {parts.length} 页{project.deck.pages.length === 1 ? '，启用读者翻页' : ''}</button>}
    {onLocate && blocks.map(b => <button className="glx-rail-anchor" key={b.id} onClick={() => locate(() => onLocate(page.id, b.id))}>
      定位 · {b.name || b.path}{b.shared ? ' · 共享' : ''}</button>)}
    {onCamera && project.canvas.cameras.filter(c => c.pageId === page.id).map(c =>
      <button className="glx-rail-anchor" key={c.id} onClick={() => locate(() => onCamera(c.id))}>镜头 · {c.name}</button>)}
    {onState && project.canvas.states.filter(s => s.pageId === page.id).map(s =>
      <button className="glx-rail-anchor" key={s.id} onClick={() => locate(() => onState(s.id))}>已有步骤 · {s.name}</button>)}
    {typeof source === 'string' && /\.html?$/i.test(page.path) &&
      <ProgramPages source={source} program={program} path={page.path} readOnly={readOnly} onEdit={onEdit} run={run} copies={uses.length} rail={rail}
        onThumbnail={thumbnail => run(() => onEdit([{ op: 'page.update', pageId: page.id, patch: { thumbnail } }]))}
        onInnerPage={onInnerPage && (target => locate(() => onInnerPage(target)))} />}
    </>}
  </div>
}
