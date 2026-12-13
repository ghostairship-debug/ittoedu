import { useEffect, useState, type ReactNode } from 'react'
import { Baseline, Highlighter, Subscript, Superscript } from 'lucide-react'
import { RibbonButton, RibbonGroup, RibbonRow } from './OfficeRibbon'
import type { DocxParagraphStyle, DocxTextStyle } from '../../../shared/workbench/officeFiles'
import { wordHighlightColors } from './wordHtmlFormatting'

const highlights: Record<NonNullable<DocxTextStyle['highlight']>, string> = {
  none: '无高亮', yellow: '黄色高亮', green: '绿色高亮', cyan: '青色高亮', magenta: '粉色高亮', lightGray: '灰色高亮',
  blue: '蓝色高亮', red: '红色高亮', darkBlue: '深蓝色高亮', darkCyan: '深青色高亮', darkGreen: '深绿色高亮',
  darkMagenta: '深品红色高亮', darkRed: '深红色高亮', darkYellow: '深黄色高亮', darkGray: '深灰色高亮', black: '黑色高亮', white: '白色高亮',
}

function NumberField({ label, value, fallback = 0, min = 0, max = 1440, step = 1, disabled, onApply }: { label: string; value?: number; fallback?: number; min?: number; max?: number; step?: number; disabled: boolean; onApply(value: number): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => setDraft(null), [value])
  const apply = () => {
    if (draft === null) return
    setDraft(null)
    const next = Number(draft)
    if (draft.trim() && Number.isFinite(next) && next >= min && next <= max && next !== value) onApply(next)
  }
  return <label className="office-word-number-field" title={label}>{label !== '字号（磅）' && label.replace('（磅）', '')}<input aria-label={label} type="number" value={draft ?? value ?? fallback} min={min} max={max} step={step} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={apply} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null) } }} /></label>
}

export function WordTextControls({ style, disabled, onApply, children }: { children?: ReactNode; style: DocxTextStyle; disabled: boolean; onApply(style: DocxTextStyle): void }) {
  const fonts = ['Arial', 'Calibri', 'Times New Roman', '宋体', '黑体', '微软雅黑', '仿宋', '楷体', '等线']
  if (style.fontFamily && !fonts.includes(style.fontFamily)) fonts.unshift(style.fontFamily)
  return <RibbonGroup label="字体">
    <RibbonRow>
      <select aria-label="文字字体" title={style.fontFamily ?? '字体'} disabled={disabled} value={style.fontFamily ?? ''}
        onChange={event => { if (event.target.value) onApply({ fontFamily: event.target.value }) }}>
        <option value="">字体</option>{fonts.map(font => <option key={font} value={font} style={{ fontFamily: font }}>{font}</option>)}
      </select>
      <NumberField label="字号（磅）" value={style.fontSize} fallback={11} min={1} max={400} step={0.5} disabled={disabled} onApply={fontSize => onApply({ fontSize })} />
      <label className="office-word-swatch" title="文字颜色">
        <Baseline size={16} aria-hidden="true" />
        <input aria-label="文字颜色" type="color" disabled={disabled} value={`#${style.color && style.color !== 'auto' ? style.color : '000000'}`}
          onChange={event => onApply({ color: event.target.value.slice(1).toUpperCase() })} />
      </label>
    </RibbonRow>
    <RibbonRow>
      {children}
      <RibbonButton label="上标" icon={Superscript} aria-pressed={style.verticalAlign === 'superscript'} disabled={disabled} onClick={() => onApply({ verticalAlign: style.verticalAlign === 'superscript' ? 'baseline' : 'superscript' })} />
      <RibbonButton label="下标" icon={Subscript} aria-pressed={style.verticalAlign === 'subscript'} disabled={disabled} onClick={() => onApply({ verticalAlign: style.verticalAlign === 'subscript' ? 'baseline' : 'subscript' })} />
      <label className="office-word-swatch" title="文字高亮">
        <Highlighter size={16} aria-hidden="true" />
        <span style={{ background: style.highlight && wordHighlightColors[style.highlight] || 'transparent' }} />
        <select aria-label="文字高亮" disabled={disabled} value={style.highlight ?? ''} onChange={event => onApply({ highlight: event.target.value as DocxTextStyle['highlight'] })}>
          <option value="" hidden disabled>文字高亮</option>
          {Object.entries(highlights).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </RibbonRow>
  </RibbonGroup>
}

export function WordParagraphControls({ style, disabled, onApply }: { style: DocxParagraphStyle; disabled: boolean; onApply(style: DocxParagraphStyle): void }) {
  return <>
    <RibbonGroup label="项目符号与行距">
      <RibbonRow>
        <select aria-label="段落列表" disabled={disabled} value={style.list ?? 'none'} onChange={event => onApply({ list: event.target.value as DocxParagraphStyle['list'] })}>
          <option value="none">无列表</option><option value="bullet">项目符号</option><option value="decimal">编号列表</option>
        </select>
        {style.list && style.list !== 'none' && <select aria-label="列表级别" disabled={disabled} value={style.listLevel ?? 0} onChange={event => onApply({ listLevel: Number(event.target.value) })}>{Array.from({ length: 9 }, (_, level) => <option key={level} value={level}>第 {level + 1} 级</option>)}</select>}
      </RibbonRow>
      <RibbonRow>
        <select aria-label="段落行距" disabled={disabled} value={style.lineSpacing ?? 1} onChange={event => onApply({ lineSpacing: Number(event.target.value) })}>
          {[...new Set([1, 1.15, 1.5, 2, 2.5, 3, ...(style.lineSpacing ? [style.lineSpacing] : [])])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value} 倍行距</option>)}
        </select>
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="缩进（磅）">
      <RibbonRow>
        <NumberField label="左缩进（磅）" value={style.indentLeft ?? 0} disabled={disabled} onApply={indentLeft => onApply({ indentLeft })} />
        <NumberField label="右缩进（磅）" value={style.indentRight ?? 0} disabled={disabled} onApply={indentRight => onApply({ indentRight })} />
      </RibbonRow>
      <RibbonRow>
        <NumberField label="首行缩进（磅）" value={style.firstLineIndent ?? 0} min={-1440} disabled={disabled} onApply={firstLineIndent => onApply({ firstLineIndent })} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="间距（磅）">
      <RibbonRow>
        <NumberField label="段前（磅）" value={style.spaceBefore ?? 0} max={1584} disabled={disabled} onApply={spaceBefore => onApply({ spaceBefore })} />
      </RibbonRow>
      <RibbonRow>
        <NumberField label="段后（磅）" value={style.spaceAfter ?? 0} max={1584} disabled={disabled} onApply={spaceAfter => onApply({ spaceAfter })} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="分页">
      <RibbonRow>
        <label><input type="checkbox" aria-label="与下段同页" disabled={disabled} checked={style.keepNext ?? false} onChange={event => onApply({ keepNext: event.target.checked })} />与下段同页</label>
      </RibbonRow>
      <RibbonRow>
        <label><input type="checkbox" aria-label="段前分页" disabled={disabled} checked={style.pageBreakBefore ?? false} onChange={event => onApply({ pageBreakBefore: event.target.checked })} />段前分页</label>
      </RibbonRow>
    </RibbonGroup>
  </>
}
