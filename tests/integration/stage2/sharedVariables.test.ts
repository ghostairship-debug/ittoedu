// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { compileDelivery } from '../../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../../src/core/v2/glxDocumentModel'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { prepareGlxTransfer } from '../../../src/core/v2/glxTransfer'
import { readGlxGestures, writeGlxGesture, type GlxGesture } from '../../../src/shared/html/v2/glxGesture'
import { createGlxHistory } from '../../../src/renderer/glx/glxNavigation'

function course() {
  const home = '<!doctype html><style>.bounce{animation:bounce .12s}@keyframes bounce{50%{opacity:.4}}</style>' +
    '<body><video id="film" muted></video><p id="mark">等待</p></body>'
  const rules:GlxGesture[] = [
    {selector:'body',trigger:{kind:'enter'},branches:[{actions:[{kind:'setVariable',target:'开始',value:true}]}]},
    {selector:'#film',trigger:{kind:'time',seconds:.12},branches:[{
      when:[{source:'variable',target:'开始',op:'==',value:true},{source:'variable',target:'分数',op:'==',value:0}],
      actions:[{kind:'addVariable',target:'分数',value:2},{kind:'animate',target:'bounce',element:'#mark'}],
    }]},
    {selector:'#mark',trigger:{kind:'animationend',name:'bounce'},branches:[{
      actions:[{kind:'setVariable',target:'许可',value:'同意</script>'},{kind:'event',target:'finished'}],
    }]},
    {selector:'body',trigger:{kind:'event',name:'finished'},branches:[{
      when:[{source:'variable',target:'缺席',op:'exists',value:true},{source:'variable',target:'许可',op:'==',value:'同意</script>'}],
      match:'any',actions:[{kind:'addVariable',target:'分数',value:1},{kind:'page',target:'done'}],
    }]},
  ]
  const result = writeGlxGesture('<body><output hidden id="ok">达到要求</output></body>',{
    selector:'body',trigger:{kind:'enter'},branches:[{when:[{source:'variable',target:'分数',op:'==',value:3}],
      actions:[{kind:'show',target:'#ok'},{kind:'clearVariable',target:'许可'},{kind:'setVariable',target:'完成',value:null}]}],
  })
  const project = parseProject({
    manifest:{schemaVersion:2,projectId:'count',title:'互动',entry:'home.html'},
    deck:{pages:[
      {id:'home',title:'入口',width:640,height:480,path:'home.html'},
      {id:'done',title:'到达',width:640,height:480,path:'done.html',requires:{states:[],match:'all',message:'请先观看视频',
        variables:[{name:'许可',op:'exists',value:true},{name:'分数',op:'>=',value:3}]}},
    ],toc:[{pageIds:['home','done']}],variables:[{name:'分数',value:0}]},
    files:{'home.html':rules.reduce((source,rule) => writeGlxGesture(source,rule),home),'done.html':result},
    canvas:{states:[],cameras:[],blocks:[]},bindings:{links:[]},
  })
  return {project,rules}
}

it('试走按类型检查共享变量，支持未定义、空值、任一条件、重置和互不串读的会话', () => {
  const {project} = course()
  const create = () => createGlxHistory(project.deck.variables)
  const trial = create()
  const call = (method:string, ...args:unknown[]) => {
    let response:unknown
    const port = {postMessage(value:unknown) { response = value },close() {}}
    trial.variable({ports:[port],data:{method,args}} as unknown as MessageEvent)
    return response
  }
  const next = (history = trial) => history.resolve(project,'home',null,'',{step:1})?.pageId
  expect(call('testVariable','不存在','!=',0)).toBe(true)
  expect(call('setVariable','许可',null)).toBe(true)
  expect(call('testVariable','许可','==',null)).toBe(true)
  expect(call('setVariable','分数','3')).toBe(true)
  expect(next()).toBeUndefined()
  expect(call('addVariable','分数',1)).toBe(false)
  expect(call('setVariable','分数',3)).toBe(true)
  expect(next()).toBe('done')
  expect(next(create())).toBeUndefined()
  trial.clear()
  expect(call('readVariable','分数')).toBe(0)
  expect(next()).toBeUndefined()
  project.deck.pages[1].requires!.match = 'any'
  call('addVariable','分数',3)
  expect(next()).toBe('done')
  const gate = project.deck.pages[1].requires!
  gate.from = ['home']
  gate.deny = true
  gate.additional = [{states:[],match:'all',message:'第二个提示',from:['home'],variables:[{name:'授权',op:'exists',value:true}]}]
  expect(next()).toBeUndefined()
  const messages:string[] = []
  const attempt = () => trial.resolve(project,'home',null,'',{step:1},undefined,reason => messages.push(reason))
  attempt()
  call('clearVariable','分数')
  attempt()
  expect(messages).toEqual(['请先观看视频','第二个提示'])
  project.deck.pages.push({...project.deck.pages[0],id:'elsewhere'})
  expect(trial.resolve(project,'elsewhere',null,'',{pageId:'done'})?.pageId).toBe('done')
  project.deck.pages[2].requires = {states:[],variables:[{name:'授权',op:'exists',value:true}],match:'all',message:'请先授权'}
  expect(trial.resolve(project,'done',null,'',{back:true})).toBeUndefined()
  call('setVariable','授权',true)
  expect(trial.resolve(project,'done',null,'',{back:true})?.pageId).toBe('elsewhere')
})

it('跨作品复制保留变量通行条件，只引入用到的初值，不覆盖目标作品同名变量', async () => {
  const {project} = course(), target = course().project
  project.deck.variables!.push({name:'许可',value:null},{name:'未引用',value:2})
  target.deck.variables![0].value = 6
  const {next} = await prepareGlxTransfer(project,target,{
    source:{documentId:'work',epoch:'open',baseRevision:0,pageId:'done',blockIds:[]},
    pages:['done'],pageId:'home',
  },'copy')
  expect(next.deck.variables).toEqual([{name:'分数',value:6},{name:'许可',value:null}])
  expect(next.deck.pages[1].requires).toEqual(project.deck.pages[1].requires)
})

it('重开后断网实播，进入页、媒体时间、动画结束和对象事件依次计分通行，被拦截的讲解不跳站', async () => {
  const {project,rules} = course()
  project.deck.pages[1].requires!.additional = [{states:[],match:'all',message:'需要同意',from:['home'],
    variables:[{name:'许可',op:'==',value:'同意</script>'}]}]
  project.canvas.cameras = project.deck.pages.map(p => ({id:p.id+'-view',pageId:p.id,name:p.title,viewport:{x:0,y:0,w:640,h:480}}))
  project.canvas.routes = [{id:'show',name:'讲解实测',stops:project.canvas.cameras.map(c => ({cameraId:c.id}))}]
  const model = projectDataToGlxModel(project,createGlxModel({title:'互动'}))
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  const authored = readGlxGestures(String(reopened.files['home.html']))
  expect(authored).toHaveLength(rules.length)
  expect(authored).toEqual(expect.arrayContaining(rules))
  const {html} = await compileDelivery(reopened,{presentation:true})
  const browser = await launchTestChromium()
  try {
    const tab = await browser.newPage({offline:true,reducedMotion:'no-preference'})
    tab.setDefaultTimeout(6000)
    const errors:string[] = []
    tab.on('pageerror',e => errors.push(e.message))
    await tab.setContent(html)
    await tab.getByText('下一页').click()
    await tab.getByText('请先观看视频',{exact:false}).waitFor()
    await tab.getByText('讲解路线',{exact:true}).click()
    await tab.getByText('讲解实测',{exact:true}).click()
    await tab.locator('#present-picker').selectOption('1')
    expect(await tab.locator('#present-picker').inputValue()).toBe('0')
    await tab.getByText('请先观看视频',{exact:false}).waitFor()
    const video = tab.frameLocator('[data-page=home] iframe').locator('video')
    await video.evaluate(async node => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      const stream = canvas.captureStream(24)
      const timer = setInterval(() => {
        ctx.fillStyle = 'hsl('+Math.floor(performance.now())%360+',60%,50%)'
        ctx.fillRect(0,0,20,20)
      },40)
      window.addEventListener('glx.pagehide',() => {
        clearInterval(timer)
        stream.getTracks().forEach(track => track.stop())
      },{once:true})
      const player = node as HTMLVideoElement
      player.srcObject = stream
      await player.play()
    })
    await tab.frameLocator('[data-page=done] iframe').getByText('达到要求').waitFor()
    expect(await tab.evaluate(() => {
      const reader = Reflect.get(window,'reader')
      return [reader.readVariable('分数'),reader.testVariable('许可','exists',false),reader.testVariable('完成','==',null)]
    })).toEqual([3,true,true])
    expect(errors).toEqual([])
  } finally { await browser.close() }
},30000)
