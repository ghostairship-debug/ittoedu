import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { position } from '../../shared/workbench/xlsxCoordinates'
import { HtmlSourceAnalysis } from '../documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../documentFiles/html/htmlTableFigureSource'
import { createProfessionalTrialFigure } from '../documentFiles/html/professionalTrialFigure'
import { trialPercent, xlsxTrialAttachmentBrief, xlsxTrialBrief } from '../documentFiles/html/xlsxTrialBrief'
import type { useXlsxChartSources } from '../documentFiles/html/useXlsxChartSources'
import type { AttachmentActions } from './attachments/AttachmentComposer'
import { writeXlsxLinks } from './xlsxSourceStorage'
import { focusPathKey } from './officeFocus'

type Excel = ReturnType<typeof useXlsxChartSources>

const blankPage = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>数据试算</title>
<style>
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,sans-serif;color:#21333b;background:white;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
figure,table{width:100%;max-width:42em;justify-self:center}
figure{grid-row:1;margin:0!important}
figcaption{color:#126b59;font-size:1.08em}
input,button{font:inherit;color:inherit;min-height:40px;background:white;border-radius:7px;border:1px solid #93ada8}
button{background:#edf7f5;color:#135e50} [role=status]{color:#135e50;flex-basis:100%;min-height:1.5em}
table{font-size:14px;overflow-wrap:anywhere}th{background:#f4f7f8}
@media(max-width:360px){figure{padding:.7em!important}figure>div{column-gap:.6em!important}}
</style></head><body></body></html>`

export default function ExcelTrialAttachment({ excel, range, choices, actions, insert, workspace }: {
  workspace?: string | null
  excel: Excel
  range: Excel['sources'][number]
  choices: ReturnType<Excel['trials']>
  actions: AttachmentActions
  insert(text: string): void
}) {
  const [cell, select] = useState(choices[0].input)
  const [categoryChoice, setCategory] = useState<number>()
  const [valueChoice, setValue] = useState<number>()
  const [headers, setHeaders] = useState(1)
  const [attach, setAttach] = useState(actions.canAdd)
  const [takeaway, setTakeaway] = useState(false)
  const [readerLabel, setReaderLabel] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [readAttempt, setReadAttempt] = useState(0)
  const live = useRef(true)
  useLayoutEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const trial = choices.find(choice => choice.input === cell) ?? choices[0]
  const preview = useMemo(() => trial.preview(), [trial])
  let table: ReturnType<Excel['read']>
  try { table = excel.read(range.id) }
  catch (e) {
    return <>
      <DismissibleError key={readAttempt} message={e instanceof Error ? e.message : '暂时无法读取选区。'} />
      <button type="button" onClick={() => setReadAttempt(value => value + 1)}>重新读取选区</button>
    </>
  }

  const point = preview && position(preview.reading)
  const suggested = point ? table.coordinates.columns.indexOf(point.column) : -1
  const value = valueChoice ?? (suggested >= 0 ? suggested : 1)
  const category = categoryChoice ?? (suggested > 0 ? suggested - 1 : suggested === 0 ? 1 : 0)
  const label = readerLabel ?? preview?.inputLabel ?? ''
  const columns = table.rows[0].map((title, i) =>
    <option key={i} value={i}>{headers && title || '第 ' + (i + 1) + ' 列'}</option>)
  const canChart = columns.length >= 2 && table.rows.length > 1
  async function prepare() {
    if (busy) return
    setBusy(true)
    setIssue('')
    try {
      const series = await trial.calculate()
      if (!live.current) return
      const readerInputLabel = label.trim() || series.decision?.inputLabel || '试算值'
      const summary = xlsxTrialBrief(table, series, readerInputLabel)
      if (attach && canChart) {
        const tableId = 'table-' + crypto.randomUUID()
        const focus = series.decision && position(series.decision.reading)
        const reading = focus ? table.coordinates.rows.indexOf(focus.row) : -1
        const professional = !!focus && headers === 1 && reading >= headers && table.coordinates.columns[value] === focus.column
        const options = { category, value, reading: professional ? reading : table.rows.length - 1, headers, takeaway, readerInputLabel }
        const source = professional ? createProfessionalTrialFigure(table, options, tableId, series)
          : insertTableFigure(new HtmlSourceAnalysis(blankPage), { ...table, headers }, options, tableId, series)
        await actions.addHtmlResource('试算-' + series.input + '.html', source, name => {
          if (!live.current) throw new Error('本次试算已取消。')
          insert(summary + '\n\n' + xlsxTrialAttachmentBrief(name, series, professional, table.rows.length - headers))
        })
        // The selection id includes the source path. Only the local workspace may recover it.
        if (workspace && typeof indexedDB !== 'undefined') {
          await writeXlsxLinks([focusPathKey(workspace), 'trial-attachment', tableId],
            new Map([[tableId, { id: range.id, label: table.label }]]))
            .catch(() => console.warn('本机未能保存试算来源，作品保留可见选区的计算结果。'))
        }
      } else insert(summary)
    } catch (error) {
      if (live.current) setIssue(error instanceof Error ? error.message : '试算失败，仍可添加原选区数值。')
    } finally { if (live.current) setBusy(false) }
  }
  return <div className="execution-assistant__trial">
    <span>{table.label}</span>
    <label>试算输入<select aria-label="试算输入" disabled={busy} value={trial.input} onChange={event => { select(event.target.value); setReaderLabel(undefined) }}>
      {choices.map(choice => <option key={choice.input} value={choice.input}>
        {choice.input}　原值 {choice.original}　范围 {choice.minimum} 到 {choice.maximum}
      </option>)}
    </select></label>
    {preview && <small>{preview.reading} 对照 {preview.threshold.cell} 的{preview.threshold.label} {trialPercent.format(preview.threshold.value)}。
      {preview.numerator && '附上公式所用的合计与总量。'}</small>}
    {canChart && <label><input type="checkbox" disabled={busy || !actions.canAdd} checked={attach}
      onChange={event => setAttach(event.target.checked)} />附上可操作的试算网页</label>}
    {canChart && attach && <>
      <label>读者看到的输入名称<input type="text" placeholder="试算值" disabled={busy} value={label}
        onChange={event => setReaderLabel(event.target.value)} /></label>
      <details open={!preview}>
        <summary>图表列和读者选项</summary>
        <label><input type="checkbox" disabled={busy} checked={headers === 1}
          onChange={event => setHeaders(Number(event.target.checked))} />首行是表头</label>
        <label>分类列<select disabled={busy} value={category} onChange={event => setCategory(Number(event.target.value))}>{columns}</select></label>
        <label>数值列<select disabled={busy} value={value} onChange={event => setValue(Number(event.target.value))}>{columns}</select></label>
        <label><input type="checkbox" disabled={busy} checked={takeaway}
          onChange={event => setTakeaway(event.target.checked)} />允许读者带走试算结果</label>
      </details>
    </>}
    <small>用工作簿副本计算，原表保持不变。发送前可修改消息。</small>
    <DismissibleError message={issue} onDismiss={() => setIssue('')} />
    <button className="primary-button" type="button" disabled={busy || (attach && canChart && (category === value || !actions.canAdd))}
      onClick={() => void prepare()}>{busy ? '正在准备…' : '放入消息'}</button>
  </div>
}
