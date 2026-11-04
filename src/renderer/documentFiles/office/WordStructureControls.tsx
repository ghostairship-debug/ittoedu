import { useEffect, useState } from 'react'
import type { DocxAdvancedEdit, DocxSectionSettings } from '../../../shared/workbench/docxAdvancedEditing'
import type { wordTableContext } from './wordTableContext'

type TableCommand = Extract<DocxAdvancedEdit, { type: 'tableStructure' }>['action']
type CellStyle = Pick<Extract<DocxAdvancedEdit, { type: 'tableCellStyle' }>, 'fill' | 'border'>
export function WordStructureControls({ busy, context, canLink, sections, headings, onTable, onCellStyle, onInsertTable, onLink, onPageSetup, onNavigate, onFixColumns }: {
  busy: boolean; context: ReturnType<typeof wordTableContext>; canLink: boolean; sections: DocxSectionSettings[];
  headings: Array<{ index: number; text: string }>;
  onTable(action: TableCommand): void; onCellStyle(style: CellStyle): void; onInsertTable(rows: number, columns: number): void;
  onLink(url: string | null): void; onPageSetup(edit: Extract<DocxAdvancedEdit, { type: 'pageSetup' }>): void; onNavigate(index: number): void;
  onFixColumns?(): void;
}) {
  const [rows, setRows] = useState(2), [columns, setColumns] = useState(2), [url, setUrl] = useState(''), [sectionIndex, setSectionIndex] = useState(0)
  const selected = sections[sectionIndex] ?? sections[0]
  const [page, setPage] = useState<DocxSectionSettings | undefined>(selected)
  useEffect(() => setPage(selected), [selected])
  const tableDisabled = busy || !context
  return <details className="office-word-format-details"><summary>插入、表格与页面</summary>
    <div className="office-leaf-toolbar" role="toolbar" aria-label="Word 插入与导航">
      <label className="office-word-number-field">行数<input aria-label="新表格行数" type="number" min="1" max="50" value={rows} onChange={event => setRows(Number(event.target.value))} /></label>
      <label className="office-word-number-field">列数<input aria-label="新表格列数" type="number" min="1" max="20" value={columns} onChange={event => setColumns(Number(event.target.value))} /></label>
      <button type="button" disabled={busy || !Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || rows > 50 || columns < 1 || columns > 20} onClick={() => onInsertTable(rows, columns)}>插入表格</button>
      <input aria-label="链接地址" placeholder="https:// 或 mailto:" type="url" value={url} onChange={event => setUrl(event.target.value)} />
      <button type="button" disabled={busy || !canLink || !/^(https?:\/\/|mailto:)[^\s]+$/i.test(url.trim())} onClick={() => onLink(url.trim())}>设置链接</button>
      <button type="button" disabled={busy || !canLink} onClick={() => onLink(null)}>移除链接</button>
      <select aria-label="标题导航" value="" onChange={event => { if (event.target.value) onNavigate(Number(event.target.value)) }}><option value="">跳转到标题或分页段落</option>{headings.map(item => <option key={item.index} value={item.index}>第 {item.index + 1} 段 · {item.text.slice(0, 40) || '空段落'}</option>)}</select>
    </div>
    <div className="office-leaf-toolbar" role="toolbar" aria-label="Word 表格操作">
      <span className="office-leaf-hint">{context ? `表格 ${context.table + 1} · ${context.row + 1} 行 ${context.column + 1} 列` : '将光标放入表格，或拖选多个单元格'}</span>
      {context?.columnSizing && <span className="office-leaf-hint" role="status" aria-label="表格列宽状态">{context.columnSizing.message}</span>}
      {context?.columnSizing?.convertible && <button type="button" disabled={busy || !onFixColumns} onClick={onFixColumns}>固定列宽以调整</button>}
      {([['insertRow', '下方插入行'], ['deleteRow', '删除当前行'], ['insertColumn', '右侧插入列'], ['deleteColumn', '删除当前列']] as const).map(([action, label]) => <button key={action} type="button" disabled={tableDisabled || !!context?.merged} onClick={() => onTable(action)}>{label}</button>)}
      <button type="button" disabled={tableDisabled || !!context?.merged || (context?.selectedCells ?? 0) < 2} onClick={() => onTable('mergeCells')}>合并所选单元格</button>
      <button type="button" disabled={tableDisabled || !context?.canSplit} onClick={() => onTable('splitCell')}>拆分合并单元格</button>
      <label className="office-word-color-field">单元格底纹<input aria-label="单元格底纹" type="color" defaultValue="#e8f0fb" disabled={tableDisabled} onChange={event => onCellStyle({ fill: event.target.value.slice(1).toUpperCase() })} /></label>
      <button type="button" disabled={tableDisabled} onClick={() => onCellStyle({ fill: null })}>清除底纹</button>
      <button type="button" disabled={tableDisabled} onClick={() => onCellStyle({ border: { style: 'single', color: '65758A', width: 0.75 } })}>显示边框</button>
      <button type="button" disabled={tableDisabled} onClick={() => onCellStyle({ border: { style: 'none', color: '65758A', width: 0.75 } })}>隐藏边框</button>
    </div>
    {page && <div className="office-leaf-toolbar" role="toolbar" aria-label="Word 页面设置">
      <select aria-label="页面节" value={sectionIndex} onChange={event => setSectionIndex(Number(event.target.value))}>{sections.map(section => <option key={section.index} value={section.index}>第 {section.index + 1} 节</option>)}</select>
      <select aria-label="纸张方向" value={page.orientation} onChange={event => { const orientation = event.target.value as DocxSectionSettings['orientation']; setPage({ ...page, orientation, width: page.height, height: page.width }) }}><option value="portrait">纵向</option><option value="landscape">横向</option></select>
      <select aria-label="纸张规格" value="" onChange={event => { const dimensions = event.target.value === 'A4' ? [210, 297] : [215.9, 279.4]; setPage({ ...page, width: dimensions[page.orientation === 'portrait' ? 0 : 1], height: dimensions[page.orientation === 'portrait' ? 1 : 0] }) }}><option value="">纸张尺寸</option><option value="A4">A4</option><option value="Letter">Letter</option></select>
      {(['width', 'height'] as const).map((key, index) => <label className="office-word-number-field" key={key}>{index ? '高度' : '宽度'}（毫米）<input aria-label={index ? '纸张高度（毫米）' : '纸张宽度（毫米）'} type="number" min="50" max="558.8" step="0.1" value={page[key]} onChange={event => setPage({ ...page, [key]: Number(event.target.value) })} /></label>)}
      {([['top', '上'], ['bottom', '下'], ['left', '左'], ['right', '右']] as const).map(([key, label]) => <label className="office-word-number-field" key={key}>{label}边距（毫米）<input aria-label={`${label}边距（毫米）`} type="number" min="0" max="200" step="0.1" value={page.margins[key]} onChange={event => setPage({ ...page, margins: { ...page.margins, [key]: Number(event.target.value) } })} /></label>)}
      <button type="button" disabled={busy} onClick={() => onPageSetup({ type: 'pageSetup', section: page.index, width: page.width, height: page.height, orientation: page.orientation, margins: page.margins })}>应用页面设置</button>
    </div>}
  </details>
}
