import {afterEach,expect,it,vi} from 'vitest'
import {NavigationControlBindings,missingNavigationControls,navigationCoverage} from '../../src/player/behaviors/navigation/navigationControls'
import {createNavigationControlBinder} from '../../src/player/behaviors/navigation/bindNavigationControl'
import {navigationFallbackRect} from '../../src/player/componentPlatform/navigationFallbackPlacement'
import {mountPlaybackNavigationChrome} from '../../src/player/componentPlatform/playbackNavigationChrome'
import type {TeacherControllerAction,TeacherControllerPort,TeacherControllerSnapshot} from '../../src/shared/contracts/component-platform/teacherController'
const snapshot=():TeacherControllerSnapshot=>({locationId:'a',interactive:true,scenes:[{id:'a',name:'A',targets:[{id:'clue',name:'Clue',kind:'state',action:{type:'scene.go',sceneId:'a',targetStateId:'clue'}}]},{id:'b',name:'B'}],progress:{sceneIndex:0,sceneCount:2,sceneName:'A',stepIndex:0,stepCount:2,stepName:''},zoom:1,muted:false,fullscreen:false})
afterEach(()=>{vi.useRealTimers();document.body.replaceChildren()})
it('registered mounts respect scoped lifetime and do not turn legitimate disabled progression into a missing control',async()=>{
 const bindings=new NavigationControlBindings();let visible=true,scope:string|null|undefined='a';const changed=vi.fn();bindings.subscribe(changed)
 const stop=bindings.register({actions:[{type:'step.next'}],present:()=>visible},()=>scope)
 await Promise.resolve();expect(changed).toHaveBeenCalledOnce();expect(bindings.read('b').actions).toEqual([])
 expect(navigationCoverage(snapshot(),bindings.read('a'))).toMatchObject({next:true,needsNext:true,needsDirectory:false})
 visible=false;expect(bindings.read('a').actions).toEqual([]);visible=true;scope=null;expect(bindings.read('a').actions).toEqual([])
 scope=undefined;expect(bindings.read('b').actions).toHaveLength(1);stop();expect(bindings.read('a').actions).toEqual([])
 bindings.dispose();bindings.register({actions:[{type:'step.next'}],present:()=>true});expect(bindings.read().actions).toEqual([])
})
it('invalid destinations do not cover navigation; directory and step bindings have different responsibilities',()=>{
 expect(navigationCoverage(snapshot(),{actions:[{type:'scene.go',sceneId:'deleted'}]})).toMatchObject({next:false,directory:false,needsDirectory:true})
 expect(navigationCoverage(snapshot(),{actions:[{type:'scene.open-picker'}]})).toMatchObject({next:false,directory:true,needsNext:true})
 const state=snapshot();state.progress!.stepIndex=1
 expect(navigationCoverage(state,{actions:[{type:'scene.go',sceneId:'a'}]}).previous).toBe(true)
 expect(navigationCoverage(state,{actions:[{type:'scene.go',sceneId:'a',targetStateId:'clue'}]}).previous).toBe(false)
})
it('safe placement uses real free space and declines a fully occupied host instead of shifting or obscuring content',()=>{
 const host={left:0,top:0,right:800,bottom:600}
 expect(navigationFallbackRect(host,190,44,[{left:20,top:10,right:780,bottom:500}])).not.toBeNull()
 expect(navigationFallbackRect(host,190,44,[host])).toBeNull()
})
function mounted(settings?: {hostNavigation?:'intentionally-hidden';presenter?:'authored-command'}){
 const root=document.createElement('main'),content=document.createElement('article');root.append(content);document.body.append(root)
 vi.spyOn(root,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}})
 let state=snapshot();const listeners=new Set<()=>void>(),bindings=new NavigationControlBindings(),execute=vi.fn(async()=>true),authored=vi.fn(async()=>true)
 const navigation:TeacherControllerPort={read:()=>state,readLocation:()=>state.locationId,subscribe:f=>{listeners.add(f);return()=>{listeners.delete(f)}},execute,canExecute:()=>false,setCollapsed(){},moveBy(){},setZoom(){},resetView(){},readControls:()=>bindings.read(state.locationId??undefined),subscribeControls:bindings.subscribe}
 const chrome=mountPlaybackNavigationChrome(root,navigation,{content,playback:{controls:'none',keyboardNavigation:false,presenter:{enabled:true,strategy:settings?.presenter??'scene-navigation',additionalBindings:[]},hostNavigation:settings?.hostNavigation},authoredCommands:()=>['next'],onAuthoredCommand:authored,graceMs:20})
 return {root,content,chrome,bindings,execute,authored,set(stateValue:TeacherControllerSnapshot){state=stateValue;for(const f of listeners)f()}}
}
it('controls:none no longer suppresses missing fallback, grace prevents flashes, late completion removes UI without altering the article',async()=>{
 vi.useFakeTimers();const h=mounted()
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 await vi.advanceTimersByTimeAsync(21)
 const chrome=h.root.querySelector<HTMLElement>('[data-playback-chrome="navigation"]')!
 expect(chrome.style.width).toBe('52px');expect(chrome.style.pointerEvents).toBe('none')
 expect(chrome.querySelectorAll('button')).toHaveLength(1)
 ;(chrome.querySelector('[data-control="collapse"]') as HTMLButtonElement).click()
 expect((chrome.querySelector('[data-control="next"]') as HTMLButtonElement).disabled).toBe(true)
 expect(h.content.style.cssText).toBe('')
 const off=h.bindings.register({actions:[{type:'step.next'}],present:()=>true});await Promise.resolve()
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 off();await Promise.resolve();expect(h.root.querySelector('[data-playback-chrome]')).not.toBeNull()
 h.chrome.destroy();await vi.runOnlyPendingTimersAsync();expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
})
it('explicit opt-out stays hidden and authored-command fallback dispatches content command instead of changing scenes',async()=>{
 vi.useFakeTimers();const hidden=mounted({hostNavigation:'intentionally-hidden'});await vi.advanceTimersByTimeAsync(30);expect(hidden.root.querySelector('[data-playback-chrome]')).toBeNull();hidden.chrome.destroy()
 const h=mounted({presenter:'authored-command'});await vi.advanceTimersByTimeAsync(30)
 ;(h.root.querySelector('[data-control="collapse"]') as HTMLButtonElement).click()
 ;(h.root.querySelector('[data-control="next"]') as HTMLButtonElement).click();await Promise.resolve()
 expect(h.authored).toHaveBeenCalledWith('next');expect(h.execute).not.toHaveBeenCalled();h.chrome.destroy()
})
it('keeps the mounted expanded fallback and current progress through consecutive location grace periods',async()=>{
 vi.useFakeTimers();const h=mounted();await vi.advanceTimersByTimeAsync(21)
 const chrome=h.root.querySelector<HTMLElement>('[data-playback-chrome="navigation"]')!
 ;(chrome.querySelector('[data-control="collapse"]') as HTMLButtonElement).click()
 const width=chrome.style.width
 const next=snapshot();next.locationId='b';next.progress={sceneIndex:1,sceneCount:2,sceneName:'B',stepIndex:0,stepCount:1,stepName:''}
 h.set(next)
 expect(h.root.querySelector('[data-playback-chrome]')).toBe(chrome)
 expect(chrome.querySelector('[data-control="collapse"]')?.getAttribute('aria-expanded')).toBe('true')
 expect(chrome.style.width).toBe(width)
 expect(chrome.querySelector('.progress')?.textContent).toContain('2 / 2')
 await vi.advanceTimersByTimeAsync(10);h.set(snapshot())
 expect(h.root.querySelector('[data-playback-chrome]')).toBe(chrome)
 expect(chrome.querySelector('.progress')?.textContent).toContain('1 / 2')
 await vi.advanceTimersByTimeAsync(21)
 expect(h.root.querySelector('[data-playback-chrome]')).toBe(chrome)
 expect(chrome.querySelector('[data-control="collapse"]')?.getAttribute('aria-expanded')).toBe('true')
 h.chrome.destroy()
})
it('waits for new-page author bindings without flashing and retires an existing fallback as soon as coverage is complete',async()=>{
 vi.useFakeTimers();const h=mounted();await vi.advanceTimersByTimeAsync(21)
 const chrome=h.root.querySelector<HTMLElement>('[data-playback-chrome="navigation"]')!
 ;(chrome.querySelector('[data-control="collapse"]') as HTMLButtonElement).click()
 const next=snapshot();next.locationId='b';next.progress={sceneIndex:1,sceneCount:2,sceneName:'B',stepIndex:0,stepCount:1,stepName:''}
 h.set(next)
 const offB=h.bindings.register({actions:[{type:'step.previous'}],present:()=>true},()=> 'b');await Promise.resolve()
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 h.set(snapshot());offB();await Promise.resolve()
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 await vi.advanceTimersByTimeAsync(10)
 const offA=h.bindings.register({actions:[{type:'step.next'}],present:()=>true},()=> 'a');await Promise.resolve()
 await vi.advanceTimersByTimeAsync(21)
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 offA();await Promise.resolve()
 expect(h.root.querySelector('[data-control="collapse"]')?.getAttribute('aria-expanded')).toBe('true')
 h.set({...snapshot(),interactive:false})
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
 h.chrome.destroy();await vi.runOnlyPendingTimersAsync()
 expect(h.root.querySelector('[data-playback-chrome]')).toBeNull()
})
it('a full-size authored iframe still gets only a folded controller and produces no placement diagnostic',async()=>{
 vi.useFakeTimers();const h=mounted(),iframe=document.createElement('iframe');h.content.append(iframe)
 vi.spyOn(iframe,'getBoundingClientRect').mockReturnValue(h.root.getBoundingClientRect())
 await vi.advanceTimersByTimeAsync(30)
 const chrome=h.root.querySelector<HTMLElement>('[data-playback-chrome="navigation"]')!
 expect(chrome.querySelectorAll('button')).toHaveLength(1);expect(chrome.style.width).toBe('52px')
 expect(h.content.style.cssText).toBe('')
 h.chrome.sync();h.chrome.sync();expect(h.root.querySelectorAll('[data-playback-chrome="navigation"]')).toHaveLength(1)
 expect(h.bindings.read().actions).toEqual([])
 h.chrome.destroy()
})

it('keeps the folded and expanded fallback off an authored console even with a full-frame iframe',async()=>{
 vi.useFakeTimers()
 const h=mounted(),iframe=document.createElement('iframe')
 h.content.append(iframe)
 vi.spyOn(iframe,'getBoundingClientRect').mockReturnValue(h.root.getBoundingClientRect())
 await vi.advanceTimersByTimeAsync(30)
 const chrome=h.root.querySelector<HTMLElement>('[data-playback-chrome="navigation"]')!
 const panel=chrome.querySelector<HTMLElement>('.guoling-controller')!
 vi.spyOn(panel,'getBoundingClientRect').mockImplementation(()=>new DOMRect(
   parseFloat(chrome.style.left),parseFloat(chrome.style.top),parseFloat(chrome.style.width),parseFloat(chrome.style.height)))
 const authored=document.createElement('nav')
 authored.className='guoling-controller'
 h.content.append(authored)
 const frame=new DOMRect(566,530,220,64)
 vi.spyOn(authored,'getBoundingClientRect').mockReturnValue(frame)
 const clear=()=>{
   const actual=panel.getBoundingClientRect()
   expect(actual.right<=frame.left||actual.bottom<=frame.top).toBe(true)
   expect(actual.left>=0&&actual.top>=0&&actual.right<=800&&actual.bottom<=600).toBe(true)
 }
 h.chrome.sync()
 clear()
 ;(panel.querySelector('[data-control="collapse"]') as HTMLButtonElement).click()
 expect(panel.getBoundingClientRect().width).toBeGreaterThan(frame.left)
 clear()
 expect(authored.style.cssText).toBe('')
 expect(h.content.style.cssText).toBe('')
 h.chrome.destroy()
})

it('hands navigation to a usable lesson modal and resumes checking actual page controls on dismissal', async () => {
  vi.useFakeTimers()
  const h = mounted(), state = snapshot()
  state.lessonOrder = ['a', 'b']
  state.progress!.stepCount = 1
  h.set(state)
  h.content.innerHTML = '<section><button>Continue</button></section>' +
    '<div role="dialog" aria-modal="true" hidden><button>Finish this task</button></div>'
  const page = h.content.querySelector('section')!, dialog = h.content.querySelector('div')!
  const next = page.querySelector('button')!, remedy = dialog.querySelector('button')!
  for (const button of [next, remedy]) vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(h.root.getBoundingClientRect())
  const authored = vi.fn(), releases = new Map<number, () => void>(), transitions: string[][] = []
  h.content.addEventListener('click', authored)
  const binder = createNavigationControlBinder({
    root: h.content, live: () => true, read: () => state, canExecute: () => true, execute: h.execute,
    report(id, action, visible, modal) {
      releases.get(id)?.()
      releases.set(id, h.bindings.register({ actions: [action], present: () => visible, modal }))
      transitions.push(missingNavigationControls(state, h.bindings.read()))
    },
    remove(id) { releases.get(id)?.(); releases.delete(id) },
  })
  const fallback = () => h.root.querySelector('[data-playback-chrome]')
  try {
    const releaseNext = binder.bind(next, { type: 'scene.go', sceneId: 'b' }, 'authored')
    binder.bind(remedy, { type: 'scene.go', sceneId: 'a' }, 'authored')
    await vi.advanceTimersByTimeAsync(30)
    expect(fallback()).toBeNull()
    transitions.length = 0
    page.inert = true
    dialog.hidden = false
    await vi.advanceTimersByTimeAsync(32)
    expect(transitions).toEqual([[], []])
    expect(fallback()).toBeNull()
    remedy.click()
    expect(authored).toHaveBeenCalledOnce()
    expect(h.execute).not.toHaveBeenCalled()
    remedy.disabled = true
    await vi.advanceTimersByTimeAsync(32)
    expect(fallback()).not.toBeNull()
    remedy.disabled = false
    await vi.advanceTimersByTimeAsync(32)
    expect(fallback()).toBeNull()
    releaseNext()
    dialog.hidden = true
    page.inert = false
    await vi.advanceTimersByTimeAsync(32)
    expect(fallback()).not.toBeNull()
  } finally { binder.dispose(); h.chrome.destroy() }
})
