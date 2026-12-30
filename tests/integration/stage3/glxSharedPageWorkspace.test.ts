// @vitest-environment node
import { build } from 'esbuild'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { sharedPageSource } from '../../../src/core/v2/sharedPageSource'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { glxPreviewResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { uiDocumentSnapshot } from '../../../src/main/workbench/uiDocumentSnapshot'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { launchTestChromium } from '../../helpers/launchTestChromium'

async function workspace(model:ReturnType<typeof createGlxModel>) {
  const root = await mkdtemp(join(tmpdir(), 'glx-page-views-'))
  const host = new DocumentHostService(root)
  onTestFinished(async () => { await closeTestDocuments(host); await rm(root, { recursive: true, force: true }) })
  const { documentId } = await host.createGlx(model)
  const bundle = await build({ stdin:{ contents:`
    import { createRoot } from 'react-dom/client'
    import { GlxWorkspace } from './src/renderer/glx/GlxWorkspace'
    import './src/renderer/styles/variables.css'
    window.desktopAPI={glx:window.glx}
    const api={read:window.read,subscribe:()=>()=>{}}
    createRoot(document.querySelector('main')).render(<GlxWorkspace active api={api} documentId={window.documentId} onDirtyChange={()=>{}}/>)
  `, loader:'tsx', resolveDir:process.cwd() }, bundle:true, outdir:'in-memory', write:false, jsx:'automatic',
    plugins:[{name:'workspace-url', setup(b) {
      b.onLoad({filter:/pdf\.worker\.min\.mjs$/}, async a=>({contents:await readFile(a.path),loader:'dataurl'}))
    }}], define:{'process.env.NODE_ENV':'"production"'}, loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'} })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline:true, viewport:{width:1340,height:820} })
  page.setDefaultTimeout(5000)
  const errors:string[] = [], views = new Map<string,string>()
  let loads=0, previews=0
  page.on('pageerror', e=>errors.push(e.message))
  await page.exposeFunction('read', () => uiDocumentSnapshot(host.registry.get(documentId).read()))
  await page.exposeFunction('glx', async (input:{type:string;path?:string}) => {
    const value = await operateGlx(host, {webContents:{id:8}} as never, input)
    if (input.type !== 'preview') return value
    const url = 'https://views.test/' + views.size + '/' + input.path
    if (input.path === 'index.html') previews++
    views.set(url, await glxPreviewResponse(new Request(String(value)))!.text())
    return url
  })
  await page.route('https://views.test/**', route => {
    const url = route.request().url()
    if (url.endsWith('/index.html')) loads++
    return route.fulfill({contentType:'text/html;charset=utf-8',body:views.get(url) ??
      '<!doctype html><style>body{margin:0}main{height:100vh}</style><main></main>'})
  })
  await page.goto('https://views.test/')
  await page.evaluate(id=>{ Reflect.set(window,'documentId',id) },documentId)
  for(const file of bundle.outputFiles) {
    if(file.path.endsWith('.css')) await page.addStyleTag({content:file.text})
    else await page.addScriptTag({content:file.text})
  }
  const pick = (id:string) => page.locator('.glx-rail-page[data-page-id="'+id+'"]').click()
  const visible = '.glx-page-session:not([hidden]) iframe.glx-frame'
  const current = page.frameLocator(visible)
  const at = (id:string) => page.locator(visible+'[data-view-page-id="'+id+'"]').waitFor()
  const command = (name:string) => page.getByRole('button',{name,exact:true}).first().click()
  return { page, current, command, at, pick, errors, counts:()=>({loads,previews}) }
}

it('试运行只在当前网页未消费 Esc 时返回编辑，输入、弹窗和页面快捷键优先', async () => {
  const doc = `<!doctype html><input><button id="open">展开</button><dialog><button>留在这里</button></dialog>
    <button id="handle">页面快捷键</button><button id="count">计数</button>
    <script>
    document.querySelector('#open').onclick = () => document.querySelector('dialog').showModal()
    document.querySelector('#count').onclick = e => e.currentTarget.textContent = '计数已变'
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && e.target.id === 'handle') {
        e.preventDefault()
        e.target.textContent = '页面已处理'
      }
    })
    </script>`
  const { page, current, command, errors } = await workspace(createGlxModel({
    title:'课堂', files:{'index.html':Buffer.from(doc)},
  }))
  await command('试运行')
  const trial = page.locator('.glx-workspace[data-preview=true]')
  const escapeInPage = async () => {
    await page.keyboard.press('Escape')
    await current.locator('body').evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await trial.count()).toBe(1)
  }
  await current.locator('input').fill('本次记录')
  await escapeInPage()
  await current.locator('#open').press('Enter')
  await current.locator('dialog[open]').waitFor()
  await escapeInPage()
  await current.locator('dialog').waitFor({state:'hidden'})
  await current.locator('#handle').focus()
  await escapeInPage()
  expect(await current.locator('#handle').textContent()).toBe('页面已处理')
  await current.locator('#count').focus()
  await page.keyboard.press('Escape')
  await page.locator('.glx-workspace[data-preview=false]').waitFor()
  expect(await page.locator('.glx-surface-viewport:focus').count()).toBe(1)
  await page.keyboard.press('Enter')
  expect(await current.locator('#count').textContent()).toBe('计数')
  expect(await current.locator('input').inputValue()).toBe('本次记录')
  expect(errors).toEqual([])
}, 40_000)

it('共享网页只装入一次，页带、试运行和混排往返保留输入，被原网页拒绝时仍选中实际页', async () => {
  const doc = `<!doctype html><nav role="tablist">
    <button role="tab" aria-selected="true">近景</button>
    <button role="tab" aria-selected="false">远景</button>
    <button role="tab" aria-selected="false" disabled>待解锁</button>
    </nav><h1>近景</h1><input><script>
    const tabs = document.querySelectorAll('[role=tab]')
    tabs.forEach(el => el.onclick = () => {
      tabs.forEach(item => item.setAttribute('aria-selected', String(item === el)))
      document.querySelector('h1').textContent = el.textContent
    })
    </script>`
  const row = (id: string, index: number) => ({ id, path:'index.html', width:800, height:460, title:id,
    view:{ group:'gallery', kind:'tab', index } })
  const pages = [row('near', 0), { id:'note', path:'note.html', width:800, height:460, title:'说明' },
    row('far', 1), row('locked', 2)]
  const { page, current, command, at, pick, errors, counts } = await workspace(createGlxModel({ title:'观察', files:{
    'index.html':Buffer.from(doc), 'note.html':Buffer.from('<!doctype html><p>间隔页</p>'),
    '.guoling/deck.json':Buffer.from(JSON.stringify({pages, toc:[{pageIds:pages.map(p=>p.id)}]})),
  }}))
  await at('near')
  await page.evaluate(() => {
    document.addEventListener('glx-view-ready',()=>document.body.dataset.repeated='yes',{once:true})
  })
  await pick('near')
  await page.locator('body[data-repeated=yes]').waitFor()
  await pick('far')
  await at('far')
  expect(await current.locator('h1').innerText()).toBe('远景')
  await pick('locked')
  await page.getByText(/网页未进入/).waitFor()
  await at('far')
  expect(await page.locator('.glx-rail-page[aria-current=page]').getAttribute('data-page-id')).toBe('far')
  await command('试运行')
  await current.locator('input').fill('草图')
  await current.getByRole('tab',{name:'近景'}).click()
  await at('near')
  await page.getByText(/网页未进入/).waitFor({state:'detached'})
  await command('下一页')
  await current.getByText('间隔页').waitFor()
  await command('下一页')
  await at('far')
  await command('返回编辑')
  await pick('near')
  await at('near')
  expect(await current.locator('h1').innerText()).toBe('近景')
  expect(await current.locator('input').inputValue()).toBe('草图')
  expect(counts()).toEqual({loads:1,previews:1})
  const old = await page.locator('.glx-page-session:not([hidden]) iframe.glx-frame').getAttribute('data-edit-revision')
  await command('下移页面')
  await page.locator('.glx-page-session:not([hidden]) iframe.glx-frame[data-edit-revision]:not([data-edit-revision="'+old+'"])').waitFor()
  expect(await page.locator('.glx-rail-page').first().getAttribute('data-page-id')).toBe('note')
  expect(await current.locator('input').inputValue()).toBe('草图')
  await command('编辑本页')
  await command('运行交互')
  const original = page.frameLocator('.glx-embedded-frame iframe')
  await original.getByRole('tab',{name:'远景'}).click()
  await page.locator('.glx-embedded-frame iframe[data-view-page-id="far"]:not([inert])').waitFor()
  await original.getByRole('tab',{name:'近景'}).click()
  await page.locator('.glx-embedded-frame iframe[data-view-page-id="near"]:not([inert])').waitFor()
  await command('返回画布')
  await at('near')
  expect(await current.locator('input').inputValue()).toBe('草图')
  expect(counts().loads).toBe(1)
  expect(errors).toEqual([])
}, 40_000)

it('试运行跳转被网页拒绝时保留原页的讲解步骤和特写镜头', async () => {
  const row = (id:string, index:number) => ({ id, path:'gallery.html', width:800, height:460, title:id,
    view:{ group:'gallery', kind:'tab', index } })
  const pages = [{ id:'note', path:'note.html', width:800, height:460, title:'说明' }, row('first', 0), row('locked', 1)]
  const states = [{id:'intro', name:'提示', pageId:'note', initial:true}, {id:'answer', name:'答案', pageId:'note'}]
  const cameras = [{id:'detail', name:'特写', pageId:'note', viewport:{x:0,y:0,w:560,h:320}}]
  const { page, current, command, errors } = await workspace(createGlxModel({ title:'讲解', files:{
    'note.html':Buffer.from('<button data-state="answer">揭晓</button><button data-camera="detail">特写</button><button data-jump="locked">看下页</button>'),
    'gallery.html':Buffer.from('<nav role="tablist"><button role="tab" aria-selected="true">开场</button><button role="tab" aria-selected="false" disabled>待解锁</button></nav>'),
    '.guoling/deck.json':Buffer.from(JSON.stringify({pages, toc:[{pageIds:pages.map(p=>p.id)}]})),
    '.guoling/canvas.json':Buffer.from(JSON.stringify({blocks:[],states,cameras})),
  }}))
  await command('试运行')
  await current.getByText('揭晓').click()
  await page.locator('.glx-workspace[data-state-id="answer"]').waitFor()
  await current.getByText('特写').click()
  const world = page.locator('.glx-page-session:not([hidden]) .glx-surface-world')
  await expect.poll(() => world.getAttribute('data-camera-id')).toBe('detail')
  await current.getByText('看下页').press('Enter')
  await page.getByText(/网页未进入/).waitFor()
  await page.locator('.glx-workspace[data-active-page="note"]').waitFor()
  expect([await page.locator('.glx-workspace').getAttribute('data-state-id'), await world.getAttribute('data-camera-id')])
    .toEqual(['answer', 'detail'])
  expect(errors).toEqual([])
}, 40_000)

it('两组程序交错推进时不重放，显式跳转、GLX 条件、网页拒绝和历史均按真实落点', async () => {
  const html=`<!doctype html><header></header><main></main><input>
<button id="forward">站内下一步</button><button id="jump">站内直达</button><button id="back">返回来处</button>
<button id="bad">请求锁定页</button><output></output>
<script>
const names = ['岸上','船中','海底'], state = { pos:0, visits:0 }
const views = [()=> '拂晓',()=> '日升',()=> '正午']
function paint(){
  document.querySelector('main').innerHTML = views[state.pos]()
  document.querySelector('header').innerHTML = names.map((name,i)=>i===state.pos?name:'').join('')
  document.querySelector('output').textContent = String(state.visits)
}
function show(i){
  if(i === 2) return false
  state.pos=i
  state.visits++
  paint()
}
document.getElementById('forward').onclick=()=>{ if(state.pos < 2) show(state.pos+1) }
document.getElementById('jump').onclick=()=>show(1)
document.getElementById('back').onclick=()=>reader.back()
document.getElementById('bad').onclick=()=>reader.go('b2')
paint()
</script>`
  const row = (group:string, index:number) => ({id:group+index,path:group+'.html',title:group+index,
    width:800,height:460,view:{group,kind:'program',index}})
  const pages=[row('a',0),row('b',0),row('a',1),row('b',1),{
    ...row('a',2),requires:{states:['read'],match:'all',message:'请先读完说明'}},row('b',2)]
  const model=createGlxModel({title:'往返',files:{
    'a.html':Buffer.from(html), 'b.html':Buffer.from(html.replace('拂晓','晨光')),
    '.guoling/deck.json':Buffer.from(JSON.stringify({pages,toc:[{pageIds:pages.map(p=>p.id)}]})),
    '.guoling/canvas.json':Buffer.from(JSON.stringify({blocks:[],cameras:[],states:[{id:'read',pageId:'a0',name:'说明'}]})),
  }})
  const {page,command,at,current,errors}=await workspace(model)
  const action = async (name:string) => {
    // The canvas scales its world. Project the local button centre through
    // the actual iframe rectangle, as for pointer hits in the native editor.
    const point = await current.getByRole('button',{name,exact:true}).evaluate(button=>{
      const rect = button.getBoundingClientRect()
      return {x:(rect.left+rect.width/2)/innerWidth,y:(rect.top+rect.height/2)/innerHeight}
    })
    const box = (await page.locator('.glx-page-session:not([hidden]) iframe.glx-frame:not([inert])').boundingBox())!
    await page.mouse.click(box.x+box.width*point.x,box.y+box.height*point.y)
  }
  await at('a0')
  await command('试运行')
  await current.locator('input').fill('甲')
  await action('站内下一步')
  await at('b0')
  await current.locator('input').fill('乙')
  await action('站内下一步')
  await at('a1')
  expect(await current.locator('output').innerText()).toBe('1')
  expect(await current.locator('input').inputValue()).toBe('甲')
  await action('请求锁定页')
  await page.getByText(/网页未进入/).waitFor()
  await page.locator('.glx-banner button').click()
  await at('a1')
  expect(await current.locator('output').innerText()).toBe('1')
  await action('返回来处')
  await at('b0')
  expect(await current.locator('input').inputValue()).toBe('乙')
  await action('返回来处')
  await at('a0')
  await action('站内直达')
  await at('a1')
  await command('下一页')
  await at('b1')
  await command('下一页')
  await page.getByText('请先读完说明',{exact:true}).waitFor()
  await at('b1')
  expect(await current.locator('input').inputValue()).toBe('乙')
  expect(errors).toEqual([])
},40_000)

it('试运行后复制程序页继承原生数值，不重放输入事件或沿用旧程序', async () => {
  const doc = process.env.GUOLING_GATED_FORM ? await readFile(process.env.GUOLING_GATED_FORM, 'utf8') :
    `<!doctype html><label>数量<input type="number" value="1"></label><h1></h1><button>推进</button>
    <script>
    const cards=[{id:"day",title:"早"},{id:"eve",title:"晚"},{id:"night",title:"夜"}]
    const count=document.querySelector('input')
    count.addEventListener('input',()=>document.body.dataset.sent='1')
    let pos=0
    function draw(){document.querySelector('h1').textContent=cards[pos].title}
    function go(i){if(+count.value<2)return false;pos=i;draw()}
    document.querySelector('button').onclick=()=>go(pos+1)
    draw()
    </script>`
  const details=sharedPageSource(doc)!
  const pages=details.pages.map(({title,key},index)=>({id:'entry'+index,title,path:'index.html',width:950,height:580,
    view:{group:'book',kind:details.kind,index,key}}))
  const model=createGlxModel({title:'手册',files:{
    'index.html':Buffer.from(doc),
    '.guoling/deck.json':Buffer.from(JSON.stringify({pages,toc:[{pageIds:pages.map(p=>p.id)}]})),
  }})
  const {page,command,at,current,pick,errors}=await workspace(model)
  await at('entry0')
  await command('试运行')
  await current.locator('input[type=number]').fill('2')
  await command('返回编辑')
  await pick('entry1')
  await at('entry1')
  await command('复制页面')
  const copy=page.locator('.glx-rail-page').nth(2)
  await page.locator('.glx-rail-page').nth(3).waitFor()
  await at((await copy.getAttribute('data-page-id'))!)
  expect(await current.locator('input[type=number]').inputValue()).toBe('2')
  expect(await current.locator('body').getAttribute('data-sent')).toBeNull()
  expect(await current.locator('h1').innerText()).toBe(await copy.getAttribute('title'))
  expect(await page.locator('.glx-frame-refresh').count()).toBe(0)
  expect(errors).toEqual([])
},40_000)
