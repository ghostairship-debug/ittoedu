// @vitest-environment node
import { build } from 'esbuild'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { injectEarlyPreviewAgent } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { glxEditorBridgeScript } from '../../src/shared/html/v2/glxEditorBridge'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Browser, agent: string
beforeAll(async () => {
  agent = (await build({ entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'],
    bundle: true, minify: true, platform: 'browser', write: false })).outputFiles[0].text
  browser = await launchTestChromium()
})
afterAll(() => browser?.close())

async function mount(source: string, glx = false, editing = true) {
  const page = await browser.newPage({ offline: true })
  onTestFinished(() => page.close())
  let body = source
  if (glx) {
    const bridge = glxEditorBridgeScript(source, false, undefined, s => { body = s })
    body = '<script>' + bridge + '</script>' + body
  } else body = injectEarlyPreviewAgent(source, '<script src="/agent.js"></script>', true)
  await page.route('https://edit.test/**', route => {
    const url = route.request().url()
    if (url.endsWith('/agent.js')) return route.fulfill({ contentType: 'text/javascript', body: agent })
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: url.endsWith('/preview') ? body :
      '<iframe src="/preview" sandbox="allow-scripts" width="800" height="550"></iframe>' })
  })
  await page.goto('https://edit.test/')
  if (!glx) await page.evaluate(editing => new Promise<void>(done => {
    const target = document.querySelector('iframe')!.contentWindow!
    window.addEventListener('message', event => {
      if (event.data?.event === 'ready') target.postMessage({ type: 'html-preview.edit-mode',
        loadId: 'l', requestId: 'r', enabled: editing, revision: 1 }, '*')
      if (event.data?.event === 'edit-mode-ready') done()
    })
    target.postMessage({ type: 'html-preview.init', leaseId: 'a', loadId: 'l' }, '*')
  }), editing)
  const send = (command: unknown) => page.evaluate(command => new Promise<unknown>(done => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = e => { port1.close(); done(e.data) }
    document.querySelector('iframe')!.contentWindow!.postMessage(command, '*', [port2])
  }), command)
  return { preview: page.frameLocator('iframe'), send, page,
    outline: () => send({ type: 'html-preview.inner', loadId: 'l' }) as Promise<{ title: string; active?: boolean; owner?: string }[]>,
    open: (index: number, item: unknown) => send({ type: 'html-preview.inner', loadId: 'l', target: { index, item } }) }
}

it('follows the live page in playback without turning pages, exporting form values or re-reading timer ticks', async () => {
  const { preview, page, send, open } = await mount(`<body><header><nav><button class="tab" aria-current="page">概览</button>
    <button class="tab">单元</button></nav></header>
    <main><h1>迎春</h1><p>枝条</p><p hidden>隐藏答案</p><textarea>私密输入</textarea>
    <script>window.secret = 5</script><span contenteditable>未存手改</span></main>
    <footer><nav><button aria-label="第1页 迎春" aria-current="page"></button><button aria-label="第2页 暮春"></button></nav>
    <span role="timer">01:01</span></footer><script>
      const buttons = document.querySelectorAll('footer button')
      buttons[1].onclick = () => {
        buttons[0].removeAttribute('aria-current')
        buttons[1].setAttribute('aria-current','page')
        document.querySelector('main').innerHTML = '<h1>暮春</h1><p>花瓣</p>'
      }
    </script></body>`, false, false)
  const context = () => send({ type: 'html-preview.inner', loadId: 'l', context: true })
  expect(await context()).toEqual({ items: [], page: { title: '迎春', count: 2, index: 0, text: '迎春 枝条' } })
  expect(await open(1, { kind: 'tab', title: '单元' })).toBe(false)
  await page.evaluate(() => {
    document.body.dataset.updates = '0'
    window.addEventListener('message', e => {
      if (e.data?.type === 'html-preview.inner-ready') document.body.dataset.updates = String(Number(document.body.dataset.updates) + 1)
    })
  })
  await preview.locator('footer button').last().click()
  await page.waitForFunction(() => document.body.dataset.updates !== '0')
  expect(await context()).toEqual({ items: [], page: { title: '暮春', count: 2, index: 1, text: '暮春 花瓣' } })
  await preview.locator('[role=timer]').evaluate(node => {
    node.textContent = '01:02'
    return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  expect(await page.locator('body').getAttribute('data-updates')).toBe('1')
  await preview.locator('footer nav').evaluate(node => {
    node.setAttribute('hidden', '')
    node.querySelector('[aria-current]')!.setAttribute('aria-label', '第2页 隐藏标题')
    node.before('02 / 02')
  })
  expect(await context()).toEqual({ items: [], page: { title: '暮春', count: 2, index: 1, text: '暮春 花瓣' } })
})

it('visits hidden sibling sections for editing without changing the application state', async () => {
  const { preview, outline, open } = await mount(`<main>
    <section id="home"><h1>目录</h1></section>
    <section hidden id="entry"><h1>记录</h1></section></main>`)
  const list = await outline()
  expect(list.map(p => p.title)).toEqual(['目录', '记录'])
  expect(await open(1, list[1])).toBe(true)
  expect(await preview.locator('#entry').isVisible()).toBe(true)
  expect(await preview.locator('#entry').getAttribute('hidden')).toBe('')
  expect(await open(0, list[0])).toBe(true)
  expect(await preview.locator('#entry').isVisible()).toBe(false)
})

it('reads live tabs without activating them and forwards only the requested tab in edit mode', async () => {
  const { preview, outline, open } = await mount(`<nav role="tablist"><button role="tab" aria-selected="true">东</button>
    <button role="tab">西</button></nav><output>0</output><script>let actions=0
    document.querySelector('nav').onclick = e => {
      for (const b of document.querySelectorAll('button')) b.setAttribute('aria-selected',String(e.target===b))
      document.querySelector('output').textContent=++actions
    }</script>`)
  const list = await outline()
  expect(list.map(item => item.title)).toEqual(['东','西'])
  expect(await preview.locator('output').textContent()).toBe('0')
  expect(await open(1, list[1])).toBe(true)
  expect((await outline())[1].active).toBe(true)
  await preview.locator('button').first().evaluate(node => node.remove())
  expect((await outline()).map(item => item.title)).toEqual(['西'])
  expect(await open(1, list[1])).toBe(false)
  expect(await preview.locator('output').textContent()).toBe('1')
})

it('binds a single remaining menu destination to its own view title', async () => {
  const { outline, open, preview } = await mount(`<main data-screen="start"><h1>甲</h1>
    <button data-action="open" data-id="42">相同小节</button></main><script>
    const main=document.querySelector('main')
    function navigate(v){ main.dataset.screen=v.screen }
    document.addEventListener('click',e=>{
      const action=e.target.dataset.action
      if(action==='open') navigate({screen:'detail'})
      if(action==='home') navigate({screen:'start'})
    })</script>`)
  const [first] = await outline()
  expect(first.owner).toBe('甲')
  await preview.locator('h1').evaluate(node => node.textContent = '乙')
  expect(await open(0, first)).toBe(false)
  expect(await preview.locator('main').getAttribute('data-screen')).toBe('start')
  expect(await open(0, (await outline())[0])).toBe(true)
  expect(await preview.locator('main').getAttribute('data-screen')).toBe('detail')
})

const program = `<html><body><main></main><nav></nav><script>(() => {
  let pos=0; const tabs=['甲页','乙页'], panels=[()=>'清晨',()=>'傍晚']
  function move(n){ pos=n; draw() }
  function draw(){
    document.querySelector('main').innerHTML=panels[pos]()
    document.querySelector('nav').innerHTML=tabs.map((text,i)=>i===pos?'<b>'+text+'</b>':text).join('')
  }
  document.onkeydown=()=>move(pos+1)
  draw()
})()</script></body></html>`

it('uses the native frame in a compiled document, without writing a setter to the source', async () => {
  const designSize = { width: 500, height: 300 }, key = 'guoling.html-program'
  const data = { format: 'compiled-course-v1', course: { id: 'test', schemaVersion: 3, assets: {},
    definitions: { [key]: { implementation: { kind: 'builtin', key } } },
    surfaces: [{ id: 'page', kind: 'slide', childIds: ['a'], designSize }],
    instances: { a: { id: 'a', definitionId: key, data: { html: 'compiled-web:0' },
      frame: { ...designSize, transform: [1,0,0,1,0,0] } } } },
    webPrograms: { a: [{ program: { nativeData: { html: program } } }] } }
  const source = '<main id="course-root"></main><script type="application/json" id="course-data">' +
    JSON.stringify(data).replaceAll('<','\\u003c') + `</script><script>
    const CoursewareCompiledPlayer = JSON.parse(document.getElementById('course-data').textContent)
    const frame = document.createElement('iframe')
    frame.srcdoc = CoursewareCompiledPlayer.webPrograms.a[0].program.nativeData.html
    document.getElementById('course-root').append(frame)</script>`
  const { preview, outline, open } = await mount(source)
  const items = await outline()
  expect(items.map(item => item.title)).toEqual(['甲页', '乙页'])
  expect(await open(1, items[1])).toBe(true)
  expect(await preview.frameLocator('iframe').locator('main').innerText()).toBe('傍晚')
  expect((await outline())[1].active).toBe(true)
  expect(source).not.toContain('guoling.glx.innerPage')
})

it('reports the GLX program cursor without re-entering the current page', async () => {
  const { preview, send } = await mount(program.replace('pos=n;', 'document.body.dataset.entered="yes"; pos=n;'), true)
  expect(await send({ type: 'glx.edit.page.current' })).toBe(0)
  expect(await preview.locator('body').getAttribute('data-entered')).toBeNull()
  expect(await send({ type: 'glx.edit.page', index: 1 })).toBe(true)
  expect(await send({ type: 'glx.edit.page.current' })).toBe(1)
  expect(await preview.locator('main').innerText()).toBe('傍晚')
})

it('keeps the remaining slide available without treating a plain article as a deck', async () => {
  const { preview, outline } = await mount('<main><article data-title="封面" class="slide active"><h1>晨间</h1></article></main>')
  expect(await outline()).toEqual([{ kind: 'slide', title: '封面', active: true }])
  await preview.locator('article').evaluate(node => node.classList.remove('slide'))
  expect(await outline()).toEqual([{ kind: 'heading', title: '晨间' }])
})

it.each(['HTML', 'GLX'])('checks the actual cursor when a guarded %s turn returns no value', async format => {
  const glx = format === 'GLX'
  const { preview, outline, open, send } = await mount(`<h1></h1><output></output>
  <script>const pages=[{id:"start",title:"起点"},{id:"end",title:"终点"}]
    let pos=0
    function render(){ const current=pages[pos]; document.querySelector("h1").textContent=current.title }
    function step(n){
      if (!document.body.dataset.ready) { document.querySelector("output").textContent="先准备"; return }
      pos=(n+pages.length)%pages.length
      render()
    }
    document.onkeydown=()=>step(pos+1)
    render()</script>`, glx)
  const go = async () => glx ? send({ type:'glx.edit.page', index:1 }) : open(1, (await outline())[1])
  expect(await go()).toBe(false)
  expect(await preview.locator('h1').innerText()).toBe('起点')
  expect(await preview.locator('output').innerText()).toBe('先准备')
  await preview.locator('body').evaluate(node => node.dataset.ready = 'true')
  expect(await go()).toBe(true)
  expect(await preview.locator('h1').innerText()).toBe('终点')
})
