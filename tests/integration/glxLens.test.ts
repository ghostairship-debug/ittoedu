// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { parseProject } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { launchTestChromium } from '../helpers/launchTestChromium'

async function open(html:string) {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3200)
  await page.context().setOffline(true)
  const errors: string[] = []
  page.on('pageerror', error=>errors.push(error.message))
  await page.setContent(html)
  expect(errors).toEqual([])
  return {page, errors}
}

it('纸桥实验室从选择页恢复悬浮教师台，拖动、复位、前进、回看、按页隐藏',async () => {
  const model = await readGlxModel('creative-reference/samples/纸桥实验室.glx')
  const session = new ProjectEditSession(modelToProjectData(model))
  session.edit({operationId:'controls',expectedRevision:0,operations:[
    {op:'page.update',pageId:'guess',patch:{},teacher:{corner:'top',theme:'blue',collapsed:false,
      pages:['guess','trial'],buttons:['previous','next','jump','back','home']}},
  ]})
  const bytes = await createGlxBytes(projectDataToGlxModel(session.snapshot(),model))
  const reopened = modelToProjectData(await readGlxModel(bytes))
  const {html} = await compileDelivery(reopened)
  const {page,errors} = await open(html)
  const panel = page.getByRole('group',{name:'教师控制台'})
  const button = (name:string)=>panel.getByRole('button',{name,exact:true})
  const origin = (await button('拖动教师控制台').boundingBox())!
  const width = (await panel.boundingBox())!.width
  await page.mouse.move(origin.x+4,origin.y+4)
  await page.mouse.down()
  await page.mouse.move(origin.x-106,origin.y+74,{steps:4})
  await page.mouse.up()
  expect((await button('拖动教师控制台').boundingBox())!.x).toBeLessThan(origin.x-100)
  await button('复位').click()
  expect((await button('拖动教师控制台').boundingBox())!.x).toBeCloseTo(origin.x)
  await button('隐藏').click()
  await panel.getByText('显示教师台').click()
  expect((await panel.boundingBox())!.width).toBeCloseTo(width)
  await button('前进').click()
  await page.locator('section[data-page=trial]').waitFor()
  await button('回看').click()
  await page.locator('section[data-page=guess]').waitFor()
  expect(await button('回看').isDisabled()).toBe(true)
  await panel.getByLabel('教师台定位页面').selectOption('result')
  await page.locator('section[data-page=result]').waitFor()
  expect(await panel.isVisible()).toBe(false)
  expect(errors).toEqual([])
})

it('同一网页的标题重排后近景重新对准，缩放可见性在全景恢复且不改变显隐状态', async () => {
  const project = parseProject({
    manifest:{schemaVersion:2,projectId:'web',title:'近景',entry:'one.html'},
    deck:{pages:[{id:'one',title:'网页',width:960,height:540,path:'one.html'}],toc:[{pageIds:['one']}]},
    canvas:{cameras:[],states:[],blocks:['near','far'].map((id,i)=>({
      id,pageId:'one',path:id+'.html',frame:{x:100,y:180+i*40,w:120,h:35,z:i},
    }))},bindings:{links:[]},
    files:{'one.html':'<h1 id="title" style="position:absolute;left:100px;top:120px;margin:0;width:150px;height:60px">网页标题</h1>',
      'near.html':'<p>近景细节</p>','far.html':'<p>总览图例</p>'},
  })
  const session = new ProjectEditSession(project)
  session.edit({operationId:'close',expectedRevision:0,operations:[
    {op:'camera.add',camera:{id:'shot',pageId:'one',name:'标题近景',initial:true,
      viewport:{x:25,y:90,w:300,h:120},follow:{selector:'#title',rect:{x:100,y:120,w:150,h:60},factor:2}}},
    {op:'block.update',blockId:'near',patch:{zoomBand:{side:'near',at:2}}},
    {op:'block.update',blockId:'far',patch:{zoomBand:{side:'far',at:2}}},
  ]})
  const {page,errors} = await open((await compileDelivery(session.snapshot())).html)
  const section = page.locator('section[data-camera=shot]')
  const near = page.locator('[data-block=near]'), far = page.locator('[data-block=far]')
  expect(await near.isVisible()).toBe(true)
  expect(await far.isVisible()).toBe(false)
  const title = page.frameLocator('[data-page=one] > iframe').locator('#title')
  const original = await section.evaluate(e=>e.style.transform)
  const before = (await title.boundingBox())!
  await title.evaluate(e=>{e.style.left='500px'})
  await page.waitForFunction(before=>document.querySelector<HTMLElement>('section')!.style.transform!==before,original,{timeout:2500})
  expect((await title.boundingBox())!.x).toBeCloseTo(before.x,1)
  await page.locator('#overview').click()
  expect(await near.isVisible()).toBe(false)
  expect(await far.isVisible()).toBe(true)
  expect(await near.getAttribute('hidden')).toBeNull()
  expect(errors).toEqual([])
})
