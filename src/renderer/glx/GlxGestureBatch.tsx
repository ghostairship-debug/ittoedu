import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Crosshair, X } from 'lucide-react'
import type { GlxGesture } from '../../shared/html/v2/glxGesture'
import { triggerLabels, type AnimationDraft, type GestureView } from './glxGestureDraft'
import type { GlxGestureOptions } from './GlxGestureEditor'
import type { EditorHit } from './glxSourceEditing'

type Pick = {key:string; rect:EditorHit['rect']}
type Options = {targets:Pick[]; preset:'强调'|'显现'; timing:'parallel'|'after'|'step'; branch:number}
type Props = {
  view:GestureView; base:GlxGesture; frame?:HTMLIFrameElement|null; disabled:boolean
  onPick:NonNullable<GlxGestureOptions['onPick']>; onChange(rule?:GlxGesture):void
  onApply():void; onCancel():void; error:string
}

// Keep the current trigger, conditions and later navigation intact. Insert
// the new group before the first action that would leave the current view.
function append(base:GlxGesture,{targets,preset,timing,branch}:Options):GlxGesture {
  const actions=base.branches[branch].actions.slice()
  if (actions.length===1 && actions[0].kind==='page' && !actions[0].target) actions.length=0
  const before=actions.findIndex(a=>['page','camera','back','outlet'].includes(a.kind))
  const effects=targets.map(({key},i):AnimationDraft=>({
    kind:'animate', element:key, preset, reveal:preset==='显现',
    parallel:i>0 && timing==='parallel', nextClick:i>0 && timing==='step',
  }))
  actions.splice(before<0 ? actions.length : before,0,...effects)
  return {...base,branches:base.branches.map((b,i)=>i===branch ? {...b,actions} : b)}
}

export function GlxGestureBatch({view,base,frame,disabled,onPick,onChange,onApply,onCancel,error}:Props) {
  const [options,set]=useState<Options>({targets:[],preset:'强调',timing:'parallel',branch:0})
  const [notice,warn]=useState('')
  const latest=useRef(options)
  const {targets,preset,timing,branch}=options
  const host=frame?.closest<HTMLElement>('.glx-live-host')
  function update(patch:Partial<Options>) {
    const next={...latest.current,...patch}
    set(next)
    latest.current=next
    warn('')
    onChange(next.targets.length ? append(base,next) : undefined)
  }
  function toggle(key:string,rect:EditorHit['rect']) {
    const {targets}=latest.current
    update({targets:targets.some(x=>x.key===key) ? targets.filter(x=>x.key!==key) : [...targets,{key,rect}]})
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
        toggle(key,item.rect)
      },frame)
    } catch (e) { warn(e instanceof Error ? e.message : '请稍后重试。') }
    return ()=>{stop?.();window.removeEventListener('keydown',escape,true)}
  },[view,frame,disabled])
  const trigger=base.trigger.kind
  const source=view.available.get(base.selector)
  const depends = targets.some(({key})=>key===base.selector ||
    view.available.get(key)?.node.address && source?.node.address &&
    view.available.get(key)!.node.address!.from<source.node.address.from &&
    view.available.get(key)!.node.address!.to>=source.node.address.to)
  const hidesControl=depends && preset==='显现' && ['click','dblclick','swipe','drop','drag'].includes(trigger)
  return <fieldset className="glx-g-batch" aria-label="多对象动画" disabled={disabled}>
    <div className="glx-g-row"><Crosshair/><strong>{triggerLabels[trigger]} · {source?.label}</strong>
      <button type="button" aria-label="取消点选多对象" onClick={onCancel}><X/></button>
    </div>
    {base.branches.length>1 && <select aria-label="加入分支" value={branch} onChange={e=>update({branch:+e.currentTarget.value})}>
      {base.branches.map((b,i)=><option value={i} key={i}>{b.when?.length?'分支 '+(i+1):'否则'}</option>)}
    </select>}
    <div className="glx-g-row">{(['强调','显现'] as const).map(value=>
      <button type="button" key={value} aria-pressed={preset===value} onClick={()=>update({preset:value})}>{value}</button>)}</div>
    <div className="glx-g-row">{(['parallel','after','step'] as const).map(value=>
      value==='step' && (trigger!=='click' || base.selector==='body') ? null :
      <button type="button" key={value} aria-pressed={timing===value} onClick={()=>update({timing:value})}>
        {value==='step'?'逐次单击':value==='after'?'接续':'同时'}</button>)}</div>
    <small>{preset==='显现' ? '初始隐藏，触发后显现。' : ''}按顺序点选画面中的对象，再点一次移除。</small>
    {!!targets.length && <div className="glx-g-chips">{targets.map(({key,rect},index)=>
      <button key={key} type="button" onClick={()=>toggle(key,rect)}>{index+1} · {view.available.get(key)?.label}<X/></button>)}</div>}
    {(error || notice || hidesControl) && <small role="alert">{error || notice || '请移除触发对象及其容器，否则隐藏后无法操作。'}</small>}
    <button type="button" className="glx-g-apply" disabled={!targets.length || hidesControl} onClick={onApply}>
      <Check/>应用动画{targets.length ? ' · '+targets.length+' 个对象' : ''}
    </button>
    {host && createPortal(targets.map(({key,rect},i)=>
      <div key={key} className="glx-batch-box" style={{left:rect.x,top:rect.y,width:rect.width,height:rect.height}}>
        <span>{i+1}</span>
      </div>),host)}
  </fieldset>
}
