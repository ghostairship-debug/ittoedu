import './studio.css'
import { useEffect, useState } from 'react'
import { BookmarkPlus, Copy, Pencil, Star, Trash2, X } from 'lucide-react'
import { isStudioFile, studioLabels, type StudioPlan } from '../../../shared/workbench/studioPlan'
import { insertLibraryItem, libraryDraft } from '../../../shared/workbench/workflowComposition'
import type { WorkflowLibraryDraft as Draft, WorkflowLibraryItem as Item } from '../../../shared/workbench/workflowLibrary'
import { DismissibleError } from '../../ui/DismissibleError'

function editable({ id, revision, updatedAt, builtin, ...draft }: Item): Draft { return draft }

/** Only this user-opened dialog loads the library. The assistant never receives this list. */
export function WorkflowShelf({ workspaceId, plan, selection, save, close, onNew, onInsert, onUse, onDesign }: {
  workspaceId: string; plan: StudioPlan; selection: string[]; save: boolean
  close(): void; onNew(plan: StudioPlan): void; onInsert?(plan: StudioPlan): void
  onUse?(item: Item): void; onDesign?(): void
}) {
  const api = window.desktopAPI?.workflowLibrary
  const [items, setItems] = useState<Item[]>()
  const [filter, setFilter] = useState('全部')
  const [query, search] = useState('')
  const [item, setItem] = useState<Item>()
  const [draft, setDraft] = useState<Draft | undefined>(() => save
    ? libraryDraft(plan, selection.length ? selection : undefined) : undefined)
  const [aliases, setAliases] = useState('')
  const [bindings, bind] = useState<Record<string, string>>({})
  const [brief, setBrief] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : '操作未完成，请重新打开流程库。')
  useEffect(() => {
    let active = true
    api?.list(workspaceId).then(value => { if (active) setItems(value) }, e => { if (active) fail(e) })
    return () => { active = false }
  }, [api, workspaceId])
  if (!api) return <><p>当前环境未连接工作空间流程库。</p><div><button onClick={close}>关闭</button></div></>
  const open = (next?: Item) => {
    setItem(next); setRemoving(false); setError(''); setDraft(undefined)
    setAliases('')
    if (item?.id !== next?.id) { setBrief(''); bind({}) }
  }
  const act = async (work: () => void | Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const update = (value: Draft, previous?: Item) => act(async () => {
    const next = await api.save(workspaceId, value, previous)
    setItems(all => [next, ...(all ?? []).filter(row => row.id !== next.id)])
    open(next)
  })
  const matching = !draft && !item ? items?.filter(row =>
    filter === '全部' || (filter === '收藏' ? row.favorite : filter === '内置' ? row.builtin : !row.builtin))
    .filter(row => [row.plan.name, row.summary ?? '', ...row.aliases, ...row.plan.nodes.map(n => n.label)]
    .some(s => s.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite)) : undefined
  const title = draft ? item ? '编辑可复用流程' : selection.length ? '保存选中片段' : '保存可复用流程' : '流程库'
  const details = draft?.plan
  const insert = (fresh: boolean) => act(() => {
    const result = insertLibraryItem(fresh ? null : plan, item!, bindings,
      item!.replaceBrief ? brief : [item!.plan.brief, brief].filter(Boolean).join('\n'))
    if (fresh) onNew(result)
    else onInsert?.(result)
  })
  return <article className="workflow-shelf">
    <header><h3>{title}</h3><button aria-label="关闭流程库" onClick={close}><X size={17}/></button></header>
    {draft && details ? <>
      <label>名称<input value={details.name} maxLength={120}
        onChange={e => setDraft({ ...draft, plan: { ...details, name: e.target.value } })}/></label>
      <label>别名或用途<input placeholder="用逗号分隔，可留空" value={aliases} onChange={e => setAliases(e.target.value)}/></label>
      <label><input type="checkbox" checked={draft.replaceBrief ?? false}
        onChange={e => setDraft({ ...draft, replaceBrief: e.target.checked })}/>使用时替换共同要求</label>
      <label>{draft.replaceBrief ? '示例要求' : '固定要求'}<textarea rows={2} maxLength={16000} value={details.brief}
        onChange={e => setDraft({ ...draft, plan: { ...details, brief: e.target.value } })}/></label>
      <small>各节点的任务文字固定。可在任务中写入「{'{{需求}}'}」代入本次要求。</small>
      <details><summary>查看或修改任务 · {details.nodes.length} 个节点</summary>
        {details.nodes.map(node => <label key={node.id}>{node.label} · {studioLabels[node.kind]}
          <textarea value={node.task} maxLength={16000} rows={2} onChange={e => setDraft({ ...draft, plan: { ...details,
            nodes: details.nodes.map(n => n === node ? { ...n, task: e.target.value } : n) } })}/>
          {node.context && <small>{node.context}</small>}</label>)}
        {details.nodes.map(node => <label key={'port:' + node.id}>
          <input type="checkbox" checked={draft.outputs.includes(node.id)} onChange={e => setDraft({ ...draft,
            outputs: e.target.checked ? [...draft.outputs, node.id] : draft.outputs.filter(id => id !== node.id) })}/>
          允许下游连接 · {node.label}</label>)}
      </details>
      {draft.inputs.map(input => {
        const sources = items?.flatMap(row => row.id === item?.id ? [] : row.plan.nodes
          .filter(n => n.kind === input.kind && row.outputs.includes(n.id))
          .map(n => ({ row, n, ref: { id: row.id, revision: row.revision, node: n.id } }))) ?? []
        const idx = sources.findIndex(({ ref }) => ref.id === input.source?.id && ref.revision === input.source.revision && ref.node === input.source.node)
        return <label key={input.id}>接收上游 · {input.label}
          <select value={input.source && idx < 0 ? 'old' : idx} onChange={e => setDraft({ ...draft,
            inputs: draft.inputs.map(p => p === input ? { ...p, source: sources[Number(e.target.value)]?.ref } : p) })}>
            {input.source && idx < 0 && <option value="old">原引用 · 第 {input.source.revision} 版（请核对）</option>}
            <option value={-1}>插入时手选，AI 只关联唯一同名来源</option>
            {sources.map(({ row, n }, i) => <option key={i} value={i}>{row.plan.name} · {n.label} · 第 {row.revision} 版</option>)}
          </select></label>
      })}
      {details.nodes.filter(n => isStudioFile(n.kind)).map(node => <label key={node.id}>
        <input type="checkbox" checked={!!node.deliver} onChange={e => setDraft({ ...draft,
          plan: { ...details,
            nodes: details.nodes.map(n => n === node ? { ...n, deliver: e.target.checked } : n) } })}/>
        交付 {node.label} · {studioLabels[node.kind]}</label>)}
      <label><input type="checkbox" checked={draft.enabled}
        onChange={e => setDraft({ ...draft, enabled: e.target.checked })}/>允许内置 AI 在此工作空间使用</label>
      <footer><button onClick={() => save && !item ? close() : open(item)}>取消</button>
        <button className="studio-run" disabled={busy || !items || !details.name.trim()} onClick={() => void update({
          ...draft, aliases: [...new Set(aliases.split(/[,，\n]/).map(t => t.trim()).filter(Boolean))],
        }, item)}><BookmarkPlus size={15}/>{item ? '保存修改' : '存入流程库'}</button></footer>
    </> : item ? <>
      <header><strong>{item.plan.name} · 第 {item.revision} 版</strong>
        <button aria-label="收藏" aria-pressed={item.favorite} disabled={busy}
          onClick={() => void update({ ...editable(item), favorite: !item.favorite }, item)}><Star size={16}/></button></header>
      {item.summary && <p>{item.summary}</p>}
      <small>输入 · {item.input ?? (item.inputs.map(p => p.label).join('、') || '本次要求')}<br/>
        输出 · {item.output ?? item.plan.nodes.filter(n => item.outputs.includes(n.id)).map(n => n.label).join('、')}
        {item.whenToUse && <><br/>适用 · {item.whenToUse}</>}
        {item.observation && <><br/>观察 · {item.observation}</>}</small>
      {item.aliases.length > 0 && <small>{item.aliases.join(' · ')}</small>}
      {!item.builtin && <label><input type="checkbox" checked={item.enabled} disabled={busy}
        onChange={() => void update({ ...editable(item), enabled: !item.enabled }, item)}/>允许内置 AI 在此工作空间使用</label>}
      {item.plan.brief && <p>{item.replaceBrief ? '示例' : '固定要求'} · {item.plan.brief}</p>}
      <details><summary>{item.plan.nodes.length} 个节点 · 查看依赖与交付</summary>
        {item.plan.nodes.map(n => <p key={n.id}><strong>{n.label}</strong> · {studioLabels[n.kind]}{n.deliver && ' · 交付文件'}
          {n.needs.length > 0 && ' ← ' + n.needs.map(id => item.plan.nodes.find(p => p.id === id)?.label).join('、')}
          <br/>{n.task}</p>)}
      </details>
      {!onUse && item.inputs.map(input => <label key={input.id}>接收上游 · {input.label}
        <select value={bindings[input.id] ?? ''} onChange={e => bind({ ...bindings, [input.id]: e.target.value })}>
          <option value="">选择当前画布的{studioLabels[input.kind]}节点</option>
          {plan.nodes.map((n, i) => n.kind === input.kind && <option key={n.id} value={n.id}>{i + 1} · {n.label}</option>)}
        </select></label>)}
      {(!onUse || item.plan.nodes.some(n => n.task.includes('{{需求}}'))) && <label>{onUse ? '画布预填要求' : '本次要求'}<textarea rows={3} maxLength={16000} value={brief} placeholder={item.replaceBrief ? '用本次要求替换示例' : '可追加要求'}
        onChange={e => setBrief(e.target.value)}/></label>}
      {removing ? <footer><span>从流程库移除？已插入的副本会保留。</span>
        <button onClick={() => setRemoving(false)}>取消</button>
        <button disabled={busy} onClick={() => void act(async () => {
          await api.remove(workspaceId, item); setItems(items?.filter(row => row.id !== item.id)); open()
        })}>确认移除</button></footer> : <footer>
        <button onClick={() => open()}>返回</button>
        <button title="编辑流程" disabled={busy} onClick={() => { setDraft(editable(item)); setAliases(item.aliases.join('，')) }}><Pencil size={15}/></button>
        <button title="复制到流程库" disabled={busy} onClick={() => void update({ ...editable(item), enabled: false, favorite: false, ...(item.builtin && { forkedFrom: item.id }),
          plan: { ...item.plan, name: item.plan.name.slice(0, 115) + ' 副本' } })}><Copy size={15}/></button>
        {!item.builtin && <button title="移出流程库" disabled={busy} onClick={() => setRemoving(true)}><Trash2 size={15}/></button>}
        {item.forkedFrom && <button onClick={() => open(items?.find(row => row.id === item.forkedFrom))}>恢复出厂版</button>}
        {!item.inputs.length && <button disabled={busy} onClick={() => void insert(true)}>{onUse ? '画布编辑' : '从此新建'}</button>}
        {onUse && !item.inputs.length && <button className="studio-run" onClick={() => onUse(item)}>本次选用</button>}
        {onUse && !!item.inputs.length && <button onClick={onDesign}>到画布连接上游</button>}
        {onInsert && <button className="studio-run" disabled={busy || item.inputs.some(p => !bindings[p.id])}
          onClick={() => void insert(false)}>插入画布</button>}</footer>}
    </> : <>
      <input autoFocus type="search" aria-label="查找流程" value={query} placeholder="搜索名称、用途或节点" onChange={e => search(e.target.value)}/>
      <div className="studio-row">{['全部', '内置', '我的', '收藏'].map(value =>
        <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}</div>
      <nav>{matching?.map(row => <button key={row.id} onClick={() => open(row)}>
        {row.favorite && <Star size={13}/>}<strong>{row.plan.name}</strong>
        <small>{row.builtin ? '内置' : row.inputs.length ? '片段' : '流程'} · {row.plan.nodes.length} 节点{row.enabled && ' · AI 可用'}</small></button>)}</nav>
      {!matching?.length && <p>{items ? query ? '没有匹配的流程。' : '还没有保存可复用的流程。' : '正在读取…'}</p>}
      <footer>{onDesign ? <button onClick={onDesign}>打开工作流画布</button> : <button disabled={!plan.nodes.length} onClick={() => setDraft(libraryDraft(plan, selection.length ? selection : undefined))}>
        <BookmarkPlus size={15}/>{selection.length ? '保存选中片段' : '保存当前流程'}</button>}</footer>
    </>}
    <DismissibleError message={error} onDismiss={() => setError('')}/>
  </article>
}
