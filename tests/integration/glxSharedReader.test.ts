// @vitest-environment node
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { parseProject } from '../../src/core/v2/guolingProject'
import { compileDelivery } from '../../src/core/delivery'
import { launchTestChromium } from '../helpers/launchTestChromium'

const html = `<!doctype html>
  <section id="first"><h2>起点</h2><input id="answer"></section>
  <section id="last" hidden><h2>终点</h2></section>
  <button id="previous" onclick="show(n-1)">上一步</button>
  <button id="next" onclick="show(n+1)">继续</button>
  <button id="jump" onclick="show(1)">直达</button>
  <script>
  const slides=document.querySelectorAll('section')
  let n=0
  function show(i) {
    if (i===1 && !document.querySelector('#answer').value) return false
    if (i<0 || i>=slides.length) return false
    if (i===0) document.body.dataset.starts=Number(document.body.dataset.starts||0)+1
    n=i
    slides.forEach((section,j)=>{section.hidden=j!==n})
  }
  </script>`

function project(mixed: boolean) {
  const pages = ['first','last'].map((id,index) => ({
    id, title:id, path:'play.html', width:800, height:480,
    view:{kind:'program' as const,group:'sample',index,key:id}
  }))
  const deck = mixed ? [pages[0], {id:'break', title:'插页', path:'note.html', width:800, height:480}, pages[1]] : pages
  return parseProject({
    manifest: {schemaVersion:2, projectId:'session',title:'折返',entry:'play.html',media:[]},
    files: {'play.html':html,'note.html':'<h1>中间的普通页</h1>'},
    deck: {pages:deck, toc:[{pageIds:deck.map(p=>p.id)}], navigation:'authored',showToc:false,showControls:false},
    canvas: {blocks:[],cameras:[],states:[]}, bindings: {links:[]}
  })
}

it('keeps the unmixed program standalone and embeds its document just once when mixed',async()=>{
  const standalone = await compileDelivery(project(false))
  expect(standalone.html).not.toContain('data-frame')
  expect(standalone.html).not.toContain('guoling.pages')
  const { html } = await compileDelivery(project(true))
  expect(html.match(/起点/g)).toHaveLength(1)
})

type Reader = {go(id:string):Promise<boolean>;ready(): Promise<boolean>;back():boolean}
it('saves the scene reopened by the authored program without replaying a turn', async () => {
  const work = project(false)
  work.files['play.html'] = html.replace('n=i', `
    n=i; localStorage.scene=String(i)
    document.body.dataset.turns=Number(document.body.dataset.turns||0)+1
  `).replace('</script>', `
    addEventListener('glx.pagehide', () => document.body.dataset.hidden='true')
    document.querySelector('#answer').value='梨'
    if (localStorage.scene==='1') show(1)
  </script>`)
  let reader = await compileDelivery(work, {readerProgress:true})
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(3000)
    await page.route('https://reader.invalid/**', route => route.fulfill({contentType:'text/html', body:reader.html}))
    await page.goto('https://reader.invalid/')
    const frame = page.frameLocator('section[data-page]:visible > iframe')
    const scene = frame.locator('section:visible')
    await frame.locator('#next').click()
    expect(await scene.innerText()).toBe('终点')
    await page.reload()
    expect(await page.evaluate(() => (window as unknown as {reader:Reader}).reader.ready())).toBe(true)
    expect(await scene.innerText()).toBe('终点')
    expect(await frame.locator('body').getAttribute('data-turns')).toBe('1')
    expect(await frame.locator('body').getAttribute('data-hidden')).toBeNull()
    expect(await page.evaluate(() => (window as unknown as {reader:Reader}).reader.back())).toBe(false)
    await page.locator('#progress summary').click()
    await page.getByRole('button',{name:'保存进度'}).click()
    await page.getByText('已保存到本机。').waitFor()
    await page.locator('#progress summary').click()
    await frame.locator('#previous').click()
    expect(await scene.innerText()).toBe('起点')
    await page.locator('#progress summary').click()
    await page.getByRole('button',{name:'恢复进度'}).click()
    await page.getByText('已恢复本机进度。').waitFor({state:'attached'})
    expect(await scene.innerText()).toBe('终点')
    work.deck.entryPageId = 'first'
    reader = await compileDelivery(work, {readerProgress:true})
    await page.reload()
    expect(await scene.innerText()).toBe('起点')
    const redirect = project(true)
    redirect.files['play.html'] = html.replace('</script>', 'reader.go("break")</script>')
    reader = await compileDelivery(redirect)
    await page.reload()
    expect(await page.locator('section[data-page]:not([hidden])').getAttribute('data-page')).toBe('break')
  } finally { await browser.close() }
},20000)

it('restores saved progress only after the original program accepts entry', async () => {
  const {html} = await compileDelivery(project(true), {readerProgress:true})
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(3000)
    await page.route('https://reader.invalid/**',route=>route.fulfill({contentType:'text/html', body:html}))
    await page.goto('https://reader.invalid/')
    const go = (id:string)=>page.evaluate(target=>(window as unknown as {reader:Reader}).reader.go(target),id)
    const active = page.locator('section[data-page]:not([hidden])')
    const answer = active.locator(':scope > iframe').contentFrame().locator('#answer')
    await answer.fill('橙')
    expect(await go('last')).toBe(true)
    await page.locator('#progress summary').click()
    await page.getByRole('button',{name:'保存进度'}).click()
    await page.getByText('已保存到本机。').waitFor()
    expect(await go('first')).toBe(true)
    await answer.fill('')
    await page.locator('#progress summary').click()
    await page.getByRole('button',{name:'恢复进度'}).click()
    await page.getByText('未能恢复进度',{exact:false}).waitFor()
    expect(await active.getAttribute('data-page')).toBe('first')
    await answer.fill('梨')
    expect(await page.evaluate(()=>(window as unknown as {reader:Reader}).reader.back())).toBe(true)
    await expect.poll(()=>active.getAttribute('data-page')).toBe('last')
    expect(await go('first')).toBe(true)
    await page.locator('#progress summary').click()
    await page.getByRole('button',{name:'恢复进度'}).click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('last')
    expect(await page.evaluate(()=>(window as unknown as {reader:Reader}).reader.back())).toBe(false)
  } finally { await browser.close() }
},20000)

it('离线重开后，原程序拒绝恢复时，旧窗口不能覆盖其他窗口保存的进度', async () => {
  const work = project(true)
  const picture = '<img src="图例.svg" alt="图例">'
  work.files['图例.svg'] = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'
  work.files['play.html'] = html.replace('<input', picture + '<input')
  work.files['note.html'] += picture
  const model = projectDataToGlxModel(work, createGlxModel({ title: '折返' }))
  const reopened = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
  const reader = await compileDelivery(reopened, { readerProgress: true })
  const browser = await launchTestChromium()
  const dir = await mkdtemp(join(tmpdir(), 'reader-session-'))
  const file = join(dir, '折返.html')
  try {
    await writeFile(file, reader.html)
    const context = await browser.newContext({ offline: true })
    context.setDefaultTimeout(3500)
    const open = async () => {
      const page = await context.newPage()
      await page.goto(pathToFileURL(file).href)
      await page.waitForSelector('#progress button:enabled', { state: 'attached' })
      return page
    }
    const [first, stale] = await Promise.all([open(), open()])
    const current = first.frameLocator('section[data-page]:visible > iframe')
    const width = () => current.getByAltText('图例').evaluate((image: HTMLImageElement) => image.naturalWidth)
    await expect.poll(width).toBe(24)
    await current.locator('#answer').fill('橙')
    await current.locator('#next').click()
    await first.locator('[data-page=break]:visible').waitFor()
    await expect.poll(width).toBe(24)
    await first.locator('#next').click()
    await first.locator('[data-page=last]:visible').waitFor()
    await first.locator('#progress summary').click()
    await first.getByRole('button', { name: '保存进度' }).click()
    await first.getByText('已保存到本机。').waitFor()
    await stale.locator('#progress summary').click()
    await stale.getByRole('button', { name: '恢复进度' }).click()
    await stale.getByText('未能恢复进度', { exact: false }).waitFor()
    await stale.getByRole('button', { name: '保存进度' }).click()
    const status = stale.locator('#progress output')
    await expect.poll(() => status.textContent()).not.toContain('未能恢复进度')
    expect(await status.textContent()).toContain('其他窗口已更改进度')
    await stale.frameLocator('[data-page=first] > iframe').locator('#answer').fill('梨')
    await stale.getByRole('button', { name: '恢复进度' }).click()
    await stale.locator('[data-page=last]:visible').waitFor()
    await stale.locator('#progress summary').click()
    await stale.getByRole('button', { name: '保存进度' }).click()
    await stale.getByText('已保存到本机。').waitFor()
  } finally {
    await browser.close()
    await unlink(file)
    await rmdir(dir)
  }
}, 20000)

it('preloads one frame per program, opens partial decks and prepares separate print surfaces', async () => {
  const all = project(false)
  all.files['play.html'] = html.replace("if (i===1 && !document.querySelector('#answer').value) return false", '')
  const partial = project(false)
  partial.deck.pages = [all.deck.pages[1]]
  partial.deck.toc = [{pageIds:['last']}]
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(2500)
    const mixed = project(true)
    mixed.deck.entryPageId = 'break'
    mixed.manifest.entry = 'note.html'
    await page.setContent((await compileDelivery(mixed,{preloadPages:true})).html)
    expect(await page.locator('[data-page=break]:not([hidden])').count()).toBe(1)
    expect(await page.locator('iframe').count()).toBe(2)
    await page.setContent((await compileDelivery(partial)).html)
    const last = page.frameLocator('[data-page=last] > iframe')
    expect(await page.evaluate(()=>(window as unknown as {reader:Reader}).reader.ready())).toBe(false)
    await last.locator('#answer').fill('橙')
    await last.locator('#next').click()
    expect(await last.locator('section:visible').innerText()).toBe('终点')
    partial.files = all.files
    await page.setContent((await compileDelivery(partial)).html)
    expect(await page.evaluate(()=>(window as unknown as {reader:Reader}).reader.ready())).toBe(true)
    expect(await last.locator('section:visible').innerText()).toBe('终点')
    await page.setContent((await compileDelivery(all,{forceShell:true})).html)
    const ready = await page.evaluate(async () => {
      const {reader} = window as unknown as {reader:{prepareSheet(id:string):Promise<boolean>}}
      return Promise.all(['first','last'].map(id=>reader.prepareSheet(id)))
    })
    expect(ready).toEqual([true,true])
    expect(await page.frameLocator('[data-page=first] > iframe').locator('section:not([hidden])').innerText()).toBe('起点')
    expect(await last.locator('section:not([hidden])').innerText()).toBe('终点')
  } finally {await browser.close()}
},20000)

it('keeps the current stop and reveal when a program refuses a presentation turn', async () => {
  const work = project(false)
  work.canvas.blocks.push({id:'hint',pageId:'first',path:'note.html',shared:false,frame:{x:480,y:280,w:300,h:180,z:1}})
  work.canvas.cameras = work.deck.pages.map(p => ({
    id:p.id+'-view',pageId:p.id,name:p.title,viewport:{x:0,y:0,w:800,h:480}
  }))
  work.canvas.routes = [{id:'route',name:'讲解',stops:[
    {cameraId:'first-view',revealBlockIds:['hint']},{cameraId:'last-view'}
  ]}]
  const {html} = await compileDelivery(work,{presentation:true})
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(3000)
    const ready = () => page.evaluate(() => (window as unknown as {reader:Reader}).reader.ready())
    const picker = page.locator('#present-picker')
    const next = page.locator('#present-next')
    const hint = page.locator('[data-block=hint]')
    await page.setContent(html)
    await ready()
    await page.locator('#present-route summary').click()
    await page.locator('[data-route]').click()
    await ready()
    await picker.selectOption('1')
    expect(await ready()).toBe(false)
    expect(await picker.inputValue()).toBe('0')
    expect(await hint.isHidden()).toBe(true)
    await next.click()
    await ready()
    expect(await hint.isVisible()).toBe(true)
    await next.click()
    expect(await ready()).toBe(false)
    expect(await picker.inputValue()).toBe('0')
    expect(await hint.isVisible()).toBe(true)
    expect(await next.isEnabled()).toBe(true)
    await page.frameLocator('[data-page=first] > iframe').locator('#answer').fill('橙')
    await next.click()
    expect(await ready()).toBe(true)
    expect(await picker.inputValue()).toBe('1')
    expect(await page.locator('[data-page=last]').isVisible()).toBe(true)
  } finally { await browser.close() }
},20000)

it.each([true,false])('preserves one global state and checks the original navigation guard with moveBefore=%s', async native => {
  const {html} = await compileDelivery(project(true))
  const browser=await launchTestChromium()
  try {
    const page=await browser.newPage({offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(2500)
    const errors:string[]=[]
    page.on('pageerror', e=>errors.push(e.message))
    if (!native) await page.addInitScript(()=>Reflect.deleteProperty(Element.prototype,'moveBefore'))
    await page.route('https://reader.invalid/**',route=>route.fulfill({contentType:'text/html', body:html}))
    await page.goto('https://reader.invalid/')
    const ready=()=>page.evaluate(()=>(window as unknown as {reader:Reader}).reader.ready())
    const go=(id:string)=>page.evaluate(target=>(window as unknown as {reader:Reader}).reader.go(target),id)
    const active=page.locator('section[data-page]:not([hidden])')
    const program=active.locator(':scope > iframe').contentFrame()
    await ready()
    expect(await active.getAttribute('data-page')).toBe('first')
    expect(await go('last')).toBe(false)
    expect(await active.getAttribute('data-page')).toBe('first')
    expect(await page.evaluate(()=>(window as unknown as {reader:Reader}).reader.back())).toBe(false)
    await program.locator('#answer').fill('橙')
    await program.locator('#next').click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('break')
    await page.locator('#next').click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('last')
    expect(await program.locator('section:visible').innerText()).toBe('终点')
    expect(await go('first')).toBe(true)
    expect(await program.locator('#answer').inputValue()).toBe('橙')
    await program.locator('#jump').click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('last')
    const starts = Number(await program.locator('body').getAttribute('data-starts'))
    await program.locator('#previous').click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('break')
    await page.locator('#back').click()
    await expect.poll(()=>active.getAttribute('data-page')).toBe('first')
    expect(Number(await program.locator('body').getAttribute('data-starts'))).toBe(starts+1)
    expect(await page.locator('iframe').count()).toBe(2)
    expect(errors).toEqual([])
  } finally {await browser.close()}
},20000)
