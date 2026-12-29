import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { AlignStartVertical, PaintBucket, Pencil, SlidersHorizontal, Square, X } from 'lucide-react'
import type { HtmlSelectedObject } from '../../../shared/html/preview/contracts'
import type { FreeResizeHandle } from '../../../shared/html/authorTransform'
import { isEditorTextInputEvent } from '../../editing/inputFocus'
import { QuickBarButton, QuickBarColorButton, QuickBarLabel, QuickBarPopoverButton, QuickBarSeparator,
  SelectionQuickBar, type SelectionQuickBarProps } from '../../editing/quickbar/SelectionQuickBar'
import { TextFormatControls } from '../../editing/quickbar/TextFormatControls'
import { domTextFormatView, domTextStylePatch } from '../../editing/quickbar/domTextFormatting'
import type { TextFormatPatch } from '../../editing/quickbar/TextFormatActions'
import { imageControls } from './htmlImageAppearance'
import { arrangeGroup, groupBounds, moveGroup, previewRect, resizeGroup, rotateGroup, type HtmlMultiChange } from './htmlMultiGeometry'
import './HtmlMultiSelection.css'

export type { HtmlMultiChange } from './htmlMultiGeometry'

type Point = { x: number; y: number }
type CssPatch = Record<string, string | null>
type Props = Pick<SelectionQuickBarProps, 'anchor' | 'bounds' | 'children'> & {
  objects: HtmlSelectedObject[]
  canvas: { left: number; top: number; scale: number }
  onPreview(changes: HtmlMultiChange[] | null): void
  onApply(changes: HtmlMultiChange[]): Promise<unknown>
  onPick(point: Point, intent: 'select' | 'edit', additive: boolean): void
  onClear(): void
}

type Drag = {
  id: number
  grip?: FreeResizeHandle
  origin: Point
  objects: HtmlSelectedObject[]
  changes?: HtmlMultiChange[]
}

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
const moves: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
}

function mixed<T>(values: T[]): T | undefined {
  return values.every(value => value === values[0]) ? values[0] : undefined
}

function Property({ label, value, min, max, onCommit }: {
  label: string; value?: number; min?: number; max?: number; onCommit(value: number): void
}) {
  const [draft, setDraft] = useState<string>()
  return <label>{label}<input type="number" aria-label={label} min={min} max={max} step="any"
    value={draft ?? (value === undefined ? '' : +value.toFixed(2))} placeholder="混合"
    onChange={event => setDraft(event.target.value)}
    onKeyDown={event => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur() }
    }}
    onBlur={() => {
      setDraft(undefined)
      if (!draft?.trim() || !Number.isFinite(Number(draft))) return
      const next = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, Number(draft)))
      if (next !== value) onCommit(next)
    }} /></label>
}

function TextControls({ objects, patch }: {
  objects: HtmlSelectedObject[]; patch(get: (i: number) => CssPatch): void
}) {
  const views = objects.map(({ style }) => domTextFormatView('', style ?? {}, false))
  const same = <T,>(key: string, read: (style: typeof views[number]['style']) => T) =>
    objects.some(item => item.style?.[key] === '') ? undefined : mixed(views.map(view => read(view.style)))
  const format = (patchValue: TextFormatPatch) => patch(i => domTextStylePatch(objects[i]!.style ?? {}, false, views[i]!, patchValue))
  const value = {
    bold: same('font-weight', s => s.bold) ?? 'mixed' as const,
    italic: same('font-style', s => s.italic) ?? 'mixed' as const,
    underline: same('text-decoration-line', s => s.underline) ?? 'mixed' as const,
    fontFamily: same('font-family', s => s.fontFamily) ?? 'mixed' as const,
    fontSize: same('font-size', s => s.fontSize) ?? 'mixed' as const,
    color: same('color', s => s.color) ?? null,
  }
  return <TextFormatControls value={value} cssFontList commitSizeOnBlur highlight={false}
    onToggle={key => format({ style: { [key]: value[key] !== true } })}
    onStep={fontSizeStep => format({ fontSizeStep })} onStyle={style => format({ style })}
    alignment={{ value: same('text-align', s => s.align) ?? 'mixed', set: align => format({ style: { align } }) }} />
}

function PictureControls({ views, patch }: {
  views: ReturnType<typeof imageControls>[]; patch(get: (i: number) => CssPatch): void
}) {
  const read = (get: (item: typeof views[number]) => number) => mixed(views.map(get))
  const apply = (get: (item: typeof views[number]) => CssPatch) => patch(i => get(views[i]!))
  return <>
    <Property label="圆角（px）" value={read(v => v.image.cornerRadius)} min={0}
      onCommit={cornerRadius => apply(v => v.style({ cornerRadius }))} />
    <Property label="边框宽度（px）" value={read(v => v.border.width)} min={0}
      onCommit={width => apply(v => v.borderStyle({ width }))} />
    <label>阴影<select aria-label="阴影" value={mixed(views.map(v => v.shadow.opacity ? 'yes' : 'no')) ?? ''}
      onChange={event => apply(v => v.shadowStyle(event.target.value === 'yes'
        ? { y: 4, x: 0, blur: 12, opacity: .25 } : { opacity: 0 }))}>
      <option value="" disabled>混合</option><option value="yes">柔和阴影</option><option value="no">无</option></select></label>
    {([['brightness', '亮度'], ['contrast', '对比度'], ['saturation', '饱和度'], ['grayscale', '灰度'], ['blur', '模糊']] as const)
      .map(([key, label]) => {
        const factor = key === 'blur' ? 1 : 100
        return <Property key={key} label={label + (key === 'blur' ? '（px）' : '（%）')} min={0}
          max={key === 'blur' ? 30 : key === 'grayscale' ? 100 : 300}
          value={read(v => (v.image.filters?.[key] ?? 0) * factor)}
          onCommit={input => apply(v => v.style({ filters: { [key]: input / factor } }))} />
      })}
  </>
}

function GroupTools({ objects, apply }: { objects: HtmlSelectedObject[]; apply(changes: HtmlMultiChange[]): void }) {
  const text = objects.every(item => item.kind === 'text'), svg = objects.every(item => item.kind === 'svg')
  const pictures = objects.every(item => item.kind === 'image' || item.kind === 'svg')
    ? objects.map(({ style, rect }) => imageControls(style ?? {}, rect.width, rect.height)) : undefined
  const patch = (get: (index: number) => CssPatch) => apply(moveGroup(objects, 0, 0).map((item, i) => ({ ...item, style: get(i) })))
  const css = (key: string) => mixed(objects.map(item => item.style?.[key]))
  const number = (key: string) => {
    const value = parseFloat(css(key) ?? '')
    return Number.isFinite(value) ? value : undefined
  }
  return <>
    {text && <TextControls objects={objects} patch={patch} />}
    {pictures && <QuickBarColorButton label="边框颜色" icon={<Square size={15} />}
      value={mixed(pictures.map(v => v.border.color))} onPick={color => {
        if (color) patch(i => pictures[i]!.borderStyle({ color, width: pictures[i]!.border.width || 1 }))
      }} />}
    {svg && <>
      <QuickBarColorButton label="填充颜色" icon={<PaintBucket size={15} />} value={css('fill')}
        onPick={fill => patch(() => ({ fill: fill ?? 'none' }))} />
      <QuickBarColorButton label="描边颜色" icon={<Pencil size={15} />} value={css('stroke')}
        onPick={stroke => patch(() => ({ stroke: stroke ?? 'none' }))} />
    </>}
    <QuickBarPopoverButton label="共同属性" text="属性" icon={<SlidersHorizontal size={14} />}>
      {() => <div className="selection-quick-bar__menu html-multi__properties">
        <Property label="不透明度（%）" min={0} max={100} value={mixed(objects.map(item => Number(item.style?.opacity ?? 1) * 100))}
          onCommit={value => patch(() => ({ opacity: String(value / 100) }))} />
        <Property label="整体旋转（°）" value={0} onCommit={value => apply(rotateGroup(objects, value))} />
        {text && <>
          <Property label="行距（px）" value={number('line-height')} min={1}
            onCommit={value => patch(() => ({ 'line-height': value + 'px' }))} />
          <Property label="字间距（px）" value={css('letter-spacing') === 'normal' ? 0 : number('letter-spacing')}
            onCommit={value => patch(() => ({ 'letter-spacing': value + 'px' }))} />
        </>}
        {svg && <Property label="描边宽度（px）" value={number('stroke-width')} min={0}
          onCommit={value => patch(() => ({ 'stroke-width': String(value) }))} />}
        {pictures && <>
          {(['width', 'height'] as const).map(axis => <Property key={axis} label={axis === 'width' ? '图片宽度（px）' : '图片高度（px）'}
            min={1} value={mixed(objects.map(item => item.rect[axis]))}
            onCommit={value => apply(moveGroup(objects, 0, 0).map((change, i) => {
              const factor = value / objects[i]!.rect[axis]
              return { ...change, scaleX: factor, scaleY: factor }
            }))} />)}
          <PictureControls views={pictures} patch={patch} />
        </>}
      </div>}
    </QuickBarPopoverButton>
    <QuickBarPopoverButton label="对齐与分布" text="对齐" icon={<AlignStartVertical size={14} />}>
      {close => <div className="selection-quick-bar__menu html-multi__align">
        {([['x', 0, '左对齐'], ['y', 0, '顶端对齐'], ['x', .5, '水平居中'], ['y', .5, '垂直居中'],
          ['x', 1, '右对齐'], ['y', 1, '底端对齐'], ['x', 'distribute', '水平等距分布'], ['y', 'distribute', '垂直等距分布']] as const)
          .map(([axis, alignment, label]) => <button key={label} type="button" disabled={alignment === 'distribute' && objects.length < 3}
            onClick={() => { close(); apply(arrangeGroup(objects, axis, alignment)) }}>{label}</button>)}
      </div>}
    </QuickBarPopoverButton>
  </>
}

export function HtmlMultiSelection({ anchor, bounds, canvas, objects, children, onApply, onPreview, onPick, onClear }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<HtmlSelectedObject[]>()
  const [busy, setBusy] = useState(false)
  const current = preview ?? objects
  const selectionKey = objects.map(item => item.handle).join(' ')
  const box = (rect: HtmlSelectedObject['rect']) => ({
    left: canvas.left + rect.x * canvas.scale, top: canvas.top + rect.y * canvas.scale,
    width: rect.width * canvas.scale, height: rect.height * canvas.scale,
  })
  const apply = async (changes: HtmlMultiChange[]) => {
    if (busy) return
    setBusy(true)
    try { await onApply(changes) }
    finally { setBusy(false); setPreview(undefined) }
  }
  const cancel = () => {
    if (!drag.current) return
    root.current?.removeAttribute('data-moving')
    drag.current = null
    onPreview(null)
    setPreview(undefined)
  }
  const finish = () => {
    const changes = drag.current?.changes
    root.current?.removeAttribute('data-moving')
    drag.current = null
    if (changes?.some(change => change.dx || change.dy || change.scaleX !== 1 || change.scaleY !== 1)) void apply(changes)
    else if (changes) { onPreview(null); setPreview(undefined) }
  }
  // Recompute every preview from pointer-down. A scrolled or freshly
  // remeasured page must not accumulate the previous frame's deltas.
  const update = (start: Drag, dx: number, dy: number) => {
    const changes = start.grip ? resizeGroup(start.objects, start.grip, dx, dy) : moveGroup(start.objects, dx, dy)
    start.changes = changes
    setPreview(start.objects.map((object, i) => ({ ...object, rect: previewRect(object.rect, changes[i]!) })))
    onPreview(changes)
  }
  const pick = (event: Point, intent: 'select' | 'edit', additive: boolean) => {
    const host = root.current!.getBoundingClientRect()
    onPick({ x: (event.x - host.left - canvas.left) / canvas.scale, y: (event.y - host.top - canvas.top) / canvas.scale }, intent, additive)
  }
  const startPointer = (event: ReactPointerEvent, grip?: FreeResizeHandle) => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault(); event.stopPropagation()
    if (busy || drag.current) return
    const origin = { x: event.clientX, y: event.clientY }
    if (event.ctrlKey || event.metaKey) { pick(origin, 'select', true); return }
    root.current!.closest<HTMLElement>('.html-preview-pane')?.focus({ preventScroll: true })
    // A fast first move can leave the handle for the child frame before
    // Chromium confirms capture. Keep this pointer on the host surface.
    root.current!.setAttribute('data-moving', '')
    root.current!.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, origin, grip, objects }
  }
  const track = (event: ReactPointerEvent) => {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    const dx = event.clientX - start.origin.x, dy = event.clientY - start.origin.y
    if (start.changes || Math.hypot(dx, dy) >= 3) update(start, dx / canvas.scale, dy / canvas.scale)
    if (event.type === 'pointerup') finish()
  }
  useEffect(() => () => cancel(), [selectionKey])
  useEffect(() => {
    const node = root.current!, pane = node.closest('.html-preview-pane')
    const keys = (event: KeyboardEvent) => {
      // Let native Ctrl-click reach the exact page field inside a loose text
      // or graphic box. The explicit pick above also handles a held modifier.
      node.toggleAttribute('data-through', event.ctrlKey || event.metaKey)
      if (event.key === 'Escape' && drag.current) {
        event.preventDefault(); event.stopPropagation(); cancel()
        return
      }
      const delta = moves[event.key]
      if (!delta || busy) return
      if (event.type === 'keyup') {
        if (drag.current?.id === -1) finish()
        return
      }
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        event.target !== pane || isEditorTextInputEvent(event) || drag.current && drag.current.id !== -1) return
      event.preventDefault(); event.stopPropagation()
      const start = drag.current ??= { id: -1, origin: { x: 0, y: 0 }, objects }
      const step = event.shiftKey ? 10 : 1
      start.origin.x += delta.x * step
      start.origin.y += delta.y * step
      update(start, start.origin.x, start.origin.y)
    }
    const blur = () => { node.removeAttribute('data-through'); cancel() }
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', keys, true)
    window.addEventListener('keyup', keys, true)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', keys, true)
      window.removeEventListener('keyup', keys, true)
    }
  })
  return <>
    <div ref={root} className="html-multi" onPointerMove={track} onPointerUp={track}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onDoubleClick={event => {
        if (!busy && !event.ctrlKey && !event.metaKey) pick({ x: event.clientX, y: event.clientY }, 'edit', false)
      }}>
      {current.map(item => <div key={item.handle} aria-label="HTML 对象选框" title={item.label}
        className="html-multi__object" style={box(item.rect)} onPointerDown={event => startPointer(event)} />)}
      <div className="html-multi__frame" aria-label="HTML 多选外框" style={box(groupBounds(current))}>
        {handles.map(grip => <button key={grip} type="button" aria-label={'缩放 HTML 多选 ' + grip}
          className="html-multi__grip" onPointerDown={event => startPointer(event, grip)}
          style={{ left: grip.includes('e') ? '100%' : grip.includes('w') ? 0 : '50%',
            top: grip.includes('s') ? '100%' : grip.includes('n') ? 0 : '50%', cursor: grip + '-resize' }} />)}
        {['top', 'bottom', 'left', 'right'].map(edge => <div key={edge}
          className={'html-multi__edge html-multi__edge--' + edge} onPointerDown={event => startPointer(event)} />)}
      </div>
    </div>
    <SelectionQuickBar anchor={anchor} bounds={bounds} label="HTML 多选工具条" suspended={!!preview}
      selectionKey={selectionKey} aboveOffset={11}>
      <QuickBarLabel>已选 {objects.length} 个对象</QuickBarLabel>
      <fieldset className="html-multi__tools" disabled={busy}>
        <GroupTools objects={objects} apply={apply} />
      </fieldset>
      <QuickBarSeparator />
      {children}
      <QuickBarButton label="取消多选" icon={<X size={14} />} onClick={onClear} />
    </SelectionQuickBar>
  </>
}
