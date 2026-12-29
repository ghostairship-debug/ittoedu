import { useState } from 'react'
import { Lock, Unlock } from 'lucide-react'
import { ImageNumber } from '../../editing/image/ImageEditPanel'
import type { htmlImageAppearance } from './htmlImageAppearance'

type Patch = Record<string, string | null>
type Options = {
  appearance: ReturnType<typeof htmlImageAppearance>
  commit(patch: Patch): void
  preview?(patch: Patch | null): void
}

export function HtmlImageDimensions({ appearance, commit, linked }: Options & { linked?: boolean }) {
  const { image, style, canRotate } = appearance
  const [locked, setLocked] = useState(true)
  const fixed = linked || locked
  const [width, setWidth] = useState(''), [height, setHeight] = useState('')
  const round = (value: number) => Number(value.toFixed(2)).toString()
  const pixels = (value: string) => Number(value.trim().replace(/px$/, ''))
  const css = (value: string) => Number(value) > 0 ? value.trim() + 'px' : value.trim()
  const change = (axis: 'width' | 'height', value: string) => {
    const other = axis === 'width' ? 'height' : 'width'
    const set = { width: setWidth, height: setHeight }
    set[axis](value)
    if (fixed) set[other](pixels(value) > 0 ? round(pixels(value) * image[other] / image[axis]) : '')
  }
  const valid = [width, height].every(v => !v || pixels(v) > 0 || !fixed && CSS.supports('width', v)) && (width || height)
  const apply = () => {
    if (!valid) return
    commit({ ...(width && { width: css(width) }), ...(height && { height: css(height) }) })
  }
  return <>
    <div className="html-image-dimensions" onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); apply() }
    }}>
      <label>宽度<input inputMode="decimal" aria-label="HTML 内容盒宽度" placeholder={round(image.width)}
        value={width} onChange={event => change('width', event.target.value)} /></label>
      <button type="button" aria-label="锁定宽高比" aria-pressed={fixed} disabled={linked}
        title={linked ? '为保持热区位置，请等比调整' : fixed ? '取消锁定宽高比' : '锁定宽高比'}
        onClick={() => { setLocked(!locked); setWidth(''); setHeight('') }}>
        {fixed ? <Lock size={14} /> : <Unlock size={14} />}
      </button>
      <label>高度<input inputMode="decimal" aria-label="HTML 内容盒高度" placeholder={round(image.height)}
        value={height} onChange={event => change('height', event.target.value)} /></label>
      <button type="button" disabled={!valid} onClick={apply}>应用属性</button>
    </div>
    {canRotate && <ImageNumber label="旋转角度（°）" min={-3600} max={3600} value={image.rotation}
      onCommit={rotation => commit(style({ rotation }))} />}
  </>
}

export function HtmlImageDecoration({ appearance, commit, preview }: Options) {
  const { image, style, shadow, shadowStyle, border, borderStyle } = appearance
  const slider = (build: (value: number) => Patch) => ({
    onCommit: (v: number) => commit(build(v)),
    preview: preview && ((v: number | null) => preview(v === null ? null : build(v))),
  })
  return <>
    <details>
      <summary>边框与圆角</summary>
      <ImageNumber label="圆角（px）" min={0} max={Math.min(image.width, image.height) / 2} value={image.cornerRadius}
        {...slider(cornerRadius => style({ cornerRadius }))} />
      <ImageNumber label="边框宽度（px）" min={0} max={50} value={border.width} {...slider(width => borderStyle({ width }))} />
      <label>边框颜色<input type="color" value={border.color}
        onChange={e => commit(borderStyle({ color: e.target.value, width: border.width || 2 }))} /></label>
    </details>
    <details>
      <summary>阴影</summary>
      <label>显示阴影<input type="checkbox" checked={shadow.opacity > 0}
        onChange={event => commit(shadowStyle({ opacity: event.target.checked ? .3 : 0 }))} /></label>
      {shadow.opacity > 0 && <>
        <label>阴影颜色<input type="color" value={shadow.color} onChange={e => commit(shadowStyle({ color: e.target.value }))} /></label>
        <ImageNumber label="阴影浓度（%）" min={0} max={100} value={shadow.opacity * 100} {...slider(v => shadowStyle({ opacity: v / 100 }))} />
        <ImageNumber label="水平偏移（px）" min={-100} max={100} value={shadow.x} {...slider(x => shadowStyle({ x }))} />
        <ImageNumber label="垂直偏移（px）" min={-100} max={100} value={shadow.y} {...slider(y => shadowStyle({ y }))} />
        <ImageNumber label="阴影模糊（px）" min={0} max={100} value={shadow.blur} {...slider(blur => shadowStyle({ blur }))} />
      </>}
    </details>
  </>
}
