import { useEffect, useMemo, useState } from 'react'
import { thumbnail } from '../../core/v2/guolingProject'
import { analyzeProgramRoutes, applyProgramRouteEdit, type ProgramRoutes } from '../../shared/html/programRoutes'
import { bindListItem, pickListItem } from '../../shared/html/v2/listItemBinding'
import type { EditorHit } from './glxSourceEditing'
import { stepThumbnail, type Thumbnail } from './glxRepresentative'
import './glxRecordActions.css'

type List = NonNullable<EditorHit['list']>
type Props = {
  source: string; program?: ProgramRoutes; page: number; managed?: boolean; html: boolean; hit?: EditorHit; blocked: boolean
  reading?: { label: string; open(): void }
  thumbnail?: Thumbnail; onThumbnail?(value: Thumbnail | null): Promise<void>
  commit(source: string): Promise<boolean>; onStep(index: number): void
  locate(range?: { from: number; to: number }): void; issue(message: string): void
}
type Choice = { key: string; value: string | number | boolean }

export function GlxRecordActions({ source, program, page, managed, html, hit, blocked, reading, thumbnail: chosen, onThumbnail,
  commit, onStep, locate, issue }: Props) {
  const [prompt, setPrompt] = useState<{ list: List; key: string }>()
  const [compare, setCompare] = useState('')
  // A commit releases the old hit. The copied key, unlike a DOM position,
  // can be rebound against the just-accepted source for immediate comparison.
  const [accepted, retain] = useState<{ source: string; list: List }>()
  useEffect(() => {
    retain(current => !hit && current?.source === source ? current : undefined)
  }, [hit, source])
  const list = hit ? hit.list : accepted?.source === source ? accepted.list : undefined
  const copyKey = list && prompt?.list === list ? prompt.key : undefined
  const row = useMemo(() => list && pickListItem(source, list), [source, list])
  const step = list ? undefined : program?.pages[page]
  const kind = html ? 'html' : 'module'
  const target = useMemo(() => {
    if (!html || !onThumbnail) return
    if (!list) return program && stepThumbnail(source, program, page)
    const { key: id, ...fields } = list
    if (row?.fields.has('text')) return thumbnail.safeParse({ ...fields, kind: 'record', id }).data
  }, [html, list, row, program, source, page, onThumbnail])
  const peer = useMemo(() => list && compare && list.key !== compare ? pickListItem(source, { ...list, key: compare }) : undefined,
    [source, list, compare])
  if (!step && !list) return null
  const selected = list?.key ?? (step && step.id)
  const others = (row ? row.keys.map(id => ({ id, title: id })) : !list && program ? program.pages : [])
    .filter(other => other.id !== selected)
  const reference = others.some(item => item.id === compare) ? compare : ''
  const current = JSON.stringify(chosen) === JSON.stringify(target)
  const values = (item: typeof row) => item ? Array.from(item.fields, ([key, field]) => ({ key, value: field.value })) : []
  const fields: Choice[] = row ? values(row) : step ? step.fields : []
  const baseline: Choice[] = reference ? list ? values(peer) : program?.pages.find(p => p.id === reference)?.fields ?? [] : []
  const comparable = fields.flatMap(field => {
    const original = baseline.find(x => x.key === field.key && typeof x.value === typeof field.value)
    return original ? [{ original, field }] : []
  })
  const differences = comparable.filter(({ original, field }) => original.value !== field.value)
  const invalid = () => issue('该项已改变或不能直接修改。请重新点选或查看源码。')
  async function apply(next: string | undefined, record?: List) {
    if (!next) return invalid()
    if (!await commit(next)) return
    if (record) retain({ source: next, list: record })
    setPrompt(undefined)
    return true
  }
  async function duplicate() {
    if (list && row?.duplicate) {
      if (copyKey === undefined) return setPrompt({ list, key: '' })
      const next = row.duplicate(copyKey)
      if (!next) return issue(row.numeric ? '请输入未使用的非负整数键。' : '请输入不重复的记录键，避免空格和标记字符。')
      if (await apply(next, { ...list, key: copyKey })) setCompare(list.key)
    } else if (step?.copyId) {
      const next = applyProgramRouteEdit(source, { kind: 'duplicate', id: step.id }, kind)
      if (await apply(next)) { setCompare(step.id); onStep(page + 1) }
    }
  }
  function restore(field: Choice, original: Choice) {
    if (list && row) {
      const change = { from: String(field.value), to: String(original.value) }
      const edit = field.key === 'text' ? { text: change } : { style: { [field.key.slice(6)]: change } }
      const doc = { id: list.host, kind: 'html' as const, version: source, source }
      const binding = bindListItem(doc, row.selection, edit)
      if (binding.status !== 'bound') return issue(binding.reason)
      const updated = binding.apply(doc)
      if (updated.status === 'rejected') return issue(updated.reason)
      void apply(updated.source, list)
    } else if (step) void apply(applyProgramRouteEdit(source,
      { kind: 'field', id: step.id, key: field.key, value: original.value }, kind))
  }
  function locateSource() {
    if (row) return locate({ from: row.span.start, to: row.span.end })
    const plan = step && analyzeProgramRoutes(source, kind)
    const node = plan && plan.pages[page]?.node
    if (plan && node) {
      const { offset } = plan.ast.script(node)
      return locate({ from: offset + node.start, to: offset + node.end })
    }
    const pos = step && /^@\d+$/.test(step.id) && Number(step.id.slice(1))
    locate(typeof pos === 'number' ? { from: pos, to: pos + 1 } : undefined)
  }
  const canCopy = row?.duplicate || !managed && step && step.copyId && !program?.structureIssue && !program?.orderIssue
  return <div className="glx-record-actions">
    <div className="glx-source-fields">
      {list && <strong>记录 {list.key}</strong>}
      {list && reading && <button disabled={blocked} onClick={reading.open}>查看原格 · {reading.label}</button>}
      {canCopy && <button disabled={blocked} onClick={() => void duplicate()}>{list ? copyKey === undefined ? '复制记录' : '确认复制' : '复制内页'}</button>}
      <button disabled={blocked} onClick={locateSource}>定位源码</button>
      {target && onThumbnail && <button disabled={blocked} onClick={() => void onThumbnail(current ? null : target)
        .catch(error => issue(String(error)))}>{current ? '恢复默认缩略图' : target.kind === 'element' ? '用作缩略图' : '用提要作缩略图'}</button>}
    </div>
    {list && row && copyKey !== undefined && <div className="glx-source-fields">
      <input aria-label="新记录键" autoFocus value={copyKey} placeholder={row.numeric ? '新记录键 · 非负整数' : '新记录键 · 不可重复'}
        disabled={blocked} onChange={event => setPrompt({ list, key: event.target.value })}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void duplicate() }} />
      <button onClick={() => setPrompt(undefined)}>取消</button>
    </div>}
    {!!others.length && !!fields.length && <select aria-label="选择对照项" value={reference}
      onChange={event => setCompare(event.target.value)}>
      <option value="">与其他{list ? '记录' : '内页'}对照…</option>
      {others.map(other => <option key={other.id} value={other.id}>{other.title}{other.title !== other.id && ' · ' + other.id}</option>)}
    </select>}
    {reference && !!fields.length && (!differences.length
      ? <small>{comparable.length ? '可对照的字段没有差异' : '没有可直接对照的字段'}</small>
      : differences.map(({ field, original }) => <div key={field.key} className="glx-record-diff">
        <div><b>{field.key === 'text' ? '文字' : field.key.replace(/^style\./, '')}</b>
          <div>当前　{String(field.value)}</div><div>对照　{String(original.value)}</div></div>
        <button disabled={blocked} onClick={() => restore(field, original)}>按对照恢复</button>
      </div>))}
  </div>
}
