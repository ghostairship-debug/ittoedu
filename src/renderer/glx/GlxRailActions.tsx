import { useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Copy, GripVertical, Pencil, Trash2, X } from 'lucide-react'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { applyProgramRouteEdit, applyProgramRouteEdits, inspectProgramRoutes, type ProgramRouteEdit } from '../../shared/html/programRoutes'
import { removalImpact, removePages, type Page, type RailEdit, type Redirect } from './glxPageOperations'

export interface PageLocator {
  onLocate?(pageId: string, blockId: string): void
  onCamera?(id: string): void
  onState?(id: string): void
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

function ProgramPages({ source, path, readOnly, onEdit, run, copies }: Pick<Actions, 'readOnly' | 'onEdit' | 'run'> &
  { source: string; path: string; copies: number }) {
  const program = useMemo(() => inspectProgramRoutes(source), [source])
  const [toRemove, setRemove] = useState('')
  const [redirect, setRedirect] = useState<Record<string, string>>({})
  const from = useRef<string | undefined>(undefined)
  if (!program || program.pages.length < 2) return null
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
    if (i < 0 || to === i) return
    const order = ids.slice()
    order.splice(i, 1)
    order.splice(to, 0, id)
    submit({ kind: 'order', ids: order })
  }
  return <details className="glx-rail-program">
    <summary>程序内页 · {ids.length} 页{copies > 1 ? ' · 原件共用 ' + copies + ' 处' : ''}</summary>
    {(program.orderIssue || program.structureIssue) && <p>{program.orderIssue || program.structureIssue}</p>}
    {program.pages.map((p, i) => <div key={p.id} draggable={!readOnly && !program.orderIssue}
      onDragStart={e => { from.current = p.id; e.dataTransfer.setData('application/x-guoling-inner-page', p.id) }}
      onDragEnd={() => { from.current = undefined }}
      onDragOver={e => {
        if (!from.current) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        e.currentTarget.dataset.drop = e.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
      }}
      onDragLeave={e => { delete e.currentTarget.dataset.drop }}
      onDrop={e => {
        if (!from.current) return
        e.preventDefault(); e.stopPropagation()
        delete e.currentTarget.dataset.drop
        const rect = e.currentTarget.getBoundingClientRect()
        move(from.current, i + Number(e.clientY > rect.top + rect.height / 2) - Number(ids.indexOf(from.current) < i))
      }}>
      <GripVertical size={13} /><span>{i + 1} · {p.title}</span>
      <button title="上移内页" disabled={readOnly || !i || !!program.orderIssue} onClick={() => move(p.id, i - 1)}><ArrowUp size={13} /></button>
      <button title="下移内页" disabled={readOnly || i === ids.length - 1 || !!program.orderIssue} onClick={() => move(p.id, i + 1)}><ArrowDown size={13} /></button>
      <button title="复制内页" disabled={readOnly || !!program.structureIssue || !p.copyId} onClick={() => submit({ kind: 'duplicate', id: p.id })}><Copy size={13} /></button>
      <button title={p.deleteIssue || '删除内页'} disabled={readOnly || !!program.structureIssue || !!p.deleteIssue}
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
    </div>)}
  </details>
}

export function PageDetails({ page, project, readOnly, onLocate, onCamera, onState, close, run, onEdit, settings, ids, reveal,
  rename, remove, entry, duplicate, setEntry }: Actions & {
    settings: ReactNode
    reveal(): void
    rename(): void; remove(): void; entry: boolean; duplicate(): void; setEntry(): void
  }) {
  const source = project.files[page.path]
  const blocks = blocksForPage(project, page.id)
  function locate(action: () => void) { reveal(); action() }
  const uses = [...project.deck.pages, ...project.canvas.blocks].filter(item => item.path === page.path)
  return <div className="glx-rail-pop glx-rail-details" role="dialog" aria-label="页面选项">
    <div><strong>{ids.length > 1 ? '已选 ' + ids.length + ' 页' : page.title}</strong><button onClick={close} aria-label="关闭页面选项"><X size={14} /></button></div>
    <div>
      {ids.length === 1 && <button disabled={readOnly} onClick={rename}><Pencil size={13} />改名</button>}
      <button disabled={readOnly} onClick={duplicate}><Copy size={13} />复制</button>
      {ids.length === 1 && <button disabled={readOnly || entry} onClick={setEntry}>{entry ? '当前入口' : '设为入口页'}</button>}
      <button disabled={readOnly || project.deck.pages.length === ids.length} onClick={remove}><Trash2 size={13} />删除</button>
    </div>
    {settings}
    {ids.length === 1 && <>
    <p>{page.path}{uses.length > 1 && ' · 原件共用 ' + uses.length + ' 处'}</p>
    {onLocate && blocks.map(b => <button className="glx-rail-anchor" key={b.id} onClick={() => locate(() => onLocate(page.id, b.id))}>
      定位 · {b.name || b.path}{b.shared ? ' · 共享' : ''}</button>)}
    {onCamera && project.canvas.cameras.filter(c => c.pageId === page.id).map(c =>
      <button className="glx-rail-anchor" key={c.id} onClick={() => locate(() => onCamera(c.id))}>镜头 · {c.name}</button>)}
    {onState && project.canvas.states.filter(s => s.pageId === page.id).map(s =>
      <button className="glx-rail-anchor" key={s.id} onClick={() => locate(() => onState(s.id))}>已有步骤 · {s.name}</button>)}
    {typeof source === 'string' && /\.html?$/i.test(page.path) &&
      <ProgramPages source={source} path={page.path} readOnly={readOnly} onEdit={onEdit} run={run} copies={uses.length} />}
    </>}
  </div>
}
