import {hostNavigationExplicitlyHidden} from '../../shared/contracts/playback-v1'
import {isMeasuredWebFragmentBox,measuredFragmentRootCss} from '../../components/web/measuredFragmentBox'
import {restorePublishedWebMarkup} from '../../core/publish/componentPlatform/compactWebStyles'
import type {CompiledCoursePlayback} from '../../core/publish/componentPlatform/compiledContract'
import {compiledViewSignature,compiledProgramSignature} from '../../core/publish/componentPlatform/compiledContract'
import {createCompiledPlaybackIndex} from '../../core/publish/componentPlatform/compiledPlaybackIndex'
import type {CourseProjectV11,ComponentRuntimeImplementation,ComponentInstance,MountedComponent} from '../../shared/contracts/component-platform'
import {resolveComponentBackground,resolveComponentPresentation,resolveComponentSurfaceBackground,componentDefinitionBuiltinKey,componentSurface,componentContainers} from '../../shared/contracts/component-platform'
import {publishedComponentModel} from './publishedProjection'
import type {DocumentResources} from '../../shared/workbench/document'
import {ComponentRuntimeWorld} from '../components/ComponentRuntimeWorld'
import {ComponentNavigationOwner} from '../../renderer/components/ComponentNavigationOwner'
import {createCompiledContentEnvironment} from './compiledContentEnvironment'
import {PlaybackViewSession,createPlaybackContent} from '../playbackViewSession'
import { resolveComponentOuterPresentation, resolveComponentContainerSizing, applyComponentPresentationStyle } from '../../shared/componentPresentation'
import {applyComponentBackgroundPaint} from '../../shared/componentBackgroundPaint'
import {applyComponentPaintStyle} from '../components/componentPlacementStyle'
import {createComponentSpatialCameraPort,componentSpatialCameraMatrix,type ComponentSpatialCameraPort} from '../surfaces/spatial/componentSpatialAdapter'
import {bindSpatialInput} from './spatialInput'
import {paintComponentSpatialGraph} from './paintSpatialGraph'
import {createTeacherControllerHudGeometry,projectTeacherControllerInstances,teacherControllerReferenceSize,isViewportComponent} from '../../shared/teacherControllerViewportGeometry'
import {flowParagraphAnchoredFrame,type FlowParagraphBlockRect} from '../../shared/flowParagraphAnchors'
import {createFlowReadingNavigation,observeFlowReading} from '../../shared/flowReading'
import {resolveFlowChapterEntry} from '../../shared/flowChapterEntry'
import {flowPaperMaxWidth,flowPaperPadding,flowScrollPadding} from '../../shared/flowBodyPresentation'
import {observeFlowRuntimeLayout} from '../../shared/flowBilateralLayout'
import {mountComponentFlowToc} from './flowToc'
import {flowRuntimeTocShellLayout} from '../surfaces/flow/flowRuntimeToc'
import {attachComponentPlatformNavigationKeys} from '../behaviors/navigation/shortcuts'
import {preparePublishedNativeComponent,type SandboxRuntimeSnapshots} from '../components/runtime/SandboxComponentRuntime'
import {webContentRealmSource} from '../../components/web/contentRealmImplementation'
import {hasWebContentData} from '../../components/web/sourcePreparation'
import {resolveWebResourceBindings,refreshWebResourceReferences} from '../../components/web/resources'
import {createDomAuthoring} from '../../components/web/authoringDom'
import {mountProgramCamera} from '../../components/web/programCamera'
import {DomTextOverrides} from '../lightEdit/domTextOverrides'
import type {WebRuntimeData} from '../../components/web/moduleGraph'
import {createPlaybackNavigationContent,mountPlaybackNavigationChrome} from './playbackNavigationChrome'
import {createWebResourceUrlLease,webRuntimeResourceAddress} from '../../components/web/resourceUrlLease'
import {componentFragmentStateKey,createComponentFragmentProjection} from './fragments'

interface SurfaceView {root:HTMLElement;host:HTMLElement;content:HTMLElement;view:PlaybackViewSession;camera?:ComponentSpatialCameraPort;off:()=>void;cancelReading?:()=>void;toc?:ReturnType<typeof mountComponentFlowToc>;flow?:{scroll:HTMLElement;paper:HTMLElement;body:HTMLElement}}
interface NativeProjectionEntry {
  data: ComponentInstance['data']
  authoring: ComponentInstance['authoring']
  nativeData: WebRuntimeData
  resources: Readonly<Record<string, Uint8Array>>
  projected: ComponentInstance['data']
}
type Factory=(globals:Record<string,unknown>)=>Record<string,any>|Promise<Record<string,any>>
type WebFactory=(globals:Record<string,unknown>)=>unknown
function samePresentationInstance(left:ComponentInstance|undefined,right:ComponentInstance|undefined):boolean{
 if(left===right)return true
 if(!left||!right||Object.keys(left).length!==Object.keys(right).length)return false
 return Object.entries(left).every(([key,value])=>{
  if(!Object.hasOwn(right,key))return false
  const next=Reflect.get(right,key)
  if(value===next)return true
  if(key==='childIds')return !!left.childIds&&!!right.childIds&&left.childIds.length===right.childIds.length
    &&left.childIds.every((id,index)=>id===right.childIds![index])
  if(key==='container'&&left.container&&right.container){
   const {background,...leftFields}=left.container
   const {background:nextBackground,...rightFields}=right.container
   return Object.keys(leftFields).length===Object.keys(rightFields).length
    &&Object.entries(leftFields).every(([field,entry])=>entry===Reflect.get(rightFields,field))
    &&(background===nextBackground||JSON.stringify(background)===JSON.stringify(nextBackground))
  }
  return false
 })
}
function waitForSourceValue<T>(pending:PromiseLike<T>,signal:AbortSignal,retire?:(value:T)=>void|Promise<void>):Promise<T|undefined>{
 return new Promise((resolve,reject)=>{
  const cleanup=()=>signal.removeEventListener('abort',cancel)
  const cancel=()=>{cleanup();resolve(undefined)}
  signal.addEventListener('abort',cancel,{once:true})
  Promise.resolve(pending).then(value=>{cleanup();if(signal.aborted)return retire?.(value);resolve(value)},error=>{cleanup();reject(error)}).catch(reject)
  if(signal.aborted)cancel()
 })
}
/** Materialized DOM plus the same navigation/action/media/state owners used by the editor. */
export async function mountCompiledCourse(artifact:CompiledCoursePlayback,root:HTMLElement,options:{report?:(message:string,diagnostic?:{severity:'warning'|'error';code?:string;instanceId?:string})=>void;fontFaceCss?:string;progressPersistence?:boolean;keyboardNavigation?:boolean;preparedAssetBytes?:Readonly<Record<string,Uint8Array>>;prepareAssetBytes?:()=>Promise<Readonly<Record<string,Uint8Array>>>}={}){
 if(artifact.format!=='compiled-course-v2')throw new Error('未知编译播放制品')
 const hasPresentation=Boolean(artifact.course.instances[artifact.course.entry?.rootInstanceId??'']?.container)
 const hostRoot=root;if(hasPresentation)root=createPlaybackNavigationContent(hostRoot)
 const dom=root.ownerDocument,browser=dom.defaultView!,controller=new AbortController(),report=(message:string,diagnostic?:{severity:'warning'|'error';code?:string;instanceId?:string})=>options.report?.(message,diagnostic)
 const assetLease=createWebResourceUrlLease(),nativeResourceLease=createWebResourceUrlLease(),views=new Map<string,SurfaceView>()
 const nativeProjectionCache=new Map<string,NativeProjectionEntry>()
 let stopped=false,world!:ComponentRuntimeWorld,navigation!:ComponentNavigationOwner,
  observer:ResizeObserver|undefined,pointerChrome:ReturnType<typeof mountPlaybackNavigationChrome>|undefined,
  navigationTasks:ReturnType<ComponentNavigationOwner['createKeyTasks']>|undefined,keys:ReturnType<typeof attachComponentPlatformNavigationKeys>|undefined,
  offPlacement:(()=>void)|undefined,offNavigation:(()=>void)|undefined,removeLayoutListeners:(()=>void)|undefined,disposal:Promise<void>|undefined
 let preparedAssets=options.preparedAssetBytes??{},nativeAssetPreparation:Promise<void>|undefined
 let playbackResources:DocumentResources={assets:preparedAssets,components:{}}
 const dispose=():Promise<void>=>{
  if(disposal)return disposal
  stopped=true
  return disposal=(async()=>{
   let failed=false,firstError:unknown
   const attempt=async(action:()=>unknown|Promise<unknown>)=>{try{await action()}catch(error){if(!failed){failed=true;firstError=error}}}
   await attempt(()=>controller.abort());await attempt(()=>observer?.disconnect());await attempt(()=>offPlacement?.());await attempt(()=>offNavigation?.())
   await attempt(()=>keys?.destroy());await attempt(()=>pointerChrome?.destroy());await attempt(()=>navigationTasks?.dispose());await attempt(()=>navigation?.dispose());await attempt(()=>removeLayoutListeners?.())
   await attempt(()=>world?.dispose());nativeProjectionCache.clear();await attempt(()=>assetLease.release());await attempt(()=>nativeResourceLease.release())
   for(const view of views.values()){await attempt(()=>view.off());await attempt(()=>view.toc?.destroy());await attempt(()=>view.camera?.dispose());await attempt(()=>view.view.destroy())}
   await attempt(()=>root!==hostRoot?root.remove():root.querySelector('[data-compiled-course]')?.remove())
   if(failed)throw firstError
  })()
 }
 try{
 // The captured Published V4 data is projected into the shared runtime model only.
 const original:CourseProjectV11=publishedComponentModel(artifact.course).project
 let playbackIndex=artifact.playbackIndex??createCompiledPlaybackIndex(original)
 const assetSources=Object.fromEntries(Object.entries(artifact.course.assets).flatMap(([id,asset])=>asset.url?[[id,new URL(asset.url,dom.baseURI).href]]:[]))
 const assetUrls=assetLease.update(assetSources)
 const nativeResourceUrls=()=>Object.fromEntries(Object.entries({...assetSources,...world.resourceUrls()}).map(([id,url])=>[id,url.startsWith('blob:')&&assetSources[id]?assetSources[id]:url]))
 const nativeResourceBlobs=()=>{
  const prepared=world.resourceBlobs()
  nativeResourceLease.update(Object.fromEntries(Object.entries(assetSources).filter(([id])=>!prepared[id])))
  return{...nativeResourceLease.transport(),...prepared}
 }
 const prepareNativeResources=async(signal:AbortSignal)=>{
  if(options.prepareAssetBytes&&!options.preparedAssetBytes){
   nativeAssetPreparation??=options.prepareAssetBytes().then(bytes=>{
    if(stopped||controller.signal.aborted)return
    preparedAssets=bytes
    playbackResources={assets:preparedAssets,components:{}}
    // The original synchronous resources.url capability exposes a complete
    // directory in opaque realms. Prepare its captured bytes only when such a
    // consumer actually mounts; world.sync here would await its own resolver.
    world.prepareResources(project,playbackResources)
   })
   await waitForSourceValue(nativeAssetPreparation,signal)
  }
  controller.signal.throwIfAborted();signal.throwIfAborted()
 }
 const replaceDeliveryAssets=(source:string)=>source.replace(/cw-delivery:([a-zA-Z0-9_.%~-]+)/g,(all,id)=>assetUrls[decodeURIComponent(id)]??all)
 const nativeDeliveryAssets=(source:string)=>source.replace(/cw-delivery:([a-zA-Z0-9_.%~-]+)/g,(all,id)=>assetSources[decodeURIComponent(id)]?webRuntimeResourceAddress(decodeURIComponent(id)):all)
 const webBindings=(instance:ComponentInstance)=>({...((instance.data as unknown as WebRuntimeData).resourceBindings??{}),...instance.authoring?.resourceBindings})
 const replaceAssets=(source:string,instance?:ComponentInstance)=>replaceDeliveryAssets(source).replace(/cw-resource:[a-zA-Z0-9_.-]+/g,ref=>assetUrls[(instance&&webBindings(instance)[ref])??ref]??ref)
 root.innerHTML=replaceAssets(artifact.html)
 const shell=root.querySelector<HTMLElement>('[data-compiled-course]')!,roots=new Map<string,HTMLElement>(),targets=new Map<string,HTMLElement>()
 for(const node of shell.querySelectorAll<HTMLElement>('[data-compiled-node]'))targets.set(node.dataset.compiledNode!,node)
 for(const node of shell.querySelectorAll<HTMLElement>('[data-compiled-runtime-root]'))roots.set(node.dataset.compiledRuntimeRoot!,node)
 let activeRootId=original.entry?.rootInstanceId??original.rootIds[0]??null
 let surfaceId=componentSurface(original,activeRootId??'')?.id??null,stateId=componentSurface(original,surfaceId??'')?.presentation?.initialStateId??null,project=original,ready:Promise<void>=Promise.resolve()
 const programRoots=new Map([...shell.querySelectorAll<HTMLElement>('[data-compiled-program-root]')].map(element=>[element.dataset.compiledProgramRoot!,element]))
 const webFactories=new Map(Object.entries(artifact.webPrograms).map(([id,entries])=>[id,entries.map(entry=>({...entry,factories:entry.program.scriptFactories.map(code=>new Function(`return (${code})`)() as WebFactory),classicPrograms:entry.program.classicPrograms.map(program=>({index:program.index,kind:program.kind,activate:new Function(`return (${program.factorySource})`)() as WebFactory})),handlerFactories:entry.program.handlerFactories.map(code=>new Function(`return (${code})`)() as WebFactory)}))]))
 // Share code; each instance creates its own module namespace and lexical state.
 const sourceFactories=new Map(Object.entries(artifact.sourceFactories).map(([key,code])=>[key,new Function(`return (${code})`)() as Factory]))
 const nativeBuiltinHelpers:Record<string,unknown>={__eventMethod:(target:any,method:string)=>target[method].bind(target),__eventProperty:(target:any,name:string,value:unknown)=>(target[name]=value),__ownerDocument:(node:Node)=>node.ownerDocument}
 const builtinGlobals=new Proxy(nativeBuiltinHelpers,{get:(target,key)=>{if(Object.hasOwn(target,key))return Reflect.get(target,key);const value=Reflect.get(browser,key,browser);return typeof value==='function'&&!value.prototype?value.bind(browser):value}})
 const builtins=new Map<string,ComponentRuntimeImplementation>()
 for(const [key,code]of Object.entries(artifact.builtinFactories)){const factory=new Function(`return (${code})`)() as Factory,module=await factory(builtinGlobals);builtins.set(key,module.default??module)}
 const staticImplementation:ComponentRuntimeImplementation={mount:({root})=>{if(root)root.hidden=true;return{update(){},dispose(){}}}}
 for(const key of artifact.staticKeys)if(!builtins.has(key))builtins.set(key,staticImplementation)
 const containerImplementation:ComponentRuntimeImplementation={mount:()=>({update(){},dispose(){}})}
 for(const kind of ['slide','flow','spatial'])builtins.set(`guoling.container.${kind}`,containerImplementation)
 navigation=new ComponentNavigationOwner({project:()=>original,surfaceId:()=>activeRootId,stateId:()=>stateId,presentationRoot:containerId=>containerId?views.get(containerId)?.root??root:hostRoot,viewportBounds:containerId=>{const r=(containerId?views.get(containerId)?.root??root:root).getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom}},courseState:{get:<T,>(key:string)=>world?.getState(key) as T|undefined,set:(key,value)=>world?.setState(key,value)},audio:()=>world?.audio(),report,
  restart:()=>world?.resetPlayback(true,{preserveNavigation:true}),
  select:async(id,signal,onCommit)=>{if(stopped||signal?.aborted||!original.rootIds.includes(id)||!original.instances[id])return false;activeRootId=id;surfaceId=componentSurface(original,id)?.id??null;stateId=componentSurface(original,id)?.presentation?.initialStateId??null;onCommit?.();await update();return true},
  selectState:async(id,containerId,signal,onCommit)=>{if(stopped||signal?.aborted)return false;if(containerId===surfaceId)stateId=id;onCommit?.();await update();return true},
 })
 const teacher=navigation.teacherPort()
 const webEntry=(instance:ComponentInstance)=>webFactories.get(instance.id)?.find(entry=>entry.signature===compiledProgramSignature(instance))
 const sourceAuthorHtml=(instance:ComponentInstance)=>{const key=componentDefinitionBuiltinKey(original.definitions[instance.definitionId]),data=instance.data;return ['guoling.web','guoling.html-program'].includes(key??'')&&data&&typeof data==='object'&&!Array.isArray(data)&&typeof data.html==='string'?data.html:undefined}
 const currentWebData=(data:WebRuntimeData,instance:ComponentInstance)=>{const current=instance.data as unknown as WebRuntimeData;return{...data,resourceBindings:current.resourceBindings,textOverrides:current.textOverrides,resourceSources:current.resourceSources}}
 const nativeInstance=(instance:ComponentInstance)=>{
  const data=webEntry(instance)?.program.nativeData
  if(!data){nativeProjectionCache.delete(instance.id);return instance}
  const previous=nativeProjectionCache.get(instance.id)
  // The compiled artifact and author projection are immutable run inputs. A
  // navigation observation must not parse every retained program again. Keep
  // only data cached so the caller's current placement/style/owner stay intact.
  if(previous?.data===instance.data&&previous.authoring===instance.authoring
   &&previous.nativeData===data&&previous.resources===preparedAssets)return{...instance,data:previous.projected}
  const projected=resolveWebResourceBindings({...instance,data:{...currentWebData(data,instance),html:nativeDeliveryAssets(data.html),css:data.css&&nativeDeliveryAssets(data.css)} as any},id=>(assetSources[id]??world?.contentAssetUrl(id))?webRuntimeResourceAddress(id):undefined,report)
  nativeProjectionCache.set(instance.id,{data:instance.data,authoring:instance.authoring,nativeData:data,resources:preparedAssets,projected:projected.data})
  return projected
 }
 const authorContent=(talk:import('../../shared/contracts/component-platform').ComponentRuntimeContext['programTalk'],root:HTMLElement,read:()=>ComponentInstance,web=false,resourceRoot:HTMLElement=root,authorRoot:HTMLElement=root,sourceHtml?:string)=>{
  const pageText=web?new DomTextOverrides([root],(read().data as unknown as WebRuntimeData).textOverrides??[]):undefined
  const bindings=()=>web?webBindings(read()):read().authoring?.resourceBindings??{}
  // Copy addresses without invoking the lease's per-resource lazy getters.
  const urls=()=>Object.defineProperties({}, {...Object.getOwnPropertyDescriptors(assetUrls),...Object.getOwnPropertyDescriptors(world.resourceUrls())}) as Record<string,string>
  const author=createDomAuthoring(authorRoot,{records:()=>read().authoring?.records??{},
   sourceHtml:()=>sourceHtml,
   ...(pageText?{originalText:(node:Text)=>pageText.originalText(node),claimText:(node:Text,text:string|null)=>pageText.setLocalText(node,text)}:{}),
   resolveResource:reference=>urls()[bindings()[reference]??reference]??assetLease.resolve(reference,bindings())??reference,
   matchesResource:(reference,liveUrl)=>assetLease.matches(reference,liveUrl,bindings()),
   resourceReference:url=>assetLease.reverse(url,bindings())??Object.entries(bindings()).find(([,id])=>world.resourceUrls()[id]===url)?.[0]??Object.entries(world.resourceUrls()).find(([,value])=>value===url)?.[0],
   report:(authorKey,status)=>{if(status==='unresolved')report(`${read().id} 内部作者对象 ${authorKey} 当前无法唯一重绑定；原内容与作者修改已保留，尚未应用`)}})
  const camera=web?mountProgramCamera(root,()=>read().authoring?.programCameras,author.boundTarget,undefined,()=>read().authoring?.programBookmarks,
    index=>talk?.move(index,ok=>{if(index!==null)camera?.result(index,ok)})):undefined
  if(camera)talk?.connect(camera.follow)
  const refresh=()=>{
   pageText?.setRules((read().data as unknown as WebRuntimeData).textOverrides??[])
   refreshWebResourceReferences(resourceRoot,urls(),bindings());author.refresh();camera?.refresh()
  }
  refresh()
  return{refresh,dispose(){camera?.dispose();author.dispose();pageText?.destroy()}}
 }
 const nativeSnapshots=():SandboxRuntimeSnapshots=>({readerFiles:true,state:()=>world.stateSnapshot(),targetChanges:true,targets:profile=>world.targetSnapshots(profile),targetTransport: profile => world.targetSnapshotTransport(profile),teacherController:teacher,authorHtml:sourceAuthorHtml,themeCss:()=>world.themeCss(id=>(assetSources[id]??world.assetUrl(id))?webRuntimeResourceAddress(id):undefined),resources:nativeResourceUrls,resourceBlobs:nativeResourceBlobs,resourceTransport:nativeResourceBlobs,connectOrigins:()=>original.logic?.network?.connectOrigins??[]})
 const connectFragments=(context:import('../../shared/contracts/component-platform').ComponentRuntimeContext,root:HTMLElement)=>{
  const key=componentFragmentStateKey(context.instance.id),projection=createComponentFragmentProjection(root,()=>context.scope.state.get(key),()=>context.layout?.read().mode==='flow-content',context.teacherController?.bindControl)
  context.scope.cleanup(context.scope.state.subscribe(key,projection.apply));context.scope.cleanup(projection.dispose)
  if(context.layout)context.scope.cleanup(context.layout.subscribe(projection.apply))
 }
 world=new ComponentRuntimeWorld(`compiled:${artifact.id}`,{mode:'play',progressPersistence:options.progressPersistence,authoring:false,readInstanceData:instance=>{const program=webEntry(instance)?.program;if(program?.nativeData)return nativeInstance(instance).data;const source=program?.semanticData;return source?{...currentWebData(source.data,instance),html:replaceAssets(restorePublishedWebMarkup(source.data.html,source.declarations,dom),instance),css:source.data.css&&replaceAssets(source.data.css,instance)} as any:instance.data},fixedViewport:instance=>webEntry(instance)?.program.fixedViewport,teacherController:teacher,studentNavigation:navigation,builtins,report,fontFaceCss:options.fontFaceCss,resolveAssetUrl:id=>assetUrls[id],
  resolveSource:async(implementation,signal)=>{
   const ownKey=implementation.source??'',key=artifact.sourceAliases?.[ownKey]??ownKey,factory=sourceFactories.get(key)
   if(factory){let webDocument=false;return{isWebDocument:()=>webDocument,implementation:{mount:async context=>{
    const env=createCompiledContentEnvironment(context,{html:'',css:[world.courseThemeCss(),replaceAssets(artifact.sourceStyles[key]??'',context.instance)].join('\n')});context.scope.cleanup(env.dispose)
    try{
     const pending=factory(env.globals)
     let module:Record<string,any>|undefined
     if(pending&&typeof pending.then==='function'){
      const initialized=env.initialize([])
      module=await waitForSourceValue(pending as PromiseLike<Record<string,any>>,context.scope.signal)
      await initialized
     }else module=pending as Record<string,any>
     if(!module||!context.scope.isActive())return{update(){},dispose(){}}
     const source=module.default??module
     if(typeof source.mount!=='function')throw new Error('局部程序没有 Component API5 mount')
     webDocument=source.document==='web'
     const mounting=Promise.resolve(source.mount({...context,root:context.root?env.root:undefined})) as Promise<MountedComponent>
     const [mounted]=await Promise.all([waitForSourceValue(mounting,context.scope.signal,async value=>{try{await value.dispose()}catch(error){report(`组件 ${context.instance.id} 退役清理失败：${String(error)}`)}}),env.initialize([])])
     // Early values remain Host-owned, including its API5 validation and the
     // original mounted receiver. Only an aborted wait returns the empty lease.
     if(context.scope.signal.aborted&&mounted===undefined)return{update(){},dispose(){}}
     if(!mounted||typeof mounted.update!=='function'||typeof mounted.dispose!=='function')return mounted as MountedComponent
     if(webDocument&&context.root)connectFragments(context,env.root)
     let current=context.instance
     const author=context.root?authorContent(context.programTalk,env.root,()=>current,sourceAuthorHtml(current)!==undefined,env.root.parentElement??env.root):undefined
     if(author){context.scope.cleanup(author.dispose);context.scope.cleanup(context.scope.events.subscribe('__runtime.resources',author.refresh))}
     return{update:async next=>{current=next;await mounted.update(next);author?.refresh()},
      updatePlacement:mounted.updatePlacement?frame=>mounted.updatePlacement!(frame):undefined,
      suspend:mounted.suspend?()=>mounted.suspend!():undefined,resume:mounted.resume?()=>mounted.resume!():undefined,
      dispose:async()=>{author?.dispose();await mounted.dispose()}}
    }catch(error){env.dispose();throw error}
   }}}}
   const source=artifact.nativeSources?.[key]
   if(!source)throw new Error('此局部程序尚未成功编译；原源码保留在作者工程，详见交付诊断')
   await prepareNativeResources(signal)
   return preparePublishedNativeComponent({format:'esm',code:source.code,css:nativeDeliveryAssets(source.css),diagnostics:[]},signal,{...nativeSnapshots(),resourceBindings:implementation.resourceBindings,webInstance:value=>hasWebContentData(value.data)?resolveWebResourceBindings(value,id=>(assetSources[id]??world.contentAssetUrl(id))?webRuntimeResourceAddress(id):undefined,report,implementation.resourceBindings):value})
  },
  resolveBuiltin:async(_key,signal,instance)=>{
   const program=webEntry(instance)?.program
   if(program?.nativeData){
    await prepareNativeResources(signal)
    const nativeDocument=program.fragment===undefined?true:program.fragment?'fragment':'document'
    return preparePublishedNativeComponent({format:'esm',code:webContentRealmSource(),css:'',diagnostics:[]},signal,{...nativeSnapshots(),builtinKey:_key,instance:nativeInstance,nativeDocument})
   }
   return{isWebDocument:()=>true,implementation:{mount:async context=>{
   const entry=webFactories.get(instance.id)?.find(value=>value.signature===compiledProgramSignature(context.instance))
   if(!entry)throw new Error('该状态的 Web 程序未编译；原件保留在作者工程')
   let current=context.instance
   const projected=resolveWebResourceBindings({...current,data:{...currentWebData(entry.program.semanticData!.data,current),html:replaceDeliveryAssets(restorePublishedWebMarkup(entry.program.html,entry.program.declarations,dom)),css:replaceDeliveryAssets(entry.program.css)} as any},id=>world.contentAssetUrl(id)??assetUrls[id],report).data as unknown as WebRuntimeData
   const env=createCompiledContentEnvironment(context,{fullDocument:!entry.program.fragment,html:projected.html,css:[world.courseThemeCss(),replaceDeliveryAssets(entry.program.css)].join('\n'),cssResourceBindings:webBindings(current)});if(isMeasuredWebFragmentBox(context.instance,entry.program.fragment?'fragment':'document',undefined,{implementation:{kind:'builtin',key:_key}})){const element=[...env.root.children].find(node=>!['style','script','template'].includes(node.localName));if(element){element.setAttribute('data-guoling-measured-root','');const normalizer=dom.createElement('style');normalizer.textContent=measuredFragmentRootCss('[data-guoling-measured-root]',context.layout?.read().mode==='flow-content');env.root.prepend(normalizer)}}context.scope.cleanup(env.dispose);await env.initialize(entry.factories,{classicPrograms:entry.classicPrograms,handlerFactories:entry.handlerFactories})
   // Match the authoring sandbox: document bindings start at html (path includes body),
   // fragment bindings at the content container. Text rules still apply to body only.
   const html=env.root.parentElement??env.root
   const author=authorContent(context.programTalk,env.root,()=>current,true,html,entry.program.fragment?env.root:html,projected.html);context.scope.cleanup(author.dispose)
   connectFragments(context,env.root)
   const offResources=context.scope.events.subscribe('__runtime.resources',author.refresh)
   return{update(next){current=next;author.refresh()},dispose(){offResources();author.dispose();env.dispose()}}
  }}}
  },
 })
  function viewport(id:string){const surface=componentSurface(project,id),view=views.get(id);return{width:surface?.designSize?.width??view?.root.clientWidth??root.clientWidth,height:surface?.designSize?.height??view?.root.clientHeight??root.clientHeight}}
 function placeNode(id:string,node:HTMLElement,instance:ComponentInstance){
  const content=roots.get(id)!,stage=node.querySelector<HTMLElement>(':scope > [data-compiled-stage]')!,children=stage.querySelector<HTMLElement>(':scope > [data-compiled-children]')!,flow=node.dataset.compiledPlacement==='flow'
  const owner=flow?node.closest<HTMLElement>('[data-compiled-flow-body]')?.dataset.compiledFlowBody:surfaceId
  const surface=componentSurface(project,owner??'')
  // The flow outer is the available reading lane. Content may retain the
  // authored width of a fixed local composition and cannot size its own fit.
  const inlineSize=(flow?node.clientWidth:0)||instance.frame?.width||surface?.flow?.layout.readingWidth||860
  const presentation=resolveComponentOuterPresentation(project,instance,{placement:flow?'flow':'free',purpose:'playback',availableInlineSize:flow?node.parentElement?.clientWidth||surface?.flow?.layout.readingWidth||860:undefined,inlineSize,flowLayout:surface?.flow?.layout})
  applyComponentPaintStyle(node,instance,project.definitions[instance.definitionId]);applyComponentPresentationStyle(node,presentation.outerStyle);applyComponentPresentationStyle(stage,presentation.stageStyle);applyComponentPresentationStyle(content,presentation.contentStyle);applyComponentPresentationStyle(children,presentation.childrenStyle)
  if(original.rootIds.includes(id)&&!instance.container){Object.assign(node.style,{position:'absolute',inset:'0',width:'100%',height:'100%',transform:'none'});Object.assign(stage.style,{position:'absolute',inset:'0',height:'100%'});Object.assign(content.style,{position:'absolute',inset:'0',height:'100%'})}
  return presentation
 }
 function paintGlobals(){
  const view=views.get(surfaceId??'');if(!view)return
  const geometry=createTeacherControllerHudGeometry({referenceSize:teacherControllerReferenceSize(project),viewportRect:{x:0,y:0,width:root.clientWidth,height:root.clientHeight}})
  const display=projectTeacherControllerInstances(project,geometry,teacher)
  for(const id of [...project.global.underlay,...project.global.overlay]){const node=targets.get(id),instance=project.instances[id];if(!node||!instance?.frame)continue;if(isViewportComponent(project,id)){const frame=display.instances[id]?.frame;if(frame)Object.assign(node.style,{position:'absolute',left:'0',top:'0',width:`${frame.width}px`,height:`${frame.height}px`,transformOrigin:'0 0',transform:`matrix(${frame.transform.join(',')})`})}else{const stage=view.host,scale=view.view.fitScale(surfaceId!);const origin=`translate(${parseFloat(stage.style.left)||0}px,${parseFloat(stage.style.top)||0}px) scale(${scale})`;node.style.transform=`${origin} ${view.content.style.transform} matrix(${instance.frame.transform.join(',')})`}}
 }
  function paintFlowAnchors(view:SurfaceView,containerId:string){
   const surface=componentSurface(project,containerId),paper=view.flow?.paper;if(surface?.kind!=='flow'||!paper)return
  const rect=paper.getBoundingClientRect(),zoom=view.view.fitScale(surface.id)*view.view.state.zoom,blocks:FlowParagraphBlockRect[]=[]
   const visit=(ids:readonly string[],depth:number)=>{for(const id of ids){const instance=project.instances[id],node=targets.get(id);if(!instance||!node||instance.flowPlacement)continue;const box=node.getBoundingClientRect();if(box.width&&box.height)blocks.push({blockId:id,depth,x:(box.x-rect.x)/zoom,y:(box.y-rect.y)/zoom,width:box.width/zoom,height:box.height/zoom});if(!instance.container)visit(instance.childIds??[],depth+1)}};visit(surface.childIds,0)
  for(const id of surface.childIds){const instance=project.instances[id],anchor=instance?.flowPlacement?.paragraphAnchor,node=targets.get(id);if(!anchor||!node||!instance.frame)continue;const ancestors:string[]=[];let owner=playbackIndex.parents[anchor.blockId];while(typeof owner==='string'){ancestors.push(owner);owner=playbackIndex.parents[owner]}const frame=instance.frame,placed=flowParagraphAnchoredFrame(anchor,{x:frame.transform[4],y:frame.transform[5],width:frame.width,height:frame.height},paper.clientWidth,blocks,ancestors);if(placed)node.style.transform=`matrix(${frame.transform.slice(0,4).join(',')},${placed.x},${placed.y})`}
 }
  const activeContainers=()=>activeRootId?playbackIndex.containers[activeRootId]??[]:[]
  const activeMembers=()=>activeRootId?playbackIndex.members[activeRootId]??[]:[]
  const flowNodes=new Map<string,HTMLElement[]>()
  for(const [id,node]of targets){
   const owner=playbackIndex.roots[id]
   if(!owner||node.dataset.compiledPlacement!=='flow')continue
   const nodes=flowNodes.get(owner)??[]
   nodes.push(node);flowNodes.set(owner,nodes)
  }
  const relayout=()=>{if(stopped)return
   for(const id of activeContainers()){const view=views.get(id);if(!view)continue
    const scroll=view.toc&&view.flow?.scroll
    if(scroll)scroll.style.marginLeft=`${flowRuntimeTocShellLayout(view.toc!.open).articleInsetPx}px`
    view.view.resize()
   }
   for(const node of flowNodes.get(activeRootId??'')??[]){const id=node.dataset.compiledNode!;if(node.style.display!=='none'&&project.instances[id])placeNode(id,node,project.instances[id])}
   for(const id of activeContainers()){const view=views.get(id);if(!view)continue
    const instance=project.instances[id],flow=targets.get(id)?.dataset.compiledPlacement==='flow',natural=instance&&resolveComponentContainerSizing(instance,flow?'flow':'free')?.naturalHeight
    Object.assign(view.root.style,{position:natural?'relative':'absolute',inset:natural?'auto':'0px'})
    const paper=view.flow?.paper,scroll=view.flow?.scroll
    if(paper&&scroll){Object.assign(scroll.style,{position:natural?'relative':'absolute',inset:natural?'auto':'0px',overflow:natural?'visible':'auto'});paper.style.minHeight=natural?'0px':'100%';if(natural){const css=browser.getComputedStyle(scroll),height=Math.ceil(paper.scrollHeight+(parseFloat(css.paddingTop)||0)+(parseFloat(css.paddingBottom)||0));view.root.style.height=`${height}px`}else view.root.style.height='100%'}
    if(paper)view.view.resize();if(view.camera){const size=viewport(id);const worldNode=view.content.querySelector<HTMLElement>('[data-component-spatial-world]');if(worldNode)worldNode.style.transform=`matrix(${componentSpatialCameraMatrix(view.camera.read(),{x:0,y:0,...size}).join(',')})`;const graph=view.content.querySelector<SVGSVGElement>('[data-compiled-spatial-graph]');if(graph)paintComponentSpatialGraph(dom,project,id,graph,view.camera.read(),size)}paintFlowAnchors(view,id)}paintGlobals()}
  for(const surface of componentContainers(original)){const section=shell.querySelector<HTMLElement>(`[data-compiled-surface="${CSS.escape(surface.id)}"]`);if(!section)continue;const content=section.querySelector<HTMLElement>(':scope > [data-compiled-surface-content]')!,view=new PlaybackViewSession({chrome:!hostNavigationExplicitlyHidden(artifact.course.playback)}),viewportElement=(section.dataset.pageBackdrop='transparent',view.mount(section)),host=dom.createElement('div');viewportElement.append(host);host.append(content);section.dataset.pageBackdrop='transparent';if(surface.designSize){host.dataset.canvasWidth=String(surface.designSize.width);host.dataset.canvasHeight=String(surface.designSize.height)}view.register({id:surface.id,kind:surface.kind,root:host,content,onObservationChange:paintGlobals});view.activate(surface.id)
  const releases:Array<()=>void>=[],entry:SurfaceView={root:section,host,content,view,off:()=>releases.forEach(off=>off())};views.set(surface.id,entry)
  // A slide can contain several reading areas. Only the owning surface may
  // observe and reflow its body, including when a second Flow is nested inside.
  const flowBody=surface.kind==='flow'?content.querySelector<HTMLElement>(`[data-compiled-flow-body="${CSS.escape(surface.id)}"]`):null
  const paper=flowBody?.parentElement,scroll=paper?.parentElement
  if(flowBody&&paper&&scroll)entry.flow={scroll,paper,body:flowBody}
  const reading=createFlowReadingNavigation(()=>entry.flow,(id,kind)=>targets.get(kind==='chapter'?resolveFlowChapterEntry(project,surface.id,id):id))
  entry.cancelReading=reading.cancel
  const observation={readZoom:()=>view.state.zoom,setZoom:(zoom:number)=>view.zoomTo(zoom),reset:()=>{view.reset();reading.goToInstance(null)}}
  const flowObservation=entry.flow?{...observation,...reading}:observation
  releases.push(navigation.registerObservation(surface.id,flowObservation),view.subscribe(navigation.changed))
  releases.push(reading.dispose)
  if(entry.flow){
   const {scroll,body}=entry.flow
   releases.push(observeFlowReading(scroll,body,navigation.changed))
   const bilateral=observeFlowRuntimeLayout(body,()=>project,message=>report(message,{severity:'error',code:'flow-bilateral-layout'}))
   releases.push(()=>bilateral.destroy())
  }
  if(surface.kind==='spatial'){const camera=createComponentSpatialCameraPort(surface.spatial?.home??{x:0,y:0,zoom:1}),session={frameId:null as string|null,stepIndex:null as number|null};entry.camera=camera;releases.push(camera.subscribe(relayout),bindSpatialInput(content,camera),navigation.registerCamera(surface.id,camera,{frameId:()=>session.frameId,selectFrame:value=>{session.frameId=value},stepIndex:()=>session.stepIndex,selectStep:index=>{session.stepIndex=index},viewport:()=>viewport(surface.id)}))}
   if(surface.kind==='flow'&&surface.flow?.layout.toc!=='hidden'&&!hostNavigationExplicitlyHidden(artifact.course.playback))entry.toc=mountComponentFlowToc(section,surface.id,teacher.forContainer?.(surface.id)??teacher,{onOpenChange:relayout})
 }
 for(const [id,element]of roots)world.bind(id,element)
 for(const [id,element]of targets)world.bindTarget(id,element)
 world.bindTarget(artifact.id,shell);for(const [id,view]of views)world.bindTarget(id,view.root)
 let presentedRoot:string|null|undefined,selectedStates=new Map<string,string|null>()
 let lastResources:DocumentResources|undefined
 const inlineChildren=new Set<string>()
 const painted=new Map<string,ComponentInstance>(),paintedContainers=new Map<string,ComponentInstance>()
 const staticVariants=new Map<string,number>(),sectionStates=new Map<string,boolean>()
 for(const [id,content]of roots)if(content.dataset.compiledStaticVariant!==undefined)
  staticVariants.set(id,Number(content.dataset.compiledStaticVariant))

 function projectSelection(refresh:boolean):Set<string>{
  const selections=new Map(playbackIndex.presentationContainers.map(id=>[id,navigation.currentStateId(id)]))
  if(!refresh&&[...selections].every(([id,state])=>state===(selectedStates.get(id)??null)))return new Set()
  let next=original
  const candidates=new Set<string>()
  for(const [id,state]of selections){
   const old=selectedStates.get(id)
   if(old)for(const target of playbackIndex.stateTargets[id]?.[old]??[])candidates.add(target)
   if(state){
    next=resolveComponentPresentation(next,id,state)
    for(const target of playbackIndex.stateTargets[id]?.[state]??[])candidates.add(target)
   }
  }
  selectedStates=selections
  const changed=new Set<string>()
  for(const id of candidates){
   if(!samePresentationInstance(project.instances[id],next.instances[id]))changed.add(id)
   else if(next!==original&&next.instances[id])next.instances[id]=project.instances[id]
  }
  if(changed.size||refresh)project=next
  return changed
 }

 function updateInline(changed:ReadonlySet<string>,rebuild:boolean):Set<string>{
  const owners=new Set(rebuild?Object.keys(playbackIndex.inline):[])
  for(const id of changed){
   if(Object.hasOwn(playbackIndex.inline,id))owners.add(id)
   const parent=playbackIndex.parents[id]
   if(parent&&Object.hasOwn(playbackIndex.inline,parent))owners.add(parent)
  }
  const changedChildren=new Set<string>()
  const unchecked=rebuild?new Set(inlineChildren):undefined
  const place=(id:string,inline:boolean)=>{
   unchecked?.delete(id)
   if(inline===inlineChildren.has(id))return
   const node=targets.get(id)
   painted.delete(id)
   if(inline){inlineChildren.add(id);if(node)node.style.display='none'}
   else{
    inlineChildren.delete(id)
    if(node){node.style.display='';world.bind(id,roots.get(id)!);world.bindTarget(id,node)}
   }
   changedChildren.add(id)
  }
  for(const owner of owners){
   const entry=playbackIndex.inline[owner]
   let current=entry.base
   for(const [container,state]of selectedStates){
    const ids=state&&entry.states[container]?.[state]
    if(ids)current=ids
   }
   for(const id of entry.authored){
    const instance=project.instances[id]
    place(id,current.includes(id)||!instance?.frame&&!instance?.flowPlacement)
   }
  }
  for(const id of unchecked??[])place(id,false)
  return changedChildren
 }

 function showRoot(id:string,visible:boolean){
  for(const container of playbackIndex.containers[id]??[]){
   const view=views.get(container)
   if(!view)continue
   if(!visible&&!view.root.hidden)view.cancelReading?.()
   view.root.hidden=!visible;view.root.style.display=visible?'':'none'
  }
  const program=programRoots.get(id)
  if(program)program.hidden=!visible
 }

 function paintNodes(ids:ReadonlySet<string>):string[]{
  const changedTextRanges:string[]=[]
  for(const id of ids){
   const node=targets.get(id),instance=project.instances[id],content=roots.get(id)
   if(!node||!content||!instance||inlineChildren.has(id)||painted.get(id)===instance)continue
   painted.set(id,instance)
   const presentation=placeNode(id,node,instance)
   const stage=node.querySelector<HTMLElement>(':scope > [data-compiled-stage]')!
   if(presentation.section&&sectionStates.get(id)!==presentation.section.collapsedByDefault){
    sectionStates.set(id,presentation.section.collapsedByDefault);(stage as HTMLDetailsElement).open=presentation.section.open
   }
   const variants=artifact.staticViews[id]
   if(!variants)continue
   const signature=compiledViewSignature(instance),variant=variants.findIndex(view=>view.signature===signature)
   if(variant<0||staticVariants.get(id)===variant)continue
   for(const child of [...content.childNodes])if(!(child instanceof browser.HTMLElement&&child.dataset.componentInstanceId))child.remove()
   const template=dom.createElement('template')
   template.innerHTML=replaceAssets(variants[variant].html)
   content.prepend(template.content);staticVariants.set(id,variant);changedTextRanges.push(id)
  }
  return changedTextRanges
 }

 function paintContainers(){
  const orderedLayers=new Map<HTMLElement,HTMLElement[]>()
  for(const id of activeContainers()){
   const instance=project.instances[id],view=views.get(id),container=componentSurface(project,id)
   if(!container||!view||paintedContainers.get(id)===instance)continue
   const previous=paintedContainers.get(id)
   paintedContainers.set(id,instance)
   applyComponentBackgroundPaint(view.root,resolveComponentSurfaceBackground(project,container),id=>assetUrls[id])
   if(view.flow){
    const {paper,scroll}=view.flow
    paper.style.width='100%';paper.style.padding=flowPaperPadding(container.flow?.layout);paper.style.containerType='inline-size'
    scroll.style.padding=flowScrollPadding(container.flow?.layout)
    paper.style.maxWidth=flowPaperMaxWidth(container.flow?.layout??{readingWidth:860,wideContentWidth:1100})
   }
   if(previous?.childIds===instance.childIds)continue
   for(const childId of container.childIds){
    const node=targets.get(childId),parent=node?.parentElement
    if(!node||!parent)continue
    const list=orderedLayers.get(parent)??[]
    list.push(node);orderedLayers.set(parent,list)
   }
  }
  const changedLayers=[...orderedLayers].filter(([parent,list])=>{
   const members=new Set(list),current=[...parent.children].filter(node=>members.has(node as HTMLElement))
   return current.some((node,index)=>node!==list[index])
  })
  if(changedLayers.length){
   world.beforeProjectionMutation()
   try{for(const [parent,list]of changedLayers)for(const node of list)parent.append(node)}
   finally{world.afterProjectionMutation()}
  }
 }

 async function update(refresh=false){
  if(stopped)return
  const initial=presentedRoot===undefined,oldRoot=presentedRoot,rootChanged=oldRoot!==activeRootId
  // Explicit host refresh can expose in-place source binding edits. Navigation only changes the compiled presentation.
  if(refresh){playbackIndex=createCompiledPlaybackIndex(original);painted.clear();paintedContainers.clear()}
  const changed=projectSelection(refresh)
  if(initial){
   for(const id of original.rootIds)showRoot(id,id===activeRootId)
   applyComponentBackgroundPaint(shell,resolveComponentBackground(project),id=>assetUrls[id])
  }else if(rootChanged){
   if(oldRoot)showRoot(oldRoot,false)
   if(activeRootId)showRoot(activeRootId,true)
  }
  presentedRoot=activeRootId
  const inlineChanged=updateInline(changed,initial||refresh)
  const dirty=new Set([...changed,...inlineChanged])
  // The ancestor's frame, placement or visibility can affect mounted children
  // even when their own authored fields are identical.
  for(const id of dirty)for(const child of project.instances[id]?.childIds??[])dirty.add(child)
  const visible=new Set([...dirty].filter(id=>playbackIndex.roots[id]===null||playbackIndex.roots[id]===activeRootId))
  if(initial||refresh)for(const id of playbackIndex.globals)visible.add(id)
  if(rootChanged||refresh)for(const id of activeMembers())visible.add(id)
  const changedTextRanges=paintNodes(visible)
  const geometryChanged=initial||refresh||rootChanged||visible.size>0
  if(geometryChanged){paintContainers();relayout()}
  if(rootChanged){
   for(const id of activeMembers())dirty.add(id)
   if(oldRoot)for(const id of playbackIndex.members[oldRoot]??[])dirty.add(id)
  }
  const resourcesChanged=lastResources!==playbackResources
  lastResources=playbackResources
  await world.sync(project,playbackResources,initial||refresh?undefined:{
   instanceIds:dirty,resourcesChanged,targetSnapshotChanged:changed.size>0,
  })
  if(stopped)return
  for(const id of changedTextRanges)world.notifyTextRanges(id)
  // Natural heights can change when a newly visible Flow mounts its live media or content.
  if(geometryChanged&&activeContainers().some(id=>project.instances[id]?.container?.kind==='flow'))relayout()
  navigation.changed()
 }
 ready=update();await ready
 await navigation.initializeSpatialPlayback(controller.signal)
  pointerChrome=mountPlaybackNavigationChrome(hostRoot,navigation,{content:root,playback:artifact.course.playback,report,onAuthoredCommand:command=>world.dispatchPresenterCommand(command),authoredCommands:()=>world.readPresenterCommands(),canAuthoredCommand:command=>world.canDispatchPresenterCommand(command)})
  navigationTasks=navigation.createKeyTasks();keys=!hasPresentation||options.keyboardNavigation===false?undefined:attachComponentPlatformNavigationKeys({root,navigation:navigationTasks,keyboardNavigation:artifact.course.playback?.keyboardNavigation??true,presenter:artifact.course.playback?.presenter??{enabled:true,strategy:'scene-navigation',additionalBindings:[]},onAuthoredCommand:command=>world.dispatchPresenterCommand(command),onError:error=>report(String(error))})
  observer=typeof browser.ResizeObserver==='function'?new browser.ResizeObserver(relayout):undefined;observer?.observe(root);for(const view of views.values()){observer?.observe(view.root);if(view.flow)observer?.observe(view.flow.body)}root.addEventListener('load',relayout,true);root.addEventListener('toggle',relayout,true);removeLayoutListeners=()=>{root.removeEventListener('load',relayout,true);root.removeEventListener('toggle',relayout,true)};void dom.fonts?.ready.then(relayout)
 offPlacement=teacher.subscribePlacement?.(paintGlobals);offNavigation=teacher.subscribe(paintGlobals)
 for(const diagnostic of artifact.diagnostics)report(`${diagnostic.instanceId??''} ${diagnostic.message}`,{severity:diagnostic.blocking===false?'warning':'error',code:diagnostic.code,instanceId:diagnostic.instanceId})
 return {runtime:world,navigation,ready,next:()=>navigation.execute({type:'step.next'}),previous:()=>navigation.execute({type:'step.previous'}),go:(id:string,targetStateId?:string)=>navigation.execute({type:'scene.go',sceneId:id,targetStateId}),camera:(id:string)=>views.get(id)?.camera,observation:(id:string)=>views.get(id)?.view,update:()=>update(true),
  dispose,
 }
 }catch(error){try{await dispose()}catch{/* Preserve the initialization failure over any later cleanup error. */}throw error}
}
