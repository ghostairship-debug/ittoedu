import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link2, RefreshCw, Unlink2, X } from 'lucide-react'
import { designFieldSpan, type DesignFieldChange } from '../../../core/course/embeddedDesignFields'
import type { OfficeCellReference } from '../../../shared/contracts/component-platform/project'
import { readCell } from '../../../shared/workbench/officeCellValue'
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

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

export function EmbeddedDesignFields({ context }: { context: EmbeddedDesignFieldsContext }) {
  const [open, show] = useState(false)
  const count = Object.keys(context.links).length
  return <>
    <button type="button" className="secondary-button" aria-label="关联内嵌 Excel" aria-haspopup="dialog" onClick={() => show(true)}>
      <Link2 size={14} /> 关联内嵌 Excel{count > 0 && ' · ' + count}
    </button>
    {open && createPortal(<LayerDialog context={context} close={() => show(false)} />, document.body)}
  </>
}

function LayerDialog({ context, close }: { context: EmbeddedDesignFieldsContext; close(): void }) {
  const latest = useRef(context)
  latest.current = context
  const { books, links } = context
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
  const ref = layer && links[layer.id], old = ref && designFieldSpan(layer.text, ref)
  const modified = ref && !old
  const origin = books.find(item => item.assetId === ref?.assetId)
  const selecting = !!(layer && !layer.locked && !ref && books.length)
  const sheets = book?.id === bookId ? book.sheets : undefined
  const sheet = sheets?.find(item => item.name === sheetName) ?? sheets?.[0]
  const choices = useMemo(() => sheet ? worksheetChoices(sheet) : [], [sheet])
  const preview = useMemo(() => {
    if (!sheet || !cell) return
    try { return { value: readCell([sheet], { sheet: sheet.name, cell }) } }
    catch (reason) { return { error: message(reason) } }
  }, [sheet, cell])

  useEffect(() => {
    let active = true
    setDesign(undefined)
    mark(undefined)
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
    if (busy || !design || !layer || layer.locked && !ref) return
    const change: DesignFieldChange | undefined = ref ? { type: 'unlink', layerId: layer.id }
      : selection?.text && sheet && preview?.value ? { type: 'bind', layerId: layer.id, ...selection,
          assetId: bookId, sheet: sheet.name, cell } : undefined
    if (!change) return
    wait(true)
    report('')
    notify('')
    try {
      await context.apply(change, design.version, ref ? undefined : book?.version)
      notify(ref ? '已断开，图层文字已保留。' : '已关联，所有共享视图已更新。')
      reload(n => n + 1)
    } catch (reason) { report(message(reason)) }
    finally { wait(false) }
  }
  return <dialog className="office-field-dialog" aria-label="关联内嵌 Excel"
    ref={node => { if (node && !node.open) node.showModal() }} onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); if (!busy && !workbook) close() }}>
    <header><Link2 size={18} /><strong>图层文字关联内嵌 Excel</strong>
      <button type="button" aria-label="重新读取" disabled={busy} onClick={() => { report(''); notify(''); reload(n => n + 1) }}>
        <RefreshCw size={15} /></button>
      <button type="button" aria-label="关闭关联" style={{ marginLeft: 0 }} disabled={busy} onClick={close}><X size={16} /></button>
    </header>
    <fieldset disabled={busy}>
      {!design ? !error && <p role="status">正在读取图层…</p> : !layer ? <p>请先在设计画板中添加或显示文字图层。</p> : <>
        <label>文字图层
          <select value={layer.id} onChange={e => { select(e.target.value); mark(undefined); report(''); notify('') }}>
            {layers.map(item => <option key={item.id} value={item.id}>
              {item.name} · {item.text.slice(0, 32)}{links[item.id] && '（已关联）'}{item.locked && '（已锁定）'}
            </option>)}
          </select>
        </label>
        {layer.locked && <p>此图层已锁定。{ref ? '断开不会改写图层文字。' : '请先在设计画板内解锁。'}</p>}
        {ref ? <>
          <p>工程内 · {origin?.name ?? '工作簿不可用'} · {ref.sheet}!{ref.cell}</p>
          {origin && window.desktopAPI?.embeddedWorkbook && <button type="button" onClick={() => {
            report(''); notify('')
            try { setWorkbook(originalWorkbookTarget(ref)) }
            catch (reason) { report(message(reason)) }
          }}>编辑原表 · {ref.sheet}!{ref.cell}</button>}
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {old && !modified ? <>{old.prefix}<mark>{old.lastValue}</mark>{old.suffix}</> : layer.text}
          </div>
          {modified && <p role="alert">图层文字已手改，保留了当前内容。可断开后重新选取文字。</p>}
          <p>每个文字层可关联一处。断开会保留当前文字。</p>
        </> : !books.length ? <p>请从「元素」插入 Excel 工作簿后再关联。</p> : selecting && <>
          <p>只拖选要跟随单元格变化的部分。例如在「满 70% 成行」中选中 70%。</p>
          <textarea key={layer.id} readOnly rows={2} aria-label="选取关联文字" value={layer.text} onSelect={e => {
            const { value, selectionStart: start, selectionEnd: end } = e.currentTarget
            mark({ start, text: value.slice(start, end) })
            notify('')
          }} />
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
          {preview?.error ? <p>{preview.error}</p> : selection?.text && preview?.value ?
            <div aria-label="更新后" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>更新后　{layer.text.slice(0, selection.start)}
              <mark>{preview.value}</mark>{layer.text.slice(selection.start + selection.text.length)}</div>
            : <p>{selection?.text ? <>已选中 <mark>{selection.text}</mark>，请指定单元格。</> : '请在上方拖选文字。'}</p>}
        </>}
      </>}
    </fieldset>
    {error ? <p role="alert">{error}</p> : design && status && <p role="status">{status}</p>}
    <footer>
      <button type="button" disabled={busy} onClick={close}>关闭</button>
      {layer && (ref || selecting) && <button type="button" disabled={busy || !ref && !(selection?.text && preview?.value)}
        onClick={() => void apply()}>{ref ? <><Unlink2 size={13} />断开</> : '关联所选文字'}</button>}
    </footer>
    {workbook && <OfficeSession target={workbook} close={() => { setWorkbook(undefined); reload(n => n + 1) }} />}
  </dialog>
}
