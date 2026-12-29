import { useState } from 'react'
import type { SvgPaint, SvgPaintPatch } from '../../../shared/html/preview/svgPaint'
import { ColorSwatchPanel } from '../../editing/color/ColorSwatchPanel'

type Picker = 'color' | 'fill' | 'stroke' | `#${string}`

export function HtmlSvgPaint({ paint, onChange }: {
  paint?: SvgPaint
  onChange(change: SvgPaintPatch): void
}) {
  const [picker, setPicker] = useState<Picker>()
  if (!paint?.length) return null
  const hues = (values: (string | undefined)[]) => new Set(values.flatMap(value => value ? [value.slice(0, 7)] : []))
  const fills = hues(paint.map(item => item.fill)), strokes = hues(paint.map(item => item.stroke))
  const palette = new Set([...fills, ...strokes])
  const widths = new Set(paint.flatMap(item => item.width === undefined ? [] : [item.width]))
  const width = widths.size === 1 ? [...widths][0] : undefined
  const current = picker === 'color' ? palette : picker === 'fill' ? fills : picker === 'stroke' ? strokes : undefined
  const show = (name: Picker) => setPicker(picker === name ? undefined : name)
  const pick = (value: string | null) => {
    if (value && picker) onChange(picker.startsWith('#') ? { from: picker, color: value } : { [picker]: value })
    setPicker(undefined)
  }
  return <details onToggle={event => { if (!event.currentTarget.open) setPicker(undefined) }}>
    <summary>SVG 颜色与描边</summary>
    <div className="image-edit-panel__buttons" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
      <button type="button" aria-pressed={picker === 'color'} onClick={() => show('color')}>整体换色</button>
      {!!fills.size && <button type="button" aria-pressed={picker === 'fill'} onClick={() => show('fill')}>填充色</button>}
      <button type="button" aria-pressed={picker === 'stroke'} onClick={() => show('stroke')}>{strokes.size ? '描边色' : '加描边'}</button>
    </div>
    <div role="group" aria-label="替换图中颜色" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '2px 1px', maxHeight: 108, overflowY: 'auto' }}>
      {[...palette].map(color => <button key={color} type="button" aria-label={'替换颜色 ' + color}
        title={'替换图中的 ' + color} aria-pressed={picker === color} onClick={() => show(color as Picker)}
        style={{ background: color, border: '1px solid var(--border)', borderRadius: 5, width: 24, height: 24,
          outline: picker === color ? '2px solid var(--accent)' : undefined }} />)}
    </div>
    {picker && <ColorSwatchPanel label="选择图形颜色" value={current ? current.size === 1 ? [...current][0] : null : picker} onPick={pick} />}
    {!!strokes.size && <label>描边宽度<input type="number" min="0" step="any" placeholder={widths.size > 1 ? '混合' : '自定义'}
      key={String(width)} defaultValue={width ?? ''} onBlur={event => {
        const input = event.currentTarget
        if (input.validity.valid && input.value && input.valueAsNumber !== width)
          onChange({ 'stroke-width': String(input.valueAsNumber) })
        else input.value = String(width ?? '')
      }} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
      }} /></label>}
    <div className="image-edit-panel__buttons" style={{ marginTop: 8 }}>
      <button type="button" onClick={() => { setPicker(undefined); onChange({ reset: true }) }}>恢复原图配色和描边</button>
    </div>
  </details>
}
