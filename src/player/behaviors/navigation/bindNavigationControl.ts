import type { TeacherControllerAction, TeacherControllerSnapshot } from '../../../shared/contracts/component-platform/teacherController'

/** Serializable bridge helper: the same code binds real controls in native and isolated content realms. */
export function createNavigationControlBinder(options: {
  root: HTMLElement
  live(): boolean
  read(): TeacherControllerSnapshot
  canExecute(action: TeacherControllerAction): boolean
  execute(action: TeacherControllerAction): Promise<boolean>
  report(id: number, action: TeacherControllerAction, visible: boolean, modal: boolean): void
  reportDialog?(active: boolean): void
  remove(id: number): void
  error?(message: string): void
}) {
  const root=options.root,doc=root.ownerDocument,win=doc.defaultView!
  let sequence=0,frame=0,disposed=false,dialog:HTMLDialogElement|undefined
  type Presence = 'hidden' | 'visible' | 'modal'
  type Entry = {element:HTMLElement; action:TeacherControllerAction; previous?:Presence; click?():void}
  const entries=new Map<number,Entry>()
  const owns=(element:HTMLElement)=>{let node:Node|null=element;const visited=new Set<Node>();while(node&&!visited.has(node)){if(node===root||root.contains(node))return true;visited.add(node);node=(node.getRootNode() as ShadowRoot).host??null}return false}
  const modalSelector='dialog:modal,[aria-modal="true"]:is([role="dialog"],[role="alertdialog"])'
  const presence=({element,click}:Pick<Entry,'element'|'click'>):Presence=>{
    if(!options.live()||!owns(element)||!element.isConnected)return 'hidden'
    // The lesson owns the click. Only count a reachable control, including a
    // remedy that leads straight back to a task on the current page.
    const authored=!click
    if(authored&&element.matches(':disabled'))return 'hidden'
    let modal=false
    for(let current:HTMLElement|null=element;current;current=current.parentElement??((current.getRootNode() as ShadowRoot).host as HTMLElement|undefined)??null){
      const style=win.getComputedStyle(current)
      if(current.hidden||current.inert||style.display==='none'||style.visibility==='hidden'||style.opacity==='0')return 'hidden'
      if(authored){
        if(current.getAttribute('aria-disabled')==='true'||current===element&&style.pointerEvents==='none')return 'hidden'
        if(current.matches(modalSelector))modal=true
      }
    }
    const rect=element.getBoundingClientRect()
    if(!(rect.width>0&&rect.height>0))return 'hidden'
    if(authored){
      const tree=element.getRootNode() as Document|ShadowRoot
      const x=(Math.max(0,rect.left)+Math.min(win.innerWidth,rect.right))/2
      const y=(Math.max(0,rect.top)+Math.min(win.innerHeight,rect.bottom))/2
      if(tree.elementFromPoint&&!element.contains(tree.elementFromPoint(x,y)))return 'hidden'
    }
    return modal?'modal':'visible'
  }
  const report=(id:number,entry:Entry,next:Presence)=>{
    entry.previous=next
    options.report(id,entry.action,next!=='hidden',next==='modal')
  }
  let dialogActive=false
  const retiring=new Set<number>()
  const flush=()=>{
    frame=0
    if(disposed)return
    // The sandbox delivers reports as separate messages. Publish a modal (or
    // restored page) before retiring controls that it just replaced.
    // A dialog can offer a local action (e.g. close) without a page link.
    const interactiveDialog=!!options.reportDialog && Array.from(root.querySelectorAll<HTMLElement>(
      ':is('+modalSelector+') :is(button,[role="button"],input[type="submit"]):not([data-go])'
    )).some(element=>presence({element})==='modal')
    if(interactiveDialog&&!dialogActive)options.reportDialog?.(true)
    const hidden:[number,Entry][]=[]
    for(const [id,entry] of entries){
      const next=presence(entry)
      if(entry.previous===next)continue
      if(next==='hidden')hidden.push([id,entry])
      else report(id,entry,next)
    }
    for(const [id,entry] of hidden)report(id,entry,'hidden')
    if(!interactiveDialog&&dialogActive)options.reportDialog?.(false)
    dialogActive=interactiveDialog
    for(const id of retiring)options.remove(id)
    retiring.clear()
  }
  const refresh=()=>{if(!frame&&!disposed)frame=win.requestAnimationFrame(flush)}
  const close=()=>{dialog?.close();dialog?.remove();dialog=undefined}
  const directory=()=>{
    close();dialog=doc.createElement('dialog');dialog.setAttribute('aria-label','作品目录')
    Object.assign(dialog.style,{padding:'16px',maxWidth:'min(440px,90vw)',maxHeight:'80vh',overflow:'auto',border:'1px solid #bbb',borderRadius:'12px'})
    const heading=doc.createElement('h2');heading.textContent='作品目录';heading.style.fontSize='18px';dialog.append(heading)
    for(const scene of options.read().scenes){
      const targets=[{name:scene.name,action:{type:'scene.go' as const,sceneId:scene.id}},...(scene.targets??[])]
      for(const target of targets){
        const button=doc.createElement('button');button.type='button';button.textContent=target.name
        Object.assign(button.style,{display:'block',width:'100%',textAlign:'left',padding:'10px',margin:'3px 0'})
        button.disabled=!options.canExecute(target.action)
        button.onclick=()=>{if(options.live()&&options.canExecute(target.action))void options.execute(target.action).then(ok=>{if(ok)close()},error=>options.error?.(String(error)))}
        dialog.append(button)
      }
    }
    const done=doc.createElement('button');done.type='button';done.textContent='关闭目录';done.onclick=close;dialog.append(done)
    root.append(dialog);dialog.addEventListener('cancel',close,{once:true});dialog.showModal()
  }
  const observer=new win.MutationObserver(refresh)
  const observe={subtree:true,childList:true,attributes:true,attributeFilter:['hidden','inert','style','class','open','role','aria-modal','disabled','aria-disabled']}
  observer.observe(root,observe)
  const resize=typeof win.ResizeObserver==='function'?new win.ResizeObserver(refresh):undefined
  resize?.observe(root);win.addEventListener('resize',refresh);doc.addEventListener('scroll',refresh,true)
  const bind=(element:HTMLElement,action:TeacherControllerAction,mode?:'authored')=>{
    if(disposed||!owns(element))throw new Error('导航按钮必须位于当前组件内容中')
    const tree=element.getRootNode();if(tree!==doc)observer.observe(tree,observe)
    const id=++sequence
    const entry:Entry={element,action:structuredClone(action),click:mode==='authored'?undefined:()=>{
      if(!options.live()||element.matches(':disabled')||element.getAttribute('aria-disabled')==='true')return
      if(action.type==='scene.open-picker'){directory();return}
      if(options.canExecute(action))void options.execute(action).catch(error=>options.error?.(String(error)))
    }}
    entries.set(id,entry)
    if(entry.click)element.addEventListener('click',entry.click)
    resize?.observe(element)
    // A synchronous rerender replaces old controls in one turn; do not publish an empty frame before the new bindings exist.
    report(id,entry,presence(entry));refresh()
    return ()=>{
      if(!entries.delete(id))return
      if(entry.click)element.removeEventListener('click',entry.click)
      resize?.unobserve(element)
      if(mode==='authored'){retiring.add(id);refresh()}else options.remove(id)
    }
  }
  return {bind,refresh,dispose(){
    if(disposed)return
    disposed=true;close();observer.disconnect();resize?.disconnect()
    if(frame)win.cancelAnimationFrame(frame)
    win.removeEventListener('resize',refresh);doc.removeEventListener('scroll',refresh,true)
    for(const [id,entry] of entries){if(entry.click)entry.element.removeEventListener('click',entry.click);options.remove(id)}
    entries.clear()
    if(dialogActive)options.reportDialog?.(false)
    for(const id of retiring)options.remove(id)
    retiring.clear()
  }}
}
