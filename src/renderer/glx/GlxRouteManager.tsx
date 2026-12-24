import { forwardRef, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, Copy, ListPlus, MapPin, Pencil, Play, Plus, Route, Trash2 } from 'lucide-react'
import { blockVisibleForReader, cameraRoute, type ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { insertStop, moveStop, retargetStop, revealCandidates, routeEdit, updateStop, type CameraRoute } from './glxRouteEdit'
import { useGlxInspectorDrafts, type GlxInspectorHandle, type InspectorForms } from './useGlxInspectorDrafts'
import './GlxRouteManager.css'

export type GlxRouteProps = {
  routeId?: string
  onRoute?(id?: string): void
  stopIndex?: number
  onStop?(index: number): void
  onLocateCamera?(id: string): void
  onPresentRoute?(id: string, index: number): void
}
type Props = GlxRouteProps & {
  project: ProjectData
  pageId?: string
  cameraId?: string
  forms?: InspectorForms
  readOnly?: boolean
  onEdit(operations: ProjectEditInput['operations']): Promise<void>
  onError(message: string): void
  onDirtyChange?(dirty: boolean): void
}
type Editing = { item: CameraRoute; index?: number; create?: boolean }

// The graph and inspector use the same controls. In the inspector the fields
// participate in its existing save and close transaction.
export const GlxRouteManager = forwardRef<GlxInspectorHandle, Props>(function GlxRouteManager(props, ref) {
  if (props.forms) return <RoutePanel {...props} forms={props.forms} />
  return <Standalone {...props} ref={ref} />
})

const Standalone = forwardRef<GlxInspectorHandle, Props>(function Standalone(props, ref) {
  const forms = useGlxInspectorDrafts(props, ref, () => {})
  return <fieldset className="glx-route-solo" disabled={forms.busy} onBlur={e => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
    if (forms.drafts.size) void forms.send('leave')
  }}><RoutePanel {...props} forms={forms} /></fieldset>
})

function RoutePanel({ project, pageId, cameraId, readOnly, forms, routeId, onRoute, stopIndex, onStop, onLocateCamera, onPresentRoute }: Props & { forms: InspectorForms }) {
  const { cameras, routes = [] } = project.canvas
  const [local, choose] = useState<string>()
  const [cursor, visit] = useState(0)
  const [editing, edit] = useState<Editing>()
  const [removing, confirm] = useState(false)
  const [picked, pick] = useState('')
  const [drop, hint] = useState<number>()
  const active = onRoute ? routeId : local
  const route = cameraRoute(project, active)
  const initial = cameraRoute(project)
  const stops = route?.stops ?? []
  const index = Math.min(Math.max(0, stopIndex ?? cursor), stops.length - 1)
  const selected = stops[index]
  const pageNames = new Map(project.deck.pages.map(p => [p.id, p.title]))
  const available = new Map(cameras.map(c => [c.id, c]))
  const placements = new Map(project.canvas.blocks.map(b=>[b.id,b]))
  const firstState = new Map(project.canvas.states.filter(s=>s.initial).map(s=>[s.pageId,s]))
  const current = cameras.find(c => c.id === cameraId) ?? cameras.find(c => c.pageId === pageId) ?? cameras[0]
  const addId = available.has(picked) ? picked : current?.id
  const key = 'route'
  const editingStop = editing?.index !== undefined ? editing.item.stops[editing.index] : undefined
  const draft = forms.drafts.get(key)?.data
  const reveals = draft ? draft.getAll('reveal').map(String) : editingStop?.revealBlockIds ?? []
  const candidates = editingStop ? revealCandidates(project, String(draft?.get('cameraId') ?? editingStop.cameraId)) : []
  const objectName = (id: string) => {
    const i = candidates.findIndex(c => c.id === id)
    return i < 0 ? '原对象已移除' : (i + 1) + ' · ' + (candidates[i].name || candidates[i].path)
  }
  const visitStop = (i: number) => { visit(i); onStop?.(i) }
  function select(id?: string) {
    choose(id)
    onRoute?.(id)
    visitStop(0)
    confirm(false)
  }
  function add(copy?: CameraRoute) {
    let i = routes.length + 1
    while (routes.some(r => r.name === '路线 ' + i)) i++
    const item = { id: crypto.randomUUID(), name: copy ? copy.name + ' 副本' : '路线 ' + i, stops: copy?.stops ?? [] }
    edit({ item, create: true })
  }
  function cancel() {
    forms.discard(key)
    edit(undefined)
  }
  function capture(form: HTMLFormElement, order = reveals) {
    if (!editing) return
    const { item, index, create } = editing
    const fields = new FormData(form)
    if (editingStop) {
      const retargeted = retargetStop(project, { ...editingStop, revealBlockIds: order }, String(fields.get('cameraId')))
      retargeted.revealBlockIds?.forEach(id => fields.append('reveal', id))
    }
    forms.put({
      key, pageId: pageId ?? project.deck.pages[0].id, label: index === undefined ? '讲解路线' : '停靠标注', data: fields,
      prepare(data, latest) {
        const saved = cameraRoute(latest, item.id)
        if (!create && JSON.stringify(saved) !== JSON.stringify(item)) throw new Error('路线已变更，请核对后重试')
        if (index !== undefined) {
          const cameraId = String(data.get('cameraId') ?? '')
          const label = String(data.get('label')).trim()
          if (!latest.canvas.cameras.some(c => c.id === cameraId)) throw new Error('请选择仍可用的镜头')
          const revealBlockIds = data.getAll('reveal').map(String)
          return updateStop(item, index, { cameraId, ...(label && { label }), ...(revealBlockIds.length && { revealBlockIds }) })
        }
        const name = String(data.get('name')).trim()
        if (!name) throw new Error('请输入路线名称')
        const useAll = create && data.has('useAll')
        const stops = useAll ? project.deck.pages.flatMap(p => cameras.filter(c => c.pageId === p.id).map(c => ({ cameraId: c.id }))) : item.stops
        return routeEdit({ ...item, name, initial: data.has('initial'), stops })
      },
      onSaved() {
        edit(undefined)
        if (create) select(item.id)
      },
    })
  }
  function move(from: number, to: number) {
    if (!route || editing || readOnly) return
    void forms.commit(moveStop(route, from, to), () => visitStop(to))
  }
  function boundary(event: DragEvent, i: number) {
    const box = event.currentTarget.getBoundingClientRect()
    return i + Number(event.clientY > box.top + box.height / 2)
  }
  function present(i: number) {
    if (route && stops[i]) onPresentRoute?.(route.id, i)
  }
  const choices = cameras.map(c => <option key={c.id} value={c.id}>{pageNames.get(c.pageId)} · {c.name}</option>)
  const inline = editing?.index !== undefined && editing.item.id === route?.id && !!stops[editing.index]
  const editor = editing && <form className="glx-route-form" {...forms.bindForm(key, capture)}
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); cancel() } }}>
      {editingStop ? <>
        <select name="cameraId" aria-label="停靠镜头" defaultValue={String(draft?.get('cameraId') ?? editingStop.cameraId)}>
          {!available.has(editingStop.cameraId) && <option value="">请选择镜头</option>}{choices}
        </select>
        <input name="label" aria-label="停靠标注" placeholder="标注，留空使用镜头名" autoFocus defaultValue={String(draft?.get('label') ?? editingStop.label ?? '')} />
        {(candidates.length > 0 || reveals.length > 0) && <small>讲解时依次展开</small>}
        {reveals.map((id, i) => <div className="glx-route-line" key={id}>
          <span>{objectName(id)}</span>
          <button type="button" disabled={!i} title={'提前展开 ' + (i + 1)} onClick={e => {
            const next = [...reveals]
            next.splice(i - 1, 0, ...next.splice(i, 1))
            capture(e.currentTarget.form!, next)
          }}><ArrowUp size={13} /></button>
          <button type="button" title={'取消展开 ' + (i + 1)} onClick={e => capture(e.currentTarget.form!, reveals.filter(b => b !== id))}>
            <Trash2 size={13} /></button>
        </div>)}
        {candidates.length > reveals.length && <select aria-label="加入逐个展开" value="" onChange={e => {
          e.stopPropagation()
          capture(e.currentTarget.form!, [...reveals, e.currentTarget.value])
        }}>
          <option value="" disabled>选择逐个展开的对象</option>
          {candidates.filter(b => !reveals.includes(b.id)).map(b => <option key={b.id} value={b.id}>{objectName(b.id)}</option>)}
        </select>}
        {draft && reveals.length < (editingStop.revealBlockIds?.length ?? 0) && <small>保存将移除不再展开的对象，画布内容保留。</small>}
      </> : <>
        <input name="name" aria-label="路线名称" autoFocus onFocus={e => e.currentTarget.select()}
          defaultValue={String(draft?.get('name') ?? editing.item.name)} />
        {editing.create && !editing.item.stops.length && !!cameras.length &&
          <label><input type="checkbox" name="useAll" defaultChecked={draft?.has('useAll')} />按页序加入全部镜头</label>}
        <label><input type="checkbox" name="initial" defaultChecked={draft?.has('initial') ?? editing.item.initial} />设为默认路线</label>
      </>}
      <div className="glx-route-line"><button type="button" onClick={cancel}>取消</button>
        <button type="submit">{editingStop ? '保存停靠' : '保存路线'}</button></div>
    </form>
  return <div className="glx-route-panel" role="group" aria-label="讲解路线">
    <div className="glx-route-line"><strong><Route size={14} />讲解路线</strong>
      <button type="button" title="新建路线" disabled={readOnly || !!editing} onClick={() => add()}><Plus size={13} />新建路线</button>
    </div>
    {routes.length > 0 && <select aria-label="本次路线" disabled={!!editing} value={active === undefined ? 'default' : active ? 'route:' + active : ''}
      onChange={e => select(e.currentTarget.value === 'default' ? undefined : e.currentTarget.value.slice(6))}>
      <option value="default">跟随默认 · {initial?.name ?? '按镜头表'}</option>
      {routes.map(r => <option key={r.id} value={'route:' + r.id}>{r.name}{r.initial ? '（默认）' : ''}</option>)}
      <option value="">仅按镜头表</option>
    </select>}
    {!inline && editor}
    {route && <>
      <div className="glx-route-line" inert={!!editing}>
        <small>{route.initial ? '默认' : '本次临时'} · {stops.length} 站</small>
        <button type="button" disabled={readOnly} title="编辑路线" onClick={() => edit({ item: route })}><Pencil size={13} /></button>
        <button type="button" disabled={readOnly} title="复制路线" onClick={() => add(route)}><Copy size={13} /></button>
        <button type="button" disabled={readOnly} title="删除路线" onClick={() => confirm(true)}><Trash2 size={13} /></button>
      </div>
      {removing && !editing && <div className="glx-route-form">
        <small>删除「{route.name}」及其停靠标注，所有镜头仍保留。</small>
        <div className="glx-route-line"><button type="button" onClick={() => confirm(false)}>取消</button>
          <button type="button" disabled={readOnly} onClick={() => forms.commit([{ op: 'route.set', id: route.id, route: null }], () => select())}>确认删除路线</button>
        </div>
      </div>}
      {onPresentRoute && <button type="button" className="glx-route-play" disabled={readOnly || !!editing || !stops.length} onClick={() => present(0)}>
        <Play size={13} />一键讲解</button>}
      <div className="glx-route-stops">
        {stops.map(({ label, cameraId }, i) => {
          const c = available.get(cameraId)
          const target = c?.blockId ? placements.get(c.blockId) : undefined
          const missing = !c || !pageNames.has(c.pageId) || !!c.blockId && !target
          const hidden = target && !blockVisibleForReader(target,firstState.get(c!.pageId))
          const text = missing ? '镜头已失效，请重新指定' : pageNames.get(c.pageId) + ' · ' + c.name +
            (hidden ? ' · 目标在本页初始状态隐藏' : '')
          if (inline && i === editing?.index) return <div key={i}>{editor}</div>
          return <div className="glx-route-line" inert={!!editing} key={i} draggable={!readOnly} data-drop={drop === i ? 'above' : i === stops.length - 1 && drop === stops.length ? 'below' : undefined}
            onDragStart={event => event.dataTransfer.setData('application/x-glx-stop', String(i))}
            onDragOver={event => {
              if (readOnly || !event.dataTransfer.types.includes('application/x-glx-stop')) return
              event.preventDefault()
              hint(boundary(event, i))
            }} onDragEnd={() => hint(undefined)}
            onDrop={event => {
              const raw = event.dataTransfer.getData('application/x-glx-stop')
              if (!raw) return
              event.preventDefault()
              const from = Number(raw), to = boundary(event, i)
              hint(undefined)
              move(from, to - Number(from < to))
            }}>
            <button type="button" className="glx-route-stop" aria-pressed={index === i} title={text}
              onClick={() => visitStop(i)} onDoubleClick={() => c && onLocateCamera?.(cameraId)}>
              <b>{i + 1}</b><span>{label || c?.name || '失效'}<small>{missing ? text : hidden ? '初始状态隐藏 · ' + pageNames.get(c.pageId)
                : label ? text : pageNames.get(c.pageId)}</small></span>
            </button>
            <button type="button" title={'编辑停靠 ' + (i + 1)} disabled={readOnly}
              onClick={() => { visitStop(i); edit({ item: route, index: i }) }}><Pencil size={13} /></button>
            <button type="button" title={'上移停靠 ' + (i + 1)} disabled={readOnly || !i} onClick={() => move(i, i - 1)}><ArrowUp size={13} /></button>
            <button type="button" title={'下移停靠 ' + (i + 1)} disabled={readOnly || i === stops.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={13} /></button>
          </div>
        })}
      </div>
      {selected && <div className="glx-route-line" inert={!!editing}>
        {onLocateCamera && <button type="button" disabled={!available.has(selected.cameraId)} onClick={() => onLocateCamera(selected.cameraId)}>
          <MapPin size={12} />定位</button>}
        {onPresentRoute && <button type="button" disabled={readOnly} onClick={() => present(index)}>从此讲解</button>}
        <button type="button" disabled={readOnly} title="移除停靠" onClick={() => forms.commit(updateStop(route, index, null),
          () => visitStop(Math.max(0, Math.min(index, stops.length - 2))))}><Trash2 size={13} /></button>
      </div>}
      {cameras.length ? <div className="glx-route-line" inert={!!editing}>
        <select aria-label="待添加镜头" disabled={readOnly} value={addId} onChange={e => pick(e.currentTarget.value)}>{choices}</select>
        <button type="button" disabled={readOnly || !addId} onClick={() => addId && forms.commit(insertStop(route, stops.length, { cameraId: addId }),
          () => visitStop(stops.length))}><ListPlus size={13} />加入</button>
      </div> : <small>请先在画布取景并保存镜头。</small>}
    </>}
    {!editing && <small>导出网页时可勾选讲解路线，让读者逐步展开。</small>}
  </div>
}
