import { useLayoutEffect, useRef, useState, type DragEvent, type Ref } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowRightLeft, ArrowUpDown, Camera, ChevronDown, GripVertical, Play, Plus, Route, X,
} from 'lucide-react'
import { cameraRoute, visualFrame, type ProjectData } from '../../core/v2/guolingProject'
import { glxViewProjection } from '../../shared/workbench/glxViewProjection'
import { webLens } from '../../shared/workbench/glxLens'
import { GlxPageThumbnail } from './GlxPageThumbnail'
import { GlxRouteManager, type GlxRouteProps } from './GlxRouteManager'
import { insertStop, moveStop, routeEdit, updateStop, type CameraStop } from './glxRouteEdit'
import type { Operations, RailEdit } from './glxPageOperations'
import { useGlxInspectorDrafts, type GlxInspectorHandle } from './useGlxInspectorDrafts'
import './glxFlowRoutes.css'

type Props = GlxRouteProps & {
  project: ProjectData
  pageId: string
  onEdit: RailEdit
  readOnly?: boolean
  onError(message: string): void
  onDetails(open: boolean): void
  editorRef: Ref<GlxInspectorHandle>
  onDirtyChange(dirty: boolean): void
}
type Lens = ProjectData['canvas']['cameras'][number]
type Drag = { kind: 'card' | 'line'; index: number }
const size = { w: 160, h: 84 }

function Preview({ project, camera }: { project: ProjectData; camera?: Lens }) {
  const page = project.deck.pages.find(p => p.id === camera?.pageId)
  const target = camera?.blockId ? project.canvas.blocks.find(b => b.id === camera.blockId) : undefined
  const frame = camera?.follow ? webLens(camera.follow.rect,camera.follow.factor,target)
    : camera?.viewport ?? (target ? visualFrame(target) : undefined)
  if (!page || !frame || !camera) return <span className="glx-tour-preview">镜头位置失效</span>
  const { transform, zoom } = glxViewProjection(frame, size, camera.rotation)
  return <span className="glx-tour-preview">
    <span className="glx-tour-page" style={{ transform, width: page.width, height: page.height }}>
      <GlxPageThumbnail project={project} page={page}/>
    </span>
    <span className="glx-tour-frame" style={{ width: frame.w * zoom, height: frame.h * zoom }}/>
  </span>
}

// Every card represents a visit. Reusing a camera leaves its other stops, its
// framing, the order of pages and the manuscript's own interactions untouched.
export function GlxFlowRoutes({ project, pageId, onEdit, onError, readOnly, onDetails, onPresentRoute, editorRef, onDirtyChange,
  onLocateCamera, routeId, onRoute, stopIndex, onStop }: Props) {
  const [localRoute, setRoute] = useState(routeId)
  const [localStop, setStop] = useState(0)
  const picked = onRoute ? routeId : localRoute
  const route = cameraRoute(project, picked)
  const { cameras } = project.canvas
  const stops: CameraStop[] = route?.stops ?? cameras.map(c => ({ cameraId: c.id }))
  const current = Math.min(Math.max(0, stopIndex ?? localStop), Math.max(0, stops.length - 1))
  const forms = useGlxInspectorDrafts({ project, onEdit, onError, onDirtyChange }, editorRef, () => {})
  const { busy } = forms
  const [columns, setColumns] = useState(2)
  const [insert, setInsert] = useState<number>()
  const [over, setOver] = useState<Drag>()
  const scrolling = useRef<HTMLDivElement>(null)
  const manager = useRef<HTMLElement>(null)
  const drag = useRef<Drag | null>(null)
  const canEdit = !!route && !readOnly && !busy
  const pages = new Map(project.deck.pages.map(p => [p.id, p.title]))
  const lenses = new Map(cameras.map(c => [c.id, c]))
  const pageName = (id?: string) => id && pages.get(id)
  useLayoutEffect(() => {
    const el = scrolling.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => setColumns(Math.min(4, Math.max(1, Math.floor((el.clientWidth - 2) / 224))))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const area = scrolling.current
    const selected = area?.querySelector<HTMLElement>('[data-current=true]')
    if (!area || !selected) return
    const y = selected.offsetTop
    if (y < area.scrollTop) area.scrollTop = y - 12
    else if (y + selected.offsetHeight > area.scrollTop + area.clientHeight)
      area.scrollTop = y + selected.offsetHeight - area.clientHeight + 12
  }, [current, picked, columns, stops.length])
  function chooseStop(i: number) {
    setStop(i); onStop?.(i)
  }
  function chooseRoute(id?: string) {
    setInsert(undefined); setRoute(id); onRoute?.(id); chooseStop(0); onDetails(false)
  }
  async function save(ops: Operations, i: number) {
    if (!canEdit || !ops.length) return
    await forms.commit(ops, () => { setInsert(undefined); chooseStop(i) })
  }
  function begin(e: DragEvent, item: Drag) {
    if (!canEdit) return
    drag.current = item
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('application/x-guoling-stop', String(item.index))
    setInsert(undefined)
  }
  function end() {
    drag.current = null; setOver(undefined)
  }
  function canDrop(to: Drag) {
    const d = drag.current
    if (!d || !canEdit || d.index === to.index) return false
    if (d.kind === 'line') return to.kind === 'card' && to.index !== d.index + 1
    return !(to.kind === 'line' && d.index === to.index + 1)
  }
  function destination(to: Drag) {
    return {
      onDragOver(e: DragEvent) {
        if (!canDrop(to)) return
        e.preventDefault(); e.dataTransfer.dropEffect = 'move'
        setOver(to)
      },
      onDrop(e: DragEvent) {
        const d = drag.current
        if (!route || !d || !canDrop(to)) return
        e.preventDefault(); end()
        // Drag a line onto a stop to make that stop the next visit, or drag a stop into a gap.
        const from = d.kind === 'line' ? to.index : d.index
        const at = d.kind === 'line' ? d.index : to.index
        const index = to.kind === 'card' && d.kind === 'card' ? to.index : at + Number(from > at)
        void save(moveStop(route, from, index), index)
      },
      'data-drop': over?.kind === to.kind && over.index === to.index,
    }
  }
  function connect(i: number) {
    const after = i + 1
    if (insert === after) setInsert(undefined)
    else { setInsert(after); chooseStop(i) }
  }
  return <>
    <div className="glx-flow-field glx-tour" onClick={() => onDetails(false)}>
      <div className="glx-tour-bar">
        <button type="button" className="glx-tour-name" title="管理讲解路线" onClick={event => {
          event.stopPropagation(); onDetails(true)
          const select = manager.current?.querySelector<HTMLSelectElement>('select[aria-label="本次路线"]')
          if (select?.offsetWidth && !select.disabled) {
            select.focus()
            select.showPicker?.()
          } else if (!select) manager.current?.querySelector<HTMLButtonElement>('button[title="新建路线"]')?.focus()
        }}><Route size={15}/><b>{route?.name || '镜头顺序'}</b><ChevronDown size={13}/></button>
        <small>{route?.initial ? '默认路线' : route ? '本次选用' : '未编排'}</small>
        {canEdit && stops.length > 1 && <button type="button" title="反转路线，标注随停靠点移动"
          onClick={() => route && save(routeEdit(route, [...stops].reverse()), stops.length - 1 - current)}>
          <ArrowRightLeft size={14}/>反转路线</button>}
        {route && onPresentRoute && !!stops.length && <button type="button" className="glx-flow-primary"
          onClick={() => onPresentRoute(route.id, current)}><Play size={13}/>从第 {current + 1} 站试走</button>}
      </div>
      <div ref={scrolling} className="glx-tour-scroll" role="group" aria-label="讲解路线图"
        onClick={e => { if (!(e.target as Element).closest('button,input,select')) setInsert(undefined) }}>
        {!stops.length && <div className="glx-tour-empty">
          <Camera size={24}/>
          <p>{cameras.length ? '选择一个镜头作为第一站。' : '在画布中存下镜头，再把它们连成路线。'}</p>
          {canEdit && !!cameras.length && <button type="button" onClick={() => setInsert(0)}><Plus size={14}/>选择起点</button>}
        </div>}
        <div className="glx-tour-grid" style={{ gridTemplateColumns: 'repeat(' + columns + ', 178px)' }}>
          {stops.map((stop, i) => {
            const row = Math.floor(i / columns), backward = row % 2 !== 0
            const column = backward ? columns - i % columns : i % columns + 1
            const camera = lenses.get(stop.cameraId)
            const key = JSON.stringify([route?.id, i, stop.cameraId])
            const label = (pageName(camera?.pageId) || '页面失效') + ' · ' + (camera?.name || '镜头失效')
            const more = i < stops.length - 1, down = !more || (i + 1) % columns === 0
            const Arrow = down ? ArrowDown : backward ? ArrowLeft : ArrowRight
            const card: Drag = { kind: 'card', index: i }, line: Drag = { kind: 'line', index: i }
            return <div key={key} className="glx-tour-cell"
              style={{ gridRow: row + 1, gridColumn: column }}>
              <div className="glx-tour-stop" data-stop={i} data-current={i === current} {...destination(card)}>
                <button type="button" draggable={canEdit} title={label + (onLocateCamera ? ' · 双击定位' : '')}
                  aria-label={'第 ' + (i + 1) + ' 站 · ' + label}
                  onDragStart={e => begin(e, card)} onDragEnd={end}
                  onClick={() => { chooseStop(i); setInsert(undefined) }}
                  onDoubleClick={() => camera && onLocateCamera?.(camera.id)}>
                  <span className="glx-tour-heading"><small>{i + 1}</small>
                    <span>{label}</span>
                    {canEdit && <GripVertical size={14}/>}</span>
                  <Preview camera={camera} project={project}/>
                </button>
                {route && !readOnly ? <form key={stop.label ?? ''} {...forms.bindForm(key, form => forms.put({
                  key, pageId: camera?.pageId ?? pageId, label: '停靠标注', data: new FormData(form),
                  prepare(data, latest) {
                    const saved = cameraRoute(latest, route.id)
                    const item = saved?.stops[i]
                    if (!saved || !item || item.cameraId !== stop.cameraId || item.label !== stop.label)
                      throw new Error('停靠已变化，请核对后重新输入')
                    const value = String(data.get('label') ?? '').trim()
                    return value === (stop.label ?? '') ? [] : updateStop(saved, i, { ...item, label: value || undefined })
                  },
                }))} onBlur={() => { if (forms.drafts.has(key)) void forms.send('leave', key) }}>
                  <input aria-label={'第 ' + (i + 1) + ' 站标注'} name="label"
                  placeholder="添加标注" defaultValue={stop.label} readOnly={busy} onFocus={() => chooseStop(i)}
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      e.stopPropagation(); forms.discard(key); e.currentTarget.value = stop.label ?? ''; e.currentTarget.blur()
                    }
                  }}/></form> : <span className="glx-tour-label">{stop.label || pageName(camera?.pageId)}</span>}
              </div>
              {(more || canEdit) && <button type="button" className="glx-tour-line"
                data-direction={down ? 'down' : backward ? 'left' : 'right'} data-after={i}
                aria-label={'在第 ' + (i + 1) + ' 站后插入镜头'} aria-expanded={insert === i + 1}
                title={more ? '点击插入或交换两站，拖到其他站改接方向' : '追加镜头'}
                disabled={!canEdit} draggable={canEdit && more} onDragStart={e => begin(e, line)}
                onDragEnd={end} onClick={() => connect(i)} {...destination(line)}>
                {more ? <Arrow size={16}/> : <Plus size={16}/>}
              </button>}
            </div>
          })}
        </div>
      </div>
      {route && insert !== undefined && canEdit ? <div className="glx-tour-insert">
        <select aria-label="插入停靠镜头" value="" onChange={e => {
          if (e.target.value) void save(insertStop(route, insert, { cameraId: e.target.value }), insert)
        }}>
          <option value="" disabled>{insert ? '第 ' + insert + ' 站后插入…' : '选择起点…'}</option>
          {cameras.map(c => <option key={c.id} value={c.id}>{pageName(c.pageId)} · {c.name}</option>)}
        </select>
        {insert > 0 && insert < stops.length && <button type="button" onClick={() => save(moveStop(route, insert - 1, insert), insert)}>
          <ArrowUpDown size={14}/>交换两站</button>}
        <button type="button" aria-label="取消插入" onClick={() => setInsert(undefined)}><X size={15}/></button>
      </div> : <div className="glx-tour-tip">{route
        ? canEdit ? '拖动卡片调序，点箭头插入镜头，拖动箭头改接下一站。' : '讲解时由作者控制停靠。'
        : '当前按原镜头顺序展示。新建命名路线后可独立调整停靠。'}</div>}
    </div>
    <aside ref={manager} className="glx-flow-inspector glx-tour-manager" aria-label="路线详情">
      <fieldset className="glx-route-solo" disabled={busy} onBlur={e => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        if (forms.drafts.has('route')) void forms.send('leave', 'route')
      }}>
      <GlxRouteManager project={project} forms={forms} pageId={pageId} routeId={picked} onRoute={chooseRoute} onEdit={onEdit}
        onError={onError} onLocateCamera={onLocateCamera} onPresentRoute={onPresentRoute}
        stopIndex={current} onStop={chooseStop} readOnly={readOnly || busy}/>
      </fieldset>
    </aside>
  </>
}
