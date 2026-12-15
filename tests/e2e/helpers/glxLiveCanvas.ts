import { expect, type Page, type Frame, type ElectronApplication } from '@playwright/test'
import { m20Row,chooseM20Workspace } from './g20M20Harness'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
export type Point={x:number;y:number}
export type Box=Point&{width:number;height:number}
export const center=(b:Box)=>({x:b.x+b.width/2,y:b.y+b.height/2})
export async function openLiveCanvas(app:ElectronApplication,page:Page,workspace:string,name:string){
  await chooseM20Workspace(app,page,workspace)
  await m20Row(page,name).dblclick()
  const editor = page.locator('.course-editor-frame:visible').first()
  await editor.waitFor({timeout:35000})
  return (await editor.getAttribute('data-document-id'))!
}
export async function mode(page:Page,label:'编辑'|'试运行'){
  const button=page.getByTestId('course-try-run-chrome').getByRole('button',{name:label,exact:true})
  if(await button.getAttribute('aria-pressed')!=='true')await button.click()
  await expect(button).toHaveAttribute('aria-pressed','true')
}
export async function docState(page:Page,id:string){
  return page.evaluate(async documentId=>{
    const {dirty,revision,undoDepth,redoDepth,model}=await window.desktopAPI.documents!.read(documentId)
    if(model.kind!=='course-v10')throw Error('GLX expected')
    return {dirty,revision,undoDepth,redoDepth,project:model.project}
  },id)
}
export async function canvasFrame(page:Page,selector:string){
  let found:Frame|undefined
  await expect.poll(async()=>{
    for(const frame of page.frames()){
      if(!await frame.locator(selector).first().isVisible().catch(()=>false))continue
      let valid=true
      for(let f:Frame|null=frame;f?.parentFrame();f=f.parentFrame()){
        const owner=await f.frameElement()
        if(!await owner.isVisible()||await owner.evaluate(el=>!!(el as Element).closest('.scene-thumbnail'))){ valid=false;break }
      }
      if(valid){found=frame;return true}
    }
    return false
  },{timeout:14000}).toBe(true)
  return found!
}
export async function bounds(frame:Frame,selectors:Record<string,string>){
  const boxes=await frame.evaluate(selectors=>{
    return Object.fromEntries(Object.entries(selectors).map(([key,sel])=>{
      const el=document.querySelector(sel)
      if(!el)throw Error('Missing '+sel)
      const {x,y,width,height}=el.getBoundingClientRect()
      return [key,{x,y,width,height,text:el.textContent?.trim().slice(0,140)}]
    }))
  },selectors)
  for(let f:Frame|null=frame;f?.parentFrame();f=f.parentFrame()){
    const owner=await f.frameElement()
    const t=await owner.evaluate(node=>{
      const el=node as HTMLElement, rect=el.getBoundingClientRect()
      const sx=rect.width/el.offsetWidth,sy=rect.height/el.offsetHeight
      return {x:rect.x+el.clientLeft*sx,y:rect.y+el.clientTop*sy,sx,sy}
    })
    for(const box of Object.values(boxes)){
      box.x=t.x+box.x*t.sx;box.y=t.y+box.y*t.sy;box.width*=t.sx;box.height*=t.sy
    }
    await owner.dispose()
  }
  return boxes
}
export async function drag(page:Page,point:Point,dx:number,dy:number){
  await page.mouse.move(point.x,point.y)
  await page.mouse.down()
  await page.mouse.move(point.x+dx,point.y+dy,{steps:12})
  await page.mouse.up()
}
export async function editText(page:Page,point:Point,text:string){
  await page.mouse.dblclick(point.x,point.y,{delay:55})
  const box=page.getByTestId('canvas-plain-text-editor').getByRole('textbox',{name:'编辑此处文字'})
  await expect(box).toBeVisible({timeout:3500})
  await box.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
  await page.keyboard.press('Control+Enter')
  await expect(box).toBeHidden()
}
export async function screenshot(app:ElectronApplication,page:Page,dir:string,name:string){
  await page.screenshot({path:join(dir,name+'.png'),scale:'css',timeout:3000}).catch(async()=>{
    const bytes=await app.evaluate(async({BrowserWindow})=>[...(await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG()])
    writeFileSync(join(dir,name+'.png'),Buffer.from(bytes))
  })
}