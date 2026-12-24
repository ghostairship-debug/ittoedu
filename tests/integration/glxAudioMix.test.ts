// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { parseProject } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { compileDelivery } from '../../src/core/delivery'
import { readGlxGestures, writeGlxGesture, type GlxGesture } from '../../src/shared/html/v2/glxGesture'
import { programMedia } from '../../src/renderer/glx/glxProgramMedia'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { launchTestChromium } from '../helpers/launchTestChromium'

// Existing spoken Apollo 8 recordings and a silent motion fixture. Assertions
// measure active browser gains and media clocks, not perceived loudness.
async function fixture() {
  const voice = await readFile('docs/creative-production/works/earthrise/media/apollo8-onboard-color-film.mp3')
  const background = await readFile('docs/creative-production/works/earthrise/media/apollo8-onboard-we-missed-it.mp3')
  const video = await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')
  const paths = ['voice.mp3','background.mp3','motion.webm']
  const project = parseProject({
    manifest:{schemaVersion:2, projectId:'mix', title:'音轨', entry:'a.html'},
    deck:{pages:[{id:'a',path:'a.html',width:900,height:550,title:'示例'}],toc:[{pageIds:['a']}]},
    canvas:{cameras:[],states:[],blocks:paths.map((path,i)=>({
      id:path.split('.')[0],pageId:'a',path,frame:{x:40,y:30+i*100,w:300,h:80,z:i},
    }))},bindings:{links:[]},
    files:{'a.html':'<h1>音轨</h1>', 'voice.mp3':voice,'background.mp3':background,'motion.webm':video},
  })
  const session = new ProjectEditSession(project)
  const media = { loop:true, togglePlayback:true, controls:false }
  session.edit({operationId:'set-mix',expectedRevision:0,operations:[
    {op:'page.update',pageId:'a',patch:{},mix:{volume:.5,muted:true,duck:.2}},
    {op:'block.update',blockId:'voice',patch:{media:{...media,controls:true,track:'voice'}}},
    {op:'block.update',blockId:'background',patch:{media:{...media,track:'background',volume:.6}}},
    {op:'block.update',blockId:'motion',patch:{media}},
  ]})
  return session.snapshot()
}

it('uses real playback to lower and restore a bed in the offline reader and toggle a video on its own surface', async () => {
  const p = await fixture()
  const {html} = await compileDelivery(p)
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({offline:true})
  page.setDefaultTimeout(3000)
  const errors:string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setContent(html)
  const bed = page.locator('[data-block=background] audio')
  const speaker = page.locator('[data-block=voice] button')
  const gain = () => bed.evaluate(el => (el as HTMLMediaElement).volume)
  expect(await bed.evaluate(el => (el as HTMLMediaElement).muted)).toBe(true)
  await page.getByText('音量',{exact:true}).click()
  await page.getByLabel('全部静音').uncheck()
  await page.locator('[data-block=background] button').click()
  expect(await gain()).toBeCloseTo(.3)
  await speaker.click()
  await expect.poll(gain).toBeCloseTo(.06)
  await page.getByLabel('主音量').fill('80')
  await expect.poll(gain).toBeCloseTo(.096)
  await speaker.click()
  await expect.poll(gain).toBeCloseTo(.48)
  expect(await bed.evaluate(el => (el as HTMLMediaElement).paused)).toBe(false)
  const video = page.locator('video')
  await video.click()
  expect(await video.evaluate(el => (el as HTMLMediaElement).paused)).toBe(false)
  await video.click()
  expect(await video.evaluate(el => (el as HTMLMediaElement).paused)).toBe(true)
  expect(errors).toEqual([])
},15000)

it('balances independent sandbox players in a desktop trial with the same authored levels', async () => {
  const p = await fixture()
  p.deck.mix!.muted = false
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({offline:true})
  page.setDefaultTimeout(3000)
  await page.route('https://preview.test/**', async route => {
    const id = new URL(route.request().url()).pathname.slice(1)
    if (!id) return route.fulfill({contentType:'text/html', body:'<main></main>'})
    const html = await renderGlxSource(p, id+'.mp3', {blockId:id,pageId:'a',renderOffice:async()=>'',mediaUrl:()=>''})
    await route.fulfill({contentType:'text/html', body:html})
  })
  await page.goto('https://preview.test/')
  const result = await build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import { createRoot } from 'react-dom/client'
    import { GlxMediaShelf, GlxMediaSlot } from './src/renderer/glx/GlxMediaShelf'
    window.desktopAPI = {glx: async ({blockId}) => 'https://preview.test/'+blockId}
    const project = ${JSON.stringify({...p,files:{}})}
    createRoot(document.querySelector('main')).render(<GlxMediaShelf project={project}>
      {project.canvas.blocks.slice(0,2).map(b => <GlxMediaSlot key={b.id} path={b.path} pageId="a" blockId={b.id}
        owner playing documentId="d" epoch="e" baseRevision={1} project={project} onError={console.error} />)}
    </GlxMediaShelf>)`},write:false,bundle:true,platform:'browser',jsx:'automatic'})
  await page.addScriptTag({content:result.outputFiles[0].text})
  const voice = page.frameLocator('iframe[title="voice.mp3"]').locator('button')
  const bed = page.frameLocator('iframe[title="background.mp3"]')
  const gain = () => bed.locator('audio').evaluate(el => (el as HTMLMediaElement).volume)
  await bed.locator('button').click()
  await expect.poll(gain).toBeCloseTo(.3)
  await voice.click()
  await expect.poll(gain).toBeCloseTo(.06)
  await voice.click()
  await expect.poll(gain).toBeCloseTo(.3)
},15000)

it('changes only the selected HTML player and toggles the actual media with a saved gesture', async () => {
  const p = await fixture()
  const source = '<html><head></head><body><audio src="../voice.mp3"></audio><audio id="voice" src="../voice.mp3" loop></audio><button id="play">试听</button></body></html>'
  const hit = {path:['html','body','audio'].map((name,i)=>({name,id:i===2?'voice':'',index:i===0?0:1,className:''}))} as EditorHit
  const field = programMedia(p,'pages/list.html',source,hit)
  const next = field!.replace('background.mp3')
  expect(next).toContain('<audio src="../voice.mp3"></audio><audio id="voice" src="../background.mp3" loop>')
  const gesture: GlxGesture = {selector:'#play',trigger:{kind:'click'},branches:[{actions:[{kind:'togglePlayback',target:'#voice'}]}]}
  const edited = writeGlxGesture(next,gesture)
  expect(readGlxGestures(edited)).toEqual([gesture])
  const browser = await launchTestChromium()
  onTestFinished(()=>browser.close())
  const page = await browser.newPage({offline:true})
  page.setDefaultTimeout(2500)
  const src = 'data:audio/mpeg;base64,'+Buffer.from(p.files['background.mp3'] as Uint8Array).toString('base64')
  await page.setContent(edited.replace('../background.mp3',src))
  const paused = () => page.locator('#voice').evaluate(el => (el as HTMLMediaElement).paused)
  await page.locator('#play').click()
  await expect.poll(paused).toBe(false)
  await page.locator('#play').click()
  await expect.poll(paused).toBe(true)
},12000)
