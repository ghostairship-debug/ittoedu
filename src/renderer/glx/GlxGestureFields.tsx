import { createContext, useContext, useId, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Crosshair, Minus, Plus } from 'lucide-react'
import type { GlxAction, GlxBranch, GlxCondition, GlxTrigger } from '../../shared/html/v2/glxGesture'
import { actionLabels, directions, media, nodeActions, triggerLabels, type AnimationDraft, type GestureView } from './glxGestureDraft'
import type { GlxGestureOptions } from './GlxGestureEditor'
import { GlxVariableFields } from './GlxVariableFields'
import type { PickRole, PptStep } from './glxGesturePick'
import { motionSequence } from './glxBehaviorMotion'
import type { EventEdit, EventSite } from '../../core/v2/glxEventSource'

type Choice = { key: string; label: string }
type Environment = Pick<GlxGestureOptions, 'cameras' | 'states' | 'cells' | 'variables'> & {
  view: GestureView; pages: readonly {id:string; title:string}[]; pageId:string
  selector?:string; canStep:boolean
  pick?(id:string, change:(key:string) => void, role?:PickRole): void
  pickPpt?(id:string, change:(item:PptStep) => void): void
  pickPage?(id:string, change:(key:string) => void): void
  picking?: string
}
export const GestureContext = createContext<Environment | null>(null)
const options = (labels: Record<string, string>) => Object.entries(labels).map(([key, label]) => ({ key, label }))

function Select<T extends string = string>({ label, value = '', choices, change, empty, disabled }: {
  label: string; value?: string; choices: readonly Choice[]; change(key: T): void; empty?: string; disabled?: boolean
}) {
  return <select aria-label={label} value={value} disabled={disabled} title={choices.find(c => c.key === value)?.label || label}
    onChange={e => change(e.currentTarget.value as T)}>
    {(!value || empty) && <option value="" disabled={!empty}>{empty || '请选择…'}</option>}
    {value && !choices.some(c => c.key === value) && <option disabled value={value}>已失效 · {value}</option>}
    {choices.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
  </select>
}

export function GestureTarget({ label, value, change, allowPage = false, page = false, empty, filter, role }: {
  label: string; value?: string; change(key:string):void
  role?: PickRole
  allowPage?: boolean; page?: boolean; empty?: string; filter?(tag:string, attributes:Record<string,string>):boolean
}) {
  const id = useId(), env = useContext(GestureContext)!
  const pick = page ? env.pickPage : env.pick
  const choices = page ? env.pages.map((p, i) => ({ key:p.id, label:(i+1) + ' · ' + p.title })) :
    env.view.entries.filter(e => (allowPage || e.key !== 'body') && (!filter || filter(e.node.name, e.node.attributes)))
  return <div className="glx-g-row">
    <Select label={label} value={value} choices={choices} change={change} empty={empty} />
    {pick && <button type="button" className="glx-g-icon" aria-pressed={env.picking === id} aria-label={'点选' + label}
      title={page ? '在页带点目标页' : '在画面上点选' + label} onClick={() => pick(id, key => {
        if (!choices.some(item => item.key === key)) throw new Error('请点选可用的' + label + '。')
        change(key)
      },role)}><Crosshair /></button>}
  </div>
}

function Name({ label, value, change }: { label:string; value?:string; change(value:string):void }) {
  return <input type="text" value={value ?? ''} placeholder={label} aria-label={label}
    onChange={e => change(e.currentTarget.value)} />
}

export function ProgramFields({ site, edit }: { site: EventSite; edit(patch?: EventEdit, staging?: boolean): void }) {
  const { view, cameras } = useContext(GestureContext)!
  const label = triggerLabels[site.event as GlxTrigger['kind']] || site.event
  const change = (target: string) => edit({ target })
  const classes = site.classTarget && new Set([site.id!,
    ...view.entries.flatMap(e => e.node.attributes.class?.split(/\s+/) ?? []),
    ...view.tree.rules.flatMap(rule => Array.from(rule.selector.matchAll(/\.([\w\u0080-\uffff-]+)/g), m => m[1]))])
  return <div className="glx-g-entry">
    <small>{label}{site.condition && ' · ' + site.condition}{site.shared && ' · 共用动作，' + site.shared + ' 处同步修改'}</small>
    {classes ? <div className="glx-g-row">
      <span title={site.classTarget}>{site.method === 'toggle' ? '切换类' : site.method === 'add' ? '添加类' : '移除类'}</span>
      <Select label="样式类" value={site.id} choices={[...classes].filter(Boolean).map(key => ({ key, label: key }))} change={change} />
    </div> : !site.write || !site.id ? <small>{site.id ? '程序动作 · ' + site.id : '由程序决定去向'}</small>
      : site.method === 'camera' ? <Select label="程序目标镜头" value={site.id}
        choices={(cameras ?? []).map(c => ({ key:c.id, label:c.name || c.title || c.id }))} change={change} />
      : <GestureTarget label="程序目标页" page value={site.id} change={change}/>}
    {site.write && (['threshold','waitMs'] as const).map(key => site[key] !== undefined &&
      <label key={key + site[key]} className="glx-g-row">{key === 'waitMs' ? '等待（毫秒）' : '条件阈值'}
        <input type="number" step="any" min={key === 'waitMs' ? 0 : undefined} defaultValue={site[key]}
          onChange={e => {
            const { valueAsNumber: value, validity } = e.currentTarget
            edit(Number.isFinite(value) && validity.valid && value !== site[key] ? { [key]:value } : undefined, true)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') e.currentTarget.value = String(site[key])
            if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() }
          }}
          onBlur={e => {
            const input = e.currentTarget
            if (!input.value || !input.validity.valid) input.value = String(site[key])
            edit(input.valueAsNumber === site[key] ? undefined : { [key]:input.valueAsNumber })
          }}/>
      </label>)}
    {site.sharedThreshold && <small>两个分支共用此阈值，修改会同时影响两条路径。</small>}
  </div>
}

function MotionName({ action, value, change }: {
  action?:AnimationDraft; value?:string; change(value:string):void
}) {
  const { view, selector }=useContext(GestureContext)!
  const names=view.animations(action?.element || selector)
  return <select aria-label={action ? '动画名' : '结束的动画名'} value={action?.preset ? '@'+action.preset : value ?? ''}
    onChange={e=>change(e.currentTarget.value)}>
    <option value="" disabled={!!action}>{action?'选择效果…':'任意动画结束'}</option>
    {action && <><option value="@强调">新增 · 强调</option><option value="@显现">新增 · 显现</option></>}
    {value && !names.includes(value) && <option disabled value={value}>原件已有 · {value}</option>}
    {names.map(name => {
      const steps=/^(enter|pulse)Action\d+/.test(name) && motionSequence(view.tree.rules,name)
      return <option key={name} value={name}>{steps ? steps.map(part=>part.join(' + ')).join(' → ')+' · ' : ''}{name}</option>
    })}
  </select>
}

function StateField({ value, local, change }: { value?:string; local?:boolean; change(key:string):void }) {
  const {states, pages, pageId} = useContext(GestureContext)!
  const choices = (states ?? []).filter(s => !local || s.pageId === pageId).map(s => ({
    key: s.id, label: local ? s.name : (pages.find(p => p.id === s.pageId)?.title ?? s.pageId) + ' · ' + s.name,
  }))
  const localCopy = states?.find(s => s.pageId === pageId && value && s.sourceIds?.includes(value))
  return choices.length ? <Select label={local ? '触发状态' : '目标状态'} value={localCopy?.id ?? value} choices={choices} change={change} />
    : <small>{local ? '请先为本页添加状态。' : '请先为目标页添加状态。'}</small>
}

export function TriggerFields({ trigger: t, change, conflict }: {
  trigger: GlxTrigger; change(next:GlxTrigger):void; conflict:boolean
}) {
  const choices = options(triggerLabels).filter(c => !conflict || !['click','dblclick'].includes(c.key))
  return <>
    <div className="glx-g-row"><span>触发</span>
      <Select<GlxTrigger['kind']> label="触发方式" value={t.kind} choices={choices}
        change={kind => change({ kind, ...(kind === 'swipe' && {direction:'left'}),
          ...(kind === 'time' && {seconds:1}), ...(kind === 'drop' && {target:''}) })} />
      {t.kind === 'swipe' && <Select<GlxTrigger['direction'] & string> label="滑动方向" value={t.direction}
        choices={options(directions)} change={direction => change({ ...t, direction })} />}
      {t.kind === 'time' && <><input type="number" aria-label="媒体时间（秒）" min="0" step=".1"
        value={t.seconds ?? ''} onChange={e => change({ ...t, seconds:e.currentTarget.valueAsNumber })} />秒</>}
    </div>
    {t.kind === 'drop' && <>
      {t.target !== undefined && <GestureTarget label="拖放目标" role="trigger" value={t.target}
        change={target => change({ ...t, target })} />}
      <label className="glx-g-check"><input type="checkbox" checked={t.target === undefined}
        onChange={e => change(e.currentTarget.checked ? {kind:'drop'} : {kind:'drop', target:''})} />拖错时反馈</label>
      <small>{t.target === undefined ? '没有命中任何匹配目标时执行。' : '仅落在指定对象上才执行，落空可重试。'}</small>
    </>}
    {t.kind === 'animationend' && <MotionName value={t.name} change={name => change({ ...t, name:name || undefined })} />}
    {t.kind === 'event' && <Name label="接收的事件名" value={t.name} change={name => change({ ...t, name })} />}
    {t.kind === 'state' && <StateField local value={t.name} change={name => change({ ...t, name })}/>}
    {t.kind === 'drag' && <small>拖动期间持续触发。可按横向进度或位移设置条件。</small>}
  </>
}

export function SequenceButtons({ label, index, length, move, remove }: {
  label:string; index:number; length:number; move?(to:number):void; remove():void
}) {
  const button = (verb:string, icon:ReactNode, run:()=>void, disabled=false) =>
    <button type="button" className="glx-g-icon" title={verb + label} aria-label={verb + label + (index+1)}
      disabled={disabled} onClick={run}>{icon}</button>
  return <>
    {move && length > 1 && button('上移', <ArrowUp />, () => move(index-1), !index)}
    {move && length > 1 && button('下移', <ArrowDown />, () => move(index+1), index===length-1)}
    {button('移除', <Minus />, remove)}
  </>
}

export function reorder<T>(values:T[], index:number, to:number) {
  const next = values.slice()
  next.splice(to, 0, ...next.splice(index, 1))
  return next
}

function ActionField({ item:a, change }: { item:AnimationDraft; change(next:AnimationDraft):void }) {
  const { cameras, pageId, selector, view, pickPpt, picking, variables } = useContext(GestureContext)!
  const id = useId()
  const target = (value:string) => change({ ...a, target:value })
  if (a.kind === 'setVariable' || a.kind === 'addVariable' || a.kind === 'clearVariable') return <GlxVariableFields
    variables={variables} mode={a.kind} item={{name:a.target ?? '',value:a.value === undefined ? '' : a.value}}
    change={({name,value}) => change({...a,target:name,...(a.kind !== 'clearVariable' && {value})})}/>
  if (a.kind==='pptStep') return <div className="glx-g-row">
    <strong title={a.target}>{a.target ? a.target+' · 第 '+a.step+' 步' : '点选单页 PPT 步骤'}</strong>
    {pickPpt && <button type="button" className="glx-g-icon" aria-label="点选 PPT 放映步骤" aria-pressed={picking===id}
      onClick={()=>pickPpt(id,item=>change({...a,target:item.blockId,step:item.step}))}><Crosshair/></button>}
  </div>
  if (a.kind === 'page') return <GestureTarget label="目标页" page value={a.target} change={target} />
  if (a.kind === 'state') return <StateField value={a.target} change={target}/>
  if (a.kind === 'camera') {
    const choices = (cameras || []).filter(c => c.pageId === pageId).map(c => ({key:c.id,label:c.name || c.title || c.id}))
    return choices.length ? <Select label="目标镜头" value={a.target} choices={choices} change={target} />
      : <small>请先在本页创建镜头。</small>
  }
  if (nodeActions.has(a.kind)) return <GestureTarget label="动作对象" value={a.target} change={target}
    filter={a.kind === 'play' || a.kind === 'pause' || a.kind === 'togglePlayback' ? media : undefined} />
  if (a.kind === 'back') return <small>没有访问记录时留在本页。</small>
  if (a.kind === 'animate') return <>
    <GestureTarget label="动画对象" value={a.element} empty="触发对象" change={element => change({ ...a, element:element || undefined,
      target:a.target && view.animations(element || selector).includes(a.target) ? a.target : undefined })}/>
    <MotionName action={a} value={a.target} change={key => {
      const preset = key==='@强调' ? '强调' : key==='@显现' ? '显现' : undefined
      change({...a,preset,target:preset ? undefined : key,reveal:preset ? preset==='显现' : a.reveal})
    }}/>
  </>
  return <Name value={a.target} change={target} label={a.kind === 'outlet' ? '出口名' : '发送的事件名'} />
}

export function ActionFields({ branch, update }: { branch: GlxBranch; update(next:GlxBranch):void }) {
  const {canStep}=useContext(GestureContext)!
  const apply = (actions:GlxAction[]) => update({ ...branch, actions:actions.map((item,i)=>
    !i && (item.parallel || item.nextClick) ? {...item,parallel:false,nextClick:false} : item) })
  return <>
    {branch.actions.map((a,i) => {
      const change = (next:GlxAction) => apply(branch.actions.map((item,j) => j === i ? next : item))
      return <div key={i} className="glx-g-action">
        <div className="glx-g-row">
          <span>{i+1}</span>
          <Select<GlxAction['kind']> label="执行动作" choices={options(actionLabels)} value={a.kind} change={kind => change({
            kind, ...(kind === 'addVariable' ? {value:1} : kind === 'setVariable' ? {value:''} : {})
          })} />
          <SequenceButtons index={i} label="动作" length={branch.actions.length}
            move={to => apply(reorder(branch.actions,i,to))}
            remove={() => apply(branch.actions.filter((_,j) => j !== i))} />
        </div>
        <ActionField item={a} change={change} />
        {(i>0 || ['animate','show'].includes(a.kind)) && <div className="glx-g-row">
          {i>0 && <Select label={'动作时机'+(i+1)} value={a.nextClick?'next':a.parallel?'parallel':'after'}
            choices={options(canStep ? {after:'接续',parallel:'同时',next:'再次单击'} : {after:'接续',parallel:'同时'})}
            change={key=>change({...a,parallel:key==='parallel',nextClick:key==='next'})}/>}
          {['animate','show'].includes(a.kind) && <label className="glx-g-check" title="在触发之前隐藏这个对象">
            <input type="checkbox" checked={!!a.reveal} onChange={e=>change({...a,reveal:e.currentTarget.checked})}/>初始隐藏</label>}
        </div>}
        <details open={a.disabled || !!a.delay || undefined}>
          <summary>{a.disabled ? '已停用' : a.delay ? '延迟 ' + a.delay + ' 秒' : '延迟与停用'}</summary>
          <div className="glx-g-row">
            <label>延迟<input type="number" aria-label="延迟（秒）" value={a.delay ?? 0}
              min="0" step=".1" onChange={e => change({ ...a, delay:e.currentTarget.valueAsNumber })} /></label>
            <label className="glx-g-check"><input type="checkbox" checked={!!a.disabled}
              onChange={e => change({ ...a, disabled:e.currentTarget.checked })}/>停用</label>
          </div>
        </details>
      </div>
    })}
    <button type="button" onClick={() => apply([...branch.actions, {kind:'page'}])}>
      <Plus />{branch.actions.length ? '追加动作' : '添加动作'}
    </button>
  </>
}

const sources = { value:'表单值', checked:'勾选结果', text:'对象文字', event:'事件参数', cell:'公开读数',variable:'共享变量' }
const comparisons = { '==':'等于', '!=':'不等于', '>':'大于', '>=':'大于等于', '<':'小于', '<=':'小于等于' }
export function nextCondition(trigger:GlxTrigger): GlxCondition {
  return trigger.kind === 'drag' ? { source:'event', target:'progress', op:'>=', value:.5 }
    : { source:'value', target:'', op:'==', value:'' }
}
export function ConditionFields({ branch, update, trigger }: {branch:GlxBranch;update(next:GlxBranch):void;trigger:GlxTrigger}) {
  const env = useContext(GestureContext)!
  const when = branch.when || []
  const apply = (list:GlxCondition[]) => update({ ...branch, when:list.length ? list : undefined })
  return <>
    {when.length > 1 && <Select<'all' | 'any'> label="条件组合" choices={options({ all:'全部满足', any:'任一满足' })}
      value={branch.match || 'all'} change={match => update({ ...branch, match })} />}
    {when.map((c,i) => {
      const change = (next:GlxCondition) => apply(when.map((x,j) => j===i ? next : x))
      const checked = c.source==='checked'
      const numeric = typeof c.value === 'number'
      return <div className="glx-g-condition" key={i}>
        <div className="glx-g-row">
          <Select<GlxCondition['source']> label="条件来源" value={c.source} choices={options(sources)} change={source =>
            change({ source, target: source==='event' ? trigger.kind==='drag' ? 'progress' : 'value' : '',
              op:'==', value:source==='checked' ? true : source==='cell' ? 0 : '' })}/>
          <SequenceButtons index={i} label="条件" length={when.length} remove={() => apply(when.filter((_,j) => j!==i))} />
        </div>
        {c.source === 'variable' ? <GlxVariableFields variables={env.variables} op={c.op} item={{name:c.target,value:c.value}}
          change={({name,value,op}) => change({...c,target:name,value,op:op!})}/> : <>
        {c.source === 'event' ? trigger.kind === 'drag'
          ? <Select label="拖动参数" value={c.target} choices={options({ progress:'横向进度（0–1）',x:'横坐标',y:'纵坐标',dx:'横向位移',dy:'纵向位移' })}
            change={target => change({ ...c,target })}/> : <Name label="事件参数名" value={c.target} change={target => change({ ...c,target })}/>
          : c.source === 'cell' ? <CellField item={c} cells={env.cells} change={change} />
          : <GestureTarget label="条件对象" role="trigger" value={c.target} change={target => change({ ...c,target })}
            filter={(tag,a) => checked ? tag==='input' && ['checkbox','radio'].includes(a.type) :
              c.source==='value' ? ['input','select','textarea','output','progress','meter'].includes(tag) : true} />}
        <div className="glx-g-row">
          <Select<GlxCondition['op']> label="比较方式" value={c.op} choices={options(comparisons).slice(0, checked ? 2 : 6)}
            change={op => change({ ...c,op,value:['==','!='].includes(op) ? c.value : Number(c.value) || 0 })}/>
          {checked ? <Select label="是否勾选" value={String(c.value)} choices={options({true:'已勾选',false:'未勾选'})}
            change={v => change({ ...c,value:v==='true' })} /> :
            <input type={numeric ? 'number' : 'text'} aria-label="比较值" placeholder="比较值" value={String(c.value)}
              onChange={e => change({ ...c,value:numeric ? e.currentTarget.valueAsNumber : e.currentTarget.value })}/>}
        </div>
        </>}
      </div>
    })}
    <button type="button" onClick={() => apply([...when, nextCondition(trigger)])}><Plus />{when.length?'追加条件':'添加条件'}</button>
  </>
}

function CellField({ item, cells, change }: {item:GlxCondition; cells:GlxGestureOptions['cells']; change(c:GlxCondition):void}) {
  if (!cells?.length) return <small>当前没有公开读数，请先开放需要引用的原格。</small>
  const index = cells.findIndex(c => c.target === item.target && c.sheet === item.sheet &&
    (c.occurrence ?? 0) === (item.occurrence ?? 0))
  return <Select label="公开读数" value={item.target ? String(index) : ''}
    choices={cells.map((cell,i) => ({key:String(i),label:cell.label}))} change={key => {
      const {target,sheet,occurrence}=cells[Number(key)]
      change({...item,target,sheet,occurrence})
    }} />
}
