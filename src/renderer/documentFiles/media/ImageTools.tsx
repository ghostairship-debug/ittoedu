import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FlipHorizontal2, FlipVertical2 } from 'lucide-react'
import { FitRow } from '../../ui/FitRow'
import { maxEditedImagePixels, maxPlacedImageBytes, type MediaFileOperation, type MediaPoint, type MediaRectangle } from '../../../shared/workbench/mediaFiles'
import './imageTools.css'

export type GestureMode = 'select' | 'ai' | 'crop' | 'rectangle' | 'ink' | 'highlight' | 'mosaic' | 'place' | 'caption' | 'adjust' | 'expand' | 'brighten' | 'recolor' | 'resample'
type Size = { width: number; height: number }
type ImagePayload = { bytes: Uint8Array<ArrayBuffer>; url: string }
type Fit = Extract<MediaFileOperation, { type: 'image.place' }>['fit']
const tools = [['recolor', '换色'], ['resample', '重采样'], ['brighten', '局部调亮'], ['adjust', '调色'], ['mosaic', '马赛克'], ['expand', '扩边'], ['place', '叠加图片'], ['caption', '文字']] as const

// Rasterize with local fonts once. Preview, undo, Save As and cold reopen use the same pixels.
export function renderCaption(text: string, color: string, bold: boolean): ImagePayload | undefined {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
  if (!ctx || !text.trim()) return
  const font = (size: number) => `${bold ? 700 : 400} ${size}px system-ui, sans-serif`
  ctx.font = font(128)
  const size = Math.min(128, Math.floor(128 * 4000 / Math.max(1, ctx.measureText(text).width)))
  ctx.font = font(size)
  canvas.width = Math.ceil(ctx.measureText(text).width + size * .3)
  canvas.height = Math.ceil(size * 1.4)
  ctx.font = font(size); ctx.fillStyle = color; ctx.textBaseline = 'middle'
  ctx.fillText(text, size * .15, canvas.height / 2)
  const url = canvas.toDataURL('image/png')
  return { bytes: Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0)), url }
}

export function Adjustments({ apply, disabled }: { apply(op: MediaFileOperation): void; disabled: boolean }) {
  const initial = { brightness: 100, contrast: 100, saturation: 100, hue: 0 }
  const [values, setValues] = useState(initial)
  const labels = { brightness: '亮度', contrast: '对比度', saturation: '饱和度', hue: '色相' }
  const keys = Object.keys(initial) as (keyof typeof initial)[]
  const unchanged = keys.every(key => values[key] === initial[key])
  return <>
    {keys.map(key => <label key={key}>{labels[key]}<input type="range" aria-label={labels[key]} disabled={disabled}
      min={key === 'hue' ? -180 : 0} max={key === 'hue' ? 180 : 200} value={values[key]}
      onChange={e => setValues({ ...values, [key]: Number(e.target.value) })} />
      <output>{values[key]}{key === 'hue' ? '°' : '%'}</output></label>)}
    <button type="button" disabled={disabled || unchanged} onClick={() => setValues(initial)}>重置参数</button>
    <button type="button" disabled={disabled || unchanged} onClick={() => {
      apply({ type: 'image.adjust', brightness: values.brightness / 100, contrast: values.contrast / 100, saturation: values.saturation / 100, hue: values.hue })
      setValues(initial)
    }}>应用调色</button>
  </>
}

export function Expand({ apply, disabled, size }: { apply(op: MediaFileOperation): void; disabled: boolean; size?: Size }) {
  const [padding, setPadding] = useState({ top: 60, bottom: 60, left: 60, right: 60 })
  const [locked, setLocked] = useState(true), [color, setColor] = useState('#ffffff')
  const [fill, setFill] = useState<Extract<MediaFileOperation, { type: 'image.expand' }>['fill']>('background')
  const labels = { top: '上', bottom: '下', left: '左', right: '右' }
  const uniform = (n: number) => ({ top: n, bottom: n, left: n, right: n })
  const tooLarge = size && (size.width + padding.left + padding.right) * (size.height + padding.top + padding.bottom) > maxEditedImagePixels
  return <>
    <label><input type="checkbox" checked={locked} onChange={e => { setLocked(e.target.checked); if (e.target.checked) setPadding(uniform(padding.top)) }} />同步四边</label>
    {(Object.keys(labels) as (keyof typeof labels)[]).filter(k => !locked || k === 'top').map(key =>
      <label key={key}>{locked ? '边距' : labels[key]}<input type="number" min={0} max={4096} step={1} value={padding[key]}
        onChange={event => {
          const n = Math.min(4096, Math.max(0, Math.round(Number(event.target.value))))
          setPadding(locked ? uniform(n) : { ...padding, [key]: n })
        }} />px</label>)}
    <select aria-label="扩边方式" value={fill} onChange={e => setFill(e.target.value as typeof fill)}>
      <option value="background">纯色</option><option value="copy">延展边缘</option><option value="mirror">镜像</option>
    </select>
    {fill === 'background' && <input type="color" aria-label="扩边底色" value={color} onChange={e => setColor(e.target.value)} />}
    {tooLarge && <span role="alert">扩边后超过 6400 万像素，请缩小边距。</span>}
    <button type="button" disabled={disabled || tooLarge || !Object.values(padding).some(Boolean)} onClick={() => apply({ type: 'image.expand', ...padding, fill, color })}>应用扩边</button>
  </>
}

export function Resample({ size, disabled, apply }: { size: Size; disabled: boolean; apply(op: MediaFileOperation): void }) {
  const [lock, setLock] = useState(true)
  const [width, setWidth] = useState(String(size.width)), [height, setHeight] = useState(String(size.height))
  const w = Number(width), h = Number(height)
  const large = w * h > maxEditedImagePixels
  const valid = Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && !large
  const scaled = (n: number, ratio: number) => String(Math.max(1, Math.round(n * ratio)))
  return <>
    <span>当前 {size.width} × {size.height} px</span>
    <label>宽<input type="number" aria-label="重采样宽度" min={1} step={1} value={width} onChange={e => {
      setWidth(e.target.value)
      if (lock && e.target.value) setHeight(scaled(Number(e.target.value), size.height / size.width))
    }} />px</label>
    <label>高<input type="number" aria-label="重采样高度" min={1} step={1} value={height} onChange={e => {
      setHeight(e.target.value)
      if (lock && e.target.value) setWidth(scaled(Number(e.target.value), size.width / size.height))
    }} />px</label>
    <label><input type="checkbox" checked={lock} onChange={e => {
      setLock(e.target.checked)
      if (e.target.checked && w > 0) setHeight(scaled(w, size.height / size.width))
    }} />锁定比例</label>
    {large && <span>超过 6400 万像素，请缩小尺寸。</span>}
    <button type="button" disabled={disabled || !valid || w === size.width && h === size.height}
      onClick={() => apply({ type: 'image.resample', width: w, height: h })}>应用重采样</button>
  </>
}

export function useRecolorControls({ from, setFrom, disabled, apply, hint }: {
  from: string; setFrom(value: string): void; disabled: boolean; apply(op: MediaFileOperation): void; hint: string
}) {
  const [to, setTo] = useState('#e14747'), [tolerance, setTolerance] = useState(20)
  return <>
    <label>来源色<input type="color" aria-label="来源色" value={from} onChange={e => setFrom(e.target.value)} /></label>
    <label>目标色<input type="color" aria-label="目标色" value={to} onChange={e => setTo(e.target.value)} /></label>
    <label title="每个 RGB 通道允许的偏差，0 只替换完全相同的颜色">容差<input type="range" aria-label="换色容差" min={0} max={255}
      value={tolerance} onChange={e => setTolerance(Number(e.target.value))} /><output>{tolerance}</output></label>
    <span>{hint}</span>
    <button type="button" disabled={disabled || from === to} onClick={() => apply({ type: 'image.recolor', from, to, tolerance })}>应用换色</button>
  </>
}

export function useImageTools(mode: GestureMode, setMode: (mode: GestureMode) => void, color: string, disabled: boolean, apply: (op: MediaFileOperation) => void, size?: Size) {
  const [stroke, setStroke] = useState(9), [block, setBlock] = useState(16)
  const [from, setFrom] = useState('#2255cc')
  const [sampleIssue, setSampleIssue] = useState('')
  const [brightness, setBrightness] = useState(125)
  const [opacity, setOpacity] = useState(100), [fit, setFit] = useState<Fit>('contain')
  const [photo, setPhoto] = useState<ImagePayload>(), [text, setText] = useState(''), [bold, setBold] = useState(true)
  const [issue, setIssue] = useState(''), chosen = useRef(0)
  const caption = useMemo(() => mode === 'caption' && text.trim() ? renderCaption(text, color, bold) : undefined, [mode, text, color, bold])
  const payload = mode === 'place' ? photo : caption
  const placing = mode === 'place' || mode === 'caption'
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])
  useEffect(() => () => { ++chosen.current }, [])
  const pickImage = async (file: File) => {
    const ticket = ++chosen.current
    setPhoto(undefined); setIssue('')
    try {
      if (!file.size || file.size > maxPlacedImageBytes) throw new Error('请选取 24 MB 内的图片。')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (ticket !== chosen.current) return
      setPhoto({ bytes, url: URL.createObjectURL(file) })
    } catch (error) {
      if (ticket === chosen.current) setIssue(error instanceof Error ? error.message : '图片读取失败。')
    }
  }
  const recolor = useRecolorControls({ from, setFrom: value => { setFrom(value); setSampleIssue('') },
    disabled: disabled || !!sampleIssue, apply, hint: sampleIssue || '点击图片取来源色，替换整图中的匹配颜色。' })
  const body = mode === 'adjust' ? <Adjustments disabled={disabled} apply={apply} />
    : mode === 'expand' ? <Expand disabled={disabled} apply={apply} size={size} />
    : mode === 'resample' && size ? <Resample key={size.width + 'x' + size.height} size={size} disabled={disabled} apply={apply} />
    : mode === 'recolor' ? recolor
    : mode === 'brighten' ? <>
      <label>笔宽<input type="range" aria-label="调亮笔宽" min={1} max={40} value={stroke} onChange={e => setStroke(Number(e.target.value))} /><output>{stroke}%</output></label>
      <label>亮度<input type="range" aria-label="局部亮度" min={101} max={200} value={brightness} onChange={e => setBrightness(Number(e.target.value))} /><output>{brightness}%</output></label>
      <span>涂抹需要提亮的区域。</span>
    </> : mode === 'mosaic' ? <>
      <label>笔宽<input type="range" aria-label="马赛克笔宽" min={1} max={40} value={stroke} onChange={e => setStroke(Number(e.target.value))} /><output>{stroke}%</output></label>
      <label>色块<input type="range" aria-label="马赛克色块" min={2} max={100} value={block} onChange={e => setBlock(Number(e.target.value))} /><output>{block}px</output></label>
      <span>拖动可局部打码。马赛克仅用于视觉处理。</span>
    </> : placing ? <>
      {mode === 'place' ? <>
        <input type="file" aria-label="选择叠加图片" accept="image/png,image/jpeg,image/webp,image/avif" disabled={disabled}
          onChange={e => { const file = e.target.files?.[0]; if (file) void pickImage(file) }} />
        <DismissibleError message={issue} onDismiss={() => setIssue('')} />
        <select aria-label="图片填充方式" value={fit} onChange={e => setFit(e.target.value as Fit)}>
          <option value="contain">完整显示</option><option value="cover">裁切填满</option><option value="fill">拉伸</option>
        </select>
      </> : <>
        <input type="text" value={text} placeholder="输入单行文字" aria-label="叠加文字" maxLength={100} onChange={e => setText(e.target.value)} />
        <button type="button" aria-pressed={bold} onClick={() => setBold(!bold)}>粗体</button>
      </>}
      <label>不透明度<input type="range" aria-label="叠加不透明度" min={1} max={100} value={opacity} onChange={e => setOpacity(Number(e.target.value))} /><output>{opacity}%</output></label>
      {payload && <><img src={payload.url} alt="叠加预览" /><span>在原图上拖出放置范围，松开后合成。</span></>}
    </> : null
  const objectFit = mode === 'caption' ? 'contain' : fit
  return {
    toolbar: <>
      {tools.map(([id, label]) => <button key={id} type="button" aria-pressed={mode === id} disabled={disabled}
        onClick={() => setMode(mode === id ? 'select' : id)}>{label}</button>)}
      <span className="document-toolbar__divider" />
      <button type="button" title="水平翻转" aria-label="水平翻转" disabled={disabled} onClick={() => apply({ type: 'image.flip', direction: 'horizontal' })}><FlipHorizontal2 size={16} /></button>
      <button type="button" title="垂直翻转" aria-label="垂直翻转" disabled={disabled} onClick={() => apply({ type: 'image.flip', direction: 'vertical' })}><FlipVertical2 size={16} /></button>
    </>,
    controls: body && <FitRow outerClassName="document-toolbar-shell" className="document-toolbar image-tools-panel" role="group" aria-label="图片工具选项">{body}</FitRow>,
    draw: mode !== 'select' && mode !== 'adjust' && mode !== 'expand' && mode !== 'resample' && (!placing || !!payload),
    sample(image: HTMLImageElement, point: MediaPoint) {
      if (!image.naturalWidth || !image.naturalHeight) return
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const pixel = (p: number, extent: number) => Math.min(extent - 1, Math.floor(p * extent))
      ctx.drawImage(image, pixel(point.x, image.naturalWidth), pixel(point.y, image.naturalHeight), 1, 1, 0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      if (!a) { setSampleIssue('此处完全透明，请重新取色。'); return }
      setSampleIssue('')
      setFrom('#' + [r, g, b].map(n => n.toString(16).padStart(2, '0')).join(''))
    },
    mosaic: { strokeWidth: stroke / 100, block },
    brightness: brightness / 100,
    place: (rectangle: MediaRectangle) => {
      if (payload) apply({ type: 'image.place', rectangle, opacity: opacity / 100, fit: objectFit, bytes: payload.bytes })
    },
    preview: (rect: MediaRectangle | null) => payload && rect && <div className="image-tools-placement" style={{ top: rect.y * 100 + '%', left: rect.x * 100 + '%',
      width: rect.width * 100 + '%', height: rect.height * 100 + '%', opacity: opacity / 100 }}>
      <img src={payload.url} draggable={false} alt="" style={{ objectFit }} />
    </div>,
  }
}
