import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, CalendarClock, Clapperboard, PanelsTopLeft, Copy, Download, FilePlus2, GitFork, ListPlus, Play, Plus, Redo2, Trash2, Undo2, Upload, X } from 'lucide-react'
import { compileStudioPlan, isStudioSource, studioPlanSchema, studioInstruction, studioKinds, studioLabels, studioRequiresWrite, type StudioNode, type StudioPlan } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { arrange, collectionSchema, connect, makeNode, readBoard, removeNode, researchPlan, template, type Board, type StudioCollection } from './board'
import { kindIcon, StudioCanvas } from './StudioCanvas'
import './studio.css'

interface Props {
  workspaceId: string
  disabledReason?: string
  route: string
  draft: string
  workflow?: WorkflowState
  onClose(): void
  onRun(plan: StudioPlan): void
  schedule?: ReactNode
  library?: ReactNode
  design?: ReactNode
  storyboard?: ReactNode
  initialSection?: 'board' | 'design' | 'storyboard'
  readOnly?: boolean
  runningPlan?: StudioPlan
}
function restore(key: string) {
  try {
    const text = localStorage.getItem(key)
    if (text) {
      const data = collectionSchema.parse(JSON.parse(text))
      data.items.forEach(entry => { entry.board = readBoard(entry.board) })
      if (!data.items.some(item => item.id === data.active)) throw new Error('Missing board')
      return { data, blocked: false, text }
    }
  } catch {
    return { data: { active: 'local', items: [{ id: 'local', board: template('blank') }] }, blocked: true }
  }
  return { data: { active: 'example', items: [{ id: 'example', board: template('research') }] }, blocked: false }
}

export default function WorkflowStudio(props: Props) {
  const key = 'guoling.studio.v1:' + props.workspaceId
  const [initial] = useState(() => restore(key))
  const [data, setData] = useState<StudioCollection>(initial.data)
  const saved = useRef(initial.text ?? null)
  const [storageError, setStorageError] = useState('')
  const [section, setSection] = useState<'board' | 'schedule' | 'library' | 'design' | 'storyboard'>(props.initialSection ?? 'board')
  const board = data.items.find(entry => entry.id === data.active)!.board
  const { plan } = board
  const [id, setId] = useState(plan.nodes[0].id)
  const node = plan.nodes.find(n => n.id === id) ?? plan.nodes[0]
  const history = useRef<{ past: Board[]; future: Board[]; field?: string }>({ past: [], future: [] })
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [batch, setBatch] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [review, setReview] = useState(false)
  const [menu, setMenu] = useState(false)
  const [includeDraft, setIncludeDraft] = useState(false)
  const [viewportKey, resetView] = useState(0)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal?.()
    if (!element.open) element.open = true
    return () => element.close?.()
  }, [])
  useEffect(() => {
    if (initial.blocked || initial.text && initial.data === data) return
    try {
      if (localStorage.getItem(key) !== saved.current) {
        setStorageError('其他窗口已更新，请先导出本次改动')
        return
      }
      const value = JSON.stringify(data)
      if (saved.current !== value) localStorage.setItem(key, value)
      saved.current = value
      setStorageError('')
    } catch { setStorageError('本机保存失败，请导出备份') }
  }, [data, key, initial])
  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : '操作未完成')
  const put = (next: Board) => {
    setError('')
    setData(current => ({ ...current, items: current.items.map(item => item.id === current.active ? { ...item, board: next } : item) }))
  }
  const change = (next: Board, field?: string) => {
    const stack = history.current
    if (!field || field !== stack.field) stack.past = [...stack.past.slice(-59), board]
    stack.field = field; stack.future = []
    put(next)
  }
  const undo = (redo: boolean) => {
    const stack = history.current, value = (redo ? stack.future : stack.past).pop()
    if (value) { (redo ? stack.past : stack.future).push(board); stack.field = undefined; put(value) }
  }
  const switchTo = (active: string, items = data.items) => {
    const value = items.find(entry => entry.id === active)!
    setData({ active, items }); setId(value.board.plan.nodes[0].id)
    history.current = { past: [], future: [] }
    setError(''); setBatch(null); setDeleting(false); setMenu(false); setReview(false); setIncludeDraft(false)
  }
  const create = (board: Board) => {
    const id = crypto.randomUUID()
    switchTo(id, [...data.items, { id, board }])
  }
  const updateNode = (patch: Partial<StudioNode>, field?: string) => {
    const nodes = plan.nodes.map(n => n === node ? { ...n, ...patch } : n)
    try { arrange(nodes); change({ ...board, plan: { ...plan, nodes } }, field && node.id + field) }
    catch (e) { fail(e) }
  }
  const add = (kind: StudioNode['kind']) => {
    if (plan.nodes.length >= 100) { setError('一个流程最多容纳 100 个节点。'); return }
    const next = makeNode(kind)
    const nodes = [...plan.nodes, next]
    const positions = { ...board.positions }
    const origin = positions[node.id]
    let x = Math.min(60000, origin.x + 284), y = origin.y
    while (Object.values(positions).some(p => Math.abs(p.x - x) < 244 && Math.abs(p.y - y) < 148)) {
      y += 158
      if (y > 60000) { y = 30; x = 30 }
    }
    positions[next.id] = { x, y }
    change({ ...board, plan: { ...plan, nodes }, positions })
    setId(next.id); setMenu(false); resetView(v => v + 1)
  }
  const exportFile = async () => {
    try {
      await window.desktopAPI.exportBinary({ suggestedName: (plan.name || '工作流').replace(/[\\/:*?"<>|]/g, '_') + '.json',
        extension: 'json', bytes: new TextEncoder().encode(JSON.stringify(board, null, 2)) })
    } catch (e) { fail(e) }
  }
  const importFile = async (value: File) => {
    try {
      if (value.size > 8 * 1024 * 1024) throw new Error('工作流文件过大')
      create(readBoard(JSON.parse(await value.text())))
    } catch { setError('无法读取这个工作流，请检查 JSON 文件与节点连线。原画布未改变。') }
  }
  const modal = batch !== null || review || deleting
  const disabledReason = props.disabledReason ?? (props.readOnly && studioRequiresWrite(plan)
    ? '只读权限只支持检索节点。运行创作节点前，请在助手中选择合适的权限。' : undefined)
  const hasDraft = Boolean(props.draft.trim() && props.draft !== studioInstruction(plan))
  const finalPlan = includeDraft && hasDraft ? { ...plan, brief: [plan.brief, props.draft].filter(Boolean).join('\n') } : plan
  let matches = false
  try {
    const submitted = props.runningPlan
    // A checked conversation draft may have been appended to the common brief only for this run.
    const comparable = submitted && (!plan.brief || submitted.brief.startsWith(plan.brief + '\n'))
      && JSON.stringify(studioPlanSchema.parse({ ...submitted, brief: plan.brief })) === JSON.stringify(studioPlanSchema.parse(plan)) ? submitted : plan
    matches = !!props.workflow && JSON.stringify(compileStudioPlan(comparable)) === JSON.stringify(props.workflow.definition)
  } catch { /* Draft can be incomplete. */ }
  const state = matches ? props.workflow : undefined
  const confirm = () => {
    try {
      compileStudioPlan(finalPlan)
      if (review) props.onRun(finalPlan)
      else { setReview(true); setError('') }
    } catch (e) { fail(e) }
  }
  const stats = plan.nodes.reduce((m, n) => { m[n.kind] = (m[n.kind] ?? 0) + 1; return m }, {} as Record<string, number>)
  return createPortal(<dialog ref={dialog} className="studio" aria-label="工作流画布"
    onCancel={e => { e.preventDefault(); if (review) setReview(false); else if (batch !== null) setBatch(null); else if (deleting) setDeleting(false); else props.onClose() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      if (!modal && section === 'board' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault(); undo(event.shiftKey)
      }
    }}>
    <header className="studio-header" inert={modal}>
      <nav aria-label="创作工具">
        <button type="button" aria-pressed={section === 'board'} onClick={() => setSection('board')}><GitFork size={16}/>工作流画布</button>
        {props.design && <button type="button" aria-pressed={section === 'design'} onClick={() => setSection('design')}><PanelsTopLeft size={16}/>设计画布</button>}
        {props.storyboard && <button type="button" aria-pressed={section === 'storyboard'} onClick={() => setSection('storyboard')}><Clapperboard size={16}/>分镜剪辑</button>}
        {props.schedule && <button type="button" aria-pressed={section === 'schedule'} onClick={() => setSection('schedule')}><CalendarClock size={16}/>定时任务</button>}
        {props.library && <button type="button" aria-pressed={section === 'library'} onClick={() => setSection('library')}><BookOpen size={16}/>项目资料</button>}
      </nav>
      <button type="button" onClick={props.onClose} aria-label="关闭工作流画布"><X size={18}/></button>
    </header>
    {section !== 'board' ? <div className="studio-other"><Suspense fallback={<span role="status">正在加载创作工具…</span>}>{props[section]}</Suspense></div> :
    <div className="studio-editor" onBlur={() => { history.current.field = undefined }}>
      <div className="studio-toolbar" inert={modal}>
        <select aria-label="选择工作流" value={data.active} onChange={e => switchTo(e.target.value)}>
          {data.items.map((item, index) => <option key={item.id} value={item.id}>{index + 1} · {item.board.plan.name || '未命名'}</option>)}
        </select>
        <select value="" aria-label="从模板新建" onChange={e => { if (e.target.value) create(template(e.target.value as Parameters<typeof template>[0])) }}>
          <option value="">新建工作流</option>
          <option value="blank">空白画布</option><option value="research">并行调研</option><option value="story">网页、演示与讲义</option>
          <option value="app">轻应用开发与复核</option><option value="report">调研、报告与演示</option>
          <option value="visual">多图变体</option><option value="data">数据分析</option>
        </select>
        <button title="复制流程" onClick={() => create({ ...board, plan: { ...plan, name: (plan.name.slice(0, 115) + ' 副本') } })}><Copy size={16}/></button>
        <button title="导入工作流" onClick={() => file.current?.click()}><Upload size={16}/></button>
        <input hidden type="file" accept=".json" ref={file} onChange={e => { const selected = e.target.files?.[0]; e.target.value = ''; if (selected) void importFile(selected) }}/>
        <button title="导出工作流" onClick={() => void exportFile()}><Download size={16}/></button>
        <button title="删除流程" disabled={data.items.length < 2} onClick={() => setDeleting(true)}><Trash2 size={16}/></button>
        <span/>
        <button title="撤销" disabled={!history.current.past.length} onClick={() => undo(false)}><Undo2 size={16}/></button>
        <button title="重做" disabled={!history.current.future.length} onClick={() => undo(true)}><Redo2 size={16}/></button>
        <button className="studio-run" onClick={confirm}><Play size={14}/>运行流程</button>
      </div>
      <div className="studio-world" inert={modal}>
        <div className="studio-tools">
          <button aria-expanded={menu} onClick={() => setMenu(!menu)}><Plus size={16}/>添加节点</button>
          <button onClick={() => { setBatch(''); setMenu(false) }}><ListPlus size={16}/>批量调研</button>
          {menu && <div className="studio-palette">{studioKinds.map(kind => {
            const Icon = kindIcon[kind]
            return <button key={kind} onClick={() => add(kind)}><Icon size={15}/>{studioLabels[kind]}</button>
          })}</div>}
        </div>
        <StudioCanvas key={data.active + viewportKey} board={board} selected={node.id} onSelect={value => { setId(value); setMenu(false) }}
          onChange={change} onError={setError} workflow={state}/>
        <aside className="studio-inspector">
          <label>流程名称<input maxLength={120} value={plan.name} onChange={e => change({ ...board, plan: { ...plan, name: e.target.value } }, 'name')}/></label>
          <label>共同要求<textarea rows={3} value={plan.brief} maxLength={16000} placeholder="给所有创作节点的背景和目标"
            onChange={e => change({ ...board, plan: { ...plan, brief: e.target.value } }, 'brief')}/></label>
          <hr/>
          <div className="studio-row"><strong>节点 {plan.nodes.indexOf(node) + 1}</strong>
            <button title="删除节点" disabled={plan.nodes.length === 1} onClick={() => change(removeNode(board, node.id))}><Trash2 size={15}/></button></div>
          <label>节点类型<select value={node.kind} onChange={e => updateNode({ kind: e.target.value as StudioNode['kind'] })}>
            {studioKinds.map(kind => <option key={kind} value={kind}>{studioLabels[kind]}</option>)}</select></label>
          <label>节点名称<input value={node.label} maxLength={100} onChange={e => updateNode({ label: e.target.value }, 'label')}/></label>
          <label>{node.kind === 'webpage' ? '公开网址' : isStudioSource(node.kind) ? '检索词' : '任务内容'}
            <textarea rows={5} maxLength={16000} value={node.task} placeholder="说明这个节点要做什么" onChange={e => updateNode({ task: e.target.value }, 'task')}/></label>
          {node.kind === 'webpage' && <small>输入完整的 HTTP 或 HTTPS 公开网址，不使用浏览器登录状态。</small>}
          {node.kind === 'files' && <small>下游接收文件路径等检索信息，不会自动取得文件内容。</small>}
          {node.kind === 'image' && <small>每张上游图片的首个结果会作为参考图。无上游时生成新图。</small>}
          {!isStudioSource(node.kind) && plan.nodes.length > 1 && <fieldset>
            <legend>接收上游结果</legend>{plan.nodes.filter(other => other !== node && ((node.kind === 'image') === (other.kind === 'image'))).map(other =>
              <label key={other.id}><input type="checkbox" checked={node.needs.includes(other.id)} onChange={() => {
                try { change(connect(board, other.id, node.id)) } catch (e) { fail(e) }
              }}/>{other.label}</label>)}
          </fieldset>}
          {state?.nodes[node.id]?.error && <p role="alert">{state.nodes[node.id].error}</p>}
        </aside>
      </div>
      <footer className="studio-footer"><span>{plan.nodes.length} 个节点 · {plan.nodes.reduce((count, n) => count + n.needs.length, 0)} 条连线</span>
        <span>拖动节点调整布局，点右侧连接点选择下游</span>
        <span>{storageError || (initial.blocked ? '无法读取本地画布，请导出备份' : '保存在本机工作区')}</span></footer>
      {(batch !== null || review || deleting) && <div className="studio-overlay">
        <section role="region" className="studio-review">
          {deleting ? <><h3>删除“{plan.name}”？</h3><p>删除本地流程后无法恢复。已执行的任务和交付文件会保留。</p>
            <div><button onClick={() => setDeleting(false)}>取消</button><button onClick={() => {
              const items = data.items.filter(item => item.id !== data.active)
              switchTo(items[0].id, items)
            }}>确认删除</button></div></> :
          batch !== null ? <><h3>并行检索与汇总</h3><label>每行填写一个检索词或完整网址，分别检索或读取
            <textarea rows={7} value={batch} onChange={e => setBatch(e.target.value)} placeholder={'例如，比较多个市场或研究问题'}/></label>
            <div><button onClick={() => setBatch(null)}>取消</button><button className="studio-run" onClick={() => {
              try { create(researchPlan(batch.split('\n'))) } catch (e) { fail(e) }
            }}><FilePlus2 size={15}/>新建工作流</button></div></> :
          <><h3>运行“{plan.name}”</h3><p>{props.route}</p>
            <p>{Object.entries(stats).map(([kind, count]) => studioLabels[kind as StudioNode['kind']] + ' × ' + count).join(' · ')}</p>
            <p>{stats.webpage ? '将访问所列公开网址，请在运行前核对。' : ''}主助手会收到当前引用和附件。创作节点会收到共同要求和直接上游的结果，运行会消耗模型额度。{stats.image ? '共同要求也将发给已配置的图片服务。' : ''}</p>
            {hasDraft && <label><input type="checkbox" checked={includeDraft} onChange={e => setIncludeDraft(e.target.checked)}/>将当前草稿加入共同要求一并发送</label>}
            <details><summary>检查完整任务</summary><pre>{studioInstruction(finalPlan)}</pre></details>
            {disabledReason && <p role="alert">{disabledReason}</p>}
            <div><button onClick={() => setReview(false)}>返回画布</button>
              <button disabled={!!disabledReason || hasDraft && !includeDraft} className="studio-run" onClick={confirm}>确认运行</button></div></>}
        </section>
      </div>}
      {error && <button className="studio-error" role="alert" onClick={() => setError('')}>{error}<X size={14}/></button>}
    </div>}
  </dialog>, document.body)
}
