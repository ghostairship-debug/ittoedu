import {test,expect,type ElectronApplication,type Page} from '@playwright/test'
import {copyFileSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {launchM20,closeM20} from './helpers/g20M20Harness'
import {sendLive} from './helpers/glxLiveSend'
import {bounds,canvasFrame,center,docState,drag,editText,mode,openLiveCanvas,screenshot} from './helpers/glxLiveCanvas'
import {openCourseProjectV10Archive} from '../../src/core/drivers/codecs/courseProjectV10Archive'
test.use({trace:'off',screenshot:'off',video:'off'})
test('harbor first drag, local edit and handback in the live GLX',async({},info)=>{
  const file=process.env.GLX_FILE,dir=process.env.GLX_RECEIPT,ai=process.env.GLX_AI_EDIT==='yes'
  test.skip(!file||!dir)
  if(!file||!dir)return
  test.setTimeout(510000)
  mkdirSync(dir)
  const workspace=join(dir,'workspace'),name='雾港晚班船.glx',copy=join(workspace,name)
  mkdirSync(workspace);copyFileSync(file,copy)
  const log:any={file,copy,ai,startedAt:Date.now(),steps:[]}, record=()=>writeFileSync(join(dir,'edit.json'),JSON.stringify(log,null,2))
  let app:ElectronApplication|undefined,page!:Page,id:string
  const selectors={button:'[data-id="moon"]',pin:'[data-id="moon"] .marker',label:'[data-id="moon"] .marker',image:'.scene img',title:'h1',other:'[data-id="ship"]'}
  const frame=()=>canvasFrame(page,selectors.button)
  const view=async()=>bounds(await frame(),selectors)
  const state=()=>docState(page,id)
  const launch=async(cold:boolean)=>{
    const start=Date.now()
    const d=await launchM20({directory:info.outputDir,workspace,profile:info.outputPath(cold?'new':'first')},
      ai&&!cold?{oauthModel:'gpt-6-luna',oauthEffort:'high',oauthNativeConcurrency:'owner',windowTimeoutMs:60000}:{})
    page=d.page;app=d.app
    id=await openLiveCanvas(app,page,workspace,name)
    await mode(page,'编辑')
    await frame()
    log.steps.push({op:cold?'reopen':'open',pid:app.process().pid,ms:Date.now()-start})
    record()
  }
  const snap=async(op:string)=>{
    const {project,...history}=await state(),boxes=await view()
    log.steps.push({op,time:Date.now(),...history,boxes});record()
    await screenshot(app!,page,dir,op)
    return {project,boxes,...history}
  }
  const depth=async(n:number)=>expect.poll(async()=>(await state()).undoDepth,{timeout:6000}).toBe(n)
  const label='月', title='雾港 · 晚班船'
  try{
    await launch(false)
    const before=await snap('before'), p=center(before.boxes.pin!), dx=-Math.round(before.boxes.image!.width*.055),dy=-Math.round(before.boxes.image!.height*.074)
    const t=Date.now()
    await drag(page,p,dx,dy)
    await depth(before.undoDepth+1)
    log.dragMs=Date.now()-t;log.drag={dx,dy}
    await page.waitForTimeout(350)
    const moved=await snap('moved')
    for(const k of ['button','pin','label','image','other']){
      const a=before.boxes[k]!, b=moved.boxes[k]!, fixed=k==='image'||k==='other'
      expect(Math.abs(center(b).x-center(a).x-(fixed?0:dx)),k+' dx').toBeLessThan(4)
      expect(Math.abs(center(b).y-center(a).y-(fixed?0:dy)),k+' dy').toBeLessThan(4)
    }
    const lp=center(moved.boxes.label!)
    if(ai){
      await page.mouse.click(lp.x,lp.y)
      await page.locator('[data-selection-quick-bar]:visible').getByRole('button',{name:'AI 修改',exact:true}).first().click()
      const card=page.getByRole('dialog',{name:/^AI 修改：/}).filter({visible:true}).last()
      await card.getByLabel('仅修改此选区').check()
      await screenshot(app!,page,dir,'unsaved-selection')
      const result={name:'port-local',card:true,marks:{start:Date.now()},directText:await card.getByRole('button',{name:'只改文字'}).isVisible(),
        prompt:'只把选中月亮标记的星形文字“✦”改为一个汉字“月”，保留刚手动调整的位置、其他文字和逻辑。不要保存。'}
      await sendLive(app!,page,dir,result)
      await page.keyboard.press('Escape')
    }else await editText(page,lp,label)
    await depth(before.undoDepth+2)
    await expect.poll(async()=>(await view()).label!.text).toBe(label)
    const edited=await snap('label')
    expect(edited.dirty).toBe(true)
    expect(openCourseProjectV10Archive(readFileSync(copy)).project).toEqual(before.project)
    expect(edited.project.assets).toEqual(before.project.assets)
    expect(edited.project.definitions).toEqual(before.project.definitions)
    await editText(page,center(edited.boxes.title!),title)
    await depth(before.undoDepth+3)
    await expect.poll(async()=>(await view()).title!.text).toBe(title)
    const final=await snap('title')
    const steps=[before,moved,edited,final]
    for(const i of [2,1,0,1,2,3]){
      const redo=(await state()).undoDepth<before.undoDepth+i
      await page.keyboard.press(redo?'Control+Shift+z':'Control+z')
      await depth(before.undoDepth+i)
      const expected=steps[i]!
      await expect.poll(async()=>(await view()).label!.text).toBe(expected.boxes.label!.text)
      const {revision,...actual}=(await state()).project
      const {revision:ignored,...goal}=expected.project
      expect(actual).toEqual(goal)
      log.steps.push({op:redo?'redo':'undo',i,revision,time:Date.now()});record()
    }
    const save=Date.now();await page.keyboard.press('Control+s')
    await expect.poll(async()=>(await state()).dirty).toBe(false)
    log.saveMs=Date.now()-save
    const saved=await snap('saved')
    await closeM20(app!);app=undefined
    await launch(true)
    const reopened=await snap('cold')
    expect(reopened.project).toEqual(saved.project)
    expect(reopened.boxes.label!.text).toBe(label)
    expect(reopened.boxes.title!.text).toBe(title)
    await editText(page,center(reopened.boxes.title!),'夜游 · 雾港晚班船')
    await depth(reopened.undoDepth+1)
    await snap('continued')
    await mode(page,'试运行')
    const area=await view(),image=area.image!,initial=before.boxes.image!
    const old={x:image.x+(p.x-initial.x)/initial.width*image.width,y:image.y+(p.y-initial.y)/initial.height*image.height}
    const now=center(area.pin!)
    await page.mouse.click(old.x,old.y)
    await expect((await frame()).locator('#count')).toHaveText('0')
    await page.mouse.click(now.x,now.y)
    await expect((await frame()).locator('#count')).toHaveText('1')
    await screenshot(app!,page,dir,'click')
    log.old=old;log.now=now;log.ok=true
  }catch(e){
    log.failure=String(e).slice(0,1300)
    if(app)await screenshot(app,page,dir,'error').catch(()=>{})
    throw e
  }finally{record();if(app)await closeM20(app)}
})