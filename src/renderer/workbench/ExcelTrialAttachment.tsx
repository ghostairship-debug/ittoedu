import { useLayoutEffect, useRef, useState } from 'react'
import { HtmlSourceAnalysis } from '../documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../documentFiles/html/htmlTableFigureSource'
import { xlsxTrialBrief } from '../documentFiles/html/xlsxTrialBrief'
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
  const [category, setCategory] = useState(0)
  const [value, setValue] = useState(1)
  const [headers, setHeaders] = useState(1)
  const [attach, setAttach] = useState(actions.canAdd)
  const [takeaway, setTakeaway] = useState(false)
  const [readerLabel, setReaderLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const live = useRef(true)
  useLayoutEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const trial = choices.find(choice => choice.input === cell) ?? choices[0]
  let table: ReturnType<Excel['read']>
  try { table = excel.read(range.id) }
  catch (e) { return <p role="alert">{(e as Error).message}</p> }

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
      const summary = xlsxTrialBrief(table, series)
      if (attach && canChart) {
        const tableId = 'table-' + crypto.randomUUID()
        const source = insertTableFigure(new HtmlSourceAnalysis(blankPage), { ...table, headers },
          { category, value, reading: table.rows.length - 1, headers, takeaway, readerInputLabel: readerLabel.trim() || '试算值' },
          tableId, series)
        await actions.addHtmlResource('试算-' + series.input + '.html', source, name => {
          if (!live.current) throw new Error('本次试算已取消。')
          insert(summary + '\n\n若成稿需要试算，请直接嵌入“' + name
            + '”作为试算区，按页面设计安排位置。原表已算好范围内的每个整数，附件内可拖动、输入或恢复原值，图表、读数和表格会同步变化，无需在外层重复计算。')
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
    <label>试算输入<select aria-label="试算输入" disabled={busy} value={trial.input} onChange={event => { select(event.target.value); setReaderLabel('') }}>
      {choices.map(choice => <option key={choice.input} value={choice.input}>
        {choice.input}　原值 {choice.original}　范围 {choice.minimum} 到 {choice.maximum}
      </option>)}
    </select></label>
    {canChart && <label><input type="checkbox" disabled={busy || !actions.canAdd} checked={attach}
      onChange={event => setAttach(event.target.checked)} />附上可操作的试算网页</label>}
    {canChart && attach && <>
      <label>读者看到的输入名称<input type="text" placeholder="试算值" disabled={busy} value={readerLabel}
        onChange={event => setReaderLabel(event.target.value)} /></label>
      <label><input type="checkbox" disabled={busy} checked={headers === 1}
        onChange={event => setHeaders(Number(event.target.checked))} />首行是表头</label>
      <label>分类列<select disabled={busy} value={category} onChange={event => setCategory(Number(event.target.value))}>{columns}</select></label>
      <label>数值列<select disabled={busy} value={value} onChange={event => setValue(Number(event.target.value))}>{columns}</select></label>
      <label><input type="checkbox" disabled={busy} checked={takeaway}
        onChange={event => setTakeaway(event.target.checked)} />允许读者带走试算结果</label>
    </>}
    <small>用工作簿副本计算，原表保持不变。{attach && canChart && '消息中会建议直接嵌入试算页。'}发送前可修改。</small>
    {issue && <span role="alert">{issue}</span>}
    <button className="primary-button" type="button" disabled={busy || (attach && canChart && (category === value || !actions.canAdd))}
      onClick={() => void prepare()}>{busy ? '正在准备…' : '放入消息'}</button>
  </div>
}
