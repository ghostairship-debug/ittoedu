// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../../src/core/delivery'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { launchTestChromium } from '../../helpers/launchTestChromium'

const path = 'motion.webm'
const media = { autoplay: true, loop: true, muted: true, controls: false, volume: .27, playbackRate: 1.5, fit: 'cover' as const }
async function fixture(): Promise<ProjectData> {
  const pages = ['a','b','c'].map(id => ({ id, path: id + '.html', title: id, width: 900, height: 600 }))
  return {
    manifest: { schemaVersion: 2, projectId: 'film', title: '影片', entry: 'a.html', exportPolicy: 'safe' },
    deck: { pages, toc: [{ pageIds: ['a','b','c'] }], navigation: 'authored' }, bindings: { links: [] },
    canvas: { blocks: [{ id: 'intro', pageId: 'b', path, name: '开场', shared: true, global: { layer: 'back', mode: 'only', pageIds: ['b','c'] },
      frame: { x: 0, y: 0, w: 350, h: 220, z: 1 }, media, clip: { start: .4, end: .9 }, captions: 'intro.vtt' }], cameras: [], states: [] },
    files: { 'a.html': '<p>A</p>', 'b.html': '<p>B</p>', 'c.html': '<p>C</p>', 'intro.vtt': 'WEBVTT\n\n00:00:00.300 --> 00:00:00.900\n开场\n',
      [path]: await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm') },
  }
}

it('honours one visible autoplay, loop, captions, volume, rate and fit across pages without starting a hidden track', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  await page.setContent((await compileDelivery(await fixture())).html)
  const video = page.locator('video')
  const go = (id: string) => page.evaluate(id => Reflect.get(window, 'reader').go(id), id)
  expect(await video.count()).toBe(1)
  await expect.poll(() => video.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeCloseTo(.4, 2)
  const paused = () => video.evaluate(v => (v as HTMLVideoElement).paused)
  expect(await paused()).toBe(true)
  await video.evaluate(el => {
    const v = el as HTMLVideoElement
    v.onpause = () => { v.dataset.paused = 'yes' }
    v.onseeked = () => { if (!v.paused && v.currentTime < .45) v.dataset.looped = 'yes' }
  })
  await go('b')
  await expect.poll(paused).toBe(false)
  await expect.poll(() => video.getAttribute('data-looped')).toBe('yes')
  await go('c')
  expect(await video.getAttribute('data-paused')).toBeNull()
  expect(await video.evaluate(el => {
    const v = el as HTMLVideoElement
    return [v.controls, v.loop, v.muted, v.volume, v.playbackRate, v.style.objectFit, v.textTracks[0].cues?.[0].startTime]
  })).toEqual([false, true, true, .27, 1.5, 'cover', .3])
  await go('a')
  await expect.poll(paused).toBe(true)
  await go('b')
  await expect.poll(paused).toBe(false)
  await video.evaluate(v => (v as HTMLVideoElement).pause())
  await go('a')
  await go('c')
  expect(await paused()).toBe(true)
}, 20000)

it('auditions the selected placement in isolation and flags a shortened source without changing its clip', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4000)
  const project = await fixture()
  project.canvas.blocks[0].clip!.end = 500
  const html = await renderGlxSource(project, path, { pageId: 'b', blockId: 'intro',
    renderOffice: async () => '', mediaUrl: () => { throw Error('no external data') } })
  const host = await build({ stdin: { contents: `
    import { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { GlxMediaEditor } from './src/renderer/glx/GlxMediaEditor'
    const project = window.project
    project.files['motion.webm'] = new Uint8Array()
    window.desktopAPI = { glx: async () => window.source }
    window.changes = []
    function Track() {
      const [block, setBlock] = useState(project.canvas.blocks[0])
      return <GlxMediaEditor block={block} project={{...project, canvas:{...project.canvas,blocks:[block]}}}
        pageId="b" scope={{documentId:'doc',epoch:'epoch',baseRevision:window.changes.length}}
        onEdit={async ops => { window.changes.push(...ops); setBlock({...block,...ops[0].patch}) }} onError={console.error} />
    }
    createRoot(document.querySelector('main')).render(<Track />)
  `, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  await page.setContent('<details open><summary>属性</summary><main></main></details>')
  await page.evaluate(data => Object.assign(window, data) && undefined, {
    source: 'data:text/html;base64,' + Buffer.from(html).toString('base64'), project: { ...project, files: { 'intro.vtt': '' } },
  })
  await page.addScriptTag({ content: host.outputFiles[0].text })
  expect(await page.getByRole('alert').innerText()).toContain('出点超出')
  const paused = () => page.frameLocator('iframe').locator('video').evaluate(v => (v as HTMLVideoElement).paused)
  expect(await paused()).toBe(true)
  await page.getByRole('button', { name: '试听 开场' }).click()
  await expect.poll(paused).toBe(false)
  expect(await page.evaluate(() => Reflect.get(window, 'changes'))).toEqual([])
  const player = page.frameLocator('iframe').locator('video')
  await player.evaluate(el => el.setAttribute('data-own', 'yes'))
  await page.getByLabel('播放倍速').selectOption('2')
  await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).playbackRate)).toBe(2)
  expect(await player.getAttribute('data-own')).toBe('yes')
  await page.locator('summary').click()
  await expect.poll(paused).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'changes'))).toEqual([
    { op: 'block.update', blockId: 'intro', patch: { media: { ...media, playbackRate: 2 } } },
  ])
}, 20000)

it('previews an uncut source, references its interval and detaches only the edited subtitle in one write', async () => {
  const project = await fixture(), block = project.canvas.blocks[0]
  project.canvas.blocks.push({ ...block, id: 'second', name: '重播' })
  const html = await renderGlxSource(project, path, { pageId: 'b', editing: true,
    renderOffice: async () => '', mediaUrl: () => { throw Error('no external data') } })
  const host = await build({ stdin: { contents: `
    import { createRoot } from 'react-dom/client'
    import { GlxMediaClip } from './src/renderer/glx/GlxMediaClip'
    import { GlxAiDocument } from './src/renderer/glx/useGlxAiFocus'
    import { workbenchSelection } from './src/renderer/workbench/SelectionContextController'
    const project = window.project
    project.files['motion.webm'] = new Uint8Array()
    window.desktopAPI = { glx: async input => { if (input.blockId) throw Error('unexpected cropped player'); return window.source } }
    window.writes = []
    window.focused = () => workbenchSelection.getGlxFocus('doc')
    const root = createRoot(document.querySelector('main'))
    window.renderClip = (revision, text) => root.render(<GlxAiDocument.Provider value="doc">
      <GlxMediaClip blockId="intro" project={text ? { ...project, files: { ...project.files, 'intro.vtt': text } } : project} active={true}
        pageId="b" scope={{documentId:'doc',epoch:'e',baseRevision:revision}}
        onWrite={async (...args) => window.writes.push(args)} onDirtyChange={() => {}} />
    </GlxAiDocument.Provider>)
    window.renderClip(3)
  `, loader: 'tsx', resolveDir: process.cwd() }, outdir: 'memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(5000)
  await page.setContent('<main style="width:960px;height:620px"></main>')
  await page.evaluate(data => Object.assign(window, data) && undefined, {
    source: 'data:text/html;base64,' + Buffer.from(html).toString('base64'), project: { ...project, files: { 'intro.vtt': project.files['intro.vtt'] } },
  })
  for (const file of host.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    if (file.path.endsWith('.js')) await page.addScriptTag({ content: file.text })
  }
  const player = page.frameLocator('iframe').locator('video')
  expect((await page.locator('iframe').boundingBox())!.height).toBeGreaterThan(300)
  const current = () => player.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(current).toBeCloseTo(.4, 2)
  await page.getByLabel('原片播放头').press('Home')
  await expect.poll(current).toBeCloseTo(0, 2)
  await page.getByLabel('入点（秒）').fill('0.2')
  await page.getByLabel('播放倍速').selectOption('2')
  await page.getByRole('button', { name: '预览片段' }).click()
  await expect.poll(current).toBeCloseTo(.9, 2)
  expect(await player.evaluate((v: HTMLVideoElement) => v.paused && v.playbackRate)).toBe(2)
  expect(await page.evaluate(() => Reflect.get(window, 'focused')())).toMatchObject({
    kind: 'media', blockId: 'intro', sourcePath: path, range: expect.stringMatching(/0:00.200–0:00.900.*2 倍速.*开场.*仅含时间和文本/),
  })
  const raw = '<i>新的开场</i> &amp; &lt;题名&gt;'
  await page.getByLabel('第 1 条字幕').fill(raw)
  await page.getByRole('button', { name: '0:00.300 – 0:00.900' }).click()
  await expect.poll(() => page.locator('.glx-clip-screen output').textContent()).toBe('新的开场 & <题名>')
  expect(await page.evaluate(() => Reflect.get(window, 'focused')())).toMatchObject({
    range: expect.stringContaining('新的开场 & <题名>'),
  })
  await page.getByLabel('字幕偏移（秒）').fill('0.1')
  const apply = page.getByRole('button', { name: '应用到工程' })
  await apply.click()
  const prompt = page.getByRole('dialog', { name: '选择修改范围' })
  await prompt.getByText('取消').click()
  const writes = () => page.evaluate(() => Reflect.get(window, 'writes'))
  expect(await writes()).toEqual([])
  expect(await page.getByLabel('第 1 条字幕').inputValue()).toBe(raw)
  await apply.click()
  await prompt.getByRole('button', { name: '只改此处' }).click()
  await expect.poll(writes).toEqual([[[{ path: 'intro-copy.vtt', after: 'WEBVTT\n\n00:00:00.400 --> 00:00:01.000\n' + raw + '\n' }], 3, [
    { op: 'block.trim', blockId: 'intro', clip: { start: .2, end: .9 } },
    { op: 'block.update', blockId: 'intro', patch: { media: { ...media, playbackRate: 2 }, captions: 'intro-copy.vtt' } },
  ]]])
  const next = 'WEBVTT\n\n00:00.100 --> 00:00.500\n更新文本\n'
  await page.evaluate(text => Reflect.get(window, 'renderClip')(4, text + '\n00:00.500 --> 00:00.900\n第二句\n'), next)
  const pending = page.getByLabel('第 2 条字幕')
  await pending.fill('手改内容')
  await page.evaluate(text => Reflect.get(window, 'renderClip')(5, text), next)
  await page.getByRole('alert').waitFor()
  expect(await pending.inputValue()).toBe('手改内容')
  expect(await apply.isDisabled()).toBe(true)
  await page.getByRole('button', { name: '放弃修改' }).click()
  await pending.waitFor({ state: 'detached' })
  expect(await writes()).toHaveLength(1)
  expect(errors).toEqual([])
}, 20000)
