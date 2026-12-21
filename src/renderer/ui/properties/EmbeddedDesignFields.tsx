import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link2, RefreshCw, Unlink2, X } from 'lucide-react'
import { designFieldSpan, type DesignFieldChange } from '../../../core/course/embeddedDesignFields'
import type { WorkbookTextSelection } from '../../../core/course/workbookText'
import type { OfficeCellReference } from '../../../shared/contracts/component-platform/project'
import { readCellEntry } from '../../../shared/workbench/officeCellValue'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import type { EmbeddedDesignSnapshot } from '../../composition/embeddedDesign'
import { WorkbookCellPicker, worksheetChoices } from '../../documentFiles/office/WorkbookCellPicker'
import { OfficeSession, originalWorkbookTarget } from '../workspaces/EmbeddedOfficeEditor'
import type { OriginalWorkbookTarget } from '../workspaces/EmbeddedWorkbookEditor'
import '../../documentFiles/office/officeFieldDialog.css'

export interface EmbeddedDesignFieldsContext {
  books: { assetId: string; name: string }[]
  links: Record<string, OfficeCellReference>
  inspect(): Promise<EmbeddedDesignSnapshot>
  workbook(assetId: string): Promise<OfficeDocumentSnapshot>
  apply(change: DesignFieldChange, expectedVersion: string, workbookVersion?: string): Promise<void>
}

type WebCellFieldChange = WorkbookTextSelection | { type: 'unlink' }

export interface WebCellFieldContext {
  text: string
  link?: OfficeCellReference
  books: { assetId: string; name: string }[]
  workbook(assetId: string): Promise<OfficeDocumentSnapshot>
  apply(change: WebCellFieldChange, workbookVersion?: string): Promise<void>
}

export interface ProgramCellFieldContext {
  books: WebCellFieldContext['books']
  workbook: WebCellFieldContext['workbook']
  program: { label: string; value: number | string }
  apply(change: { assetId: string; sheet: string; cell: string }, workbookVersion: string): Promise<void>
}

type FieldContext = EmbeddedDesignFieldsContext | WebCellFieldContext | ProgramCellFieldContext

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

export function EmbeddedDesignFields({ context, disabled }: { context: FieldContext; disabled?: boolean }) {
  const [open, show] = useState(false)
  const count = 'links' in context ? Object.keys(context.links).length : 0
  const link = 'text' in context && context.link
  const program = 'program' in context && context.program
  return <>
    <button type="button" className="secondary-button" aria-label={program ? '用 Excel 设置 ' + program.label : '关联内嵌 Excel'} aria-haspopup="dialog"
      disabled={disabled} onClick={() => show(true)}>
      <Link2 size={14} /> {program ? '用 Excel 设置' : '关联内嵌 Excel'}{count > 0 && ' · ' + count}
    </button>
    {link && <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>已关联 · {link.sheet}!{link.cell}</p>}
    {open && createPortal(<CellFieldDialog current={context} close={() => show(false)} />, document.body)}
  </>
}

function CellFieldDialog({ current, close }: { current: FieldContext; close(): void }) {
  // Keep the selected text or program value and its commit callback on the same page snapshot.
  const [captured, capture] = useState(() => 'inspect' in current ? undefined : current)
  const context = captured ?? current
  const web = 'text' in context
  const program = 'program' in context
  const latest = useRef(context)
  latest.current = context
  const { books } = context
  const list = useId()
  const [revision, reload] = useState(0)
  const [design, setDesign] = useState<EmbeddedDesignSnapshot>()
  const [workbook, setWorkbook] = useState<OriginalWorkbookTarget>()
  const [selected, select] = useState('')
  const [selection, mark] = useState<{ start: number; text: string }>()
  const [bookId, choose] = useState(books.length === 1 ? books[0].assetId : '')
  const [book, setBook] = useState<{ id: string; sheets: Worksheet[]; version: string }>()
  const [sheetName, setSheet] = useState('')
  const [cell, setCell] = useState('')
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  const [status, notify] = useState('')
  const layers = useMemo(() => design?.board.layers.filter(item => item.type === 'text' && !item.hidden && item.opacity > 0)
    .reverse() ?? [], [design])
  const layer = layers.find(item => item.id === selected) ?? layers.find(item => !item.locked) ?? layers[0]
  const text = web ? context.text : layer?.text
  const ref = web ? context.link : !program && layer ? context.links[layer.id] : undefined
  const old = ref && text !== undefined ? designFieldSpan(text, ref) : undefined
  const modified = !old && (!web || !!ref?.text)
  const origin = books.find(item => item.assetId === ref?.assetId)
  const selecting = !!((web || program || layer && !layer.locked) && !ref && books.length)
  const sheets = book?.id === bookId ? book.sheets : undefined
  const sheet = sheets?.find(item => item.name === sheetName) ?? sheets?.[0]
  const choices = useMemo(() => sheet ? worksheetChoices(sheet) : [], [sheet])
  const preview = useMemo(() => {
    if (!sheet || !cell) return
    try {
      const entry = sheet.cells.find(item => item.cell === cell)
      const display = readCellEntry(sheet, entry)
      if (program && entry?.value == null) return { error: '单元格没有可用的原始值。' }
      return { value: program ? String(entry?.value) : display }
    } catch (reason) { return { error: message(reason) } }
  }, [sheet, cell, program])
  const source = sheet && preview?.value ? { assetId: bookId, sheet: sheet.name, cell } : undefined

  useEffect(() => {
    let active = true
    setDesign(undefined)
    mark(undefined)
    if (!('inspect' in latest.current)) return
    void latest.current.inspect().then(data => { if (active) setDesign(data) }, e => { if (active) report(message(e)) })
    return () => { active = false }
  }, [revision])
  useEffect(() => {
    let active = true
    setBook(undefined)
    if (!bookId || !selecting) return
    void latest.current.workbook(bookId).then(({ inspection, binding }) => {
      if (!active) return
      const sheets = inspection.format === 'xlsx' ? inspection.sheets.filter(item => !item.state) : []
      if (sheets.length) setBook({ id: bookId, version: binding.fileVersion, sheets })
      else report('工作簿没有可见工作表。')
    }, e => { if (active) report(message(e)) })
    return () => { active = false }
  }, [selecting, bookId, revision])
  async function apply() {
    if (busy || layer?.locked && !ref) return
    wait(true)
    report('')
    notify('')
    try {
      if (program) {
        if (!source || !book) return
        await context.apply(source, book.version)
        close()
        return
      }
      const change: WebCellFieldChange | undefined = ref ? { type: 'unlink' }
        : selection?.text && source ? { type: 'bind', ...selection, ...source } : undefined
      if (!change) return
      const workbookVersion = ref ? undefined : book?.version
      if (web) {
        await context.apply(change, workbookVersion)
        close()
        return
      }
      if (!design || !layer) return
      await context.apply({ ...change, layerId: layer.id }, design.version, workbookVersion)
      notify(ref ? '已断开，图层文字已保留。' : '已关联，所有共享视图已更新。')
      reload(n => n + 1)
    } catch (reason) { report(message(reason)) }
    finally { wait(false) }
  }
  return <dialog className="office-field-dialog" aria-label={program ? '用 Excel 设置程序值' : '关联内嵌 Excel'}
    ref={node => { if (node && !node.open) node.showModal() }} onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy && !workbook) close() }}>
    <header><Link2 size={18} /><strong>{program ? '用 Excel 设置程序值' : (web ? '网页' : '图层') + '文字关联内嵌 Excel'}</strong>
      <button type="button" aria-label="重新读取" disabled={busy} onClick={() => {
        if (!('inspect' in current)) capture(current)
        report(''); notify(''); reload(n => n + 1)
      }}>
        <RefreshCw size={15} /></button>
      <button type="button" aria-label="关闭关联" style={{ marginLeft: 0 }} disabled={busy} onClick={close}><X size={16} /></button>
    </header>
    <fieldset disabled={busy}>
      {!program && text === undefined ? !design ? !error && <p role="status">正在读取图层…</p> : <p>请先在设计画板中添加或显示文字图层。</p> : <>
        {program ? <>
          <p><strong>{context.program.label}</strong>　原值 <mark>{context.program.value}</mark></p>
          <p>关联后，网页可读取所选单元格的原始值。所有使用这处源码值的计算和显示都会随之变化。</p>
          <p>数值相同也可能来自不同位置，请核对选中的源码和单元格。</p>
        </> : web ? <p>只关联此处显示的文字，不改变网页程序的计算。</p> : layer && <label>文字图层
          <select value={layer.id} onChange={e => { select(e.target.value); mark(undefined); report(''); notify('') }}>
            {layers.map(item => <option key={item.id} value={item.id}>
              {item.name} · {item.text.slice(0, 32)}{context.links[item.id] && '（已关联）'}{item.locked && '（已锁定）'}
            </option>)}
          </select>
        </label>}
        {layer?.locked && <p>此图层已锁定。{ref ? '断开不会改写图层文字。' : '请先在设计画板内解锁。'}</p>}
        {ref ? <>
          <p>工程内 · {origin?.name ?? '工作簿不可用'} · {ref.sheet}!{ref.cell}</p>
          {origin && window.desktopAPI?.embeddedWorkbook && <button type="button" onClick={() => {
            report(''); notify('')
            try { setWorkbook(originalWorkbookTarget(ref)) }
            catch (reason) { report(message(reason)) }
          }}>编辑原表 · {ref.sheet}!{ref.cell}</button>}
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {old ? <>{old.prefix}<mark>{old.lastValue}</mark>{old.suffix}</> : text}
          </div>
          {modified && <p role="alert">{web ? '网页' : '图层'}文字已手改，保留了当前内容。可断开后重新选取文字。</p>}
          <p>{!web && '每个文字层可关联一处。'}断开会保留当前文字。</p>
        </> : !books.length ? <p>请从「元素」插入 Excel 工作簿后再关联。</p> : selecting && <>
          {!program && <>
            <p>只拖选要跟随单元格变化的部分。例如在「满 70% 成行」中选中 70%。</p>
            <textarea key={layer?.id ?? revision} readOnly rows={2} aria-label="选取关联文字" value={text} onSelect={e => {
              const { value, selectionStart: start, selectionEnd: end } = e.currentTarget
              mark({ start, text: value.slice(start, end) })
              notify('')
            }} />
          </>}
          <label>内嵌工作簿
            <select value={bookId} onChange={e => { choose(e.target.value); setSheet(''); setCell(''); report('') }}>
              <option value="">请选择内嵌工作簿</option>
              {books.map((item, i) => <option key={item.assetId} value={item.assetId}>{i + 1} · {item.name}</option>)}
            </select>
          </label>
          <div className="office-field-dialog__source">
            <label>工作表
              <select value={sheet?.name ?? ''} disabled={!sheet} onChange={e => { setSheet(e.target.value); setCell('') }}>
                {sheets?.map(item => <option key={item.name}>{item.name}</option>)}
              </select>
            </label>
            <label>单元格<input value={cell} list={list} placeholder="如 F1" autoComplete="off" disabled={!sheet}
              onChange={e => setCell(e.target.value.trim().replaceAll('$', '').toUpperCase())} /></label>
            <datalist id={list}>{choices.slice(0, 100).map(item =>
              <option key={item.cell} value={item.cell}>{item.value}</option>)}</datalist>
          </div>
          {sheet && <WorkbookCellPicker sheet={sheet.name} cells={choices} value={cell} onPick={setCell} />}
          {preview?.error ? <p>{preview.error}</p> : program ?
            <p>{source ? <>{source.sheet}!{cell} 原始值 <mark>{preview?.value}</mark></> : '请选择要开放给网页的单元格。'}</p>
            : text !== undefined && selection?.text && preview?.value ?
            <div aria-label="更新后" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>更新后　{text.slice(0, selection.start)}
              <mark>{preview.value}</mark>{text.slice(selection.start + selection.text.length)}</div>
            : <p>{selection?.text ? <>已选中 <mark>{selection.text}</mark>，请指定单元格。</> : '请在上方拖选文字。'}</p>}
        </>}
      </>}
    </fieldset>
    {error ? <p role="alert">{error}</p> : design && status && <p role="status">{status}</p>}
    <footer>
      <button type="button" disabled={busy} onClick={close}>关闭</button>
      {(ref || selecting) && <button type="button" disabled={busy || !ref && !(source && (program || selection?.text))}
        onClick={() => void apply()}>{ref ? <><Unlink2 size={13} />断开</> : program ? '关联程序值' : '关联所选文字'}</button>}
    </footer>
    {workbook && <OfficeSession target={workbook} close={() => {
      setWorkbook(undefined)
      if (web) close()
      else reload(n => n + 1)
    }} />}
  </dialog>
}
