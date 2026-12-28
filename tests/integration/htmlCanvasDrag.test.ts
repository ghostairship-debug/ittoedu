// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { injectEarlyPreviewAgent } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { launchTestChromium } from '../helpers/launchTestChromium'

it('在独立网页拖动画布内的圆，换算缩放后只改圆心，空白处仍选整图', async () => {
  const source = `<!doctype html><canvas width="600" height="400" style="width:300px;height:200px"></canvas>
    <script>const c=document.querySelector("canvas").getContext("2d");
    c.beginPath(); c.arc(90,110,40,0,Math.PI*2); c.fill();
    c.fillRect(300,130,80,80)</script>`
  const agent = (await build({ entryPoints: ['src/shared/html/preview/htmlPreviewAgent.ts'],
    bundle: true, write: false, minify: true })).outputFiles[0].text
  const host = await build({ stdin: { resolveDir: process.cwd(), loader:'tsx', contents:`
    import { createRoot } from 'react-dom/client'
    import { useEffect, useState } from 'react'
    import { HtmlPreviewController } from './src/renderer/documentFiles/html/htmlPreviewController'
    import { useHtmlCanvasDrag } from './src/renderer/documentFiles/html/useHtmlCanvasDrag'
    const snapshot = { documentId:'d', epoch:'e', revision:1, model:{ kind:'text', source:window.source } }
    window.current=snapshot
    const documents = { read:async()=>window.current, dispatch:async req=>{
      window.commit=req.mutation.command.source
      return { revision:2 }
    } }
    window.desktopAPI={ documents, workspaceFiles:async req=>({
      revision:1, targets:req.targets.map(()=>({ status:'editable', locator:{revision:1} }))
    }) }
    let drag
    function Editor() {
      const [target,setTarget]=useState(null)
      drag=useHtmlCanvasDrag(true,target,snapshot,documents,text=>{window.issue=text})
      useEffect(()=>{
        const controller=new HtmlPreviewController(document.querySelector('iframe'),
          {leaseId:'lease',loadId:'load',revision:1},{
            onReady(){controller.setEditMode(true)}, onPage(){}, onTarget:setTarget,
            onEditModeReady(){window.ready=true},
            onGesture(g,t){if(!drag.gesture(g,t)) window.canvas=t.report.kind}
          })
        controller.frameLoaded()
      },[])
      return drag.toolbar?.({anchor:{left:100,top:350,width:80,height:40},bounds:{left:0,top:0,right:800,bottom:600}})
    }
    createRoot(document.querySelector('main')).render(<Editor/>)
  ` }, bundle:true, write:false, outdir:'memory', jsx:'automatic', target:'es2022',
    define:{'process.env.NODE_ENV':'"production"'} })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({offline:true})
    page.setDefaultTimeout(5000)
    const html = injectEarlyPreviewAgent(source, '<script src="/agent.js"></script>', true)
    await page.route('https://edit.test/**', route => {
      const url = route.request().url()
      if (url.endsWith('/agent.js')) return route.fulfill({ contentType:'text/javascript; charset=utf-8', body:agent })
      return route.fulfill({ contentType:'text/html; charset=utf-8', body:url.endsWith('/preview') ? html
        : '<!doctype html><iframe sandbox="allow-scripts" src="/preview" width="500" height="260"></iframe><main></main>' })
    })
    await page.goto('https://edit.test/')
    await page.evaluate(value=>Reflect.set(window,'source',value),source)
    for (const file of host.outputFiles) if (file.path.endsWith('.js')) await page.addScriptTag({ content:file.text })
    await page.waitForFunction(()=>Reflect.get(window,'ready'))
    const rect = (await page.frameLocator('iframe').locator('canvas').boundingBox())!
    await page.mouse.move(rect.x+45, rect.y+55)
    await page.mouse.down()
    await page.mouse.move(rect.x+70, rect.y+40)
    await page.mouse.up()
    expect(await page.evaluate(()=>Reflect.get(window,'canvas'))).toBeUndefined()
    await page.getByRole('button', { name:'应用移动' }).click()
    expect(await page.evaluate(()=>Reflect.get(window,'commit'))).toBe(source.replace('arc(90,110','arc(140,80'))
    await page.mouse.click(rect.x+275, rect.y+155)
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'canvas'))).toBe('image')
    // Source changed after the next press but before the editor's apply action.
    await page.mouse.move(rect.x+165, rect.y+75)
    await page.mouse.down()
    await page.mouse.move(rect.x+180, rect.y+95)
    await page.mouse.up()
    await page.evaluate(()=>Reflect.set(window,'current',{ documentId:'d', epoch:'e', revision:2,
      model:{kind:'text', source:'<p>保留手改</p>'} }))
    await page.getByRole('button', { name:'应用移动' }).click()
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'issue'))).toContain('网页已经变化')
    expect(await page.evaluate(()=>Reflect.get(window,'commit'))).toBe(source.replace('arc(90,110','arc(140,80'))
  } finally { await browser.close() }
}, 20_000)
