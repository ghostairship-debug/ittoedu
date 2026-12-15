import { createContext, useContext, useState, type ReactNode } from 'react'
import { parseTableData } from '../../components/table/data'
import { useXlsxChartSources } from '../documentFiles/html/useXlsxChartSources'
import { captureCourseInsertionTarget, insertCourseElement } from '../media/commitCourseMediaAuthoring'
import { useEditorStore } from '../store/editorStore'
import type { LessonFileTab } from '../lessonWorkspace/controller/useDocumentTabsController'
import type { ExcelTableSource } from '../documentFiles/html/htmlTableFigureSource'
import { HtmlTableLinks, useTableLinks, type TableLinks } from '../workbench/xlsxTableLinks'
import type { CourseTableSource } from './xlsxTableRefresh'

interface CourseSources extends TableLinks<CourseTableSource> {
  excel: ReturnType<typeof useXlsxChartSources>
  workspace?: string | null
}

const sourcesContext = createContext<CourseSources | null>(null)
export const useCourseTableSources = () => useContext(sourcesContext)

export function XlsxCourseTables({ children, tabs, workspace }: {
  children: ReactNode; tabs?: readonly LessonFileTab[]; workspace?: string | null
}) {
  const excel = useXlsxChartSources()
  const course = useTableLinks<CourseTableSource>(tabs, workspace, 'course')
  const html = useTableLinks<ExcelTableSource>(tabs, workspace)
  return <sourcesContext.Provider value={{ excel, workspace, ...course }}>
    <HtmlTableLinks.Provider value={html}>{children}</HtmlTableLinks.Provider>
  </sourcesContext.Provider>
}

export function InsertXlsxTable() {
  const sources = useCourseTableSources()
  const [selection, select] = useState('')
  const [header, setHeader] = useState(true)
  const [binding, setBinding] = useState<{ id: string; input: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!sources?.excel.sources.length) return null
  const { excel, remember } = sources
  const selected = excel.sources.find(item => item.id === selection) ?? excel.sources[0]
  let issue: string | undefined = selected.disabledReason
  let choices: ReturnType<typeof excel.trials> = []
  if (!issue) {
    try { choices = excel.trials(selected.id) }
    catch (reason) { issue = reason instanceof Error ? reason.message : String(reason) }
  }
  const trial = selected.id === binding?.id ? choices.find(item => item.input === binding.input) : undefined
  async function insert() {
    setBusy(true)
    setError('')
    try {
      const kernel = useEditorStore.getState().courseKernel
      const target = captureCourseInsertionTarget(kernel)
      if (!target.surfaceId || target.activeStateId) throw new Error('请切回演示页母版再插入表格。')
      const { rows, label, coordinates } = excel.read(selected.id)
      if (rows.length > 1000 || rows[0].length > 100) throw new Error('原生表格最多支持 1,000 行、100 列，请缩小 Excel 选区。')
      const series = trial ? await trial.calculate() : undefined
      const result = await insertCourseElement(kernel, target, 'table', {
        ...(series && { tableTrial: { series, coordinates } }),
        table: { rows, headerRowCount: Number(header) }, container: { kind: 'instance', instanceId: target.surfaceId },
      })
      const instanceId = result.instanceIds[0]
      const instance = kernel.readView().views.find(view => view.documentId === target.documentId)?.model.project.instances[instanceId]
      if (!instance) return
      const cellIds = parseTableData(instance.data).rows.map(row => row.cells.map(cell => cell.id))
      remember(target.documentId, target.epoch, instanceId, { id: selected.id, label, rows, coordinates, cellIds, header })
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  return <section className="property-section" aria-label="插入 Excel 表格"
    style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, marginTop: 14 }}>
    <label className="form-field" style={{ marginBottom: 0 }}>Excel 选区
      <select className="form-input" aria-label="Excel 选区" value={selected.id} title={selected.label}
        disabled={busy} onChange={event => { select(event.target.value); setBinding(undefined); setError('') }}>
        {excel.sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>
    <label><input type="checkbox" disabled={busy} checked={header} onChange={event => setHeader(event.target.checked)} />首行是表头</label>
    {choices.length > 0 && <label className="form-field">工程试算
      <select className="form-input" disabled={busy} value={trial?.input ?? ''}
        onChange={event => { setBinding({ id: selected.id, input: event.target.value }); setError('') }}>
        <option value="">只插入可见值</option>
        {choices.map(item => <option key={item.input} value={item.input}>
          {item.input} · 原值 {item.original} · 整数 {item.minimum} 到 {item.maximum}
        </option>)}
      </select>
    </label>}
    <button type="button" className="secondary-button" disabled={busy || !!issue}
      onClick={() => void insert()}>{busy && trial ? '正在计算工作簿公式…' : '从 Excel 选区插入表格'}</button>
    {error || issue ? <p role="alert">{error || issue}</p>
      : trial ? <p className="property-hint">工程只保存 {trial.input} 在此范围内的试算结果。原选区内容将固定，其他条件请在工作簿修改后刷新。可随时解除试算。</p>
      : <p className="property-hint">只插入可见值。多列时以首列为分类。保存后，本机会记住来源和比对值，可在表格属性中取消关联。</p>}
    {sources.storageIssue && <p role="status">{sources.storageIssue}</p>}
  </section>
}
