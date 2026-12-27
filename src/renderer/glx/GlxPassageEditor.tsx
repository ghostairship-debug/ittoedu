import { useLayoutEffect, useReducer, useRef, useState, type PointerEvent } from 'react'
import { Check, CornerDownLeft, GripVertical, MousePointer2, Redo, Undo, X } from 'lucide-react'
import { EditorView } from 'prosemirror-view'
import type { EditorState } from 'prosemirror-state'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { TextRunStyle } from '../../shared/contracts/native-v1/types'
import { reconcilePassageExtras } from '../../shared/html/v2/glxPassage'
import { QuickBarButton, QuickBarSeparator, SelectionQuickBar } from '../editing/quickbar/SelectionQuickBar'
import type { QuickBarBounds } from '../editing/quickbar/placeQuickBar'
import { TextFormatControls } from '../editing/quickbar/TextFormatControls'
import { GlxArticleLayout } from './GlxArticleLayout'
import { watchGlxToolBounds } from './GlxInlineBar'
import { GlxPassageTools } from './GlxPassageTools'
import { history, moveParagraph, passageClipboard, passageFormat, record, startPassage, stylePassage, togglePassage } from './glxPassageCommands'
import { passageAt, passageRange, passageSelection, passageSource, splitPassage } from './glxPassageSource'
import { useGlxPassageReference } from './useGlxAiFocus'
import type { EditorHit } from './glxSourceEditing'
import type { InlinePlacement } from './glxInlineTarget'
import './glxPassageEditor.css'

export function passageDraft(placement:InlinePlacement,hit:EditorHit,end?:{clientX:number;clientY:number},files?:ProjectData['files']) {
  const article = passageAt(placement.source,hit,files && { path:placement.path, files })
  if (!article) return
  if (article.restricted) hit={...hit,passage:{...hit.passage!,rows:article.rows,active:article.active}}
  const dispatch = {run:(_action:'undo'|'redo'|'finish'|'cancel') => {}}
  const session=startPassage(article,placement.source,action => dispatch.run(action))
  return {placement,hit,session,dispatch,end}
}
export type PassageDraft = NonNullable<ReturnType<typeof passageDraft>>
type Props = {
  draft:PassageDraft; project:ProjectData; busy:boolean; onSubmit():Promise<boolean>; onCancel():void
  onDirty(value:boolean):void; onError(message:string):void
}
type Box = {bounds:QuickBarBounds;anchor:DOMRect;top:number;index:number}
export function GlxPassageEditor(props:Props) {
  const {draft,busy,project,onSubmit,onCancel}=props
  const {placement:p,session:s,hit}=draft, {geometry:g}=s.article
  const ref=useRef<HTMLDivElement>(null), mount=useRef<HTMLDivElement>(null), active=useRef<EditorView>(null)
  const current=useRef(props)
  current.current=props
  const [,update]=useReducer(i=>i+1,0)
  const [box,position]=useState<Box>(), [drag,drop]=useState<{to:number;top:number}>()
  const reference=useGlxPassageReference(p.path)
  const top=Math.max(0,g.top)
  const style={left:p.left+g.left,top:p.top+top,width:g.width,background:g.background,
    maxHeight:Math.max(42,p.frame.clientHeight-top),minHeight:Math.min(g.bottom-top,p.frame.clientHeight-top)}
  const select=(from:number,to=from) => {
    const view=active.current!
    view.dispatch(view.state.tr.setSelection(passageSelection(view.state.doc,from,to)).scrollIntoView())
    view.focus()
  }
  useLayoutEffect(() => {
    const outer=ref.current!, root=mount.current!
    let next=0
    function measure() {
      if (!readBounds || !active.current) return
      const index=Math.min(s.state.selection.$from.index(0),view.dom.children.length-1)
      const child=view.dom.children[index] as HTMLElement | undefined
      if (!child) return
      const at=view.coordsAtPos(s.state.selection.head)
      const anchor = new DOMRect(at.left,at.top,Math.max(1,at.right-at.left),at.bottom-at.top)
      position({bounds:readBounds(),anchor,index,top:child.offsetTop})
    }
    const schedule=() => { cancelAnimationFrame(next); next=requestAnimationFrame(measure) }
    const reflect = (state:EditorState,changed:boolean) => {
      s.state=state
      if (changed) {
        s.source=passageSource(state.doc,s.article).source
        current.current.onDirty(s.source!==p.source || s.composing)
      }
      view.updateState(state)
      schedule()
      update()
    }
    // Chromium can deliver selectionchange after the next input or the
    // editor's post-focus selection restore. Commit keyboard navigation
    // while its real range is still available, including backward ranges.
    const syncSelection=(editor:EditorView,event:KeyboardEvent|InputEvent) => {
      const sel=window.getSelection()
      if (!event.isComposing && !s.composing && sel?.anchorNode && sel.focusNode &&
        editor.dom.contains(sel.anchorNode) && editor.dom.contains(sel.focusNode)) {
        const anchor=editor.posAtDOM(sel.anchorNode,sel.anchorOffset)
        const head=editor.posAtDOM(sel.focusNode,sel.focusOffset)
        if (anchor!==editor.state.selection.anchor || head!==editor.state.selection.head)
          editor.dispatch(editor.state.tr.setSelection(passageSelection(editor.state.doc,anchor,head)))
      }
      return false
    }
    const view:EditorView = new EditorView(root,{
      state:s.state,editable:()=>!current.current.busy,
      attributes:{role:'textbox','aria-multiline':'true','aria-label':'画内正文',spellcheck:'false'},
      dispatchTransaction(tr) { record(s,tr); reflect(s.state.apply(tr),tr.docChanged) },
      handleDOMEvents:{
        ...passageClipboard(),
        keydown:(editor,event)=>(event.key==='Enter' || event.ctrlKey || event.metaKey) && syncSelection(editor,event),
        keyup:(editor,event)=>/^(Home|End|Arrow(Left|Right|Up|Down))$/.test(event.key) && syncSelection(editor,event),
        beforeinput:(editor,event)=>event.inputType==='insertText' && syncSelection(editor,event),
        compositionstart:()=>{ s.composing=true; current.current.onDirty(true); update(); return false },
        compositionend:()=>{ s.composing=false; current.current.onDirty(s.source!==p.source); update(); return false },
      },
    })
    active.current=view
    draft.dispatch.run=action => {
      if (s.composing || current.current.busy) return
      if (action==='finish') { void current.current.onSubmit(); return }
      if (action==='cancel') { current.current.onCancel(); return }
      const state=history(s,action)
      if (state) { reflect(state,true); view.focus() }
    }
    outer.scrollTop=s.scrollTop ?? Math.max(0,-g.top)
    view.focus()
    if (draft.end) {
      const loc=view.posAtCoords({left:draft.end.clientX,top:draft.end.clientY})
      if (loc) select(s.article.focus,loc.pos)
      draft.end=undefined
    }
    const wheel=(event:WheelEvent) => { if (!event.ctrlKey && !event.metaKey) event.stopPropagation() }
    outer.addEventListener('wheel',wheel)
    const scroll=() => { s.scrollTop=outer.scrollTop; schedule() }
    outer.addEventListener('scroll',scroll)
    const outside=(event:globalThis.PointerEvent) => {
      const target=event.target
      if (!(target instanceof Element) || outer.contains(target) || target.closest('.selection-quick-bar,.glx-passage-panel')) return
      if (!s.composing && !current.current.busy) void current.current.onSubmit()
    }
    document.addEventListener('pointerdown',outside,true)
    const resize=new ResizeObserver(schedule)
    const viewport=outer.closest('.glx-surface-viewport')
    const readBounds=viewport && watchGlxToolBounds(viewport,resize)
    resize.observe(outer)
    schedule()
    return () => {
      outer.removeEventListener('scroll',scroll)
      outer.removeEventListener('wheel',wheel)
      document.removeEventListener('pointerdown',outside,true)
      resize.disconnect()
      cancelAnimationFrame(next)
      active.current=null
      view.destroy()
    }
  },[draft])
  useLayoutEffect(()=>{active.current?.setProps({editable:()=>!busy})},[busy])
  const range=passageRange(s.state,s.article)
  const format=passageFormat(s.state)
  const patch=(x:TextRunStyle) => active.current?.dispatch(stylePassage(s.state,x))
  const locate=(from:number) => {
    const item=range.paragraphs.find(x=>x.from<=from && x.to>from)
    if (!item) {
      s.reveal=from
      void onSubmit().finally(()=>{s.reveal=undefined})
      return
    }
    select(item.start)
  }
  function displaySource(source:string) {
    // Reproject an inline formula or comment into the same paragraph session.
    const original=hit.passage!
    const rows=s.state.doc.content.content.map((node,i) => ({
      ...original.rows[node.attrs.row ?? original.active],index:original.rows[0].index+i,
      name:node.attrs.tag,id:node.attrs.row===null ? '' : original.rows[node.attrs.row].id,
    }))
    const index=rows[0].index
    const path=hit.path.slice()
    while (path.length && path.at(-1)?.name!==original.rows[original.active].name) path.pop()
    path[path.length-1]={name:rows[0].name,id:rows[0].id,index,className:''}
    const next=passageAt(source,{...hit,path,text:undefined,passage:{rows,active:0,ordinal:-1,offset:0}},{path:p.path,files:project.files})
    if (!next || next.before!==s.article.before || next.after!==s.article.after) return false
    const tr=s.state.tr.replaceWith(0,s.state.doc.content.size,next.model.content).setMeta('paragraph',true).setMeta('passageTool',source)
    tr.setSelection(passageSelection(tr.doc,s.state.selection.from))
    active.current?.dispatch(tr)
    active.current?.focus()
    return true
  }
  async function write(source:string,layout=false) {
    if (busy || s.composing || s.source!==range.source) throw new Error('正在输入或选区已变化，请重新核对。')
    const saved = reconcilePassageExtras(s.noteSource,source,s.source)
    if (!layout && displaySource(saved)) return
    // New programs and layout changes must be displayed by the actual original.
    s.pendingSource=saved
    try { if (!await onSubmit()) throw new Error('尚未提交。请检查当前原件。') }
    finally { s.pendingSource=undefined }
  }

  function handle(event:PointerEvent<HTMLButtonElement>) {
    if (!box || busy || s.composing) return
    event.preventDefault()
    const view=active.current!, grip=event.currentTarget, {index}=box
    grip.setPointerCapture(event.pointerId)
    // Expose the destination paragraphs before the first pointer move.
    // A click still selects the paragraph without displaying a drop line.
    drop({to:-1,top:0})
    const controller=new AbortController(), {signal}=controller
    let destination=-1
    const move=(e:globalThis.PointerEvent) => {
      if (Math.abs(e.clientY-event.clientY)<4 && destination<0) return
      const children=Array.from(view.dom.children) as HTMLElement[]
      const before=children.find(el=>{const r=el.getBoundingClientRect();return e.clientY<r.top+r.height/2})
      destination=before ? children.indexOf(before) : children.length
      drop({to:destination,top:before?.offsetTop ?? view.dom.offsetHeight})
    }
    grip.addEventListener('pointermove',move,{signal})
    grip.addEventListener('pointerup',() => {
      const tr=moveParagraph(view.state,index,destination)
      if (tr) view.dispatch(tr.setMeta('paragraph',true).scrollIntoView())
      else if (destination<0) select(range.first.start,range.first.end)
      view.focus()
    },{signal})
    grip.addEventListener('lostpointercapture',()=>{controller.abort();drop(undefined)},{signal})
  }
  return <>
    <div ref={ref} className="glx-passage" style={style} onPointerDown={e=>e.stopPropagation()}
      onDoubleClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}>
      <div className="glx-passage-content" ref={mount}/>
      {box && <button type="button" className="glx-passage-grip" style={{top:box.top}} aria-label="选中整段或拖动排序"
        title="点选整段，拖动排序" onPointerDown={handle}><GripVertical size={16}/></button>}
      {drag && drag.to>=0 && <div className="glx-passage-line" style={{top:drag.top}} />}
    </div>
    {box && <SelectionQuickBar label="正文编辑" anchor={box.anchor} bounds={box.bounds} suspended={busy || s.composing || !!drag}
      selectionKey={String(hit.request)}>
      {s.article.restricted && <small title="双击相邻的动态文字，单独修改对应数据。">只改框内正文 · 动态段落另选</small>}
      <TextFormatControls value={format} onStyle={patch} onToggle={k=>active.current?.dispatch(togglePassage(s.state,k))}
        onStep={n=>patch({fontSize:Math.min(400,Math.max(8,(format.fontSize||16)+n))})}/>
      <QuickBarSeparator/>
      <QuickBarButton label="段末续写" icon={<CornerDownLeft size={14}/>} onClick={()=>{
        select(range.last.end)
        splitPassage(s.state,tr=>active.current?.dispatch(tr.scrollIntoView()))
      }}/>
      <GlxPassageTools source={range.source} from={range.from} to={range.to} onSource={write}
        onReference={(text,from,to)=>reference(text,from,to,range.source!==p.source)}/>
      <GlxArticleLayout project={project} path={p.path} source={range.source} from={range.first.from} to={range.last.to}
        onSource={next=>write(next,true)} onLocate={locate}/>
      <QuickBarButton label="选择段落对象，设置互动与动画" text="互动动画" icon={<MousePointer2 size={15}/>} onClick={()=>{
        s.selectObject=true
        void onSubmit().finally(()=>{s.selectObject=false})
      }}/>
      <QuickBarSeparator/>
      <QuickBarButton label="撤销正文编辑" disabled={!s.undo.length} icon={<Undo size={15}/>} onClick={()=>draft.dispatch.run('undo')}/>
      <QuickBarButton label="重做正文编辑" disabled={!s.redo.length} icon={<Redo size={15}/>} onClick={()=>draft.dispatch.run('redo')}/>
      <QuickBarButton label="完成正文编辑" text="完成" icon={<Check size={15}/>} onClick={()=>void onSubmit()}/>
      <QuickBarButton label="取消正文编辑" icon={<X size={15}/>} onClick={onCancel}/>
    </SelectionQuickBar>}
  </>
}
