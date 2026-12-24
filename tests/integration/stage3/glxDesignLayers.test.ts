// @vitest-environment node
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { readFile } from 'node:fs/promises'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'
import { readDesignArchive } from '../../../src/shared/workbench/designArchive'
import { applyOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { compileDelivery } from '../../../src/core/delivery'
import { newDesign, newLayer } from '../../../src/renderer/workbench/studio/designBoard'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { textTarget } from '../../../src/core/v2/guolingLinkageTargets'
import { flowGraph } from '../../../src/renderer/glx/glxFlowSource'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('imports real design layers, links just the selected number and routes only the linked SVG title after a cold save', async () => {
  const contents = `
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import {GlxInsertMenu} from './src/renderer/glx/GlxInsertMenu'
    import {GlxSvgEditor} from './src/renderer/glx/GlxSvgEditor'
    import './src/renderer/glx/glxWorkspace.css'
    const pages = [{id:'start',width:960,height:540,title:'签到'}, {id:'end',title:'名单'}]
    function App(){
      const [item,setItem] = useState()
      const project = {files:{'data.xlsx':new Uint8Array()},deck:{pages},manifest:{},canvas:{blocks:[],states:[]},bindings:{links:[]}}
      if(!item) return <GlxInsertMenu project={project} page={pages[0]} onInsert={(path,source,block)=>{
        window.placed = block
        setItem({source,block})
      }}/>
      project.files[item.block.path] = item.source
      project.canvas.blocks.push(item.block)
      return <GlxSvgEditor {...item} key={item.source} project={project} revision={0} onClose={()=>{}} onImage={()=>{}}
        onWrite={async (changes,revision,operations)=>{window.edit={changes,operations}}}
        onBindings={seed=>{window.seed=seed;setItem({...item,source:seed.staged.after})}}/>
    }
    createRoot(document.body).render(<App/>)
  `
  const drawing = { ...newDesign(), width: 400, height: 200, layers: [
    newLayer('text', { id: 'total', name: '参加人数', text: '到场 42 人', x: 20, y: 30, width: 180, height: 55, fontSize: 28 }),
    newLayer('ellipse', { id: 'logo', x: 260, y: 100, width: 100, height: 80 }),
  ] }
  // Optional retained original. Pick by its content, without a fixed project,
  // design-layer id, page name or expected position.
  const buffer = process.env.GUOLING_DESIGN_SOURCE ? await readFile(process.env.GUOLING_DESIGN_SOURCE)
    : Buffer.from(JSON.stringify({ format: 'guoling.design', version: 1, board: drawing, assets: [] }))
  const { board } = readDesignArchive(buffer.toString('utf8'))
  const layer = board.layers.find(l => !l.hidden && l.type === 'text' && /\d/.test(l.text))!
  const part = /\d+%?/.exec(layer.text)!
  const value = part[0].endsWith('%') ? '65%' : '65'
  const sheet = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: '原表', rows: [['项目', '读数'], ['统计', part[0]]] }] })
  const bundle = await build({ stdin: { contents, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, platform: 'browser',
    write: false, outdir: 'in-memory', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } })
    page.setDefaultTimeout(3500)
    await page.route('https://editor.invalid/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
    await page.goto('https://editor.invalid/')
    for (const entry of bundle.outputFiles) {
      if (entry.path.endsWith('.css')) await page.addStyleTag({ content: entry.text })
      if (entry.path.endsWith('.js')) await page.addScriptTag({ content: entry.text })
    }
    await page.getByRole('button', { name: '插入', exact: true }).click()
    await page.getByLabel('选择设计文件').setInputFiles({ name: '报名.design.json', mimeType: 'application/json', buffer })
    const title = page.locator('.svg-source-list button').filter({ hasText: layer.name })
    await page.waitForFunction(() => document.querySelector('.svg-source-list button, .glx-insert-menu [title="关闭"]'))
    expect(await title.count(), await page.locator('body').innerText()).toBe(1)
    await title.click()
    const text = page.getByLabel('图层文字')
    expect(await text.inputValue()).toBe(layer.text)
    await text.evaluate((el, range) => (el as HTMLInputElement).setSelectionRange(...range),
      [part.index, part.index + part[0].length] as [number, number])
    await page.getByRole('button', { name: '联动原格', exact: true }).click()
    await page.waitForFunction(() => Reflect.has(window, 'seed'))
    const { targetField, targetPath, staged } = await page.evaluate(() => Reflect.get(window, 'seed'))
    expect(textTarget(targetPath, targetField, staged.after).current).toBe(part[0])
    const block = await page.evaluate(() => Reflect.get(window, 'placed'))
    const h = await glxOfficeSession({ [targetPath]: staged.after, 'data.xlsx': sheet.bytes, 'end.html': '<h1>名单</h1>',
      '.guoling/canvas.json': JSON.stringify({ blocks: [block], states: [], cameras: [] }) },
    { links: [{ id: 'reading', from: { path: 'data.xlsx', sheet: '原表', field: 'B2' }, to: { path: targetPath, field: targetField } }] })
    await title.click()
    const picked = page.frameLocator('iframe').locator('text').filter({ hasText: layer.text })
    await picked.waitFor()
    const layerId = await picked.getAttribute('id')
    const outlet = 'svg:' + layerId
    expect(layerId).toBe('layer-' + layer.id)
    const point = await picked.evaluate(el => {
      const rect = el.getBoundingClientRect(), area = el.ownerDocument.querySelector('svg')!.getBoundingClientRect()
      return { x: (rect.x + rect.width / 2 - area.x) / area.width, y: (rect.y + rect.height / 2 - area.y) / area.height }
    })
    await page.getByLabel('图层跳转').selectOption('end')
    await page.waitForFunction(() => Reflect.has(window, 'edit'))
    const { changes, operations } = await page.evaluate(() => Reflect.get(window, 'edit'))
    await operateGlx(h.host, undefined!, { type: 'sources', documentId: h.documentId, epoch: h.epoch,
      baseRevision: h.session.revision, changes, operations: [
        { op: 'page.add', page: { id: 'end', path: 'end.html', width: 960, height: 540, title: '名单' } }, ...operations] })
    await h.edit('data.xlsx', [{ sheet: '原表', cell: 'B2', value }])
    const cold = await h.save()
    const result = await page.evaluate(({ source, id }) =>
      new DOMParser().parseFromString(source, 'image/svg+xml').getElementById(id!)?.textContent,
    { source: String(cold.files[targetPath]), id: layerId })
    expect(result).toBe(layer.text.replace(part[0], value))
    expect(cold.canvas.blocks[0].outlets).toEqual([{ id: outlet, pageId: 'end' }])
    expect(flowGraph(cold).edges.find(e => e.outlet === outlet)).toMatchObject({
      trigger: 'click', to: 'end', issue: undefined, source: expect.stringContaining(layer.name) })
    const preview = await renderGlxSource(cold, targetPath, { blockId: block.id, pageId: 'start',
      renderOffice: async () => '', mediaUrl: () => '' })
    await page.setContent(preview)
    await page.evaluate(() => addEventListener('message', e => { if (e.data.outlet) Reflect.set(window, 'clicked', e.data.outlet) }))
    await page.locator('[data-svg-outlet]').click()
    await page.waitForFunction(id => Reflect.get(window, 'clicked') === id, outlet)
    await page.setContent((await compileDelivery(cold)).html)
    const img = page.locator('[data-block] img')
    const box = (await img.boundingBox())!
    await page.mouse.click(box.x + (point.x < .5 ? .78 : .18) * box.width, box.y + .7 * box.height)
    expect(await page.locator('section[data-page="start"]').isVisible()).toBe(true)
    await page.mouse.click(box.x + point.x * box.width, box.y + point.y * box.height)
    await page.locator('section[data-page="end"]:not([hidden])').waitFor()
  } finally { await browser.close() }
}, 25000)
