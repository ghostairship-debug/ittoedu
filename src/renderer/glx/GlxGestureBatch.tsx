import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Crosshair, X } from 'lucide-react'
import type { GlxGesture } from '../../shared/html/v2/glxGesture'
import { triggerLabels, type AnimationDraft, type GestureView } from './glxGestureDraft'
import type { GlxGestureOptions } from './GlxGestureEditor'
import type { PickRole, PptStep } from './glxGesturePick'
import type { EditorHit } from './glxSourceEditing'

const timings = { parallel:'同时', after:'接续', step:'逐次单击' }
type Timing = keyof typeof timings
type Target = {key:string; timing:Timing; delay?:number} & ({rect:EditorHit['rect']} | {ppt:PptStep})
type Options = {base:GlxGesture; triggerBox?:EditorHit['rect']; targets:Target[]; preset?:'强调'|'显现'; timing:Timing; branch:number}
type Props = {
  view:GestureView; base:GlxGesture; frame?:HTMLIFrameElement|null; disabled:boolean; priorDraft?:boolean
  onPick:NonNullable<GlxGestureOptions['onPick']>; onChange(rule?:GlxGesture):void
  onApply():void; onCancel():void; error:ReactNode
}

// Keep the current trigger, conditions and later navigation intact. Insert
// the new group before the first action that would leave the current view.
function append({base,targets,preset='强调',branch}:Options):GlxGesture {
  const actions=base.branches[branch].actions.slice()
  if (actions.length===1 && actions[0].kind==='page' && !actions[0].target) actions.length=0
  const before=actions.findIndex(a=>['page','camera','back','outlet'].includes(a.kind))
  const effects=targets.map((item,i):AnimationDraft=>{
    const timing={delay:item.delay,parallel:i>0 && item.timing==='parallel',nextClick:i>0 && item.timing==='step'}
    if ('ppt' in item) return {kind:'pptStep',target:item.ppt.blockId,step:item.ppt.step,...timing}
    return {kind:'animate',element:item.key,preset,reveal:preset==='显现',...timing}
  })
  actions.splice(before<0 ? actions.length : before,0,...effects)
  return {...base,branches:base.branches.map((b,i)=>i===branch ? {...b,actions} : b)}
}

export function GlxGestureBatch({view,base:original,frame,disabled,onPick,onChange,onApply,onCancel,error,priorDraft}:Props) {
  const [options,set]=useState<Options>({base:original,targets:[],timing:'parallel',branch:0})
  const [role,pick]=useState<PickRole>('appearance')
  const [notice,warn]=useState('')
  const latest=useRef(options)
  const {base,targets,preset='强调',timing,branch,triggerBox}=options
  const canStep=base.trigger.kind==='click' && base.selector!=='body'
  const host=frame?.closest<HTMLElement>('.glx-live-host')
  function update(patch:Partial<Options>) {
    const next={...latest.current,...patch}
    set(next)
    latest.current=next
    warn('')
    onChange(next.targets.length ? append(next) : undefined)
  }
  function toggle(key:string,rect:EditorHit['rect']) {
    const {targets,timing}=latest.current
    update({targets:targets.some(x=>x.key===key) ? targets.filter(x=>x.key!==key) : [...targets,{key,rect,timing}]})
  }
  function addPpt(steps:PptStep[]) {
    const {targets,preset}=latest.current
    const next=targets.slice()
    for (const ppt of steps) {
      const key=JSON.stringify([ppt.blockId,ppt.step])
      if (!next.some(t=>t.key===key)) next.push({key,ppt,timing:'step'})
    }
    if (next.length===targets.length) { warn('该放映步骤已在列表中。'); return }
    update({targets:next,timing:'step',preset:preset ?? (targets.length ? '强调' : '显现')})
  }
  function adjust(index:number, patch:Partial<Pick<Target,'timing'|'delay'>>) {
    update({targets:targets.map((t,i)=>i===index ? {...t,...patch} : t)})
  }
  useLayoutEffect(()=>{
    if (disabled) return
    const escape=(e:KeyboardEvent)=>{
      if (e.key==='Escape') { e.stopPropagation(); e.preventDefault(); onCancel() }
    }
    window.addEventListener('keydown',escape,true)
    let stop:(()=>void)|undefined
    try {
      stop=onPick(item=>{
        const key=view.keyFor(item)
        if (!key || key==='body') { warn('请点原件中的文字、图片或控件。'); return }
        if (role==='trigger') {
          if (view.custom.has(key)) { warn('此触发物由自定义程序控制，请另选。'); return }
          // Retarget only the group being composed. Never move an existing
          // navigation or other actions to the new trigger along with it.
          const base=key===original.selector ? original : view.all.find(g=>g.selector===key && g.trigger.kind==='click')
          update({base:base ?? {selector:key,trigger:{kind:'click'},branches:[{actions:[]}]},branch:0,triggerBox:item.rect})
          pick('appearance')
        } else toggle(key,item.rect)
      },frame,role,priorDraft ? undefined : onCancel,
        canStep && role==='appearance' ? {multiple:true,accept:addPpt} : undefined)
    } catch (e) { warn(e instanceof Error ? e.message : '请稍后重试。') }
    return ()=>{stop?.();window.removeEventListener('keydown',escape,true)}
  },[view,frame,disabled,role,canStep])
  const trigger=base.trigger.kind
  const source=view.available.get(base.selector)
  const depends = targets.some(({key})=>key===base.selector ||
    view.available.get(key)?.node.address && source?.node.address &&
    view.available.get(key)!.node.address!.from<source.node.address.from &&
    view.available.get(key)!.node.address!.to>=source.node.address.to)
  const hidesControl=depends && preset==='显现' && ['click','dblclick','swipe','drop','drag'].includes(trigger)
  const choices=(Object.keys(timings) as Timing[]).filter(key=>key!=='step' || canStep)
  const title=(key:string)=>view.available.get(key)?.label ?? key
  const short=(key:string)=>title(key).split(' · ')[0]
  const caption=(item:Target)=>'ppt' in item ? 'PPT '+item.ppt.step+' · '+item.ppt.label : short(item.key)
  const hasPpt=targets.some(item=>'ppt' in item)
  const summary=triggerLabels[trigger]+' '+short(base.selector)+' → '+
    (hasPpt ? targets.map(t=>'ppt' in t ? 'PPT '+t.ppt.step : short(t.key)+' '+preset).join(' → ') :
      targets.length ? short(targets[0].key)+(targets.length>1 ? ' 等 '+targets.length+' 项' : '')+' '+preset : '点选对象')
  return <fieldset className="glx-g-batch" aria-label="多对象动画" disabled={disabled}>
    <div className="glx-g-row">
      <button type="button" aria-pressed={role==='trigger'} disabled={priorDraft} title={priorDraft ? '先完成手势草稿' : title(base.selector)}
        onClick={()=>pick('trigger')}>由谁触发</button>
      <button type="button" aria-pressed={role==='appearance'} onClick={()=>pick('appearance')}>让谁变化</button>
      <button type="button" className="glx-g-icon" aria-label="取消点选多对象" onClick={onCancel}><X/></button>
    </div>
    <div className="glx-g-row"><Crosshair/><strong role="status" title={summary}>{summary}</strong></div>
    {base.branches.length>1 && <select aria-label="加入分支" value={branch} onChange={e=>update({branch:+e.currentTarget.value})}>
      {base.branches.map((b,i)=><option value={i} key={i}>{b.when?.length?'分支 '+(i+1):'否则'}</option>)}
    </select>}
    <div className="glx-g-row">{hasPpt && <span>网页对象</span>}{(['强调','显现'] as const).map(value=>
      <button type="button" key={value} aria-pressed={preset===value} onClick={()=>update({preset:value})}>{value}</button>)}</div>
    <div className="glx-g-row">{choices.map(value=>
      <button type="button" key={value} aria-pressed={timing===value && targets.slice(1).every(t=>t.timing===value)}
        onClick={()=>update({timing:value,targets:targets.map(t=>({...t,timing:value}))})}>{timings[value]}</button>)}</div>
    <small>{role==='trigger' ? '点选实际响应区域，透明热区也可用。' :
      targets.length ? '按点选顺序播放，可逐项改节奏和延迟（秒）。' :
        (preset==='显现' ? '初始隐藏，触发后显现。' : '')+'按顺序点选可见对象，再点一次移除。'}</small>
    {!!targets.length && <div className="glx-g-chips">{targets.map((item,index)=>
      <div key={item.key} className="glx-g-row">
        <button type="button" title={'移除 '+('ppt' in item ? item.ppt.path+' · '+caption(item) : title(item.key))}
          onClick={()=>update({targets:targets.filter(t=>t.key!==item.key)})}>
          <span>{index+1} · {caption(item)}</span><X/></button>
        {index===0 ? <span>开始</span> : <select aria-label={'第 '+(index+1)+' 项开始方式'} value={item.timing}
          onChange={e=>adjust(index,{timing:e.currentTarget.value as Timing})}>
          {choices.map(t=><option value={t} key={t}>{t==='step' ? '再点' : timings[t]}</option>)}
        </select>}
        <input type="number" min="0" step=".1" aria-label={'第 '+(index+1)+' 项延迟（秒）'} value={item.delay ?? ''}
          placeholder="0" onChange={e=>adjust(index,{delay:e.currentTarget.value ? e.currentTarget.valueAsNumber : undefined})}/>
      </div>)}</div>}
    {error || <DismissibleError message={notice} onDismiss={()=>warn('')} />}
    {hidesControl && <small role="alert">请移除触发对象及其容器，否则隐藏后无法操作。</small>}
    <button type="button" className="glx-g-apply" disabled={!targets.length || hidesControl} onClick={onApply}>
      <Check/>应用动画{targets.length ? ' · '+targets.length+' 个对象' : ''}
    </button>
    {host && createPortal(<>
      {triggerBox && <div className="glx-batch-box glx-batch-trigger" style={{left:triggerBox.x,top:triggerBox.y,width:triggerBox.width,height:triggerBox.height}}>
        <span>触发</span>
      </div>}
      {targets.map((item,i)=>'rect' in item &&
        <div key={item.key} className="glx-batch-box" style={{left:item.rect.x,top:item.rect.y,width:item.rect.width,height:item.rect.height}}>
          <span>{i+1}</span>
        </div>)}
    </>,host)}
  </fieldset>
}
