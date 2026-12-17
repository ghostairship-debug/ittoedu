import type { NavigationControlBinding, NavigationControlFacts, TeacherControllerAction, TeacherControllerSnapshot } from '../../../shared/contracts/component-platform/teacherController'
import type { FormalNavigationObservation } from '../../../shared/navigationObservation'

export type { NavigationControlBinding, NavigationControlFacts }
/** Live registrations only. It stores no navigation position, chapter list, or author data. */
export class NavigationControlBindings {
  private bindings = new Set<{ binding: NavigationControlBinding; scope(): string | null | undefined }>()
  private listeners = new Set<() => void>()
  private queued = false
  private retired = false
  register(binding: NavigationControlBinding, scope: () => string | null | undefined = () => undefined): () => void {
    if(this.retired)return ()=>{}
    const entry={binding,scope};this.bindings.add(entry);this.changed()
    return ()=>{if(this.bindings.delete(entry))this.changed()}
  }
  read(scope?: string): NavigationControlFacts {
    const actions: TeacherControllerAction[]=[],modalActions: TeacherControllerAction[]=[]
    let dialogActive=false
    for(const entry of this.bindings){
      const range=entry.scope()
      if(range===null || range!==undefined && range!==scope)continue
      try{
        if(!entry.binding.present())continue
        const controls=entry.binding.actions
        actions.push(...controls)
        if(entry.binding.modal)modalActions.push(...controls)
        if(entry.binding.modal&&!controls.length)dialogActive=true
      }catch{/* A failed mount supplies no controls. */}
    }
    return {actions,...(modalActions.length?{modalActions}:{}),...(dialogActive?{dialogActive}:{})}
  }
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener)}}
  changed=()=>{if(this.queued||this.retired)return;this.queued=true;queueMicrotask(()=>{this.queued=false;if(!this.retired)for(const listener of this.listeners)listener()})}
  dispose(){this.retired=true;this.bindings.clear();this.listeners.clear()}
}

/** Visible disabled controls are not replaced by unrestricted ones. */
export function navigationControlVisible(element: HTMLElement): boolean {
  if(!element.isConnected)return false
  for(let node:HTMLElement|null=element;node;){
    if(node.hidden || node.inert)return false
    const style=node.ownerDocument.defaultView?.getComputedStyle(node)
    if(style?.display==='none'||style?.visibility==='hidden'||style?.opacity==='0')return false
    const parent: HTMLElement | null = node.parentElement
    node=parent ?? ((node.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ?? null
  }
  const rect=element.getBoundingClientRect()
  return rect.width>0 && rect.height>0
}

export interface NavigationCoverage {
  previous: boolean; next: boolean; directory: boolean
  needsPrevious: boolean; needsNext: boolean; needsDirectory: boolean
  modal?: boolean
}
export function navigationCoverage(state: TeacherControllerSnapshot, facts: NavigationControlFacts): NavigationCoverage {
  const progress=state.progress,scene=state.scenes.find(scene=>scene.id===state.locationId)
  const natural=Boolean(state.reading),targets=scene?.targets ?? []
  // Directed lesson links follow the original presentation, while explicit
  // scene arrows still address the current project order.
  const lesson=!natural && scene && state.lessonOrder?.includes(scene.id) ? state.lessonOrder : undefined
  const cardIndex=progress?.sceneIndex ?? -1,stepIndex=progress?.stepIndex ?? 0,stepCount=progress?.stepCount ?? 1
  const sceneIndex=lesson ? lesson.indexOf(scene!.id) : cardIndex
  const adjacent=(delta:number)=>{
    const sceneId=lesson ? lesson[sceneIndex+delta] : state.scenes[sceneIndex+delta]?.id
    return sceneId ? {type:'scene.go' as const,sceneId} : undefined
  }
  const needsPrevious=sceneIndex>0||!natural&&stepIndex>0
  const needsNext=sceneIndex>=0&&sceneIndex<(lesson??state.scenes).length-1||!natural&&stepIndex<stepCount-1
  const neededTargets=natural ? targets.map(t=>t.action) : state.scenes.map(s=>({type:'scene.go' as const,sceneId:s.id}))
  const wantsDirectory=neededTargets.length>1
  const same=(a:TeacherControllerAction,b:TeacherControllerAction)=>a.type==='scene.go'&&b.type==='scene.go'&&a.sceneId===b.sceneId&&a.targetStateId===b.targetStateId&&a.targetInstanceId===b.targetInstanceId
  const valid=(action:TeacherControllerAction)=>{
    if(action.containerId&&action.containerId!==state.locationId)return false
    if(lesson&&action.type==='scene.previous')return cardIndex>0
    if(lesson&&action.type==='scene.next')return cardIndex>=0&&cardIndex<state.scenes.length-1
    if(action.type!=='scene.go')return true
    const targetScene=state.scenes.find(s=>s.id===action.sceneId)
    return Boolean(targetScene && (!action.targetStateId&&!action.targetInstanceId || targetScene.targets?.some(t=>same(t.action,action))))
  }
  const actions=facts.actions.filter(valid)
  if(lesson&&(facts.dialogActive||facts.modalActions?.some(a=>valid(a)&&(a.type==='scene.go'||a.type==='scene.previous'||a.type==='scene.next')))){
    return {modal:true,previous:false,next:false,directory:false,needsPrevious:false,needsNext:false,needsDirectory:false}
  }
  const hasMaster=targets.some(target=>target.kind==='state')
  const previousTarget=stepIndex>0 ? hasMaster&&stepIndex===1 ? {type:'scene.go' as const,sceneId:state.locationId!} : targets[hasMaster?stepIndex-2:stepIndex-1]?.action : adjacent(-1)
  const nextTarget=stepIndex<stepCount-1 ? targets[hasMaster?stepIndex:stepIndex+1]?.action : adjacent(1)
  // Authored page arrows may deliberately skip the page's internal steps. Their
  // navigation remains complete; a fallback must not impose another sequence.
  const previous=actions.some(a=>a.type==='step.previous'||a.type==='scene.previous'||previousTarget&&same(a,previousTarget))
  const next=actions.some(a=>a.type==='step.next'||a.type==='scene.next'||nextTarget&&same(a,nextTarget))
  const directory=actions.some(a=>a.type==='scene.open-picker')||neededTargets.length>0&&neededTargets.every(target=>actions.some(a=>same(a,target)))
  // Sequential content navigation is complete without imposing an unrelated random-access menu.
  const needsDirectory=wantsDirectory&&(natural||!previous&&!next&&!directory)
  return {previous,next,directory,needsPrevious,needsNext,needsDirectory}
}

/** The fallback and runtime observations share these live coverage facts. They
 * describe host navigation needs, not a prescribed design or a journey test. */
export function missingNavigationControls(state: TeacherControllerSnapshot, facts: NavigationControlFacts,
  authoredCommands?: readonly ('next' | 'previous')[]): ('previous' | 'next' | 'directory')[] {
  const coverage = navigationCoverage(state, facts)
  if (coverage.modal) return []
  const missing = {
    previous: (authoredCommands ? authoredCommands.includes('previous') : coverage.needsPrevious) && !coverage.previous,
    next: (authoredCommands ? authoredCommands.includes('next') : coverage.needsNext) && !coverage.next,
    directory: coverage.needsDirectory && !coverage.directory && !state.reading,
  }
  return (['previous', 'next', 'directory'] as const).filter(kind => missing[kind])
}

/** Project the same live owner used by fallback chrome, without treating its
 * expected controls as a required content design or a completed journey. */
export function observeNavigationBindings(state: TeacherControllerSnapshot, facts: NavigationControlFacts,
  options: { hostNavigationHidden?: boolean; authoredCommands?: readonly ('next' | 'previous')[] } = {}): FormalNavigationObservation {
  return { source: 'live-formal-bindings', locationId: state.locationId,
    formalBindings: structuredClone([...facts.actions]),
    hostFallback: { policy: options.hostNavigationHidden ? 'intentionally-hidden' : 'auto',
      supplements: options.hostNavigationHidden || state.interactive === false ? []
        : missingNavigationControls(state, facts, options.authoredCommands) },
    journeyEvidence: 'unverified' }
}

/** DOM.contains excludes ShadowRoot descendants. Keep the same component ownership across its local content realm. */
export function navigationControlOwnedBy(root:HTMLElement|undefined,element:HTMLElement):boolean {
 if(!root)return false
 let node:Node|null=element
 const visited=new Set<Node>()
 while(node&&!visited.has(node)){if(node===root||root.contains(node))return true;visited.add(node);node=(node.getRootNode() as ShadowRoot).host??null}
 return false
}
