import { useMemo, useRef, useState } from 'react'
import { csvCells, decodeSnapshot, keepCsvFields } from '../../../shared/html/csvCellSource'
import type { HtmlSourceData } from '../../../shared/html/htmlSourceStructure'
import type { HtmlSourceEditCommand } from '../../../shared/html/sourceEditCommands'

// Compare field values at their original coordinates. In particular a
// missing field is different from a present field containing an empty string.
function CompareCells({ rows, text, take, keep, toggle }: {
  rows: string[][]; text: string; take(row: number, column: number, value: string): void
  keep: ReadonlyMap<string, string>; toggle(key: string, value: string): void
}) {
  const [row, setRow] = useState(0), [column, setColumn] = useState(0)
  const result = useMemo(() => {
    try {
      const file = csvCells(text, false)
      const changed: { row: number; columns: number[] }[] = []
      for (let i = 0; i < Math.max(rows.length, file.length); i++) {
        const a = rows[i] ?? [], b = file[i] ?? [], columns: number[] = []
        for (let j = 0; j < Math.max(a.length, b.length); j++) if (a[j] !== b[j]) columns.push(j)
        if (columns.length) changed.push({ row: i, columns })
      }
      return { file, changed }
    } catch (e) { return { issue: e instanceof Error ? e.message : '文件无法按 CSV 对照。' } }
  }, [rows, text])
  if (!result.file) return <p>无法对照。{result.issue}</p>
  const { file, changed } = result, current = changed[row]
  if (!current) return <p>按位置对照，{rows.length} 行的单元格内容相同。</p>
  const i = current.row, j = current.columns[column]!
  const a = rows[i]?.[j], b = file[i]?.[j]
  const key = i + ',' + j
  const show = (value?: string) => value === undefined ? '（缺格）' : JSON.stringify(value)
  return <>
    <p>本页 {rows.length} 行，文件 {file.length} 行。按行列位置对照，含首行。若顺序有变，请先核对记录。</p>
    <label>差异行 · 共 {changed.length} 行<select aria-label="CSV 差异行" value={row}
      onChange={e => { setRow(Number(e.target.value)); setColumn(0) }}>
      {changed.map(({ row: index }, k) => <option key={index} value={k}>
        {index + 1} · {(rows[index]?.[0] ?? file[index]?.[0])?.slice(0, 42)}
      </option>)}
    </select></label>
    <label>差异列 · 共 {current.columns.length} 列<select aria-label="CSV 差异列" value={column}
      onChange={e => setColumn(Number(e.target.value))}>
      {current.columns.map((index, k) => <option key={index} value={k}>
        {index + 1} · {(rows[0]?.[index] ?? file[0]?.[index])?.slice(0, 42)}
      </option>)}
    </select></label>
    <pre>本页　{show(a)}{'\n'}文件　{show(b)}</pre>
    {a !== undefined && b !== undefined && <>
      {!keep.size && <button type="button" onClick={() => take(i, j, b)}>只采用文件这一格</button>}
      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={keep.has(key)}
          onChange={() => toggle(key, a)} />换表时保留本页这一格
      </label>
    </>}
  </>
}

// In a narrow inspector a record fits vertically. The first row is a visual
// column reference only, and remains editable even in headerless files.
export function HtmlCsvDataEditor({ data, editable, apply, onIssue }: {
  data: HtmlSourceData; editable: boolean; apply(command: HtmlSourceEditCommand): Promise<void>
  onIssue(message: string | null): void
}) {
  const [term, setTerm] = useState(''), [row, setRow] = useState(0)
  const [asTable, setAsTable] = useState<HtmlSourceData>()
  const plain = data.plain && asTable !== data
  const [column, setColumn] = useState(0)
  const [draft, setDraft] = useState<{ data: HtmlSourceData; value: string }>()
  const picker = useRef<HTMLInputElement>(null)
  const [replacement, setReplacement] = useState<{ data: HtmlSourceData; name: string; text: string; keep: Map<string, string> }>()
  const incoming = replacement?.data === data ? replacement : undefined
  const choose = async (file: File) => {
    try {
      const raw = await file.arrayBuffer()
      if (picker.current?.files?.[0] !== file) return
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
      setReplacement({ data, name: file.name, text, keep: new Map() })
      onIssue(null)
    } catch {
      if (picker.current?.files?.[0] === file) onIssue('未能读取此文件。请选用 UTF-8 编码的 CSV。')
    }
  }
  const result = useMemo(() => {
    if (plain) return {}
    try { return { rows: csvCells(String(data.value), !!data.csv?.escaped) } }
    catch (error) { return { issue: error instanceof Error ? error.message : '请在源码中检查 CSV 格式。' } }
  }, [data, plain])
  const matches = useMemo(() => {
    const query = term.toLowerCase()
    return result.rows?.flatMap((cells, i) => !query || cells.some(cell => cell.toLowerCase().includes(query)) ? [i] : []) ?? []
  }, [result, term])
  const index = matches.includes(row) ? row : matches[0]
  const cells = index === undefined ? [] : result.rows![index]!
  const selected = column < cells.length ? column : 0
  const original = cells[selected]
  const value = draft?.data === data ? draft.value : original
  const dirty = value !== original
  const cancel = () => { setDraft(undefined); onIssue(null) }
  if (plain) return <fieldset>
    <legend>内嵌纯文本</legend>
    <pre>{(data.csv?.escaped ? decodeSnapshot(String(data.value)) : String(data.value)).slice(0, 220)}</pre>
    <button type="button" onClick={() => setAsTable(data)}>按 CSV 查看</button>
  </fieldset>
  return <fieldset disabled={!editable}>
    <legend>编辑 CSV 数据</legend>
    <p>只改本页内嵌的表格。应用后将重新运行预览。</p>
    <input ref={picker} type="file" aria-label="选取替换 CSV" accept=".csv,text/csv" style={{ display: 'none' }}
      onChange={event => {
        const file = event.target.files?.[0]
        if (file) void choose(file)
      }} />
    {incoming ? <>
      <p>用「{incoming.name}」对照「{data.name}」。程序仍使用原有列名和顺序。</p>
      <details><summary>核对首行</summary>
        <pre>原表　{result.rows?.[0]?.join(',').slice(0, 220) || '—'}{'\n'}新表　{incoming.text.slice(0, 220).split(/[\r\n]/, 1)[0] || '—'}</pre>
      </details>
      {result.rows && <CompareCells rows={result.rows} text={incoming.text} keep={incoming.keep}
        toggle={(key, value) => {
          const keep = new Map(incoming.keep)
          if (!keep.delete(key)) keep.set(key, value)
          setReplacement({ ...incoming, keep })
        }}
        take={(i, j, value) => void apply({ type: 'data', target: data.address, path: [i, j], value })} />}
      <div className="html-structure-editor__actions">
        <button type="button" onClick={() => void apply({ type: 'data', target: data.address, path: [],
          value: keepCsvFields(incoming.text, incoming.keep) })}>
          {incoming.keep.size ? '替换表格，保留 ' + incoming.keep.size + ' 格' : '替换本页表格'}
        </button>
        <button type="button" onClick={() => { setReplacement(undefined); onIssue(null) }}>取消</button>
      </div>
    </> : <>
      <div className="html-structure-editor__actions">
        <button type="button" disabled={dirty} onClick={() => {
          if (picker.current) { picker.current.value = ''; picker.current.click() }
        }}>对照或替换 CSV…</button>
      </div>
      {!result.rows ? <p>{result.issue}</p> : <>
        <label>查找行<input type="search" value={term} disabled={dirty}
          onChange={e => { setTerm(e.target.value); setColumn(0); setRow(0); cancel() }} /></label>
        {index === undefined ? <p>没有匹配的行。</p> : <>
          <label>行 · 共 {matches.length} 条<select aria-label="CSV 行" value={index} disabled={dirty}
            onChange={e => { setRow(Number(e.target.value)); cancel() }}>
            {matches.map(i => <option key={i} value={i}>{i + 1} · {result.rows[i]!.slice(0, 4).join(' / ').slice(0, 72)}</option>)}
          </select></label>
          <label>列 · 对照首行<select aria-label="CSV 列" value={selected} disabled={dirty}
            onChange={e => { setColumn(Number(e.target.value)); cancel() }}>
            {cells.map((cell, i) => <option key={i} value={i}>{i + 1} · {result.rows![0]?.[i]?.slice(0, 40)}{index > 0 && ' · ' + cell.slice(0, 60)}</option>)}
          </select></label>
          <label>第 {index + 1} 行，第 {selected + 1} 列<textarea aria-label="CSV 单元格" value={value}
            spellCheck={false} onChange={e => setDraft({ data, value: e.target.value })} /></label>
          <div className="html-structure-editor__actions">
            <button type="button" disabled={!dirty}
              onClick={() => void apply({ type: 'data', target: data.address, path: [index, selected], value: value! })}>应用单元格</button>
            {dirty && <button type="button" onClick={cancel}>取消修改</button>}
          </div>
        </>}
      </>}
    </>}
  </fieldset>
}
