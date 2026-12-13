import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, TableProperties, X } from 'lucide-react'
import { FitRow } from '../../ui/FitRow'
import { columnName, type CellRange } from './xlsxGridModel'
import { crossSummary, findCells, replaceTextCells, summaries, summarySheetName, type ChartAdd, type FindMatch, type SheetEdit, type Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { xlsxAreaLabel } from './xlsxGridSelection'
import './xlsxProductivityTools.css'

interface Actions {
  sheet: Worksheet
  sheets: Worksheet[]
  disabled: boolean
  commit(edits: SheetEdit[]): Promise<boolean>
}

export function XlsxFindBar({ sheet, sheets, disabled, commit, onClose, onJump, scope, showReplace: replace, onReplaceChange }: Actions & {
  scope?: { sheet: string; areas: readonly string[] }
  showReplace: boolean
  onReplaceChange(replace: boolean): void
  onClose(): void
  onJump(match: FindMatch): void
}) {
  const [text, setText] = useState(''), [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false), [exact, setExact] = useState(false), [formulas, setFormulas] = useState(false)
  const [where, setWhere] = useState(scope ? 'selection' : 'sheet')
  const [current, setCurrent] = useState(-1), [notice, setNotice] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // The captured selection belongs to the worksheet, even if its name is reused by another tab.
  const [origin, setOrigin] = useState(() => {
    const source = scope && sheets.find(s => s.name === scope.sheet)
    return source && { part: source.part, sheetId: source.sheetId, name: source.name }
  })
  const selectedSheet = origin && sheets.find(s => origin.part
    ? s.part === origin.part && s.sheetId === origin.sheetId : s.name === origin.name)
  // A newly inserted sheet can reuse both the deleted sheet's part and its sheetId.
  useEffect(() => { if (origin && !selectedSheet) setOrigin(undefined) }, [origin, selectedSheet])
  const scopeLabel = scope && `${selectedSheet?.name ?? scope.sheet}!${scope.areas.join('、')}`
  const searchSheet = where === 'selection' ? selectedSheet : where === 'sheet' ? sheet : undefined
  const otherTab = where === 'selection' && selectedSheet?.name !== sheet.name
  const noticeVersion = useRef(0)
  const query = useMemo(() => ({ text, caseSensitive, exact, formulas }), [text, caseSensitive, exact, formulas])
  const matches = useMemo(() => findCells(where === 'book' ? sheets : searchSheet ? [searchSheet] : [],
    query, where === 'selection' ? scope?.areas : undefined), [sheets, searchSheet, where, scope, query])
  useEffect(() => { setCurrent(-1) }, [query, where, searchSheet?.name, sheets])
  useEffect(() => { noticeVersion.current++; setNotice('') }, [query, where, searchSheet?.name, replacement])
  const next = (direction: number) => {
    if (!matches.length || disabled) return
    const target = ((current < 0 && direction < 0 ? 0 : current) + direction + matches.length) % matches.length
    setCurrent(target); setNotice('')
    onJump(matches[target])
    requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
  }
  const available = matches.filter(item => item.replaceable)
  const apply = async (all: boolean) => {
    const version = noticeVersion.current
    try {
      const edits = replaceTextCells(all ? available : matches[current] ? [matches[current]] : [], query, replacement)
      if (!edits.length) { setNotice('没有需要修改的文本。'); return }
      if (await commit(edits) && version === noticeVersion.current) { setNotice(`已替换 ${edits.length} 个单元格`); setCurrent(-1) }
    } catch (reason) { if (version === noticeVersion.current) setNotice(reason instanceof Error ? reason.message : String(reason)) }
  }
  const status = disabled ? '请先按 Enter 确认输入'
    : otherTab && !selectedSheet ? '原选区已失效，请更改查找范围或重新打开查找'
    : otherTab && replace ? `请返回「${selectedSheet?.name}」替换原选区，或更改查找范围`
    : notice || (text && (matches[current] ? `${current + 1}/${matches.length} · ${matches[current].sheet}!${matches[current].cell}` : `${matches.length} 处`))
  return <div role="search" aria-label="查找与替换" className="office-xlsx-find"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onClose() }
      if (event.key === 'Enter' && event.target === field.current) { event.preventDefault(); next(event.shiftKey ? -1 : 1) }
    }}>
    <FitRow className="office-xlsx-commandbar">
    <input ref={field} autoFocus type="search" maxLength={32767} aria-label="查找内容" placeholder="查找可见单元格" value={text} onChange={e => setText(e.target.value)} />
    <select aria-label="查找范围" title={where === 'selection' ? scopeLabel : undefined} value={where} onChange={e => setWhere(e.target.value)}>
      {scope && <option value="selection">选区 · {scopeLabel}</option>}
      <option value="sheet">当前表</option><option value="book">工作簿</option>
    </select>
    <label><input type="checkbox" checked={caseSensitive} onChange={e => setCaseSensitive(e.target.checked)} />区分大小写</label>
    <label><input type="checkbox" checked={exact} onChange={e => setExact(e.target.checked)} />完整匹配</label>
    <label><input type="checkbox" checked={formulas} onChange={e => setFormulas(e.target.checked)} />查公式</label>
    <button type="button" className="office-xlsx-icon" aria-label="上一处" title="上一处 · Shift+Enter" disabled={disabled || !matches.length} onClick={() => next(-1)}><ArrowUp size={16} /></button>
    <button type="button" className="office-xlsx-icon" aria-label="下一处" title="下一处 · Enter" disabled={disabled || !matches.length} onClick={() => next(1)}><ArrowDown size={16} /></button>
    <span role="status" title={status}>{status}</span>
    <button type="button" aria-expanded={replace} onClick={() => onReplaceChange(!replace)}>替换</button>
    <button type="button" className="office-xlsx-icon" aria-label="关闭查找" title="关闭查找 · Esc" onClick={onClose}><X size={16} /></button>
    </FitRow>
    {replace && <FitRow className="office-xlsx-commandbar office-xlsx-replace">
      <input aria-label="替换为" maxLength={32767} placeholder="留空清除" value={replacement} onChange={e => setReplacement(e.target.value)} />
      <button type="button" disabled={disabled || otherTab || !matches[current]?.replaceable} onClick={() => void apply(false)}>替换当前项</button>
      <button type="button" disabled={disabled || otherTab || !available.length} onClick={() => void apply(true)}>全部替换 ({available.length})</button>
      <span>仅替换文本常量，数字、公式和隐藏行列保持原样。</span>
    </FitRow>}
  </div>
}

export function XlsxChartComposer({ sheet, disabled, commit, range }: Omit<Actions, 'sheets'> & { range: string }) {
  const [title, setTitle] = useState(''), [kind, setKind] = useState<ChartAdd['kind']>('column'), [dataLabels, setLabels] = useState(false)
  return <form className="office-xlsx-tools" onSubmit={event => {
    event.preventDefault()
    if (!disabled && range.includes(':')) void commit([{ type: 'chartAdd', sheet: sheet.name, range, kind, title, dataLabels }])
  }}>
    <strong>插入原生图表 · {range}</strong>
    <p>选中含标题的数据。首列为分类，其余列为数值，最多 200 行数据。</p>
    <div>
      <select aria-label="插入图表类型" value={kind} onChange={e => setKind(e.target.value as ChartAdd['kind'])}>
        <option value="column">柱状图</option><option value="bar">条形图</option><option value="line">折线图</option>
        <option value="pie">饼图</option><option value="donut">圆环图</option>
      </select>
      <input aria-label="图表标题" maxLength={255} placeholder="标题（可选）" value={title} onChange={e => setTitle(e.target.value)} />
    </div>
    <div>
      <label><input type="checkbox" checked={dataLabels} onChange={e => setLabels(e.target.checked)} />显示数值</label>
      <button type="submit" disabled={disabled || !range.includes(':')}>插入图表</button>
    </div>
  </form>
}

export function XlsxSummaryPanel({ sheet, sheets, cells, disabled, commit, area, onCreated, onClose }: Actions & {
  cells: ReadonlyMap<string, Worksheet['cells'][number]>
  area: CellRange
  onCreated(name: string): void
  onClose(): void
}) {
  const [group, setGroup] = useState(area.first.column), [split, setSplit] = useState(0), [measure, setMeasure] = useState(area.last.column)
  const [method, setMethod] = useState<keyof typeof summaries>('sum')
  const result = useMemo(() => {
    let formulas = false
    try {
      const rows = crossSummary(sheet, cells, area, group, split, measure, method, () => { formulas = true })
      return { rows, formulas }
    } catch (reason) {
      return { formulas, error: reason instanceof Error ? reason.message : String(reason) }
    }
  }, [sheet, cells, area.first.row, area.first.column, area.last.row, area.last.column, group, split, measure, method])
  const fields = area.first.row === area.last.row || (area.last.column - area.first.column + 1) * (area.last.row - area.first.row + 1) > 20000 ? [] :
    Array.from({ length: area.last.column - area.first.column + 1 }, (_, i) => {
      const value = area.first.column + i, code = columnName(value), header = cells.get(code + area.first.row)
      return <option key={value} value={value}>{code} · {header?.display ?? String(header?.value ?? '无标题')}</option>
    })
  const canCreate = !disabled && (!!result.rows || result.formulas)
  const create = async () => {
    if (!canCreate) return
    const target = summarySheetName(sheets.map(s => s.name))
    if (await commit([{ type: 'crossSummary', sheet: sheet.name, range: xlsxAreaLabel(area),
      groupColumn: group, ...(split ? { splitColumn: split } : {}), valueColumn: measure, method }])) onCreated(target)
  }
  return <aside className="office-xlsx-charts" aria-label="交叉汇总">
    <header className="office-xlsx-charts__header"><h2><TableProperties size={16} aria-hidden="true" />交叉汇总</h2><button type="button" aria-label="关闭交叉汇总" title="关闭交叉汇总" onClick={onClose}><X size={16} /></button></header>
    <div className="office-xlsx-tools">
      <p>首行为字段名。按可见行和分组显示值统计，结果以当前快照写入新表，源表变化后需重新生成。</p>
      {!!fields.length && <>
        <label>行分组<select value={group} onChange={e => setGroup(Number(e.target.value))}>{fields}</select></label>
        <label>列分组<select value={split} onChange={e => setSplit(Number(e.target.value))}><option value="0">不分列</option>{fields}</select></label>
        <label>汇总字段<select value={measure} onChange={e => setMeasure(Number(e.target.value))}>{fields}</select></label>
        <label>汇总方式<select value={method} onChange={e => setMethod(e.target.value as typeof method)}>{Object.entries(summaries).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      </>}
      {!disabled && result.formulas && <p role="status">{result.rows ? '预览使用当前公式缓存' : '当前公式缓存无法生成预览'}，写入前会重新计算公式，结果以新工作表为准。</p>}
      {disabled ? <p role="status">请确认输入并选择一个连续区域。</p> : result.error && !result.formulas ? <p role="status">{result.error}</p> : result.rows && <>
        <div className="office-xlsx-chart__table">
          <table aria-label="汇总预览">
            <thead><tr>{result.rows[0].slice(0, 20).map((text, i) => <th key={i}>{text}</th>)}</tr></thead>
            <tbody>{result.rows.slice(1, 31).map((row, i) => <tr key={i}>{row.slice(0, 20).map((value, j) => <td key={j}>{value}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <p>共 {result.rows.length - 1} 组，{result.rows[0].length} 列。预览最多显示 30 组、20 列。</p>
      </>}
      <button type="button" disabled={!canCreate} onClick={() => void create()}>写入新工作表</button>
    </div>
  </aside>
}
