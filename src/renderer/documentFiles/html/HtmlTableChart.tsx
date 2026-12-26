import { DismissibleError } from '../../ui/DismissibleError'
import { useContext, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChartColumn, X } from 'lucide-react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import { workbookScale } from '../../../shared/html/workbookScale'
import { valueAxisMaximumInput } from '../../ui/properties/valueAxisMaximum'
import { commitHtmlSource } from './commitHtmlSource'
import { reconcileHtmlRewrite } from '../../../shared/html/htmlRewrite'
import { parseTsv } from '../office/xlsxGridModel'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { prepareTableFigure, refreshTableCells, sourceTables, type DataTable, type ExcelTableSource } from './htmlTableFigureSource'
import { useXlsxChartSources } from './useXlsxChartSources'
import { HtmlTableLinks, useTableLinks, type TableLinks } from '../../workbench/xlsxTableLinks'
import { refreshTrialFigure } from './refreshTrialFigure'
import './htmlTableChart.css'

interface Props {
  committed: DocumentSnapshot
  analysis: HtmlSourceAnalysis
  documents?: DocumentHostAPI
  onInserted?(position: { revision: number; from: number }): void
}

function ChartDialog({ committed, analysis, documents, onInserted, close: dismiss, excel, origins }: Props & {
  close(): void
  excel: ReturnType<typeof useXlsxChartSources>
  origins: TableLinks<ExcelTableSource>
}) {
  const tables = useMemo(() => sourceTables(analysis), [analysis])
  const [selection, select] = useState(tables.length ? '0' : excel.sources[0]?.id ?? 'paste')
  const [pasted, paste] = useState('')
  const [selectedCategory, setCategory] = useState(0)
  const [selectedValue, setValue] = useState(1)
  const dialog = useRef<HTMLDialogElement>(null)
  const close = () => { dialog.current?.close?.(); dismiss() }
  const [reading, setReading] = useState<number>()
  const [asHeader, setAsHeader] = useState<boolean>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // Only the single equally divided ruler has a division count. A CSS
  // grid (including one beside a ruler) cannot identify this control.
  const [axis] = useState(() => {
    const scale = workbookScale(analysis.source)
    if (scale?.divisions) return { scale, entry: committed, input: valueAxisMaximumInput(true, scale.divisions) }
  })
  const [maximum, setMaximum] = useState(String(axis?.scale.maximum ?? ''))
  async function changeRange() {
    if (!axis || busy || Number(maximum) === axis.scale.maximum) return
    const issue = axis.input.validate(maximum)
    if (issue) { setError(issue); return }
    setBusy(true)
    try {
      await commitHtmlSource(axis.entry, axis.scale.change(Number(maximum)), documents)
      close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const [enableTrial, setEnableTrial] = useState(false)
  const [takeaway, setTakeaway] = useState(false)
  const [trialCell, setTrialCell] = useState('')
  const table: DataTable = useMemo(() => {
    if (selection === 'paste') return { label: '粘贴选区', rows: pasted ? parseTsv(pasted) : [], headers: 1 }
    if (tables[Number(selection)]) return tables[Number(selection)]
    try { return { ...excel.read(selection), headers: 1 } }
    catch (reason) { return { label: '', rows: [], headers: 1, issue: (reason as Error).message } }
  }, [selection, tables, pasted, excel])
  const { rows } = table
  const trials = useMemo(() => table.coordinates && !table.issue && !table.node ? excel.trials(selection) : [], [table, excel, selection])
  const trial = enableTrial ? trials.find(item => item.input === trialCell) ?? trials[0] : undefined
  const tableId = table.node?.attributes.id
  const { documentId, epoch } = committed
  const origin = tableId && tables.filter(item => item.node?.attributes.id === tableId).length === 1
    ? origins.get(documentId, epoch, tableId) : undefined
  async function forgetSource() {
    if (!origin || !tableId || busy) return
    setBusy(true)
    setError('')
    try {
      await origins.forget(documentId, epoch, tableId)
      setNotice('已取消本机关联。网页表格、图表和读数均已保留。')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const headers = asHeader === undefined ? table.headers : Number(asHeader)
  const line = reading ?? rows.length - 1
  const columns = (rows[0] ?? []).map((_, i) => <option key={i} value={i}>{headers && rows[headers - 1]?.[i] || '第 ' + (i + 1) + ' 列'}</option>)
  // A new paste can have fewer columns. Keep valid choices and use the
  // same fallback in the controls, reading preview and submitted chart.
  const category = selectedCategory < columns.length ? selectedCategory : selectedValue === 0 ? 1 : 0
  const value = selectedValue < columns.length ? selectedValue : category === 1 ? 0 : 1
  const issue = table.issue || (rows.length && (rows.length <= headers || columns.length < 2) ? '至少需要两列和一行数据。' : '')
  async function insert(refreshId?: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const options = { category, value, headers, reading: line, ...(trial && takeaway ? { takeaway: true } : {}) }
      const importedId = !table.node && selection !== 'paste' ? 'table-' + crypto.randomUUID() : undefined
      const next = refreshId && origin ? excel.read(refreshId) : undefined
      const input = origin?.trial?.input
      const calculation = next && input && refreshId ? excel.trials(refreshId).find(item => item.input === input)
        : importedId ? trial : undefined
      if (next && input && !calculation) throw new Error(`原试算输入 ${input} 已不可用，请核对工作表中的输入格与整数范围。原试算已保留。`)
      const series = await calculation?.calculate()
      const update = next && origin ? series
        ? refreshTrialFigure(analysis, table, origin, { ...next, headers: origin.options.headers }, series)
        : refreshTableCells(analysis, table, origin, next.rows, next.coordinates) : undefined
      const preserved = update?.conflicts.length ? '以下内容未同步，请核对网页和原表。' + update.conflicts.join('、') + '。' : ''
      if (update && !update.changes) {
        if (!preserved && origin && tableId && next && refreshId && refreshId !== origin.id) {
          origins.remember(documentId, epoch, tableId, { ...origin, id: refreshId, label: next.label })
          setNotice('已更换关联选区，表格数值不变。')
        } else setNotice(preserved || '原选区没有新的变化。')
        return
      }
      if (update) await commitHtmlSource(committed, reconcileHtmlRewrite(analysis.source, update.source).source, documents)
      else {
        const { source, figureStart } = prepareTableFigure(analysis, table, options, importedId, series)
        const revision = await commitHtmlSource(committed, source, documents)
        onInserted?.({ revision, from: figureStart })
      }
      if (importedId) origins.remember(documentId, epoch, importedId,
        { id: selection, label: table.label, rows, options, coordinates: table.coordinates, trial: series })
      if (origin && next && update && tableId && refreshId) origins.remember(documentId, epoch, tableId,
        { ...origin, id: refreshId, label: next.label, rows: update.rows, trial: series })
      if (preserved) { setNotice(preserved); return }
      close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  return <dialog ref={element => { dialog.current = element; if (element && !element.open) element.showModal() }} className="html-table-chart" aria-label="表格作图"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <form onChange={() => { setError(''); setNotice('') }} onSubmit={event => { event.preventDefault(); void insert() }}>
      <header><strong>表格作图</strong><button type="button" disabled={busy} className="icon-button" aria-label="关闭作图" onClick={close}><X size={16} /></button></header>
      {axis && <div className="html-table-chart__refresh">
        <span>本页已有图表 · 从 0 起，保留 {axis.scale.divisions} 个等距区间</span>
        <label>{axis.input.label}<input type="text" inputMode="numeric" disabled={busy} value={maximum}
          onChange={event => setMaximum(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            void changeRange()
          }} /></label>
        <button type="button" disabled={busy || Number(maximum) === axis.scale.maximum}
          onClick={() => void changeRange()}>修改范围</button>
      </div>}
      <label>数据来源<select value={selection} disabled={busy} onChange={event => {
        setEnableTrial(false); setTrialCell(''); setTakeaway(false)
        select(event.target.value); setReading(undefined); setAsHeader(undefined); setCategory(0); setValue(1)
      }}>
        {tables.map((item, i) => <option value={i} key={i}>{item.label}</option>)}
        {excel.sources.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
        <option value="paste">粘贴表格选区</option>
      </select></label>
      {origin && <div className="html-table-chart__refresh">
        <span>{origin.label}{origin.trial && ` · 试算 ${origin.trial.input}`}</span>
        <button type="button" disabled={busy} onClick={() => void insert(origin.id)}>{busy && origin.trial ? '正在重算…' : '从原选区刷新'}</button>
        {excel.replacements(origin.id).map(item => <button type="button" key={item.id} disabled={busy}
          style={{ maxWidth: '100%' }} onClick={() => void insert(item.id)}>改用「{item.label}」刷新</button>)}
        <button type="button" title="只移除本机记住的来源和比对值，保留网页内容" disabled={busy}
          onClick={() => void forgetSource()}>取消本机关联</button>
      </div>}
      <DismissibleError message={origins.storageIssue} />
      {selection === 'paste' && <textarea aria-label="粘贴表格选区" placeholder="从 Excel 复制表格，在此粘贴。每行一条记录，列之间用制表符分隔。" rows={4}
        value={pasted} disabled={busy} onChange={event => { paste(event.target.value); setReading(undefined) }} />}
      {rows.length > 0 && <label className="html-table-chart__header">
        <input type="checkbox" checked={headers > 0} disabled={busy || table.headers > 1}
          onChange={event => { setAsHeader(event.target.checked); setReading(undefined) }} />
        {table.headers > 1 ? `前 ${headers} 行是表头` : '首行是表头'}
      </label>}
      {!issue && rows.length > 0 && <>
        <div className="html-table-chart__columns">
          <label>分类列<select value={category} disabled={busy} onChange={e => setCategory(Number(e.target.value))}>{columns}</select></label>
          <label>数值列<select value={value} disabled={busy} onChange={e => setValue(Number(e.target.value))}>{columns}</select></label>
        </div>
        <label>重点读数<select value={line} disabled={busy} onChange={e => setReading(Number(e.target.value))}>
          {rows.slice(headers).map((row, i) => <option key={i} value={i + headers}>{i + headers + 1}　{row[category]}　{row[value]}</option>)}
        </select></label>
        {trials.length > 0 && <label className="html-table-chart__header"><input type="checkbox"
          checked={enableTrial} disabled={busy} onChange={e => setEnableTrial(e.target.checked)} />允许读者试算</label>}
        {trial && <label>试算输入<select value={trial.input} disabled={busy} onChange={e => setTrialCell(e.target.value)}>
          {trials.map(item => <option key={item.input} value={item.input}>{item.input}　原值 {item.original}　范围 {item.minimum} 到 {item.maximum}</option>)}
        </select></label>}
        {trial && <label className="html-table-chart__header"><input type="checkbox" disabled={busy} checked={takeaway}
          onChange={event => setTakeaway(event.target.checked)} />允许读者带走试算结果</label>}
      </>}
      {error ? <DismissibleError message={error} onDismiss={() => setError('')} />
        : issue ? <p role="alert">{issue}</p> : notice ? <p role="status">{notice}</p>
        : trial ? <p role="status">{busy ? '正在用工作簿公式计算 ' + (trial.maximum - trial.minimum + 1) + ' 组结果…'
          : '试算在副本中计算，读者的操作不改动原表。保存后，本机会记住来源和比对值，支持从原选区刷新。'}</p>
        : <p>{table.node ? '图表插在原表下方。' : selection === 'paste' ? '网页将保留可编辑的表格副本。'
          : '插入选区的可见值。保存后，本机会记住来源和比对值，可在这里取消关联。'}修改网页表格后，图表和读数同步更新。</p>}
      <footer><button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" disabled={busy || !!issue || !rows.length || category === value}>{busy && trial ? '正在试算…' : '插入图表和读数'}</button></footer>
    </form>
  </dialog>
}

export function HtmlTableChart(props: Props) {
  const excel = useXlsxChartSources()
  const local = useTableLinks<ExcelTableSource>()
  const origins = useContext(HtmlTableLinks) ?? local
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" ref={button} onClick={() => setOpen(true)} aria-label="表格作图" title="表格作图 · 使用网页表格或 Excel 选区生成联动图表">
      <ChartColumn size={16} /><span>表格作图</span>
    </button>
    {open && createPortal(<ChartDialog {...props} excel={excel} origins={origins} close={() => setOpen(false)} />,
      button.current?.closest('.html-document-editor') ?? document.body)}
  </>
}
