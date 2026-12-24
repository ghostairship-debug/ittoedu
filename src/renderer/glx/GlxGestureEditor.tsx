import { DismissibleError } from '../ui/DismissibleError'
import type { Variable } from '../../shared/workbench/glxVariables'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { Check, ChevronDown, Copy, GitBranch, Play, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { writeGlxGesture, type GlxBranch, type GlxGesture, type GlxTrigger } from '../../shared/html/v2/glxGesture'
import { useGlxAiFocus } from './useGlxAiFocus'
import type { EventEdit, EventSite } from '../../core/v2/glxEventSource'
import { actionLabels, gestureCaption, gestureReferences, gestureView, gestureWarnings, media, triggerLabels, writeGestureDraft, type GestureView } from './glxGestureDraft'
import { ActionFields, ConditionFields, GestureContext, GestureTarget, nextCondition, ProgramFields, reorder, SequenceButtons, TriggerFields } from './GlxGestureFields'
import { pickGesturePage, type PickRole, type PptPicker, type PptStep } from './glxGesturePick'
import { GlxGestureBatch } from './GlxGestureBatch'
import type { EditorHit } from './glxSourceEditing'
import './glxGestureEditor.css'

export interface GlxGestureHandle { flush(): Promise<boolean> }
export type GlxGestureOptions = {
  variables?: readonly Variable[]
  fromFlow?: boolean
  cameras?: readonly { id:string; pageId:string; name?:string; title?:string }[]
  states?: readonly { id:string; pageId:string; name:string; sourceIds?: string[] }[]
  cells?: readonly { target:string; sheet?:string; label:string; occurrence?:number }[]
  onTry?(): void
  onPick?(accept:(hit:EditorHit) => void, frame?:HTMLIFrameElement | null, role?:PickRole, leave?:()=>void, ppt?:PptPicker): () => void
  onRelocate?(hit:EditorHit): void
}
type Props = GlxGestureOptions & {
  ref?: Ref<GlxGestureHandle>
  source:string; hit?:EditorHit; pageId:string; pages:readonly { id:string; title:string }[]
  getFrame?():HTMLIFrameElement | null | undefined
  disabled?:boolean; onSource(source:string):void | Promise<void>
  onDirtyChange?(dirty:boolean):void; onCode?():void
}
type Draft = { view:GestureView; rule:GlxGesture; before?:GlxGesture; unconfirmed?:boolean }
const problem = (error:unknown) => error instanceof Error ? error.message : '手势修改未能提交。'
const identity = (rule:GlxGesture) => JSON.stringify([rule.selector,rule.trigger])
function collision(view:GestureView, selector?:string) {
  const attrs = view.available.get(selector || '')?.node.attributes
  return !!attrs && (['onclick','ondblclick','data-jump','data-camera','data-state'].some(k => k in attrs) ||
    !!attrs.href && attrs.href !== '#' || view.responses(selector).some(e => e.site.event === 'click' && !e.site.classTarget))
}

export function GlxGestureEditor({ source, hit, pageId, pages, disabled, getFrame, cameras, states, cells, variables, fromFlow,
  onSource, onDirtyChange, onCode, onTry, onPick, onRelocate, ref }:Props) {
  const live = useMemo(() => {
    const view = gestureView(source,hit)
    if (fromFlow && hit?.path.at(-1)?.name === 'body' && view.available.has('body') && view.all.some(g => g.selector === 'body'))
      return { ...view, key: 'body' }
    return view
  }, [source,hit,fromFlow])
  const [expanded, expand] = useState(!!fromFlow), [choice, choose] = useState<{ id:string; hit?:EditorHit }>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [query, search] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [batch, setBatch] = useState<{base:GlxGesture; prior?:Draft; before?:GlxGesture}>()
  const record = useRef<Draft | undefined>(undefined)
  const program = useRef<{ view: GestureView; site: EventSite; patch: EventEdit } | undefined>(undefined)
  const pending = useRef<Promise<boolean> | null>(null), composing = useRef(false)
  const picker = useRef<(() => void) | undefined>(undefined)
  const [picking, mark] = useState<{id:string; page:boolean; role:PickRole; ppt?:boolean}>()
  const view = draft?.view ?? live
  const rank = (g:GlxGesture) => g.selector === view.key ? 0 : g.selector === 'body' ? 2 : 1
  const related = view.all.filter(g => view.related.has(g.selector)).sort((a,b) => rank(a) - rank(b))
  const programs = view.responses(view.key)
  const others = view.all.filter(g => !view.related.has(g.selector))
  const active = (choice && choice.hit === view.hit && view.all.find(g => identity(g) === choice.id)) || related[0]
  const describe = (g:GlxGesture) => (g.enabled===false ? '已停用 · ' : '') +
    (g.selector===view.key ? '' : (view.available.get(g.selector)?.label || g.selector) + ' · ') + gestureCaption(g)
  const rule = draft?.rule ?? active, target = view.available.get(rule?.selector || view.key || '')
  const references = expanded && view.key ? view.all.filter(g => gestureReferences(g).has(view.key!)) : []
  const term = query.trim().toLocaleLowerCase()
  const found = expanded && term ? view.all.filter(g => {
    const actions = g.branches.flatMap(b => b.actions)
    return [describe(g), g.trigger.name, g.selector, view.available.get(g.selector)?.label,
      ...g.branches.flatMap(b => b.when?.flatMap(c => [c.target, c.value]) ?? []),
      ...actions.flatMap(a => [actionLabels[a.kind], a.target, a.value, a.target && view.available.get(a.target)?.label,
        a.kind === 'state' && states?.find(s => s.id === a.target)?.name,
        a.kind === 'page' && pages.find(p => p.id === a.target)?.title])]
      .join(' ').toLocaleLowerCase().includes(term)
  }) : references
  const locked = disabled || busy
  const errorNotice = error && (disabled || view.source !== source || view.hit !== hit
    ? <small role="alert">{error}</small>
    : <DismissibleError message={error} onDismiss={() => setError('')} />)
  const actions = rule?.branches.flatMap(branch => branch.actions) ?? []
  const destinations = [...new Set(actions.flatMap(a => a.kind === 'page' && a.target ? [a.target] : []))]
  const cameraIds = [...new Set(actions.flatMap(a => a.kind === 'camera' && a.target ? [a.target] : []))]
  useGlxAiFocus(expanded && rule && target ? { kind:'gesture', source:target.label, pageId,
    triggerLabel:triggerLabels[rule.trigger.kind], disabled:rule.enabled === false,
    action:rule.branches.map(b => b.actions.map(a => (a.disabled ? '已停用 ' : '') + actionLabels[a.kind]).join(' → ')).join(' / '),
    destinations, to:destinations.length === 1 ? destinations[0] : undefined, cameraId:cameraIds.length === 1 ? cameraIds[0] : undefined } : undefined)

  function stopPick() {
    picker.current?.()
    picker.current = undefined
    mark(undefined)
  }
  useLayoutEffect(() => {
    if (fromFlow) expand(true)
  }, [fromFlow, hit])
  useLayoutEffect(() => {
    stopPick()
    if (!record.current) setError('')
    return () => picker.current?.()
  }, [source,hit,disabled])
  useLayoutEffect(() => {
    if (!picking) return
    const cancel = (e:KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); stopPick() }
    }
    window.addEventListener('keydown',cancel,true)
    return () => window.removeEventListener('keydown',cancel,true)
  }, [picking])

  function pick(id:string, change:(key:string)=>void, page:boolean, role:PickRole='appearance', ppt?:PptPicker) {
    stopPick()
    if (id === picking?.id) return
    const accept = (key?:string) => {
      if (!key) { setError('这个对象无法唯一定位，请从列表选取。'); return }
      try { change(key); stopPick() } catch (e) { setError(problem(e)) }
    }
    try {
      setError('')
      picker.current = page ? pickGesturePage(getFrame?.(), accept)
        : onPick?.(item => ppt ? setError('请点画面中的 PPT 放置。') : accept(view.keyFor(item)),getFrame?.(),role,
          draft ? undefined : stopPick,ppt)
      if (picker.current) mark({id,page,role,ppt:!!ppt})
    } catch (e) { setError(problem(e)) }
  }
  function remember(next?:Draft) {
    setBatch(undefined)
    stopPick()
    setError('')
    record.current = next
    setDraft(next)
    onDirtyChange?.(!!next)
  }
  function edit(next:GlxGesture) {
    remember({view, rule:next, before:draft ? draft.before : active})
  }
  function create(kind:GlxTrigger['kind']) {
    if (!view.key) return
    const trigger:GlxTrigger = {kind}
    if (kind==='swipe') trigger.direction = 'left'
    if (kind==='drop') trigger.target = ''
    if (kind==='time') trigger.seconds = 1
    remember({view,rule:{selector:view.key,trigger,branches:[{actions:[{kind:'page'}]}]}})
  }
  function apply(explicit = false, remove?:GlxGesture): Promise<boolean> {
    if (pending.current) return pending.current
    const item = record.current, direct = program.current
    if (!item && !remove && !direct) return Promise.resolve(true)
    const owner = direct?.view ?? item?.view
    if (composing.current || disabled || owner && (owner.source!==source || owner.hit !== hit)) {
      setError(composing.current ? '请先完成输入法选字。' : '原件或选区已变化，草稿已保留。')
      return Promise.resolve(false)
    }
    if (item?.unconfirmed && !explicit) return Promise.resolve(false)
    setBusy(true); onDirtyChange?.(true); setError(''); stopPick()
    const promise = Promise.resolve().then(async () => {
      if (direct?.site.write) {
        const updated = direct.site.write(direct.patch)
        if (updated !== source) await onSource(updated)
        program.current = undefined
        remember(undefined)
        return true
      }
      if (item) {
        const { trigger } = item.rule
        if (trigger.kind === 'drop' && trigger.target === '') throw new Error('请点选拖放目标。')
        if (['time','ended'].includes(trigger.kind) && !media(target?.node.name ?? ''))
          throw new Error('媒体时间或结束需要选择音频、视频作为来源。')
        if (trigger.kind === 'event' && item.rule.branches.some(branch =>
          branch.actions.some(a => !a.disabled && a.kind==='event' && a.target===trigger.name)))
          throw new Error('动作会再次触发自身，请改用其他事件名。')
      }
      const next = item ? writeGestureDraft(item.view,item.rule,item.before) : undefined
      const updated = next?.source ?? writeGlxGesture(source,null,remove)
      if (updated!==source) {
        if (item) item.unconfirmed = true
        await onSource(updated)
      }
      remember(undefined)
      choose(next ? { id:identity(next.rule), hit:next.hit && onRelocate ? next.hit : hit } : undefined)
      if (next?.hit) onRelocate?.(next.hit)
      return true
    }).catch(e => {
      setError(problem(e)); onDirtyChange?.(!!item || !!direct)
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    pending.current = promise
    return promise
  }
  useImperativeHandle(ref, () => ({flush:() => apply()}))

  if (!view.key && !draft) return null
  const conflict = collision(view,rule?.selector ?? view.key)
  const scripted = view.custom.has(rule?.selector ?? view.key ?? '')
  const canAddClick = !collision(view,view.key)
  const single = related.find(g => g.selector===view.key && g.trigger.kind==='click')
  const current = draft?.rule || (expanded && active) || single
  function startBatch() {
    if (!view.key) return
    stopPick()
    setError('')
    const base:GlxGesture=current || {selector:view.key,trigger:{kind:canAddClick?'click':'enter'},branches:[{actions:[]}]}
    setBatch({base,prior:draft,before:draft ? draft.before : current})
  }
  const environment = { view, pages, pageId, cameras, states, cells, variables, picking:picking?.id,
    selector:rule?.selector,canStep:rule?.trigger.kind==='click' && rule.selector!=='body',
    pick:onPick ? (id:string, change:(key:string)=>void, role?:PickRole) => pick(id,change,false,role) : undefined,
    pickPpt:onPick ? (id:string, change:(item:PptStep)=>void) => pick(id,()=>{},false,'appearance',{
      multiple:false,accept:([item])=>{ if (item) { change(item); stopPick() } }
    }) : undefined,
    pickPage:getFrame ? (id:string, change:(key:string)=>void) => pick(id,change,true) : undefined }
  return <section className="glx-gestures" aria-label="手势与条件" data-open={expanded}
    data-picking={picking && !picking.page || !!batch || undefined}
    onCompositionStart={() => { composing.current=true }} onCompositionEnd={() => { composing.current=false }}>
    {batch && onPick && <GlxGestureBatch view={view} frame={getFrame?.()} base={batch.base}
      disabled={!!locked} onPick={onPick} error={errorNotice} onCancel={()=>remember(batch.prior)}
      priorDraft={!!batch.prior}
      onChange={item=>{
        const before=item?.selector===batch.base.selector ? batch.before :
          view.all.find(g=>g.selector===item?.selector && g.trigger.kind===item?.trigger.kind)
        const next=item ? {view,rule:item,before} : batch.prior
        record.current=next
        setDraft(next)
        setError('')
        onDirtyChange?.(!!next)
      }}
      onApply={()=>void apply(true).then(ok=>{if (ok) expand(true)})}/>}
    {onPick && !scripted && !batch && (current || view.key!=='body') && <button type="button" className="glx-g-direct"
      aria-label="点选多对象" disabled={locked} onClick={startBatch}>
      <Sparkles/>{current ? triggerLabels[current.trigger.kind] : canAddClick ? '单击' : '进入页面'} · 点选多对象
    </button>}
    <button type="button" className="glx-g-summary" aria-expanded={expanded} disabled={!!draft || busy}
      onClick={() => { stopPick(); expand(!expanded) }}>
      <GitBranch />手势与条件{related.length + programs.length ? ' · ' + (related.length + programs.length) : ''}<ChevronDown />
    </button>
    {expanded && <GestureContext.Provider value={environment}>
      <fieldset disabled={locked}>
        {!draft && !!view.all.length && <>
          <input type="search" aria-label="搜索原件互动" placeholder="搜索对象、变量、动作和去向" value={query}
            onChange={e => search(e.currentTarget.value)}/>
          {(term || !!found.length) && <details key={term ? 'search' : 'refs'} open={!!term}>
            <summary>{term ? '匹配互动' : '引用选中对象的互动'} · {found.length}</summary>
            {found.map((item,i) => <button key={i} type="button" className="glx-g-entry" aria-pressed={item === active}
              onClick={() => { choose({ id:identity(item),hit }); stopPick(); search('') }}>{describe(item)}</button>)}
          </details>}
        </>}
        {!draft && programs.map(({ site, key }) => <ProgramFields key={key + ':' + site.start} site={site} edit={(patch, staging) => {
          if (!site.write || locked || pending.current) return
          program.current = patch ? { view, site, patch } : undefined
          onDirtyChange?.(!!patch)
          setError('')
          if (patch && !staging) void apply(true)
        }}/>)}
        {related.map((item,i) => <button type="button" className="glx-g-entry" key={i}
          disabled={!!draft} aria-pressed={item===active && !draft}
          onClick={() => { choose({ id:identity(item),hit }); stopPick() }}>
          {describe(item)}
        </button>)}
        {!draft && !!others.length && <select aria-label="原件其他手势" value={others.includes(active) ? identity(active) : ''}
          onChange={e => { choose({id:e.currentTarget.value,hit}); stopPick() }}>
          <option value="">其他对象的手势 · {others.length}</option>
          {others.map((item,i) => <option key={i} value={identity(item)}>{describe(item)}</option>)}
        </select>}
        {!draft && <select aria-label="添加触发" value="" onChange={e => create(e.currentTarget.value as GlxTrigger['kind'])}>
          <option disabled value="">＋ 添加触发…</option>
          {Object.entries(triggerLabels).map(([kind,label]) =>
            <option key={kind} value={kind} disabled={!canAddClick && ['click','dblclick'].includes(kind)}>{label}</option>)}
        </select>}
        {conflict && <small>此对象已有单击处理。请沿用原动作，或改选其他手势。</small>}
        {scripted && <small>该对象的手势已由自定义脚本接管。请从源码修改，或另选触发对象。
          {onCode && !draft && <button type="button" onClick={onCode}>查看源码</button>}
        </small>}
        {picking && <div className="glx-g-pick" role="status">
          {error || (picking.page ? '在页带点选目标页' : picking.ppt ? '点选 PPT 放置和放映步骤' :
            picking.role==='trigger' ? '由谁触发 · 点选实际响应区域' : '让谁变化 · 点选可见对象')}
          <button type="button" onClick={stopPick}>取消</button>
        </div>}
        {rule && <>
          <div className="glx-g-row">
            <span>由谁触发</span>
            <GestureTarget label="触发对象" role="trigger" value={rule.selector} allowPage change={selector => edit({...rule,selector})}/>
          </div>
          <TriggerFields trigger={rule.trigger} conflict={conflict} change={trigger => edit({...rule, trigger})}/>
          {gestureWarnings(view,rule,draft ? draft.before : active).map(note => <small key={note}>{note}</small>)}
          {rule.selector==='body' && <small>整页范围会接收页面内的手势，建议优先使用具体对象。</small>}
          <Branches rule={rule} change={edit}/>
          <div className="glx-g-row">
            <label className="glx-g-check"><input type="checkbox" checked={rule.enabled!==false}
              onChange={e => edit({...rule,enabled:e.currentTarget.checked})}/>启用</label>
            {!draft && active && <>
              <button type="button" title="复制后可改来源或触发" aria-label="复制手势" onClick={() =>
                remember({view,rule:structuredClone(active)})}><Copy />复制</button>
              <button type="button" aria-label="删除手势" title="删除手势" onClick={() => void apply(true,active)}><Trash2 /></button>
            </>}
            {onCode && <button type="button" disabled={!!draft} onClick={onCode}>源码</button>}
          </div>
          <small>写入原件的事件代码。运行中的程序如需重载，临时进度会清空。</small>
          <div className="glx-g-row glx-g-footer">
            {draft && <>
              <button type="button" aria-label="取消手势修改" onClick={() => remember()}><X /></button>
              <button type="button" className="glx-g-apply" disabled={scripted} onClick={() => void apply(true)}><Check />应用手势</button>
            </>}
            {onTry && <button type="button" disabled={scripted} title="进入试运行，亲自执行该手势" onClick={() =>
              void apply(true).then(ok => { if (ok) onTry() })}><Play />试走</button>}
          </div>
        </>}
        {!rule && <small>可选滑动、拖放、媒体、动画结束等触发。原程序中的其他监听保持不变。</small>}
      </fieldset>
      {!batch && !picking && errorNotice}
    </GestureContext.Provider>}
  </section>
}

function Branches({ rule, change }: {rule:GlxGesture;change(rule:GlxGesture):void}) {
  const { branches } = rule
  const apply = (next:GlxBranch[]) => change({...rule,branches:next})
  const otherwise = branches.length > 1 && !branches.at(-1)?.when?.length
  const ordered = otherwise ? branches.slice(0,-1) : branches
  const add = (feedback = false) => {
    const next = branches.slice()
    const index = feedback || !otherwise ? branches.length : branches.length - 1
    next.splice(index,0,feedback ? {actions:[{kind:'show'}]} :
      {when:[nextCondition(rule.trigger)],actions:[{kind:'page'}]})
    apply(next)
  }
  return <>
    {branches.map((branch,i) => {
      const fallback = otherwise && i===branches.length-1
      const update = (next:GlxBranch) => apply(branches.map((b,j) => j===i ? next : b))
      return <section className="glx-g-branch" key={i} aria-label={'分支 ' + (i+1)}>
        {branches.length>1 && <div className="glx-g-row">
          <strong>{fallback ? '否则 · 可再试' : '分支 ' + (i+1)}</strong>
          <SequenceButtons label="分支" index={i} length={ordered.length}
            move={fallback ? undefined : j => apply(reorder(branches,i,j))}
            remove={() => apply(branches.filter((_,j) => i!==j))}/>
        </div>}
        {!fallback && <ConditionFields branch={branch} update={update} trigger={rule.trigger}/>}
        <ActionFields branch={branch} update={update}/>
      </section>
    })}
    {!!branches[0]?.when?.length && <>
      <div className="glx-g-row">
        <button type="button" onClick={() => add()}><Plus />条件分支</button>
        {!otherwise && <button type="button" onClick={() => add(true)}><Plus />否则反馈</button>}
      </div>
      <small>按顺序执行首个符合条件的分支。{!otherwise && '都不符合时留在原处，可再次操作。'}</small>
    </>}
  </>
}
