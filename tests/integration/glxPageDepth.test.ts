// @vitest-environment node
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { blocksForPage } from '../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../src/core/v2/projectEdit'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { compiledNativePage } from '../../src/main/workbench/htmlImport/compiledNativePage'
import { searchSource } from '../../src/renderer/glx/glxSearchSource'
import { inlineField } from '../../src/renderer/glx/glxInlineTarget'
import { editorHit } from '../../src/renderer/glx/glxSourceEditing'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { launchTestChromium } from '../helpers/launchTestChromium'

let browser: Browser
let bundle: Awaited<ReturnType<typeof build>>
beforeAll(async () => {
  bundle = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import { useState } from 'react'
    import { GlxInspector } from './src/renderer/glx/GlxInspector'
    import { GlxPageRail } from './src/renderer/glx/GlxPageRail'
    import { GlxSourceEditor } from './src/renderer/glx/GlxSourceEditor'
    const root = createRoot(document.querySelector('main'))
    const error = text => { throw new Error(text) }
    window.show = ({project,revision},opts) => {
      const {pageId, selectedPages, selected, path, range} = opts
      const onEdit = async operations => window.show(await window.edit(operations),opts)
      const onState = id => window.seen.push(id)
      const shared = {project,pageId,onState,onEdit,onError:error}
      window.seen ??= []
      root.render(<div data-revision={revision} style={{height:'100vh'}}>
        {path ? <GlxSourceEditor project={project} path={path} source={project.files[path]} sourceRange={range}
          ownerPageId={pageId} previewUrl={opts.previewUrl}
          revision={revision} onCommit={async text=>window.show(await window.write(path,text),opts)}
          onClose={()=>{}} onDirtyChange={()=>{}} /> : selected ?
          <GlxInspector {...shared} stateId={opts.stateId} selectedPages={selectedPages} selected={selected}
            onSelect={()=>{}} onOpen={()=>{}} onCamera={()=>{}} /> :
          <div style={{position:'absolute',bottom:0,width:'100%'}}><GlxPageRail {...shared}
            onPage={id=>window.seen.push(id)} onAdd={()=>{}} onInnerPage={(item,done)=>{window.seen.push(item.index);done?.(true)}} /></div>}
      </div>)
    }
  `, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, outdir: 'memory', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  browser = await launchTestChromium()
}, 30000)
afterAll(() => browser?.close())

async function open(model: Awaited<ReturnType<typeof readGlxModel>>) {
  const session = new ProjectEditSession(modelToProjectData(model))
  const page = await browser.newPage({ viewport: { width: 1300, height: 860 } })
  onTestFinished(() => page.close())
  await page.context().setOffline(true)
  page.setDefaultTimeout(4800)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const snapshot = () => session.snapshot()
  const view = () => {
    const project = snapshot()
    // Leave binary sources in the real session. The form only needs their names.
    for (const [path, value] of Object.entries(project.files))
      if (typeof value !== 'string') project.files[path] = new Uint8Array()
    return { project, revision: session.revision }
  }
  const edit = (operations: ProjectEditInput['operations']) => {
    session.edit({ expectedRevision: session.revision, operationId: 'edit-' + session.revision, operations })
    return view()
  }
  await page.exposeFunction('edit', edit)
  await page.exposeFunction('write', (path: string, text: string) => {
    const project = snapshot()
    project.files[path] = text
    session.commit(project, session.revision)
    return view()
  })
  await page.route('https://workbench.test/', route => route.fulfill({
    contentType:'text/html', body:'<!doctype html><style>body{margin:0}*{box-sizing:border-box}</style><main></main>',
  }))
  await page.goto('https://workbench.test/')
  for (const file of bundle.outputFiles!) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
  }
  const show = async (opts: object) => page.evaluate(([data, opts]) => Reflect.get(window, 'show')(data,opts), [view(),opts])
  const apply = async (change: () => Promise<unknown>) => {
    const next = session.revision + 1
    await change()
    try { await page.locator('[data-revision="' + next + '"]').waitFor() }
    catch (error) { if (errors.length) throw new Error(errors.join('\n')); throw error }
    expect(errors).toEqual([])
  }
  const cold = async () => modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(snapshot(),model))))
  const label = (name: string) => page.getByLabel(name, { exact: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const choose = (name: string, value: string) => apply(() => label(name).selectOption(value))
  const click = (name: string) => apply(() => button(name).click())
  return { page, show, apply, edit, cold, snapshot, label, button, choose, click, errors }
}

const paper = 'creative-reference/samples/纸桥实验室.glx'
it('纸桥原稿按选页和全作换画幅，增页后按同一只小鸡核对全局范围和离线遮挡顺序', async () => {
  const { page, show, edit, cold, label, button, choose, click } = await open(await readGlxModel(paper))
  const id = 'guess-chick'
  await show({ pageId: 'guess', selected: [id], selectedPages: ['guess', 'result'] })
  await choose('所在层', 'front')
  await click('仅选页')
  edit([{ op: 'page.add', page: { id: 'four', title: '新增页', path: 'guess.html', width: 1600, height: 900 } }])
  const order = async () => {
    const project = await cold()
    return project.deck.pages.map(p => blocksForPage(project,p.id).map(b => b.id))
  }
  const overlap = async () => {
    const reader = await browser.newPage()
    try {
      await reader.context().setOffline(true)
      await reader.setContent((await compileDelivery(await cold())).html)
      await reader.evaluate('reader.go("trial")')
      return await reader.locator('section[data-page=trial] [data-block=trial-chick]').evaluate(el => {
        const r = el.getBoundingClientRect()
        const stack = document.elementsFromPoint(r.left+r.width/2, r.top+r.height/2)
        return [...new Set(stack.map(node => node.closest('[data-block]')?.getAttribute('data-block'))
          .filter(id => id?.endsWith('-chick')))]
      })
    } finally { await reader.close() }
  }
  expect((await order()).map(ids => ids.at(-1) === id)).toEqual([true,false,true,false])
  await show({ pageId: 'guess', selected: [id], selectedPages: ['guess'] })
  await choose('所在层', 'back')
  await click('排除选页')
  expect((await order()).map(ids => ids[0] === id)).toEqual([false,true,true,true])
  expect(await overlap()).toEqual(['trial-chick',id])
  await show({ pageId: 'trial', selected: [id], selectedPages: ['trial','result'] })
  await choose('所在层', 'front')
  await click('全页')
  expect((await order()).every(ids => ids.at(-1) === id)).toBe(true)
  expect(await overlap()).toEqual([id,'trial-chick'])
  await button('页面').click()
  await label('画幅范围').selectOption('current')
  await label('画幅宽').fill('1440')
  await label('画幅高').fill('810')
  await click('应用画幅')
  expect((await cold()).deck.pages.map(p => p.width)).toEqual([1600,1440,1600,1600])
  await label('画幅范围').selectOption('selection')
  await label('画幅宽').fill('1280')
  await label('画幅高').fill('720')
  await click('应用画幅')
  const selected = await cold()
  expect(selected.deck.pages.map(p => p.width)).toEqual([1600,1280,1280,1600])
  expect(selected.canvas.blocks.find(b => b.id === id)?.frame).toMatchObject({ x:45,y:36,w:74,h:73 })
  await label('画幅范围').selectOption('all')
  await label('画幅变更方式').selectOption('scale')
  await label('画幅宽').fill('800')
  await label('画幅高').fill('450')
  await click('应用画幅')
  const scaled = await cold()
  expect(scaled.deck.pages.map(p => p.width)).toEqual([800,800,800,800])
  expect(scaled.canvas.blocks.find(b => b.id === id)?.frame).toMatchObject({ x:22.5,y:18,w:37,h:36.5 })
  await label('同时适配全局层').uncheck()
  await click('恢复默认')
  const restored = await cold()
  expect(restored.deck.pages.every(p => p.width === 1280 && p.height === 720)).toBe(true)
  expect(restored.canvas.blocks.find(b => b.id === id)?.frame.w).toBe(37)
  await page.setContent((await compileDelivery(restored)).html)
  expect(await page.locator('section[data-page]').evaluateAll(nodes => nodes.map(n =>
    Array.from(n.querySelectorAll('[data-block]')).at(-1)?.getAttribute('data-block')))).toEqual([id,id,id,id])
}, 30000)

it('原作中的命名状态、封面和程序数据独立保存，演示依次到达所选步骤且只播放一次', async () => {
  const { page, show, choose, label, click, apply, button, cold, errors } = await open(await readGlxModel(paper))
  await show({ pageId:'trial' })
  await button('页面选项 · 看记录').click()
  await choose('缩略图代表画面','state/review-wave')
  await page.locator('summary').filter({ hasText:'本页自动演示' }).click()
  await choose('演示步骤来源','states')
  await choose('演示每步时长','0.5')
  for (const name of ['回看 · 自由观察','实测 · 猜平纸桥','实测 · 猜波纹纸桥','实测 · 自由观察'])
    await apply(() => label('演示 · ' + name).uncheck())
  await button('关闭页面选项').click()
  await button('开始演示').click()
  await page.waitForFunction(() => Reflect.get(window,'seen').length === 2)
  expect(await page.evaluate(() => Reflect.get(window,'seen'))).toEqual(['review-flat','review-wave'])
  await show({ path:'lab.js' })
  await page.getByText('程序字段与条件').click()
  await button('编辑数据「平纸桥」').click()
  await label('数量').fill('3')
  await click('应用')
  const reopened = await cold()
  expect(reopened.deck.pages[1].thumbnail).toEqual({ kind:'state', id:'review-wave' })
  expect(reopened.canvas.states.find(s => s.pageId === 'trial' && s.initial)?.id).toBe('trial-free')
  await page.setContent((await compileDelivery(reopened)).html)
  await page.evaluate('reader.go("trial")')
  const current = page.locator('section[data-page=trial]')
  expect(await current.getAttribute('data-state')).toBe('trial-free')
  await button('开始演示').click()
  await page.locator('section[data-state=review-flat]').waitFor()
  await page.locator('section[data-state=review-wave]').waitFor()
  await button('开始演示').waitFor()
  const record = current.locator('[data-block=review-wave-controls] iframe').contentFrame()
  expect(await record.getByText('3 枚').isVisible()).toBe(true)
  expect(errors).toEqual([])
},30000)

it('未展开的影展程序用原件画面作缩略图，离线演示可由键盘打断且不改写原件', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/independent.html','utf8')
  const { page, show, choose, click, button, cold, errors } = await open(createGlxModel({
    title:'影展', files:{ 'index.html':Buffer.from(source) },
  }))
  await show({})
  await page.getByTitle('页面选项').click()
  await page.locator('summary').filter({ hasText:'本页自动演示' }).click()
  await choose('演示步骤来源','program')
  await choose('演示每步时长','0.5')
  await button('关闭页面选项').click()
  await button('本页内容').click()
  await click('用作缩略图 · 下季亲子占多少？报个整数试试')
  const project = await cold()
  expect(project.deck.pages[0].thumbnail).toEqual({kind:'element',id:'lab'})
  expect(project.files['index.html']).toBe(source)
  await page.setContent((await compileDelivery(project)).html)
  const frame = page.frameLocator('iframe')
  await button('开始演示').click()
  await frame.locator('section.on:nth-of-type(2)').waitFor()
  await page.keyboard.press('Escape')
  await button('开始演示').waitFor()
  const position = await frame.locator('#page').textContent()
  await page.waitForTimeout(620)
  expect(await frame.locator('#page').textContent()).toBe(position)
  expect(errors).toEqual([])
},20000)

const story = process.env.GUOLING_STORY_SAMPLE
const camp = process.env.GUOLING_CAMP_SAMPLE
const course = process.env.GUOLING_COURSE_SAMPLE
const dice = process.env.GUOLING_DICE_SAMPLE
const english = process.env.GUOLING_ENGLISH_SAMPLE

async function openProgram(title: string, source: string, count: number, kind: 'program' | 'menu' | 'tab',
  siblings: Record<string, Uint8Array> = {}) {
  const original = createGlxModel({ title, files:{ 'index.html':Buffer.from(source), ...siblings } })
  const app = await open(await readGlxModel(await createGlxBytes(original)))
  const pages = app.snapshot().deck.pages
  expect(pages).toHaveLength(count)
  await app.show({ pageId: pages[0].id })
  const cards = app.page.locator('.glx-rail-page')
  await cards.last().waitFor()
  expect(await cards.count()).toBe(count)
  for (const [index, entry] of pages.entries()) {
    expect(entry).toMatchObject({ path:'index.html', view:{ kind, group:pages[0].id, index } })
    expect(await cards.nth(index).getAttribute('title')).toBe(entry.title)
    await cards.nth(index).click()
  }
  const ids = pages.map(p => p.id)
  expect(await app.page.evaluate(() => Reflect.get(window,'seen'))).toEqual(ids)
  return { ...app, pages, cold: async () => {
    const result = await app.cold()
    expect(result.deck.pages.map(p => p.id)).toEqual(ids)
    return result
  } }
}

it('单独加载原件编辑器时直接显示已选页面，原件重载后仍能试算', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/independent.html', 'utf8')
  const { page, show, snapshot, pages, button, errors } = await openProgram('影展', source, 22, 'program')
  const { id: pageId, path } = pages[16]
  const preview = await renderGlxSource(snapshot(), path, { pageId, editing:true, renderOffice:async () => '', mediaUrl:s => s })
  await page.route('https://workbench.test/preview-*', route => route.fulfill({ contentType:'text/html', body:preview }))
  const editor = page.locator('.glx-source-editor')
  const frame = editor.frameLocator('iframe')
  for (const version of [1, 2]) {
    const previewUrl = 'https://workbench.test/preview-' + version
    await show({ pageId, path, previewUrl })
    await editor.locator('iframe[src="' + previewUrl + '"][data-view-page-id="' + pageId + '"]').waitFor()
    await frame.locator('section.on #ratio').waitFor()
    expect(await frame.locator('#page').textContent()).toBe('17 / 22')
    expect(await editor.locator('.glx-source-order').count()).toBe(0)
    expect(await button('复制内页').count()).toBe(0)
  }
  await button('运行交互').click()
  await frame.locator('#plus').press('Enter')
  expect(await frame.locator('#ratio').inputValue()).toBe('51')
  expect(errors).toEqual([])
},20000)

it('页面跳转脚本不改变生成文字的源文地址，点选后直接改写模板正文', async () => {
  const source = readFileSync('tests/fixtures/glx-v2/film/internal.html', 'utf8')
  const { page, show, snapshot, pages, cold, errors } = await openProgram('影展', source, 22, 'program')
  const { id: pageId, path } = pages[0]
  const preview = await renderGlxSource(snapshot(), path, { pageId, editing:true, renderOffice:async () => '', mediaUrl:s => s })
  const previewUrl = 'https://workbench.test/preview'
  await page.route(previewUrl, route => route.fulfill({ contentType:'text/html', body:preview }))
  await show({ pageId, path, previewUrl })
  const owner = page.locator('.glx-source-editor iframe[data-view-page-id="' + pageId + '"]')
  const hit = await owner.contentFrame().locator('section:not([hidden]) h1').evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node.firstChild!)
    const rect = range.getBoundingClientRect()
    return { x: (rect.x + rect.width / 2) / innerWidth, y: (rect.y + rect.height / 2) / innerHeight }
  })
  const result = await owner.evaluate((el, point) => new Promise<unknown>(resolve => {
    const frame = (el as HTMLIFrameElement).contentWindow!
    function receive(event: MessageEvent) {
      if (event.source !== frame || event.data?.request !== 27) return
      window.removeEventListener('message', receive)
      resolve(event.data)
    }
    window.addEventListener('message', receive)
    frame.postMessage({ type:'glx.edit.activate', request:27, ...point }, '*')
  }), hit)
  const field = inlineField(source, editorHit.parse(result))!
  expect(field.value).toBe('空椅子')
  expect(source.slice(field.from, field.to)).toBe('空椅子')
  await page.evaluate(([path, text]) => Reflect.get(window, 'write')(path, text), [path, field.replace('第一排的椅子')])
  const saved = (await cold()).files[path] as string
  expect(saved).toContain('<h1>第一排的椅子<br>')
  expect(saved).not.toMatch(/gl-live-text|cw-text:|cw-sink|guoling\.pages/)
  expect(errors).toEqual([])
},20000)

it.runIf(course)('YOU & ME 从十四张原生页定位同学表，字段回写后实际翻页和封装离线保留', async () => {
  const native = (await compiledNativePage(readFileSync(course!,'utf8')))!
  const path = 'index.html', source = native.html
  expect(native.siblings.size).toBe(16)
  const { page, show, click, cold, pages, errors } = await openProgram('互动课堂', source, 14, 'program', Object.fromEntries(native.siblings))
  expect(inspectProgramRoutes(source)?.pages).toHaveLength(14)
  expect(pages[10].title).toBe('Classmate detective')
  const rows = searchSource(path, source, new Set()).fields
  const { from, to, innerPage } = rows.find(f => f.label === 'classmates · Peter Brown · name')!
  expect(innerPage).toEqual({ index:10 })
  await show({ path, range:{ from,to } })
  await page.locator('.glx-program-fields [data-located] textarea').fill('Peter Chen')
  await click('应用')
  const project = await cold()
  expect(project.files[path]).toContain('Peter Chen')
  expect(project.files[path]).not.toContain('guoling.glx.innerPage')
  expect(Object.keys(project.files)).toHaveLength(17)
  const preview = await renderGlxSource(project,path,{ editing:true, renderOffice:async () => '', mediaUrl:s => s })
  await page.setContent(preview)
  const locate = (index:number) => page.evaluate(index => new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = e => { port1.close(); resolve(e.data) }
    window.postMessage({ type:'glx.edit.control', editable:true, playing:false },'*')
    window.postMessage({ type:'glx.edit.page', index },'*',[port2])
  }), index)
  expect(await locate(innerPage!.index)).toBe(true)
  await page.getByRole('cell',{ name:'Peter Chen', exact:true }).waitFor()
  for (let index = 0; index < 14; index++) {
    const entry = project.deck.pages[index]
    expect(entry).toMatchObject({ path, view:{ group:pages[0].id, kind:'program', index } })
    expect(await locate(entry.view!.index)).toBe(true)
    const heading = page.locator('#main .scene-head .eyebrow')
    expect(await heading.isVisible()).toBe(true)
    expect(await heading.innerText()).toContain(String(index + 1).padStart(2,'0') + ' /')
  }
  expect(await page.locator('#main').textContent()).not.toContain('Peter Chen')
  expect(await locate(14)).toBe(false)
  const exported = (await compileDelivery(project)).html
  expect(exported).not.toContain('guoling.glx.innerPage')
  await page.setContent(exported)
  await page.locator('[data-action="start"]').click()
  await page.locator('[data-action="map"]').first().click()
  await page.locator('[data-action="goto"][data-index="10"]').click()
  await page.getByRole('cell',{ name:'Peter Chen', exact:true }).waitFor()
  expect(errors).toEqual([])
},35000)

it.runIf(dice)('和好骰子的提示从搜索结果打开原字段，冷开后同名卡片仍能显示修改', async () => {
  const path = 'index.html', source = readFileSync(dice!,'utf8')
  const { page, show, click, cold, pages } = await openProgram('骰子', source, 7, 'menu')
  expect(pages[0].title).toBe('日常小别扭')
  const { from, to } = searchSource(path,source,new Set()).fields.find(f => f.label === 'source · 日常小别扭 · sub')!
  await show({ path, range:{ from,to } })
  await page.locator('.glx-program-fields [data-located] textarea').fill('先听对方说完')
  await click('应用')
  const project = await cold()
  await page.setContent((await compileDelivery(project)).html)
  await page.getByText('先听对方说完',{ exact:true }).first().waitFor()
},25000)

it.runIf(english)('Starter 英语独立页按需展开程序大脚本，修改会话标签后重开', async () => {
  const path = 'index.html', source = readFileSync(english!,'utf8')
  const { page, show, button, click, cold, pages } = await openProgram('问候', source, 3, 'tab')
  expect(pages.map(p => p.title)).toEqual(['Conversation 1', 'Conversation 2', 'Conversation 3'])
  await show({ path })
  await page.getByText('程序字段与条件').click()
  await button('编辑数据「Conversation 1」').click()
  await page.locator('.glx-program-fields textarea[aria-label="标签"]').fill('Conversation One')
  await click('应用')
  const project = await cold()
  expect(project.files[path]).toContain('Conversation One')
  expect(project.deck.pages[0].title).toBe('Conversation One')
  await page.setContent((await compileDelivery(project)).html)
  await page.locator('.tab').filter({hasText:'Conversation One'}).first().waitFor()
  expect(await page.locator('.transcript-heading h2').innerText()).toBe('Conversation 1')
},30000)

it.runIf(camp)('夜航天文营的真实步骤可复制和单独选择演示范围，保存保留原有跨页联动', async () => {
  const { page, show, snapshot, cold, click, choose, apply, label, button } = await open(await readGlxModel(camp!))
  const before = snapshot()
  await show({ pageId:'start', selected:['lunar-readout'] })
  await click('复制状态 月面漫游')
  const copy = snapshot().canvas.states.find(s => s.name === '月面漫游 副本')!
  expect(copy.visibleBlockIds).toEqual(['lunar-readout'])
  expect(await page.evaluate(() => Reflect.get(window,'seen').splice(0))).toEqual([copy.id])
  await show({ pageId:'start', selected:['lunar-readout'], stateId:copy.id })
  await click('仅本步使用独立副本')
  const isolated = await cold()
  const privateBlock = isolated.canvas.blocks.find(b => b.stepSourceId === 'lunar-readout')!
  expect(isolated.canvas.states.find(s => s.id === copy.id)?.visibleBlockIds).toEqual([privateBlock.id])
  expect(isolated.canvas.states[0].visibleBlockIds).toEqual(['lunar-readout'])
  await apply(() => page.getByRole('button',{name:/^恢复差异 · .*lunar\.pptx$/}).click())
  expect((await cold()).canvas.states.find(s => s.id === copy.id)?.visibleBlockIds).toEqual(['lunar-readout'])
  expect(await page.evaluate(() => Reflect.get(window,'seen').splice(0))).toEqual([copy.id])
  await show({ pageId:'start' })
  await page.getByTitle('页面选项').first().click()
  await choose('缩略图代表画面','state/' + copy.id)
  await page.locator('summary').filter({ hasText:'本页自动演示' }).click()
  await choose('演示步骤来源','states')
  await choose('演示每步时长','0.5')
  await apply(() => label('演示 · 月面漫游').uncheck())
  await button('关闭页面选项').click()
  await button('开始演示').click()
  await page.waitForFunction(() => Reflect.get(window,'seen').length === 3)
  expect(await page.evaluate(() => Reflect.get(window,'seen'))).toEqual(['readout-planet','readout-deep',copy.id])
  const reopened = await cold()
  expect(reopened.deck.pages[0].thumbnail).toEqual({ kind:'state', id:copy.id })
  expect(reopened.canvas.states[0]).toMatchObject({ initial:true, skipDemo:true })
  expect(reopened.bindings.links).toEqual(before.bindings.links)
},25000)

it.runIf(story)('云朵长题中非当前人物的心愿从原稿地址反查到该行，修改保存不串到其他人物', async () => {
  const { page, show, snapshot, cold, click } = await open(await readGlxModel(story!))
  const path = 'index.html', source = snapshot().files[path] as string
  const rows = searchSource(path,source,new Set()).fields.filter(field => field.label.endsWith(' · wish'))
  const { from, to, value } = rows[2]
  await show({ path, range:{ from, to } })
  const field = page.locator('.glx-program-fields [data-located] textarea')
  expect(await field.inputValue()).toBe(value)
  await field.fill('今天想试试新的披风。')
  await click('应用')
  const next = (await cold()).files[path] as string
  expect(next).toContain('今天想试试新的披风。')
  expect(next).toContain(rows[0].value)
  expect(next).toContain(rows[1].value)
  expect(next).not.toContain(value)
},18000)
