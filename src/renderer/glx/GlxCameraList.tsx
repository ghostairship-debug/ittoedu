import { useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, Pencil, Scan, Trash2 } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { InspectorForms } from './useGlxInspectorDrafts'

type Camera = ProjectData['canvas']['cameras'][number]
type Operations = ProjectEditInput['operations']
type Target = { pageId: string; cameraId?: string }
type Route = { from: string; redirect(target: Target): Operations[number] }

function routesTo(project: ProjectData, camera: Camera) {
  const routes: Route[] = []
  for (const item of [...project.deck.pages, ...project.canvas.blocks]) {
    const block = 'pageId' in item ? item : undefined
    const pageId = block?.pageId ?? item.id
    const page = project.deck.pages.find(p => p.id === pageId)
    const from = (page?.title ?? '') + (block ? ' · ' + (block.name || block.path) : '')
    for (const exit of item.outlets ?? []) if (exit.cameraId === camera.id) routes.push({
      from: from + ' · ' + exit.id,
      redirect: target => ({ op: 'outlet.set', pageId, blockId: block?.id, id: exit.id, target }),
    })
    if (block?.onClick?.cameraId === camera.id) routes.push({
      from: from + ' · 单击',
      redirect: target => ({ op: 'block.update', blockId: block.id, patch: { onClick: {
        ...block.onClick, cameraId: undefined, ...target,
      } } }),
    })
  }
  return routes
}

function RemoveCamera({ camera, cameras, links, cancel, remove }: {
  camera: Camera
  cameras: Camera[]
  links: Route[]
  cancel(): void
  remove(operations: Operations): void
}) {
  return <form className="glx-inspector__editor" onSubmit={event => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const operations: Operations = []
    links.forEach((link, i) => {
      const to = String(fields.get(String(i)))
      if (to === 'page') operations.push(link.redirect({ pageId: camera.pageId }))
      const other = cameras.find(c => 'camera:' + c.id === to)
      if (other) operations.push(link.redirect({ pageId: camera.pageId, cameraId: other.id }))
    })
    remove(operations)
  }}>
    <p role="alert">删除「{camera.name}」将解除 {links.length} 处跳转。可以逐条改指，已配置的强调效果保留。</p>
    {links.map((link, i) => <label className="glx-camera-link" key={i}>{link.from}
      <select name={String(i)}>
        <option value="">解除跳转</option><option value="page">进入原目标页</option>
        {cameras.filter(c => c.id !== camera.id).map(c => <option key={c.id} value={'camera:' + c.id}>改到 {c.name}</option>)}
      </select>
    </label>)}
    <div className="glx-inspector__actions">
      <button type="button" onClick={cancel}>取消</button>
      <button type="submit">确认删除镜头</button>
    </div>
  </form>
}

export function GlxCameraList({ project, cameras, cameraId, forms, readOnly, visible, onCamera, onEdit, onFrame }: {
  project: ProjectData
  cameras: Camera[]
  cameraId?: string
  forms: InspectorForms
  readOnly?: boolean
  visible(id: string): boolean
  onCamera(id?: string): void
  onEdit(camera: Camera): void
  onFrame?(cameraId?: string): void
}) {
  const [removing, confirm] = useState<string>()
  const [guide, hint] = useState<{ id: string; below: boolean }>()
  const { commit } = forms
  const reorder = (item: Camera, to: Camera) => {
    if (item !== to) void commit([{ op: 'camera.update', cameraId: item.id, patch: {}, index: project.canvas.cameras.indexOf(to) }])
  }
  function drop(event: DragEvent, index: number, below: boolean) {
    event.preventDefault()
    hint(undefined)
    const from = cameras.findIndex(c => c.id === event.dataTransfer.getData('application/x-glx-camera'))
    if (from < 0 || readOnly || from === index) return
    reorder(cameras[from], cameras[index + Number(below) - Number(from < index)])
  }
  function remove(c: Camera, redirects: Operations) {
    void commit([...redirects, { op: 'camera.remove', cameraId: c.id }], () => {
      confirm(undefined)
      if (cameraId === c.id) onCamera()
    })
  }
  const below = (e: DragEvent) => e.clientY > e.currentTarget.getBoundingClientRect().top + e.currentTarget.clientHeight / 2
  return <>
    {onFrame && <button type="button" className="glx-camera-frame" disabled={readOnly} onClick={() => onFrame()}>
      <Scan size={14} />画布取景</button>}
    {cameras.length > 1 && <small>拖动可调整停靠顺序。跳转由作品动作触发。</small>}
    {cameras.map((c, i) => {
      const selected = cameraId === c.id
      const links = removing === c.id ? routesTo(project, c) : []
      const blocked = !!c.blockId && !visible(c.blockId)
      return <div key={c.id} className="glx-camera-item" data-drop={guide?.id === c.id ? guide.below ? 'below' : 'above' : undefined}>
        <div className="glx-inspector__row" draggable={!readOnly && cameras.length > 1}
          onDragStart={e => e.dataTransfer.setData('application/x-glx-camera', c.id)}
          onDragOver={e => {
            if (readOnly || !e.dataTransfer.types.includes('application/x-glx-camera')) return
            e.preventDefault()
            hint({ id: c.id, below: below(e) })
          }} onDrop={e => drop(e, i, below(e))} onDragEnd={() => hint(undefined)}>
          <button type="button" className="glx-inspector__name" aria-pressed={selected} disabled={blocked}
            onClick={() => onCamera(c.id)} title={c.name} aria-label={c.name}>
            <small>{i + 1}</small><span>{c.name}</span>{c.initial && <small>首镜</small>}
          </button>
          {cameras.length > 1 && ([-1, 1] as const).map(offset => {
            const next = cameras[i + offset]
            const name = (offset < 0 ? '上移' : '下移') + c.name
            return <button type="button" key={offset} disabled={readOnly || !next} aria-label={name} title={name}
              onClick={() => reorder(c, next)}>
              {offset < 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
            </button>
          })}
          <button type="button" disabled={readOnly} title={'编辑镜头 ' + c.name} aria-label={'编辑镜头 ' + c.name}
            onClick={() => onEdit(c)}><Pencil size={14} /></button>
          <button type="button" disabled={readOnly} title={'删除镜头 ' + c.name} aria-label={'删除镜头 ' + c.name}
            onClick={() => routesTo(project, c).length ? confirm(c.id) : remove(c, [])}><Trash2 size={14} /></button>
        </div>
        {selected && <div className="glx-inspector__row">
          <small>{c.blockId ? '跟随对象' : '固定取景'} · {c.seconds ? c.seconds + ' 秒' : '直接切换'}</small>
          {onFrame && <button type="button" disabled={readOnly} onClick={() => onFrame(c.id)}>调整取景</button>}
        </div>}
        {blocked && <p>跟随对象在此状态中不可见，可编辑镜头改指。</p>}
        {!!links.length && !readOnly && <RemoveCamera camera={c} cameras={cameras} links={links}
          key={JSON.stringify(links.map(l => l.from))} cancel={() => confirm(undefined)} remove={ops => remove(c, ops)} />}
      </div>
    })}
  </>
}
