import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ChangeEvent, type CompositionEvent, type PointerEvent, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Circle, Copy, Download, Ellipsis, Eye, EyeOff, FileDown, FileUp, Focus, Group, Hand, ImagePlus, Layers, Lock, LockOpen, MessageSquarePlus, Minus, MousePointer2, Plus, Redo2, Sparkles, Square, Trash2, Type, Undo2, Ungroup } from 'lucide-react'
import { DismissibleError } from '../../ui/DismissibleError'
import { placeQuickBar, rotatedBoundingBox, unionBoxes } from '../../editing/quickbar/placeQuickBar'
import { WorkspaceImagePicker } from '../../editing/image/WorkspaceImagePicker'
import { assetSourceDetail } from '../../../shared/contracts/media-v1'
import { designArchiveLimit, designArchiveTooLarge } from '../../../shared/workbench/designArchive'
import { useWorkbenchSurface } from '../../lessonWorkspace/view/WorkbenchSurface'
import { StudioPopover, StudioToolbar } from './StudioToolbar'
import { useStudioViewport } from './StudioViewport'
import { alignLayers, blendNames, type Blend, cloneLayers, designContext, groupedSelection, newDesign, newLayer, type Alignment, type DesignBoard, type DesignDesk, type DesignLayer, type LayerKind } from './designBoard'
import { loadDesign, saveDesign } from './designStorage'
import { decodeDesignImage, designPng, renderDesign, type TextOverflow } from './designRender'
import { packDesign, unpackDesign } from './designArchive'
import { applyDesignLayers, designLayerHint, designLayerItem, layerRanges, layerTextLimit, resolveDesignLayout } from './designLayerAi'
import { StudioObjectAi, studioSelectionSnapshot } from './StudioObjectAi'
import './studio.css'
import './studioDesign.css'

interface Props { workspaceId: string; onInsert(text: string): void }
export interface EmbeddedDesignHandle { flush(): boolean }
export interface EmbeddedStudioDesignProps {
  ref?: Ref<EmbeddedDesignHandle>
  board: DesignBoard
  workspaceId?: string
  initialSelection?: string[]
  textLayerAction?(layerId: string): ReactNode
  drawingCopy?(): { base(): Promise<Uint8Array | undefined>; remember(bytes: Uint8Array): Promise<boolean> }
  linkedLayer?(id: string): boolean
  disabled?: boolean
  onChange(board: DesignBoard, historyGroup?: string): void
  canUndo?: boolean
  canRedo?: boolean
  onUndo?(): void
  onRedo?(): void
}
type DesignEdit = { from: DesignDesk; to: DesignDesk }
type History = { before: DesignEdit[]; after: DesignEdit[]; field?: string; group?: string }
type Gesture = { id: number; startX: number; startY: number; targets: string[]; resizing: boolean; next?: DesignBoard }
const sizes = [['海报', 1080, 1440], ['宽屏', 1920, 1080], ['方形', 1080, 1080], ['竖屏', 1080, 1920]] as const
const alignments = [
  ['left', '左对齐', AlignStartVertical], ['center', '水平居中', AlignCenterVertical], ['right', '右对齐', AlignEndVertical],
  ['top', '顶对齐', AlignStartHorizontal], ['middle', '垂直居中', AlignCenterHorizontal], ['bottom', '底对齐', AlignEndHorizontal],
] as const
const message = (reason: unknown) => reason instanceof Error ? reason.message : '设计操作失败。'
const limit = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

function SelectionActions({ chosen, view, children }: {
  chosen: DesignLayer[]; view: ReturnType<typeof useStudioViewport>; children: ReactNode
}) {
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const area = view.surface.ref.current, node = bar.current
    if (!node || !area) return
    const anchor = unionBoxes(chosen.map(layer => rotatedBoundingBox({
      left: view.style.left + layer.x * view.scale, top: view.style.top + layer.y * view.scale,
      width: layer.width * view.scale, height: layer.height * view.scale, rotation: layer.rotation,
    })))!
    const position = placeQuickBar(anchor, { left: 0, top: 0, right: area.clientWidth, bottom: area.clientHeight },
      { width: node.offsetWidth, height: node.offsetHeight })
    node.style.left = position.left + 'px'
    node.style.top = position.top + 'px'
  }, [chosen, view])
  return <div className="design-selection" ref={bar} role="toolbar" aria-label="选区操作"
    onPointerDown={event => event.stopPropagation()}>{children}</div>
}

function Numeric({ label, value, min = -64000, max = 64000, set }: {
  label: string; value: number; min?: number; max?: number; set(value: number): void
}) {
  const rounded = Math.round(value * 10) / 10
  return <label>{label}<input key={rounded} type="number" min={min} max={max} defaultValue={rounded} aria-label={label}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key !== 'Escape' || e.currentTarget.value === String(rounded)) return
      e.preventDefault(); e.stopPropagation()
      e.currentTarget.value = String(rounded)
      e.currentTarget.select()
    }}
    onBlur={e => {
      const input = e.currentTarget
      if (!input.value || !Number.isFinite(input.valueAsNumber)) { input.value = String(rounded); return }
      const next = limit(Math.round(input.valueAsNumber), min, max)
      if (input.valueAsNumber !== rounded && rounded !== next) set(next)
      else input.value = String(rounded)
    }} /></label>
}

export function StudioDesign(props: Props) {
  return <DesignEditor key={props.workspaceId} local={props} />
}

/** The project owns this board and its history. The editor only owns the
 * current selection, viewport and transient gestures. */
export function EmbeddedStudioDesign(props: EmbeddedStudioDesignProps) {
  return <div className="studio embedded-studio-design">
    <DesignEditor key={props.board.id} embedded={props} />
  </div>
}

function canvasSnapshot(board: DesignBoard, selected: string[]) {
  return '【' + (board.name || '未命名设计') + ' · 画布快照】\n' + designContext(board, selected)
}

function DesignEditor({ local, embedded }: { local: Props; embedded?: never } | { local?: never; embedded: EmbeddedStudioDesignProps }) {
  const workbench = useWorkbenchSurface()
  const surface = embedded ? null : workbench
  const workspaceId = local?.workspaceId ?? embedded?.workspaceId
  const { inspectorHost, studioMenuHost, setStudioTitle } = surface ?? {}
  const [localDesk, setDesk] = useState<DesignDesk>(), [error, setError] = useState(''), [status, setStatus] = useState('正在打开本机设计…')
  const desk = embedded ? { active: embedded.board.id, boards: [embedded.board] } : localDesk
  const [saveError, setSaveError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [exported, setExported] = useState('')
  const [clippedText, setClippedText] = useState<Map<string, TextOverflow>>(() => new Map())
  const [floatingTools, setFloatingTools] = useState(false)
  const [selected, select] = useState<string[]>(() => embedded?.initialSelection ?? []), [preview, setPreview] = useState<DesignBoard>()
  const [hand, setHand] = useState(false), [panel, setPanel] = useState(true)
  const [layersOpen, setLayersOpen] = useState(true), [propertiesOpen, setPropertiesOpen] = useState(true)
  const [busy, setBusy] = useState(false), [images, setImages] = useState(new Map<Blob, HTMLImageElement>())
  const owner = useRef({ revision: 0 }), saveTick = useRef(0), alive = useRef(false)
  const editor = useRef<HTMLElement>(null), composing = useRef(false)
  const [preedit, setPreedit] = useState<{ key: string; text: string }>()
  const canvas = useRef<HTMLCanvasElement>(null), stage = useRef<HTMLDivElement>(null)
  const project = useRef<HTMLInputElement>(null)
  const original = useRef<HTMLInputElement>(null)
  const drawingFile = useRef<HTMLInputElement>(null)
  const [waiting, setWaiting] = useState<File>()
  const fileInput = useRef<HTMLInputElement>(null), textInput = useRef<HTMLTextAreaElement>(null)
  const stack = useRef<History>({ before: [], after: [] }), gesture = useRef<Gesture | undefined>(undefined)
  const board = desk?.boards.find(item => item.id === desk.active), visible = preview ?? board
  const latest = useRef(board)
  latest.current = board
  useImperativeHandle(embedded?.ref, () => ({
    flush() {
      if (busy || gesture.current || composing.current) return false
      const active = editor.current?.ownerDocument.activeElement
      if (active instanceof HTMLInputElement && active.type === 'number' && editor.current?.contains(active)) active.blur()
      stack.current.field = undefined
      return true
    },
  }))
  const canvasReference = surface?.mode === 'studio' && surface.section === 'design' ? surface.canvasReference : null
  useLayoutEffect(() => {
    if (!canvasReference || !board) return
    canvasReference.current = () => canvasSnapshot(board, selected)
    return () => { canvasReference.current = null }
  }, [canvasReference, board, selected])
  const view = useStudioViewport(board?.id, board?.width ?? 1, board?.height ?? 1, {
    editing: () => !!gesture.current, onTap: () => { if (!hand) select([]) },
  })
  const { scale } = view
  const { left, top, width, height } = view.style
  useLayoutEffect(() => {
    const area = view.surface.ref.current, editor = area?.closest<HTMLElement>('.design-editor')
    if (!area || !editor || !board || !studioMenuHost || surface?.inspectorVisible || !area.closest('.workspace-grid[data-nav-collapsed=true]')) {
      setFloatingTools(false)
      return
    }
    // Estimate the full-height fit against the editor, whose height never changes
    // when the row joins/leaves layout. A manual pan or zoom restores the row.
    const gutter = editor.clientWidth < 830 ? 16 : 28
    const fittedWidth = (editor.clientHeight - 2 * gutter) * board.width / board.height
    const centered = Math.abs(width + 2 * left - area.clientWidth) < 1
      && Math.abs(height + 2 * top - area.clientHeight) < 1 && Math.abs(top - gutter) < 1
    setFloatingTools(centered && editor.clientHeight >= 340 && editor.clientWidth >= fittedWidth + 212)
  }, [left, top, width, height, board?.width, board?.height, studioMenuHost, surface?.inspectorVisible])
  useEffect(() => {
    if (!exported) return
    const timer = window.setTimeout(() => setExported(''), 3000)
    return () => window.clearTimeout(timer)
  }, [exported])
  useLayoutEffect(() => {
    if (board) setStudioTitle?.(board.name || '未命名设计')
  }, [setStudioTitle, board?.name])

  useEffect(() => {
    let active = true
    alive.current = true
    if (local) void loadDesign(local.workspaceId).then(value => {
      if (!active) return
      owner.current.revision = value.revision
      setDesk(value.desk); setStatus(value.revision ? '已从本机恢复' : '可编辑示例 · 修改后自动保存')
    }).catch(reason => { if (active) { setError(message(reason)); setStatus('') } })
    return () => { active = false; alive.current = false }
  }, [local?.workspaceId, loadAttempt])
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
    if (!canvas.current || !visible) return
    const clipped = renderDesign(canvas.current, visible, images,
      Math.min(scale * window.devicePixelRatio, 2400 / Math.max(visible.width, visible.height)))
    setClippedText(prev => prev.size === clipped.size && [...clipped].every(([id, value]) => prev.get(id) === value) ? prev : clipped)
  }, [visible, scale, images])

  if (!desk || !board || !visible) return <div className="design-loading">
    {error && <DismissibleError message={error} onDismiss={() => setError('')}/>}
    {status ? <span role="status">{status}</span> : <button type="button" onClick={() => {
      setError(''); setStatus('正在打开本机设计…'); setLoadAttempt(n => n + 1)
    }}>重新打开设计</button>}
  </div>
  const chosen = visible.layers.filter(l => selected.includes(l.id)), single = chosen.length === 1 ? chosen[0] : undefined
  const overflow = single && clippedText.get(single.id)
  const editable = chosen.filter(l => !l.locked)
  const opacity = Math.round((editable[0]?.opacity ?? 1) * 100)
  const drawing = !!preview
  const put = (next: DesignDesk) => {
    if (!local) return
    setDesk(next); setError(''); setExported(''); setStatus('正在保存…')
    const tick = ++saveTick.current
    void saveDesign(local.workspaceId, owner.current, next).then(() => {
      if (alive.current && tick === saveTick.current) { setSaveError(''); setStatus('已保存在本机') }
    }).catch(reason => { if (alive.current && tick === saveTick.current) { setStatus('尚未保存'); setSaveError(message(reason)) } })
  }
  const commit = (next: DesignDesk, field?: string) => {
    const history = stack.current
    if (embedded) {
      if (embedded.disabled) return
      if (!field || history.field !== field) history.group = field ? crypto.randomUUID() : undefined
      history.field = field
      setError('')
      embedded.onChange(next.boards[0], history.group)
      return
    }
    const last = history.before.at(-1)
    if (last && field && field === history.field) last.to = next
    else history.before = [...history.before.slice(-59), { from: desk, to: next }]
    history.field = field; history.after = []
    put(next)
  }
  const update = (patch: Partial<DesignBoard>, field?: string) => {
    if (embedded && (Object.keys(patch) as Array<keyof DesignBoard>).every(key => {
      if (key !== 'layers') return patch[key] === board[key]
      return patch.layers?.length === board.layers.length && patch.layers.every((layer, i) => {
        const previous = board.layers[i]
        return previous === layer || (Object.keys(layer) as Array<keyof DesignLayer>).every(name => previous[name] === layer[name])
      })
    })) return
    commit({ ...desk, boards: desk.boards.map(item => item === board ? { ...item, ...patch } : item) }, field)
  }
  const layers = (values: DesignLayer[], field?: string) => update({ layers: values }, field)
  const patch = (edits: Partial<DesignLayer>, field?: string) =>
    layers(board.layers.map(l => selected.includes(l.id) && !l.locked ? { ...l, ...edits } : l), field && selected.join(',') + field)
  const undo = (redo = false) => {
    if (busy || gesture.current) return
    if (embedded) {
      stack.current.field = undefined
      if (redo && embedded.canRedo) embedded.onRedo?.()
      if (!redo && embedded.canUndo) embedded.onUndo?.()
      return
    }
    const history = stack.current, edit = (redo ? history.after : history.before).pop()
    if (!edit) return
    const next = redo ? edit.to : edit.from
    history.field = undefined; (redo ? history.before : history.after).push(edit)
    if (next.active !== desk.active) select([])
    else select(selected.filter(id => next.boards.find(b => b.id === next.active)?.layers.some(l => l.id === id)))
    put(next)
  }
  const switchTo = (active: string, boards?: DesignBoard[]) => {
    select([])
    if (boards) commit({ active, boards })
    else {
      // Navigation persists the open board but is not an edit or a redo barrier.
      stack.current.field = undefined
      put({ ...desk, active })
    }
  }
  const create = (example: boolean) => {
    const next = newDesign(example)
    switchTo(next.id, [...desk.boards, next])
  }
  const append = (items: DesignLayer[]) => {
    layers([...board.layers, ...items]); select(items.map(l => l.id))
  }
  const showProperties = (editText = false) => {
    if (!inspectorHost) setPanel(true)
    else if (!surface?.inspectorVisible) surface?.showInspector?.()
    setPropertiesOpen(true)
    if (editText) requestAnimationFrame(() => {
      textInput.current?.focus()
      textInput.current?.select()
    })
  }
  const insert = (type: LayerKind) => {
    setHand(false)
    const width = board.width * (type === 'text' ? .62 : .32), height = type === 'text' ? board.height * .2 : Math.min(width, board.height * .42)
    append([newLayer(type, { width, height, fontSize: Math.max(1, Math.round(board.width / 20)), x: (board.width - width) / 2, y: (board.height - height) / 2 })])
    if (type === 'text') showProperties(true)
  }
  const imageLayer = (name: string, image: Blob, originalWidth: number, originalHeight: number, index = 0) => {
    const ratio = Math.min(board.width * .65 / originalWidth, board.height * .65 / originalHeight, 1)
    const width = originalWidth * ratio, height = originalHeight * ratio
    return newLayer('image', { name, image, width, height,
      x: (board.width - width) / 2 + index % 5 * board.width * .025, y: (board.height - height) / 2 + index % 5 * board.height * .025 })
  }
  const beginFileAction = () => {
    setBusy(true); setError(''); setExported('')
  }
  const addImages = async (files: File[], replace?: string) => {
    if (!files.length || busy || gesture.current) return
    beginFileAction()
    try {
      const entries: DesignLayer[] = [], cache = new Map(images)
      for (const [i, file] of files.entries()) {
        if (!file.size || file.size > 32 * 1024 * 1024) throw new Error('请选择单张不超过 32 MB 的图片。')
        const image = new Blob([await file.arrayBuffer()], { type: file.type })
        const decoded = await decodeDesignImage(image)
        if (!alive.current) return
        cache.set(image, decoded)
        entries.push(imageLayer(file.name, image, decoded.naturalWidth, decoded.naturalHeight, i))
      }
      setImages(cache)
      if (replace) layers(board.layers.map(layer => layer.id === replace ? { ...layer, image: entries[0].image, source: undefined } : layer))
      else append(entries)
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const duplicate = () => {
    if (!chosen.length) return
    // Keep the usual diagonal step, but a wide banner can be shorter than that step.
    const offset = Math.max(1, Math.round(Math.min(board.width * .02, board.height * .05)))
    append(cloneLayers(chosen, offset))
  }
  const remove = () => {
    if (!editable.length) return
    layers(board.layers.filter(l => !editable.includes(l)))
    select([])
    stage.current?.focus({ preventScroll: true })
  }
  const move = (direction: number) => {
    const next = [...board.layers]
    for (let i = direction > 0 ? next.length - 2 : 1; i >= 0 && i < next.length; i -= direction) {
      if (editable.includes(next[i]) && !editable.includes(next[i + direction])) [next[i], next[i + direction]] = [next[i + direction], next[i]]
    }
    if (next.some((layer, i) => layer !== board.layers[i])) layers(next)
  }
  const align = (mode: Alignment) => layers(alignLayers(board, selected, mode))
  const choose = (layer: DesignLayer, toggle: boolean, isolate: boolean) => {
    const targets = groupedSelection(board.layers, layer, isolate)
    const ids = !toggle ? targets : targets.every(id => selected.includes(id))
      ? selected.filter(id => !targets.includes(id)) : [...new Set([...selected, ...targets])]
    select(ids); return ids
  }
  const begin = (e: PointerEvent<HTMLDivElement>, layer: DesignLayer, resizing: boolean) => {
    if (busy || e.button || !e.isPrimary || gesture.current) return
    e.stopPropagation(); e.preventDefault()
    stage.current?.focus({ preventScroll: true })
    const toggle = !resizing && (e.shiftKey || e.metaKey || e.ctrlKey)
    const targets = selected.includes(layer.id) && !toggle && !e.altKey ? selected : choose(layer, toggle, e.altKey)
    if (toggle || layer.locked || !targets.length) return
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, targets, resizing }
  }
  const movePointer = (e: PointerEvent) => {
    const pointer = gesture.current
    if (!pointer || pointer.id !== e.pointerId) return
    const dx = (e.clientX - pointer.startX) / scale, dy = (e.clientY - pointer.startY) / scale
    // Focusing the stage can commit a numeric input. Use the committed board,
    // never the pointer-down closure or a previous transient preview.
    pointer.next = { ...board, layers: board.layers.map(l => {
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
  const drawingBytes = async (file: File) => {
    if (file.size > designArchiveLimit) throw new Error(designArchiveTooLarge)
    return new Uint8Array(await file.arrayBuffer())
  }
  const importProject = async (file: File, preserveIds = false) => {
    if (busy || gesture.current) return
    beginFileAction()
    try {
      const svg = /\.(zip|svg)$/i.test(file.name)
        ? (await import('./designSvg')).readDesignSvg(await drawingBytes(file)) : undefined
      const loaded = svg ? { ...svg.board, id: crypto.randomUUID(), layers: cloneLayers(svg.board.layers, 0, true) }
        : await unpackDesign(file, { preserveIds })
      const existing = desk.boards.find(item => item.id === loaded.id)
      if (existing && !window.confirm('本机已有同一画板「' + existing.name + '」。用文件中的版本替换本机画板？本次操作可以撤销。')) return
      const cache = new Map<Blob, HTMLImageElement>()
      for (const layer of loaded.layers) {
        if (layer.image && !cache.has(layer.image)) cache.set(layer.image, await decodeDesignImage(layer.image))
        if (!alive.current) return
      }
      if (alive.current) {
        setImages(cache)
        switchTo(loaded.id, existing ? desk.boards.map(item => item === existing ? loaded : item) : [...desk.boards, loaded])
        if (svg?.issues.length) setError('未载入的内容：' + svg.issues.join(' '))
      }
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const exportSvg = async () => {
    beginFileAction()
    try {
      const copy = embedded?.drawingCopy?.()
      const bytes = await (await import('./designSvg')).exportDesignSvg(board)
      const saved = await window.desktopAPI.exportBinary({ extension: 'zip', bytes,
        suggestedName: (board.name || '画板').replace(/[\\/:*?"<>|]/g, '_') + '-SVG.zip' })
      if (!saved) return
      if (copy && !await copy.remember(bytes)) setError('请保留本次 SVG 素材包，合回时需补选。')
      setExported('已导出 SVG 和相对路径图片')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const receiveSvg = async (file: File) => {
    if (busy || gesture.current || !embedded?.drawingCopy) return
    beginFileAction()
    try {
      const base = waiting ? await drawingBytes(file) : await embedded.drawingCopy().base()
      if (!base) {
        setWaiting(file); setError('未找到唯一取出稿，请补选交给对方的 SVG 素材包。')
        return
      }
      const { mergeDesignSvg } = await import('./designSvg')
      const result = await mergeDesignSvg(board, base, await drawingBytes(waiting ?? file), embedded.linkedLayer)
      for (const image of new Set(result.layers.map(layer => layer.image))) {
        if (image && !images.has(image)) await decodeDesignImage(image)
      }
      if (!alive.current || latest.current !== board) throw new Error('画板已变化，请重新选择回件。')
      setWaiting(undefined)
      if (result.changes.length) {
        layers(result.layers)
        setExported('已合回 ' + result.changes.length + ' 个图层，可撤销。')
      } else if (!result.issues.length) setExported('画板无需更新。')
      if (result.issues.length) setError(result.issues.join(' '))
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const exportProject = async () => {
    beginFileAction()
    try {
      const bytes = await packDesign(board)
      const saved = await window.desktopAPI.exportBinary({ extension: 'json', bytes,
        suggestedName: (board.name || '画布').replace(/[\\/:*?"<>|]/g, '_') + '.design.json' })
      if (saved) setExported('已导出含全部图层和图片的设计文件')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const exportPng = async () => {
    beginFileAction()
    try {
      const blob = await designPng(board, images)
      const saved = await window.desktopAPI.exportBinary({ extension: 'png', suggestedName: blob.name,
        bytes: new Uint8Array(await blob.arrayBuffer()) })
      if (saved) setExported('已导出 PNG')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const input = (target: EventTarget) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
  const textField = (key: string, value: string, change: (text: string) => void) => ({
    value: preedit?.key === key ? preedit.text : value,
    onCompositionStart: () => { if (embedded) composing.current = true },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!embedded) return
      composing.current = false
      setPreedit(undefined)
      if (event.currentTarget.value !== value) change(event.currentTarget.value)
    },
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = event.currentTarget.value
      if (composing.current) setPreedit({ key, text })
      else if (text !== value) change(text)
    },
  })
  const haveGroup = chosen.some(layer => !!layer.group)
  const panelVisible = inspectorHost ? !!surface?.inspectorVisible : panel
  const dimensions = `${visible.width} × ${visible.height} px`
  const feedback = busy ? '处理中…' : saveError ? '尚未保存' : status
  const target = { scope: `${workspaceId}:${board.id}`, label: '设计图层', items: editable.map(designLayerItem) }
  const locked = chosen.length - editable.length
  const insertDraft = (selectionOnly: boolean) => {
    try {
      local?.onInsert(selectionOnly ? studioSelectionSnapshot(locked ? {
        ...target, items: chosen.map(layer => ({ ...designLayerItem(layer), context: { locked: layer.locked } })),
      } : target) : canvasSnapshot(board, selected))
    } catch (reason) { setError(message(reason)) }
  }
  const designActions = <>
    <button type="button" onClick={() => create(false)}><Plus size={15}/>新画布</button>
    <button type="button" title="复制为独立设计" onClick={() => {
      const copy = { ...board, id: crypto.randomUUID(), name: board.name + ' · 副本', layers: cloneLayers(board.layers, 0, true) }
      switchTo(copy.id, [...desk.boards, copy])
    }}><Copy size={15}/>另建副本</button>
  </>
  const manageDesign = <>
    <button type="button" onClick={() => create(true)}>使用海报示例</button>
    <button type="button" disabled={desk.boards.length < 2} onClick={() => {
      if (!window.confirm('将此设计从本机移除？本次操作可以撤销。')) return
      const keep = desk.boards.filter(item => item !== board)
      switchTo(keep[0].id, keep)
    }}>移除此设计</button>
  </>
  const svgFiles = <>
    <button type="button" disabled={drawing} title="打包标准 SVG 和原始图片，含隐藏图层" onClick={() => void exportSvg()}><FileDown size={15}/>导出 SVG 素材包</button>
    {embedded?.drawingCopy && <button type="button" disabled={drawing} title="选择改后的 SVG 素材包，合回原画板的图层改动"
      onClick={() => drawingFile.current?.click()}><FileUp size={15}/>{waiting ? '补选取出稿' : '合回 SVG 图层'}</button>}
    {waiting && <button type="button" onClick={() => { setWaiting(undefined); setError('') }}>取消合回</button>}
  </>
  const files = <>
    <button type="button" title="导入设计文件、SVG 或 SVG 素材包，作为独立副本" onClick={() => project.current?.click()}><FileUp size={15}/>导入设计</button>
    <button type="button" title="保留画板和图层标识，便于导出后更新原工程" onClick={() => original.current?.click()}><FileUp size={15}/>打开设计原件</button>
    <button type="button" title="包含全部可编辑图层、隐藏图层及原始图片" onClick={() => void exportProject()}><FileDown size={15}/>导出可编辑设计</button>
    {svgFiles}
  </>
  const reference = <button type="button" disabled={drawing} title="把整个画布的图层坐标、文字、名称和样式加入草稿，不包含图片文件"
    onClick={() => insertDraft(false)}><Sparkles size={15}/>引用到消息</button>
  const tools = <>
    <button type="button" title="选择对象" aria-label="选择对象" aria-pressed={!hand && !view.space} onClick={() => setHand(false)}><MousePointer2 size={16}/></button>
    <button type="button" title="平移画布（空格）" aria-label="平移画布" aria-pressed={hand || view.space} onClick={() => setHand(true)}><Hand size={16}/></button>
  </>
  const insertions = <>
    <button type="button" title="插入图片，也可拖入或粘贴" aria-label="插入图片" onClick={() => fileInput.current?.click()}><ImagePlus size={16}/><span>图片</span></button>
    <button type="button" title="插入文字" aria-label="文字" onClick={() => insert('text')}><Type size={16}/><span>文字</span></button>
  </>
  const shapes = <>
    <button type="button" title="插入矩形" aria-label="矩形" onClick={() => insert('rectangle')}><Square size={15}/><span>矩形</span></button>
    <button type="button" title="插入椭圆" aria-label="椭圆" onClick={() => insert('ellipse')}><Circle size={15}/><span>椭圆</span></button>
  </>
  const textFormat = single?.type === 'text' && <div className="design-row design-text-format">
    <Numeric label="字号" {...layerRanges.fontSize} value={single.fontSize} set={fontSize => patch({ fontSize })}/>
    <button type="button" aria-pressed={single.bold} onClick={() => patch({ bold: !single.bold })}>粗体</button>
    <select aria-label="文本对齐" value={single.align} onChange={e => patch({ align: e.target.value as DesignLayer['align'] })}>
      <option value="left">居左</option><option value="center">居中</option><option value="right">居右</option>
    </select>
  </div>
  const formatting = !!studioMenuHost && !!textFormat && !single?.locked
  const historyButtons = <>
    <button type="button" disabled={embedded ? !embedded.canUndo : !stack.current.before.length} aria-label="撤销设计" title="撤销设计（Ctrl+Z）" onClick={() => undo()}><Undo2 size={16}/></button>
    <button type="button" disabled={embedded ? !embedded.canRedo : !stack.current.after.length} aria-label="重做设计" title="重做设计（Ctrl+Y）" onClick={() => undo(true)}><Redo2 size={16}/></button>
  </>
  const zoomButtons = <>
    <button type="button" title="适应画布并居中（0）" aria-label="适应画布并居中" onClick={view.reset}><Focus size={16}/></button>
    <button type="button" aria-label="缩小画布" title="缩小画布" onClick={() => view.zoom(1 / 1.25)}><Minus size={15}/></button>
    <StudioPopover label="画布缩放" title={dimensions} className="design-zoom" button={<>{Math.round(scale * 100)}%<ChevronDown size={12}/></>}>
      <span>{dimensions}</span>
      <button type="button" onClick={view.reset}>适应画布并居中</button>
      {[.5, 1, 2].map(ratio => <button type="button" key={ratio} onClick={() => view.zoom(ratio / scale)}>{ratio * 100}%</button>)}
    </StudioPopover>
    <button type="button" aria-label="放大画布" title="放大画布" onClick={() => view.zoom(1.25)}><Plus size={15}/></button>
  </>
  const layerButton = <button type="button" className="studio-inspector-toggle" aria-label="图层" aria-pressed={panelVisible} title="显示或收起图层与属性"
      onClick={inspectorHost ? surface?.toggleInspector : () => setPanel(!panel)}><Layers size={16}/><span>图层</span></button>
  const exportButton = <button type="button" className="studio-run" title="导出 PNG" aria-label="导出 PNG" disabled={drawing}
    onClick={() => void exportPng()}><Download size={15}/>导出</button>
  const inspector = <aside className="design-panel" aria-label="图层与属性" inert={busy || undefined} hidden={!inspectorHost && !panel}>
    <div className="design-panel-title">
      <button type="button" aria-expanded={layersOpen} onClick={() => setLayersOpen(!layersOpen)}>
        {layersOpen ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}图层 {board.layers.length}
      </button>
      <span>Shift 多选 · Alt 单选</span>
    </div>
    <div className="design-layers" hidden={!layersOpen}>
      {[...board.layers].reverse().map(layer => <div key={layer.id} data-active={selected.includes(layer.id)}>
        <button type="button" aria-label={layer.hidden ? '显示 ' + layer.name : '隐藏 ' + layer.name} onClick={() => layers(board.layers.map(l => l === layer ? { ...l, hidden: !l.hidden } : l))}>
          {layer.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}
        </button>
        <button type="button" onClick={e => {
          choose(layer, e.shiftKey || e.ctrlKey || e.metaKey, e.altKey)
          showProperties()
        }} title={layer.name}>
          {layer.group && <Group size={13}/>}<span>{layer.name || '未命名图层'}</span>
        </button>
        <button type="button" aria-label={layer.locked ? '解锁 ' + layer.name : '锁定 ' + layer.name} onClick={() => layers(board.layers.map(l => l === layer ? { ...l, locked: !l.locked } : l))}>
          {layer.locked ? <Lock size={14}/> : <LockOpen size={14}/>}
        </button>
      </div>)}
    </div>
    <div className="design-panel-title">
      <button type="button" aria-expanded={propertiesOpen} onClick={() => setPropertiesOpen(!propertiesOpen)}>
        {propertiesOpen ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
        {chosen.length ? `图层属性 · ${chosen.length}` : '画布属性'}
      </button>
      {!!chosen.length && <button type="button" onClick={() => { select([]); setPropertiesOpen(true) }}>画布设置</button>}
    </div>
    <div className="design-properties" hidden={!propertiesOpen}>
      {embedded && single?.type === 'image' && !single.locked && <label className="design-image-replace">
        <ImagePlus size={15}/>替换图片
        <input type="file" accept="image/png,image/jpeg,image/webp,image/avif" aria-label="替换图片" onChange={e => {
          void addImages(Array.from(e.target.files ?? []), single.id); e.target.value = ''
        }}/>
      </label>}
      {(!chosen.length || single?.type === 'image' && !single.locked) && <WorkspaceImagePicker
        key={JSON.stringify([board.id, single?.id])} workspaceId={workspaceId} source={single?.image}
        label={single ? '从图片成果替换此图层' : '从图片成果插入图层'} apply={({ bytes, meta }) => {
          if (busy || gesture.current) throw new Error('请先结束当前设计操作。')
          const image = new Blob([Uint8Array.from(bytes)], { type: meta.mimeType })
          if (single) patch({ image, source: meta.source })
          else append([{ ...imageLayer(meta.filename, image, meta.width!, meta.height!), source: meta.source }])
        }} />}
      {single?.type === 'image' && single.source && <details className="design-image-source">
        <summary>图片来源</summary>
        <div>{assetSourceDetail(single.source)}</div>
      </details>}
      {!chosen.length && <>
        <input aria-label="设计名称" {...textField('board', board.name, name => update({ name }, 'name'))}/>
        <div className="design-grid">
          <Numeric label="画布宽" value={board.width} min={16} max={6144} set={width => update({ width })}/>
          <Numeric label="画布高" value={board.height} min={16} max={6144} set={height => update({ height })}/>
        </div>
        <div className="design-row design-sizes">{sizes.map(([label, width, height]) => <button type="button" key={label} aria-pressed={board.width === width && board.height === height} title={`${width} × ${height}`} onClick={() => update({ width, height })}>{label}</button>)}</div>
        <div className="design-row"><label>底色<input type="color" value={board.background} onChange={e => update({ background: e.target.value, transparent: false }, 'background')}/></label>
          <label><input type="checkbox" checked={board.transparent} onChange={e => update({ transparent: e.target.checked })}/>透明背景</label></div>
        {local && !studioMenuHost && <>
          <div className="design-row" style={{ flexWrap: 'wrap' }}>{files}</div>
          <div className="design-row">{manageDesign}</div>
          <span className="design-status" role="status">{feedback}</span>
        </>}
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
            <input aria-label="图层名称" {...textField('name:' + single.id, single.name, name => patch({ name }, 'name'))}/>
            {single.type === 'text' && <>
              <textarea ref={textInput} rows={2} maxLength={layerTextLimit} aria-label="图层文字" {...textField('text:' + single.id, single.text, text => patch({ text }, 'text'))}/>
              {embedded?.textLayerAction?.(single.id)}
              {overflow && <div className="design-overflow">
                <span role="status">{overflow === 'corner' ? '文字靠近圆角，可能被裁切。可减小圆角或调整对齐。'
                  : '文字超出图层，导出会裁切。'}{overflow === 'manual' && '可增大宽高或减小字号。'}</span>
                {typeof overflow === 'number' && <button type="button" onClick={() => patch({ height: overflow })}>增高至 {overflow} px</button>}
              </div>}
              {!formatting && textFormat}
            </>}
            <div className="design-grid">
              {(['x', 'y', 'width', 'height', 'rotation', 'radius'] as const).map((key, i) => <Numeric key={key} value={single[key]} label={['X', 'Y', '宽', '高', '旋转', '圆角'][i]}
                {...layerRanges[key]} set={value => patch({ [key]: value })}/>)}
            </div>
          </>}
          <div className="design-row design-appearance">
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
          <label>不透明度<input type="range" min={0} max={100} value={opacity} aria-valuetext={opacity + '%'}
            onPointerDown={() => { stack.current.field = undefined }}
            onChange={e => patch({ opacity: Number(e.target.value) / 100 }, 'opacity')}/>
            <span aria-hidden="true" style={{ minWidth: 'calc(3ch + 1em)', textAlign: 'right' }}>{opacity}%</span>
          </label>
          <div className="design-row">{alignments.map(([key, label, Icon]) =>
            <button key={key} title={label} aria-label={label} type="button" onClick={() => align(key)}><Icon size={15}/></button>)}</div>
          {editable.length >= 3 && <div className="design-row">
            <button type="button" onClick={() => align('spaceX')}>水平等距</button><button type="button" onClick={() => align('spaceY')}>垂直等距</button>
          </div>}
        </fieldset>
      </>}
    </div>
  </aside>
  return <section ref={editor} className="design-editor" aria-label="多图层设计" inert={busy || embedded?.disabled || undefined}
    onBlur={() => { stack.current.field = undefined }}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
    onDrop={e => { e.preventDefault(); e.stopPropagation(); void addImages(Array.from(e.dataTransfer.files)) }}
    onPaste={e => { if (!input(e.target) && e.clipboardData.files.length) { e.preventDefault(); void addImages(Array.from(e.clipboardData.files)) } }}
    onKeyDown={event => {
      if ((event.target as Element).closest('[contenteditable], dialog.studio-object-ai') || event.nativeEvent.isComposing || busy) return
      const key = event.key.toLowerCase(), command = event.ctrlKey || event.metaKey, n = event.shiftKey ? 10 : 1
      // Native undo on a closed property selector can revert the last textarea edit instead.
      const propertyHistory = command && (key === 'z' || key === 'y') && (
        event.target instanceof HTMLInputElement && event.target.type === 'range'
        || event.target instanceof HTMLSelectElement && !event.target.matches(':open')
          && event.target.closest('.design-text-format, .design-properties')
      )
      if (input(event.target) && !propertyHistory) return
      if (gesture.current && key !== 'escape') return
      if (command && key === 'z') undo(event.shiftKey)
      else if (command && key === 'y') undo(true)
      else if (command && key === 'd') duplicate()
      else if (command && key === 'a') select(board.layers.filter(l => !l.hidden).map(l => l.id))
      else if (key === 'escape') {
        if (embedded && !selected.length && !gesture.current) return
        finish(true); select([])
      }
      else if (key === 'delete' || key === 'backspace') remove()
      else if (key.startsWith('arrow') && editable.length) layers(board.layers.map(l => editable.includes(l) ? { ...l,
        x: l.x + (key === 'arrowright' ? n : key === 'arrowleft' ? -n : 0), y: l.y + (key === 'arrowdown' ? n : key === 'arrowup' ? -n : 0) } : l), 'nudge' + selected.join(','))
      else return
      event.preventDefault(); event.stopPropagation()
    }}>
    <input ref={fileInput} type="file" multiple hidden aria-label="导入设计图片" accept="image/png,image/jpeg,image/webp,image/avif"
      onChange={e => { void addImages(Array.from(e.target.files ?? [])); e.target.value = '' }} />
    {embedded && <input ref={drawingFile} type="file" aria-label="选择 SVG 素材包" hidden accept=".zip,.svg" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''
      if (file) void receiveSvg(file)
    }} />}
    {local && <input ref={project} type="file" aria-label="打开设计文件" hidden accept=".json,.svg,.zip" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''
      if (file) void importProject(file)
    }} />}
    {local && <input ref={original} type="file" aria-label="选择设计原件" hidden accept=".json" onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''
      if (file) void importProject(file, true)
    }} />}
    {studioMenuHost && createPortal(<StudioPopover label="切换设计" className="design-switch" disabled={busy || drawing}
      title={`切换设计 · ${feedback}`} button={<>
        <ChevronDown size={14}/>
        <span role="status" className="design-save" data-unsaved={!!saveError} aria-label={feedback}>
          {saveError ? '!' : status === '正在保存…' ? '•' : status === '已保存在本机' ? <Check size={10} strokeWidth={3}/> : null}
        </span>
      </>}>
      <span className="design-status">{feedback}</span>
      <div className="design-list">
        {desk.boards.map(item => <button type="button" key={item.id} aria-pressed={item.id === board.id}
          title={item.name || '未命名设计'} onClick={() => { if (item !== board) switchTo(item.id) }}>
          <span>{item.name || '未命名设计'}</span>{item === board && <Check size={15}/>}
        </button>)}
      </div>
      {designActions}
      <div className="design-manage">{manageDesign}</div>
    </StudioPopover>, studioMenuHost)}
    {!floatingTools && <StudioToolbar className="design-toolbar" groups={[
      ...studioMenuHost || embedded ? [] : [{ id: 'switch', priority: 2, content: <>
        <select aria-label="切换设计" title={board.name} value={board.id} onChange={e => switchTo(e.target.value)}>
          {desk.boards.map(item => <option key={item.id} value={item.id}>{item.name || '未命名设计'}</option>)}
        </select>
        {designActions}
      </> }],
      { id: 'history', content: historyButtons },
      { id: 'tools', priority: 7, content: tools },
      { id: 'insert', priority: 5, content: insertions },
      formatting ? { id: 'format', priority: 8, content: textFormat } : { id: 'shapes', priority: 3, content: shapes },
      ...studioMenuHost || embedded ? [] : [{ id: 'reference', priority: 1, content: reference }],
      { id: 'zoom', priority: 6, right: true, content: zoomButtons },
      { id: 'layers', right: true, content: layerButton },
    ]} more={embedded ? svgFiles : studioMenuHost && <>{formatting && shapes}{reference}{files}</>} primary={exportButton}/>}
    <div className="design-main">
      <div className="design-area" {...view.surface} data-hand={hand || view.space} title="拖动平移 · 滚轮缩放 · 按 0 居中">
        <div tabIndex={-1} ref={stage} className="design-stage" aria-label="设计画布" style={view.style}
          onPointerMove={movePointer} onPointerUp={event => { if (gesture.current?.id === event.pointerId) finish() }}
          onPointerCancel={event => { if (gesture.current?.id === event.pointerId) finish(true) }}
          onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) finish(true) }}>
          <canvas ref={canvas}/>
          {visible.layers.filter(l => !l.hidden).map(l => <div key={l.id} className="design-hit" data-selected={selected.includes(l.id)}
            data-locked={l.locked} data-layer-id={l.id} title={l.name} style={{ left: l.x * scale, top: l.y * scale, width: l.width * scale,
              height: l.height * scale, transform: `rotate(${l.rotation}deg)`,
              borderRadius: l.type === 'ellipse' ? '50%' : l.radius * scale }}
            onDoubleClick={() => { select([l.id]); showProperties(l.type === 'text') }}
            onPointerDown={e => begin(e, l, false)}>
            {!l.locked && single?.id === l.id && <div className="design-resize" title="拖动调整大小，Shift 保持比例" onPointerDown={e => begin(e, l, true)}/>}
          </div>)}
        </div>
        {floatingTools && <>
          <div className="design-float-tools" role="toolbar" aria-label="画布工具" onPointerDown={e => e.stopPropagation()}>
            {tools}<hr/>{insertions}{shapes}<hr/>{historyButtons}
          </div>
          <div className="design-float-actions design-toolbar" role="toolbar" aria-label="设计操作" onPointerDown={e => e.stopPropagation()}>
            {exportButton}
            <div className="design-float-menus">{layerButton}
              <StudioPopover label="更多" button={<Ellipsis size={17}/>}>
                <div className="studio-tool-group" data-group="more">{formatting && textFormat}{reference}{files}</div>
              </StudioPopover>
            </div>
            <hr/>{zoomButtons}
          </div>
        </>}
        {local && !!chosen.length && !drawing && <SelectionActions chosen={chosen} view={view}>
          <span>{chosen.length} 个图层{locked > 0 && ` · ${locked} 个已锁定`}</span>
          <StudioObjectAi tool="design" {...target} hint={designLayerHint(board)} disabled={busy || !editable.length}
            resolve={(changes, intent) => resolveDesignLayout(board, editable, changes, intent)}
            apply={changes => {
              if (busy || gesture.current) throw new Error('请先结束当前设计操作。')
              layers(applyDesignLayers(board, editable, changes))
            }}/>
          <button type="button" disabled={busy} title="引用所选图层的文字和属性，图片仅含名称" onClick={() => insertDraft(true)}>
            <MessageSquarePlus size={14}/>加入对话
          </button>
          <button type="button" disabled={busy} onClick={duplicate} title="复制所选图层（Ctrl+D）"><Copy size={14}/>复制</button>
          <button type="button" disabled={busy || !editable.length} onClick={remove} title="删除未锁定的所选图层（Delete）"><Trash2 size={14}/>删除</button>
        </SelectionActions>}
      </div>
      {inspectorHost ? createPortal(inspector, inspectorHost) : inspector}
      {(error || saveError || busy || exported) && <div className="design-notice">
        {saveError && <DismissibleError message={saveError}>
          <span>尚未保存</span>
          <button type="button" onClick={() => put(desk)}>重试保存</button>
          <button type="button" onClick={() => void exportProject()}>导出副本</button>
        </DismissibleError>}
        {error && <DismissibleError message={error} onDismiss={() => setError('')}/>}
        {(busy || exported) && <span role="status">{busy ? '处理中…' : exported}</span>}
      </div>}
    </div>
  </section>
}
