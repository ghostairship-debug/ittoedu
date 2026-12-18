import { expect, it, vi } from 'vitest'
import { createTextData } from '../../src/components/text'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { resolveGroupSelectionIntent } from '../../src/renderer/documents/containerEditingContext'
import { createSlideWorkspaceAuthoringController } from '../../src/renderer/ui/workspaceSlideAuthoring'
import { freeSurfaceTargets, marqueeFreeTargets } from '../../src/renderer/componentPlatform/surfaces/slide/targets'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const identity = [1,0,0,1,0,0] as const
function fixture() {
  let next=0
  const p=createBlankCourseProjectV10('Groups',()=>['project','slide'][next++])
  p.definitions.group={id:'group',role:'content',implementation:{kind:'builtin',key:'guoling.group'}}
  p.definitions.text={id:'text',role:'content',implementation:{kind:'builtin',key:'guoling.text'}}
  const frame=(x:number,y:number,w=100,h=40)=>({width:w,height:h,transform:[1,0,0,1,x,y] as [number,number,number,number,number,number]})
  p.instances.slide.childIds=['outer','peer']
  p.instances.outer={id:'outer',definitionId:'group',data:{},childIds:['inner','sibling'],frame:frame(40,30,500,300)}
  p.instances.inner={id:'inner',definitionId:'group',data:{},childIds:['text'],frame:frame(20,20,200,120)}
  p.instances.text={id:'text',definitionId:'text',data:{},frame:frame(10,10)}
  p.instances.sibling={id:'sibling',definitionId:'text',data:{},frame:frame(260,20)}
  p.instances.peer={id:'peer',definitionId:'text',data:{},frame:frame(650,30)}
  for (const instance of Object.values(p.instances)) if (instance.definitionId === 'text') instance.data = JSON.parse(JSON.stringify(createTextData(instance.id)))
  return p
}

it('keeps the concrete member, group and peer identities for direct selection',()=>{
 const p=fixture()
 expect(resolveGroupSelectionIntent(p,'slide','text')).toEqual({instanceId:'text',groupId:'outer'})
 expect(resolveGroupSelectionIntent(p,'slide','inner')).toEqual({instanceId:'inner',groupId:'outer'})
 expect(resolveGroupSelectionIntent(p,'slide','outer')).toEqual({instanceId:'outer',groupId:null})
 expect(resolveGroupSelectionIntent(p,'slide','sibling')).toEqual({instanceId:'sibling',groupId:'outer'})
 expect(resolveGroupSelectionIntent(p,'slide','peer')).toEqual({instanceId:'peer',groupId:null})
})

it('moves a member on its first press and moves the group from its edge in separate Session transactions',async()=>{
 const p=fixture(),h=await createV10StoreHost(p),id=h.first.documentId,report=vi.fn()
 const c=createSlideWorkspaceAuthoringController({
   read:()=>{const v=h.bridge.read();return {project:v.editingProject!,surfaceId:v.surfaceId!,documentId:id,activeGroupId:v.activeGroupId,activeStateId:v.activeStateId,selectedInstanceIds:v.selectedInstanceIds}},
   capture:()=>h.bridge.captureOwnedTarget(),select:ids=>h.bridge.selectInstances(id,ids),
   selectCanvas:(ids,group)=>h.bridge.selectInstances(id,ids,undefined,group),
   commit:(edits,target,group)=>h.bridge.editCaptured(h.bridge.capture(edits,target),group),report
 })
 try {
  c.pointerDown({x:80,y:70},identity)
  expect(h.bridge.read()).toMatchObject({selectedInstanceIds:['text'],activeGroupId:'outer'})
  await c.pointerUp({x:103,y:87,altKey:true},identity)
  expect(h.model().project.instances.text.frame!.transform.slice(4)).toEqual([33,27])
  expect(h.model().project.instances.sibling).toEqual(p.instances.sibling)
  expect(h.model().project.instances.outer).toEqual(p.instances.outer)
  expect(h.first.read().undoDepth).toBe(1)
  await h.bridge.undo()
  expect(h.model().project.instances.text).toEqual(p.instances.text)
  c.pointerDown({x:235,y:50},identity)
  expect(h.bridge.read()).toMatchObject({selectedInstanceIds:['outer'],activeGroupId:null})
  await c.pointerUp({x:255,y:70,altKey:true},identity)
  expect(h.model().project.instances.outer.frame!.transform.slice(4)).toEqual([60,50])
  expect(h.model().project.instances.text).toEqual(p.instances.text)
  expect(h.model().project.instances.sibling).toEqual(p.instances.sibling)
  expect(h.first.read().undoDepth).toBe(1)
  await h.bridge.undo()
  expect(h.model().project.instances.outer).toEqual(p.instances.outer)
  // An explicit group selection survives a drag from within a member.
  // A click in the same situation still selects the member for editing.
  h.bridge.selectInstances(id,['outer'],undefined,null)
  c.pointerDown({x:80,y:70},identity)
  expect(Object.keys(c.pointerMove({x:101,y:91,altKey:true},identity).preview)).toEqual(['outer'])
  await c.pointerUp({x:101,y:91,altKey:true},identity)
  expect(h.model().project.instances.outer.frame!.transform.slice(4)).toEqual([61,51])
  expect(h.model().project.instances.text).toEqual(p.instances.text)
  await h.bridge.undo()
  h.bridge.selectInstances(id,['outer'],undefined,null)
  c.pointerDown({x:315,y:65},identity);await c.pointerUp({x:315,y:65},identity)
  expect(h.bridge.read()).toMatchObject({selectedInstanceIds:['sibling'],activeGroupId:'outer'})
  h.bridge.selectInstances(id,['text'],undefined,'outer');h.bridge.leaveGroup(id)
  expect(h.bridge.read().selectedInstanceIds).toEqual(['outer'])
  expect(h.bridge.read().activeGroupId).toBeNull()
  h.bridge.selectInstances(id,[],undefined,null);expect(h.bridge.read()).toMatchObject({selectedInstanceIds:[],activeGroupId:null})
  expect(report).not.toHaveBeenCalled()
 } finally {h.bridge.dispose()}
})

it('marquee requires full containment and only selects descendants in its explicit group scope',()=>{
 const t=freeSurfaceTargets(fixture(),'slide')
 expect(marqueeFreeTargets(t,{x:0,y:0},{x:100,y:100})).toEqual([])
 expect(marqueeFreeTargets(t,{x:0,y:0},{x:550,y:340})).toEqual(['outer'])
 expect(marqueeFreeTargets(t,{x:69,y:59},{x:171,y:101},'outer')).toEqual(['text'])
 expect(marqueeFreeTargets(t,{x:59,y:49},{x:261,y:171},'outer')).toEqual(['text'])
 expect(marqueeFreeTargets(t,{x:0,y:0},{x:1000,y:1000},'outer')).not.toContain('peer')
})
