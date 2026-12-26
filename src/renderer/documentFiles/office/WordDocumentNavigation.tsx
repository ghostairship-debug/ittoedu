import { useLayoutEffect, useRef, useState } from 'react'
import { BetweenHorizontalStart, FilePlus2, SeparatorHorizontal } from 'lucide-react'
import type { DocxSectionSettings } from '../../../shared/workbench/docxAdvancedEditing'
import { RibbonButton, RibbonGroup } from './OfficeRibbon'
import { currentWordOutlineEntry, type WordOutlineEntry } from './wordDocumentOutline'

function outlineSearchText(value: string) {
  return value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase()
}

export function WordDocumentOutline({ entries, sections, paragraph, onNavigate, onSection, onClose }: {
  entries: WordOutlineEntry[]; sections: DocxSectionSettings[]; paragraph?: number;
  onNavigate(index: number): void; onSection(section: number, paragraph: number): void; onClose(): void;
}) {
  const [filter, setFilter] = useState(''), list = useRef<HTMLOListElement>(null)
  const query = outlineSearchText(filter)
  const visible = query ? entries.filter(entry => outlineSearchText(entry.text).includes(query)) : entries
  const current = currentWordOutlineEntry(entries, paragraph)
  useLayoutEffect(() => {
    // Follow a change of heading, never each keystroke in the same section.
    if (current === undefined || query) return
    const viewport = list.current?.parentElement
    const heading = list.current?.querySelector('[aria-current="location"]')
    if (!viewport || !heading) return
    const bounds = viewport.getBoundingClientRect(), item = heading.getBoundingClientRect()
    if (item.top < bounds.top) viewport.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) viewport.scrollTop += item.bottom - bounds.bottom
  }, [current, query])
  return <nav className="office-word-outline" aria-label="文档大纲">
    <div className="office-word-outline-title"><strong>文档大纲</strong><button type="button" aria-label="收起文档大纲" onClick={onClose}>收起</button></div>
    <input aria-label="筛选大纲标题" placeholder="筛选标题" value={filter} onChange={event => setFilter(event.target.value)} />
    <div className="office-word-outline-items">
      {!entries.length && <p className="office-leaf-hint">应用标题样式后，可在此直接定位。</p>}
      {!!entries.length && !visible.length && <p className="office-leaf-hint">没有匹配的标题</p>}
      <ol ref={list} onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !(event.target instanceof HTMLButtonElement)) return
        const buttons = Array.from(list.current?.querySelectorAll('button') ?? []), index = buttons.indexOf(event.target)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
        event.preventDefault(); buttons[next]?.focus()
      }}>{visible.map(entry => <li key={entry.index}><button type="button" aria-label={`定位标题：${entry.text || '空标题'}`} aria-current={entry.index === current ? 'location' : undefined} title={`标题 ${entry.level + 1} · ${entry.text || '空标题'}`} style={{ paddingInlineStart: 8 + entry.level * 12 }} onClick={() => onNavigate(entry.index)}><small>{entry.level + 1}</small><span>{entry.text || '空标题'}</span></button></li>)}</ol>
      {sections.length > 1 && <div className="office-word-outline-sections"><strong>节位置</strong>{sections.map(section => <button type="button" key={section.index} aria-label={`定位第 ${section.index + 1} 节`} onClick={() => onSection(section.index, section.startParagraph ?? 0)}>第 {section.index + 1} 节{section.index > 0 ? ` · ${section.startType === 'continuous' ? '连续' : section.startType === 'nextPage' ? '下一页' : '原件设置'}` : ''}</button>)}</div>}
    </div>
  </nav>
}

export function WordBreakControls({ disabled, onInsert }: { disabled: boolean; onInsert(kind: 'page' | 'nextPage' | 'continuous'): void }) {
  const hint = '将光标放入普通正文，分节标记可在连续编辑视图中定位。'
  return <RibbonGroup label="分页与分节" toolbarLabel="Word 分页与分节">
    <RibbonButton icon={SeparatorHorizontal} label="在光标处分页" caption="分页" disabled={disabled}
      title={`在光标处分为两段，后段从新页开始（Ctrl+Enter）\n${hint}`} onClick={() => onInsert('page')} />
    <RibbonButton icon={FilePlus2} label="插入下一页分节" caption="下页分节" style={{ paddingInline: 3 }} disabled={disabled}
      title={`新节从下一页开始，沿用页面与页眉页脚设置，页码继续编号\n${hint}`} onClick={() => onInsert('nextPage')} />
    <RibbonButton icon={BetweenHorizontalStart} label="插入连续分节" caption="连续分节" style={{ paddingInline: 3 }} disabled={disabled}
      title={`新节从下一段继续，沿用页面与页眉页脚设置，页码继续编号\n${hint}`} onClick={() => onInsert('continuous')} />
  </RibbonGroup>
}
