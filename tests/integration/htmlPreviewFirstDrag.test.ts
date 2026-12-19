// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('starts an ordinary text drag on the first press in a running HTML page and leaves controls to the program', async () => {
  const bundle = async (contents: string) => (await build({
    stdin: { contents, resolveDir: process.cwd() }, write: false, bundle: true, target: 'es2022', format: 'iife',
  })).outputFiles[0]!.text
  const [agent, host] = await Promise.all([
    bundle('import "./src/player/htmlPreview/htmlPreviewAgent"'),
    bundle(`
      import { HtmlPreviewController } from "./src/renderer/documentFiles/html/htmlPreviewController"
      import { LocalAuthorTransformGesture } from "./src/renderer/componentPlatform/surfaces/slide/freeTransformGesture"
      window.phases = []
      let release
      window.desktopAPI = { workspaceFiles: async request => {
        if (request.type !== 'html-preview.resolve-target') throw Error(request.type)
        if (window.hold) { window.hold = false; await new Promise(resolve => { release = resolve }) }
        return { revision: 1, targets: [{ status: 'editable', locator: { revision: 1 } }] }
      } }
      let drag
      const controller = new HtmlPreviewController(document.querySelector('iframe'), {
        leaseId: 'first', loadId: 'first', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 0
      }, {
        onReady() { window.ready = true }, onPage() {},
        onImageDrag(origin) { if (origin) window.imageDrag = true },
        onTarget(target) { if (target?.intent === 'edit') window.editing = target.report.rawText },
        onGesture(event, { report }) {
          window.phases.push([event.phase, report.rawText])
          if (event.phase === 'start') {
            drag = new LocalAuthorTransformGesture({ geometry: report.geometry, kind: report.kind, mode: 'drag',
              rootToSurface: [1,0,0,1,0,0], surfaceToPointer: [1,0,0,1,0,0], pointer: event })
          } else {
            controller.previewGeometry(report.authoring.authorKey,
              event.phase === 'update' ? drag.update(event).geometry : null)
          }
        }
      })
      window.addEventListener('message', ({ data }) => {
        if (data.event === 'gesture' && data.phase === 'end') release?.()
      })
    `),
  ])
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.setContent('<style>* {margin:0;border:0}</style><iframe width="700" height="440"></iframe>')
    const frame = page.frames()[1]!
    await frame.setContent(`<style>h1,div,button,input{display:block;width:220px;line-height:40px}</style>
      <h1>Title</h1><div><span>Game</span></div><button><span>Play</span></button>
      <input type="range"><output>0</output><p contenteditable>Editable</p>
      <img style="position:absolute;left:300px;top:20px;width:40px;height:40px"
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3C/svg%3E">`)
    await page.addScriptTag({ content: host })
    await frame.addScriptTag({ content: agent })
    await frame.evaluate(() => {
      document.querySelector('div')!.addEventListener('pointerdown', () => { document.title = 'pointer' })
      document.querySelector('button')!.onclick = () => { document.querySelector('output')!.value = '1' }
    })
    await page.waitForFunction(() => Reflect.get(window, 'ready'))
    const phases = () => page.evaluate(() => Reflect.get(window, 'phases') as string[][])
    const drag = async (selector: string, dx: number, dy: number) => {
      const box = (await frame.locator(selector).boundingBox())!
      await page.mouse.move(box.x + 12, box.y + 12)
      await page.mouse.down()
      await page.mouse.move(box.x + 12 + dx, box.y + 12 + dy)
      return box
    }
    const title = frame.locator('h1')
    const before = await drag('h1', 70, 18)
    await expect.poll(async () => (await title.boundingBox())?.x).toBeCloseTo(before.x + 70, 0)
    await page.mouse.up()
    await expect.poll(async () => (await phases()).at(-1)).toEqual(['end', 'Title'])
    await expect.poll(async () => (await title.boundingBox())?.x).toBe(before.x)
    await drag('h1', 60, 10)
    await expect.poll(async () => (await phases()).at(-1)).toEqual(['update', 'Title'])
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect.poll(async () => (await phases()).at(-1)).toEqual(['cancel', 'Title'])
    // The pointer can be released before Main returns the first resolved target.
    await page.evaluate(() => Reflect.set(window, 'hold', true))
    await drag('h1', 60, 10)
    await page.mouse.up()
    await expect.poll(async () => (await phases()).slice(-2)).toEqual([['start', 'Title'], ['end', 'Title']])
    const recorded = await phases()
    await frame.locator('button span').click()
    expect(await frame.locator('output').textContent()).toBe('1')
    for (const selector of ['div span', 'input', 'p', 'img']) {
      await drag(selector, 40, 0)
      await page.mouse.up()
    }
    expect(await frame.title()).toBe('pointer')
    expect(await frame.locator('input').inputValue()).not.toBe('50')
    expect(await page.evaluate(() => Reflect.get(window, 'imageDrag'))).toBe(true)
    await title.dblclick()
    await page.waitForFunction(() => Reflect.get(window, 'editing') === 'Title')
    expect(await phases()).toEqual(recorded)
  } finally { await browser.close() }
}, 20_000)
