// @vitest-environment node
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'

it('types directly at the slide context-menu point and saves only the typed text after undo and redo', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import './src/renderer/styles/globals.css'
    import { mountCurrentCourseBrowserHarness, useEditorStore } from './tests/helpers/currentCourseBrowserHarness'
    import { createV10StoreHost, deferred } from './tests/helpers/courseV10StoreHost'
    import { createBlankCourseProjectV10 } from './src/core/course/createCourseProjectV10'
    import { plainDocumentText } from './src/shared/document/content'
    export async function mount() {
      const project = createBlankCourseProjectV10(), host = await createV10StoreHost(project, undefined, false)
      const mounted = await mountCurrentCourseBrowserHarness(document.getElementById('editor'), host.api)
      const insertion = deferred()
      host.controls.before = () => insertion.promise
      const state = useEditorStore.getState
      const text = project => {
        const ids = project.instances[project.rootIds[0]].childIds
        return ids.map(id => plainDocumentText(project.instances[id].data.content))
      }
      return {
        confirm: insertion.resolve,
        text: () => text(host.model().project),
        undo: () => state().undo(), redo: () => state().redo(),
        async saved() {
          await host.api.save(host.first.documentId, 'insert.glx')
          return text(host.driver.load(host.disk.get('insert.glx')).project)
        },
        dispose: mounted.dispose
      }
    }
  ` }, platform: 'browser', bundle: true, write: false, outfile: 'insert.js', format: 'iife', globalName: 'Slide',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent' })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/insert', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><div id="editor" style="position:absolute;inset:0;display:grid"></div>' }))
    await page.goto('http://localhost/insert')
    for (const file of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: file.text })
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text })
    await page.evaluate(async () => { (window as any).slide = await (window as any).Slide.mount() })
    const stage = page.getByTestId('canvas-stage')
    const box = (await stage.boundingBox())!
    const x = box.x + box.width / 3, y = box.y + box.height / 3
    await page.mouse.click(x, y, { button: 'right' })
    await page.getByRole('menuitem', { name: '在此插入文字' }).click()
    const text = () => page.evaluate(() => (window as any).slide.text())
    const editor = page.locator('[data-component-professional-editor]')
    // Type when the box first appears, without waiting for Main or for focus.
    await page.locator('[data-text-component-content]:visible, [data-component-professional-editor] .ProseMirror:visible').first().waitFor()
    await page.keyboard.press('a')
    expect(await text()).toEqual([])
    await page.evaluate(() => (window as any).slide.confirm())
    await expect.poll(text).toEqual(['a'])
    await expect.poll(() => editor.locator('.ProseMirror:focus').count()).toBe(1)
    const placed = (await editor.boundingBox())!
    expect(Math.abs(placed.x - x)).toBeLessThan(2)
    expect(Math.abs(placed.y - y)).toBeLessThan(2)
    await page.keyboard.insertText('夏季开放日')
    await page.keyboard.press('Control+Enter')
    await expect.poll(text).toEqual(['a夏季开放日'])
    await page.evaluate(() => (window as any).slide.undo())
    expect(await text()).not.toContain('a夏季开放日')
    await page.evaluate(() => (window as any).slide.redo())
    expect(await page.evaluate(() => (window as any).slide.saved())).toEqual(['a夏季开放日'])
    await page.evaluate(() => (window as any).slide.dispose())
  } finally { await browser.close() }
}, 30_000)
