import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { ArrowDown, ArrowUp, Check, FileInput, Library, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { blankEntry, composeLibrary, decodeMaterial, libraryKey, libraryKinds, readLibrary, templateFields, updateLibrary, type StudioEntry } from './studioLibraryStore'
import './studioLibrary.css'
import { StudioObjectAi } from './StudioObjectAi'

type Props = { workspaceId: string; onInsert(text: string): void }
const message = (reason: unknown) => reason instanceof Error ? reason.message : '资料操作失败。'
const starters = [
  { title: '改写为目标读者的版本', text: '面向{{读者}}改写所附资料，保留数字、专名与因果关系。将篇幅控制在{{字数}}字以内，使用{{语气}}的语气。' },
  { title: '逐项核对事实', text: '逐项核对{{核对对象}}中的数字和结论。列出对应的资料原文和差异，单列缺少证据的项目。' },
  { title: '按品牌规范审稿', text: '依据所附术语表和品牌规范检查{{作品}}。给出原句、建议修改和对应依据，保留原文未涉及的内容。' },
]

export function StudioLibrary(props: Props) {
  // Replacing the workspace must also forget transient selection, previews and form data.
  return <WorkspaceLibrary key={props.workspaceId} {...props} />
}

// Use the whole library so filtering and reordering never change a duplicate's label.
function distinguishEntries(items: StudioEntry[]) {
  const groups = new Map<string, StudioEntry[]>()
  for (const item of items) {
    const group = groups.get(item.title)
    if (group) group.push(item)
    else groups.set(item.title, [item])
  }
  const labels = new Map<string, { name: string; offset: number }>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const first = group[0].text
    let common = first.length
    for (const { text } of group.slice(1)) {
      let i = 0
      while (i < common && text[i] === first[i]) i++
      common = i
    }
    const offset = group.every(item => item.text.length === common) ? 0 : common
    group.forEach((item, i) => labels.set(item.id, { name: item.title + '（同名 ' + (i + 1) + '）', offset }))
  }
  return labels
}

// The list shows just two lines. Bring the match or first differing passage into view.
function excerptAt(text: string, offset: number, length = 0) {
  const start = Math.max(0, offset - 8), end = start + 240
  const matchEnd = Math.min(offset + length, end)
  return <>{start > 0 && '…'}{text.slice(start, offset)}
    {length > 0 && <mark>{text.slice(offset, matchEnd)}</mark>}{text.slice(matchEnd, end)}</>
}

function WorkspaceLibrary({ workspaceId, onInsert }: Props) {
  const [items, setItems] = useState<StudioEntry[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [values, setValues] = useState(() => new Map<string, string>())
  const [editing, setEditing] = useState<{ before?: StudioEntry; draft: StudioEntry }>()
  const [deleting, setDeleting] = useState(false)
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const load = (event?: StorageEvent) => {
      if (event && event.key !== null && event.key !== libraryKey(workspaceId)) return
      try {
        setItems(readLibrary(workspaceId)); setError('')
        if (event) { setChosen([]); setValues(new Map()); setNotice('资料已在其他窗口更新，请重新选择。') }
      } catch (reason) { setItems([]); setChosen([]); setError(message(reason)) }
    }
    load()
    window.addEventListener('storage', load)
    return () => window.removeEventListener('storage', load)
  }, [workspaceId])
  const selected = useMemo(() => {
    const byId = new Map(items.map(item => [item.id, item]))
    return chosen.flatMap(id => byId.get(id) ?? [])
  }, [chosen, items])
  const { fields, fieldWarning } = useMemo(() => {
    try { return { fields: templateFields(selected), fieldWarning: '' } }
    catch (reason) { return { fields: [], fieldWarning: message(reason) } }
  }, [selected])
  useEffect(() => {
    setValues(current => {
      if (!current.size) return current
      // An oversized selection still owns its existing values. Only look up those keys.
      const active = new Set(fieldWarning ? templateFields(selected, new Set(current.keys())) : fields)
      const kept = new Map([...current].filter(([key]) => active.has(key)))
      return kept.size === current.size ? current : kept
    })
  }, [selected, fields, fieldWarning])
  const { text, warning } = useMemo(() => {
    if (fieldWarning) return { text: '', warning: fieldWarning }
    try { return { text: composeLibrary(selected, values), warning: '' } }
    catch (reason) { return { text: '', warning: message(reason) } }
  }, [selected, values, fieldWarning])
  const duplicates = useMemo(() => distinguishEntries(items), [items])
  const displayName = (item: StudioEntry) => duplicates.get(item.id)?.name ?? item.title
  const matching = useMemo(() => {
    const term = query.trim().toLowerCase()
    return items.flatMap(item => {
      if (filter !== 'all' && item.kind !== filter) return []
      const hit = term ? item.text.toLowerCase().indexOf(term) : -1
      if (term && hit < 0 && !item.title.toLowerCase().includes(term)) {
        const source = item.source ?? '', at = source.toLowerCase().indexOf(term)
        return at < 0 ? [] : [{ item, excerpt: <>来源 · {excerptAt(source, at, term.length)}</> }]
      }
      const excerpt = hit >= 0 ? excerptAt(item.text, hit, term.length) : excerptAt(item.text, duplicates.get(item.id)?.offset ?? 0)
      return [{ item, excerpt }]
    })
  }, [items, query, filter, duplicates])
  function edit(draft: StudioEntry, before?: StudioEntry) {
    setEditing({ draft, before }); setDeleting(false); setNotice(''); setError('')
  }
  function patch(value: Partial<StudioEntry>) {
    setEditing(current => current && { ...current, draft: { ...current.draft, ...value } })
    setDeleting(false)
  }
  async function importText(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('文件超过 5 MB，请粘贴需要复用的片段。')
      const content = decodeMaterial(new Uint8Array(await file.arrayBuffer()))
      edit({ ...blankEntry(), title: file.name, source: file.name, text: content })
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  async function save(remove = false) {
    if (busy || !editing) return
    setBusy(true); setError('')
    try {
      const { before, draft } = editing
      const result = await updateLibrary(workspaceId, before, remove ? null : draft)
      setItems(result); setEditing(undefined); setDeleting(false)
      if (remove) setChosen(ids => ids.filter(id => id !== draft.id))
      else { setFilter('all'); setQuery('') }
      setNotice(remove ? '已移除本机副本，源文件保持不变。' : '已保存至当前工作区的本机资料库。')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  function toggle(id: string) {
    setChosen(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
    setNotice('')
  }
  function move(index: number, by: number) {
    setChosen(ids => {
      const next = [...ids], [item] = next.splice(index, 1)
      next.splice(index + by, 0, item)
      return next
    })
  }
  function insert() {
    if (!selected.length || busy || editing || warning) return
    setError(''); setNotice('')
    try {
      onInsert(text)
      setNotice('已插入助手草稿，请检查后发送。')
    } catch (reason) { setError(message(reason)) }
  }
  const draft = editing?.draft
  return <section className="studio-library" aria-label="项目资料与指令库">
    <header>
      <h3><Library size={18}/>项目资料与指令库</h3>
      {!editing && <div className="lib-actions">
        <input hidden ref={picker} type="file" accept="text/*,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.srt,.vtt,.log" aria-label="选择文本文件" onChange={importText}/>
        <button type="button" disabled={busy || !workspaceId} onClick={() => picker.current?.click()}><FileInput size={15}/>导入文本</button>
        <button type="button" className="lib-primary" disabled={busy || !workspaceId} onClick={() => edit(blankEntry())}><Plus size={15}/>新建条目</button>
      </div>}
    </header>
    <p className="lib-note">条目保存在本机当前工作区。插入草稿可引用条目，使用 AI 修改时会发送当前标题和正文。</p>
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {notice && <p role="status">{notice}</p>}
    {draft ? <form className="lib-edit" onSubmit={event => { event.preventDefault(); if (!deleting) void save() }}>
      <div className="lib-actions lib-bar">
        <select aria-label="资料类别" disabled={busy} value={draft.kind} onChange={e => patch({ kind: e.target.value as StudioEntry['kind'] })}>
          {Object.entries(libraryKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <input required autoFocus aria-label="条目标题" placeholder="给条目起个名字" disabled={busy} value={draft.title} onChange={e => patch({ title: e.target.value })}/>
        <StudioObjectAi tool="library" scope={'library:' + workspaceId} label="资料条目" disabled={busy || deleting || !draft.text.trim()}
          items={[{ id: draft.id, label: libraryKinds[draft.kind], values: { title: draft.title, text: draft.text } }]}
          hint="修改本机条目草稿的标题或正文，保留原有模板占位符。"
          apply={([{ patch: changes }]) => {
            patch({ title: String(changes.title ?? draft.title), text: String(changes.text ?? draft.text) })
            setNotice('已应用到条目草稿。点击保存条目后生效。')
          }}/>
      </div>
      {draft.source && <p className="lib-note">来源为 {draft.source}。保存的是文本副本，不会修改源文件。</p>}
      {draft.kind === 'template' && <p className="lib-note">{'用 {{读者}} 等占位符添加参数，组合时填写。'}</p>}
      <textarea required disabled={busy} aria-label="条目内容" value={draft.text} onChange={e => patch({ text: e.target.value })} placeholder="输入或粘贴项目资料、术语、品牌规范或常用指令…" />
      <div className="lib-actions lib-bar lib-footer">
        {editing.before && <button type="button" className="lib-danger" disabled={busy} onClick={() => deleting ? void save(true) : setDeleting(true)}>
          <Trash2 size={15}/>{deleting ? '确认删除本机条目' : '删除'}
        </button>}
        <button type="button" className="lib-end" disabled={busy} onClick={() => { setEditing(undefined); setError('') }}>取消</button>
        <button type="submit" className="lib-primary" disabled={busy || deleting || !draft.title.trim() || !draft.text.trim()}><Check size={15}/>保存条目</button>
      </div>
    </form> : <div className="lib-body">
      <div className="lib-pool">
        <div className="lib-actions lib-bar">
          <label className="lib-search"><Search size={15}/><input type="search" aria-label="搜索项目资料" value={query} placeholder="搜索标题、正文或来源" onChange={e => setQuery(e.target.value)}/></label>
          <select aria-label="筛选类别" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">全部类别</option>
            {Object.entries(libraryKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <div className="lib-list">
          {matching.map(({ item, excerpt }) => <div className="lib-item" data-selected={chosen.includes(item.id)} key={item.id}>
            <label><input type="checkbox" checked={chosen.includes(item.id)} onChange={() => toggle(item.id)} aria-label={'选择 ' + displayName(item)}/>
              <span><strong>{displayName(item)}</strong><small>{libraryKinds[item.kind]} · {item.text.length.toLocaleString()} 字符</small><span className="lib-excerpt">{excerpt}</span></span>
            </label>
            <button type="button" className="lib-icon" disabled={busy} aria-label={'编辑 ' + displayName(item)} onClick={() => edit(item, item)}><Pencil size={15}/></button>
          </div>)}
          {!matching.length && <p className="lib-empty">{items.length ? '没有匹配的条目，试试其他关键词。' : '导入一个文本文件，或新建条目后粘贴常用内容。'}</p>}
        </div>
        <details open={!items.length}>
          <summary>从操作模板开始</summary>
          {starters.map(starter => <button type="button" key={starter.title} disabled={busy || !workspaceId} onClick={() => edit({ ...blankEntry(), kind: 'template', ...starter })}><Plus size={14}/>{starter.title}</button>)}
        </details>
      </div>
      <div className="lib-assembly">
        <div className="lib-actions lib-bar"><strong>组合预览 · {selected.length}</strong>
          {!!selected.length && <button type="button" className="lib-end" onClick={() => { setChosen([]); setValues(new Map()) }}>清空选择</button>}
        </div>
        {!!selected.length && <div className="lib-selection">
          {selected.map((item, i) => <div className="lib-actions" key={item.id}>
            <span>{i + 1}. {displayName(item)}</span>
            <button type="button" className="lib-icon" disabled={!i} aria-label={'上移 ' + displayName(item)} onClick={() => move(i, -1)}><ArrowUp size={14}/></button>
            <button type="button" className="lib-icon" disabled={i === selected.length - 1} aria-label={'下移 ' + displayName(item)} onClick={() => move(i, 1)}><ArrowDown size={14}/></button>
            <button type="button" className="lib-icon" aria-label={'移除 ' + displayName(item)} onClick={() => toggle(item.id)}><X size={14}/></button>
          </div>)}
          {fields.map(key => <label key={key}><span>{key}</span><input value={values.get(key) ?? ''} placeholder="留空保留占位符" onChange={e => setValues(new Map(values).set(key, e.target.value))}/></label>)}
        </div>}
        {warning ? <p role="alert">{warning}</p> : <textarea readOnly value={text} aria-label="即将插入的内容" placeholder="勾选左侧的资料和模板，按选择顺序组合。可调整顺序后一次插入。" />}
        <div className="lib-actions lib-bar lib-footer"><small>{text.length.toLocaleString()} 字符</small>
          <button type="button" className="lib-primary lib-end" disabled={!selected.length || busy || !!warning} onClick={insert}>插入助手草稿</button>
        </div>
      </div>
    </div>}
  </section>
}
