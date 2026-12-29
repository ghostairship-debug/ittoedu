// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { writePictureLayers } from '../../src/main/workbench/htmlPreview/htmlPictureSource'
import { readLiveStyle, writeLiveStyle } from '../../src/shared/html/liveEdit'
import { cleanPictureFilter, readPictureLayers, type PictureLayers } from '../../src/shared/html/pictureLayers'
import { visiblePictureSource } from '../../src/shared/html/pictureSource'
import type { HtmlPreviewTargetReport } from '../../src/shared/html/preview/contracts'

const annotation: PictureLayers = { width:100, height:100, items:[
  { id:'box', kind:'rect', x:0, y:0, width:.3, height:1, fill:true, opacity:1, strokeWidth:0, color:'#fc3104' },
  { id:'label', kind:'text', x:.35, y:.8, width:.6, height:.2, text:'<标题> & One', color:'#ffffff', opacity:1, strokeWidth:0 },
  { id:'draw', kind:'ink', x:0, y:0, width:.5, height:.5, points:[{x:0,y:0},{x:1,y:1}], color:'#ff0000', opacity:1, strokeWidth:.05, hidden:true },
] }

it('reads the selected media and poster through their preview lease only when editing', async () => {
  const net = new PreviewNetworkPolicy()
  const owner = { processId: 1, frameToken:'main', documentToken:'active' }
  net.activateDocument(owner)
  const snapshot: DocumentSnapshot = {
    documentId:'doc', epoch:'one', revision:1, binding:{ kind:'untitled', suggestedName:'main.html' },
    model:{ kind:'text', source:'<html><body><img src="图.png"><video src="片.mp4" poster="图.png"></video></body></html>',
      resources:{ assets:{'图.png':new Uint8Array([1,2,3]),'片.mp4':new Uint8Array([4,5,6])},components:{} } },
    dirty:true,saving:false,recoverable:true,undoDepth:1,redoDepth:0,
  }
  const readDocument = async () => structuredClone(snapshot)
  const service = new HtmlPreviewService({ readDocument, networkOwner:() => owner, currentMainFrame:() => ({...owner, webContentsId:1}),
    networkPolicy:net, registerFrameEntry:() => () => {},
    editPort:new HtmlSourceEditService({ readDocument, execute:async () => { throw new Error('Read only') }, withFileAccess:work => work() }) })
  try {
    const lease = await service.open({type:'html-preview.open',documentId:'doc',epoch:'one',tabId:'tab',expectedBindingVersion:0})
    const targets:HtmlPreviewTargetReport[] = ['img','video'].map((tag,index) => ({
      kind:'image', handle:tag, domPath:[{name:'html',index:0},{name:'body',index:1},{name:tag,index}],
      rawText:index ? '片.mp4' : '图.png', attributeName:'src', scriptCreated:false, sectionOrder:null, rect:{x:0,y:0,width:80,height:50},
      live:{tag,selector:tag,display:'block',translate:'none',rotate:'none',scale:'none',movable:true,rotatable:true},
      ...(index ? {video:{currentSrc:new URL('片.mp4',lease.url).href,posterSrc:new URL('图.png',lease.url).href,
        controls:true,loop:false,autoplay:false,muted:false,playsinline:false,preload:'none' as const,poster:true,width:80,height:50}} : {})
    }))
    const request = { type:'html-preview.resolve-target' as const,leaseId:lease.leaseId,loadId:lease.loadId,revision:1,targets }
    const first = await service.resolveTarget(request)
    expect(first.targets[0]).not.toHaveProperty('locator.pictureSource')
    const edit = await service.resolveTarget({...request, media:true})
    expect(edit.targets[0]).toMatchObject({locator:{pictureSource:'data:image/png;base64,AQID'}})
    expect(edit.targets[1]).toMatchObject({locator:{videoSource:'data:video/mp4;base64,BAUG',videoPoster:'data:image/png;base64,AQID'}})
  } finally { service.dispose() }
})

it('keeps vector labels editable after an offline reopen, preserving image controls, original sources and adjustments', async () => {
  const browser = await launchTestChromium()
  const directory = await fs.mkdtemp(join(tmpdir(),'picture-layers-'))
  try {
    const page = await browser.newPage()
    await page.context().setOffline(true)
    const original = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>'
    const url = 'data:image/svg+xml,' + encodeURIComponent(original)
    let html = '<!doctype html><body><svg width="100" height="100" viewBox="0 0 100 100">' +
      '<g role="button" onclick="this.dataset.hit=1"><rect width="100" height="100" fill="blue"/></g></svg>' +
      '<img width="100" height="100" src="' + url + '"><div style="width:100px;height:100px;background-image:url(' + url + ')"></div>'
    const target = (tag: string): HtmlPreviewTargetReport => ({
      handle: tag, kind:'image', rawText:'', domPath:[], attributeName:null, scriptCreated:false,
      sectionOrder:null, rect:{x:0,y:0,width:100,height:100},
      imageStyle:{width:'100px',height:'100px','object-fit':'fill'},
      live:{tag,selector:tag,display:'block',translate:'none',rotate:'none',scale:'none',movable:true,rotatable:true},
    })
    for (const tag of ['img','svg','div']) {
      html = writePictureLayers(html, target(tag), annotation)
      html = writeLiveStyle(html, target(tag).live!, { filter:'brightness(75%)' })
    }
    const path = join(directory, 'artwork.html')
    await fs.writeFile(path, html)
    await page.goto(pathToFileURL(path).href)
    const sample = async (tag: string, x: number) => {
      const image = await page.locator(tag).screenshot()
      return [...await sharp(image).extract({left:x,top:10,width:1,height:1}).removeAlpha().raw().toBuffer()]
    }
    for (const tag of ['img','svg','div']) {
      expect(await sample(tag,10)).toEqual([252,49,4])
      expect(await sample(tag,80)).toEqual([0,0,191])
      const filter = await page.locator(tag).evaluate(el => getComputedStyle(el).filter)
      expect(cleanPictureFilter(filter)).toBe('brightness(0.75)')
      expect(readPictureLayers(filter)?.items).toEqual(annotation.items)
      const source = await page.locator(tag).evaluate(visiblePictureSource, false)
      expect(source?.startsWith('data:image/svg+xml,')).toBe(true)
    }
    await page.locator('[role=button]').click({ position:{x:10,y:20} })
    expect(await page.locator('[role=button]').getAttribute('data-hit')).toBe('1')
    const stored = await fs.readFile(path,'utf8')
    const layers = readPictureLayers(readLiveStyle(stored,target('img').live!).filter)!
    layers.items[0]!.x = .6
    layers.items[1]!.text = 'New text'
    const changed = writePictureLayers(stored, target('img'), layers)
    await fs.writeFile(path, changed)
    await page.reload()
    expect(await sample('img',10)).toEqual([0,0,191])
    expect(await sample('img',80)).toEqual([252,49,4])
    expect(await sample('svg',10)).toEqual([252,49,4])
    expect(readPictureLayers(readLiveStyle(changed,target('img').live!).filter)?.items[1]?.text).toBe('New text')
    const crop = writeLiveStyle(changed, target('img').live!, {width:'50px','object-fit':'cover','object-position':'0% 50%'})
    await page.setContent(crop)
    expect(await sample('img',20)).toEqual([0,0,191])
    await page.setContent(writeLiveStyle(crop, target('img').live!, {'object-position':'100% 50%'}))
    expect(await sample('img',20)).toEqual([252,49,4])
  } finally {
    await browser.close()
    await fs.rm(directory, { recursive:true, force:true })
  }
})
