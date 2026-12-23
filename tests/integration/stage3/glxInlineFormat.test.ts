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
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content:file.text })
      else await page.addScriptTag({ content:file.text })
    }
    const click = async (selector: string, twice = false, hoverOnly = false) => {
      const item = page.frameLocator('iframe').locator(selector)
      await item.waitFor()
      const bounds = (await page.locator('iframe').boundingBox())!
      const p = await item.evaluate(el => {
        const r = el.getBoundingClientRect()
        return { x:(r.x+r.width/2)/innerWidth, y:(r.y+r.height/2)/innerHeight }
      })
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

it('网页空白拖框不会吸附邻近文字，框选和 Ctrl 加选都能整组移动热区并只提交一次', async () => {
  const html = `<!doctype html><style>body{margin:0;height:100vh}button,.cover{position:absolute;top:460px;width:80px;height:44px}
    #hint{left:360px} #off{left:450px} #restart{left:540px} #behind,.cover{left:630px}
    .cover{background:white} #ghost{left:720px;opacity:0;pointer-events:none}</style>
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
