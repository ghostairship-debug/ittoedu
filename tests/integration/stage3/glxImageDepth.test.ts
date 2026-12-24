// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { expect, it, vi } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'
import { HtmlSourceEditService } from '../../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { compileDelivery } from '../../../src/core/delivery'
import { operateGlx } from '../../../src/main/workbench/glx/GlxDesktopService'
import { svgPathPoints } from '../../../src/shared/html/svgPathPoints'
import { decodeImageTransformPng } from '../../../src/shared/imageTransform'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { inspectHtmlSource } from '../../../src/shared/html/htmlSourceStructure'
import { replaceHitImage, type EditorHit } from '../../../src/renderer/glx/glxSourceEditing'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

async function ui(page: Page, contents: string) {
  const bundle = await build({ stdin: { contents, loader:'tsx', resolveDir:process.cwd() }, bundle:true,
    platform:'browser', write:false, outdir:'in-memory', jsx:'automatic', define:{ 'process.env.NODE_ENV':'"production"' } })
  page.setDefaultTimeout(4000)
  await page.route('https://image.invalid/', route => route.fulfill({ contentType:'text/html',body:'<!doctype html><body></body>' }))
  await page.goto('https://image.invalid/')
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content:file.text })
    if (file.path.endsWith('.js')) await page.addScriptTag({ content:file.text })
  }
}

it('drags the selected curve inside a compound SVG instance, then updates the other instances together', async () => {
  const source = process.env.GUOLING_SYMBOL_SOURCE ? await readFile(process.env.GUOLING_SYMBOL_SOURCE, 'utf8') :
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120"><defs>' +
    '<symbol id="shape" viewBox="0 0 100 100"><defs><clipPath id="cut"><path d="M0 0H100V100H0Z"/></clipPath></defs>' +
    '<g transform="translate(12 5) scale(.8)" clip-path="url(#cut)"><path d="M0 5H70"/>' +
    '<path id="stroke" d="M10 50 Q50 10 90 50" stroke="teal" fill="none"/></g></symbol></defs>' +
    [10,150,290].map(x => '<use x="'+x+'" y="10" width="100" height="100" href="#shape"/>').join('')+'</svg>'
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline:true, viewport:{ width:1400,height:930 } })
    await ui(page, `
      import { createRoot } from 'react-dom/client'
      import { SvgSourceEditor } from './src/renderer/ui/SvgSourceEditor'
      window.loadGraphic = source => createRoot(document.body).render(<div style={{height:'90vh'}}>
        <SvgSourceEditor source={source} onApply={async value=>{ window.saved=value }} onClose={()=>{}}/>
      </div>)
    `)
    await page.evaluate(s => Reflect.get(window,'loadGraphic')(s),source)
    const frame = page.frameLocator('iframe')
    const drawing = frame.locator('svg').first()
    await drawing.waitFor()
    const info = await drawing.evaluate(svg => {
      const uses = Array.from(svg.querySelectorAll('use'))
      const ref = uses[0].getAttribute('href')!
      const definition = svg.ownerDocument.getElementById(ref.slice(1))!
      const paths = Array.from(definition.querySelectorAll('path')).filter(p => !p.closest('clipPath'))
      return { ref, count: uses.filter(u => u.getAttribute('href') === ref).length, paths: paths.map(p => p.getAttribute('d')!) }
    })
    const layer = page.locator('.svg-source-list button').filter({hasText: info.ref})
    expect(info.count).toBeGreaterThanOrEqual(3)
    await layer.first().click()
    const path = page.getByLabel('实例内路径')
    expect(await path.locator('option').count()).toBe(info.paths.length)
    await path.selectOption('1')
    const handle = page.getByRole('button', { name:'曲线控制点 1',exact:true })
    const box = (await handle.boundingBox())!
    const x = box.x + box.width/2, y = box.y + box.height/2
    if (!process.env.GUOLING_SYMBOL_SOURCE) {
      const stage = (await drawing.boundingBox())!
      expect((x-stage.x)/stage.width*400).toBeCloseTo(62,0)
      expect((y-stage.y)/stage.height*120).toBeCloseTo(23,0)
    }
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x,y+18,{steps:5})
    await page.mouse.up()
    expect((await handle.boundingBox())!.y).toBeCloseTo(box.y+18,0)
    expect(await layer.count()).toBe(info.count-1)
    await layer.first().click()
    await path.selectOption('1')
    await page.getByLabel('路径修改范围').selectOption('all')
    await handle.press('ArrowRight')
    await page.getByRole('button',{name:'应用到当前图片'}).click()
    const after = await page.evaluate(() => Reflect.get(window,'saved') as string)
    const session = await glxOfficeSession({ 'graphic.svg': after })
    const cold = await session.save()
    const result = await page.evaluate(({ source, ref }) => {
      const doc = new DOMParser().parseFromString(source,'image/svg+xml')
      const defs = [doc.getElementById(doc.querySelector('use')!.getAttribute('href')!.slice(1))!,doc.getElementById(ref.slice(1))!]
      const ids = Array.from(doc.querySelectorAll('[id]'), el=>el.id)
      return { unique: ids.length === new Set(ids).size, paths: defs.map(root => {
        const clip = root.querySelector('[clip-path]')?.getAttribute('clip-path')
        if (clip && !root.querySelector(clip.slice(4,-1))) throw Error('本地副本仍引用原有裁剪')
        return Array.from(root.querySelectorAll('path')).filter(p=>!p.closest('clipPath')).map(p=>p.getAttribute('d')!)
      }) }
    }, { source:String(cold.files['graphic.svg']), ref:info.ref })
    expect(result.unique).toBe(true)
    for (const line of result.paths) expect(line.filter((_,i)=>i!==1)).toEqual(info.paths.filter((_,i)=>i!==1))
    const firstControl = (d: string) => svgPathPoints(d).find(p=>p.kind==='control')!
    const initial = firstControl(info.paths[1]), [local, shared] = result.paths.map(line => firstControl(line[1]))
    expect(local.y).toBeGreaterThan(initial.y)
    expect(shared).toMatchObject({x:initial.x+1,y:initial.y})
  } finally { await browser.close() }
}, 20000)

it('keeps a locked crop proportional, edits four edges and preserves the photo effects through save and delivery', async () => {
  const path = process.env.GUOLING_CROP_IMAGE ? 'photo.jpg' : 'photo.png'
  const source = await readFile(process.env.GUOLING_CROP_IMAGE ?? 'tests/fixtures/g20M17/local-media.png')
  const photo = { id:'photo', path, pageId:'start', shared:true, frame:{x:220,y:140,w:400,h:200,z:1} }
  const session = await glxOfficeSession({ [path]:source,
    '.guoling/canvas.json':JSON.stringify({blocks:[photo],cameras:[],states:[]}) })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true,viewport:{width:1280,height:720}})
    await ui(page,`
      import {createRoot} from 'react-dom/client'
      import {GlxImageCrop} from './src/renderer/glx/GlxImageCrop'
      import {uncut} from './src/shared/workbench/glxImageDisplay'
      import './src/renderer/glx/glxWorkspace.css'
      window.openCrop = src => createRoot(document.body).render(<GlxImageCrop
        anchor={new DOMRect(340,200,300,150)} frame={{w:400,h:200}} crop={uncut}
        onApply={next=>window.crop=next} onCancel={()=>{}}
        renderWhole={(width,height)=><img src={src} width={width} height={height}/>}/>)
    `)
    const type = path.endsWith('.jpg') ? 'jpeg' : 'png'
    await page.evaluate(src => Reflect.get(window,'openCrop')(src),'data:image/'+type+';base64,'+source.toString('base64'))
    const lock = page.getByRole('button',{name:'锁定比例'})
    await lock.click()
    const slider = page.getByRole('slider',{name:'裁剪左边'})
    const edge = (await slider.boundingBox())!
    await page.mouse.move(edge.x+6,edge.y+6)
    await page.mouse.down()
    await page.mouse.move(edge.x+36,edge.y+6,{steps:4})
    await page.mouse.up()
    const box = (await page.getByTestId('image-crop-box').boundingBox())!
    expect(box.width).toBeCloseTo(270,0)
    expect(box.width/box.height).toBeCloseTo(2,3)
    await lock.click()
    for (const [label,value] of Object.entries({左:'12.5',上:'8.25',右:'7.5',下:'11.75'}))
      await page.getByLabel('裁剪'+label+'边百分比').fill(value)
    await page.getByRole('button',{name:'完成',exact:true}).click()
    const crop = await page.evaluate(()=>Reflect.get(window,'crop'))
    expect(crop).toEqual({left:.125,top:.0825,right:.075,bottom:.1175})
    const apply = (change:object) => operateGlx(session.host,undefined!,{ type:'image',documentId:session.documentId,
      epoch:session.epoch,baseRevision:session.session.revision,pageId:'start',blockId:'photo',change })
    await apply({kind:'crop',crop})
    await apply({kind:'display',patch:{fit:'cover',focusX:.37,focusY:.625,
      filters:{grayscale:1,blur:2,feather:.6,featherShape:'ellipse'},
      safeAreas:[{label:'编辑参考',x:.15,y:.2,width:.7,height:.35}]}})
    const cold = await session.save()
    expect(cold.canvas.blocks[0]).toMatchObject({frame:{x:270,y:156.5,w:320,h:160},
      image:{crop,safeAreas:[{label:'编辑参考'}]}})
    const preview = await renderGlxSource(cold,path,{pageId:'start',blockId:photo.id,renderOffice:async()=>'',mediaUrl:()=>''})
    const reader = await compileDelivery(cold)
    for (const [html,selector,width,height] of [[preview,'body',320,160],[reader.html,'[data-block="photo"]',960,540]] as const) {
      await page.setViewportSize({width,height})
      await page.setContent(html)
      const area = page.locator(selector)
      expect(await area.innerHTML()).not.toContain('编辑参考')
      const css = await area.locator('img').evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return [el.style.objectPosition,el.style.filter]
      })
      expect(css).toEqual(['37% 62.5%',expect.stringContaining('grayscale(1) blur(2px)')])
      const pixels = decodeImageTransformPng(await area.screenshot())
      const center = 4 * (Math.floor(pixels.height/2)*pixels.width+Math.floor(pixels.width/2))
      const channels = Array.from(pixels.data.slice(center,center+3))
      expect(Math.max(...channels)-Math.min(...channels)).toBeLessThan(3)
      expect(channels[0]).toBeLessThan(253)
      expect(Array.from(pixels.data.slice(0,3))).toEqual([255,255,255])
    }
  } finally { await browser.close() }
}, 20000)

it('saves the fallback and responsive sources together and checks the selected image offline at both densities', async () => {
  const source = process.env.GUOLING_RESPONSIVE_HTML ? await readFile(process.env.GUOLING_RESPONSIVE_HTML,'utf8') :
    '<!doctype html><img src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E">' +
    '<picture><source media="(min-width:600px)" type="image/webp" srcset="wide.webp 300w, large.webp 600w" sizes="300px">' +
    '<img alt="示例" src="fallback.jpg" srcset="retina.jpg 2x" width="300"></picture>'
  const h = await glxOfficeSession({ 'index.html': source })
  const file = join(h.root,'picture.html')
  await writeFile(file,source)
  const snapshot = await h.host.open(file)
  if (snapshot.binding.kind !== 'file') throw new Error('打开网页失败')
  const lease = {leaseId:'responsive',loadId:'init',documentId:snapshot.documentId,epoch:snapshot.epoch,
    revision:snapshot.revision,bindingVersion:snapshot.binding.bindingVersion,url:'preview://picture'}
  const context = {lease,tabId:'picture',snapshot,entryRealPath:file,rootRealPath:h.root,bindingPath:file}
  const service = new HtmlSourceEditService({readDocument:id=>h.host.internalAPI.read(id),
    execute:operation=>h.host.internalAPI.dispatch(operation),withFileAccess:work=>h.host.fileCoordinator.withFileAccess(work)})
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true})
    await page.goto(pathToFileURL(file).href)
    const previous = await page.locator('img').first().evaluate((el: HTMLImageElement)=>el.src)
    const { imageIndex,...target } = await page.locator('picture img').evaluate((img: HTMLImageElement)=>{
      const domPath = []
      for (let el: Element|null = img; el; el=el.parentElement)
        domPath.unshift({name:el.localName,index:el.parentElement ? Array.from(el.parentElement.children).indexOf(el) : 0})
      return {domPath,rawText:img.getAttribute('src')!,rect:img.getBoundingClientRect().toJSON(),imageIndex:Array.from(document.images).indexOf(img)}
    })
    const report = {handle:'photo',kind:'image' as const,attributeName:'src',sectionOrder:null,scriptCreated:false,...target}
    const response = await service.resolveTarget({type:'html-preview.resolve-target',leaseId:lease.leaseId,loadId:lease.loadId,
      revision:snapshot.revision,targets:[report]},context)
    expect(response.targets[0].status).toBe('editable')
    const bytes = await readFile('tests/fixtures/g20M17/local-media.png')
    const replacement = 'data:image/png;base64,'+bytes.toString('base64')
    const edit = await service.edit({type:'html-preview.edit',operationId:crypto.randomUUID(),target:report.handle,
      documentId:snapshot.documentId,epoch:snapshot.epoch,baseRevision:snapshot.revision,bindingVersion:lease.bindingVersion,
      leaseId:lease.leaseId,loadId:lease.loadId,change:{kind:'image',name:'photo.png',mimeType:'image/png',bytes}},context)
    expect(edit.status).toBe('applied')
    expect((await h.host.internalAPI.read(snapshot.documentId)).undoDepth).toBe(1)
    await h.host.internalAPI.save(snapshot.documentId)
    expect((await h.host.internalAPI.read(snapshot.documentId)).dirty).toBe(false)
    const hit = { path:target.domPath, imageIndex, rendition:null } as EditorHit
    const project = h.snapshot()
    project.files['index.html'] = replaceHitImage(source,inspectHtmlSource(source),hit,replacement,true)
    await h.session.commit(project,h.session.revision)
    const reader = await compileDelivery(await h.save())
    const delivered = join(h.root,'delivered.html')
    await writeFile(delivered,reader.html)
    for (const html of [file,delivered]) for (const deviceScaleFactor of [1,2]) {
      const cold = await browser.newPage({offline:true,deviceScaleFactor,viewport:{width:480,height:540}})
      await cold.goto(pathToFileURL(html).href)
      expect(await cold.locator('img').first().evaluate((el:HTMLImageElement)=>el.src)).toBe(previous)
      const img = cold.locator('picture img')
      expect(await img.getAttribute('src')).toBe(replacement)
      expect(await img.getAttribute('srcset')).toBe(replacement+' 2x')
      const choices = (await cold.locator('picture source').getAttribute('srcset'))!
      expect(await cold.locator('picture source').getAttribute('type')).toBeNull()
      expect(choices.split(replacement)).toHaveLength(3)
      expect(choices.replaceAll(replacement,'*')).toMatch(/^\* (1x|300w), \* (2x|600w)$/)
      for (const width of [480,980,480]) {
        await cold.setViewportSize({width,height:540})
        expect(await img.evaluate(async (el:HTMLImageElement)=>{ await el.decode(); return el.currentSrc })).toBe(replacement)
      }
    }
  } finally { await browser.close() }
}, 20000)
