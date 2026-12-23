import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Undo2 } from 'lucide-react'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { EditorHit } from './glxSourceEditing'
import { canWriteFrame, requestInlineHit } from './glxInlineTarget'
import { passageDraft, type PassageDraft } from './GlxPassageEditor'
import { passageRange, passageSelection } from './glxPassageSource'

function addressAt(source:string, from:number) {
  const path:EditorHit['path']=[]
  // A document with an omitted </body> may only locate its opening tag.
  function find(parent:Tree.ParentNode):boolean {
    const children:Tree.Element[]=parent.childNodes.filter((node):node is Tree.Element=>'tagName' in node)
    return children.some((node,index)=>{
      path.push({index,name:node.tagName,id:node.attrs.find(a=>a.name==='id')?.value||'',className:''})
      if (node.sourceCodeLocation?.startOffset===from || find(node)) return true
      path.pop()
      return false
    })
  }
  return find(parseHtmlSourceDocument(source)) ? path : undefined
}
export function passageMark(draft:PassageDraft,source:string,pageId?:string) {
  const {session:s,placement:p}=draft
  const range=passageRange(s.state,s.article)
  let from=s.reveal ?? range.first.from
  if (source!==s.source) {
    const raw=range.source.slice(range.first.from,range.first.to)
    if (source.indexOf(raw)<0 || source.indexOf(raw)!==source.lastIndexOf(raw)) return
    from=source.indexOf(raw)
  }
  const address=addressAt(source,from)
  if (!address) return
  const {anchor,head}=s.state.selection
  const locate=s.reveal!==undefined
  return {placement:{...p,source},pageId,address,locate:locate || !!s.selectObject,object:s.selectObject,
    anchor:locate ? 0 : anchor-range.first.start,head:locate ? 0 : head-range.first.start,
    scrollTop:locate ? undefined : s.scrollTop}
}
export type PassageMark = NonNullable<ReturnType<typeof passageMark>>

export function GlxPassageBack({mark,revision,files,onResume,onObject,onError,escape}:{
  files: ProjectData['files']
  mark:PassageMark;revision:number;onResume(draft:PassageDraft):void;onError(message:string):void;escape:boolean
  onObject(p:PassageDraft['placement'],hit:EditorHit):void
}) {
  const host=mark.placement.host, outer=host.closest('.glx-surface')
  async function resume() {
    const frame=host.querySelector<HTMLIFrameElement>('iframe.glx-frame')
    if (!frame || !canWriteFrame(frame)) { onError('正文正在刷新，请在画面就绪后重试。'); return }
    const p={...mark.placement,frame,revision,candidate:undefined}
    try {
      const hit=await requestInlineHit(p,new AbortController().signal,undefined,false,mark.address,true)
      if (hit && mark.object) {
        mark.object=false
        onObject({...p,x:(hit.rect.x+hit.rect.width/2)/frame.clientWidth,
          y:(hit.rect.y+hit.rect.height/2)/frame.clientHeight},hit)
        return
      }
      const next=hit && passageDraft(p,hit,undefined,files)
      if (!next) { onError('原段的排版或位置已变化，请直接点选正文。'); return }
      const s=next.session
      const start=passageRange(s.state,s.article).first.start
      s.state=s.state.apply(s.state.tr.setSelection(passageSelection(s.state.doc,start+mark.anchor,start+mark.head)))
      s.scrollTop=mark.scrollTop
      onResume(next)
    } catch (e) { onError((e as Error).message) }
  }
  useEffect(()=>{
    if (!mark.locate) return
    const observer=new MutationObserver(reveal)
    function reveal() {
      const frame=host.querySelector<HTMLIFrameElement>('iframe.glx-frame')
      if (!frame || !canWriteFrame(frame)) return
      observer.disconnect()
      mark.locate=false
      void resume()
    }
    observer.observe(host,{childList:true,subtree:true,attributes:true})
    reveal()
    return ()=>observer.disconnect()
  },[mark])
  useEffect(()=>{
    if (!escape || !outer) return
    function back(event:KeyboardEvent) {
      const target=event.target
      if (event.key!=='Escape' || event.isComposing || event.defaultPrevented || !(target instanceof Element) ||
        !outer?.contains(target) || target.closest('input,textarea,select,[contenteditable=true],[role=dialog]') ||
        outer.querySelector('[data-selected=true]') || document.querySelector('[role=dialog]:not([hidden]),.selection-quick-bar')) return
      event.preventDefault()
      void resume()
    }
    window.addEventListener('keydown',back)
    return ()=>window.removeEventListener('keydown',back)
  })
  return outer && createPortal(<button type="button" className="glx-passage-back" onClick={()=>void resume()}
    title="恢复正文选区与阅读位置"><Undo2 size={14}/>回到正文</button>,outer)
}
