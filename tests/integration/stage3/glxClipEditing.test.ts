// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { launchTestChromium } from '../../helpers/launchTestChromium'

it('shares the GLX clip draft across split, reorder, still, caption, preview and undo', async () => {
  const path = 'motion.webm'
  const original = await readFile('tests/fixtures/r18CommonTasks/materials/' + path)
  const project: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'clip', title: '剪辑', entry: 'a.html', exportPolicy: 'safe' },
    deck: { pages: [{ id: 'a', path: 'a.html', title: '演示', width: 900, height: 600 }], toc: [], navigation: 'authored' },
    bindings: { links: [] }, canvas: { blocks: [{ id: 'clip', pageId: 'a', path, shared: true,
      frame: { x: 0, y: 0, w: 350, h: 220, z: 1 }, clip: { start: .1, end: .9 } }], cameras: [], states: [] },
    files: { 'a.html': '<p>A</p>', [path]: original },
  }
  const source = await renderGlxSource(project, path, { pageId: 'a', editing: true,
    renderOffice: async () => '', mediaUrl: () => { throw Error('no external data') } })
  const host = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import { GlxMediaClip } from './src/renderer/glx/GlxMediaClip'
    import { elementCards } from './src/renderer/workbench/elementCards/elementCardController'
    const open = elementCards.openStudio.bind(elementCards)
    elementCards.openStudio = (label, describe, read) => {
      window.evidence = async () => {
        describe('local-test', '核对这句字幕')
        const { images, audio, instruction } = await read()
        return { images: images?.map(i => i.mimeType), audio: !!audio, instruction }
      }
      return open(label, describe, read)
    }
    window.project.files['motion.webm'] = Uint8Array.from(atob(window.bytes), c => c.charCodeAt(0))
    window.desktopAPI = { glx: async () => window.source, execution: {} }
    window.writes = []
    createRoot(document.querySelector('main')).render(<GlxMediaClip blockId="clip" project={window.project} active
      pageId="a" scope={{documentId:'doc',epoch:'e',baseRevision:2}}
      onReplace={async () => { window.replacements = (window.replacements ?? 0) + 1 }}
      onWrite={async (...args) => window.writes.push(args)} onDirtyChange={() => {}} />)
  `, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1230, height: 720 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main style="height:690px;width:1210px"></main>' }))
  await page.goto('https://localhost/')
  await page.evaluate(data => Object.assign(window, data) && undefined, {
    source: 'data:text/html;base64,' + Buffer.from(source).toString('base64'), bytes: original.toString('base64'),
    project: { ...project, files: { 'a.html': project.files['a.html'] } },
  })
  for (const file of host.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
  }
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.locator('.media-assistant textarea').waitFor()
  const slider = page.getByLabel('原片播放头')
  await expect.poll(() => slider.isEnabled()).toBe(true)
  await slider.evaluate((el: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '.5')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('分割')
  await page.getByLabel('播放倍速').selectOption('2')
  await press('前移片段')
  await press('当前帧设为封面')
  await page.getByAltText('当前封面').waitFor()
  await press('添加字幕')
  await page.getByLabel('第 1 条字幕').fill('手动字幕')
  const evidence = await page.evaluate(() => Reflect.get(window, 'evidence')())
  expect(evidence).toMatchObject({ images: ['image/jpeg', 'image/jpeg', 'image/jpeg'], audio: false })
  expect(evidence.instruction).toContain('手动字幕')
  expect(evidence.instruction).not.toContain('base64')
  await press('预览成片')
  await page.locator('video[aria-label=成片预览]').waitFor()
  await press('返回原片')
  await press('撤销')
  expect(await page.getByLabel('第 1 条字幕').inputValue()).toBe('新字幕')
  await press('重做')
  await press('应用到工程')
  const writes = await page.evaluate(() => Reflect.get(window, 'writes'))
  expect(writes).toHaveLength(1)
  expect(writes[0][0][0].after).toContain('手动字幕')
  const media = writes[0][2].find((op: { op: string }) => op.op === 'block.update').patch.media
  expect(media.poster).toMatch(/^data:image\/jpeg;base64,/)
  expect(media.timeline.segments).toMatchObject([{ start: .5, end: .9, rate: 2 }, { start: .1, end: .5, rate: 1 }])
  await press('替换视频')
  expect(await page.evaluate(() => Reflect.get(window, 'replacements'))).toBe(1)
  expect(errors).toEqual([])
}, 30000)
