import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from 'lucide-react'
import type { GlxImageDisplay } from '../../../shared/workbench/glxImageDisplay'
import { placeQuickBar, type QuickBarBounds, type QuickBarRect } from '../quickbar/placeQuickBar'
import './imageEditPanel.css'

type Filters = NonNullable<GlxImageDisplay['filters']>
export type ImageView = {
  width: number; height: number; fit: 'contain' | 'cover' | 'stretch'
  rotation: number; flipX: boolean; flipY: boolean; cornerRadius: number; opacity: number
  focusX?: number; focusY?: number
  filters?: Filters
}
export type ImagePatch = Partial<Omit<ImageView, 'width' | 'height' | 'filters'>> & { filters?: Partial<Filters> }

/** One control gesture makes one existing owner command; local input is not a second document draft. */
export function ImageNumber({ label, value, min, max, onCommit, preview }: {
  label: string; value: number; min: number; max: number; onCommit(value: number): void; preview?(value: number | null): void
}) {
  const [draft, setDraft] = useState<string>()
  const sliding = useRef<number | null>(null)
  const finish = (apply: boolean) => {
    const number = sliding.current
    if (number === null) return
    sliding.current = null
    setDraft(undefined)
    preview?.(null)
    if (apply && number !== value) onCommit(number)
  }
  const commit = () => {
    if (draft === undefined) return
    setDraft(undefined)
    const number = Number(draft)
    if (draft.trim() && Number.isFinite(number)) {
      const next = Math.max(min, Math.min(max, number))
      if (next !== value) onCommit(next)
    }
  }
  const input = <input type="number" aria-label={label} min={min} max={max} step="any" value={draft ?? String(Math.round(value * 100) / 100)}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit} onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
    }} />
  if (!preview) return <label>{label}{input}</label>
  return <div className="image-edit-panel__range">
    <span>{label.replace(/（.*$/, '')}</span>
    <input type="range" aria-label={label + '滑块'} min={min} max={max} value={draft || value}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onChange={e => { sliding.current = e.target.valueAsNumber; setDraft(e.target.value); preview(sliding.current) }}
      onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)} onBlur={() => finish(true)}
      onKeyUp={() => finish(true)} onKeyDown={e => {
        if (e.key === 'Escape' && sliding.current !== null) { e.stopPropagation(); finish(false) }
      }} />
    {input}
  </div>
}

function ImageFocus({ image, patch }: { image: ImageView; patch(change: ImagePatch): void }) {
  const { fit, focusX = .5, focusY = .5 } = image
  if (fit === 'stretch') return null
  const preset = [focusX, focusY].every(v => [0, .5, 1].includes(v))
  const title = fit === 'cover' ? '填充焦点' : '框内位置'
  return <>
    <label>{title}<select aria-label={title} value={preset ? `${focusX},${focusY}` : ''}
      onChange={event => {
        const [x, y] = event.target.value.split(',').map(Number)
        patch({ focusX: x, focusY: y })
      }}>
      {!preset && <option value="" disabled>自定义</option>}
      {['左上', '上方', '右上', '左侧', '居中', '右侧', '左下', '下方', '右下'].map((label, i) =>
        <option key={label} value={`${(i % 3) / 2},${Math.floor(i / 3) / 2}`}>{label}</option>)}
    </select></label>
    <ImageNumber label={title + ' X（%）'} value={focusX * 100} min={0} max={100} onCommit={v => patch({ focusX: v / 100 })} />
    <ImageNumber label={title + ' Y（%）'} value={focusY * 100} min={0} max={100} onCommit={v => patch({ focusY: v / 100 })} />
  </>
}

/** Reuses native picture properties. Exact source fields can expose their supported subset. */
export function ImageEditControls({ image, patch, replace, resultPicker, crop, cropDisabledReason, close, children,
  canRotate = true, canFit = true, sourceTools, sizeTools, preview, media = 'image', embedded }: {
  embedded?: boolean
  media?: 'image' | 'video'
  image?: ImageView; patch?(patch: ImagePatch): void; replace?(): void
  resultPicker?: ReactNode
  crop?(): void; cropDisabledReason?: string | null; close(): void; children?: ReactNode
  canRotate?: boolean
  canFit?: boolean
  sourceTools?: ReactNode
  sizeTools?: ReactNode
  preview?(patch: ImagePatch | null): void
}) {
  const label = media === 'video' ? '视频' : '图片'
  const slider = (build: (v: number) => ImagePatch) => ({
    preview: preview && ((v: number | null) => preview(v === null ? null : build(v))),
    onCommit: (v: number) => patch!(build(v)),
  })
  const fit = canFit && image && patch && <>
    <label>显示方式<select aria-label={label + '显示方式'} value={image.fit} onChange={event => patch({ fit: event.target.value as ImageView['fit'] })}>
      <option value="contain">完整显示</option><option value="cover">填充</option><option value="stretch">拉伸</option>
    </select></label>
    <ImageFocus image={image} patch={patch} />
  </>
  return <>
    {!embedded && <div className="image-edit-panel__heading"><strong>编辑{label}</strong><button className="image-edit-panel__done" type="button" onClick={close}>完成</button></div>}
    {media === 'video' && sourceTools}
    <div className="image-edit-panel__buttons">
      {replace && <button type="button" onClick={replace}>替换{label}</button>}
      {crop && <button type="button" disabled={Boolean(cropDisabledReason)} title={cropDisabledReason ?? undefined} onClick={crop}>裁剪</button>}
      {resultPicker}
    </div>
    {image && patch && <div className="image-edit-panel__buttons" data-compact={!!sizeTools || undefined}>
      {canRotate && <button type="button" aria-label="向左旋转90°" title="向左旋转90°" onClick={() => patch({ rotation: image.rotation - 90 })}>
        {sizeTools ? <><RotateCcw size={14} />左旋</> : '向左旋转90°'}</button>}
      {canRotate && <button type="button" aria-label="向右旋转90°" title="向右旋转90°" onClick={() => patch({ rotation: image.rotation + 90 })}>
        {sizeTools ? <><RotateCw size={14} />右旋</> : '向右旋转90°'}</button>}
      <button type="button" aria-label="水平翻转" title="水平翻转" aria-pressed={image.flipX} onClick={() => patch({ flipX: !image.flipX })}>
        {sizeTools ? <><FlipHorizontal2 size={14} />水平</> : '水平翻转'}</button>
      <button type="button" aria-label="垂直翻转" title="垂直翻转" aria-pressed={image.flipY} onClick={() => patch({ flipY: !image.flipY })}>
        {sizeTools ? <><FlipVertical2 size={14} />垂直</> : '垂直翻转'}</button>
    </div>}
    {media === 'image' && sourceTools}
    {image && patch && <>
      {sizeTools ? <details><summary>尺寸与位置</summary>{sizeTools}{fit}</details> : fit}
      <details><summary>{sizeTools ? '色彩与效果' : '调整'}</summary>
        {image.filters && (['brightness', 'contrast', 'saturation'] as const).map((key, index) => <ImageNumber key={key}
          label={['亮度（%）', '对比度（%）', '饱和度（%）'][index]!} value={image.filters![key] * 100} min={0} max={300}
          {...slider(value => ({ filters: { [key]: value / 100 } }))} />)}
        {image.filters && <>
          <ImageNumber label="灰度（%）" value={(image.filters.grayscale ?? 0) * 100} min={0} max={100}
            {...slider(value => ({ filters: { grayscale: value / 100 } }))} />
          <ImageNumber label="模糊（px）" value={image.filters.blur ?? 0} min={0} max={30}
            {...slider(blur => ({ filters: { blur } }))} />
          <label>羽化形状<select aria-label="羽化形状" value={image.filters.featherShape ?? 'rectangle'}
            onChange={event => patch({ filters: { featherShape: event.target.value as Filters['featherShape'] } })}>
            <option value="rectangle">矩形边缘</option><option value="ellipse">椭圆</option>
          </select></label>
          <ImageNumber label="羽化强度（%）" value={(image.filters.feather ?? 0) * 100} min={0} max={100}
            {...slider(value => ({ filters: { feather: value / 100 } }))} />
        </>}
        <ImageNumber label="不透明度（%）" value={image.opacity * 100} min={0} max={100} {...slider(value => ({ opacity: value / 100 }))} />
        {!sizeTools && <ImageNumber label="圆角（px）" value={image.cornerRadius} min={0} max={image.width && image.height ? Math.min(image.width, image.height) / 2 : Math.max(200, image.cornerRadius)} onCommit={cornerRadius => patch({ cornerRadius })} />}
      </details>
    </>}
    {children}
  </>
}

export function ImageEditPanel({ anchor, bounds, children, close }: {
  anchor: QuickBarRect | null; bounds: QuickBarBounds | null; children: ReactNode; close(): void
}) {
  const element = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: anchor?.left ?? 8, top: anchor?.top ?? 8 })
  useLayoutEffect(() => {
    const node = element.current
    if (!node) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    node.focus()
    return () => { if (previous?.isConnected && (node.contains(document.activeElement) || document.activeElement === document.body)) previous.focus() }
  }, [])
  useLayoutEffect(() => {
    const node = element.current
    if (!node || !anchor || !bounds) return
    const place = () => {
      const width = node.offsetWidth, height = node.offsetHeight, gap = 8
      const top = Math.max(bounds.top + gap, Math.min(anchor.top, bounds.bottom - height - gap))
      // Keep the canvas picture visible when there is room beside it, including expanded adjustments.
      if (anchor.left + anchor.width + gap + width <= bounds.right - gap) setPosition({ left: anchor.left + anchor.width + gap, top })
      else if (anchor.left - gap - width >= bounds.left + gap) setPosition({ left: anchor.left - gap - width, top })
      else setPosition(placeQuickBar(anchor, bounds, { width, height }))
    }
    place()
    const resize = new ResizeObserver(place); resize.observe(node)
    return () => resize.disconnect()
  }, [anchor, bounds])
  return createPortal(<div ref={element} role="dialog" aria-label="图片简易编辑" tabIndex={-1} data-component-professional-editor=""
    className="image-edit-panel image-edit-panel--floating" style={{ left: position.left, top: position.top,
      maxWidth: bounds ? bounds.right - bounds.left - 16 : undefined,
      maxHeight: bounds ? bounds.bottom - bounds.top - 16 : 'calc(100dvh - 16px)' }} onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close() } }}>
    {children}
  </div>, document.body)
}
