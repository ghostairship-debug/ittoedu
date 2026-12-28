// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { glxEditorBridgeScript } from '../../../src/shared/html/v2/glxEditorBridge'
import { formatInlineSource } from '../../../src/renderer/glx/glxInlineFormat'
import { inlineField } from '../../../src/renderer/glx/glxInlineTarget'
import { artwork } from '../../../src/renderer/glx/GlxInsertMenu'
import { editorHit } from '../../../src/renderer/glx/glxSourceEditing'
import { passageAt,rebasePassage } from '../../../src/renderer/glx/glxPassageSource'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const harness = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlxSurface } from './src/renderer/glx/GlxSurface'
import { useGlxInline } from './src/renderer/glx/useGlxInline'
import { GlxLiveFrame } from './src/renderer/glx/GlxLiveFrame'
const path = 'chapter.html'
const error = message => document.getElementById('error').textContent = message
window.desktopAPI = { selectImage: async () => ({
  bytes: Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c=>c.charCodeAt(0)), mimeType:'image/png'}) }
function Editor() {
  const [source, set] = useState(window.initial)
  const project = {files:{[path]:source}, bindings:{links:window.links}, manifest:{}, deck:{toc:[],pages:[{id:'1', path, width:900, height:580}]},
    canvas:{blocks:[], cameras:[], states:[]}}
  const inline = useGlxInline({ active:true, pageId:'1', revision:window.saved.length, project,
    onBindings:seed=>window.selectedReading=seed,
    onAsk:target=>window.reference=target.hint,
    onError:error, onDirtyChange:()=>{}, onOpen:()=>error('unexpected source editor'),
    onCommit:async (name,next,revision)=>{
      if(name!==path||revision!==window.saved.length) throw Error('wrong target')
      window.saved.push(next); set(next)
    }})
  return <>
    <GlxSurface {...inline.surface} project={project} pageId="1" preview={false} selected={[]} onSelect={()=>{}}
      onError={error} renderFile={()=><div className="glx-live-host" style={{position:'relative',width:'100%',height:'100%'}}>
        <GlxLiveFrame active playing={false} source={source} project={project} pageId="1" path={path}
          revision={window.saved.length} onError={error}
          url={'data:text/html;charset=utf-8,'+encodeURIComponent(source+window.bridge)} />
      </div>} />
    {inline.overlay}
  </>
}
createRoot(document.querySelector('main')).render(<Editor />)`

it('同词段落按原位置合并独立手改，同段冲突和插入重名段落不覆盖新稿',()=>{
  const source='<article><p>同词</p><p>同词</p></article>'
  const path=['html','body','article','p'].map((name,index)=>({name,index:index%2,id:'',className:''}))
  const rows=[0,1].map(index=>({name:'p',id:'',index,x:0,y:index*40,width:300,height:30,
    lineHeight:30,font:'16px sans-serif',color:'black',background:'white',textAlign:'start',letterSpacing:'normal'}))
  const hit=editorHit.parse({type:'glx.edit.hit',request:1,path,box:path,text:'同词',display:'block',translate:'none',
    inverse:[1,0,0,1],rect:{x:0,y:40,width:300,height:30},passage:{active:1,rows,ordinal:0,offset:1}})
  const next=source.replace('同词</p></article>','新词</p></article>')
  const article=passageAt(source,hit)!
  const merge=(current:string)=>rebasePassage(source,current,next,article,hit)
  expect(merge(source.replace('同词','其他手改'))).toBe(next.replace('同词','其他手改'))
  expect(merge(source.replace('同词</p></article>','另改</p></article>'))).toBeUndefined()
  expect(merge(source.replace('<article>','<article><p>同词</p>'))).toBeUndefined()
})

async function inlineHost(html:string, links: object[] = []) {
  const bundle = await build({ stdin: { contents: harness, loader: 'tsx', resolveDir: process.cwd() },
    bundle:true, write:false, outdir:'in-memory', platform:'browser', jsx:'automatic',
    loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},
    define:{ 'process.env.NODE_ENV':'"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport:{width:860,height:610} })
    page.setDefaultTimeout(4000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('https://inline.test/**', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><main style="width:820px;height:540px"></main><output id="error"></output>' }))
    await page.goto('https://inline.test/')
    await page.addStyleTag({content:'.glx-frame{width:100%;height:100%;border:0}'})
    await page.evaluate(props => Object.assign(window, props, { saved:[] }) && true,
      { initial: html, bridge: '<script>' + glxEditorBridgeScript() + '</script>', links })
    // Load the surface styles before mounting the editor, as on desktop.
    // Otherwise the author script can read the default 300 × 150 iframe.
    for (const file of bundle.outputFiles) if (file.path.endsWith('.css')) await page.addStyleTag({ content:file.text })
    for (const file of bundle.outputFiles) if (file.path.endsWith('.js')) await page.addScriptTag({ content:file.text })
    const click = async (selector: string, twice = false, hoverOnly = false, fraction = 0.5) => {
      const item = page.frameLocator('iframe').locator(selector)
      await item.waitFor()
      const bounds = (await page.locator('iframe').boundingBox())!
      const p = await item.evaluate((el,fraction) => {
        const r = el.getBoundingClientRect()
        return { x:(r.x+r.width*fraction)/innerWidth, y:(r.y+r.height/2)/innerHeight }
      },fraction)
      const x = bounds.x + bounds.width * p.x, y = bounds.y + bounds.height * p.y
      if (hoverOnly) await page.mouse.move(x, y)
      else await page.mouse.click(x, y, { clickCount: twice ? 2 : 1 })
    }
    const saved = () => page.evaluate(() => (window as unknown as {saved:string[]}).saved)
    return {page,browser,click,saved,errors}
  } catch (e) { await browser.close(); throw e }
}

it('自建文字框换竖排、着重号和内容增宽后，可再次改字、切横排并靠底', async () => {
  const text = '还差一个人吗？'
  const html = artwork('文字', text).replace('<p>', '<p id="title" style="width:570px;height:70px;font-size:49px">')
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const title = page.frameLocator('iframe').locator('#title')
    const field = page.getByLabel('原位编辑文字')
    const layout = page.getByRole('button', { name: '文字框排版' })
    const apply = page.getByRole('button', { name: '应用到文字框' })
    await click('#title', true)
    await layout.click()
    await page.getByLabel('文字方向').selectOption('vertical-rl')
    await page.getByLabel('着重号').selectOption('filled circle')
    await page.getByLabel('段落溢出').selectOption('widen')
    await apply.click()
    await expect.poll(() => title.evaluate(el => getComputedStyle(el).writingMode)).toBe('vertical-rl')
    const before = await title.evaluate(el => el.clientWidth)
    expect(await title.evaluate(el => getComputedStyle(el).textEmphasisStyle)).toContain('circle')
    expect((await saved())[0]).toContain('>' + text + '</p>')
    await click('#title', true)
    expect(await field.inputValue()).toBe(text)
    expect(await field.evaluate(el => getComputedStyle(el).writingMode)).toBe('vertical-rl')
    await field.fill('今天' + text)
    await field.press('Enter')
    await expect.poll(() => title.evaluate(el => el.clientWidth)).toBeGreaterThan(before)
    await click('#title', true)
    await layout.click()
    await page.getByLabel('文字方向').selectOption('horizontal-tb')
    await page.getByLabel('垂直对齐').selectOption('end')
    await page.getByLabel('段落行距').selectOption('1')
    await page.getByLabel('着重号').selectOption('none')
    await apply.click()
    await expect.poll(() => title.evaluate(el => getComputedStyle(el).writingMode)).toBe('horizontal-tb')
    const inset = await title.evaluate(el => {
      const r = document.createRange()
      r.selectNodeContents(el)
      return r.getBoundingClientRect().top - el.getBoundingClientRect().top
    })
    expect(inset).toBeGreaterThan(10)
    expect(await title.textContent()).toBe('今天' + text)
    expect(await page.locator('#error').textContent()).toBe('')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('标出可见文字并在选中时换实线，拖动、旋转实时预览且取消不写入原件', async () => {
  const html = `<!doctype html><style>body{margin:0}section{position:absolute;left:210px;top:230px;
    transform:scale(.75);transform-origin:top left}button{width:240px;height:100px;transition:all .5s}
    #button{translate:10px!important}</style>
    <section><button id="button">Move me</button></section>
    <div style="opacity:0">不可见</div><p hidden>隐藏</p><div style="position:absolute;top:810px">屏外</div>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const button = page.frameLocator('iframe').locator('#button')
    const marks = page.locator('.glx-locators path')
    const area = () => marks.evaluate(node => (node as SVGPathElement).getBBox().width)
    const position = () => button.evaluate(el => el.getBoundingClientRect().x)
    const x = await position()
    const width = await button.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el.firstChild!)
      return range.getBoundingClientRect().width
    })
    await expect.poll(area).toBeCloseTo(width, 1)
    await page.evaluate(() => document.body.classList.add('visual-region-capturing'))
    expect(await marks.isVisible()).toBe(false)
    await page.evaluate(() => document.body.classList.remove('visual-region-capturing'))
    await expect.poll(area).toBeCloseTo(width, 1)
    await click('#button', false, true)
    const hover = page.locator('.glx-inline-hover')
    expect(await hover.evaluate(el => parseFloat(getComputedStyle(el).width))).toBeCloseTo(width, 1)
    const frame = (await page.locator('iframe').boundingBox())!
    const center = await button.evaluate(el => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.mouse.down()
    await page.mouse.move(frame.x + (center.x + 60) * frame.width / 900, frame.y + center.y * frame.height / 580)
    await expect.poll(position).toBeCloseTo(x + 60, 0)
    expect(await button.getAttribute('style')).toBeNull()
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(position).toBeCloseTo(x, 1)
    expect(await saved()).toEqual([])
    await click('#button')
    await expect.poll(area).toBe(0)
    const selected = page.locator('.glx-inline-outline[data-selected=true]')
    expect(await selected.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid')
    const handle = page.getByRole('button', { name: '旋转所选元素' })
    await handle.hover()
    await page.mouse.down()
    const r = (await handle.boundingBox())!
    await page.mouse.move(r.x + r.width / 2, r.y + 70)
    await expect.poll(() => button.evaluate(el => getComputedStyle(el).rotate)).not.toBe('none')
    expect(await button.getAttribute('style')).toBeNull()
    await page.mouse.up()
    await expect.poll(async () => (await saved()).length).toBe(1)
    expect((await saved())[0]).toContain('rotate:')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('在程序当前记录上原位改字、重绘和拖动仍保留输入，修改同条格式后离线原件可读', async () => {
  const html = '<!doctype html><head></head><body style="margin:120px;font-size:24px"><input><main></main>' +
    '<script>function paint(){document.querySelector("main").innerHTML = ' +
    '"<p class=caption>Original caption</p>"}paint()</script></body>'
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe'), caption = frame.locator('.caption')
    await caption.evaluate(el => { el.ownerDocument.querySelector('input')!.value = '临时输入' })
    await click('.caption', true)
    const field = page.getByLabel('原位编辑文字')
    await field.fill('本页说明')
    await field.press('Enter')
    await expect.poll(() => caption.innerText()).toBe('本页说明')
    expect(await frame.locator('input').inputValue()).toBe('临时输入')
    await caption.evaluate(el => (el.ownerDocument.defaultView as unknown as {paint():void}).paint())
    await expect.poll(() => caption.innerText()).toBe('本页说明')
    const surface = (await page.locator('iframe').boundingBox())!
    const center = await caption.evaluate(el => {
      const r = el.getBoundingClientRect()
      return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight }
    })
    await click('.caption', false, true)
    await page.mouse.down()
    await page.mouse.move(surface.x + center.x * surface.width + 24, surface.y + center.y * surface.height + 12, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => [(await saved()).length, await page.locator('#error').innerText(), errors]).toEqual([2, '', []])
    await expect.poll(() => caption.evaluate(el => getComputedStyle(el).translate)).not.toBe('none')
    expect(await frame.locator('input').inputValue()).toBe('临时输入')
    await click('.caption', true)
    await field.fill('本页说明更新')
    await field.press('Control+a')
    await field.press('Control+b')
    await field.press('Enter')
    await expect.poll(async () => (await saved()).length).toBe(3)
    const last = (await saved()).at(-1)!
    expect(last).toContain('font-weight:700')
    expect(last).toContain('本页说明更新')
    await expect.poll(() => caption.innerText()).toBe('本页说明更新')
    await expect.poll(() => caption.evaluate(el => getComputedStyle(el).fontWeight)).toBe('700')
    expect(await frame.locator('input').inputValue()).toBe('临时输入')
    expect(last).not.toContain('gl-live-reader')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('在内页连续改模板和记录，保留输入与缩短后的选区，不重复运行翻页操作', async () => {
  const html = `<!doctype html><body style="margin:90px;font-size:24px"><input><output></output><main></main><script>
    const rows=[{id:"r1",label:"Amber Hill",picture:"Amber Hill"},{id:"r2",label:"Blue Bay",picture:"Blue Bay"}]
    const views=[]
    views[0]=()=>"<p>首页</p>"
    views[1]=()=>\`<div class="notes">请看表格</div><table class="trips"><thead><tr><th>目的地</th></tr></thead><tbody>
      \${rows.map(r=>\`<tr><td>\${r.label}</td></tr>\`).join("")}</tbody></table>\`
    let visits=0
    function visit(index){document.querySelector("main").innerHTML=views[index]();document.querySelector("output").value=String(++visits)}
    visit(0)
    </script></body>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe')
    await frame.locator('input').evaluate(el => { (el as HTMLInputElement).value = '临时答案'; Reflect.get(window,'visit')(1) })
    const area = page.getByLabel('原位编辑文字')
    const targets = [['.notes','说明'],['th','站点'],['tbody tr:first-child td','A']]
    for (const [selector, value] of targets) {
      // Select the right half of the long cell, away from the handle at
      // the preceding row's bottom center. The new word no longer covers it.
      await click(selector,true,false,selector.endsWith('td') ? 0.8 : 0.5)
      await expect.poll(() => area.count(), { message: selector }).toBe(1)
      await area.fill(value)
      await area.press('Enter')
      await expect.poll(() => frame.locator(selector).innerText()).toBe(value)
      await page.locator('.glx-inline-outline[data-selected=true]').waitFor()
      await page.getByRole('button',{name:'旋转所选元素'}).waitFor()
    }
    expect(await frame.locator('input').inputValue()).toBe('临时答案')
    expect(await frame.locator('output').innerText()).toBe('2')
    expect(await saved()).toHaveLength(3)
    expect((await saved()).at(-1)).toContain('picture:"Amber Hill"')
    await frame.locator('input').evaluate(() => Reflect.get(window,'visit')(1))
    await expect.poll(() => frame.locator('td').allTextContents()).toEqual(['A','Blue Bay'])
    expect(errors).toEqual([])
  } finally { await browser.close() }
},20000)

it('原位修改记录中的数字后重新运行原件计算并选回原字段', async () => {
  const html = `<!doctype html><body style="margin:90px;font-size:24px"><main></main><output></output><script>
    const entries = [{ id:'x', count:12 }, { id:'y', count:3 }]
    document.querySelector('main').innerHTML=entries.map(x=>\`<span data-id="\${x.id}">\${x.count}</span>\`).join(' ')
    function compute(){ document.querySelector('output').value=String(entries.reduce((sum,x)=>sum+x.count,0)) }
    compute()
    </script></body>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe')
    const count = frame.locator('span[data-id=x]')
    expect(await frame.locator('output').innerText()).toBe('15')
    const began = await count.evaluate(() => performance.timeOrigin)
    await click('span[data-id=x]',true)
    const area = page.getByLabel('原位编辑文字')
    await area.fill('32')
    await area.press('Enter')
    await expect.poll(async () => (await saved()).length).toBe(1)
    await expect.poll(() => frame.locator('output').innerText()).toBe('35')
    expect(await count.evaluate(() => performance.timeOrigin)).not.toBe(began)
    expect(await frame.locator('span').allTextContents()).toEqual(['32','3'])
    await page.locator('.glx-inline-outline[data-selected=true]').waitFor()
    await count.evaluate(() => Reflect.get(window,'compute')())
    expect(await frame.locator('output').innerText()).toBe('35')
    expect(errors).toEqual([])
  } finally { await browser.close() }
},20000)

it('计算结果允许直接选中但不会冒充可写文字，原作者仍能更新数值', async () => {
  const html = '<!doctype html><body style="margin:110px;font-size:24px"><output></output>' +
    '<script>window.refresh=n=>document.querySelector("output").textContent=String(n+1).padStart(2,"0");refresh(0)</script>'
  const { page, browser, click, saved } = await inlineHost(html)
  try {
    await click('output')
    await page.locator('.glx-inline-outline[data-selected=true]').waitFor()
    expect(await page.getByRole('button', { name: '编辑文字', exact: true }).count()).toBe(0)
    const counter = page.frameLocator('iframe').locator('output')
    await counter.evaluate(el => (el.ownerDocument.defaultView as unknown as {refresh(n:number):void}).refresh(6))
    expect(await counter.innerText()).toBe('07')
    expect(await saved()).toHaveLength(0)
  } finally { await browser.close() }
}, 20_000)

it('绝对定位的换页画布以视口裁切定位框，正文零高度仍能选中新页文字', async () => {
  const html = `<!doctype html><body style="margin:0;overflow:hidden">
    <main style="position:absolute;inset:0;width:900px;height:580px;transform-origin:0 0;font-size:22px">首屏</main>
    <script>const view=document.querySelector('main')
      view.dataset.initial=String(innerWidth>0 && innerHeight>0)
      function fit(){view.style.transform='scale('+Math.min(innerWidth/900,innerHeight/580)+')'}
      addEventListener('resize', fit)
      fit()
    </script>`
  const { page, browser, click, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    const main = frame.contentFrame().locator('main')
    expect(await main.getAttribute('data-initial')).toBe('true')
    await expect.poll(() => main.evaluate(el => el.getBoundingClientRect().width)).toBe(900)
    const marks = page.locator('.glx-locators path')
    const width = () => marks.evaluate(el => (el as SVGPathElement).getBBox().width)
    await expect.poll(width).toBeGreaterThan(10)
    await main.evaluate(el => { el.innerHTML = '<p style="margin:100px">第二幕的文字</p>' })
    await expect.poll(() => marks.evaluate(el => (el as SVGPathElement).getBBox().x)).toBeCloseTo(100, 1)
    await click('main p', false, false, .05)
    await expect.poll(() => page.locator('.glx-inline-outline[data-selected=true]').count()).toBe(1)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('display:contents 下的可见文字有定位框，可原位改字且不展示不可用的旋转手柄', async () => {
  const html = '<!doctype html><body style="margin:150px;font-size:24px"><div><span style="display:contents">一段文字</span></div>'
  const { page, browser, saved, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    const r = await frame.contentFrame().locator('span').evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const { x, y, width, height } = range.getBoundingClientRect()
      return { x, y, width, height }
    })
    const marks = page.locator('.glx-locators path')
    await expect.poll(() => marks.evaluate(el => (el as SVGPathElement).getBBox().width)).toBeCloseTo(r.width, 1)
    const b = (await frame.boundingBox())!
    const x = b.x + (r.x + r.width / 2) * b.width / 900, y = b.y + (r.y + r.height / 2) * b.height / 580
    await page.mouse.click(x, y)
    const selection = page.locator('.glx-inline-outline[data-selected=true]')
    expect(await selection.evaluate(el => parseFloat(getComputedStyle(el).width))).toBeCloseTo(r.width, 1)
    expect(await page.getByRole('button', { name: '旋转所选元素' }).count()).toBe(0)
    await page.mouse.dblclick(x, y)
    const field = page.getByLabel('原位编辑文字')
    await field.fill('另一段文字')
    await field.press('Enter')
    await expect.poll(saved).toEqual([html.replace('一段文字', '另一段文字')])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15_000)

it('网页空白拖框不会吸附邻近文字，框选和 Ctrl 加选都能整组移动热区并只提交一次', async () => {
  const html = `<!doctype html><style>body{margin:0;height:100vh}button,.cover{position:absolute;top:460px;width:80px;height:44px}
    #hint{left:360px} #off{left:450px} #restart{left:540px} #behind,.cover{left:630px}
    .cover{background:white;pointer-events:none} #ghost{left:720px;opacity:0;pointer-events:none}</style>
    <button id="hint"><span>提示</span></button><button id="off" disabled>退回</button>
    <button id="restart"><span>重来</span></button><button id="behind">遮挡</button><div class="cover"></div>
    <button id="ghost">隐藏</button>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    await frame.contentFrame().locator('#hint').waitFor()
    const b = (await frame.boundingBox())!
    const point = (x: number, y: number) => page.mouse.move(b.x + x * b.width / 900, b.y + y * b.height / 580)
    const drag = async (x: number, y: number, u: number, v: number) => {
      await point(x, y)
      await page.mouse.down()
      await point(u, v)
      await page.mouse.up()
    }
    const selected = page.locator('.glx-inline-outline[data-selected=true]')
    const positions = () => frame.contentFrame().locator('button').evaluateAll(nodes =>
      nodes.map(node => Math.round(node.getBoundingClientRect().top)))
    await drag(860, 530, 350, 450)
    await expect.poll(() => selected.count()).toBe(2)
    expect(await saved()).toHaveLength(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => selected.count()).toBe(0)
    await click('#hint')
    await expect.poll(() => selected.count()).toBe(1)
    await page.keyboard.down('Control')
    await click('#restart')
    await page.keyboard.up('Control')
    await expect.poll(() => selected.count()).toBe(2)
    await drag(400, 482, 400, 450)
    await expect.poll(async () => [await positions(), await page.locator('#error').textContent(), errors])
      .toEqual([[428, 460, 428, 460, 460], '', []])
    expect(await saved()).toHaveLength(1)
    expect((await saved())[0]).toContain('<span>提示</span>')
    await drag(860, 530, 350, 410)
    await expect.poll(() => selected.count()).toBe(2)
    await drag(580, 450, 580, 430)
    await expect.poll(positions).toEqual([408, 460, 408, 460, 460])
    expect(await saved()).toHaveLength(2)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)

it('同一按钮里可单框两个字段引用到 AI，拖动时点击区只移动一次', async () => {
  const html = `<!doctype html><style>body{margin:0;height:100vh}
    button{position:absolute;left:180px;top:120px;width:480px;height:160px}
    span{position:absolute;top:30px;font-size:22px}</style>
    <button><span style="left:35px">北岸</span><span style="left:138px">南岸</span><span style="left:310px">未选</span></button>`
  const { page, browser, saved, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    const pin = frame.contentFrame().locator('button')
    await pin.waitFor()
    const b = (await frame.boundingBox())!
    const point = (x: number, y: number) => page.mouse.move(b.x + x*b.width/900, b.y + y*b.height/580)
    await point(152, 100)
    await page.mouse.down()
    await point(400, 210)
    await page.mouse.up()
    await expect.poll(() => page.locator('.glx-inline-outline[data-selected=true]').count()).toBe(2)
    await page.getByRole('button', { name:'引用到 AI' }).click()
    const reference = await page.evaluate(() => Reflect.get(window,'reference'))
    expect(reference).toMatch(/2 项.*北岸.*南岸/)
    expect(reference).not.toContain('未选')
    expect(await saved()).toHaveLength(0)
    await point(238, 165)
    await page.mouse.down()
    await point(270, 165)
    await page.mouse.up()
    await expect.poll(() => pin.evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(212)
    expect(await saved()).toHaveLength(1)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('透明 PNG 的孔内可直接改底下文字，实色边与链接内的同图保留前景，框选只收可见项', async () => {
  // An opaque 8x8 blue PNG, with the central 4x4 pixels cleared.
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAPElEQVR4AayPwQkAMAgDW2fqCB2qI3QoR3AnfUXEh34UghAuhND9opVoNecAv7OjkHMARv6DQF6CqrbCAAAA//840CY7AAAABklEQVQDAAp2JMma8wRaAAAAAElFTkSuQmCC'
  const html = `<!doctype html><style>body{margin:0;height:100vh}img,button{position:absolute}
    img{width:240px;height:240px;left:200px;top:150px} a img{left:560px}
    button{left:280px;top:250px;width:78px;height:38px}</style>
    <button id="exposed">港湾</button><button style="left:220px;top:160px">暗礁</button>
    <img alt="图框" data-guoling-source-image="0" src="${png}">
    <button style="left:640px">未选</button>
    <a href="#detail"><img alt="链接" data-guoling-source-image="1" src="${png}"></a>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    await frame.contentFrame().locator('img').evaluateAll(images => Promise.all(images.map(el => (el as HTMLImageElement).decode())).then(() => true))
    const b = (await frame.boundingBox())!
    const point = (x: number, y: number) => page.mouse.move(b.x + x*b.width/900, b.y + y*b.height/580)
    await point(470, 420)
    await page.mouse.down()
    await point(170, 130)
    await page.mouse.up()
    await expect.poll(() => page.locator('.glx-inline-outline[data-selected=true]').count()).toBe(2)
    await page.keyboard.press('Escape')
    await click('#exposed', true)
    const input = page.getByLabel('原位编辑文字')
    expect(await input.inputValue()).toBe('港湾')
    await input.fill('渔港')
    await input.press('Enter')
    await expect.poll(async () => (await saved())[0]).toBe(html.replace('港湾','渔港'))
    await page.locator('iframe[data-edit-revision="1"]:not([data-syncing])').waitFor()
    await point(220, 270)
    await page.mouse.down()
    await page.mouse.up()
    const replace = page.getByRole('button', { name:'替换图片' })
    await replace.waitFor()
    await page.keyboard.press('Escape')
    await click('a img')
    await replace.click()
    await expect.poll(async () => (await saved())[1]).toContain('alt="链接" data-guoling-source-image="1" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE')
    expect((await saved())[1]).toContain('alt="图框" data-guoling-source-image="0" src="'+png+'"')
    expect(await page.locator('#error').textContent()).toBe('')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('组中第二枚按钮有独立定位热区时说明对象，第一枚也不落稿', async () => {
  const html = `<!doctype html><style>body{margin:0;height:100vh}button{position:absolute;top:200px;width:80px;height:44px}
    #hint{left:300px} #restart{left:500px}</style>
    <button id="hint">提示</button><button id="restart">重来</button>
    <div data-hit-for="restart" style="position:absolute;left:700px;top:200px;width:50px;height:44px"></div>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.locator('iframe')
    const selected = page.locator('.glx-inline-outline[data-selected=true]')
    await click('#hint')
    await expect.poll(() => selected.count()).toBe(1)
    await page.keyboard.down('Control')
    await click('#restart')
    await page.keyboard.up('Control')
    await expect.poll(() => selected.count()).toBe(2)
    const b = (await frame.boundingBox())!
    await page.mouse.move(b.x + 340 * b.width / 900, b.y + 222 * b.height / 580)
    await page.mouse.down()
    await page.mouse.move(b.x + 340 * b.width / 900, b.y + 190 * b.height / 580)
    await page.mouse.up()
    await expect.poll(() => page.locator('#error').textContent()).toMatch(/未移动整组.*#restart.*热区/)
    expect(await saved()).toEqual([])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)

it('在图文按钮上拖裁切插画和图片只移动各自的画面，文字仍可带动按钮，重开保留', async () => {
  const url = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2260%22%3E%3Crect width=%22120%22 height=%2260%22 fill=%22teal%22/%3E%3C/svg%3E'
  const html = `<!doctype html><style>
    button{display:flex;gap:24px;align-items:center;margin:20px;padding:20px}
    .clip{position:relative;width:60px;height:60px;overflow:hidden;border-radius:50%}
    .paint{position:absolute;width:200%;height:100%;left:-100%;background:url('${url}');pointer-events:none}
    </style><main></main><script>
    document.querySelector('main').innerHTML = ['a','b'].map(id=>'<button data-key="'+id+'"><div class="clip"><div class="paint" aria-hidden="true"></div></div><span>详情</span></button>').join('')
    </script><button id="start"><img alt="" width="60" height="30" src="${url}"><span>开始</span></button>`
  const {page,browser,click,saved,errors} = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe')
    const left = (selector:string) => frame.locator(selector).evaluate(el=>el.getBoundingClientRect().x)
    const art = '[data-key=b] .clip', label = '[data-key=b] span'
    const first = await left('[data-key=a] .clip'), original = await left(art), name = await left(label)
    const top = await frame.locator(art).evaluate(el=>el.getBoundingClientRect().y)
    await expect.poll(() => page.locator('.glx-locators path').evaluate((path, [x,y]) =>
      (path as SVGPathElement).isPointInStroke(new DOMPoint(x,y+30)), [original,top])).toBe(true)
    const drag = async (selector:string, n:number) => {
      await click(selector,false,true)
      const rect = (await page.locator('iframe').boundingBox())!
      const center = await frame.locator(selector).evaluate(el => {
        const r = el.getBoundingClientRect()
        return [(r.x+r.width/2)/innerWidth, (r.y+r.height/2)/innerHeight]
      })
      await page.mouse.down()
      await page.mouse.move(rect.x + rect.width*(center[0]+24/900), rect.y+rect.height*center[1])
      await page.mouse.up()
      await expect.poll(async () => (await saved()).length).toBe(n)
    }
    await click(art)
    const bar = page.getByRole('toolbar',{name:'网页对象工具'})
    await bar.getByText('背景图片').waitFor()
    expect(await page.locator('.glx-inline-outline[data-selected=true]').evaluate(el=>parseFloat(getComputedStyle(el).width))).toBe(60)
    await drag(art,1)
    await expect.poll(async () => await left(art) - original).toBeCloseTo(24,0)
    expect(await left(label)).toBe(name)
    expect(await left('[data-key=a] .clip')).toBe(first)
    const photo = await left('#start img'), caption = await left('#start span')
    await drag('#start img',2)
    await expect.poll(async () => await left('#start img') - photo).toBeCloseTo(24,0)
    expect(await left('#start span')).toBe(caption)
    await drag(label,3)
    await expect.poll(async () => await left(label) - name).toBeCloseTo(24,0)
    const cold = await browser.newPage({viewport:{width:900,height:580}})
    await cold.setContent((await saved())[2])
    const positions = await cold.locator('.clip,#start img').evaluateAll(list => list.map(el=>el.getBoundingClientRect().x))
    expect(positions[0]).toBe(first)
    expect(positions[1]-original).toBeCloseTo(48,0)
    expect(positions[2]-photo).toBeCloseTo(24,0)
    expect(errors).toEqual([])
  } finally {await browser.close()}
}, 25000)

it('选中 SVG 图形后可以选回图组，拖动保持组外图形原位', async () => {
  const html = `<!doctype html><svg width="480" height="260" viewBox="0 0 240 130">
    <g id="pair"><circle cx="35" cy="70" r="24"/><rect x="80" y="45" width="50" height="50"/></g>
    <rect id="other" x="170" y="45" width="50" height="50"/></svg>`
  const {page,browser,click,saved,errors} = await inlineHost(html)
  try {
    const positions = () => page.frameLocator('iframe').locator('circle,rect').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().x))
    await click('circle')
    const before = await positions()
    await page.getByText('SVG 图形',{exact:true}).waitFor()
    await page.getByRole('button',{name:'选择重叠对象'}).click()
    await page.getByRole('button',{name:/图组/}).click()
    await page.locator('.selection-quick-bar__label').filter({hasText:'图组'}).waitFor()
    await click('circle',false,true)
    const r = (await page.locator('iframe').boundingBox())!
    await page.mouse.down()
    const point = await page.frameLocator('iframe').locator('circle').evaluate(el=>{
      const b=el.getBoundingClientRect()
      return [(b.x+b.width/2+24)/innerWidth,(b.y+b.height/2)/innerHeight]
    })
    await page.mouse.move(r.x+r.width*point[0],r.y+r.height*point[1])
    await page.mouse.up()
    await expect.poll(async () => (await saved()).length).toBe(1)
    await expect.poll(async () => (await positions()).map((x,i)=>Math.round(x-before[i]))).toEqual([24,24,0])
    expect(errors).toEqual([])
  } finally {await browser.close()}
}, 25000)

it('图钉外的穿透标签按可见文字双击，遮挡处只改前景，拖动仍移动整个按钮', async () => {
  const html = `<!doctype html><style>
    body{margin:0}.hotspot{position:absolute;left:50%;top:30%;transform:translate(-50%,-50%);width:48px;height:48px;transition:.2s}
    .tip{position:absolute;top:calc(100% + 8px);left:50%;transform:translateX(-50%);white-space:nowrap;
      font:18px sans-serif;pointer-events:none;padding:6px;background:white}
    #cover{position:absolute;inset:0;background:white}
    </style><img width="850" height="500" alt="海面" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">
    <button class="hotspot" data-key="moon" aria-label="观察月亮"><span aria-hidden="true">1</span><span class="tip">橙月</span></button>
    <button class="hotspot" style="left:70%"><span class="tip">遮住<span id="cover" style="pointer-events:auto">前景</span></span></button>`
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe')
    const tip = frame.locator('[data-key=moon] .tip')
    const edge = await tip.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el.firstChild!)
      const { x, y } = range.getBoundingClientRect()
      return { x, y }
    })
    await expect.poll(() => page.locator('.glx-locators path').evaluate((path, { x, y }) =>
      Array.from({ length: 12 }, (_, i) => i).some(i => (path as SVGPathElement).isPointInStroke(new DOMPoint(x + i, y))), edge)).toBe(true)
    const field = page.getByLabel('原位编辑文字')
    await click('[data-key=moon] .tip', true)
    expect(await field.inputValue()).toBe('橙月')
    await field.fill('秋月')
    await field.press('Enter')
    await expect.poll(async () => (await saved())[0]).toBe(html.replace('橙月', '秋月'))
    await expect.poll(() => tip.textContent()).toBe('秋月')
    expect(await tip.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none')
    await click('#cover', true)
    expect(await field.inputValue()).toBe('前景')
    await field.press('Escape')
    const pin = frame.locator('[data-key=moon]')
    await pin.evaluate(el => {
      el.style.opacity = '.5'
      const effect = el.getAnimations()[0]
      effect.pause()
      effect.currentTime = 50
    })
    const bounds = (await page.locator('iframe').boundingBox())!
    const left = () => pin.evaluate(el => el.getBoundingClientRect().left)
    const before = await left()
    const x = bounds.x + bounds.width * .5, y = bounds.y + bounds.height * .3
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 50 * bounds.width / 900, y)
    await page.mouse.up()
    await expect.poll(async () => (await left()) - before).toBeCloseTo(50, 0)
    expect(await pin.evaluate(el => el.getAnimations().map(a => [a.playState, a.currentTime]))).toEqual([['paused', 50]])
    expect((await saved())[1]).toContain('<span aria-hidden="true">1</span><span class="tip">秋月</span>')
    expect(await page.locator('#error').textContent()).toBe('')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15000)

it('双击已联动的读数定位原格，等值普通文本仍可直接编辑', async () => {
  const html = '<!doctype html><body style="font:28px sans-serif;margin:80px">' +
    '<output id="actual">246</output><hr><span id="unrelated">246</span>'
  const to = { path: 'chapter.html', field: 'actual' }
  const { page, browser, click, saved, errors } = await inlineHost(html,
    [{ id: 'item', from: { path: 'data.xlsx', sheet: '报名', field: 'C1' }, to }])
  try {
    await click('#actual', true)
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'selectedReading'))).toMatchObject({
      targetPath: to.path, targetField: 'actual',
    })
    expect(await page.getByLabel('原位编辑文字').count()).toBe(0)
    await click('#unrelated', true)
    const field = page.getByLabel('原位编辑文字')
    await field.fill('347')
    await field.press('Enter')
    await expect.poll(async () => (await saved())[0]).toContain('<output id="actual">246</output><hr><span id="unrelated">347</span>')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 15000)

it('内嵌 SVG 同名文字选词改颜色、字号、粗细，保留原坐标且能二次编辑', async () => {
  const html = '<!doctype html><svg width="760" height="400" viewBox="0 0 760 400">' +
    '<g transform="translate(30 40)" fill="#234567" font-size="24" text-anchor="middle">' +
    '<text x="310" y="80">六月经营报告</text><text x="310" y="180">六月经营报告</text></g></svg>'
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const frame = page.frameLocator('iframe'), label = 'text:nth-of-type(2)'
    const group = frame.locator('svg g')
    await group.evaluate(el => el.setAttribute('data-live', 'yes'))
    await click(label, true)
    const field = page.getByLabel('原位编辑文字')
    expect(await field.inputValue()).toBe('六月经营报告')
    await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 4))
    const bar = page.getByRole('toolbar', { name: '原位文字格式' })
    await bar.getByRole('button', { name: '加粗' }).click()
    await bar.getByLabel('字号', { exact: true }).fill('32')
    await bar.getByRole('button', { name: '文字颜色' }).click()
    const red = page.getByRole('radio', { name: '红色', exact: true })
    const color = await red.evaluate(el => getComputedStyle(el).backgroundColor)
    await red.click()
    await bar.getByRole('button', { name: '完成文字编辑' }).click()
    const word = frame.locator(label + ' tspan')
    await word.waitFor()
    expect(await word.evaluate(el => {
      const css = getComputedStyle(el)
      return [el.namespaceURI, el.textContent, css.fill, css.fontSize, css.fontWeight]
    })).toEqual(['http://www.w3.org/2000/svg', '经营', color, '32px', '700'])
    expect(await group.getAttribute('data-live')).toBe('yes')
    await click(label + ' tspan', true)
    expect(await field.inputValue()).toBe('经营')
    await field.fill('支出')
    await field.press('Enter')
    await expect.poll(() => word.textContent()).toBe('支出')
    const changes = await saved()
    expect(changes).toHaveLength(2)
    const reopened = await browser.newPage()
    await reopened.setContent(changes[1])
    expect(await reopened.locator('svg g').getAttribute('transform')).toBe('translate(30 40)')
    expect(await reopened.locator('svg text').evaluateAll(labels => labels.map(el =>
      [el.textContent, el.getAttribute('x'), el.getAttribute('y'), getComputedStyle(el).textAnchor, el.childElementCount])))
      .toEqual([['六月经营报告','310','80','middle',0], ['六月支出报告','310','180','middle',1]])
    expect(await reopened.locator('tspan').evaluate(el => getComputedStyle(el).fill)).toBe(color)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20_000)

it('原位选词组合格式后一次提交，旁边的链接及混排不变，换图保留点击区与替代文字', async () => {
  const html = '<!doctype html><body style="font:24px sans-serif;margin:80px">' +
    '<p><em>原有斜体</em><span id="title">六月经营报告</span><a href="#keep">保留</a></p>' +
    '<a href="#detail"><img width="90" height="60" data-guoling-source-image="0" alt="销售趋势" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="></a>' +
    '<button id="start">查看渠道</button><div id="scroll" style="height:60px;overflow:auto"><p style="height:400px">长文</p></div>'
  const {page,browser,click,saved,errors}=await inlineHost(html)
  try {
    const start = page.frameLocator('iframe').locator('#start')
    await start.evaluate(el => { el.dataset.live = 'yes' })
    await click('#title', true)
    const field = page.getByLabel('原位编辑文字')
    await field.waitFor()
    await field.evaluate((el:HTMLTextAreaElement) => el.setSelectionRange(2, 4))
    const bar = page.getByRole('toolbar', {name:'原位文字格式'})
    await bar.getByRole('button',{name:'斜体'}).click()
    await bar.getByRole('button',{name:'加粗'}).click()
    await bar.getByLabel('字体',{exact:true}).selectOption('SimSun')
    await bar.getByLabel('字号',{exact:true}).fill('28')
    await bar.getByRole('button',{name:'完成文字编辑'}).click()
    await expect.poll(async () => (await saved()).length).toBe(1)
    const title = page.frameLocator('iframe').locator('#title')
    await title.locator('span').waitFor()
    expect(await title.textContent()).toBe('六月经营报告')
    expect(await title.locator('span').evaluate(el => [el.textContent, el.style.fontWeight,
      el.style.fontStyle, el.style.fontFamily, el.style.fontSize])).toEqual(['经营', '700', 'italic', 'SimSun', '28px'])
    expect((await saved())[0]).toContain('<em>原有斜体</em>')
    expect((await saved())[0]).toContain('<a href="#keep">保留</a>')
    await click('img')
    await page.getByRole('button',{name:'替换图片'}).click()
    await expect.poll(async () => (await saved()).length).toBe(2)
    expect((await saved())[1]).toContain('<a href="#detail"><img width="90" height="60" data-guoling-source-image="0" alt="销售趋势" src="data:image/png;base64,')
    await expect.poll(() => page.frameLocator('iframe').locator('img').evaluate((el: HTMLImageElement) =>
      el.currentSrc.startsWith('data:image/png') && el.naturalWidth)).toBe(1)
    await click('#start', false, true)
    await page.locator('.glx-inline-hover').waitFor()
    await click('#start')
    await page.getByRole('toolbar', { name: '网页对象工具' }).waitFor()
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(async () => (await saved()).length).toBe(3)
    expect((await saved())[2]).toMatch(/translate:\s*10px 0px/)
    await page.getByRole('toolbar', { name: '网页对象工具' }).waitFor()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await saved()).length).toBe(4)
    expect((await saved())[3]).toMatch(/translate:\s*11px 0px/)
    expect(await start.getAttribute('data-live')).toBe('yes')
    await click('#scroll', false, true)
    const surface = page.locator('.glx-surface-world')
    const before = await surface.getAttribute('style')
    await page.mouse.wheel(0, 650)
    await expect.poll(() => page.frameLocator('iframe').locator('#scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(250)
    expect(await surface.getAttribute('style')).toBe(before)
    await page.mouse.wheel(0, 25)
    await expect.poll(() => surface.getAttribute('style')).not.toBe(before)
    expect(await page.locator('#error').textContent()).toBe('')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)

it('长文单击后按段续写，跨段设置格式并拖排撤销，不重写相邻链接、批注和程序',async()=>{
  const keep='<a href="#more">链接</a><!--批注保留--><em>斜体</em>'
  const script='<script>window.count=0</script>'
  const {page,browser,click,saved,errors}=await inlineHost('<!doctype html><body style="font:22px/1.4 sans-serif;margin:80px">' +
    '<article><p>同名'+keep+'</p><p id="second">同名日期</p></article>'+script)
  try {
    await click('#second')
    const field=page.getByRole('textbox',{name:'画内正文'})
    await field.waitFor()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.insertText('第二')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('下一段')
    const rows=field.locator(':scope > div')
    await expect.poll(()=>rows.allTextContents()).toEqual(['同名链接斜体','第二日期','下一段'])
    await page.keyboard.press('Shift+ArrowUp')
    await page.keyboard.press('Control+b')
    expect(await field.locator('span[style*="font-weight"]').count()).toBe(2)
    await page.keyboard.press('Control+End')
    const handle=page.getByRole('button',{name:'选中整段或拖动排序'})
    const first=(await rows.first().boundingBox())!
    await handle.dragTo(rows.first(),{targetPosition:{x:10,y:first.height/4}})
    await expect.poll(()=>rows.first().textContent()).toBe('下一段')
    await page.getByRole('button',{name:'撤销正文编辑'}).click()
    await expect.poll(()=>rows.last().textContent()).toBe('下一段')
    await page.getByRole('button',{name:'完成正文编辑'}).click()
    await expect.poll(async()=>(await saved()).length).toBe(1)
    const next=(await saved())[0]
    expect(next).toContain('<p>同名'+keep+'</p>')
    expect(next).toContain('id="second"')
    expect(next).toContain('<span style="font-weight: 700">下一段</span>')
    expect(next).toContain(script)
    await page.frameLocator('iframe').locator('article p').nth(2).waitFor()
    await page.getByRole('button',{name:'回到正文'}).click()
    await field.waitFor()
    await page.keyboard.insertText('末尾')
    await expect.poll(()=>rows.last().textContent()).toBe('下一段末尾')
    await page.getByRole('button',{name:'取消正文编辑'}).click()
    expect((await saved()).length).toBe(1)
    expect(await page.locator('#error').textContent()).toBe('')
    expect(errors).toEqual([])
  } finally { await browser.close() }
},20000)

it('列表同名记录只改命中的字段，缺失的格式不改写共享模板', () => {
  const source = '<ul id="list"></ul><script>const items = [{id:"a", title:"同名", ink:"red"},' +
    '{id:"b", title:"同名", ink:"red"}];document.querySelector("#list").innerHTML = items.map(item =>' +
    '`<li data-id="${item.id}" style="color: ${item.ink};"><span>${item.title}</span></li>`).join("")</script>'
  const path = [{ name:'span', id:'', index:0, className:'' }]
  const hit = editorHit.parse({type:'glx.edit.hit',request:1,path,box:path,text:'同名',
    list:{host:'list',tag:'li',attribute:'id',key:'b',textIndex:0},display:'inline',translate:'none',
    inverse:[1,0,0,1],rect:{x:0,y:0,width:60,height:24}})
  const field = inlineField(source, hit)!
  const format = (style: { color?:string; bold?:boolean }) =>
    formatInlineSource(source, hit, field, '乙站', [{start:0,end:2,style}])
  expect(format({color:'blue'})).toContain('{id:"a", title:"同名", ink:"red"},{id:"b", title:"乙站", ink:"blue"}')
  expect(() => format({bold:true})).toThrow(/共享模板/)
})

it('整段剪贴带走内联原式和链接，切回段落对象仍能打开互动',async()=>{
  const raw='<span role="math" aria-label="分数">\\(x+1\\)</span><a href="#quiz">详情</a>'
  const {page,browser,click,saved,errors}=await inlineHost('<body style="margin:50px"><article>' +
    '<p id="first">公式'+raw+'</p><p>正文</p></article></body>')
  try {
    await click('#first')
    const field=page.getByRole('textbox',{name:'画内正文'})
    await field.locator('math').waitFor()
    await page.getByRole('button',{name:'选中整段或拖动排序'}).click()
    await page.keyboard.press('Control+x')
    const rows=field.locator(':scope > div')
    await expect.poll(()=>rows.count()).toBe(1)
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Control+v')
    await expect.poll(()=>rows.count()).toBe(2)
    await page.getByRole('button',{name:'选择段落对象'}).click()
    await page.getByRole('toolbar',{name:'网页对象工具'}).waitFor()
    expect((await saved())[0]).toContain('<article><p>正文</p><p id="first">公式'+raw+'</p>')
    expect(errors).toEqual([])
  } finally { await browser.close() }
},20000)

it.each(['HTML', 'SVG'])('程序 %s 原位选词开关及撤回格式，保留输入、重绘和原件样式', async kind => {
  const label = kind === 'SVG' ? '<svg width=540 height=90><text x=20 y=45 id=target>春日散步</text></svg>'
    : '<p id=target>春日散步</p>'
  const word = kind === 'SVG' ? 'tspan' : 'span'
  const source = `<!doctype html><style>#target{font:400 30px sans-serif}</style><input><main></main>
    <script>function paint(){document.querySelector("main").innerHTML=${JSON.stringify(label)}}paint()</script>`
  const { page, browser, click, saved, errors } = await inlineHost(source)
  try {
    const frame = page.frameLocator('iframe'), field = frame.locator('#target')
    await field.evaluate(() => { document.querySelector('input')!.value = '保留我' })
    await click('#target', true)
    const area = page.getByLabel('原位编辑文字')
    await area.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0,2))
    await area.press('Control+b')
    await page.getByRole('button',{name:'清除本次格式'}).click()
    await area.press('Control+i')
    await area.press('Control+u')
    await area.press('Enter')
    await expect.poll(async () => (await saved()).length).toBe(1)
    expect(await frame.locator('input').inputValue()).toBe('保留我')
    const selected = field.locator(word)
    await expect.poll(() => selected.allTextContents()).toEqual(['春日'])
    await field.evaluate(() => Reflect.get(window,'paint')())
    await expect.poll(() => selected.allTextContents()).toEqual(['春日'])
    const cold = await browser.newPage({ offline:true })
    await cold.setContent((await saved())[0]!)
    expect(await cold.locator('#target ' + word).evaluate(el => {
      const css = getComputedStyle(el)
      return [el.textContent, css.fontWeight, css.fontStyle, css.textDecorationLine]
    })).toEqual(['春日','400','italic','underline'])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)

it('长文越过文内图片后，重新进入正文保留阅读位置和段末光标', async () => {
  const picture = '<img alt="标志" width="24" height="24" src="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E">'
  const paragraphs = Array.from({length: 35}, (_,i) => '<p>文字' + i + (i === 7 ? picture : '') + '</p>').join('')
  const { page, browser, click, saved, errors } = await inlineHost('<!doctype html><article style="font:22px/1.5 sans-serif">' + paragraphs + '</article>')
  try {
    await click('article p:first-child')
    const field = page.getByRole('textbox',{name:'画内正文'})
    await field.waitFor()
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText('收尾')
    const read = () => page.locator('.glx-passage').evaluate(el => el.scrollTop)
    await expect.poll(read).toBeGreaterThan(500)
    // Returning also scrolls the underlying iframe to the active paragraph.
    // Its top margin may leave the viewport. Check the reader's actual line.
    const caretLine = () => field.locator(':scope > div').last().evaluate(el => el.getBoundingClientRect().top)
    const top = await caretLine()
    await page.getByRole('button',{name:'完成正文编辑'}).click()
    await expect.poll(async () => (await saved()).length).toBe(1)
    expect((await saved())[0]).toContain(picture)
    await page.frameLocator('iframe').getByText('文字34收尾').waitFor()
    await page.getByRole('button',{name:'回到正文'}).click()
    await field.waitFor()
    expect(Math.abs(await caretLine() - top)).toBeLessThan(2)
    await page.keyboard.insertText('。')
    expect(await field.locator(':scope > div').last().textContent()).toBe('文字34收尾。')
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)

it.each(['原生','脚本生成'])('%s独立文字框换行续写后热更新及原件保留断行', async kind => {
  const source = '<!doctype html>' + (kind === '原生' ? '<p>短行</p>' :
    '<main></main><script>document.querySelector("main").innerHTML="<p class=label>短行</p>"</script>')
  const { page, browser, click, saved, errors } = await inlineHost(source)
  try {
    await click('p', true)
    await page.getByLabel('原位编辑文字').press('Control+End')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.insertText('次行')
    await page.keyboard.press('Enter')
    await expect.poll(() => page.frameLocator('iframe').locator('p').innerText()).toBe('短行\n次行')
    expect((await saved())[0]).toMatch(/white-space:\s*pre-line/)
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)

it('含 BOM 和 head 的导入原件双击标题只回写选中文字', async () => {
  const source = '\uFEFF<!doctype html><head><meta charset="utf-8"><title>原题</title></head>' +
    '<body style="margin:60px"><header><h1>原题</h1></header></body>'
  const { page, browser, click, saved, errors } = await inlineHost(source)
  try {
    await click('h1', true)
    await page.getByLabel('原位编辑文字').press('Control+a')
    await page.keyboard.insertText('新标题')
    await page.keyboard.press('Enter')
    await expect.poll(saved).toEqual([source.replace('<h1>原题', '<h1>新标题')])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)

it('独立文字框按内框缩字，保留在输入中的新文字并断网重开', async () => {
  const text = '一个小小的电影院'
  const html = '<!doctype html><style>p{font:32px/39px sans-serif;padding:8px;width:154px;height:54px;overflow:hidden}</style><p>' + text + '</p>'
  const { page, browser, click, saved, errors } = await inlineHost(html)
  try {
    const title = page.frameLocator('iframe').locator('p')
    expect(await title.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await click('p', true)
    const next = text + '，今天将放映什么？'
    await page.getByLabel('原位编辑文字').fill(next)
    await page.getByRole('button', { name: '文字框排版' }).click()
    await page.getByLabel('段落溢出').selectOption('shrink')
    await page.getByRole('button', { name: '应用到文字框' }).click()
    await expect.poll(async () => (await saved()).length).toBe(1)
    const cold = await browser.newPage({ offline: true })
    await cold.setContent((await saved())[0]!)
    expect(await cold.locator('p').evaluate(el => [el.textContent, el.scrollHeight <= el.clientHeight,
      el.scrollWidth <= el.clientWidth, parseFloat(getComputedStyle(el).fontSize) < 32])).toEqual([next,true,true,true])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 20000)
