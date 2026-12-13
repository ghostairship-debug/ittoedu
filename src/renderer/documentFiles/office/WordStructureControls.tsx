import { useEffect, useState } from 'react'
import {
  Columns3Cog, Eraser, FileCheck2, Grid2x2, Link2, Link2Off, PanelBottomClose, PanelRightClose,
  SquareDashed, Table2, TableCellsMerge, TableCellsSplit, TableColumnsSplit, TableRowsSplit,
} from 'lucide-react'
import type { DocxAdvancedEdit, DocxSectionSettings } from '../../../shared/workbench/docxAdvancedEditing'
import { RibbonButton, RibbonGroup, RibbonRow } from './OfficeRibbon'
import type { wordTableContext } from './wordTableContext'

type TableCommand = Extract<DocxAdvancedEdit, { type: 'tableStructure' }>['action']
type CellStyle = Pick<Extract<DocxAdvancedEdit, { type: 'tableCellStyle' }>, 'fill' | 'border'>

export function WordInsertControls({ busy, canLink, onInsertTable, onLink }: {
  busy: boolean
  canLink: boolean
  onInsertTable(rows: number, columns: number): void
  onLink(url: string | null): void
}) {
  const [rows, setRows] = useState(2), [columns, setColumns] = useState(2), [url, setUrl] = useState('')
  const validSize = Number.isInteger(rows) && Number.isInteger(columns) && rows >= 1 && rows <= 50 && columns >= 1 && columns <= 20
  return <>
    <RibbonGroup label="表格">
      <div className="office-ribbon__stack">
        <RibbonRow><label>行数<input aria-label="新表格行数" type="number" min="1" max="50" style={{ width: 52 }} value={rows} onChange={event => setRows(Number(event.target.value))} /></label></RibbonRow>
        <RibbonRow><label>列数<input aria-label="新表格列数" type="number" min="1" max="20" style={{ width: 52 }} value={columns} onChange={event => setColumns(Number(event.target.value))} /></label></RibbonRow>
      </div>
      <RibbonButton icon={Table2} label="插入表格" caption="插入" disabled={busy || !validSize} onClick={() => onInsertTable(rows, columns)} />
    </RibbonGroup>
    <RibbonGroup label="链接">
      <input aria-label="链接地址" placeholder="https:// 或 mailto:" type="url" style={{ width: 122 }} value={url} onChange={event => setUrl(event.target.value)} />
      <RibbonButton icon={Link2} label="设置链接" caption="设置" disabled={busy || !canLink || !/^(https?:\/\/|mailto:)[^\s]+$/i.test(url.trim())} onClick={() => onLink(url.trim())} />
      <RibbonButton icon={Link2Off} label="移除链接" caption="移除" disabled={busy || !canLink} onClick={() => onLink(null)} />
    </RibbonGroup>
  </>
}

export function WordTableControls({ busy, context, onTable, onCellStyle, onFixColumns }: {
  busy: boolean
  context: ReturnType<typeof wordTableContext>
  onTable(action: TableCommand): void
  onCellStyle(style: CellStyle): void
  onFixColumns?(): void
}) {
  const tableDisabled = busy || !context
  const sizing = context?.columnSizing
  return <>
    <RibbonGroup label="行与列">
      {([
        ['insertRow', '下方插入行', '插入行', TableRowsSplit],
        ['deleteRow', '删除当前行', '删除行', PanelBottomClose],
        ['insertColumn', '右侧插入列', '插入列', TableColumnsSplit],
        ['deleteColumn', '删除当前列', '删除列', PanelRightClose],
      ] as const).map(([action, label, caption, icon]) => <RibbonButton key={action} icon={icon} label={label} caption={caption}
        disabled={tableDisabled || !!context?.merged} onClick={() => onTable(action)} />)}
    </RibbonGroup>
    <RibbonGroup label="单元格">
      <RibbonButton icon={TableCellsMerge} label="合并所选单元格" caption="合并" disabled={tableDisabled || !!context?.merged || (context?.selectedCells ?? 0) < 2} onClick={() => onTable('mergeCells')} />
      <RibbonButton icon={TableCellsSplit} label="拆分合并单元格" caption="拆分" disabled={tableDisabled || !context?.canSplit} onClick={() => onTable('splitCell')} />
    </RibbonGroup>
    <RibbonGroup label="底纹与边框">
      <RibbonRow>
        <label>底纹<input aria-label="单元格底纹" type="color" style={{ width: 32, height: 24, padding: 1 }} defaultValue="#e8f0fb" disabled={tableDisabled} onChange={event => onCellStyle({ fill: event.target.value.slice(1).toUpperCase() })} /></label>
        <RibbonButton icon={Eraser} label="清除底纹" disabled={tableDisabled} onClick={() => onCellStyle({ fill: null })} />
      </RibbonRow>
      <RibbonRow>
        <RibbonButton icon={Grid2x2} label="显示边框" disabled={tableDisabled} onClick={() => onCellStyle({ border: { style: 'single', color: '65758A', width: 0.75 } })} />
        <RibbonButton icon={SquareDashed} label="隐藏边框" disabled={tableDisabled} onClick={() => onCellStyle({ border: { style: 'none', color: '65758A', width: 0.75 } })} />
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="位置与列宽">
      <div className="office-ribbon__stack">
        <RibbonRow>
          <span className="office-leaf-hint">{context ? `表格 ${context.table + 1} · ${context.row + 1} 行 ${context.column + 1} 列` : '将光标放入表格，或拖选多个单元格'}</span>
        </RibbonRow>
        {sizing && <RibbonRow>
          <span className="office-leaf-hint" role="status" aria-label="表格列宽状态" title={sizing.message}
            style={{ maxWidth: sizing.convertible ? 182 : 240, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{sizing.message}</span>
        </RibbonRow>}
      </div>
      {sizing?.convertible && <RibbonButton icon={Columns3Cog} label="固定列宽以调整" caption="固定列宽" disabled={busy || !onFixColumns} onClick={onFixColumns} />}
    </RibbonGroup>
  </>
}

export function WordPageSetupControls({ busy, sections, onPageSetup }: {
  busy: boolean
  sections: DocxSectionSettings[]
  onPageSetup(edit: Extract<DocxAdvancedEdit, { type: 'pageSetup' }>): void
}) {
  const [sectionIndex, setSectionIndex] = useState(0)
  const selected = sections[sectionIndex] ?? sections[0]
  const [page, setPage] = useState<DocxSectionSettings | undefined>(selected)
  useEffect(() => setPage(selected), [selected])
  if (!page) return null
  return <>
    <RibbonGroup label="节与纸张">
      <RibbonRow>
        <select aria-label="页面节" style={{ width: 68 }} value={sectionIndex} onChange={event => setSectionIndex(Number(event.target.value))}>
          {sections.map(section => <option key={section.index} value={section.index}>第 {section.index + 1} 节</option>)}
        </select>
        <select aria-label="纸张方向" style={{ width: 56 }} value={page.orientation} onChange={event => {
          const orientation = event.target.value as DocxSectionSettings['orientation']
          setPage({ ...page, orientation, width: page.height, height: page.width })
        }}>
          <option value="portrait">纵向</option><option value="landscape">横向</option>
        </select>
      </RibbonRow>
      <RibbonRow>
        <select aria-label="纸张规格" style={{ width: 128 }} value="" onChange={event => {
          const [width, height] = event.target.value === 'A4' ? [210, 297] : [215.9, 279.4]
          setPage({ ...page, ...(page.orientation === 'portrait' ? { width, height } : { width: height, height: width }) })
        }}>
          <option value="">纸张尺寸</option><option value="A4">A4</option><option value="Letter">Letter</option>
        </select>
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="尺寸（毫米）">
      {([['width', '宽'], ['height', '高']] as const).map(([key, label]) => <RibbonRow key={key}>
        <label>{label}<input aria-label={`纸张${label}度（毫米）`} style={{ width: 64 }} type="number" min="50" max="558.8" step="0.1"
          value={page[key]} onChange={event => setPage({ ...page, [key]: Number(event.target.value) })} /></label>
      </RibbonRow>)}
    </RibbonGroup>
    <RibbonGroup label="页边距（毫米）">
      {([[['top', '上'], ['bottom', '下']], [['left', '左'], ['right', '右']]] as const).map(pair => <RibbonRow key={pair[0][0]}>
        {pair.map(([key, label]) => <label key={key}>{label}<input aria-label={`${label}边距（毫米）`} style={{ width: 60 }} type="number" min="0" max="200" step="0.1"
          value={page.margins[key]} onChange={event => setPage({ ...page, margins: { ...page.margins, [key]: Number(event.target.value) } })} /></label>)}
      </RibbonRow>)}
    </RibbonGroup>
    <RibbonGroup label="页面设置">
      <RibbonButton icon={FileCheck2} label="应用页面设置" caption="应用" disabled={busy}
        onClick={() => onPageSetup({ type: 'pageSetup', section: page.index, width: page.width, height: page.height, orientation: page.orientation, margins: page.margins })} />
    </RibbonGroup>
  </>
}
