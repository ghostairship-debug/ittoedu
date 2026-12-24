import { useMemo, useState } from 'react'
import type { HtmlSourceData } from '../../../shared/html/htmlSourceStructure'
import type { HtmlSourceEditCommand } from '../../../shared/html/sourceEditCommands'

type Field = { path: (string | number)[]; label: string; value: unknown }
function matchingFields(data: unknown, query: string) {
  const found: Field[] = [], term = query.trim().toLowerCase()
  const visit = (value: unknown, path: Field['path']) => {
    if (found.length > 100) return
    if (Array.isArray(value)) value.forEach((child, index) => visit(child, [...path, index]))
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, [...path, key])
    } else {
      const label = path.join(' › ') || '根值'
      if (!term || label.toLowerCase().includes(term) || String(value).toLowerCase().includes(term))
        found.push({ path, label, value })
    }
  }
  visit(data, [])
  return found
}

/** Large documents often embed complete pages or media in JSON. A field edit
 * should not put all unrelated payloads through a controlled text area. */
export function HtmlJsonDataEditor({ data, editable, apply, onIssue }: {
  data: HtmlSourceData; editable: boolean; apply(command: HtmlSourceEditCommand): Promise<void>
  onIssue(message: string | null): void
}) {
  const [whole, setWhole] = useState(data.address.to - data.address.from < 128 * 1024)
  const [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const [draft, setDraft] = useState<string>()
  const fields = useMemo(() => whole ? [] : matchingFields(data.value, query), [data, query, whole])
  const selected = fields[index]
  const original = useMemo(() => whole ? JSON.stringify(data.value, null, 2) : String(selected?.value ?? (selected ? 'null' : '')),
    [data, whole, selected])
  const dirty = draft !== undefined && draft !== original
  const submit = () => {
    const text = draft ?? original
    try {
      const value = typeof selected?.value === 'string' ? text : JSON.parse(text)
      void apply({ type: 'data', target: data.address, path: selected?.path ?? [], value })
    } catch { onIssue('JSON 格式不完整，请先修正。') }
  }
  return <fieldset disabled={!editable}>
    <legend>编辑 JSON 数据</legend>
    <div className="html-structure-editor__actions">
      <button type="button" disabled={dirty} aria-pressed={!whole} onClick={() => { setWhole(false); setDraft(undefined) }}>按字段</button>
      <button type="button" disabled={dirty} aria-pressed={whole} onClick={() => { setWhole(true); setDraft(undefined) }}>整段 JSON</button>
    </div>
    {!whole && <>
      <label>查找字段名或内容<input type="search" value={query} disabled={dirty}
        onChange={e => { setQuery(e.target.value); setIndex(0); setDraft(undefined) }} /></label>
      {fields.length ? <label>JSON 字段<select aria-label="JSON 字段" value={index} disabled={dirty}
        onChange={e => { setIndex(Number(e.target.value)); setDraft(undefined) }}>
        {fields.slice(0, 100).map((field, i) => <option key={i} value={i}>{field.label} · {String(field.value).slice(0, 60)}</option>)}
      </select></label> : <p>没有匹配的字段。</p>}
      {fields.length > 100 && <p>显示前 100 项，输入更具体的字段名或内容可缩小范围。</p>}
    </>}
    {(whole || selected) && <>
      <textarea aria-label={whole ? 'HTML 程序 JSON 数据' : 'JSON 字段值'} value={draft ?? original}
        spellCheck={false} wrap="off" onChange={event => setDraft(event.target.value)} />
      <div className="html-structure-editor__actions">
        <button type="button" onClick={submit}>应用数据</button>
        {dirty && <button type="button" onClick={() => { setDraft(undefined); onIssue(null) }}>取消修改</button>}
      </div>
    </>}
  </fieldset>
}
