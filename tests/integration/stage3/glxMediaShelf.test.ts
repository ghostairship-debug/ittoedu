// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { renderGlxSource } from '../../../src/main/workbench/glx/GlxPreview'
import { glxPreviewHtmlResponse } from '../../../src/main/workbench/glx/GlxPreviewProtocol'
import { launchTestChromium } from '../../helpers/launchTestChromium'

// Twelve seconds of silent mono PCM. The playback clock is Chromium's own.
function silence() {
  const data = Buffer.alloc(44 + 12 * 8000, 128)
  data.write('RIFF', 0)
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(8000, 24)
  data.writeUInt32LE(8000, 28)
  data.writeUInt16LE(1, 32)
  data.writeUInt16LE(8, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}

const host = `
  import { createRoot } from 'react-dom/client'
  import { GlxMediaShelf, GlxMediaSlot } from './src/renderer/glx/GlxMediaShelf'
  const root = createRoot(document.querySelector('main'))
  const files = Object.fromEntries(Object.entries(window.files).map(([path, text]) =>
    [path, Uint8Array.from(atob(text), c => c.charCodeAt(0))]))
  window.desktopAPI = { glx: async ({path, pageId, baseRevision}) =>
    'https://glx.invalid/' + path + '?page=' + pageId + '&rev=' + baseRevision }
  window.visit = ({pageId, playing, revision, path}) => {
    const global = path === 'song.wav' ? { layer: 'front', mode: 'except', pageIds: ['c'] } : undefined
    const project = { canvas: { blocks: [{id:'media', pageId:'a', path, global}] }, files: {...files, 'a.html': String(revision)} }
    root.render(<GlxMediaShelf project={project}>
      <section key={pageId} data-page={pageId} data-revision={revision}>
        {pageId !== 'c' && <GlxMediaSlot path={path} pageId={pageId} blockId="media" owner playing={playing}
          documentId="doc" epoch="epoch" baseRevision={revision} project={project} onError={console.error}/>}
      </section>
    </GlxMediaShelf>)
  }
`

it('keeps one global player across adjacent page mounts and pauses only players that were running', async () => {
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  const files = { 'song.wav': silence(), 'clip.webm': await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm') }
  const project: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'demo', title: '连续播放', entry: 'a.html', exportPolicy: 'safe' },
    deck: { pages: ['a', 'b', 'c'].map(id => ({ id, path: id + '.html', title: id, width: 960, height: 540 })), toc: [] },
    canvas: { blocks: [], states: [], cameras: [] }, bindings: { links: [] }, files,
  }
  const loads: string[] = []
  await page.route('https://glx.invalid/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1)
    loads.push(path)
    const html = await renderGlxSource(project, path, { renderOffice: async () => '', mediaUrl: () => { throw Error(path) } })
    const response = glxPreviewHtmlResponse(html, 'GET')
    await route.fulfill({ headers: Object.fromEntries(response.headers), body: await response.text() })
  })
  const script = await build({ stdin: { contents: host, loader: 'tsx', resolveDir: process.cwd() },
    outdir: 'in-memory', write: false, bundle: true, platform: 'browser', jsx: 'automatic' })
  await page.setContent('<main></main>')
  await page.evaluate(f => { Object.assign(window, { files: f }) },
    Object.fromEntries(Object.entries(files).map(([name, data]) => [name, data.toString('base64')])))
  await page.addScriptTag({ content: script.outputFiles[0].text })
  const visit = async (pageId: string, revision: number, playing = true, path = 'song.wav') => {
    await page.evaluate(data => Reflect.get(window, 'visit')(data), { pageId, revision, playing, path })
    await page.locator('section[data-page="' + pageId + '"][data-revision="' + revision + '"]').waitFor({ state: 'attached' })
  }
  const player = page.frameLocator('iframe').locator('audio,video')
  const paused = () => player.evaluate(el => (el as HTMLMediaElement).paused)
  await visit('c', 1)
  expect(loads).toEqual([])
  await visit('a', 1)
  expect(await paused()).toBe(true)
  await player.evaluate(async el => {
    const media = el as HTMLMediaElement
    media.onpause = () => media.dataset.pauses = String(Number(media.dataset.pauses || 0) + 1)
    media.currentTime = 2
    await media.play()
  })
  await visit('b', 1)
  await visit('b', 2)
  expect(await paused()).toBe(false)
  expect(await player.getAttribute('data-pauses')).toBeNull()
  expect(await player.evaluate(el => (el as HTMLMediaElement).currentTime)).toBeGreaterThanOrEqual(2)
  await visit('c', 2)
  await expect.poll(paused).toBe(true)
  await visit('a', 3)
  await expect.poll(paused).toBe(false)
  expect(await player.getAttribute('data-pauses')).toBe('1')
  expect(loads).toEqual(['song.wav'])
  await visit('a', 4, true, 'clip.webm')
  await page.frameLocator('iframe').locator('video').evaluate(async el => {
    const video = el as HTMLVideoElement
    video.loop = true
    video.muted = true
    await video.play()
  })
  await visit('a', 5, false, 'clip.webm')
  await expect.poll(paused).toBe(true)
  await visit('a', 6, true, 'clip.webm')
  await expect.poll(paused).toBe(false)
  await player.evaluate(el => (el as HTMLMediaElement).pause())
  await visit('a', 7, false, 'clip.webm')
  await visit('a', 8, true, 'clip.webm')
  await player.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await paused()).toBe(true)
  expect(loads).toEqual(['song.wav', 'clip.webm'])
}, 20000)
