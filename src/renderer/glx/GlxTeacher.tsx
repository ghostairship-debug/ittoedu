import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { mountTeacher, teacherLabels, type TeacherButton, type TeacherSetup } from '../../shared/workbench/glxTeacher'

const defaults: TeacherSetup = {theme:'dark',corner:'right',collapsed:false,buttons:['previous','next','jump','home','back']}

export function TeacherSettings({ deck, disabled, apply }: {
  deck: ProjectData['deck']; disabled?:boolean; apply:(setup:TeacherSetup|null)=>void
}) {
  const [setup,edit] = useState<TeacherSetup>()
  const dialog = useRef<HTMLDialogElement>(null)
  const close = () => edit(undefined)
  useEffect(() => {
    if (!setup || !dialog.current || dialog.current.open) return
    if (dialog.current.showModal) dialog.current.showModal()
    else dialog.current.open = true
  },[!!setup])
  return <>
    <button type="button" disabled={disabled} aria-pressed={!!deck.teacher}
      onClick={()=>edit(deck.teacher ?? defaults)}>教师台</button>
    {setup && createPortal(<dialog ref={dialog} aria-label="教师控制台设置" onCancel={close}
      style={{maxWidth:'min(420px,90vw)',border:'1px solid var(--border)',borderRadius:12,
        color:'var(--text-primary)',background:'var(--panel-bg)',padding:18}}>
      <h3>教师控制台</h3>
      <p>试运行和网页交付时悬浮显示。拖动把手可临时移动。</p>
      <div style={{display:'grid',gap:12}}>
        <div style={{display:'flex',flexWrap:'wrap',gap:10}}>
          {(Object.keys(teacherLabels) as TeacherButton[]).map(key=><label key={key}>
            <input type="checkbox" checked={setup.buttons.includes(key)} onChange={e=>edit({...setup,
              buttons:e.target.checked?[...setup.buttons,key]:setup.buttons.filter(x=>x!==key)})}/>{teacherLabels[key]}
          </label>)}
        </div>
        <small>重播、跳过用于讲解路线。交付时勾选讲解路线即可使用。</small>
        <div style={{display:'flex',gap:10}}>
          <select aria-label="教师台位置" value={setup.corner} onChange={e=>edit({...setup,corner:e.target.value as TeacherSetup['corner']})}>
            <option value="right">右下角</option><option value="left">左下角</option><option value="top">右上角</option>
          </select>
          <select aria-label="教师台样式" value={setup.theme} onChange={e=>edit({...setup,theme:e.target.value as TeacherSetup['theme']})}>
            <option value="light">浅色</option><option value="dark">深色</option><option value="blue">蓝色</option>
          </select>
          <label><input type="checkbox" checked={setup.collapsed} onChange={e=>edit({...setup,collapsed:e.target.checked})}/>默认收起</label>
        </div>
        <label><input type="checkbox" checked={!setup.pages} onChange={e=>edit({...setup,
          pages:e.target.checked ? undefined : deck.pages.map(p=>p.id)})}/>全稿显示</label>
        {setup.pages && <div style={{maxHeight:'24vh',overflow:'auto'}}>
          {deck.pages.map((page,i)=><label key={page.id} style={{display:'block'}}>
            <input type="checkbox" checked={setup.pages!.includes(page.id)} onChange={e=>edit({...setup,
              pages:e.target.checked?[...setup.pages!,page.id]:setup.pages!.filter(x=>x!==page.id)})}/>
            {i+1} · {page.title}
          </label>)}
        </div>}
        <div style={{display:'flex',gap:8}}>
          {deck.teacher && <button onClick={()=>{apply(null);close()}}>移除教师台</button>}
          <button onClick={()=>edit(defaults)}>恢复默认</button>
          <button onClick={close}>取消</button>
          <button disabled={!setup.buttons.length || setup.pages?.every(id=>!deck.pages.some(p=>p.id===id))}
            onClick={()=>{apply(setup);close()}}>应用</button>
        </div>
      </div>
    </dialog>,document.body)}
  </>
}

export function GlxTeacher({root,deck,pageId,disabled,act}:{
  root: RefObject<HTMLElement|null>; deck:ProjectData['deck']; pageId:string
  disabled?:Partial<Record<TeacherButton,boolean>>
  act:(key:TeacherButton,page?:string)=>void
}) {
  const latest = useRef(act)
  latest.current = act
  const panel = useRef<ReturnType<typeof mountTeacher>>(undefined)
  useEffect(()=>{
    const host = root.current?.querySelector<HTMLElement>('.glx-sheet')
    if (!host || !deck.teacher) return
    const current = panel.current = mountTeacher(host,deck.teacher,deck.pages,teacherLabels,(...args)=>latest.current(...args))
    return ()=>{current.dispose();panel.current=undefined}
  },[deck,root])
  useEffect(()=>{panel.current?.show(pageId,disabled)},[deck,pageId,disabled?.previous,disabled?.next,disabled?.replay,disabled?.skip])
  return null
}
