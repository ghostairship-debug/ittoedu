import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useWorkbenchSurface } from '../../lessonWorkspace/view/WorkbenchSurface'
import { StudioPopover, StudioToolbar } from './StudioToolbar'
import { ChevronDown, PanelRight, Copy, Download, Ellipsis, FilePlus2, Hand, ListPlus, MessageSquarePlus, Play, Plus, Redo2, Trash2, Undo2, Upload, X, Library, Scan, BookmarkPlus } from 'lucide-react'
import { acceptsStudioInput, compileStudioPlan, freezeStudioSubmission, isStudioFile, isStudioSource, matchesStudioTarget, studioDeliveryName, studioDeliverySelection, studioLevels, studioNodeSchema,
  studioPlanSchema, studioInstruction, studioKinds, studioLabels, studioRequiresWrite, studioSinglePass,
  type StudioNode, type StudioPlan } from '../../../shared/workbench/studioPlan'
import type { WorkflowState } from '../../../shared/workbench/workflow'
import { FitRow } from '../../ui/FitRow'
import { DismissibleError } from '../../ui/DismissibleError'
import { arrange, blankBoard, collectionSchema, connect, copyNodes, forgetEditedOrigins, makeBoard, makeNode, readBoard, removeSelection, researchPlan, setInputNeed, studioNodeLabels, workflowItems, type Board, type BoardSelection, type StudioCollection } from './board'
import { WorkflowShelf } from './WorkflowShelf'
import { exampleBoard } from './boardExamples'
import { kindIcon, StudioCanvas } from './StudioCanvas'
import { boardProposal, boardRequest } from './studioProposal'
import { StudioObjectAi, studioSelectionSnapshot } from './StudioObjectAi'
import { sections, type StudioSection } from './studioSections'
import './studio.css'

export type { StudioSection } from './studioSections'

const boardExamples = [
  ['research', '并行调研', kindIcon.search],
  ['story', '网页、演示与讲义', kindIcon.pptx],
  ['app', '轻应用开发与复核', kindIcon.html],
  ['report', '调研、报告与演示', kindIcon.docx],
  ['visual', '多图变体', kindIcon.image],
  ['data', '数据分析', kindIcon.xlsx],
] as const

interface Props {
  workspaceId: string
  conversationId?: string
  disabledReason?: string
  route: string
  draft: string
  workflow?: WorkflowState
  onClose(): void
  onInsert?(text: string): void
  onRun(plan: StudioPlan): void
  schedule?: ReactNode
  library?: ReactNode
  design?: ReactNode
  storyboard?: ReactNode
  openSections?: readonly StudioSection[]
  initialSection?: StudioSection
  onSectionChange?(section: StudioSection): void
  readOnly?: boolean
  runningPlan?: StudioPlan
  openPlan?: StudioPlan
  onPlanOpened?(): void
  usage?: ReactNode
}
function restore(key: string): { data: StudioCollection; blocked: boolean; text?: string; repaired?: boolean; notice?: string } {
  const empty = (blocked: boolean, notice?: string) => ({
    data: { active: 'local', items: [{ id: 'local', board: blankBoard() }] }, blocked, notice,
  })
  try {
    const text = localStorage.getItem(key)
    if (!text) return empty(false)
    const raw = JSON.parse(text) as { active?: unknown; items?: unknown }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || !raw.items.length) return empty(true)
    const items: StudioCollection['items'] = []
    let repaired = 0, skipped = 0
    for (const entry of raw.items) {
      if (!entry || typeof entry !== 'object' || typeof (entry as { id?: unknown }).id !== 'string') { skipped++; continue }
      const id = (entry as { id: string }).id
      const candidate = (entry as { board?: unknown }).board
      try {
        items.push({ id, board: readBoard(candidate) })
      } catch {
        // Recover boards whose only schema defect is a stale targetFile extension after kind change.
        const fixed = candidate && typeof candidate === 'object' && 'plan' in candidate
          && (candidate as { plan?: { nodes?: unknown } }).plan?.nodes && Array.isArray((candidate as { plan: { nodes: unknown[] } }).plan.nodes)
          ? {
            ...(candidate as Record<string, unknown>),
            plan: {
              ...(candidate as { plan: Record<string, unknown> }).plan,
              nodes: (candidate as { plan: { nodes: Record<string, unknown>[] } }).plan.nodes.map(n =>
                n && typeof n === 'object' && typeof n.targetFile === 'string' && typeof n.kind === 'string'
                  && !matchesStudioTarget({ kind: n.kind, targetFile: n.targetFile })
                  ? { ...n, targetFile: undefined } : n),
            },
          } : undefined
        try {
          if (!fixed) throw new Error('unrecoverable')
          items.push({ id, board: readBoard(fixed) })
          repaired++
        } catch { skipped++ }
      }
    }
    if (!items.length) return empty(true)
    const active = typeof raw.active === 'string' && items.some(item => item.id === raw.active) ? raw.active : items[0].id
    const notice = skipped ? `有 ${skipped} 份本地画布无法解析，已保留其余有效画布与原始本地数据。`
      : repaired ? '已自动清理旧画布中不兼容的文件名后缀并恢复画布。' : undefined
    return { data: { active, items }, blocked: skipped > 0, text, repaired: repaired > 0, notice }
  } catch {
    return empty(true)
  }
}

export default function WorkflowStudio(props: Props) {
  const surface = useWorkbenchSurface()
  const key = 'guoling.studio.v1:' + props.workspaceId
  const [initial] = useState(() => restore(key))
  const [data, setData] = useState<StudioCollection>(initial.data)
  const saved = useRef(initial.text ?? null)
  const [storageError, setStorageError] = useState(initial.notice ?? '')
  const [section, setSection] = useState<StudioSection>(props.initialSection ?? 'board')
  const [localTabs, setVisited] = useState<StudioSection[]>([section])
  const visited = props.openSections ?? localTabs
  const board = data.items.find(entry => entry.id === data.active)!.board
  const { plan } = board
  const revisions = useRef(new Map<string, number>())
  const boardRevision = revisions.current.get(data.active) ?? 0
  const labels = studioNodeLabels(plan.nodes)
  const [selected, setSelected] = useState<BoardSelection>([])
  const selection = Array.isArray(selected) ? selected : []
  const chosen = plan.nodes.filter(n => selection.includes(n.id))
  const [hand, setHand] = useState(false)
  const pick = (next: BoardSelection) => { setSelected(next); setMenu(false) }
  const node = chosen.length === 1 ? chosen[0] : undefined
  const taskLabel = node?.kind === 'webpage' ? '公开网址' : node && isStudioSource(node.kind) ? '检索词' : '任务内容'
  const history = useRef<{ past: Board[]; future: Board[]; field?: string }>({ past: [], future: [] })
  const studio = useRef<HTMLElement>(null)
  const taskInput = useRef<HTMLTextAreaElement>(null)
  const editNode = () => {
    if (!surface?.inspectorVisible) surface?.showInspector?.()
    requestAnimationFrame(() => taskInput.current?.focus())
  }
  const reviewPanel = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [batch, setBatch] = useState('')
  const [confirmation, setConfirmation] = useState<'delete' | 'batch' | 'review' | 'library' | 'save' | null>(null)
  const deleting = confirmation === 'delete', review = confirmation === 'review'
  const cancel = () => { if (confirmation === 'batch') setBatch(''); setConfirmation(null) }
  const [menu, setMenu] = useState(false)
  const [includeDraft, setIncludeDraft] = useState(false)
  const [delivery, setDelivery] = useState<StudioPlan['delivery']>()
  const [viewportKey, resetView] = useState(0)
  const modal = section === 'board' && confirmation !== null
  useLayoutEffect(() => {
    if (props.initialSection) setSection(props.initialSection)
    if (!studio.current?.contains(document.activeElement)) studio.current?.focus({ preventScroll: true })
  }, [props.initialSection])
  useLayoutEffect(() => {
    if (!props.openSections) setVisited(current => current.includes(section) ? current : [...current, section])
    setMenu(false)
    setConfirmation(null)
  }, [section, props.conversationId])
  // The adjacent assistant can still edit or replace its draft during review.
  useLayoutEffect(() => { setIncludeDraft(false) }, [props.draft, review])
  useLayoutEffect(() => {
    if (modal) {
      returnFocus.current = document.activeElement as HTMLElement
      const panel = reviewPanel.current
      if (panel) (panel.querySelector('textarea') ?? panel).focus({ preventScroll: true })
    } else if (returnFocus.current) {
      if (document.activeElement === document.body || studio.current?.contains(document.activeElement))
        returnFocus.current.focus({ preventScroll: true })
      returnFocus.current = null
    }
  }, [modal])
  useEffect(() => {
    if (initial.blocked || !initial.repaired && initial.text && initial.data === data) return
    try {
      if (localStorage.getItem(key) !== saved.current) {
        setStorageError('其他窗口已更新，请先导出本次改动')
        return
      }
      const value = JSON.stringify(data)
      if (saved.current !== value) localStorage.setItem(key, value)
      saved.current = value
      if (data !== initial.data) setStorageError('')
    } catch { setStorageError('本机保存失败，请导出备份') }
  }, [data, key, initial])
  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : '操作未完成')
  const put = (next: Board) => {
    revisions.current.set(data.active, (revisions.current.get(data.active) ?? 0) + 1)
    setError('')
    setData(current => ({ ...current, items: current.items.map(item => item.id === current.active ? { ...item, board: next } : item) }))
  }
  const change = (next: Board, field?: string) => {
    const stack = history.current
    if (!field || field !== stack.field) stack.past = [...stack.past.slice(-59), board]
    stack.field = field; stack.future = []
    put(forgetEditedOrigins(board, next))
  }
  const undo = (redo: boolean) => {
    const stack = history.current, value = (redo ? stack.future : stack.past).pop()
    if (!value) return
    const destination = redo ? stack.past : stack.future
    destination.push(board)
    stack.field = undefined
    if (Array.isArray(selected)) pick(selected.filter(id => value.plan.nodes.some(n => n.id === id)))
    else if (!value.plan.nodes.some(n => n.id === selected.to && n.needs.includes(selected.from))) pick([])
    put(value)
  }
  const resetEditor = () => {
    pick([])
    setHand(false)
    history.current = { past: [], future: [] }
    setError(''); cancel(); setMenu(false); setIncludeDraft(false)
  }
  const switchTo = (active: string, items = data.items) => {
    setData({ active, items })
    resetEditor()
  }
  const create = (board: Board) => {
    const id = crypto.randomUUID()
    // An import may finish after further edits or another import.
    setData(current => ({ active: id, items: [...current.items, { id, board }] }))
    resetEditor()
  }
  useEffect(() => {
    if (!props.openPlan) return
    create(makeBoard(props.openPlan))
    props.onPlanOpened?.()
  }, [props.openPlan])
  const updateNode = (patch: Partial<StudioNode>, field?: string) => {
    if (!node) return
    const nodes = plan.nodes.map(n => n === node ? { ...n, ...patch } : n)
    try { arrange(nodes); change({ ...board, plan: { ...plan, nodes } }, field && node.id + field) }
    catch (e) { fail(e) }
  }
  const add = (kind: StudioNode['kind']) => {
    if (plan.nodes.length >= 100) { setError('一个流程最多容纳 100 个节点。'); return }
    const next = makeNode(kind)
    const nodes = [...plan.nodes, next]
    const positions = { ...board.positions }
    const origin = positions[selection[0] ?? plan.nodes[0]?.id]
    let x = origin ? Math.min(60000, origin.x + 284) : 38, y = origin?.y ?? 52
    while (Object.values(positions).some(p => Math.abs(p.x - x) < 244 && Math.abs(p.y - y) < 148)) {
      y += 158
      if (y > 60000) { y = 30; x = 30 }
    }
    positions[next.id] = { x, y }
    change({ ...board, plan: { ...plan, nodes }, positions })
    pick([next.id]); setHand(false); resetView(v => v + 1)
  }
  const remove = () => {
    change(removeSelection(board, selected))
    pick([])
    studio.current?.focus({ preventScroll: true })
  }
  const copy = () => {
    try {
      const result = copyNodes(board, chosen)
      change(result.board); pick(result.ids); resetView(v => v + 1)
      studio.current?.focus({ preventScroll: true })
    } catch (e) { fail(e) }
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
  const disabledReason = props.disabledReason ?? (props.readOnly && studioRequiresWrite(plan)
    ? '只读权限只支持检索节点。运行创作节点前，请在助手中选择合适的权限。' : undefined)
  const hasDraft = Boolean(props.draft.trim() && props.draft !== studioInstruction(plan))
  const finalPlan: StudioPlan = { ...plan, ...(review && delivery ? { delivery } : {}),
    ...(includeDraft && hasDraft ? { brief: [plan.brief, props.draft].filter(Boolean).join('\n') } : {}) }
  let matches = false
  try {
    const submitted = props.runningPlan
    // The draft suffix and delivery selection belong to the reviewed run, not the reusable board.
    const comparable = submitted && (!plan.brief || submitted.brief === plan.brief || submitted.brief.startsWith(plan.brief + '\n'))
      && JSON.stringify(studioPlanSchema.parse({ ...submitted, brief: plan.brief, delivery: undefined })) === JSON.stringify(studioPlanSchema.parse(plan)) ? submitted : plan
    // A bound graph contains the host's authorized input projection. Match its
    // original review from this run without reconstructing sources in the UI.
    matches = !!props.workflow && (comparable.nodes.some(n => n.materials)
      ? comparable === submitted && props.workflow.revision === 1 && comparable.nodes.every(n => props.workflow!.nodes[n.id])
      : JSON.stringify(compileStudioPlan(comparable)) === JSON.stringify(props.workflow.definition))
  } catch { /* Draft can be incomplete. */ }
  const state = matches ? props.workflow : undefined
  const publication = node && state?.nodes[node.id + ':save']
  const confirm = () => {
    try {
      freezeStudioSubmission(finalPlan, studioInstruction(finalPlan))
      if (review) { setConfirmation(null); props.onRun(finalPlan) }
      else { setDelivery(studioDeliverySelection(plan)); setConfirmation('review'); setError('') }
    } catch (e) { fail(e) }
  }
  const stats = plan.nodes.reduce((m, n) => { m[n.kind] = (m[n.kind] ?? 0) + 1; return m }, {} as Record<string, number>)
  const target = { scope: `workflow:${props.workspaceId}:${data.active}`, label: '工作流节点', items: workflowItems(plan, chosen) }
  const actions = !Array.isArray(selected)
    ? <button type="button" onClick={remove} className="studio-remove"><Trash2 size={15}/>删除连线</button>
    : chosen.length > 0 && <>
      {chosen.length > 1 && <strong>已选 {chosen.length} 个节点</strong>}
      {props.onInsert && <button type="button" onClick={() => {
        try { props.onInsert?.(studioSelectionSnapshot(target)) } catch (e) { fail(e) }
      }}><MessageSquarePlus size={15}/>加入对话</button>}
      <StudioObjectAi tool="board" {...target} disabled={modal}
        hint="label 为节点名称，最多 100 字。task 为任务、检索词或完整的 HTTP/HTTPS 公开网址，最多 16000 字。context 的 number 为画布序号，upstream、downstream 为上、下游节点，仅供参考。"
        apply={changes => {
          const edits = new Map(changes.map(c => [c.id, c.patch]))
          const nodes = plan.nodes.map(item => {
            const patch = edits.get(item.id)
            if (!patch || !selection.includes(item.id)) return item
            const result = studioNodeSchema.safeParse({ ...item, ...patch })
            if (!result.success) throw new Error('节点名称最多 100 字，内容最多 16000 字。')
            const { label, task } = result.data
            if (item.kind === 'webpage' && 'task' in patch && task.trim()) {
              compileStudioPlan({ name: studioLabels.webpage, brief: '', nodes: [{ ...item, label: studioLabels.webpage, task }] })
            }
            return { ...item, label, task }
          })
          change({ ...board, plan: { ...plan, nodes } })
        }}/>
      <button type="button" title="复制所选节点及内部连线 (Ctrl+D)" aria-label="复制节点" onClick={copy}><Copy size={15}/><span>复制</span></button>
      <button type="button" title="删除节点" aria-label="删除节点" className="studio-remove" onClick={remove}><Trash2 size={15}/><span>删除</span></button>
      <StudioPopover label="更多节点操作" className="studio-node-more" button={<Ellipsis size={16}/>}>
        {node && surface?.showInspector && <button type="button" onClick={editNode}><PanelRight size={15}/>编辑节点属性</button>}
        <button type="button" onClick={() => setConfirmation('save')}><BookmarkPlus size={15}/>存为片段 · {chosen.length}</button>
      </StudioPopover>
    </>
  const inspector = <aside className="studio-inspector" inert={modal}>
    <label>流程名称<input maxLength={120} value={plan.name} onChange={e => change({ ...board, plan: { ...plan, name: e.target.value } }, 'name')}/></label>
    <label>共同要求<textarea rows={3} value={plan.brief} maxLength={16000} placeholder="给所有创作节点的背景和目标"
      onChange={e => change({ ...board, plan: { ...plan, brief: e.target.value } }, 'brief')}/></label>
    {state && props.usage && <small role="status">{props.usage}</small>}
    <hr/>
    {!node ? <small>{chosen.length > 1 ? '单击一个节点可以编辑它的属性。' : '选择节点，编辑名称和任务。'}</small> : <>
    <div className="studio-row"><strong>节点 {plan.nodes.indexOf(node) + 1}</strong></div>
    <label>节点类型<select value={node.kind} onChange={e => {
      const kind = e.target.value as StudioNode['kind']
      const keptNeeds = isStudioSource(kind) ? [] : node.needs.filter(id => {
        const up = plan.nodes.find(n => n.id === id)
        return !!up && acceptsStudioInput(kind, up.kind)
      })
      const keptInputNeeds = node.inputNeeds?.filter(id => keptNeeds.includes(id))
      const updated: StudioNode = {
        ...node, kind, author: undefined, materials: undefined,
        singlePass: kind === 'html' || kind === 'worker' ? true : undefined,
        deliver: undefined,
        targetFile: matchesStudioTarget({ kind, targetFile: node.targetFile }) ? node.targetFile : undefined,
        needs: keptNeeds,
        inputNeeds: keptInputNeeds,
        ...(isStudioSource(kind) && { context: undefined }),
      }
      const nodes = plan.nodes.map(n => {
        if (n === node) return updated
        if (!n.needs.includes(node.id) || acceptsStudioInput(n.kind, kind)) return n
        const needs = n.needs.filter(id => id !== node.id)
        return { ...n, needs, ...(n.inputNeeds && { inputNeeds: n.inputNeeds.filter(id => id !== node.id) }) }
      })
      try { studioLevels(nodes); change({ ...board, plan: { ...plan, nodes } }) } catch (err) { fail(err) }
    }}>
      {studioKinds.map(kind => <option key={kind} value={kind}>{studioLabels[kind]}</option>)}</select></label>
    {(node.kind === 'worker' || node.kind === 'html') && <label>执行方式<select
      disabled={!!node.materials}
      value={node.author ? 'author' : studioSinglePass(node, plan.nodes) ? 'direct' : 'agent'}
      onChange={e => {
        const mode = e.target.value
        if (mode === 'author') updateNode({ singlePass: undefined, author: node.author ?? { observation: 'none', memory: 'work' } })
        else updateNode({ author: undefined, singlePass: mode === 'direct' ? true : undefined })
      }}>
      <option value="direct" disabled={!studioSinglePass({ ...node, author: undefined, singlePass: true }, plan.nodes)}>直接生成</option>
      <option value="agent">自主使用工具</option>
      {node.kind === 'html' && <option value="author">连续作者</option>}
    </select>{node.singlePass && !studioSinglePass(node, plan.nodes) && <small>需要工具读取上游文件或图片。</small>}</label>}
    {node.author && <>
      <label>连续作者 · 成稿观察<select value={node.author.observation}
        onChange={e => updateNode({ author: { ...node.author!, observation: e.target.value as NonNullable<StudioNode['author']>['observation'] } })}>
        <option value="none">不观察</option><option value="single">集中核查一次</option><option value="multi">按需多轮</option>
      </select></label>
      <label>作品形态<select value={node.author.mode ?? ''}
        onChange={e => updateNode({ author: { ...node.author!, mode: (e.target.value || undefined) as NonNullable<StudioNode['author']>['mode'] } })}>
        <option value="">按任务决定</option><option value="html">交互网页</option><option value="animation">动画作品</option><option value="project">多文件工程</option>
      </select></label>
    </>}
    {isStudioFile(node.kind) && <label>默认交付<select value={node.deliver === undefined ? '' : String(node.deliver)}
      onChange={e => updateNode({ deliver: e.target.value ? e.target.value === 'true' : undefined })}>
      <option value="">无下游时交付</option><option value="true">交付文件</option><option value="false">仅作候选</option>
    </select></label>}
    <label>节点名称<input value={node.label} maxLength={100} onChange={e => updateNode({ label: e.target.value }, 'label')}/></label>
    <label>{taskLabel}
      <textarea ref={taskInput} rows={5} maxLength={16000} value={node.task} placeholder="说明这个节点要做什么" onChange={e => updateNode({ task: e.target.value }, 'task')}/></label>
    {node.context !== undefined && <label>片段要求<textarea rows={3} maxLength={16000} value={node.context}
      onChange={e => updateNode({ context: e.target.value }, 'context')}/></label>}
    {node.origin && <small>引用自流程库 · 第 {node.origin.revision} 版</small>}
    {node.kind === 'webpage' && <small>输入完整的 HTTP 或 HTTPS 公开网址，不使用浏览器登录状态。</small>}
    {node.kind === 'files' && <small>下游接收文件路径等检索信息，不会自动取得文件内容。</small>}
    {node.kind === 'image' && <small>每张上游图片的首个结果会作为参考图。无上游时生成新图。</small>}
    {node.kind === 'html' && plan.nodes.some(other => other.kind === 'image') &&
      <small>每个相连图片节点的首张原图都可用于网页。交付时会嵌入网页实际引用的图片。</small>}
    {!isStudioSource(node.kind) && plan.nodes.length > 1 && <fieldset>
      <legend>接收上游结果</legend>{plan.nodes.filter(other => other !== node && acceptsStudioInput(node.kind, other.kind)).map(other => {
        const linked = node.needs.includes(other.id)
        const receives = linked && (node.inputNeeds ?? node.needs).includes(other.id)
        return <div key={other.id} className="studio-row">
          <label><input type="checkbox" checked={linked} onChange={() => {
            try { change(connect(board, other.id, node.id)) } catch (e) { fail(e) }
          }}/>{labels.get(other.id)!.title}</label>
          {linked && <label><input type="checkbox" checked={receives} onChange={e =>
            change(setInputNeed(board, other.id, node.id, e.target.checked))}/>传数据</label>}
        </div>
      })}
    </fieldset>}
    {state?.nodes[node.id]?.error && <DismissibleError message={state.nodes[node.id].error}/>}
    {publication && props.runningPlan?.delivery && <small>{publication.status === 'succeeded' ? '已保存' : '交付目标'} · {studioDeliveryName(node, plan.nodes.indexOf(node), props.runningPlan.delivery.key)}</small>}
    {publication?.error && <DismissibleError message={publication.error}/>}
    </>}
  </aside>
  return <section ref={studio} className="studio" aria-label="工作流画布" tabIndex={-1}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.defaultPrevented || event.nativeEvent.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        if (modal) cancel()
        else if (menu) setMenu(false)
        else if (section === 'board' && (hand || !Array.isArray(selected) || selection.length)) { setHand(false); pick([]) }
        else if (!props.openSections) props.onClose()
        return
      }
      if (modal || section !== 'board' || event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true]')) return
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase()
        if (key === 'z') { event.preventDefault(); undo(event.shiftKey) }
        if (key === 'a') { event.preventDefault(); pick(plan.nodes.map(item => item.id)) }
        if (key === 'd' && chosen.length) { event.preventDefault(); copy() }
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && (!Array.isArray(selected) || chosen.length)) {
        event.preventDefault(); remove()
      }
    }}>
    {!props.openSections && <header className="studio-header" inert={modal}>
      <FitRow className="studio-nav" role="navigation" aria-label="创作工具">
        {sections.map(([key, name, Icon]) => (key === 'board' || props[key]) &&
          <button key={key} type="button" aria-pressed={section === key} onClick={() => {
            setSection(key); props.onSectionChange?.(key)
          }}><Icon size={15}/>{name}</button>)}
      </FitRow>
      <button type="button" onClick={props.onClose} aria-label="关闭工作流画布"><X size={18}/></button>
    </header>}
    {sections.map(([key]) => key !== 'board' && visited.includes(key) &&
      <div key={key} className="studio-other" hidden={section !== key}>
        <Suspense fallback={<span role="status">正在加载创作工具…</span>}>{props[key]}</Suspense>
      </div>)}
    {visited.includes('board') && <div className="studio-editor" hidden={section !== 'board'} onBlur={() => { history.current.field = undefined }}>
      <div inert={modal}>
        <StudioToolbar className="studio-board-toolbar" groups={[
          { id: 'board', priority: 4, content: <select aria-label="选择工作流" value={data.active} onChange={e => switchTo(e.target.value)}>
          {data.items.map((item, index) => <option key={item.id} value={item.id}>{index + 1} · {item.board.plan.name || '未命名'}</option>)}
        </select> },
          { id: 'new', priority: 2, content: <>
            <button type="button" onClick={() => create(blankBoard())}><FilePlus2 size={16}/>新建工作流</button>
            <StudioPopover label="从示例新建" className="studio-board-examples" button={<ChevronDown size={15}/>}>
              {boardExamples.map(([kind, label, Icon]) =>
                <button key={kind} type="button" onClick={() => create(exampleBoard(kind))}><Icon size={15}/>{label}</button>)}
            </StudioPopover>
          </> },
          ...(surface?.offlineDelivery ? [{ id: 'offline', priority: 2, content: <button type="button"
            aria-label="导出离线网页" onClick={surface.offlineDelivery.open}><Download size={16}/>
            <span title={'将「' + surface.offlineDelivery.name + '」当前稿导出为离线网页，无需模型'}>导出离线网页</span></button> }] : []),
          { id: 'workflow-shelf', priority: 3, content: <>
            <button type="button" onClick={() => { setMenu(false); setConfirmation('library') }}><Library size={15}/>流程库</button>
            <button disabled={!plan.nodes.length} title={selection.length ? '将选中节点存入流程库' : '将整张画布存入流程库'}
              onClick={() => { setMenu(false); setConfirmation('save') }}><BookmarkPlus size={16}/></button>
          </> },
          { id: 'coedit', priority: 3, content: <StudioObjectAi tool="board" label="整张流程" buttonLabel="AI 共编流程"
            scope={target.scope + ':' + boardRevision} disabled={modal || section !== 'board'} selectionReference={false}
            items={[{ id: data.active, label: plan.name, values: { boardRevision } }]}
            request={instruction => boardRequest(plan, boardRevision, instruction)}
            preview={(reply, sent) => {
              const { changes, next } = boardProposal(reply, plan, sent.scope, target.scope + ':' + (revisions.current.get(data.active) ?? 0))
              return { changes, apply() {
                const structure = (p: StudioPlan) => JSON.stringify(p.nodes.map(n => [n.id, n.needs]))
                change(structure(next) === structure(plan) ? { ...board, plan: next } : makeBoard(next))
                pick([]); resetView(v => v + 1)
              } }
            }}/> },
          { id: 'files', priority: 1, content: <>
            <button title="复制流程" onClick={() => create({ ...board, plan: { ...plan, name: (plan.name.slice(0, 115) + ' 副本') } })}><Copy size={16}/></button>
            <button title="导入工作流" onClick={() => file.current?.click()}><Upload size={16}/></button>
            <button title="导出工作流" onClick={() => void exportFile()}><Download size={16}/></button>
            <button title="删除流程" disabled={data.items.length < 2} onClick={() => setConfirmation('delete')}><Trash2 size={16}/></button>
          </> },
          { id: 'stats', priority: 0, content: <small title="拖动空白处框选，点节点右侧连接点选择下游">{plan.nodes.length} 个节点 · {plan.nodes.reduce((count, n) => count + n.needs.length, 0)} 条连线</small> },
          { id: 'history', right: true, content: <>
            <button title="撤销" disabled={!history.current.past.length} onClick={() => undo(false)}><Undo2 size={16}/></button>
            <button title="重做" disabled={!history.current.future.length} onClick={() => undo(true)}><Redo2 size={16}/></button>
          </> },
          ...(surface?.boardInspectorHost ? [{ id: 'panel', content:
            <button type="button" className="studio-inspector-toggle" aria-label="节点属性" aria-pressed={surface.inspectorVisible}
              title="显示或收起节点属性" onClick={surface.toggleInspector}><PanelRight size={16}/><span>节点属性</span></button> }] : []),
          ...((storageError || initial.blocked) ? [{ id: 'unsaved', content: <small className="studio-unsaved">未保存</small> }] : []),
        ]} primary={<button className="studio-run" disabled={!plan.nodes.length} onClick={confirm}><Play size={14}/>运行流程</button>} />
        <input hidden type="file" accept=".json" ref={file} onChange={e => { const selected = e.target.files?.[0]; e.target.value = ''; if (selected) void importFile(selected) }}/>
      </div>
      <div className="studio-world" inert={modal}>
        <div className="studio-tools">
          <button aria-expanded={menu} onClick={() => setMenu(!menu)}><Plus size={16}/>添加节点</button>
          <button onClick={() => { setConfirmation('batch'); setMenu(false) }}><ListPlus size={16}/>批量调研</button>
          <button aria-label="框选" aria-pressed={!hand} title="拖动空白处框选节点，按住 Shift 追加选择"
            onClick={() => { setMenu(false); setHand(false) }}><Scan size={16}/></button>
          <button aria-label="平移画布" aria-pressed={hand} title="拖动空白处平移画布，也可以按住鼠标中键拖动"
            onClick={() => { setMenu(false); setHand(!hand) }}><Hand size={16}/></button>
          {menu && <div className="studio-palette">{studioKinds.map(kind => {
            const Icon = kindIcon[kind]
            return <button key={kind} onClick={() => add(kind)}><Icon size={15}/>{studioLabels[kind]}</button>
          })}</div>}
        </div>
        <StudioCanvas key={data.active + viewportKey} board={board} labels={labels} hand={hand} selection={selected}
          onSelection={pick} onInspect={editNode} onChange={change} onError={setError} workflow={state}
          onAdd={() => setMenu(true)}>{actions}</StudioCanvas>
        {surface?.boardInspectorHost ? createPortal(inspector, surface.boardInspectorHost) : inspector}
      </div>
      {(storageError || initial.blocked) && <DismissibleError className="studio-error" message={storageError || '无法读取本地画布，当前修改未保存。'}>
        <button type="button" onClick={() => void exportFile()}>导出备份</button>
      </DismissibleError>}
      {modal && <div className="studio-overlay">
        <section ref={reviewPanel} role="dialog" aria-label={deleting ? '删除流程' : review ? '运行流程' : confirmation === 'batch' ? '批量调研' : '流程库'} tabIndex={-1} className="studio-review">
          {confirmation === 'library' || confirmation === 'save' ? <WorkflowShelf key={confirmation} workspaceId={props.workspaceId}
            save={confirmation === 'save'} plan={plan} selection={selection} close={cancel} onNew={plan => create(makeBoard(plan))}
            onInsert={merged => {
              const added = merged.nodes.filter(n => !plan.nodes.some(old => old.id === n.id))
              const positions = arrange(added.map(n => ({ ...n, needs: n.needs.filter(id => added.some(a => a.id === id)) })))
              if (plan.nodes.length) {
                const offset = Math.max(...Object.values(board.positions).map(p => p.x)) + 260
                for (const p of Object.values(positions)) p.x += offset
              }
              change(readBoard({ ...board, plan: merged, positions: { ...board.positions, ...positions } }))
              pick(added.map(n => n.id)); resetView(v => v + 1); cancel()
            }}/> :
          deleting ? <><h3>删除“{plan.name}”？</h3><p>删除本地流程后无法恢复。已执行的任务和交付文件会保留。</p>
            <div><button onClick={cancel}>取消</button><button onClick={() => {
              const items = data.items.filter(item => item.id !== data.active)
              switchTo(items[0].id, items)
            }}>确认删除</button></div></> :
          confirmation === 'batch' ? <><h3>并行检索与汇总</h3><label>每行填写一个检索词或完整网址，分别检索或读取
            <textarea rows={7} value={batch} onChange={e => setBatch(e.target.value)} placeholder={'例如，比较多个市场或研究问题'}/></label>
            <div><button onClick={cancel}>取消</button><button className="studio-run" onClick={() => {
              try { create(researchPlan(batch.split('\n'))) } catch (e) { fail(e) }
            }}><FilePlus2 size={15}/>新建工作流</button></div></> :
          <><h3>运行“{plan.name}”</h3><p>{props.route}</p>
            <p>{Object.entries(stats).map(([kind, count]) => studioLabels[kind as StudioNode['kind']] + ' × ' + count).join(' · ')}</p>
            <p>{stats.webpage ? '将访问所列公开网址，请在运行前核对。' : ''}主助手会收到当前引用和附件。创作节点会收到共同要求和直接上游的结果，运行会消耗模型额度。{stats.image ? '共同要求也将发给已配置的图片服务。' : ''}</p>
            {delivery && <>
              <strong>本次交付到工作区</strong>
              <p>勾选的文件将另存为新文件。未勾选的文件仅作候选，仍可供下游使用。</p>
              {plan.nodes.map((item, index) => isStudioFile(item.kind) && <label key={item.id}>
                <input type="checkbox" checked={delivery.nodes.includes(item.id)} onChange={event => {
                  setDelivery({ ...delivery, nodes: event.target.checked ? [...delivery.nodes, item.id] : delivery.nodes.filter(id => id !== item.id) })
                }}/>{studioDeliveryName(item, index, delivery.key)}
              </label>)}
            </>}
            {hasDraft && <label><input type="checkbox" checked={includeDraft} onChange={e => setIncludeDraft(e.target.checked)}/>将当前草稿加入共同要求一并发送</label>}
            <details><summary>检查完整任务</summary><pre>{studioInstruction(finalPlan)}</pre></details>
            {disabledReason && <DismissibleError message={disabledReason}/>}
            <div><button onClick={cancel}>返回画布</button>
              <button disabled={!!disabledReason || hasDraft && !includeDraft} className="studio-run" onClick={confirm}>确认运行</button></div></>}
        </section>
      </div>}
      {error && <DismissibleError className="studio-error" message={error} onDismiss={() => setError('')}/>}
    </div>}
  </section>
}
