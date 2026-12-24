// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { strFromU8, unzipSync } from 'fflate'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { buildToc, cameraRoute, parseProject } from '../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { compileDelivery } from '../../src/core/delivery'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { glxOfficeReader } from '../fixtures/glxOfficeReader'

const bridge = 'creative-reference/samples/纸桥实验室.glx'
const host = `
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {GlxSurface} from './src/renderer/glx/GlxSurface'
import {GlxRouteManager} from './src/renderer/glx/GlxRouteManager'
import './src/renderer/styles/variables.css'
function App() {
  const [{project,revision},update] = useState(window.initial)
  const [preview,play] = useState(false)
  const [cameraId,locate] = useState()
  const [routeId,onRoute] = useState()
  const pageId = project.deck.pages[0].id
  const props = {project,routeId,pageId,onError:err=>document.title=err,
    onEdit:async operations=>update(await window.apply({operations,expectedRevision:revision}))}
  window.edit = props.onEdit
  return <main data-revision={revision} style={{display:'flex'}}>
    <div style={{height:'660px',width:'1040px'}}>
      <GlxSurface {...props} selected={[]} cameraId={cameraId} onSelect={()=>{}} onOpen={()=>{}} preview={preview}
        renderFile={(path,id)=><iframe title={id || '原件'} className="glx-frame" srcDoc={window.views[path]} />}/>
    </div>
    <div style={{width:340}}><button onClick={()=>play(!preview)}>切换试运行</button>
      <GlxRouteManager {...props} onRoute={onRoute} onLocateCamera={locate}/>
    </div>
  </main>
}
createRoot(document.getElementById('root')).render(<App/>)
`

async function browserPage() {
  const browser = await launchTestChromium()
  onTestFinished(()=>browser.close())
  const page = await browser.newPage({viewport:{width:1410,height:810},offline:true})
  page.setDefaultTimeout(3400)
  const errors:string[] = []
  page.on('pageerror',e=>errors.push(e.message))
  return {page,browser,errors}
}

// The built-in course runs in regular checkout tests. A local copy containing
// in-place Office objects exercises the same editor path without embedding assets.
async function editor(path:string) {
  const model = await readGlxModel(path)
  const project = modelToProjectData(model)
  const session = new ProjectEditSession(project)
  const {page,browser,errors} = await browserPage()
  const first = project.deck.pages[0]
  const blocks = project.canvas.blocks.filter(b=>b.pageId===first.id)
  const office = blocks.some(b=>/\.(pptx|docx|xlsx)$/i.test(b.path)) ? await glxOfficeReader(browser) : undefined
  const views: Record<string,string> = {}
  for (const item of [first,...blocks]) {
    views[item.path] = await renderGlxSource(project,item.path,{
      pageId:first.id,blockId:item===first?undefined:item.id,editing:true,
      renderOffice:office?.renderOffice ?? (async()=>{throw Error('缺少 Office 视图')}),
      mediaUrl:key=>'data:image/png;base64,'+Buffer.from(project.files[key] as Uint8Array).toString('base64'),
    })
  }
  const bundle = await build({stdin:{contents:host,loader:'tsx',resolveDir:process.cwd()},
    outdir:'out',write:false,bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}})
  const current = ()=>({project:session.snapshot(),revision:session.revision})
  await page.exposeFunction('apply',(input:Omit<ProjectEditInput,'operationId'>)=>{
    session.edit({...input,operationId:'work-'+session.revision})
    return current()
  })
  await page.route('https://presentation.test/',route=>route.fulfill({
    contentType:'text/html',body:'<!doctype html><body style="margin:0"><div id="root"></div>'}))
  await page.goto('https://presentation.test/')
  await page.evaluate(data=>{Object.assign(window,data)},{initial:current(),views})
  await page.addStyleTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text})
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text})
  const ready = (n:number)=>page.locator('[data-revision="'+n+'"]').waitFor()
  const click = (name:string)=>page.getByRole('button',{name,exact:true}).click()
  const drag = async(x:number,y:number,dx:number,dy:number)=>{
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+dx,y+dy,{steps:6})
    await page.mouse.up()
  }
  await ready(0)
  return {page,ready,click,drag,errors,session,model}
}

it('真实作品裁取镜框、旋转、设首镜，编排默认与临时两条路线后重开',async()=>{
  const {page,ready,click,drag,errors,session,model} = await editor(process.env.GUOLING_CAMP_GLX || bridge)
  await click('取景')
  await click('当前视口存为镜头')
  await ready(1)
  await click('框选取景')
  await drag(280,144,370,216)
  await ready(2)
  const frames = page.locator('.glx-camera-frame')
  expect(await frames.count()).toBe(2)
  const handle = (await page.locator('.glx-camera-frame[data-active=true] [data-camera-rotate]').boundingBox())!
  await drag(handle.x+8,handle.y+8,20,75)
  await ready(3)
  await click('设为首镜')
  await ready(4)
  const [overview,detail] = session.snapshot().canvas.cameras
  expect(detail.initial).toBe(true)
  expect(Math.abs(detail.rotation!)).toBeGreaterThan(5)
  expect(detail.viewport!.w).toBeLessThan(overview.viewport!.w)
  const world = page.locator('.glx-surface-world')
  await page.getByLabel('取景视野').selectOption('camera')
  const zoom = Number(await world.getAttribute('data-zoom'))
  for (const mode of ['visible','all']) {
    await page.getByLabel('取景视野').selectOption(mode)
    expect(Number(await world.getAttribute('data-zoom'))).toBeLessThan(zoom)
  }
  await page.getByTitle('新建路线').click()
  await page.getByLabel('路线名称').fill('完整讲解')
  await page.getByLabel('按页序加入全部镜头').check()
  await page.getByLabel('设为默认路线').check()
  await click('保存路线')
  await ready(5)
  await page.getByTitle('复制路线').click()
  await page.getByLabel('路线名称').fill('先看局部')
  await click('保存路线')
  await ready(6)
  await page.getByTitle('上移停靠 2').click()
  await ready(7)
  await page.getByTitle('编辑停靠 1').click()
  await page.getByLabel('停靠标注').fill('细节先行')
  await click('保存停靠')
  await ready(8)
  await page.getByLabel('选择取景镜头').selectOption(detail.id)
  await page.getByLabel('插入当前镜头').selectOption('2')
  await ready(9)
  const temporary = (await page.getByLabel('本次路线').inputValue()).slice(6)
  await page.getByLabel('本次路线').selectOption('default')
  expect(await page.locator('.glx-camera-label').first().innerText()).toContain('1')
  const saved = await createGlxBytes(projectDataToGlxModel(session.snapshot(),model))
  const p = modelToProjectData(await readGlxModel(saved))
  expect(cameraRoute(p)?.stops.map(s=>s.cameraId)).toEqual([overview.id,detail.id])
  expect(cameraRoute(p,temporary)?.stops.map(s=>s.cameraId)).toEqual([detail.id,overview.id,detail.id])
  expect(cameraRoute(p,temporary)?.stops[0].label).toBe('细节先行')
  expect(p.canvas.cameras[1]).toMatchObject({initial:true,rotation:detail.rotation})
  const revised = new ProjectEditSession(p)
  revised.edit({operationId:'remove',expectedRevision:0,operations:[{op:'camera.remove',cameraId:detail.id}]})
  expect(revised.snapshot().canvas.routes?.map(r=>r.stops.map(s=>s.cameraId))).toEqual([[overview.id],[overview.id]])
  await click('结束取景')
  const pageId = p.deck.pages[0].id
  const placements = p.canvas.blocks.filter(x=>x.pageId===pageId)
  const ids = p.canvas.states.find(s=>s.initial && s.pageId===pageId)?.visibleBlockIds
  const shown = placements.find(b=>!ids || ids.includes(b.id))!
  const hidden = placements.find(b=>b!==shown && !ids?.includes(b.id))!
  const route = cameraRoute(p)!
  const ops: ProjectEditInput['operations'] = [
    {op:'block.update',blockId:shown.id,patch:{zoomBand:{side:'near',at:1.5}}},
    {op:'block.update',blockId:hidden.id,patch:{initiallyHidden:true}},
    {op:'camera.add',camera:{id:'hidden',name:'备用',pageId,blockId:hidden.id}},
    {op:'route.set',id:route.id,route:{name:route.name,initial:true,stops:[...route.stops,{cameraId:'hidden'}]}},
  ]
  await page.evaluate(ops=>Reflect.get(window,'edit')(ops),ops)
  await ready(10)
  await page.getByText(/初始状态隐藏 · /).waitFor()
  await click('切换试运行')
  await page.locator('.glx-surface[data-preview=true]').waitFor()
  const block = page.locator('[data-block-id="'+shown.id+'"]')
  expect(await world.getAttribute('data-camera-id')).toBe(detail.id)
  expect(await block.isVisible()).toBe(true)
  await page.locator('.glx-route-stop').first().dblclick()
  await expect.poll(()=>world.getAttribute('data-camera-id')).toBe(overview.id)
  expect(await block.isVisible()).toBe(false)
  expect(errors).toEqual([])
},25000)

it('纸桥实验室保留外链脚本按钮并交还空白处平移和滚轮缩放',async()=>{
  const {page,click,drag,errors} = await editor(bridge)
  await click('切换试运行')
  const frame = page.locator('iframe[title=原件]')
  await frame.evaluate(e=>(e as HTMLIFrameElement).contentWindow!.postMessage({type:'glx.edit.control',playing:true,editable:false},'*'))
  const choice = frame.contentFrame().locator('[data-act=pick1]')
  const surface = page.locator('.glx-surface-page')
  const first = (await surface.boundingBox())!
  await choice.click()
  expect(await choice.getAttribute('aria-pressed')).toBe('true')
  expect((await surface.boundingBox())!.x).toBeCloseTo(first.x,2)
  const x = first.x+first.width*.5, y = first.y+first.height*.5
  await drag(x,y,54,24)
  await expect.poll(async()=>(await surface.boundingBox())!.x-first.x).toBeCloseTo(54,0)
  await page.mouse.move(x+54,y+24)
  await page.mouse.wheel(0,-110)
  await expect.poll(async()=>(await surface.boundingBox())!.width).toBeGreaterThan(first.width)
  const zoomed = (await surface.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true})
  const other = frame.contentFrame().locator('[data-act=pick0]')
  const control = (await other.boundingBox())!
  const tx=control.x+control.width/2,ty=control.y+control.height/2
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:tx,y:ty}]})
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await expect.poll(()=>other.getAttribute('aria-pressed')).toBe('true')
  const touch = async (type:'touchStart'|'touchMove'|'touchEnd',dx=0)=>cdp.send('Input.dispatchTouchEvent',
    {type,touchPoints:type==='touchEnd'?[]:[{x:x+54+dx,y:y+24}]})
  await touch('touchStart')
  for (let n=1;n<=8;n++) await touch('touchMove',-8*n)
  await touch('touchEnd')
  await expect.poll(async()=>(await surface.boundingBox())!.x-zoomed.x).toBeCloseTo(-64,0)
  expect(await other.getAttribute('aria-pressed')).toBe('true')
  expect(errors).toEqual([])
},15000)

it('雾港夜报单个程序显式交付翻页笔，网页焦点可消费按键且可关闭',async()=>{
  const project = modelToProjectData(await readGlxModel('creative-reference/samples/雾港夜报·闭版前二十分钟.glx'))
  const {html} = await compileDelivery(project,{presentation:true})
  const {page,errors} = await browserPage()
  await page.setContent(html)
  const settings = page.getByText('翻页笔',{exact:true})
  const frame = page.frameLocator('section > iframe')
  const body = frame.locator('body')
  await body.evaluate(el=>{
    el.tabIndex = -1
    window.addEventListener('glx.presenter',e=>el.dataset.forward=(e as CustomEvent).detail.command)
  })
  await settings.click()
  await page.getByLabel('启用翻页笔').check()
  await page.getByLabel('翻页笔推进方式').selectOption('command')
  await settings.click()
  await body.press('PageDown')
  expect(await body.getAttribute('data-forward')).toBe('next')
  await settings.click()
  await page.getByLabel('启用翻页笔').uncheck()
  await settings.click()
  await body.press('PageUp')
  expect(await body.getAttribute('data-forward')).toBe('next')
  expect(errors).toEqual([])
},15000)

// Read the four complete HTML sources from the author's old package. No
// emulation of the retired slide player, slide states or playback options.
it.runIf(process.env.GUOLING_RAIN_GLX)('一场雨去了哪里旧作原文交付后，跳站、翻页和回看保留原答题反馈',async()=>{
  const zip = unzipSync(await readFile(process.env.GUOLING_RAIN_GLX!))
  const original = JSON.parse(strFromU8(zip['project.json']))
  const files: Record<string,string> = {}
  const pages = original.rootIds.map((root:string,i:number)=>{
    const slide = original.instances[root], id='p'+i, path=id+'.html'
    files[path] = original.instances[slide.childIds[0]].data.html
    return {id,path,title:slide.name,...slide.container.designSize}
  })
  const cameras = pages.map((page:{id:string;title:string;width:number;height:number})=>({
    id:'view-'+page.id,pageId:page.id,name:page.title,viewport:{x:0,y:0,w:page.width,h:page.height},
  }))
  const project = parseProject({
    manifest:{schemaVersion:2,projectId:'water',title:original.title,entry:pages[0].path},
    deck:{pages,toc:buildToc(pages)},files,bindings:{links:[]},
    canvas:{blocks:[],states:[],cameras,routes:[{id:'course',name:'课堂',initial:true,
      stops:cameras.map((c:{id:string;name:string})=>({cameraId:c.id,label:'讲解 · '+c.name}))}]},
  })
  const {html} = await compileDelivery(project,{presentation:true})
  const {page,errors} = await browserPage()
  await page.setContent(html)
  await page.getByText('讲解路线',{exact:true}).click()
  await page.getByText('课堂（默认）').click()
  const selector = page.getByLabel('定位停靠点')
  await selector.selectOption('2')
  const quiz = page.frameLocator('[data-page=p2] > iframe')
  const choice = quiz.locator('.choices button').first()
  await choice.click()
  const feedback = await quiz.locator('#feedback').innerText()
  expect(feedback).toContain('答对了')
  await choice.press('PageDown')
  expect(await selector.inputValue()).toBe('2')
  const settings = page.getByText('翻页笔',{exact:true})
  await settings.click()
  await page.getByLabel('启用翻页笔').check()
  await page.getByLabel('翻页笔推进方式').selectOption('page')
  await page.getByRole('button',{name:'前进 · PageDown'}).click()
  await page.keyboard.press('n')
  await settings.click()
  await choice.press('n')
  await page.locator('section[data-page=p3]').waitFor()
  await page.frameLocator('[data-page=p3] > iframe').locator('body').click()
  await page.keyboard.press('PageUp')
  await page.locator('section[data-page=p2]').waitFor()
  expect(await quiz.locator('#feedback').innerText()).toBe(feedback)
  expect(await selector.inputValue()).toBe('2')
  expect(errors).toEqual([])
},15000)
