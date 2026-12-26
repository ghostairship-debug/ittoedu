import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileText, History, Link2, ListChecks, RefreshCw, Sheet, Unlink2, X } from 'lucide-react'
import type { EmbeddedWorkbookOrigin } from '../../../shared/workbench/workbookStructureSchema'
import { isWordSource, officeSourceLabel, officeWorkbookKey, type OfficeField, type OfficeFieldSource, type OfficeTableTarget, type OfficeWordSource } from '../../../shared/workbench/officeFields'
import { wordTargetKey, type OfficeRangeSource, type WorkspaceOfficeLinksRequest, type WorkspaceOfficeLinksResponse } from '../../../shared/workbench/workspaceOfficeLinks'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import { position } from '../../../shared/workbench/xlsxCoordinates'
import { OfficeFieldRecoveryPanel } from './OfficeFieldRecoveryPanel'
import { OfficeRangePreview, OfficeRangeShortcut } from './OfficeFieldRange'
import { WorkbookCellPicker } from './WorkbookCellPicker'
import { OfficeFieldBatchPanel } from './OfficeFieldBatchPanel'
import './officeFieldDialog.css'

export type FieldTarget = { slide?: number; shapeId?: string; paragraph: number; start: number; text: string }
export type FieldTableStart = { label: string; target: OfficeTableTarget }
type Mode = OfficeFieldSource['mode']
type Request = WorkspaceOfficeLinksRequest['request']
type SourceFormat = 'xlsx' | 'docx' | 'glx'
type ProjectBook = { path: string; embedded: EmbeddedWorkbookOrigin; hint?: string }
type WordTarget = OfficeWordSource['target']
export const officeFieldTitle = (presentation: boolean) => presentation ? '关联 Excel 或 Word' : '关联 Excel'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function projectBookOptions(books: ProjectBook[]) {
  const counts = new Map<string, number>()
  const options = books.map(item => {
    const label = [item.path, item.embedded.name, item.hint].filter(Boolean).join(' · ')
    counts.set(label, (counts.get(label) ?? 0) + 1)
    return { ...item, key: officeWorkbookKey(item), label }
  })
  return options.map(item => counts.get(item.label)! > 1 ? { ...item, label: item.label + ' · ' + item.embedded.assetId } : item)
}

function ModeSelect({ mode, change, disabled, label = '更新方式' }: { mode: Mode; change(mode: Mode): void; disabled?: boolean; label?: string }) {
  return <select aria-label={label} value={mode} disabled={disabled} onChange={event => change(event.target.value as Mode)}>
    <option value="manual">手动刷新</option>
    <option value="live">实时跟随</option>
    <option value="pinned">固定版本</option>
  </select>
}

export function OfficeFieldDialog({ files, workspaceId, result, target, table, notice, review, moves, restored, disabled, onChange, onClose }: {
  files: WorkspaceFilesAPI; workspaceId: string; result: WorkspaceOfficeLinksResponse
  target?: FieldTarget; table?: FieldTableStart; notice: string; review: string[]; restored: string | null; disabled: boolean
  moves: Extract<Request, { action: 'relocate' }>[]
  onChange(response: WorkspaceOfficeLinksResponse, request: Request): void; onClose(): void
}) {
  const { paragraphs, fields } = result.inspection
  const labels = useMemo(() => new Map(paragraphs.map(p => [p.id, p.label])), [paragraphs])
  const waiting = new Set(moves.flatMap(move => move.fieldIds))
  const refreshable = fields.filter(field => field.source.mode !== 'pinned' && !waiting.has(field.id))
  const locations = JSON.stringify(moves)
  const presentation = result.inspection.format === 'pptx', title = officeFieldTitle(presentation)
  const selected = target && paragraphs.find(item => item.slide === target.slide && item.shapeId === target.shapeId && item.paragraph === target.paragraph)
  const [paragraphId, setParagraphId] = useState(selected?.id ?? paragraphs[0]?.id ?? '')
  const paragraph = paragraphs.find(item => item.id === paragraphId)
  const [selection, setSelection] = useState(selected && target && selected.text.startsWith(target.text, target.start)
    ? { start: target.start, text: target.text } : undefined)
  const [format, setFormat] = useState<SourceFormat>('xlsx')
  const fromWord = format === 'docx', fromProject = format === 'glx'
  const sourceName = fromWord ? '文档' : fromProject ? ' GLX 工程' : '工作簿'
  const [editing, setEditing] = useState<OfficeField>()
  const [view, setView] = useState<'single' | 'range' | 'recover' | 'batch'>('single')
  const start = !restored && !editing ? table : undefined
  const rangeTarget = view === 'range' && start ? start.target : undefined
  const canRecover = presentation && !restored && !editing && !rangeTarget
  const recovering = view === 'recover' && canRecover
  const fileFormat = recovering ? 'pptx' : format
  const [paths, setPaths] = useState<string[]>()
  const [books, setBooks] = useState<ProjectBook[]>()
  const [embedded, setEmbedded] = useState<EmbeddedWorkbookOrigin>()
  const [history, setHistory] = useState<WorkspaceVersion[]>()
  const versions = useMemo(() => history?.map(version => ({
    ...version, files: version.files.filter(file => file.path.toLowerCase().endsWith('.' + fileFormat)),
  })).filter(version => version.files.length), [history, fileFormat])
  const [commit, setCommit] = useState('')
  const [path, setPath] = useState('')
  const [contents, setContents] = useState<Pick<WorkspaceOfficeLinksResponse, 'workbook' | 'word' | 'sourceVersion'>>({})
  const { workbook, word } = contents
  const [cell, setCell] = useState('')
  const [range, setRange] = useState('')
  const [rangePreview, setRangePreview] = useState<WorkspaceOfficeLinksResponse['range']>()
  const [wordId, setWordId] = useState('')
  const phrase = word?.find(item => wordTargetKey(item.target) === wordId)
  const [mode, setMode] = useState<Mode>('manual')
  const pinned = mode === 'pinned'
  const choices = pinned ? versions?.find(v => v.commit === commit)?.files.map(item => item.path) : paths
  const projectCommit = pinned ? commit : undefined
  const bookOptions = useMemo(() => books && projectBookOptions(books), [books])
  const bookKey = embedded && path ? officeWorkbookKey({ path, embedded }) : ''
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const listId = useId()
  const text = useRef<HTMLTextAreaElement>(null)
  const selectedRow = useRef<HTMLDivElement>(null)
  const selectedText = selection && paragraph?.text.startsWith(selection.text, selection.start) ? selection.text : ''
  const matches = selectedText ? fields.filter(field => field.paragraphId === paragraphId &&
    field.start === selection?.start && field.value === selectedText) : []
  const selectedField = matches.length === 1 && !matches[0].duplicateId ? matches[0] : undefined
  const missingSource = editing && path === editing.source.path && !pinned && !fromProject &&
    !workbook && !word && choices && !choices.includes(path)
  const preview = fromWord ? phrase : workbook?.cells.find(item => item.cell === cell)
  const details = { path, mode, ...(pinned ? { commit } : {}) }
  const workbookSource = { ...details, ...(embedded && { embedded }) }
  const rangeSource: OfficeRangeSource | undefined = rangeTarget && workbook && path && range.trim()
    ? { ...workbookSource, sheet: workbook.sheet, range: range.trim().toUpperCase() } : undefined
  const count = rangePreview?.cells.filter(item => !item.reason).length ?? 0
  const source: OfficeFieldSource | undefined = fromWord ? phrase && { ...details, kind: 'docx', target: phrase.target }
    : workbook && position(cell) ? { ...workbookSource, sheet: workbook.sheet, cell } : undefined
  const enabled = !!((editing || paragraph && selectedText) && path && source && (!pinned || commit))
  useEffect(() => {
    if (restored || pinned && !recovering || fileFormat === 'glx') return
    let active = true
    setPaths(undefined)
    void files({ type: 'workspace-links', workspaceId, request: fileFormat === 'xlsx' ? { action: 'workbooks' } : { action: 'sources', format: fileFormat } })
      .then(items => { if (active) setPaths(items) }, reason => { if (active) { setPaths([]); setError(message(reason)) } })
    return () => { active = false }
  }, [files, workspaceId, restored, pinned, fileFormat, recovering, locations])
  useEffect(() => {
    if (restored || fileFormat !== 'glx') return
    setBooks(undefined)
    if (projectCommit === '') return
    let active = true
    void files({ type: 'workspace-links', workspaceId, request: { action: 'project-workbooks', ...(projectCommit && { commit: projectCommit }) } })
      .then(items => { if (active) setBooks(items) }, reason => { if (active) { setBooks([]); setError(message(reason)) } })
    return () => { active = false }
  }, [files, workspaceId, restored, fileFormat, locations, projectCommit])
  useEffect(() => {
    if (restored || !pinned && !recovering || history) return
    let active = true
    void files({ type: 'workspace-versions', workspaceId, request: { action: 'list' } })
      .then(response => { if (active) setHistory(response.versions) },
        reason => { if (active) { setHistory([]); setError(message(reason)) } })
    return () => { active = false }
  }, [files, workspaceId, restored, pinned, recovering, history])
  useLayoutEffect(() => {
    if (selection && selectedText) text.current?.setSelectionRange(selection.start, selection.start + selectedText.length)
  }, [paragraphId])
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  useEffect(() => { setRangePreview(undefined) }, [result.binding, rangeTarget])

  async function run(request: Request) {
    if (disabled || busy || (restored && request.action !== 'unlink' && request.action !== 'unlinkMany')) return
    setBusy(true); setError(''); setStatus('')
    try {
      const updated = await files({ type: 'workspace-office-links', workspaceId, binding: result.binding, request })
      if (request.action === 'previewRange') {
        if (!updated.range) throw new Error(updated.notices.join(' ') || '未能预览所选区域。')
        setRangePreview(updated.range)
        setStatus(updated.notices.join(' '))
        return
      }
      if (request.action === 'compare') {
        if (!updated.recovery) throw new Error(updated.notices.join(' ') || '未能对比这份旧稿。')
        return updated.recovery
      }
      if (request.action === 'sheet' || request.action === 'word') {
        setContents({ workbook: updated.workbook, word: updated.word, sourceVersion: updated.sourceVersion })
        if (request.action === 'word' && !updated.word?.length) {
          setError(updated.notices.join(' ') || '未找到可持续定位的文字。请选择含主标题、有段落标识或已关联 Excel 的 Word 文档。')
        }
        return
      }
      onChange(updated, request)
      if (request.action === 'bind' || request.action === 'bindRange') { onClose(); return }
      setSelection(undefined); setEditing(undefined)
      setView('single')
      if (request.action === 'unlinkMany') {
        setStatus('已断开 ' + request.fieldIds.length + ' 处关联，当前文字已保留。请保存文稿。')
        return
      }
      if (request.action === 'recover') {
        setStatus(updated.changed ? '已补回 ' + request.choices.length + ' 处关联，当前文字已保留。请保存演示文稿。' : '当前稿没有变化。')
        return
      }
      if (!updated.notices.length && !updated.conflicts.length) setStatus(request.action === 'unlink' ? '已断开关联，当前文字已保留。'
        : request.action === 'relocate' ? '已更新来源位置，当前文字已保留。'
        : request.action === 'mode' ? '已更改更新方式。' : updated.changed ? '已更新当前稿。' : '当前文字与来源一致。')
    } catch (reason) { setRangePreview(undefined); setError(message(reason)) }
    finally { setBusy(false) }
  }
  function chooseSource(path: string, options: { sheet?: string; cell?: string; target?: WordTarget; commit?: string
    format?: SourceFormat; embedded?: EmbeddedWorkbookOrigin } = {}) {
    const next = options.format ?? format, version = options.commit ?? commit
    setFormat(next); setPath(path); setEmbedded(options.embedded)
    setCell(options.cell ?? ''); setWordId(options.target ? wordTargetKey(options.target) : '')
    setContents({}); resetPreview()
    if (!path) return
    const file = { path, ...(version ? { commit: version } : {}) }
    void run(next === 'docx' ? { action: 'word', ...file }
      : { action: 'sheet', ...file, ...(options.embedded && { embedded: options.embedded }), sheet: options.sheet })
  }
  function changeFormat(next: SourceFormat) {
    if (next === format) return
    setCommit(''); chooseSource('', { format: next })
  }
  function resetPreview() {
    setRangePreview(undefined); setError(''); setStatus('')
  }
  function edit(field: OfficeField, next = field.source.mode) {
    const source = field.source
    setEditing(field); setMode(next); setCommit(source.commit ?? '')
    const format = isWordSource(source) ? presentation ? 'docx' : 'xlsx' : source.embedded ? 'glx' : 'xlsx'
    if (waiting.has(field.id) || (next === 'pinned' && !source.commit) || (isWordSource(source) && !presentation)) chooseSource('', { format })
    else chooseSource(source.path, { ...source, format, commit: source.commit ?? '' })
  }
  function apply() {
    if (!source || !enabled) return
    const link = { source, ...(contents.sourceVersion && { sourceVersion: contents.sourceVersion }) }
    if (editing) void run({ action: 'relink', id: editing.id, ...link })
    else if (paragraph && selection) void run({ action: 'bind', paragraphId: paragraph.id, start: selection.start, text: selectedText, ...link })
  }
  return <dialog className={rangeTarget || view === 'batch' ? 'office-field-dialog office-field-dialog--scroll' : 'office-field-dialog'} role="dialog" aria-label={title}
    ref={node => { if (node && !node.open) node.showModal() }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <header><Link2 size={18} /><strong>{title}</strong>
      {view === 'single' && !editing && fields.length > 1 && <button type="button" className="office-field-dialog__action" disabled={busy || disabled}
        onClick={() => { setView('batch'); resetPreview() }}><ListChecks size={15} />批量管理</button>}
      {canRecover && view === 'single' && <button type="button" className="office-field-dialog__action" disabled={busy || disabled}
        onClick={() => { setView('recover'); resetPreview() }}><History size={15} />找回关联</button>}
      <button type="button" aria-label="关闭关联" disabled={busy} onClick={onClose}><X size={16} /></button>
    </header>
    {view === 'batch' ? <OfficeFieldBatchPanel fields={fields} labels={labels} waiting={waiting} review={review}
      restored={!!restored} busy={busy} disabled={disabled} error={error} run={run}
      back={() => { setView('single'); setError('') }} />
      : recovering ? <OfficeFieldRecoveryPanel paths={paths} versions={versions} current={result} run={run}
      busy={busy} disabled={disabled} error={error} back={() => { setView('single'); setError('') }} /> : <>
    <div className="office-field-dialog__body">
    <fieldset disabled={busy || disabled}>
      {start && <div className="office-field-dialog__formats" role="group" aria-label="关联范围">
        <button type="button" aria-pressed={!rangeTarget} onClick={() => { setView('single'); resetPreview() }}>单处关联</button>
        <button type="button" aria-pressed={!!rangeTarget}
          onClick={() => { if (fromWord) changeFormat('xlsx'); setView('range'); resetPreview() }}>按区域关联</button>
      </div>}
      {!rangeTarget && !restored && !editing && !!moves.length && <section aria-label="来源已移动" className="office-field-dialog__moves">
        <strong>来源已移动</strong>
        <p>已暂停跟随原路径。使用新位置只更改关联路径，保留当前文字。</p>
        {moves.map(move => <div key={JSON.stringify([move.from, move.to])}>
          <span>{move.from} → {move.to} · {move.fieldIds.length} 处</span>
          <button type="button" aria-label={'使用新位置 ' + move.to} onClick={() => void run(move)}>使用新位置</button>
        </div>)}
      </section>}
      {!rangeTarget && !editing && !!fields.length && <section aria-label="已关联的内容" className="office-field-dialog__links">
        {fields.map(field => {
          const label = labels.get(field.paragraphId)
          return <div key={field.id} role="group" aria-label={label} ref={field === selectedField ? selectedRow : undefined}>
            <div><strong title={field.value}>{field === selectedField && <mark>当前选区</mark>} {label} · {field.value || '空值'}</strong>
              <small>{field.source.path} · {officeSourceLabel(field.source)}
                {field.source.commit && ' · ' + field.source.commit.slice(0, 8)}</small>
              {field.conflict && <small role="alert">此处已手改。断开后可重新关联。</small>}
              {!field.conflict && review.includes(field.id) && <small role="alert">保留已存值，核对后点刷新恢复跟随。</small>}
            </div>
            {!restored && <>
              <ModeSelect mode={field.source.mode} disabled={waiting.has(field.id)} label={label + '的更新方式'} change={next =>
                next === 'pinned' ? edit(field, next) : void run({ action: 'mode', id: field.id, mode: next })} />
              <button type="button" onClick={() => edit(field)}>更改</button>
              {field.source.mode !== 'pinned' && <button type="button" disabled={waiting.has(field.id)}
                onClick={() => void run({ action: 'refresh', id: field.id })}><RefreshCw size={13} />刷新</button>}
            </>}
            <button type="button" title="断开并保留当前文字" onClick={() => void run({ action: 'unlink', id: field.id })}><Unlink2 size={13} />断开</button>
          </div>
        })}
      </section>}
      {restored ? <p>历史副本保留了原文，可直接编辑或断开关联。请将「{restored}」作为工作空间打开，再关联或刷新副本内的来源文件。</p> : <>
      {rangeTarget ? <>
        <strong>{start?.label} · 从第 {rangeTarget.row + 1} 行第 {rangeTarget.column + 1} 列开始</strong>
        <p>将已保存的 Excel 区域逐格填入当前表格，向右、向下对应。确认前可预览原文和跳过的格子。</p>
      </> : <>
      {editing ? <>
        <strong>{labels.get(editing.paragraphId)} · 更换关联来源</strong>
        <p style={{ overflowWrap: 'anywhere' }}>原关联 · {editing.source.path} · {officeSourceLabel(editing.source)}</p>
      </> : <>
        <label>选择要关联的段落<select value={paragraphId} onChange={event => { setParagraphId(event.target.value); setSelection(undefined) }}>
          {paragraphs.map(item => <option key={item.id} value={item.id}>{item.label}　{item.text.slice(0, 36)}</option>)}
        </select></label>
        <textarea aria-label="选取关联文字" ref={text} key={paragraphId} readOnly rows={2} value={paragraph?.text ?? ''}
          onSelect={event => {
            const { value, selectionStart: start, selectionEnd: end } = event.currentTarget
            setSelection({ start, text: value.slice(start, end) })
          }} />
      </>}
      <p>{!paragraph && !editing ? '没有可关联的正文段落。' : editing || selectedText
        ? <>将替换 <mark>{editing?.value ?? selectedText}</mark>{preview && <> 为 <mark>{preview.value}</mark></>}</>
        : <>在上方拖选要跟随来源的文字或数字。{preview && <>来源内容为 <mark>{preview.value}</mark></>}</>}</p>
      {presentation && <div className="office-field-dialog__formats" role="group" aria-label="来源类型">
        <button type="button" aria-pressed={!fromWord} onClick={() => { if (fromWord) changeFormat('xlsx') }}><Sheet size={15} />Excel 单元格</button>
        <button type="button" aria-pressed={fromWord} onClick={() => changeFormat('docx')}><FileText size={15} />Word 文字</button>
      </div>}
      </>}
      {!fromWord && <label>工作簿来源<select value={fromProject ? 'project' : 'excel'}
        onChange={event => changeFormat(event.target.value === 'project' ? 'glx' : 'xlsx')}>
        <option value="excel">工作空间 Excel</option>
        <option value="project">其他 GLX 中的工作簿</option>
      </select></label>}
      <div className="office-field-dialog__mode">
        <label>更新方式<ModeSelect mode={mode} change={next => {
          resetPreview()
          if ((next === 'pinned') !== pinned) { setCommit(''); chooseSource('') }
          setMode(next)
        }} /></label>
        {pinned ? <label>本地版本<select value={commit} onChange={event => { setCommit(event.target.value); chooseSource('') }}>
          <option value="">{!versions ? '正在查找…' : versions.length ? '选择一个版本' : '还没有保存过' + sourceName + '版本'}</option>
          {versions?.map(item => <option key={item.commit} value={item.commit}>{item.name} · {item.commit.slice(0, 8)}</option>)}
        </select></label> : <p>{mode === 'live' ? '保存源' + sourceName + '后，打开的文稿会跟随更新。'
          : fromWord ? '点击刷新时读取 Word 中已保存的标题或段落。'
            : fromProject ? '点击刷新时，读取来源 GLX 中已保存的单元格。' : '点击刷新时，读取已保存的单元格。'}</p>}
      </div>
      {!pinned && !fromProject && !fromWord && <OfficeRangeShortcut paths={paths} single={!rangeTarget}
        choose={(file, sheet, address) => {
          if (rangeTarget) setRange(address)
          chooseSource(file, { sheet, cell: rangeTarget ? undefined : address })
        }} />}
      {fromProject ? <label>来源工作簿<select value={bookKey} disabled={!bookOptions?.length}
        title={bookOptions?.find(item => item.key === bookKey)?.label}
        onChange={event => {
          const book = bookOptions?.find(item => item.key === event.target.value)
          chooseSource(book?.path ?? '', { embedded: book?.embedded })
        }}>
        <option value="">{pinned && !commit ? '请先选择本地版本' : !bookOptions ? '正在查找工作簿…'
          : bookOptions.length ? '请选择工作簿' : pinned ? '此版本没有可用的工作簿' : '工作空间中未找到含工作簿的 GLX 工程'}</option>
        {bookOptions?.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label> : <label>{fromWord ? '来源文档' : '来源工作簿'}<select value={path} disabled={!choices?.length} onChange={event => chooseSource(event.target.value)}>
        <option value="">{!choices ? pinned ? '请先选择本地版本' : '读取工作空间…'
          : choices.length ? '选择 .' + format : '工作空间中未找到 .' + format}</option>
        {choices?.map(item => <option key={item} value={item}>{item}</option>)}
      </select></label>}
      {fromWord ? <label>来源文字<select value={phrase ? wordId : ''} disabled={!word?.length} onChange={event => setWordId(event.target.value)}>
        <option value="">{word?.length === 0 ? '没有可关联的标题或段落' : '选择标题或段落'}</option>
        {word?.map(item => <option key={wordTargetKey(item.target)} value={wordTargetKey(item.target)}>
          {item.label}　{item.value.length > 42 ? item.value.slice(0, 42) + '…' : item.value}
        </option>)}
      </select></label> : <div className="office-field-dialog__source">
        <label>工作表<select value={workbook?.sheet ?? ''} disabled={!workbook} onChange={event => chooseSource(path, { sheet: event.target.value, embedded })}>
          {workbook?.sheets.map(item => <option key={item}>{item}</option>)}
        </select></label>
        {rangeTarget ? <label>Excel 区域<input value={range} placeholder="如 A1:C3" disabled={!workbook} autoComplete="off"
          onChange={event => { setRange(event.currentTarget.value.toUpperCase()); resetPreview() }} /></label>
          : <label>单元格<input value={cell} list={listId} placeholder="如 F1" disabled={!workbook} autoComplete="off"
          onChange={event => setCell(event.currentTarget.value.trim().toUpperCase())} /></label>}
        <datalist id={listId}>{workbook?.cells.slice(0, 100).map(item => <option key={item.cell} value={item.cell}>{item.value}</option>)}</datalist>
      </div>}
      {workbook && !fromWord && <WorkbookCellPicker sheet={workbook.sheet} cells={workbook.cells}
        value={rangeTarget ? range : cell} range={!!rangeTarget} disabled={busy || disabled}
        onPick={address => {
          resetPreview()
          if (rangeTarget) setRange(address)
          else setCell(address)
        }} />}
      {!!word?.length && wordId && !phrase && <p role="alert">找不到原来关联的文字，请重新选择标题或段落。</p>}
      {pinned && <p>本地版本保存在当前工作空间的版本库中。可右键{sourceName}，选择「本地版本」保存一份。</p>}
      {rangeTarget && rangePreview && <OfficeRangePreview cells={rangePreview.cells} count={count} />}
      </>}
    </fieldset>
    </div>
    {error && missingSource ? <DismissibleError message="无法读取原文件。若文件已改名或移动，请重新选择来源。">
      <details><summary>查看详情</summary>{error}</details>
    </DismissibleError> : error ? <DismissibleError message={error} /> : notice && <p role="alert">{notice}</p>}
    {status && <p role="status">{status}</p>}
    <footer>
      {error && path && !rangeTarget && !pinned && !restored &&
        <button type="button" disabled={busy || disabled} onClick={() => chooseSource(path, { embedded })}>重新读取来源</button>}
      {!rangeTarget && !restored && !editing && refreshable.length > 1 &&
        <button type="button" disabled={busy || disabled} onClick={() => void run({ action: 'refresh',
          ...(moves.length && { fieldIds: refreshable.map(field => field.id) }) })}>{moves.length ? '刷新其余关联' : '全部刷新'}</button>}
      <button type="button" disabled={busy} onClick={editing ? () => { setEditing(undefined); setError('') } : onClose}>
        {editing ? '取消更改' : '关闭'}</button>
      {rangeTarget ? <>
        <button type="button" disabled={!rangeSource || busy || disabled}
          onClick={() => { if (rangeSource) void run({ action: 'previewRange', source: rangeSource, target: rangeTarget }) }}>预览区域</button>
        {rangePreview && <button type="button" disabled={!count || !rangeSource || busy || disabled}
          onClick={() => { if (rangeSource) void run({ action: 'bindRange', source: rangeSource, target: rangeTarget, version: rangePreview.version }) }}>
          关联 {count} 个单元格
        </button>}
      </> : !restored && <button type="button" disabled={!enabled || busy || disabled} onClick={apply}>{editing ? '更新关联' : '关联所选文字'}</button>}
    </footer>
    </>}
  </dialog>
}
