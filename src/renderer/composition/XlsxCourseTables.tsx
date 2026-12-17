import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { Sheet } from 'lucide-react'
import { componentSurface, type ComponentAsset } from '../../shared/contracts/component-platform/project'
import { parseTableData } from '../../components/table/data'
import { useXlsxChartSources } from '../documentFiles/html/useXlsxChartSources'
import { captureCourseInsertionTarget, courseInsertionViewPlacement, insertCourseElement } from '../media/commitCourseMediaAuthoring'
import { selectEditingScope, useEditorStore } from '../store/editorStore'
import { readWorkbookBytes, useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { focusPathKey, officeFocus } from '../workbench/officeFocus'
import { insertEmbeddedWorkbook } from './embeddedWorkbook'
import { useEmbeddedWorkbookLinks } from './embeddedWorkbookLinks'
import type { LessonFileTab } from '../lessonWorkspace/controller/useDocumentTabsController'
import type { ExcelTableSource } from '../documentFiles/html/htmlTableFigureSource'
import { HtmlTableLinks, useTableLinks, type TableLinks } from '../workbench/xlsxTableLinks'
import type { CourseTableSource } from './xlsxTableRefresh'

interface CourseSources extends TableLinks<CourseTableSource> {
  excel: ReturnType<typeof useXlsxChartSources>
  workbooks: ReturnType<typeof useEmbeddedWorkbookLinks>
  workspace?: string | null
}

const sourcesContext = createContext<CourseSources | null>(null)
export const useCourseTableSources = () => useContext(sourcesContext)

export function XlsxCourseTables({ children, tabs, workspace }: {
  children: ReactNode; tabs?: readonly LessonFileTab[]; workspace?: string | null
}) {
  const excel = useXlsxChartSources()
  const workbooks = useEmbeddedWorkbookLinks()
  const course = useTableLinks<CourseTableSource>(tabs, workspace, 'course')
  const html = useTableLinks<ExcelTableSource>(tabs, workspace)
  return <sourcesContext.Provider value={{ excel, workbooks, workspace, ...course }}>
    <HtmlTableLinks.Provider value={html}>{children}</HtmlTableLinks.Provider>
  </sourcesContext.Provider>
}

export function captureOfficePlacement() {
  const store = useEditorStore.getState(), kernel = store.courseKernel, target = captureCourseInsertionTarget(kernel)
  const scope = selectEditingScope(store)
  const camera = scope !== 'global' && target.surfaceId && componentSurface(target.project, target.surfaceId)?.kind === 'spatial'
    ? store.readSpatialView(target.surfaceId, target.documentId).camera : null
  return { kernel, target, placement: courseInsertionViewPlacement(target, { scope, plane: store.courseView.editingPlane, camera }) }
}

export function InsertEmbeddedWorkbook() {
  const { workbookTabs } = useWorkspaceMediaSource()
  const opened = workbookTabs?.tabs.filter(tab => tab.kind === 'spreadsheet') ?? []
  const assets = useEditorStore(state => state.courseView.project?.assets)
  const embedded = Object.values(assets ?? {}).filter(asset => asset.workbookVersion)
  const [selectedId, select] = useState('')
  const choices = [...opened, ...embedded]
  const current = choices.find(item => item.id === selectedId) ?? choices[0]
  const picker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const captured = useRef<ReturnType<typeof captureOfficePlacement> | null>(null)
  const report = (e: unknown) => setIssue(e instanceof Error ? e.message : String(e))
  async function insert(source?: File | LessonFileTab | ComponentAsset, independent = false) {
    setBusy(true)
    setIssue('')
    try {
      const { kernel, target, placement } = source instanceof File && captured.current ? captured.current : captureOfficePlacement()
      captured.current = null
      if (source && 'id' in source && !('lesson' in source)) {
        if (!target.resources.assets[source.id]) throw new Error('工作簿已移除，请重新选择。')
        const view = target.instanceId && target.project.instances[target.instanceId]?.authoring?.workbook
        await insertEmbeddedWorkbook(kernel, target, { ...placement,
          ...(view && view.assetId === source.id ? { sheet: view.sheet, range: view.range } : {}),
          ...(independent ? { name: (source.filename ?? '工作簿').replace(/\.xlsx$/i, '') + ' 副本.xlsx',
            bytes: target.resources.assets[source.id] } : { assetId: source.id }) })
        return
      }
      const tab = source && 'kind' in source ? source : undefined
      const focus = tab && officeFocus.capture().find(file => focusPathKey(file.path) === focusPathKey(tab.path))?.focus
      const range = focus?.range?.includes(':') && !focus.ranges?.length ? focus.range : undefined
      const bytes = source && await readWorkbookBytes('kind' in source ? source.path : source, workbookTabs)
      await insertEmbeddedWorkbook(kernel, target, { ...placement, name: source?.name, bytes, sheet: focus?.sheet, range })
    } catch (e) { report(e) }
    finally { setBusy(false) }
  }
  return <section className="property-section" aria-label="插入 Excel 工作簿"
    style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, marginTop: 14 }}>
    <h3 className="property-title"><Sheet size={14} />Excel 工作簿</h3>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void insert()}>新建工作簿</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => {
        try {
          if (!picker.current) return
          captured.current = captureOfficePlacement()
          picker.current.oncancel = () => { captured.current = null }
          picker.current.click()
        }
        catch (e) { report(e) }
      }}>插入 XLSX</button>
      <input hidden type="file" ref={picker} aria-label="选择 XLSX 文件" accept=".xlsx"
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void insert(file)
        }} />
    </div>
    {current && <>
      <select className="form-input" aria-label="已有工作簿" value={current.id} disabled={busy}
        onChange={event => select(event.target.value)}>
        {opened.map(tab => <option key={tab.id} value={tab.id} title={tab.path}>
          已打开 · {opened.some(other => other.id !== tab.id && other.name === tab.name) ? tab.path : tab.name}{tab.dirty ? ' · 未保存' : ''}
        </option>)}
        {embedded.map((asset, index) => <option key={asset.id} value={asset.id}>
          工程内 {index + 1} · {asset.filename}
        </option>)}
      </select>
      {'lesson' in current
        ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void insert(current)}>插入当前稿</button>
        : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button type="button" className="secondary-button" disabled={busy} title="多处显示同一工作簿，编辑内容时一起更新"
            onClick={() => void insert(current)}>共享原件</button>
          <button type="button" className="secondary-button" disabled={busy} title="按当前稿另建一份工作簿，独立编辑"
            onClick={() => void insert(current, true)}>独立副本</button>
        </div>}
    </>}
    {busy ? <p role="status">正在嵌入工作簿…</p> : issue ? <p role="alert">{issue}</p> :
      <p className="property-hint">也可拖入 XLSX。整本随工程保存，双击编辑，不改外部原件。</p>}
  </section>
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
