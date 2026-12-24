// @vitest-environment node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect,it,onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { editorHit } from '../../src/renderer/glx/glxSourceEditing'
import { effectiveTextField } from '../../src/renderer/glx/glxInlineTarget'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'

declare const wx:{setStorageSync:(...args:unknown[])=>unknown}

const host = `
import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {GlxLiveFrame} from './src/renderer/glx/GlxLiveFrame'
import {GlxPageRail} from './src/renderer/glx/GlxPageRail'
import {locateInnerPage} from './src/renderer/glx/glxInnerPages'
import './src/renderer/styles/variables.css'
function App(){
  const [playing,play]=useState(false)
  window.play=play
  const {project} = window
  const [pageId,setPage]=useState(project.deck.pages[0].id)
  const [visit,turn]=useState()
  const {path,view}=project.deck.pages.find(p=>p.id===pageId)
  const onPage=id=>{turn({id,from:pageId}); setPage(id)}
  const shared=view && {view,visit,changed(){},refused(){document.title='refused'}}
  const source=project.files[path]
  const onError = value=>document.title=value
  return <div className="glx-workspace" style={{height:'98vh',display:'flex',flexDirection:'column'}}>
    <div className="glx-page-session"><div className="glx-surface-page" data-page-id={pageId} data-source-path={path}><div className="glx-surface-original">
      <GlxLiveFrame {...{path,pageId,project,source,onError,shared}} url="https://work.test/content" revision={0} active playing={playing} />
    </div></div></div>
    <GlxPageRail {...{project,pageId,onError}} readOnly={playing} onEdit={()=>document.title='unexpected edit'} onAdd={async()=>{}} onPage={onPage}
      onInnerPage={target=>locateInnerPage(document.body,source,target,onError)} />
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
`

async function open(input:string|ReturnType<typeof modelToProjectData>){
  const project = typeof input==='string' ? modelToProjectData(createGlxModel({ title:'入口', files:{'index.html':Buffer.from(input)} })) : input
  const html = await renderGlxSource(project,project.deck.pages[0].path,{
    editing:true,pageId:project.deck.pages[0].id,mediaUrl:path=>project.files[path] instanceof Uint8Array
      ? 'data:image/png;base64,'+Buffer.from(project.files[path]).toString('base64') : path,renderOffice:async()=>'',
  })
  const browser = await launchTestChromium()
  onTestFinished(()=>browser.close())
  const page = await browser.newPage({offline:true,viewport:{width:1300,height:910}})
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4000)
  const bundle = await build({stdin:{contents:host,loader:'tsx',resolveDir:process.cwd()},
    outdir:'out',write:false,bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}})
  await page.route('https://work.test/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',
    body:route.request().url().endsWith('/content')?html:'<!doctype html><body style="margin:0"><div id="root"></div>'}))
  await page.goto('https://work.test/')
  await page.evaluate(p=>{Reflect.set(window,'project',p)},project)
  await page.addStyleTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.css'))!.text+
    '.glx-page-session,.glx-surface-page,.glx-surface-original,iframe{width:100%;height:770px}'})
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js'))!.text})
  const frame=page.frameLocator('iframe.glx-frame')
  await frame.locator('body').waitFor()
  const native=!!project.deck.pages[0].view
  if (!native) await page.getByRole('button',{name:'本页内容',exact:true}).click()
  const menu=page.getByRole('navigation',{name:native?'本页分组':'网页入口'})
  return {page,frame,menu,errors,project}
}

it('只把单独进入视图的命令提供为入口，阅读目录不触发动作，更新后不复用过期的入口',async()=>{
  const source = `<main data-screen="root"><button data-route-key="show" data-id="x">日出</button>
      <button data-route-key="show" data-id="y">月升</button>
      <button data-route-key="wipe" data-id="x">清除甲</button><button data-route-key="wipe" data-id="y">清除乙</button>
      <form><button data-route-key="show" data-id="z">提交</button></form>
      <button hidden data-route-key="show" data-id="w">隐藏</button></main><script>
    let count=0
    const page = document.querySelector('main')
    function navigate(data) { page.dataset.screen=data.screen;page.textContent=data.id }
    document.addEventListener('click',e=>{
      const action=e.target.dataset.routeKey
      const id=e.target.dataset.id
      document.body.dataset.count=++count
      if(action==='show')navigate({screen:'details',id})
      if(action==='home')navigate({screen:'root'})
      if(action==='wipe'){ count++;navigate({screen:'deleted'}) }
    })
    </script>`
  const {page,menu,frame,errors}=await open(source)
  await menu.waitFor()
  expect(await menu.locator('button').allTextContents()).toEqual(['日出','月升'])
  expect(await frame.locator('body').getAttribute('data-count')).toBeNull()
  await frame.locator('[data-id=x]').first().evaluate(e=>e.setAttribute('data-id','substituted'))
  await menu.getByText('日出').click()
  await expect.poll(()=>page.title()).toContain('入口已变化')
  expect(await frame.locator('body').getAttribute('data-count')).toBeNull()
  await menu.getByText('月升').click()
  await frame.locator('main[data-screen=details]').waitFor()
  expect(await frame.locator('main').innerText()).toBe('y')
  expect(await frame.locator('body').getAttribute('data-count')).toBe('1')
  expect(errors).toEqual([])
},15000)

it.runIf(process.env.GUOLING_MENU_HTML)('真实独立 HTML 七组入口和下级菜单在编辑态点选，逐一进入并返回',async()=>{
  const fixture = await htmlGlxFixture(await readFile(process.env.GUOLING_MENU_HTML!,'utf8'))
  const opened = await fixture.desktop()
  const session = createGlxProjectSession(fixture.host.registry.get(opened.documentId),{actor:'human'})
  const {page,frame,menu,errors,project}=await open(session.snapshot())
  const path=project.deck.pages[0].path,source=String(project.files[path])
  const evidence = process.env.GUOLING_MENU_EVIDENCE
  const records:{title:string;groups:string[];record?:string;key?:string;override:boolean}[] = []
  if (evidence) await mkdir(evidence,{recursive:true})
  let changed:string|undefined
  await frame.locator('body').evaluate(el=>{
    el.dataset.writes='0'
    const original=wx.setStorageSync
    wx.setStorageSync=(...args:unknown[])=>{
      el.dataset.writes=String(Number(el.dataset.writes)+1)
      return original(...args)
    }
  })
  const original = frame.locator('button[data-do=deck]')
  await original.first().waitFor()
  const titles = await original.locator('.ename').allTextContents()
  expect(titles).toHaveLength(7)
  const cards=page.locator('.glx-rail-page')
  expect(await cards.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('title')))).toEqual(titles)
  expect(await page.getByText('管理内页').count()).toBe(0)
  if (evidence) await page.screenshot({path:join(evidence,'menu.png')})
  for (const [i,title] of titles.entries()){
    await cards.nth(i).click()
    const deck = frame.locator('[data-route=deck]')
    await deck.waitFor()
    expect(await deck.innerText()).toContain(title)
    const groups = await deck.locator('button[data-do=group] .ename').allTextContents()
    expect(groups.length).toBeGreaterThan(1)
    await page.getByRole('button',{name:'本页分组',exact:true}).click()
    const choices=menu.locator('div > button:first-child')
    const home = choices.filter({hasText:'回到首页'})
    await home.waitFor()
    expect(await choices.count()).toBe(groups.length*2+1)
    const point = await deck.locator('button[data-do=group] .ename').first().evaluate(e=>{
      const bounds = e.getBoundingClientRect()
      return {x:(bounds.x+9)/innerWidth,y:(bounds.y+bounds.height/2)/innerHeight}
    })
    const hit = editorHit.parse(await page.evaluate(point=>new Promise(resolve=>{
      const frame=document.querySelector<HTMLIFrameElement>('iframe.glx-frame')!.contentWindow!
      function receive(e:MessageEvent){
        if(e.source!==frame || e.data?.request!==103) return
        removeEventListener('message',receive)
        resolve(e.data)
      }
      addEventListener('message',receive)
      frame.postMessage({type:'glx.edit.activate', request:103,...point},'*')
    }),point))
    expect(hit.text).toBe(groups[0])
    const {field,record,key} = effectiveTextField(path,source,project.files,hit)
    expect(field?.value).toBe(groups[0])
    records.push({title,groups,record,key,override:!!field?.override})
    if (!i) {
      changed = field!.replace(groups[0]+' · 校订')
      if (evidence) await page.screenshot({path:join(evidence,'sub-menu.png')})
      await choices.filter({hasText:'看牌'}).first().click()
      await frame.locator('[data-route=list]').waitFor()
      await expect.poll(()=>choices.count()).toBe(1)
    }
    expect(await page.title(),title+' before home').toBe('')
    await home.click()
    await original.first().waitFor()
    await expect.poll(()=>choices.count()).toBe(0)
    expect(await cards.count()).toBe(7)
    expect(await page.title(),title+' after home').toBe('')
  }
  const writerCalls = await frame.locator('body').getAttribute('data-writes')
  expect(writerCalls).toBe('0')
  expect(errors).toEqual([])
  expect(changed).toBeTruthy()
  project.files[path] = changed!
  await session.commit(project,opened.revision)
  const cold = await fixture.reopen(opened.documentId)
  const reader = await fixture.offline(cold)
  await reader.locator('button[data-do=deck]').first().click()
  expect(await reader.locator('button[data-do=group] .ename').first().innerText()).toBe(records[0].groups[0]+' · 校订')
  if (evidence) await writeFile(join(evidence,'menu.json'),JSON.stringify({
    records,writerCalls:Number(writerCalls),offline:await reader.locator('button[data-do=group] .ename').first().innerText(),
  },null,2))
},45000)

it('切换编辑内页只显示已挂载面板，试用回到原程序游标',async()=>{
  const {page,frame,errors}=await open(`<style>article{display:none}article.current{display:grid}</style>
    <main><article data-title="第一屏" class="current">开场</article><article data-title="第二屏">收尾</article></main>
    <script>document.addEventListener('click',()=>document.body.dataset.clicked='true')</script>`)
  const chip=page.getByRole('navigation',{name:'本页内容'}).getByText('第二屏')
  await chip.click()
  await frame.getByText('收尾').waitFor()
  expect(await frame.locator('article.current').innerText()).toBe('开场')
  expect(await frame.locator('body').getAttribute('data-clicked')).toBeNull()
  await page.evaluate(()=>Reflect.get(window,'play')(true))
  await frame.getByText('开场').waitFor()
  expect(await frame.getByText('收尾').isVisible()).toBe(false)
  expect(errors).toEqual([])
},15000)

it.runIf(process.env.GUOLING_MORE_GLX).each(['a18','a31'])('%s 跨内页定位、命中文字，保存重开并离线复查',async id=>{
  const root=process.env.GUOLING_MORE_GLX!
  const fixture = await htmlGlxFixture(await readFile(join(root,id+'.html'),'utf8'))
  const temp=fixture.file(id+'.glx')
  await writeFile(temp,await readFile(join(root,'wide2',id+'.glx')))
  const opened=await fixture.host.open(temp)
  const session=createGlxProjectSession(fixture.host.registry.get(opened.documentId),{actor:'human'})
  const {page,frame,errors,project}=await open(session.snapshot())
  const path=project.deck.pages[0].path, source=String(project.files[path])
  const steps=id==='a18'
  const evidence = process.env.GUOLING_MORE_EVIDENCE
  if(evidence) await mkdir(evidence,{recursive:true})
  const native=!!project.deck.pages[0].view
  const rail=native?page.locator('.glx-page-rail'):page.getByRole('navigation',{name:steps?'网页页签':'本页内容'})
  await rail.waitFor()
  const chips=rail.locator(native?'.glx-rail-page':'button')
  const names=native?await chips.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('title'))):await chips.allTextContents()
  expect(names).toHaveLength(steps?4:7)
  const play=(value:boolean)=>page.evaluate(value=>Reflect.get(window,'play')(value),value)
  let text='',field,record,key
  for (const [i,title] of names.entries()) {
    if(steps && i===2) {
      expect(await chips.nth(i).isDisabled()).toBe(true)
      await play(true)
      await frame.locator('button[data-idx="0"]').click()
      await play(false)
      await rail.waitFor()
      // The existing rail stays mounted while the edited frame confirms
      // the new state. It must become actionable once that reply arrives.
      await expect.poll(() => chips.nth(i).isEnabled()).toBe(true)
    }
    await chips.nth(i).click()
    const current=steps?frame.locator('nav button[aria-current=step]'):frame.locator('section.slide:visible')
    await expect.poll(()=>current.getAttribute(steps?'aria-label':'data-title')).toBe(title)
    if(!steps && !native) expect(await frame.locator('section.slide.active').getAttribute('data-title')).toBe(names[0])
    if(i===1) {
      const label = frame.locator(steps?'main h1':'section.slide:visible p.kicker').first()
      text=(await label.innerText()).trim()
      const point=await label.evaluate(e=>{
        const range=document.createRange()
        range.selectNodeContents(e)
        const box=range.getBoundingClientRect()
        return {x:(box.x+box.width/2)/innerWidth,y:(box.y+box.height/2)/innerHeight}
      })
      const hit=editorHit.parse(await page.evaluate(point=>new Promise(resolve=>{
        const target=document.querySelector<HTMLIFrameElement>('iframe.glx-frame')!.contentWindow!
        function receive(e:MessageEvent){
          if(e.source!==target || e.data?.request!==102) return
          removeEventListener('message',receive)
          resolve(e.data)
        }
        addEventListener('message',receive)
        target.postMessage({type:'glx.edit.activate',request:102,...point},'*')
      }),point))
      expect(hit.text).toBe(text)
      const edit=effectiveTextField(path,source,project.files,hit)
      field=edit.field
      record=edit.record
      key=edit.key
      expect(field?.value).toBe(text)
      if(evidence) await page.screenshot({path:join(evidence,id+'-edit.png')})
    }
  }
  if(!steps){
    await play(true)
    await expect.poll(()=>frame.locator('section.slide:visible').getAttribute('data-title')).toBe(native?names.at(-1):names[0])
    expect(await frame.locator('#pageCount').innerText()).toContain(native?'07':'01')
  }
  expect(errors).toEqual([])
  expect(await page.title()).toBe('')
  const changed=text+' · 校订'
  project.files[path]=field!.replace(changed)
  await session.commit(project,opened.revision)
  const reopened=await fixture.reopen(opened.documentId)
  const reader=await fixture.offline(reopened)
  if(steps) await reader.locator('nav button[data-go="1"]').click()
  else await reader.locator('#next').click()
  const after=await reader.locator(steps?'main h1':'section.slide:visible p.kicker').first().innerText()
  expect(after).toBe(changed)
  if(evidence) {
    await reader.screenshot({path:join(evidence,id+'-offline.png')})
    await writeFile(join(evidence,id+'.json'),JSON.stringify({id,names,text,after,record,key,override:!!field!.override},null,2))
  }
},35000)
