import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText, Link2, RefreshCw, Sheet, Unlink2, X } from 'lucide-react'
import type { OfficeFieldChange } from '../../../core/course/embeddedOfficeFields'
import type { OfficeInternalReference } from '../../../shared/contracts/component-platform/project'
import type { EmbeddedOfficeField, EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import { readCell } from '../../../shared/workbench/officeCellValue'
import { officeTableTargets } from '../../../shared/workbench/officeTableTargets'
import type { OfficeRangeCell } from '../../../shared/workbench/officeFields'
import { previewEmbeddedRange } from '../../composition/embeddedOffice'
import { OfficeRangePreview } from '../../documentFiles/office/OfficeFieldRange'
import { isWordSource, officeSourceLabel, officeWorkbookKey, wordSourceLabel } from '../../../shared/workbench/officeFields'
import { wordSources } from '../../../shared/workbench/wordSources'
import { wordTargetKey, type WordSourceItem } from '../../../shared/workbench/workspaceOfficeLinks'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { WorkbookCellPicker, worksheetChoices } from '../../documentFiles/office/WorkbookCellPicker'
import '../../documentFiles/office/officeFieldDialog.css'

export interface EmbeddedOfficeFieldsContext {
  books: { assetId: string; name: string }[]
  slidePart?: string
  word?: {
    documents: { assetId: string; name: string }[]
    inspect(assetId: string): Promise<EmbeddedOfficeSnapshot>
  }
  links: Record<string, OfficeInternalReference>
  inspect(): Promise<EmbeddedOfficeSnapshot>
  workbook(assetId: string): Promise<OfficeDocumentSnapshot>
  apply(change: OfficeFieldChange, expectedVersion: string, sourceVersion?: string): Promise<void>
}

const describe = (error: unknown) => error instanceof Error ? error.message : String(error)
const address = (value: string) => value.trim().replaceAll('$', '').toUpperCase()

export function EmbeddedOfficeFields({ context }: { context: EmbeddedOfficeFieldsContext }) {
  const [open, setOpen] = useState(false)
  const count = Object.keys(context.links).length
  const title = context.word ? '关联内嵌 Excel 或 Word' : '关联内嵌 Excel'
  return <>
    <button type="button" className="secondary-button" aria-label={title} aria-haspopup="dialog"
      onClick={() => setOpen(true)}>
      <Link2 size={14} /> {title}{count > 0 && ' · ' + count}
    </button>
    {open && createPortal(<FieldDialog context={context} title={title} close={() => setOpen(false)} />, document.body)}
  </>
}

function FieldDialog({ context, title, close }: { context: EmbeddedOfficeFieldsContext; title: string; close(): void }) {
  const { books, links } = context
  const docs = context.word?.documents ?? []
  const hasSources = books.length + docs.length > 0
  const latest = useRef(context)
  latest.current = context
  const listId = useId()
  const [revision, reload] = useState(0)
  const [snapshot, setSnapshot] = useState<EmbeddedOfficeSnapshot>()
  const [selected, select] = useState('')
  const [selection, mark] = useState<{ start: number; text: string }>()
  const [editing, setEditing] = useState<EmbeddedOfficeField>()
  const [together, includeAll] = useState(false)
  const [fromWord, chooseWord] = useState(!books.length && !!docs.length)
  const [docId, chooseDoc] = useState(docs.length === 1 ? docs[0].assetId : '')
  const [doc, setDoc] = useState<{ id: string; version: string; items: WordSourceItem[] }>()
  const [wordKey, chooseText] = useState('')
  const [bookId, chooseBook] = useState(books.length === 1 ? books[0].assetId : '')
  const [book, setBook] = useState<{ id: string; version: string; sheets: Worksheet[] }>()
  const [sheetName, chooseSheet] = useState('')
  const [cell, setCell] = useState('')
  const [byRange, setByRange] = useState(false)
  const [range, setRange] = useState('')
  const [tableIndex, chooseTable] = useState<number>()
  const [row, setRow] = useState('1'), [column, setColumn] = useState('1')
  const [checked, setChecked] = useState<OfficeRangeCell[]>()
  const rangeDetail = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  const [sourceError, reportSource] = useState('')
  const [status, notify] = useState('')
  const paragraphs = snapshot?.fieldInfo?.paragraphs ?? []
  const fields = snapshot?.fieldInfo?.fields ?? []
  const slide = snapshot?.inspection.format === 'pptx'
    ? snapshot.inspection.slides.find(item => item.part === context.slidePart)?.index : undefined
  const tables = useMemo(() => snapshot ? officeTableTargets(snapshot.inspection) : [], [snapshot])
  const table = tables[tableIndex ?? -1] ?? tables.find(item => item.slide === slide) ?? tables[0]
  const inRange = !!table && byRange && !editing
  const start = inRange && Number.isInteger(+row) && Number.isInteger(+column) &&
    +row > 0 && +row <= table.rows && +column > 0 && +column <= table.columns
    ? { ...table.target, row: +row - 1, column: +column - 1 } : undefined
  const count = checked?.filter(item => !item.reason).length ?? 0
  useEffect(() => { setChecked(undefined) }, [table, row, column, range, sheetName, bookId, revision, byRange])
  useEffect(() => { if (checked) rangeDetail.current?.scrollIntoView?.({ block: 'nearest' }) }, [checked])
  const paragraph = paragraphs.find(p => p.id === selected)
    ?? paragraphs.find(p => p.slide === slide && p.text.trim()) ?? paragraphs[0]
  const word = fromWord && doc?.id === docId ? doc : undefined
  const phrase = word?.items.find(item => wordTargetKey(item.target) === wordKey)
  const workbook = !fromWord && book?.id === bookId ? book : undefined
  const sheet = sheetName ? workbook?.sheets.find(s => s.name === sheetName) : workbook?.sheets[0]
  const choices = useMemo(() => sheet ? worksheetChoices(sheet) : [], [sheet])
  const preview = useMemo(() => {
    if (fromWord) return phrase && { value: phrase.value }
    if (!sheet || !cell) return
    try { return { value: readCell([sheet], { sheet: sheet.name, cell }) } }
    catch (reason) { return { error: describe(reason) } }
  }, [sheet, cell, fromWord, phrase])
  const text = selection && paragraph?.text.startsWith(selection.text, selection.start) ? selection.text : ''
  const overlapping = selection && text && fields.some(f => f.paragraphId === paragraph?.id &&
    f.start < selection.start + text.length && selection.start < f.start + f.value.length)
  const canApply = !!(snapshot && preview?.value && (editing || text && !overlapping))
  const matches = useMemo(() => {
    const origin = editing?.source
    // A source GLX can contain several workbooks, each with its own structural
    // edits. Only the linked-copy owner can remap the whole set of anchors.
    if (!workbook || !snapshot?.fieldInfo || !origin || isWordSource(origin) || origin.embedded || origin.mode !== 'live' || editing.conflict ||
      origin.sheet !== sheet?.name || origin.cell !== cell || !preview?.value) return []
    const key = officeWorkbookKey(origin)
    const labels = new Map(snapshot.fieldInfo.paragraphs.map(p => [p.id, p.label]))
    return snapshot.fieldInfo.fields.flatMap(field => {
      const source = field.source
      if (!source || isWordSource(source) || officeWorkbookKey(source) !== key || source.mode !== 'live' || field.conflict) return []
      let value: string
      try { value = readCell(workbook.sheets, source) }
      catch { return [] } // Keep unavailable and hidden readings on their existing sources.
      return [{ ref: { id: field.id, sheet: source.sheet, cell: source.cell },
        location: labels.get(field.paragraphId), before: field.value, value }]
    })
  }, [editing, workbook, snapshot, sheet, cell, preview])
  const batch = together && matches.length > 1
  useEffect(() => { includeAll(false) }, [matches])

  useEffect(() => {
    let live = true
    setSnapshot(undefined)
    mark(undefined)
    setEditing(undefined)
    void latest.current.inspect().then(next => {
      if (!live) return
      if (!next.fieldInfo) report('未能读取这份原件中的字段，请重新读取。')
      else setSnapshot(next)
    }, reason => { if (live) report(describe(reason)) })
    return () => { live = false }
  }, [revision])

  useEffect(() => {
    let live = true
    reportSource('')
    setBook(undefined)
    setDoc(undefined)
    async function read() {
      if (fromWord) {
        if (!docId || !latest.current.word) return
        const { binding, inspection, fieldInfo } = await latest.current.word.inspect(docId)
        if (!live) return
        if (inspection.format !== 'docx') throw new Error('请选择内嵌 Word 文档。')
        const { items, issue } = wordSources(inspection, fieldInfo?.fields)
        if (!items.length) throw new Error(issue || '这份 Word 中没有可关联的主标题、带标识的段落或 Excel 字段所在段落。')
        setDoc({ id: docId, version: binding.fileVersion, items })
      } else if (bookId) {
        const { binding, inspection } = await latest.current.workbook(bookId)
        if (!live) return
        const sheets = inspection.format === 'xlsx' ? inspection.sheets.filter(item => !item.state) : []
        if (!sheets.length) throw new Error('当前工作簿没有可见工作表。')
        setBook({ id: bookId, version: binding.fileVersion, sheets })
      }
    }
    void read().catch(reason => { if (live) reportSource(describe(reason)) })
    return () => { live = false }
  }, [fromWord, docId, bookId, revision])

  function source(field: EmbeddedOfficeField) {
    const external = field.source
    if (external) return '外部文件 · ' + external.path + ' · ' + officeSourceLabel(external) + ' · ' +
      (external.commit ? '固定版本 ' + external.commit.slice(0, 8) : external.mode === 'manual' ? '手动刷新' : '实时跟随')
    const link = links[field.id]
    if (!link) return '工程内 · 来源已不可用'
    const origin = ('target' in link ? docs : books).find(item => item.assetId === link.assetId)
    const location = 'target' in link ? wordSourceLabel(link.target) : link.sheet + '!' + link.cell
    return '工程内 · ' + (origin?.name ?? '来源已不可用') + ' · ' + location
  }

  function edit(field?: EmbeddedOfficeField) {
    setEditing(field)
    report('')
    notify('')
    mark(undefined)
    const link = field && !field.source ? links[field.id] : undefined
    const ref = link ?? field?.source
    const target = ref && 'target' in ref ? ref.target : undefined
    chooseWord(!!context.word && (!!target || !books.length))
    chooseDoc(link && 'target' in link ? link.assetId : docs.length === 1 ? docs[0].assetId : '')
    chooseText(target ? wordTargetKey(target) : '')
    chooseBook(link && 'sheet' in link ? link.assetId : books.length === 1 ? books[0].assetId : '')
    chooseSheet(ref && 'sheet' in ref ? ref.sheet : '')
    setCell(ref && 'cell' in ref ? ref.cell : '')
  }
  async function apply(change: OfficeFieldChange) {
    if (busy || !snapshot) return
    report('')
    notify('')
    setBusy(true)
    try {
      const useWord = change.type === 'bindWord' || change.type === 'relinkWord'
      await context.apply(change, snapshot.binding.fileVersion,
        change.type === 'unlink' ? undefined : useWord ? word?.version : workbook?.version)
      notify(change.type === 'unlink' ? '已断开，保留当前文字。'
        : change.type === 'bindRange' ? `已关联 ${count} 格，跳过 ${(checked?.length ?? 0) - count} 格。可一次撤销。`
        : change.type === 'convertMany' ? '已将 ' + change.fields.length + ' 处实时关联改用内嵌 Excel，全部共享视图已更新。'
        : '已关联内嵌 ' + (useWord ? 'Word' : 'Excel') + '，全部共享视图已更新。')
      if (change.type === 'bindRange') setByRange(false)
      reload(n => n + 1)
    } catch (reason) { report(describe(reason)) }
    finally { setBusy(false) }
  }
  async function previewTable() {
    if (busy || !snapshot || !sheet || !start || !range) return
    report(''); notify(''); setBusy(true)
    try { setChecked(await previewEmbeddedRange(snapshot, sheet, range, start)) }
    catch (reason) { setChecked(undefined); report(describe(reason)) }
    finally { setBusy(false) }
  }
  function submit() {
    if (!canApply) return
    if (fromWord && phrase) {
      const link = { assetId: docId, target: phrase.target }
      if (editing) void apply({ type: 'relinkWord', id: editing.id, ...link })
      else if (selection && paragraph) void apply({ type: 'bindWord', paragraphId: paragraph.id, start: selection.start, text, ...link })
      return
    }
    if (!sheet) return
    const link = { assetId: bookId, sheet: sheet.name, cell }
    if (batch) void apply({ type: 'convertMany', assetId: bookId, fields: matches.map(item => item.ref) })
    else if (editing) void apply({ type: 'relink', id: editing.id, ...link })
    else if (selection && paragraph) void apply({ type: 'bind', paragraphId: paragraph.id, start: selection.start, text, ...link })
  }
  return <dialog className={inRange ? 'office-field-dialog office-field-dialog--scroll' : 'office-field-dialog'} aria-label={title}
    ref={node => { if (node && !node.open) node.showModal() }}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <header><Link2 size={18} /><strong>{title}</strong>
      <button type="button" title="重新读取原件与来源" aria-label="重新读取" disabled={busy}
        onClick={() => { report(''); notify(''); reload(n => n + 1) }}><RefreshCw size={15} /></button>
      <button type="button" aria-label="关闭关联" style={{ marginLeft: 0 }} disabled={busy} onClick={close}><X size={16} /></button>
    </header>
    <div className="office-field-dialog__body"><fieldset disabled={busy}>
      {!editing && table && !!books.length && <div className="office-field-dialog__formats" role="group" aria-label="关联范围">
        <button type="button" aria-pressed={!inRange} onClick={() => { setByRange(false); report(''); notify('') }}>单处关联</button>
        <button type="button" aria-pressed={inRange} onClick={() => { chooseWord(false); setByRange(true); report(''); notify('') }}>按区域关联</button>
      </div>}
      <p>修改内嵌来源后，所有共享这份文档的视图一起更新。单独取出文档时，工程内字段仅保留当前文字。</p>
      {!snapshot && !error && <p role="status">正在读取文档…</p>}
      {!inRange && !editing && !!fields.length && <section className="office-field-dialog__links" aria-label="已关联的内容">
        {fields.map(field => {
          const label = paragraphs.find(p => p.id === field.paragraphId)?.label
          return <div key={field.id} role="group" aria-label={label}>
            <div><strong title={field.value}>{label} · {field.value || '空值'}</strong>
              <small>{source(field)}</small>
              {field.conflict && <small role="alert">这里已手改。断开保留文字后可重新关联。</small>}
            </div>
            {!field.conflict && hasSources && <button type="button" onClick={() => edit(field)}>
              {field.source ? '改用内嵌' : '更换来源'}
            </button>}
            <button type="button" title="断开并保留当前文字" onClick={() => void apply({ type: 'unlink', id: field.id })}>
              <Unlink2 size={13} />断开
            </button>
          </div>
        })}
      </section>}
      {!hasSources ? <p>请先从「元素」插入 Excel 工作簿{context.word && '或 Word 文档'}。</p> : snapshot && <>
        {inRange ? <>
          <label>目标表格<select value={tables.indexOf(table)} onChange={e => { chooseTable(+e.target.value); setRow('1'); setColumn('1') }}>
            {tables.map(({ target, name, rows, columns, slide }, i) => <option key={i} value={i}>
              {target.format === 'docx' ? '表 ' + (target.table + 1) : '第 ' + ((slide ?? 0) + 1) + ' 页 · ' + (name || '表格 ' + target.shapeId)}
              {' · ' + rows + ' 行 ' + columns + ' 列'}
            </option>)}
          </select></label>
          <div className="office-field-dialog__formats">
            <label>从第几行开始<input type="number" min={1} max={table.rows} value={row} onChange={e => setRow(e.target.value)} /></label>
            <label>从第几列开始<input type="number" min={1} max={table.columns} value={column} onChange={e => setColumn(e.target.value)} /></label>
          </div>
          {!start && <p role="alert">起始行列超出这张表的范围。</p>}
        </> : editing ? <p>当前来源　{source(editing)}</p> : paragraph ? <>
          <label>选择要关联的段落
            <select value={paragraph.id} onChange={e => { select(e.target.value); mark(undefined); notify('') }}>
              {paragraphs.map(p => <option key={p.id} value={p.id}>{p.label}　{p.text.slice(0, 42)}</option>)}
            </select>
          </label>
          <textarea key={paragraph.id} rows={2} aria-label="选取关联文字" value={paragraph.text} readOnly
            onSelect={e => {
              const { value, selectionStart: start, selectionEnd: end } = e.currentTarget
              mark({ start, text: value.slice(start, end) })
              notify('')
            }} />
        </> : <p>当前原件没有可供关联的正文段落。</p>}
        {!inRange && context.word && <div className="office-field-dialog__formats" role="group" aria-label="来源类型">
          <button type="button" aria-pressed={!fromWord} onClick={() => chooseWord(false)}><Sheet size={15} />Excel 单元格</button>
          <button type="button" aria-pressed={fromWord} onClick={() => chooseWord(true)}><FileText size={15} />Word 文字</button>
        </div>}
        {fromWord && !docs.length && <p>请先从「元素」插入 Word 文档。</p>}
        {fromWord && docs.length > 0 && <>
          <label>内嵌 Word 文档
            <select value={docId} onChange={e => { chooseDoc(e.target.value); notify('') }}>
              <option value="">请选择内嵌 Word 文档</option>
              {docs.map((item, index) => <option key={item.assetId} value={item.assetId}>{index + 1} · {item.name}</option>)}
            </select>
          </label>
          <label>来源文字
            <select disabled={!word} value={phrase ? wordKey : ''} onChange={e => { chooseText(e.target.value); notify('') }}>
              <option value="">{docId && !word && !sourceError ? '正在读取…' : '选择标题或段落'}</option>
              {word?.items.map(item => <option key={wordTargetKey(item.target)} value={wordTargetKey(item.target)}>
                {item.label}　{item.value.length > 42 ? item.value.slice(0, 42) + '…' : item.value}
              </option>)}
            </select>
          </label>
          {word && wordKey && !phrase && <p role="alert">此文档中找不到原来的文字位置，请重新选择标题或段落。</p>}
          {phrase?.target.kind === 'field' && <p>将引用 Excel 字段所在的整段文字。</p>}
        </>}
        {!fromWord && !books.length && <p>请先从「元素」插入 Excel 工作簿。</p>}
        {!fromWord && editing?.source && !isWordSource(editing.source) && editing.source.embedded && editing.source.mode === 'live'
          && <p>这里更换单处来源。要按原关联位置批量收录这本表，请使用「另存联动 GLX」。</p>}
        {!fromWord && books.length > 0 && <>
          <label>内嵌工作簿
            <select value={bookId} onChange={e => {
              chooseBook(e.target.value)
              if (!editing?.source || isWordSource(editing.source)) { chooseSheet(''); setCell('') }
            }}>
              <option value="">请选择内嵌工作簿</option>
              {books.map((item, index) => <option key={item.assetId} value={item.assetId}>{index + 1} · {item.name}</option>)}
            </select>
          </label>
          <div className="office-field-dialog__source">
            <label>工作表
              <select disabled={!workbook} value={sheet?.name ?? ''} onChange={e => { chooseSheet(e.target.value); setCell('') }}>
                {!sheet && <option value="">{workbook ? '请选择工作表' : bookId ? '正在读取…' : '请先选择工作簿'}</option>}
                {workbook?.sheets.map(item => <option key={item.name}>{item.name}</option>)}
              </select>
            </label>
            {inRange ? <label>Excel 区域<input value={range} disabled={!sheet} placeholder="如 A1:C3"
              autoComplete="off" onChange={e => setRange(address(e.target.value))} /></label> : <label>单元格
              <input value={cell} list={listId} disabled={!sheet} placeholder="如 F1" autoComplete="off"
                onChange={e => setCell(address(e.currentTarget.value))}/>
            </label>}
            <datalist id={listId}>{choices.slice(0, 100).map(item =>
              <option key={item.cell} value={item.cell}>{item.value}</option>)}</datalist>
          </div>
          {sheet && <WorkbookCellPicker sheet={sheet.name} cells={choices} range={inRange} value={inRange ? range : cell}
            onPick={inRange ? setRange : setCell} />}
        </>}
        {sourceError ? <p role="alert">{sourceError}</p> : inRange
          ? checked ? <div ref={rangeDetail}><OfficeRangePreview cells={checked} count={count} /></div>
            : <p>从指定位置向右、向下填入。预览可查看原文和跳过的格子。</p>
          : overlapping ? <p>选区中已有字段，请在上方更换来源或断开。</p>
          : <p>{editing || text ? <>将替换 <mark>{editing?.value ?? text}</mark>{preview?.value && ' 为 '}</> : '请在段落中拖选要关联的文字。'}
            {preview?.value ? <mark>{preview.value}</mark> : preview?.error ?? (fromWord ? ' 请选择标题或段落。' : ' 请选择单元格。')}</p>}
        {matches.length > 1 && <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={batch} onChange={e => includeAll(e.target.checked)} />
          一起转换同一来源的 {matches.length} 处实时关联（含此处）
        </label>}
        {batch && <section aria-label="将改用内嵌工作簿的字段" style={{ maxHeight: '25vh', overflowY: 'auto' }}>
          {matches.map(({ ref, location, before, value }) => <div key={ref.id}
            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.3fr', gap: 8, overflowWrap: 'anywhere',
              fontSize: 12, paddingBlock: 5, borderTop: '1px solid var(--border)' }}>
            <span>{location}</span><span>{ref.sheet}!{ref.cell}</span>
            <span>{before} → <mark>{value}</mark></span>
          </div>)}
        </section>}
      </>}
    </fieldset></div>
    {error ? <p role="alert">{error}</p> : status && snapshot && <p role="status">{status}</p>}
    <footer>
      <button type="button" disabled={busy} onClick={editing ? () => edit() : close}>{editing ? '取消更改' : '关闭'}</button>
      {inRange ? <>
        <button type="button" disabled={busy || !start || !range || !sheet} onClick={() => void previewTable()}>预览区域</button>
        {checked && <button type="button" disabled={busy || !count || !sheet || !start} onClick={() => {
          if (sheet && start) void apply({ type: 'bindRange', assetId: bookId, sheet: sheet.name, target: start, range })
        }}>关联 {count} 个单元格</button>}
      </> : hasSources && <button type="button" disabled={!canApply || busy} onClick={submit}>
        {batch ? '将 ' + matches.length + ' 处改用内嵌' : !editing ? '关联所选文字'
          : !editing.source ? '更新关联' : fromWord ? '改用内嵌 Word' : '改用内嵌工作簿'}
      </button>}
    </footer>
  </dialog>
}
