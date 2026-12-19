import { useEffect, useMemo, useState } from 'react'
import { Sheet } from 'lucide-react'
import type { WorkbookProgram, WorkbookProgramSelection, WorkbookView } from '../../../shared/contracts/component-platform/project'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { xlsxTrialInputs } from '../../../shared/workbench/xlsxTrialSeries'
import { displayCell } from '../../../shared/workbench/officeCellValue'
import { normalizeWorkbookAddress, splitWorkbookAddress, workbookAddress } from '../../../shared/workbench/workbookRuntime'
import { position, rangeContains } from '../../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import type { WorkbookSourcePanel } from '../../composition/embeddedWorkbookLinks'
import { WorkbookCellPicker, worksheetChoices } from '../../documentFiles/office/WorkbookCellPicker'
import { EmbeddedWorkbookPropertiesSource } from './EmbeddedWorkbookPropertiesSource'

type Program = { id: string; name: string; bindings: WorkbookProgram[]; snapshot: boolean; locked: boolean }
const linkedWorkbook = (program: Program, assetId: string) => program.bindings.find(item => item.assetId === assetId)
export interface EmbeddedWorkbookContext {
  name: string
  view: WorkbookView
  readOnly: boolean
  programs: Program[]
  source?: WorkbookSourcePanel
  inspect(): Promise<OfficeDocumentSnapshot>
  extract(): Promise<boolean>
  display(view: { sheet: string; range: string }): Promise<void>
  bind(program: string, selection: WorkbookProgramSelection | null, cells: string[], append?: boolean): Promise<void>
}

const address = (value: string) => value.trim().replaceAll('$', '').toUpperCase()
const explain = (error: unknown) => error instanceof Error ? error.message : String(error)

// Keep the original whitespace-separated A1 shorthand. A worksheet prefix
// can include spaces, and quoted worksheet names can also contain commas.
function readAddresses(text: string, primary: string) {
  const items = text.match(/\$?[a-z]{1,3}\$?\d+(?=$|[\s,，、])|(?:'(?:''|[^'])*'|[^\s!,，、][^!,，、]*)\s*!\s*[^\s,，、]*|[^\s,，、]+/gi) ?? []
  return [...new Set(items.map(item => normalizeWorkbookAddress(item, primary)))]
}

function RangeFields({ sheets, value, onChange, label, showRange = true }: {
  sheets: Worksheet[]; value: { sheet: string; range: string }
  onChange(value: { sheet: string; range: string }): void; label: string; showRange?: boolean
}) {
  return <>
    <label className="form-field">{label}工作表
      <select className="form-input" value={value.sheet} onChange={e => onChange({ ...value, sheet: e.target.value })}>
        {sheets.map(sheet => <option key={sheet.name}>{sheet.name}</option>)}
      </select>
    </label>
    {showRange && <label className="form-field">{label}范围
      <input className="form-input" value={value.range} placeholder="A1:D8"
        onChange={e => onChange({ ...value, range: e.target.value })} />
    </label>}
  </>
}

function DisplaySettings({ context, sheets }: { context: EmbeddedWorkbookContext; sheets: Worksheet[] }) {
  const [view, update] = useState({ sheet: context.view.sheet, range: context.view.range })
  const sheet = sheets.find(item => item.name === view.sheet)
  const cells = useMemo(() => sheet ? worksheetChoices(sheet) : [], [sheet])
  const [busy, wait] = useState(false)
  const [issue, report] = useState('')
  async function display() {
    wait(true)
    report('')
    try { await context.display({ sheet: view.sheet, range: address(view.range) }) }
    catch (e) { report(explain(e)) }
    finally { wait(false) }
  }
  return <>
    <RangeFields label="显示" sheets={sheets} value={view} onChange={update} />
    {sheet && <WorkbookCellPicker sheet={sheet.name} cells={cells} range value={address(view.range)}
      disabled={busy} onPick={range => { update({ ...view, range }); report('') }} />}
    <button type="button" className="secondary-button" disabled={busy || !view.range.trim() ||
      (context.view.sheet === view.sheet && context.view.range === address(view.range))}
      onClick={() => void display()}>更新显示区域</button>
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </>
}

function CellPicker({ sheet, refs, add, disabled }: {
  sheet: Worksheet; refs: string[]; add(cell: string): void; disabled: boolean
}) {
  const cells = useMemo(() => worksheetChoices(sheet), [sheet])
  // 网页也能读多行文本，原有地址下拉继续提供这些值。
  const choices = useMemo(() => {
    const items = []
    for (const entry of sheet.cells) {
      const value = displayCell(sheet, entry)
      if (value) items.push({ cell: entry.cell, value })
      if (items.length === 100) break
    }
    return items
  }, [sheet])
  if (!choices.length) return null
  return <>
    <label className="form-field">从表中添加单元格
      <select className="form-input" disabled={disabled} value="" onChange={e => add(e.target.value)}>
        <option value="" disabled>选择地址和当前值</option>
        {choices.map(({ cell, value }) => <option key={cell} value={cell} disabled={refs.includes(cell)}>
          {cell} · {value.length > 42 ? value.slice(0, 42) + '…' : value}
        </option>)}
      </select>
    </label>
    <WorkbookCellPicker sheet={sheet.name} cells={cells} disabled={disabled} onPick={add} />
  </>
}

export function ProgramSettings({ context, sheets, program }: {
  context: Pick<EmbeddedWorkbookContext, 'view' | 'bind'>; sheets: Worksheet[]; program: Program
}) {
  const linked = linkedWorkbook(program, context.view.assetId)
  const count = program.bindings.length
  const canAppend = !linked && (count > 0 || program.snapshot)
  const [area, setArea] = useState({ sheet: linked?.sheet ?? context.view.sheet, range: linked?.range ?? context.view.range })
  const [input, select] = useState(linked?.input ?? '')
  const [cells, read] = useState(linked?.read.join(', ') ?? '')
  const [picker, pickSheet] = useState('')
  const [pending, wait] = useState<'bind' | 'append' | 'detach'>()
  const busy = !!pending
  const [issue, report] = useState('')
  const sheet = sheets.find(item => item.name === area.sheet)
  const choices = useMemo(() => sheet ? xlsxTrialInputs(sheet) : [], [sheet])
  const [trial, setTrial] = useState(() => linked ? !!linked.input
    : !!choices.length && !!sheet?.cells.some(cell => cell.formula && displayCell(sheet, cell)))
  const selected = choices.find(item => item.input === input) ?? choices[0]
  const range = address(area.range)
  const refs = readAddresses(cells, area.sheet)
  const pickFrom = sheets.find(item => item.name === picker) ?? sheet
  const locations = refs.map(ref => ({ ref, ...splitWorkbookAddress(ref, area.sheet) }))
  const sameSheet = linked?.sheet === area.sheet
  const reference = (cell: string) => sameSheet ? linked?.aliases?.[cell] ?? cell : cell
  const problem = useMemo(() => {
    if (!linked) return
    try { return JSON.parse(linked.values).error as string | undefined }
    catch { return '联动数据无法读取，请重新关联。' }
  }, [linked?.values])
  const unchanged = linked && sameSheet && linked.read.length === refs.length && linked.read.every((ref, i) => ref === refs[i]) &&
    (trial ? linked.input === selected?.input && linked.range === range : !linked.input)
  let warning = ''
  for (const { ref, sheet: name, cell } of locations) {
    const at = position(cell)
    const source = sheets.find(item => item.name === name && !item.state)
    if (!at) warning = '请把“' + ref + '”改为单个单元格地址。'
    else if (!source) warning = '找不到可见工作表「' + name + '」，请核对 ' + ref + '。'
    else if (source.hiddenRows?.includes(at.row) || source.hiddenColumns?.some(col => col.min <= at.column && at.column <= col.max))
      warning = ref + ' 在隐藏行或列中，请选择可见单元格。'
    if (warning) break
  }
  const originalSheet = sameSheet && linked?.sheetAlias || area.sheet
  const examples = locations.filter((entry, i) => i < 3 || locations.findIndex(other => other.sheet === entry.sheet) === i)
  const output = useMemo(() => {
    if (!trial || !sheet) return
    try {
      const bounds = parseXlsxSelectionRange(range)
      return sheet.cells.find(cell => {
        const at = cell.formula && position(cell.cell)
        return at && rangeContains(bounds, at) && !sheet.hiddenRows?.includes(at.row)
          && !sheet.hiddenColumns?.some(col => at.column >= col.min && at.column <= col.max)
      })?.cell
    } catch { /* Keep the range editable while typing. */ }
  }, [trial, sheet, range])
  const cannotApply = busy || !sheet || !!warning || !!unchanged && !problem || (trial ? !range || !selected : !refs.length)
  const bindLabel = unchanged ? (problem ? '重新计算' : '已开放读数')
    : linked ? '更新联动' : count > 1 ? '替换全部工作簿联动' : count ? '替换原工作簿联动' : '联动网页'
  async function apply(action: 'bind' | 'append' | 'detach') {
    wait(action)
    report('')
    try {
      if (action === 'detach') await context.bind(program.id, null, [])
      else if (!trial) await context.bind(program.id, { sheet: area.sheet }, refs, action === 'append')
      else if (selected) await context.bind(program.id, { sheet: area.sheet, range, input: selected.input }, refs, action === 'append')
    } catch (e) { report(explain(e)) }
    finally { wait(undefined) }
  }
  if (program.locked) return <p className="property-hint">先解锁这段网页程序，再调整联动。</p>
  return <>
    {problem && <p role="alert" className="property-hint">{problem}</p>}
    {program.snapshot && <p className="property-hint">{count
      ? '网页还保留了已解除联动的读数快照。'
      : '已解除联动。网页保留上次的读数和已开放的试算，不再随工作簿更新。'}</p>}
    {linked && count > 1 && <p className="property-hint">网页联动了 {count} 本工作簿。更新或解除只影响当前工作簿。</p>}
    <label className="form-field">联动方式
      <select className="form-input" disabled={busy} value={trial ? 'trial' : 'read'}
        onChange={e => { setTrial(e.target.value === 'trial'); report('') }}>
        <option value="read">读取单元格</option>
        <option value="trial">读取并试算</option>
      </select>
    </label>
    <RangeFields label={trial ? '试算结果' : '读取'} showRange={trial} sheets={sheets} value={area}
      onChange={next => { if (next.sheet !== area.sheet) pickSheet(''); setArea(next); report('') }} />
    {trial && !selected ? <p className="property-hint">此表没有可试算的输入格。可改为「读取单元格」，或在 Excel 中为输入格设置最多 101 档的整数范围。</p> : <>
      {trial && selected && <label className="form-field">开放试算的输入格
        <select className="form-input" value={selected.input} onChange={e => select(e.target.value)}>
          {choices.map(choice => <option key={choice.input} value={choice.input}>
            {choice.input} · {choice.minimum} 至 {choice.maximum}（当前 {choice.original}）
          </option>)}
        </select>
      </label>}
      {sheets.length > 1 && <label className="form-field">选格工作表
        <select className="form-input" value={pickFrom?.name} disabled={busy} onChange={e => pickSheet(e.target.value)}>
          {sheets.map(item => <option key={item.name} value={item.name}>{item.name}{item.name === area.sheet && '（主表）'}</option>)}
        </select>
      </label>}
      {pickFrom && <CellPicker sheet={pickFrom} refs={locations.filter(item => item.sheet === pickFrom.name).map(item => item.cell)} disabled={busy} add={cell => {
        const ref = workbookAddress(pickFrom.name, cell, area.sheet)
        if (refs.includes(ref)) return
        read([...refs, ref].join(', '))
        report('')
      }} />}
      <label className="form-field">{trial ? '另供网页读取的单元格' : '网页读取的单元格'}
        <input className="form-input" value={cells} placeholder="例如 B2, C2" onChange={e => { read(e.target.value); report('') }} />
      </label>
      {warning && <p role="alert" className="property-hint">{warning}</p>}
      {sheets.length > 1 && <p className="property-hint">未写表名的地址取自「{area.sheet}」。切换选格工作表可追加其他表的读数，如 {workbookAddress(sheets.find(item => item.name !== area.sheet)!.name, 'B2', area.sheet)}。</p>}
      <p className="property-hint">{trial ? '导出的网页会带上这些读数和各档试算结果。' :
        '从表中选择或用逗号分隔输入地址。网页只读取选定单元格的值，空单元格返回 null。'}</p>
      {!refs.length && !trial && <p className="property-hint">例如，选中 B2 后可在网页中这样读取。</p>}
      {!warning && <code style={{ display: 'block', overflowWrap: 'anywhere', marginBottom: 8 }}>
        const s = workbook.sheet({JSON.stringify(originalSheet)})<br />
        {examples.map(({ ref, sheet }) => {
          const original = splitWorkbookAddress(reference(ref), originalSheet)
          const reader = sheet === area.sheet ? 's' : 'workbook.sheet(' + JSON.stringify(original.sheet) + ')'
          return <span key={ref}>{reader}.cell('{original.cell}')<br /></span>
        })}
        {!refs.length && !trial && <>s.cell('B2')</>}
        {trial && selected && <>s.trial({'{ ' + reference(selected.input) + ': ' + selected.original + ' }'}){output && '.' + reference(output)}</>}
      </code>}
      {!trial && linked?.input && <p className="property-hint">更新后将停止提供试算结果。请核对网页是否仍在调用 s.trial()。</p>}
      {canAppend && <>
        <p className="property-hint">
          {count > 0 && <>网页已联动 {count} 本工作簿。添加会保留已有联动，替换后只联动这一本。</>}
          {program.snapshot && <>添加会保留其他工作表的快照，「{bindLabel}」会清除旧快照。</>}
        </p>
        <button type="button" className="secondary-button" disabled={cannotApply}
          onClick={() => void apply('append')}>{pending === 'append' ? '正在添加…' : '添加工作簿联动'}</button>
      </>}
      <button type="button" className="secondary-button" disabled={cannotApply}
        onClick={() => void apply('bind')}>{pending === 'bind' ? '正在处理…' : bindLabel}</button>
    </>}
    {linked && <>
      <p className="property-hint">解除后网页会保留这本工作簿的当前读数和已开放的试算，后续不再随它更新。</p>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void apply('detach')}>
        {pending === 'detach' ? '正在解除…' : count > 1 ? '解除当前工作簿联动' : '解除网页联动'}
      </button>
    </>}
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </>
}

export function EmbeddedWorkbookProperties({ context }: { context: EmbeddedWorkbookContext }) {
  const [sheets, setSheets] = useState<Worksheet[]>()
  const [expanded, show] = useState(false)
  const [selection, select] = useState('')
  const [issue, report] = useState('')
  const [extracting, wait] = useState(false)
  const { view, programs, inspect } = context
  const linked = programs.filter(item => linkedWorkbook(item, view.assetId))
  const program = programs.find(item => item.id === selection) ?? linked[0] ?? programs[0]
  const binding = program && linkedWorkbook(program, view.assetId)
  useEffect(() => {
    if (!expanded) return
    let active = true
    report('')
    void inspect().then(({ inspection }) => {
      if (active && inspection.format === 'xlsx') setSheets(inspection.sheets.filter(sheet => !sheet.state))
    }).catch(e => { if (active) { setSheets(undefined); report(explain(e)) } })
    return () => { active = false }
  }, [expanded, inspect])
  async function extract() {
    report('')
    wait(true)
    try { await context.extract() }
    catch (e) { report(explain(e)) }
    finally { wait(false) }
  }
  return <section className="property-section" aria-label="内嵌工作簿">
    <h3 className="property-title"><Sheet size={14} />内嵌工作簿</h3>
    <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
      {context.name} · {view.sheet}!{view.range}{linked.length > 0 && ' · 已关联 ' + linked.length + ' 个网页'}
    </p>
    <button type="button" className="secondary-button" disabled={extracting} onClick={() => void extract()}>取出 XLSX 文件</button>
    {context.readOnly ? <p className="property-hint">请在母版中解锁工作簿后编辑。</p> : <>
      <p className="property-hint">双击表格可编辑整本。当前显示区域会随网页交付。</p>
      {context.source && <EmbeddedWorkbookPropertiesSource source={context.source} name={context.name}
        key={context.source.key} />}
      <details className="controller-property-details" onToggle={e => show(e.currentTarget.open)}>
        <summary>显示范围与网页联动</summary>
        {expanded && (sheets ? <>
          <DisplaySettings context={context} sheets={sheets} key={JSON.stringify(view)} />
          {program ? <>
            <label className="form-field">网页程序
              <select className="form-input" value={program.id} onChange={e => select(e.target.value)}>
                {programs.map((item, index) => <option key={item.id} value={item.id}>
                  {index + 1} · {item.name}{linked.includes(item) && '（已关联）'}
                </option>)}
              </select>
            </label>
            <ProgramSettings key={JSON.stringify([view.assetId, program.id, binding?.sheet, binding?.range, binding?.read, binding?.input])}
              context={context} program={program} sheets={sheets} />
          </> : <p className="property-hint">添加 HTML 程序后，可在这里关联单元格读数或试算结果。</p>}
        </> : !issue && <p className="property-hint">正在读取工作簿…</p>)}
      </details>
    </>}
    {issue && <p role="alert" className="property-hint">{issue}</p>}
  </section>
}
