// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { compileDelivery } from '../../../src/core/delivery'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { readGlxGestures, writeGlxGesture, type GlxGesture } from '../../../src/shared/html/v2/glxGesture'
import { createGlxHistory } from '../../../src/renderer/glx/glxNavigation'
import { flowEdges, flowWrite } from '../../../src/renderer/glx/glxFlowSource'

function manuscript() {
  const pages = ['intro','quiz'].map(id => ({ id, title:id, path:id+'.html', width:800, height:500 }))
  const open: GlxGesture = { selector:'#ready', trigger:{kind:'click'}, branches:[{actions:[{kind:'state',target:'ready'}]}] }
  const enter: GlxGesture = { selector:'body', trigger:{kind:'state',name:'active'},
    branches:[{actions:[{kind:'show',target:'#hint'},{kind:'event',target:'arrived'}]}] }
  const home = writeGlxGesture('<body><button id="ready">准备好</button></body>',open)
  const quiz = writeGlxGesture('<body><p id="hint" hidden>可以作答</p>' +
    '<script>let n=0;document.body.addEventListener("arrived",()=>document.body.dataset.count=++n)</script></body>',enter)
  expect(readGlxGestures(home)).toEqual([open])
  expect(readGlxGestures(quiz)).toEqual([enter])
  return parseProject({
    manifest:{schemaVersion:2,projectId:'states',title:'练习',entry:'intro.html'},
    deck:{pages:[pages[0],{...pages[1],requires:{states:['ready'],match:'all',message:'请先准备好。'},
      transition:{effect:'slide',from:'top',seconds:1.5,easing:'linear'}}], toc:[{pageIds:['intro','quiz']}]},
    canvas:{states:[{id:'ready',pageId:'intro',name:'准备完成'},{id:'active',pageId:'quiz',name:'练习中'}], cameras:[],
      blocks:[{id:'start',name:'开始',path:'go.svg',pageId:'intro',frame:{x:150,y:70,w:80,h:80,z:1},onClick:{pageId:'quiz',stateId:'active'}}]},
    bindings:{links:[]},files:{'intro.html':home,'quiz.html':quiz,'go.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80"/></svg>'},
  })
}

it('命名状态入口可试走、停用，删除目标状态后撤销会恢复原连接', () => {
  const p=manuscript(), history=createGlxHistory()
  const notices:string[]=[]
  expect(history.resolve(p,'intro',null,'',{step:1},undefined,m=>notices.push(m))).toBeUndefined()
  expect(notices).toEqual(['请先准备好。'])
  expect(history.resolve(p,'intro','ready','',{pageId:'quiz',stateId:'active'})).toMatchObject({pageId:'quiz',stateId:'active'})
  const edge=flowEdges(p).find(e=>e.blockId==='start')!
  expect(edge.stateId).toBe('active')
  const {operations}=flowWrite(p,{edgeId:edge.id,from:'intro',disabled:true})
  const session=new ProjectEditSession(p)
  session.edit({operationId:'disable',expectedRevision:0,operations})
  expect(session.snapshot().canvas.blocks[0].onClick).toMatchObject({stateId:'active',disabled:true})
  session.edit({operationId:'remove',expectedRevision:1,operations:[{op:'state.remove',stateId:'active'}]})
  expect(session.snapshot().canvas.blocks[0].onClick).toBeUndefined()
  session.undo()
  expect(session.snapshot().canvas.blocks[0].onClick).toMatchObject({stateId:'active',disabled:true})
})

it('离线读者所有入口共用进入条件，点击放置到达目标状态仅执行一次，转场使用作者方向与曲线', async () => {
  const {html}=await compileDelivery(manuscript())
  const browser=await launchTestChromium()
  try {
    const page=await browser.newPage({offline:true,reducedMotion:'no-preference'})
    page.setDefaultTimeout(4000)
    await page.setContent(html)
    await page.getByText('下一页').click()
    await page.getByText('请先准备好。',{exact:false}).waitFor()
    const start=page.locator('[data-block=start]')
    await start.click()
    await page.locator('section[data-page=intro]:not([hidden])').waitFor()
    await page.frameLocator('[data-page=intro] iframe').getByText('准备好').click()
    await page.locator('section[data-state=ready]').waitFor()
    await start.click()
    const active=page.locator('section[data-state=active]:not([hidden])')
    await active.waitFor()
    const effect=await active.evaluate(root=>{
      const fx=root.getAnimations()[0].effect as KeyframeEffect
      return [fx.getKeyframes()[0].translate,fx.getTiming().easing]
    })
    expect(effect).toEqual(['0px -12%','linear'])
    const frame=page.frameLocator('[data-page=quiz] iframe')
    await frame.getByText('可以作答').waitFor()
    await page.evaluate(()=>Reflect.get(window,'reader').state('active'))
    await page.evaluate(()=>Reflect.get(window,'reader').ready())
    expect(await frame.locator('body').getAttribute('data-count')).toBe('1')
  } finally { await browser.close() }
},30000)
