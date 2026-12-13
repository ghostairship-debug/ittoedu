import { useEffect, useState } from 'react'
import { Columns2 } from 'lucide-react'
import type { DocxAdvancedEdit, DocxSectionSettings, DocxSectionStory } from '../../../shared/workbench/docxAdvancedEditing'
import { RibbonButton, RibbonGroup, RibbonRow } from './OfficeRibbon'

export type WordStoryEdit = Extract<DocxAdvancedEdit, { type: 'sectionStory' }>
export function WordPageFurnitureControls({ sections, sectionIndex, variant, visible, busy, onSection, onVariant, onVisible, onColumns }: {
  sections: DocxSectionSettings[]; sectionIndex: number; variant: DocxSectionStory['variant']; visible: boolean; busy: boolean;
  onSection(index: number): void; onVariant(variant: DocxSectionStory['variant']): void; onVisible(value: boolean): void;
  onColumns(edit: Extract<DocxAdvancedEdit, { type: 'sectionColumns' }>): void;
}) {
  const section = sections.find(section => section.index === sectionIndex) ?? sections[0], columns = section?.columns
  const [count, setCount] = useState(columns?.count ?? 1), [space, setSpace] = useState(columns?.space ?? 12.7), [separator, setSeparator] = useState(columns?.separator ?? false)
  useEffect(() => { setCount(columns?.count ?? 1); setSpace(columns?.space ?? 12.7); setSeparator(columns?.separator ?? false) }, [section?.index, columns?.count, columns?.space, columns?.separator])
  if (!section) return null
  const columnsDisabled = busy || !columns?.editable
  return <>
    <RibbonGroup label="页眉页脚">
      <RibbonRow>
        <select aria-label="页眉页脚节" value={section.index} disabled={busy} style={{ width: 80 }} onChange={event => onSection(Number(event.target.value))}>
          {sections.map(item => <option key={item.index} value={item.index}>第 {item.index + 1} 节</option>)}
        </select>
        <select aria-label="页眉页脚类型" value={variant} disabled={busy} style={{ width: 80 }} onChange={event => onVariant(event.target.value as DocxSectionStory['variant'])}>
          <option value="default">常规页</option><option value="first">首页</option><option value="even">偶数页</option>
        </select>
      </RibbonRow>
      <RibbonRow>
        <label><input type="checkbox" checked={visible} onChange={event => onVisible(event.target.checked)} />显示页眉页脚入口</label>
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="分栏设置">
      <RibbonRow>
        <select aria-label="分栏数" value={count} disabled={columnsDisabled} style={{ width: count > 3 ? 102 : 80 }} onChange={event => setCount(Number(event.target.value))}>
          {count > 3 && <option value={count}>{count} 栏（原件）</option>}<option value={1}>一栏</option><option value={2}>两栏</option><option value={3}>三栏</option>
        </select>
        <label><input aria-label="栏间分隔线" type="checkbox" checked={separator} disabled={columnsDisabled} onChange={event => setSeparator(event.target.checked)} />分隔线</label>
      </RibbonRow>
      <RibbonRow>
        <label className="office-word-number-field">栏间距（毫米）<input aria-label="栏间距（毫米）" type="number" min="0" max="50" step="0.1" value={space} disabled={columnsDisabled} onChange={event => setSpace(Number(event.target.value))} /></label>
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="当前节">
      <RibbonButton icon={Columns2} label="应用分栏" caption="应用分栏" disabled={columnsDisabled || count > 3 || !Number.isFinite(space) || space < 0 || space > 50}
        onClick={() => onColumns({ type: 'sectionColumns', section: section.index, count, space, separator })} />
      <span className="office-leaf-hint" style={{ width: '17em', whiteSpace: 'normal', textWrap: 'balance', lineHeight: '17px' }}>
        {columns?.message ?? <>分栏仅应用于当前节。<br />编辑时仍显示连续正文。</>}
      </span>
    </RibbonGroup>
  </>
}

export function WordPageStoryField({ section, story, draft, busy, onChange, onCommit, onCancel, onFocus, onComposition }: {
  section: number; story: DocxSectionStory; draft?: WordStoryEdit; busy: boolean;
  onChange(value: Pick<WordStoryEdit, 'text' | 'pageNumber'>): void; onCommit(): void; onCancel(): void; onFocus(): void; onComposition(value: boolean): void;
}) {
  const label = story.kind === 'header' ? '页眉' : '页脚', text = draft?.text ?? story.text, pageNumber = draft?.pageNumber ?? story.pageNumber
  return <section className={`office-word-story office-word-story-${story.kind}`} aria-label={`第 ${section + 1} 节${label}编辑`} onFocusCapture={onFocus}>
    <div className="office-word-story-caption"><span>第 {section + 1} 节 · {label}{story.variant === 'first' ? ' · 首页' : story.variant === 'even' ? ' · 偶数页' : ''}</span><span>{story.inherited ? '继承前节；修改仅作用于本节' : '修改仅作用于本节'}</span></div>
    <div className="office-word-story-line"><input aria-label={`${label}文字`} value={text} maxLength={3000} placeholder={`在此编辑${label}文字`} readOnly={!story.editable || busy}
      onChange={event => onChange({ text: event.target.value })} onCompositionStart={() => onComposition(true)} onCompositionEnd={() => onComposition(false)} onBlur={event => { if (!event.currentTarget.parentElement?.parentElement?.contains(event.relatedTarget as Node | null)) onCommit() }}
      onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') { event.preventDefault(); onCommit() } if (event.key === 'Escape') { event.preventDefault(); onCancel() } }} />
      {pageNumber && <span className="office-word-page-field" title="原生 PAGE 域，实际页码由分页计算">页码</span>}
    </div>
    <div className="office-word-story-actions"><label><input aria-label={`${label}显示页码`} type="checkbox" disabled={busy || !story.editable} checked={pageNumber} onChange={event => { onChange({ pageNumber: event.target.checked }); onCommit() }} />显示页码</label><button type="button" disabled={busy || !story.editable || !draft} onClick={onCommit}>{`应用${label}`}</button>{draft && <button type="button" disabled={busy} onClick={onCancel}>取消</button>}</div>
    {story.message && <p className="office-leaf-hint">{story.message}</p>}
  </section>
}
