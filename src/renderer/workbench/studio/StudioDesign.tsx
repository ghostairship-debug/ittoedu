import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDown, ArrowUp, Circle, Copy, Download, Eye, EyeOff, Group, ImagePlus, Layers, Lock, LockOpen, Plus, Redo2, Sparkles, Square, Trash2, Type, Undo2, Ungroup } from 'lucide-react'
import { alignLayers, blendNames, type Blend, cloneLayers, designContext, groupedSelection, newDesign, newLayer, type Alignment, type DesignBoard, type DesignDesk, type DesignLayer, type LayerKind } from './designBoard'
import { loadDesign, saveDesign } from './designStorage'
import { decodeDesignImage, renderDesign } from './designRender'
import { packDesign, unpackDesign } from './designArchive'
import './studioDesign.css'

interface Props { workspaceId: string; onInsert(text: string): void }
type History = { before: DesignDesk[]; after: DesignDesk[]; field?: string }
type Gesture = { id: number; startX: number; startY: number; targets: string[]; resizing: boolean; base: DesignBoard; next?: DesignBoard }
const sizes = [['海报', 1080, 1440], ['宽屏', 1920, 1080], ['方形', 1080, 1080], ['竖屏', 1080, 1920]] as const
const alignments = [
  ['left', '左对齐', AlignStartVertical], ['center', '水平居中', AlignCenterVertical], ['right', '右对齐', AlignEndVertical],
  ['top', '顶对齐', AlignStartHorizontal], ['middle', '垂直居中', AlignCenterHorizontal], ['bottom', '底对齐', AlignEndHorizontal],
] as const
const message = (reason: unknown) => reason instanceof Error ? reason.message : '设计操作失败。'
const limit = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

function Numeric({ label, value, min = -64000, max = 64000, set }: {
  label: string; value: number; min?: number; max?: number; set(value: number): void
}) {
  const rounded = Math.round(value * 10) / 10
  return <label>{label}<input key={rounded} type="number" min={min} max={max} defaultValue={rounded} aria-label={label}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
    onBlur={e => {
      const input = e.currentTarget
      if (!input.value || !Number.isFinite(input.valueAsNumber)) { input.value = String(rounded); return }
      const next = limit(Math.round(input.valueAsNumber), min, max)
      if (input.valueAsNumber !== rounded && rounded !== next) set(next)
      else input.value = String(rounded)
    }} /></label>
}

export function StudioDesign(props: Props) {
  return <DesignEditor key={props.workspaceId} {...props} />
}
function DesignEditor({ workspaceId, onInsert }: Props) {
  const [desk, setDesk] = useState<DesignDesk>(), [error, setError] = useState(''), [status, setStatus] = useState('正在打开本机设计…')
  const [selected, select] = useState<string[]>([]), [preview, setPreview] = useState<DesignBoard>()
  const [zoom, setZoom] = useState(1), [bounds, setBounds] = useState({ width: 800, height: 580 })
  const [busy, setBusy] = useState(false), [images, setImages] = useState(new Map<Blob, HTMLImageElement>())
  const owner = useRef({ revision: 0 }), saveTick = useRef(0), alive = useRef(false)
  const canvas = useRef<HTMLCanvasElement>(null), area = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null)
  const project = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null), textInput = useRef<HTMLTextAreaElement>(null)
  const stack = useRef<History>({ before: [], after: [] }), gesture = useRef<Gesture | undefined>(undefined)
  const board = desk?.boards.find(item => item.id === desk.active), visible = preview ?? board
  const fit = visible ? Math.min((bounds.width - 48) / visible.width, (bounds.height - 48) / visible.height, 2) : 1
  const scale = Math.max(.01, fit * zoom)

  useEffect(() => {
    let active = true
    alive.current = true
    void loadDesign(workspaceId).then(value => {
      if (!active) return
      owner.current.revision = value.revision
      setDesk(value.desk); setStatus(value.revision ? '已从本机恢复' : '可编辑示例 · 修改后自动保存')
    }).catch(reason => { if (active) { setError(message(reason)); setStatus('') } })
    return () => { active = false; alive.current = false }
  }, [workspaceId])
  useLayoutEffect(() => {
    const node = area.current
    if (!node) return
    const update = () => setBounds({ width: Math.max(100, node.clientWidth), height: Math.max(100, node.clientHeight) })
    const observer = new ResizeObserver(update)
    observer.observe(node); update()
    return () => observer.disconnect()
  }, [!!board])
  useEffect(() => {
    let active = true
    if (!board) return
    const needed = new Set(board.layers.flatMap(l => l.image ? [l.image] : []))
    if (needed.size === images.size && [...needed].every(blob => images.has(blob))) return
    void Promise.all([...needed].map(async blob => [blob, images.get(blob) ?? await decodeDesignImage(blob)] as const))
      .then(entries => { if (active) setImages(new Map(entries)) })
      .catch(reason => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [board, images])
  useLayoutEffect(() => {
    if (canvas.current && visible) renderDesign(canvas.current, visible, images,
      Math.min(scale * window.devicePixelRatio, 2400 / Math.max(visible.width, visible.height)))
  }, [visible, scale, images])

  if (!desk || !board || !visible) return <p className="design-loading" role={error ? 'alert' : 'status'}>{error || status}</p>
  const chosen = visible.layers.filter(l => selected.includes(l.id)), single = chosen.length === 1 ? chosen[0] : undefined
  const editable = chosen.filter(l => !l.locked)
  const drawing = !!preview
  const put = (next: DesignDesk) => {
    setDesk(next); setError(''); setStatus('正在保存…')
    const tick = ++saveTick.current
    void saveDesign(workspaceId, owner.current, next).then(() => {
      if (alive.current && tick === saveTick.current) setStatus('已保存在本机')
    }).catch(reason => { if (alive.current && tick === saveTick.current) { setStatus('尚未保存'); setError(message(reason)) } })
  }
  const commit = (next: DesignDesk, field?: string) => {
    const history = stack.current
    if (!field || field !== history.field) history.before = [...history.before.slice(-59), desk]
    history.field = field; history.after = []
    put(next)
  }
  const update = (patch: Partial<DesignBoard>, field?: string) => {
    commit({ ...desk, boards: desk.boards.map(item => item === board ? { ...item, ...patch } : item) }, field)
  }
  const layers = (values: DesignLayer[], field?: string) => update({ layers: values }, field)
  const patch = (edits: Partial<DesignLayer>, field?: string) =>
    layers(board.layers.map(l => selected.includes(l.id) && !l.locked ? { ...l, ...edits } : l), field && selected.join(',') + field)
  const undo = (redo = false) => {
    if (busy || gesture.current) return
    const history = stack.current, next = (redo ? history.after : history.before).pop()
    if (!next) return
    history.field = undefined; (redo ? history.before : history.after).push(desk)
    if (next.active !== desk.active) select([])
    else select(selected.filter(id => next.boards.find(b => b.id === next.active)?.layers.some(l => l.id === id)))
    put(next)
  }
  const switchTo = (active: string, boards = desk.boards) => {
    setZoom(1); select([]); commit({ active, boards })
  }
  const create = (example: boolean) => {
    const next = newDesign(example)
    switchTo(next.id, [...desk.boards, next])
  }
  const append = (items: DesignLayer[]) => {
    layers([...board.layers, ...items]); select(items.map(l => l.id))
  }
  const insert = (type: LayerKind) => {
    const width = board.width * (type === 'text' ? .62 : .32), height = type === 'text' ? board.height * .2 : Math.min(width, board.height * .42)
    append([newLayer(type, { width, height, fontSize: Math.max(1, Math.round(board.width / 20)), x: (board.width - width) / 2, y: (board.height - height) / 2 })])
    if (type === 'text') requestAnimationFrame(() => textInput.current?.select())
  }
  const addImages = async (files: File[]) => {
    if (!files.length || busy || gesture.current) return
    setBusy(true)
    try {
      const entries: DesignLayer[] = [], cache = new Map(images)
      for (const [i, file] of files.entries()) {
        if (!file.size || file.size > 32 * 1024 * 1024) throw new Error('请选择单张不超过 32 MB 的图片。')
        const image = new Blob([await file.arrayBuffer()], { type: file.type })
        const decoded = await decodeDesignImage(image)
        if (!alive.current) return
        cache.set(image, decoded)
        const ratio = Math.min(board.width * .65 / decoded.naturalWidth, board.height * .65 / decoded.naturalHeight, 1)
        const width = decoded.naturalWidth * ratio, height = decoded.naturalHeight * ratio
        entries.push(newLayer('image', { name: file.name, image, width, height,
          x: (board.width - width) / 2 + i % 5 * board.width * .025, y: (board.height - height) / 2 + i % 5 * board.height * .025 }))
      }
      setImages(cache); append(entries)
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const duplicate = () => { if (chosen.length) append(cloneLayers(chosen, Math.round(board.width * .02))) }
  const remove = () => { if (editable.length) { layers(board.layers.filter(l => !editable.includes(l))); select([]) } }
  const move = (direction: number) => {
    const next = [...board.layers]
    for (let i = direction > 0 ? next.length - 2 : 1; i >= 0 && i < next.length; i -= direction) {
      if (editable.includes(next[i]) && !editable.includes(next[i + direction])) [next[i], next[i + direction]] = [next[i + direction], next[i]]
    }
    layers(next)
  }
  const align = (mode: Alignment) => layers(alignLayers(board, selected, mode))
  const choose = (layer: DesignLayer, toggle: boolean, isolate: boolean) => {
    const targets = groupedSelection(board.layers, layer, isolate)
    const ids = !toggle ? targets : targets.every(id => selected.includes(id))
      ? selected.filter(id => !targets.includes(id)) : [...new Set([...selected, ...targets])]
    select(ids); return ids
  }
  const begin = (e: PointerEvent<HTMLDivElement>, layer: DesignLayer, resizing: boolean) => {
    if (busy || e.button || gesture.current) return
    e.stopPropagation(); e.preventDefault()
    stage.current?.focus({ preventScroll: true })
    const toggle = !resizing && (e.shiftKey || e.metaKey || e.ctrlKey)
    const targets = selected.includes(layer.id) && !toggle && !e.altKey ? selected : choose(layer, toggle, e.altKey)
    if (toggle || layer.locked || !targets.length) return
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, base: board, targets, resizing }
  }
  const movePointer = (e: PointerEvent) => {
    const pointer = gesture.current
    if (!pointer || pointer.id !== e.pointerId) return
    const dx = (e.clientX - pointer.startX) / scale, dy = (e.clientY - pointer.startY) / scale
    pointer.next = { ...pointer.base, layers: pointer.base.layers.map(l => {
      if (!pointer.targets.includes(l.id) || l.locked) return l
      if (!pointer.resizing) return { ...l, x: Math.round(l.x + dx), y: Math.round(l.y + dy) }
      const r = l.rotation * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
      const width = limit(l.width + dx * c + dy * s, 2, 20000)
      const height = limit(e.shiftKey ? width * l.height / l.width : l.height + dy * c - dx * s, 2, 20000)
      const dw = (width - l.width) / 2, dh = (height - l.height) / 2
      return { ...l, width, height, x: l.x + dw * (c - 1) - dh * s, y: l.y + dw * s + dh * (c - 1) }
    }) }
    setPreview(pointer.next)
  }
  const finish = (cancel = false) => {
    const pointer = gesture.current; gesture.current = undefined; setPreview(undefined)
    if (pointer?.next && !cancel) layers(pointer.next.layers)
  }
  const importProject = async (file: File) => {
    if (busy || gesture.current) return
    setBusy(true)
    try {
      const loaded = await unpackDesign(file)
      const cache = new Map<Blob, HTMLImageElement>()
      for (const layer of loaded.layers) {
        if (layer.image && !cache.has(layer.image)) cache.set(layer.image, await decodeDesignImage(layer.image))
        if (!alive.current) return
      }
      if (alive.current) { setImages(cache); switchTo(loaded.id, [...desk.boards, loaded]) }
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const exportProject = async () => {
    setBusy(true); setError('')
    try {
      const bytes = await packDesign(board)
      const saved = await window.desktopAPI.exportBinary({ extension: 'json', bytes,
        suggestedName: (board.name || '画布').replace(/[\\/:*?"<>|]/g, '_') + '.design.json' })
      if (saved) setStatus('已导出含全部图层和图片的设计文件')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const exportPng = async () => {
    setBusy(true); setError('')
    try {
      const output = document.createElement('canvas')
      renderDesign(output, board, images, 1, true)
      const blob = await new Promise<Blob>((resolve, reject) => output.toBlob(result => result ? resolve(result) : reject(new Error('PNG 编码失败。')), 'image/png'))
      const saved = await window.desktopAPI.exportBinary({ extension: 'png', suggestedName: (board.name || '画布').replace(/[\\/:*?"<>|]/g, '_') + '.png',
        bytes: new Uint8Array(await blob.arrayBuffer()) })
      if (saved) setStatus('已导出 PNG')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const input = (target: EventTarget) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
  const haveGroup = chosen.some(layer => !!layer.group)
  return <section className="design-editor" aria-label="多图层设计" inert={busy || undefined}
    onBlur={() => { stack.current.field = undefined }}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
    onDrop={e => { e.preventDefault(); e.stopPropagation(); void addImages(Array.from(e.dataTransfer.files)) }}
    onPaste={e => { if (!input(e.target) && e.clipboardData.files.length) { e.preventDefault(); void addImages(Array.from(e.clipboardData.files)) } }}
    onKeyDown={event => {
      if (input(event.target) || event.nativeEvent.isComposing || busy) return
      const key = event.key.toLowerCase(), command = event.ctrlKey || event.metaKey, n = event.shiftKey ? 10 : 1
      if (gesture.current && key !== 'escape') return
      if (command && key === 'z') undo(event.shiftKey)
      else if (command && key === 'y') undo(true)
      else if (command && key === 'd') duplicate()
      else if (command && key === 'a') select(board.layers.filter(l => !l.hidden).map(l => l.id))
      else if (key === 'escape') { finish(true); select([]) }
      else if (key === 'delete' || key === 'backspace') remove()
      else if (key.startsWith('arrow') && editable.length) layers(board.layers.map(l => editable.includes(l) ? { ...l,
        x: l.x + (key === 'arrowright' ? n : key === 'arrowleft' ? -n : 0), y: l.y + (key === 'arrowdown' ? n : key === 'arrowup' ? -n : 0) } : l), 'nudge' + selected.join(','))
      else return
      event.preventDefault(); event.stopPropagation()
    }}>
    <div className="studio-toolbar">
      <select aria-label="切换设计" value={board.id} onChange={e => switchTo(e.target.value)}>
        {desk.boards.map(item => <option key={item.id} value={item.id}>{item.name || '未命名设计'}</option>)}
      </select>
      <button type="button" onClick={() => create(false)}><Plus size={15}/>新画布</button>
      <button type="button" title="复制为独立设计" onClick={() => {
        const copy = { ...board, id: crypto.randomUUID(), name: board.name + ' · 副本', layers: cloneLayers(board.layers, 0, true) }
        switchTo(copy.id, [...desk.boards, copy])
      }}>另建副本</button>
      <button type="button" disabled={!stack.current.before.length} aria-label="撤销设计" onClick={() => undo()}><Undo2 size={16}/></button>
      <button type="button" disabled={!stack.current.after.length} aria-label="重做设计" onClick={() => undo(true)}><Redo2 size={16}/></button>
      <span/>
      <button type="button" disabled={drawing} title="把图层坐标、文字、名称和样式加入草稿，不包含图片文件" onClick={() => {
        try { onInsert(designContext(board, selected)) } catch (reason) { setError(message(reason)) }
      }}><Sparkles size={15}/>引用到消息</button>
      <button type="button" className="studio-run" disabled={drawing} onClick={() => void exportPng()}><Download size={15}/>导出 PNG</button>
    </div>
    <div className="design-main">
      <div className="design-stage-wrap">
        <div className="design-palette">
          <button type="button" onClick={() => fileInput.current?.click()}><ImagePlus size={16}/>插入图片</button>
          <input ref={fileInput} type="file" multiple hidden aria-label="导入设计图片" accept="image/png,image/jpeg,image/webp,image/avif"
            onChange={e => { void addImages(Array.from(e.target.files ?? [])); e.target.value = '' }} />
          <button type="button" onClick={() => insert('text')}><Type size={16}/>文字</button>
          <button type="button" onClick={() => insert('rectangle')}><Square size={15}/>矩形</button>
          <button type="button" onClick={() => insert('ellipse')}><Circle size={15}/>椭圆</button>
        </div>
        <div className="design-area" ref={area} onPointerDown={e => { if (e.target === e.currentTarget) select([]) }}>
          <div tabIndex={0} ref={stage} className="design-stage" aria-label="设计画布" style={{ width: visible.width * scale, height: visible.height * scale }}
            onPointerDown={() => select([])} onPointerMove={movePointer} onPointerUp={event => { if (gesture.current?.id === event.pointerId) finish() }}
            onPointerCancel={event => { if (gesture.current?.id === event.pointerId) finish(true) }}
            onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) finish(true) }}>
            <canvas ref={canvas}/>
            {visible.layers.filter(l => !l.hidden).map(l => <div key={l.id} className="design-hit" data-selected={selected.includes(l.id)}
              data-locked={l.locked} data-layer-id={l.id} title={l.name} style={{ left: l.x * scale, top: l.y * scale, width: l.width * scale,
                height: l.height * scale, transform: `rotate(${l.rotation}deg)`,
                borderRadius: l.type === 'ellipse' ? '50%' : l.radius * scale }}
              onDoubleClick={() => { select([l.id]); if (l.type === 'text') requestAnimationFrame(() => textInput.current?.select()) }}
              onPointerDown={e => begin(e, l, false)}>
              {!l.locked && single?.id === l.id && <div className="design-resize" title="拖动调整大小，Shift 保持比例" onPointerDown={e => begin(e, l, true)}/>}
            </div>)}
          </div>
        </div>
        <div className="design-zoom">
          <span>{visible.width} × {visible.height}</span>
          <button type="button" aria-label="缩小画布" onClick={() => setZoom(Math.max(.2, zoom / 1.25))}>−</button>
          <button type="button" title="适应窗口" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
          <button type="button" aria-label="放大画布" onClick={() => setZoom(Math.min(8, zoom * 1.25))}>+</button>
        </div>
      </div>
      <aside className="design-panel">
        <div className="design-panel-title"><strong>{chosen.length ? `已选 ${chosen.length} 层` : '画布设置'}</strong>
          {!!chosen.length && <button type="button" onClick={() => select([])}>画布设置</button>}</div>
        {!chosen.length && <>
          <input value={board.name} aria-label="设计名称" onChange={e => update({ name: e.target.value }, 'name')}/>
          <div className="design-grid">
            <Numeric label="画布宽" value={board.width} min={16} max={6144} set={width => update({ width })}/>
            <Numeric label="画布高" value={board.height} min={16} max={6144} set={height => update({ height })}/>
          </div>
          <div className="design-row">{sizes.map(([label, width, height]) => <button type="button" key={label} title={`${width} × ${height}`} onClick={() => update({ width, height })}>{label}</button>)}</div>
          <div className="design-row"><label>底色<input type="color" value={board.background} onChange={e => update({ background: e.target.value, transparent: false }, 'background')}/></label>
            <label><input type="checkbox" checked={board.transparent} onChange={e => update({ transparent: e.target.checked })}/>透明背景</label></div>
          <div className="design-row">
            <input ref={project} type="file" aria-label="打开设计文件" hidden accept=".json" onChange={e => {
              const file = e.target.files?.[0]; e.target.value = ''
              if (file) void importProject(file)
            }} />
            <button type="button" onClick={() => project.current?.click()}>导入设计</button>
            <button type="button" title="包含全部可编辑图层、隐藏图层及原始图片" onClick={() => void exportProject()}>导出可编辑设计</button>
          </div>
          <div className="design-row">
            <button type="button" onClick={() => create(true)}>使用海报示例</button>
            <button type="button" disabled={desk.boards.length < 2} onClick={() => {
              if (!window.confirm('将此设计从本机移除？本次操作可以撤销。')) return
              const keep = desk.boards.filter(item => item !== board)
              switchTo(keep[0].id, keep)
            }}>移除此设计</button>
          </div>
        </>}
        {!!chosen.length && <>
          <div className="design-row">
            <button type="button" aria-label="复制图层" onClick={duplicate}><Copy size={15}/></button>
            <button type="button" aria-label="上移图层" disabled={!editable.length} onClick={() => move(1)}><ArrowUp size={15}/></button>
            <button type="button" aria-label="下移图层" disabled={!editable.length} onClick={() => move(-1)}><ArrowDown size={15}/></button>
            <button type="button" aria-label="删除图层" disabled={!editable.length} onClick={remove}><Trash2 size={15}/></button>
            <button type="button" disabled={editable.length !== chosen.length || !haveGroup && chosen.length < 2}
              onClick={() => patch({ group: haveGroup ? undefined : crypto.randomUUID() })}>
              {haveGroup ? <><Ungroup size={14}/>解组</> : <><Group size={14}/>组合</>}
            </button>
          </div>
          <fieldset disabled={!editable.length}>
            {single && <>
              <input value={single.name} aria-label="图层名称" onChange={e => patch({ name: e.target.value }, 'name')}/>
              {single.type === 'text' && <>
                <textarea ref={textInput} rows={2} maxLength={100000} aria-label="图层文字" value={single.text} onChange={e => patch({ text: e.target.value }, 'text')}/>
                <div className="design-row">
                  <Numeric label="字号" min={1} max={2000} value={single.fontSize} set={fontSize => patch({ fontSize })}/>
                  <button type="button" aria-pressed={single.bold} onClick={() => patch({ bold: !single.bold })}>粗体</button>
                  <select aria-label="文本对齐" value={single.align} onChange={e => patch({ align: e.target.value as DesignLayer['align'] })}>
                    <option value="left">居左</option><option value="center">居中</option><option value="right">居右</option>
                  </select>
                </div>
              </>}
              <div className="design-grid">
                {(['x', 'y', 'width', 'height', 'rotation', 'radius'] as const).map((key, i) => <Numeric key={key} value={single[key]} label={['X', 'Y', '宽', '高', '旋转', '圆角'][i]}
                  min={i < 2 ? -64000 : i < 4 ? 1 : i === 4 ? -360 : 0} max={i === 4 ? 360 : 64000} set={value => patch({ [key]: value })}/>)}
              </div>
            </>}
            <div className="design-row">
              {single?.type === 'image' ? <select aria-label="适应方式" value={single.fit} onChange={e => patch({ fit: e.target.value as DesignLayer['fit'] })}>
                <option value="contain">完整显示</option><option value="cover">裁切填满</option><option value="fill">拉伸</option>
              </select> : <label>颜色<input type="color" value={editable[0]?.color ?? '#000000'} onChange={e => patch({ color: e.target.value }, 'color')}/></label>}
              <button type="button" aria-pressed={!!editable[0]?.flip} onClick={() => patch({ flip: !editable[0]?.flip })}>水平翻转</button>
              <button type="button" aria-pressed={!!editable[0]?.flipY} onClick={() => patch({ flipY: !editable[0]?.flipY })}>垂直翻转</button>
            </div>
            <details>
              <summary>混合、描边和渐变</summary>
              <div className="design-row">
                <label>混合模式<select value={editable[0]?.blend ?? 'source-over'} onChange={e => patch({ blend: e.target.value as Blend })}>
                  {Object.entries(blendNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                </select></label>
              </div>
              <div className="design-row">
                <Numeric label="内描边" value={editable[0]?.borderWidth ?? 0} min={0} max={200} set={borderWidth => patch({ borderWidth })}/>
                <input type="color" aria-label="描边颜色" value={editable[0]?.border ?? '#182e30'} onChange={e => patch({ border: e.target.value }, 'border')}/>
              </div>
              {single && (single.type === 'rectangle' || single.type === 'ellipse') && <div className="design-row">
                <label><input type="checkbox" checked={!!single.gradient}
                  onChange={e => patch({ gradient: e.target.checked ? '#f5ca7e' : undefined })}/>线性渐变</label>
                {single.gradient && <>
                  <input type="color" aria-label="渐变终点" value={single.gradient} onChange={e => patch({ gradient: e.target.value }, 'gradient')}/>
                  <Numeric label="角度" value={single.gradientAngle ?? 45} min={-360} max={360} set={gradientAngle => patch({ gradientAngle })}/>
                </>}
              </div>}
            </details>
            <label>不透明度<input type="range" min={0} max={100} value={Math.round((editable[0]?.opacity ?? 1) * 100)}
              onChange={e => patch({ opacity: Number(e.target.value) / 100 }, 'opacity')}/>{Math.round((editable[0]?.opacity ?? 1) * 100)}%</label>
            <div className="design-row">{alignments.map(([key, label, Icon]) =>
              <button key={key} title={label} aria-label={label} type="button" onClick={() => align(key)}><Icon size={15}/></button>)}</div>
            {editable.length >= 3 && <div className="design-row">
              <button type="button" onClick={() => align('spaceX')}>水平等距</button><button type="button" onClick={() => align('spaceY')}>垂直等距</button>
            </div>}
          </fieldset>
        </>}
        <div className="design-panel-title"><strong><Layers size={14}/> 图层</strong><span>Shift 多选 · Alt 单选</span></div>
        <div className="design-layers">
          {[...board.layers].reverse().map(layer => <div key={layer.id} data-active={selected.includes(layer.id)}>
            <button type="button" aria-label={layer.hidden ? '显示 ' + layer.name : '隐藏 ' + layer.name} onClick={() => layers(board.layers.map(l => l === layer ? { ...l, hidden: !l.hidden } : l))}>
              {layer.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}
            </button>
            <button type="button" onClick={e => choose(layer, e.shiftKey || e.ctrlKey || e.metaKey, e.altKey)} title={layer.name}>
              {layer.group && <Group size={13}/>}<span>{layer.name || '未命名图层'}</span>
            </button>
            <button type="button" aria-label={layer.locked ? '解锁 ' + layer.name : '锁定 ' + layer.name} onClick={() => layers(board.layers.map(l => l === layer ? { ...l, locked: !l.locked } : l))}>
              {layer.locked ? <Lock size={14}/> : <LockOpen size={14}/>}
            </button>
          </div>)}
        </div>
      </aside>
    </div>
    <footer className="studio-footer"><span role={error ? 'alert' : 'status'}>{error || (busy ? '处理中…' : status)}</span>
      <span>可拖入或粘贴多张图片 · 按方向键微调 · 双击编辑文字</span></footer>
  </section>
}
