import { useEffect, useState } from 'react'
import type { DocxParagraphStyle, DocxTextStyle } from '../../../shared/workbench/officeFiles'

function NumberField({ label, value, min = 0, max = 1440, step = 1, disabled, onApply }: { label: string; value: number; min?: number; max?: number; step?: number; disabled: boolean; onApply(value: number): void }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const apply = () => { const next = Number(draft); if (draft.trim() && Number.isFinite(next) && next >= min && next <= max) { if (next !== value) onApply(next) } else setDraft(String(value)) }
  return <label className="office-word-number-field">{label}<input aria-label={label} type="number" value={draft} min={min} max={max} step={step} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={apply} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(String(value)) } }} /></label>
}

export function WordTextControls({ style, disabled, onApply }: { style: DocxTextStyle; disabled: boolean; onApply(style: DocxTextStyle): void }) {
  const fonts = ['Arial', 'Calibri', 'Times New Roman', '宋体', '黑体', '微软雅黑', '仿宋', '楷体', '等线']
  if (style.fontFamily && !fonts.includes(style.fontFamily)) fonts.unshift(style.fontFamily)
  return <>
    <select aria-label="文字字体" disabled={disabled} value={style.fontFamily ?? ''} onChange={event => { if (event.target.value) onApply({ fontFamily: event.target.value }) }}>
      <option value="">字体</option>{fonts.map(font => <option key={font} value={font}>{font}</option>)}
    </select>
    <NumberField label="字号（磅）" value={style.fontSize ?? 11} min={1} max={400} step={0.5} disabled={disabled} onApply={fontSize => onApply({ fontSize })} />
    <label className="office-word-color-field">文字颜色<input aria-label="文字颜色" type="color" disabled={disabled} value={`#${style.color && style.color !== 'auto' ? style.color : '000000'}`} onChange={event => onApply({ color: event.target.value.slice(1).toUpperCase() })} /></label>
    <select aria-label="文字高亮" disabled={disabled} value={style.highlight ?? 'none'} onChange={event => onApply({ highlight: event.target.value as DocxTextStyle['highlight'] })}>
      <option value="none">无高亮</option><option value="yellow">黄色高亮</option><option value="green">绿色高亮</option><option value="cyan">青色高亮</option><option value="magenta">粉色高亮</option><option value="lightGray">灰色高亮</option>
    </select>
    <button type="button" aria-label="上标" aria-pressed={style.verticalAlign === 'superscript'} disabled={disabled} onClick={() => onApply({ verticalAlign: style.verticalAlign === 'superscript' ? 'baseline' : 'superscript' })}>X<sup>2</sup></button>
    <button type="button" aria-label="下标" aria-pressed={style.verticalAlign === 'subscript'} disabled={disabled} onClick={() => onApply({ verticalAlign: style.verticalAlign === 'subscript' ? 'baseline' : 'subscript' })}>X<sub>2</sub></button>
  </>
}

export function WordParagraphControls({ style, disabled, onApply }: { style: DocxParagraphStyle; disabled: boolean; onApply(style: DocxParagraphStyle): void }) {
  return <>
    <select aria-label="段落列表" disabled={disabled} value={style.list ?? 'none'} onChange={event => onApply({ list: event.target.value as DocxParagraphStyle['list'] })}>
      <option value="none">无列表</option><option value="bullet">项目符号</option><option value="decimal">编号列表</option>
    </select>
    {style.list && style.list !== 'none' && <select aria-label="列表级别" disabled={disabled} value={style.listLevel ?? 0} onChange={event => onApply({ listLevel: Number(event.target.value) })}>{Array.from({ length: 9 }, (_, level) => <option key={level} value={level}>第 {level + 1} 级</option>)}</select>}
    <select aria-label="段落行距" disabled={disabled} value={style.lineSpacing ?? 1} onChange={event => onApply({ lineSpacing: Number(event.target.value) })}>
      {[...new Set([1, 1.15, 1.5, 2, 2.5, 3, ...(style.lineSpacing ? [style.lineSpacing] : [])])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value} 倍行距</option>)}
    </select>
    <NumberField label="左缩进（磅）" value={style.indentLeft ?? 0} disabled={disabled} onApply={indentLeft => onApply({ indentLeft })} />
    <NumberField label="右缩进（磅）" value={style.indentRight ?? 0} disabled={disabled} onApply={indentRight => onApply({ indentRight })} />
    <NumberField label="首行缩进（磅）" value={style.firstLineIndent ?? 0} min={-1440} disabled={disabled} onApply={firstLineIndent => onApply({ firstLineIndent })} />
    <NumberField label="段前（磅）" value={style.spaceBefore ?? 0} max={1584} disabled={disabled} onApply={spaceBefore => onApply({ spaceBefore })} />
    <NumberField label="段后（磅）" value={style.spaceAfter ?? 0} max={1584} disabled={disabled} onApply={spaceAfter => onApply({ spaceAfter })} />
    <label><input type="checkbox" aria-label="与下段同页" disabled={disabled} checked={style.keepNext ?? false} onChange={event => onApply({ keepNext: event.target.checked })} />与下段同页</label>
    <label><input type="checkbox" aria-label="段前分页" disabled={disabled} checked={style.pageBreakBefore ?? false} onChange={event => onApply({ pageBreakBefore: event.target.checked })} />段前分页</label>
  </>
}
