import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Calculator, Link2, Plus, Sheet, Trash2, X } from 'lucide-react'
import { nanoid } from 'nanoid'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { textTarget } from '../../core/v2/guolingLinkageTargets'
import type { GlxOfficeData } from '../../shared/workbench/glxOffice'
import { displayCell, readCell } from '../../shared/workbench/officeCellValue'
import { cellName, position } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import './GlxBindingsDialog.css'

type Bindings = ProjectData['bindings']
type Link = Bindings['links'][number]
type Trial = NonNullable<Bindings['trials']>[number]
type PublicCells = NonNullable<Bindings['publicCells']>[number]
type Mode = 'links' | 'publicCells' | 'trials'
interface Props {
  project: ProjectData
  onClose(): void
  onEdit(operations: ProjectEditInput['operations']): Promise<void>
  onBindings(bindings: Bindings, change?: { path: string; before: string; after: string }): Promise<void>
  inspect(input: unknown): Promise<GlxOfficeData>
  edit(input: unknown, expectedRevision: number): Promise<GlxOfficeData>
}
const tabs = [
  { key: 'links', title: '字段联动', icon: Link2, add: '新建联动' },
  { key: 'publicCells', title: '公开单元格', icon: Sheet, add: '开放区域' },
  { key: 'trials', title: '离线试算', icon: Calculator, add: '添加试算' },
] as const
const name = (path: string) => path.split('/').at(-1)
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const office = (path: string) => /\.(docx|pptx)$/i.test(path)
const book = (path: string) => /\.xlsx$/i.test(path)
const normalize = (value: string) => value.trim().toUpperCase().replaceAll('$', '')

function describe(item: Link | PublicCells | Trial) {
  if ('from' in item) {
    const { from, to } = item
    const address = book(from.path) ? [from.sheet, from.field].filter(Boolean).join(' · ')
      : from.wordTarget?.kind === 'title' ? '主标题' : '段落'
    return [name(from.path) + ' · ' + address, name(to.path) + (office(to.path) ? '' : ' · ' + to.field)]
  }
  return [name(item.path) + ' · ' + item.sheet, 'cells' in item
    ? item.cells.slice(0, 4).join('、') + (item.cells.length > 4 ? ' 等 ' + item.cells.length + ' 格' : '')
    : item.input + ' → ' + item.outputs.join('、')]
}

/** Resolve a visible address list without implicitly publishing the full sheet. */
function addresses(sheet: Worksheet, text: string) {
  const selected = new Set<string>()
  for (const token of text.split(/[\s,，、]+/).filter(Boolean)) {
    const { first, last } = parseXlsxSelectionRange(token)
    if ((last.row - first.row + 1) * (last.column - first.column + 1) > 20000)
      throw new Error('单次范围操作最多支持 20,000 个单元格，请缩小选择范围。')
    for (let row = first.row; row <= last.row; row++) {
      for (let column = first.column; column <= last.column; column++) {
        if (sheet.hiddenRows?.includes(row) || sheet.hiddenColumns?.some(c => column >= c.min && column <= c.max))
          throw new Error('所选范围包含隐藏的行或列，请改选可见单元格。')
        selected.add(cellName({ row, column }))
      }
    }
  }
  if (!selected.size) throw new Error('请指定单元格或范围。')
  return [...selected]
}

function fields(path: string, source: ProjectData['files'][string]) {
  if (typeof source !== 'string') return []
  if (/\.json$/i.test(path)) {
    try {
      const values = JSON.parse(source.replace(/^\uFEFF/, ''))
      return Object.entries(values).flatMap(([key, v]) =>
        typeof v === 'string' || typeof v === 'number' ? [{ key, value: String(v) }] : [])
    } catch { return [] }
  }
  // Template contents stay inert. Only simple id-bearing text nodes have
  // a corresponding unique splice in the source linkage engine.
  const template = document.createElement('template')
  template.innerHTML = source
  const all = [...template.content.querySelectorAll('[id]')]
  const counts = new Map<string, number>()
  for (const el of all) counts.set(el.id, (counts.get(el.id) ?? 0) + 1)
  return all.flatMap(el => el.id && counts.get(el.id) === 1 && el.childNodes.length === 1 &&
    el.firstChild?.nodeType === Node.TEXT_NODE && !/^(script|style|iframe|noscript|noembed|xmp|plaintext)$/i.test(el.tagName)
    ? [{ key: el.id, value: el.textContent ?? '' }] : [])
}

function useProjection(inspect: Props['inspect'], project: ProjectData, path: string, word?: string) {
  const latest = useRef(inspect)
  latest.current = inspect
  const [state, set] = useState<{ project: ProjectData; path: string; word?: string; data?: GlxOfficeData; error?: string }>()
  useEffect(() => {
    if (!path) return
    let current = true
    const input = book(path) ? { path } : { path, links: word ? { path: word } : true }
    void latest.current(input).then(data => {
      if (current) set({ project, path, word, data })
    }, cause => { if (current) set({ project, path, word, error: message(cause) }) })
    return () => { current = false }
  }, [project, path, word])
  return state?.project === project && state.path === path && state.word === word ? state : undefined
}

function aliasInfo(item: Trial | PublicCells | undefined, path: string, sheet: string, cells: string[]) {
  if (!item || item.path !== path || item.sheet !== sheet) return {}
  const aliases = Object.fromEntries(Object.entries(item.aliases ?? {}).filter(([key]) => cells.includes(key)))
  return { ...(item.sheetAlias && { sheetAlias: item.sheetAlias }), ...(Object.keys(aliases).length && { aliases }) }
}

interface EditorProps extends Props {
  mode: Mode
  index: number
  pending: boolean
  run(task: () => Promise<string | void>, reset?: boolean): void
}

function Editor({ mode, project, index, inspect, edit, onEdit, onBindings, pending, run }: EditorProps) {
  const initialProject = useRef(project)
  const changed = initialProject.current !== project
  const { bindings, files } = project
  const link = mode === 'links' ? bindings.links[index] : undefined
  const open = mode === 'publicCells' ? bindings.publicCells?.[index] : undefined
  const trial = mode === 'trials' ? bindings.trials?.[index] : undefined
  const all = Object.keys(files)
  const canUseWord = mode === 'links' && (link ? /\.pptx$/i.test(link.to.path) : all.some(p => /\.pptx$/i.test(p)))
  const sources = all.filter(path => book(path) || canUseWord && /\.docx$/i.test(path))
  const [path, setPath] = useState(link?.from.path ?? open?.path ?? trial?.path ?? sources.find(book) ?? sources[0] ?? '')
  const word = /\.docx$/i.test(path)
  const targets = all.filter(p => word ? /\.pptx$/i.test(p) : /\.(?:docx|pptx|html?|json)$/i.test(p))
  const [destination, setDestination] = useState(link?.to.path ?? targets.find(office) ?? targets[0] ?? '')
  const to = mode === 'links' ? targets.includes(destination) ? destination : link ? '' : targets[0] ?? '' : ''
  const [tab, setTab] = useState(link?.from.sheet ?? open?.sheet ?? trial?.sheet ?? '')
  const [input, setInput] = useState(link?.from.field ?? open?.cells.join(', ') ?? trial?.input ?? '')
  const [outputs, setOutputs] = useState(trial?.outputs.join(', ') ?? '')
  const [min, setMin] = useState(String(trial?.minimum ?? 1)), [max, setMax] = useState(String(trial?.maximum ?? 10))
  const [sample, setSample] = useState(String(trial?.minimum ?? 1))
  const [wordKey, setWordKey] = useState(link && !book(link.from.path)
    ? wordTargetKey(link.from.wordTarget ?? { kind: 'field', id: link.from.field }) : '')
  const [fieldId, setField] = useState(link?.to.field ?? '')
  const [paragraphId, setParagraph] = useState('')
  const [selection, setSelection] = useState<{ start: number; text: string }>()
  const [table, setTable] = useState(0), [row, setRow] = useState(1), [column, setColumn] = useState(1)
  const [preview, setPreview] = useState<{ key: string; data: GlxOfficeData }>()
  const source = useProjection(inspect, project, book(path) ? path : '')
  const dest = useProjection(inspect, project, office(to) ? to : '', word ? path : '')
  const inspection = source?.data?.inspection
  const sheets = inspection?.format === 'xlsx' ? inspection.sheets.filter(s => !s.state) : []
  const sheet = tab ? sheets.find(s => s.name === tab) : sheets[0]
  const links = dest?.data?.links
  const words = links && 'word' in links ? links.word : []
  const chosen = words.find(item => wordTargetKey(item.target) === wordKey) ?? words[0]
  const paragraphs = links?.paragraphs.filter(p => p.text.trim()) ?? []
  const p = paragraphs.find(p => p.id === paragraphId) ?? paragraphs[0]
  const selected = selection ?? { start: 0, text: p?.text ?? '' }
  const range = mode === 'links' && !word && !link && office(to) && input.includes(':')
  const tableInfo = links?.tables[table]
  const tableTarget = tableInfo && { ...tableInfo.target, row: row - 1, column: column - 1 }
  const candidates = useMemo(() => fields(to, files[to]), [to, files])
  const field = fieldId ? candidates.find(f => f.key === fieldId) : candidates[0]
  const address = normalize(input)
  const cells = useMemo(() => sheet?.cells.flatMap(entry => {
    const value = displayCell(sheet, entry)
    return value ? [{ cell: entry.cell, value }] : []
  }) ?? [], [sheet])
  const cell = cells.find(c => c.cell === address)
  const key = JSON.stringify([source?.data?.revision, dest?.data?.revision, path, sheet?.name, input, to,
    table, row, column, outputs, min, max, sample])
  const tested = preview?.key === key ? preview.data : undefined
  const area = tested?.links && 'range' in tested.links ? tested.links.range : undefined
  const currentField = link && links?.fields.find(f => f.id === link.to.field)
  const oldValue = office(to) ? link ? currentField?.value : selected.text : field?.value
  const newValue = word ? chosen?.value : cell?.value

  async function writeOffice(action: object) {
    const data = dest?.data
    if (!data || data.binding.path !== to) throw new Error('请先读取目标原件。')
    const result = await edit({ path: to, expectedVersion: data.binding.fileVersion,
      content: { format: links?.format, field: action } }, data.revision)
    return result.notices?.length ? '已应用。' + result.notices.join('、') : undefined
  }
  function calculate() {
    if (!sheet) throw new Error('请选择工作表。')
    const original = sheet.cells.find(c => c.cell === address)
    if (!cell || !original || original.formula !== undefined || typeof original.value !== 'number')
      throw new Error('请选择一个可见的数字输入格，公式格只能作为结果。')
    if (!min || !max || !Number.isSafeInteger(+min) || !Number.isSafeInteger(+max) || +min > +max)
      throw new Error('请输入有效的整数上下限。')
    if (bindings.trials?.some(t => t.path === path && t.sheet === sheet.name && t.id !== trial?.id))
      throw new Error('此工作表已有试算，请直接修改原配置。')
    const read = addresses(sheet, outputs)
    return { id: trial?.id ?? nanoid(), path, sheet: sheet.name, input: address, outputs: read,
      minimum: +min, maximum: +max, ...aliasInfo(trial, path, sheet.name, [address, ...read]) }
  }
  async function test() {
    if (!sheet) throw new Error('请选择工作表。')
    if (range) {
      if (!tableTarget) throw new Error('请选择目标表格。')
      const data = await inspect({ path: to, links: { path, sheet: sheet.name, range: address, mode: 'live', target: tableTarget } })
      if (data.revision !== dest?.data?.revision) throw new Error('工程已改变，请重新选择区域。')
      setPreview({ key, data })
    } else {
      const config = calculate()
      if (!sample || !Number.isSafeInteger(+sample) || +sample < +min || +sample > +max)
        throw new Error('试算值须为区间内的整数。')
      const data = await inspect({ path, trial: { sheet: sheet.name, inputs: { [address]: +sample }, read: config.outputs } })
      if (!data.trial?.read.length) throw new Error(data.trial?.diagnostics[0]?.message ?? '试算未完成，请核对输入与结果格。')
      setPreview({ key, data })
    }
  }
  async function save() {
    if (mode === 'publicCells') {
      if (!sheet) throw new Error('请选择工作表。')
      const cells = addresses(sheet, input)
      const publicCells = [...bindings.publicCells ?? []]
      publicCells[open ? index : publicCells.length] = { path, sheet: sheet.name, cells, ...aliasInfo(open, path, sheet.name, cells) }
      return onBindings({ ...bindings, publicCells })
    }
    if (mode === 'trials') {
      const trials = [...bindings.trials ?? []]
      trials[trial ? index : trials.length] = calculate()
      return onBindings({ ...bindings, trials })
    }
    if (!to) throw new Error('请先添加接收读数的 Word、PPT 或网页原件。')
    if (range) {
      if (!area) throw new Error('请先预览关联区域。')
      return writeOffice({ action: 'bindRange', source: area.source, target: area.target, version: area.version })
    }
    if (word ? !chosen : !sheet || !position(address)) throw new Error('请选择来源文字或单元格。')
    if (office(to)) {
      const origin = word ? { kind: 'docx', path, target: chosen.target, mode: 'live' }
        : { path, sheet: sheet!.name, cell: address, mode: 'live' }
      const sourceVersion = word && links && 'sourceVersion' in links ? links.sourceVersion : source?.data?.binding.fileVersion
      if (!link && (!p || !selected.text)) throw new Error('请选择目标段落中的文字。')
      return writeOffice({ ...(link ? { action: 'relink', id: link.to.field }
        : { action: 'bind', paragraphId: p.id, ...selected }), source: origin, sourceVersion })
    }
    const before = files[to]
    if (!field || !sheet || typeof before !== 'string') throw new Error('请先选择有文字或数字的目标字段。')
    if (bindings.links.some(b => b.id !== link?.id && b.to.path === to && b.to.field === field.key))
      throw new Error('此字段已有关联，请从列表中修改。')
    const target = textTarget(to, field.key, before)
    const value = typeof target.current === 'number' ? sheet.cells.find(c => c.cell === address)?.value
      : readCell([sheet], { sheet: sheet.name, cell: address })
    if (!cell || typeof value !== 'string' && typeof value !== 'number' || typeof target.current === 'number' && typeof value !== 'number')
      throw new Error('请选择可见且类型匹配的单元格。')
    const from = { path, field: address, sheet: sheet.name }
    const binding = { id: link?.id ?? nanoid(), from, to: { path: to, field: field.key } }
    if (value === target.current) return onEdit([link ? { op: 'binding.update', bindingId: link.id, patch: { from } }
      : { op: 'binding.link', binding }])
    const next = [...bindings.links]
    next[link ? index : next.length] = binding
    const after = before.slice(0, target.start) + target.encode(value) + before.slice(target.end)
    return onBindings({ ...bindings, links: next }, { path: to, before, after })
  }
  async function remove() {
    if (link) return office(link.to.path) ? writeOffice({ action: 'unlink', id: link.to.field })
      : onEdit([{ op: 'binding.unlink', bindingId: link.id }])
    return onBindings({ ...bindings, [mode]: bindings[mode]?.filter((_, i) => i !== index) })
  }

  const error = source?.error ?? dest?.error
  const loading = book(path) && !source || office(to) && !dest
  const apply = index >= 0 ? '保存修改' : mode === 'links' ? '建立联动' : mode === 'trials' ? '保存试算' : '开放所选格'
  if (changed && !pending) return <form><p role="alert">工程已更新，请在左侧重新选择要编辑的联动。</p></form>
  return <form onSubmit={event => { event.preventDefault(); if (!changed) run(save, true) }}>
    <fieldset disabled={pending}>
      {!sources.length ? <p>请先向工程添加 Excel 工作簿，或添加可互相联动的 Word 与 PPT 原件。</p> : <>
        <div className="glx-bind-row">
          <label>来源原件<select aria-label="来源原件" value={path} onChange={e => {
            setPath(e.target.value); setTab(''); setInput(''); setWordKey(''); setSelection(undefined); setParagraph('')
          }}>{sources.map(s => <option key={s}>{s}</option>)}</select></label>
          {!word && <label>工作表<select aria-label="工作表" value={sheet?.name ?? ''} onChange={e => { setTab(e.target.value); setInput('') }}>
            {!sheet && <option value="">请选择可见工作表</option>}
            {sheets.map(s => <option key={s.name}>{s.name}</option>)}</select></label>}
        </div>
        {!word && <>
          <label>{mode === 'trials' ? '数字输入格' : mode === 'publicCells' ? '公开范围' : '来源单元格或区域'}
            <input value={input} placeholder={mode === 'trials' ? 'A1' : mode === 'publicCells' ? 'A1:C1, D4' : 'A1 或 A1:C3'}
              onChange={e => setInput(e.target.value)} />
          </label>
          {cells.length > 0 && <div className="glx-bind-values" aria-label="可选单元格">
            {cells.slice(0, 24).map(c => <button key={c.cell} type="button" title={c.value} aria-pressed={address === c.cell}
              onClick={e => setInput(e.shiftKey && position(address) && mode !== 'trials' ? address + ':' + c.cell : c.cell)}>
              <b>{c.cell}</b>{c.value}</button>)}
          </div>}
          {cells.length > 24 && <small>显示前 24 个读数，可直接输入其他地址。</small>}
        </>}
        {mode === 'links' && <>
          <label>目标原件<select aria-label="目标原件" value={to} disabled={!!link} onChange={e => {
            setDestination(e.target.value); setParagraph(''); setField(''); setSelection(undefined); setTable(0)
          }}>{targets.map(s => <option key={s}>{s}</option>)}</select></label>
          {word && <label>来源文字<select aria-label="来源文字" value={chosen && wordTargetKey(chosen.target)} onChange={e => setWordKey(e.target.value)}>
            {words.map(item => <option key={wordTargetKey(item.target)} value={wordTargetKey(item.target)}>{item.label} · {item.value}</option>)}
          </select>{!loading && !chosen && <small>未找到可定位的段落，请先在 Word 中设置主标题或关联 Excel 字段。</small>}</label>}
          {range ? <>
            <label>目标表格<select aria-label="目标表格" value={table} onChange={e => setTable(+e.target.value)}>
              {links?.tables.map((t, i) => <option key={i} value={i}>{t.slide === undefined ? '' : '第 ' + (t.slide + 1) + ' 页 · '}
                表 {i + 1} · {t.rows} 行 × {t.columns} 列</option>)}
            </select></label>
            {!tableInfo && !loading ? <p>该原件没有可用表格，单个读数可直接关联到段落。</p> : <div className="glx-bind-row">
              <label>起始行<input type="number" min={1} max={tableInfo?.rows} value={row} onChange={e => setRow(+e.target.value)} /></label>
              <label>起始列<input type="number" min={1} max={tableInfo?.columns} value={column} onChange={e => setColumn(+e.target.value)} /></label>
              <button type="button" className="secondary-button" disabled={loading || !tableInfo || !sheet} onClick={() => run(test)}>预览区域</button>
            </div>}
            {area?.cells && <div className="glx-bind-preview">{area.cells.map(item => <p key={item.cell}>
              <b>{item.cell}</b> {item.reason || item.before + ' → ' + item.value}</p>)}</div>}
          </> : office(to) ? link ? <p className="glx-bind-preview">当前字段　{currentField?.value || '未找到原字段'}</p>
            : <>
              <label>目标段落<select aria-label="目标段落" value={p?.id ?? ''} onChange={e => { setParagraph(e.target.value); setSelection(undefined) }}>
                {paragraphs.map(item => <option key={item.id} value={item.id}>{item.slide === undefined
                  ? '第 ' + (item.paragraph + 1) + ' 段' : '第 ' + (item.slide + 1) + ' 页'} · {item.text}</option>)}
              </select></label>
              {p && <label>在原文中选取要替换的部分，默认整段
                <textarea readOnly rows={2} value={p.text} onSelect={e => {
                  const { selectionStart: start, selectionEnd: end } = e.currentTarget
                  if (end > start) setSelection({ start, text: p.text.slice(start, end) })
                }} /></label>}
            </> : <label>目标字段<select aria-label="目标字段" value={field?.key ?? ''} disabled={!!link} onChange={e => setField(e.target.value)}>
              {candidates.map(f => <option key={f.key} value={f.key}>{f.key} · {f.value}</option>)}
            </select>{!field && <small>选择含独立文本和唯一 id 的网页元素或数据文件中的顶层文本、数字。</small>}</label>}
        </>}
        {mode === 'publicCells' && <p>读者页只获得你指定的单元格结果。用逗号分隔多个区域，按住 Shift 点选第二格可选连续范围。</p>}
        {mode === 'trials' && <>
          <label>结果单元格<input value={outputs} placeholder="B1:C1, D3" onChange={e => setOutputs(e.target.value)} /></label>
          <div className="glx-bind-row">
            <label>最小整数<input type="number" value={min} onChange={e => setMin(e.target.value)} /></label>
            <label>最大整数<input type="number" value={max} onChange={e => setMax(e.target.value)} /></label>
          </div>
          <p>导出时将按整数逐个计算并公开所选结果。试算不会改写原表。</p>
          <div className="glx-bind-row">
            <label>试算值<input type="number" value={sample} onChange={e => setSample(e.target.value)} /></label>
            <button type="button" className="secondary-button" disabled={loading || !sheet} onClick={() => run(test)}>试算一次</button>
          </div>
          {tested?.trial && <div className="glx-bind-preview">{tested.trial.read.map(c =>
            <p key={c.cell}><b>{c.cell}</b> {String(c.before ?? '空')} → {String(c.after ?? '未计算')}</p>)}</div>}
        </>}
        {loading && <p>正在读取原件…</p>}
        {error && <p role="alert">{error}</p>}
      </>}
    </fieldset>
    <footer>
      {index >= 0 && <button type="button" className="secondary-button" disabled={pending || !!link && office(to) && !dest?.data}
        onClick={() => run(remove, true)}><Trash2 size={14} />{link ? '断开并保留文字' : '移除配置'}</button>}
      {mode === 'links' && !range && newValue && <div className="glx-bind-preview" title={oldValue + ' → ' + newValue}>
        <span>{oldValue}</span><ArrowRight size={15} /><strong>{newValue}</strong>
      </div>}
      <button type="submit" className="primary-button" disabled={pending || !sources.length || loading || !!error ||
        !word && !sheet || mode === 'links' && (!to || range && !area || !range && !newValue || !office(to) && !field)}>{apply}</button>
    </footer>
  </form>
}

export function GlxBindingsDialog(props: Props) {
  const { project, onClose } = props
  const [mode, setMode] = useState<Mode>('links')
  const [index, setIndex] = useState(-1)
  const [sequence, setSequence] = useState(0)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  function choose(next: Mode, i = -1) {
    setMode(next); setIndex(i); setError(''); setStatus(''); setSequence(v => v + 1)
  }
  async function run(task: () => Promise<string | void>, reset = false) {
    if (inFlight.current) return
    inFlight.current = true; setPending(true); setError(''); setStatus('')
    try {
      const notice = await task()
      if (reset) { choose(mode); setStatus(notice || '已更新工程，可撤销。') }
    } catch (cause) { setError(message(cause)) }
    finally { inFlight.current = false; setPending(false) }
  }
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !pending) onClose()
    if (e.key !== 'Tab') return
    const controls = e.currentTarget.querySelectorAll<HTMLElement>('input:enabled,button:enabled,textarea:enabled,select:enabled')
    const first = controls[0], last = controls[controls.length - 1]
    if (e.target === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
  }
  const records = project.bindings[mode] ?? []
  const add = tabs.find(t => t.key === mode)!.add
  return createPortal(<div className="modal-backdrop" role="presentation">
    <section className="modal glx-bind" role="dialog" aria-modal="true" aria-label="原件联动" aria-busy={pending} onKeyDown={keyboard}>
      <header><h2 className="modal__title">原件联动</h2>
        <button className="icon-button" disabled={pending} aria-label="关闭原件联动" onClick={onClose}><X size={17} /></button>
      </header>
      <nav>{tabs.map(({ key, title, icon: Icon }) => <button key={key} autoFocus={key === 'links'} disabled={pending}
        aria-pressed={key === mode} onClick={() => choose(key)}><Icon size={15} />{title}</button>)}</nav>
      <div className="glx-bind-body">
        <aside><button aria-pressed={index < 0} disabled={pending} onClick={() => choose(mode)}><Plus size={15} />{add}</button>
          {records.map((record, i) => {
            const [a, b] = describe(record)
            return <button key={i} disabled={pending} aria-pressed={i === index} onClick={() => choose(mode, i)}>
              <span>{a}</span><small>{b}</small></button>
          })}
          {!records.length && <small>暂无已保存的配置</small>}
        </aside>
        <Editor key={sequence} {...props} mode={mode} index={index} pending={pending} run={run} />
      </div>
      {error ? <p role="alert">{error}</p> : status && <p role="status">{status}</p>}
    </section>
  </div>, document.body)
}
