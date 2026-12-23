// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { glxOfficeSession } from '../../helpers/glxOfficeSession'
import { launchTestChromium } from '../../helpers/launchTestChromium'

// Drive the real handles with browser measurements. The small host supplies
// only a selection and forwards the source change to the GLX document.
const host = `
  import { createRoot } from 'react-dom/client'
  import { GlxInlineGeometry } from './src/renderer/glx/GlxInlineGeometry'
  import './src/renderer/glx/glxInline.css'
  import { observeGlxResize } from './src/shared/html/v2/glxResizeObservation'
  import { editorHit } from './src/renderer/glx/glxSourceEditing'
  const box = document.querySelector('#target'), rect = box.getBoundingClientRect(), style = getComputedStyle(box)
  const path = ['html','body','button'].map((name,i) => ({name,index:i===1 ? 1 : 0,id:i===2?'target':'',className:''}))
  const hit = editorHit.parse({type:'glx.edit.hit',request:1,path,box:path,inverse:[1,0,0,1],rect:rect.toJSON(),
    display:style.display,translate:style.translate,resize:observeGlxResize(box,style,rect,new DOMMatrix())})
  const placement = {frame:document.querySelector('iframe'),source:window.input,sx:1,sy:1,left:0,top:0}
  createRoot(document.querySelector('main')).render(<GlxInlineGeometry placement={placement} hit={hit}
    anchor={{current:box}} onResize={next=>window.output=next} onError={message=>window.failure=message} />)
`

it('reflows the selected inner button from its right edge and rotates it without losing its click or undo history', async () => {
  const source = '<!doctype html><body style="margin:0"><button id="target" onclick="this.dataset.hit=1" '
    + 'style="position:absolute;left:150px;top:130px;width:240px;font:18px/24px sans-serif">选择地图中的一座灯塔</button>'
    + '<button>选择地图中的一座灯塔</button></body>'
  const doc = await glxOfficeSession({ 'index.html': source })
  const bundle = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ viewport: { width: 700, height: 450 }, offline: true })
    page.setDefaultTimeout(3000)
    const target = page.locator('#target')
    const mount = async () => {
      const input = doc.snapshot().files['index.html'] as string
      await page.setContent(input + '<div class="glx-surface-viewport"><iframe style="position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none"></iframe><main></main></div>')
      await page.evaluate(input => { Object.assign(window, { input, output: '', failure: '' }) }, input)
      await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text })
      await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text })
      await page.locator('.glx-resize-handle').first().waitFor()
      return (await target.boundingBox())!
    }
    const drag = async (name: string, end: (x: number, y: number) => [number, number]) => {
      const handle = page.getByRole('button', { name, exact: true })
      const rect = (await handle.boundingBox())!
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(...end(x, y), { steps: 4 })
      await page.mouse.up()
      const [error, next] = await page.evaluate(() => ['failure', 'output'].map(key => Reflect.get(window, key)))
      expect(error).toBe('')
      expect(next).toBeTruthy()
      const project = doc.snapshot()
      project.files['index.html'] = next
      await doc.session.commit(project, doc.session.revision)
      return next as string
    }
    const before = await mount()
    const resized = await drag('调整右边界', (x, y) => [x - 120, y])
    const after = await mount()
    expect(after.width).toBeCloseTo(120)
    expect(after.height).toBeGreaterThan(before.height)
    expect(after.x).toBeCloseTo(before.x)
    const cx = after.x + after.width / 2, cy = after.y + after.height / 2
    await drag('旋转所选元素', (x, y) => [cx - (y - cy), cy + (x - cx)])
    expect((await doc.history('undo')).files['index.html']).toBe(resized)
    expect((await doc.history('undo')).files['index.html']).toBe(source)
    await doc.history('redo')
    await doc.history('redo')
    const saved = (await doc.save()).files['index.html'] as string
    expect(saved).not.toContain('glx-resize')
    await page.setContent(saved)
    expect(await target.evaluate(el => getComputedStyle(el).rotate)).toBe('90deg')
    expect((await target.boundingBox())!.height).toBeCloseTo(after.width)
    await page.mouse.click(cx, cy)
    expect(await target.getAttribute('data-hit')).toBe('1')
    expect(await page.locator('button').last().getAttribute('style')).toBeNull()
  } finally { await browser.close() }
}, 20000)
