// @vitest-environment node
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { VideoExportRequest } from '../../src/shared/workbench/videoExport'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { filmModule } from '../../src/main/workbench/htmlImport/filmModule'
import { packageHtmlModules } from '../../src/main/workbench/htmlImport/packagedModules'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { playbackShell } from '../../src/main/workbench/video/playbackShell'
import { videoClockSource } from '../../src/main/workbench/video/videoClock'
import { listenVideoAudio } from '../../src/main/workbench/video/videoAudio'
import { readFilmAudio } from '../../src/main/workbench/execution/filmRead'
import { movieSourceTimes } from '../../src/main/workbench/execution/movieSourceTimes'
import { observeWork } from '../../src/main/workbench/execution/hostObserveService'
import { prepareVideo, parallelSegmentCount } from '../../src/main/workbench/video/exportVideo'
import * as videoAudio from '../../src/main/workbench/video/videoAudio'
import { muxVideo } from '../../src/main/workbench/video/videoEncoder'

function page(html = '') {
  const { window } = new JSDOM('<!doctype html><body>' + html, { runScripts: 'outside-only' })
  onTestFinished(() => window.close())
  Object.defineProperty(window.document, 'timeline', { value: {} })
  window.document.getAnimations = () => []
  window.eval('window.Animation = class {}')
  window.HTMLMediaElement.prototype.pause = vi.fn()
  window.requestAnimationFrame = cb => { queueMicrotask(() => cb(0)); return 1 }
  window.cancelAnimationFrame = vi.fn()
  const film = window.eval(filmModule().replace('export const film = ', '')) as
    (duration: number, draw: (time: number, progress: number) => void, options?: { width: number; height: number; fps: number; renderMode: string }) => void
  return { win: window, doc: window.document, film }
}

const portrait = { width: 36, height: 64, fps: 24, renderMode: 'canvas' }

it('宿主先接管时钟，等待图片和声音元数据后继续同一画面，无内嵌控制条或缩放', async () => {
  const { win, doc, film } = page('<img src="still.png"><audio src="line.wav" data-at="2" data-volume=".3" data-muted></audio>')
  Reflect.set(win, Symbol.for('guoling.preview.hostClock'), true)
  const audio = doc.querySelector('audio')!
  audio.play = vi.fn().mockResolvedValue(undefined)
  win.requestAnimationFrame = vi.fn(() => 1)
  const draw = vi.fn()
  film(8, draw, portrait)
  const stage = Reflect.get(win, Symbol.for('guoling.playback.stage'))
  const clock = Reflect.get(win, Symbol.for('guoling.playback.controller'))
  expect(stage).toMatchObject({ ...portrait, duration: 8, clockReady: true, assetsReady: false })
  expect(doc.querySelector('[data-guoling-player]')).toBeNull()
  expect(doc.head.textContent).not.toContain('scale:')
  expect(draw).toHaveBeenCalledWith(0, 0)
  expect(clock.playing()).toBe(false)
  const update = vi.fn(), release = clock.subscribe(update)
  clock.seek(3)
  doc.images[0].dispatchEvent(new win.Event('load'))
  await Promise.resolve()
  expect(stage.assetsReady).toBe(false)
  audio.dispatchEvent(new win.Event('loadedmetadata'))
  await stage.waitAssetsReady()
  expect(stage.assetsReady).toBe(true)
  expect(draw).toHaveBeenLastCalledWith(3, 3 / 8)
  expect(audio.play).not.toHaveBeenCalled()
  clock.play()
  expect(audio.play).toHaveBeenCalledOnce()
  expect(audio.currentTime).toBeCloseTo(1)
  expect(audio.volume).toBe(.3)
  expect(audio.muted).toBe(true)
  clock.pause()
  expect(audio.pause).toHaveBeenCalledOnce()
  expect(update).toHaveBeenCalled()
  release()
  update.mockClear()
  clock.seek(100)
  expect(clock.position()).toBe(8)
  expect(update).not.toHaveBeenCalled()
})

it('素材永不响应时，导出使用真实超时结束等待且不冒充成功', async () => {
  const { win, film } = page('<img src="pending.png">')
  let expire!: () => void
  vi.spyOn(win, 'setTimeout').mockImplementation((fn, ms) => {
    if (ms === 5000) expire = fn as () => void
    return 1
  })
  win.eval(videoClockSource())
  film(2, () => {})
  const stage = Reflect.get(win, Symbol.for('guoling.playback.stage'))
  expire()
  await stage.waitAssetsReady()
  expect(stage).toMatchObject({ clockReady: true, assetsReady: false, fps: 30 })
})

it('只在调用 film 后装载底栏，暂停、拖动、继续和片尾重播共用画面时间', () => {
  const { win, doc, film } = page('<canvas></canvas>')
  const screen = doc.querySelector('canvas')!
  const clicked = vi.fn()
  screen.onclick = clicked
  screen.click()
  expect(clicked).toHaveBeenCalledOnce()
  expect(doc.querySelector('[data-guoling-player]')).toBeNull()
  let now = 0, next: FrameRequestCallback | undefined
  win.requestAnimationFrame = cb => { next = cb; return 1 }
  win.cancelAnimationFrame = () => { next = undefined }
  vi.spyOn(win.performance, 'now').mockImplementation(() => now)
  const draw = vi.fn()
  film(80, draw)
  next!(0)
  next!(now = 3000)
  expect(draw).toHaveBeenLastCalledWith(3, 3 / 80)
  const root = doc.querySelector('[data-guoling-player]')!.shadowRoot!
  const controls = root.getElementById('controls')!
  const seek = root.getElementById('seek') as HTMLInputElement
  const play = root.getElementById('play')!
  expect(root.querySelector('style')!.textContent).toContain('bottom:calc(')
  expect(root.getElementById('time')!.textContent).toBe('0:03 / 1:20')
  screen.click()
  expect(next).toBeUndefined()
  expect(play.getAttribute('aria-label')).toBe('播放')
  expect(controls.classList.contains('show')).toBe(true)
  now += 10000
  seek.dispatchEvent(new win.PointerEvent('pointerdown', { pointerId: 5, bubbles: true, composed: true }))
  seek.value = '56.5'
  seek.dispatchEvent(new win.Event('input'))
  expect(draw).toHaveBeenLastCalledWith(56.5, 56.5 / 80)
  win.dispatchEvent(new win.PointerEvent('pointerup', { pointerId: 5 }))
  seek.click()
  controls.click()
  expect(next).toBeUndefined()
  play.click()
  expect(play.getAttribute('aria-label')).toBe('暂停')
  next!(now += 500)
  expect(draw).toHaveBeenLastCalledWith(57, 57 / 80)
  next!(now += 23000)
  expect(play.getAttribute('aria-label')).toBe('重播')
  screen.click()
  expect(draw).toHaveBeenLastCalledWith(0, 0)
  expect(play.getAttribute('aria-label')).toBe('暂停')
})

it('播放手势同步重试被拦截的声轨，暂停时保留底栏，播放闲置后隐藏', async () => {
  const { win, doc, film } = page('<audio data-at="0" loop></audio>')
  const clip = doc.querySelector('audio')!
  Object.defineProperty(clip, 'duration', { value: 4 })
  clip.play = vi.fn().mockRejectedValueOnce(new win.DOMException('blocked', 'NotAllowedError')).mockResolvedValue(undefined)
  let tick!: FrameRequestCallback
  win.requestAnimationFrame = cb => { tick = cb; return 1 }
  let hide!: () => void
  vi.spyOn(win, 'setTimeout').mockImplementation((run, ms) => {
    if (ms === 1800) hide = run as () => void
    return 1
  })
  film(60, () => {})
  tick(0)
  await Promise.resolve()
  const root = doc.querySelector('[data-guoling-player]')!.shadowRoot!
  const bar = root.getElementById('controls')!
  hide()
  expect(bar.classList.contains('show')).toBe(true)
  const seek = root.getElementById('seek') as HTMLInputElement
  seek.value = '37'
  seek.dispatchEvent(new win.Event('input'))
  doc.body.click()
  expect(clip.play).toHaveBeenCalledTimes(2)
  expect(clip.currentTime).toBe(1)
  hide()
  expect(bar.classList.contains('show')).toBe(false)
  win.dispatchEvent(new win.Event('pointermove'))
  expect(bar.classList.contains('show')).toBe(true)
})

it('逐帧渲染只认宿主 step，静音审帧只画图，声音调度保留帧间起点', async () => {
  const { win, doc, film } = page('<audio data-at=".015"></audio>')
  win.eval(videoClockSource())
  const raf = vi.spyOn(win, 'requestAnimationFrame')
  const clock = Reflect.get(win, Symbol.for('guoling.export.clock'))
  const media = vi.fn(() => clock.time)
  Reflect.set(win, Symbol.for('guoling.export.audio'), { media })
  const draw = vi.fn()
  film(90, draw)
  expect(Reflect.get(win, Symbol.for('guoling.playback.duration'))).toBe(90)
  expect(doc.querySelector('[data-guoling-player]')).toBeNull()
  expect(raf).not.toHaveBeenCalled()
  for (const t of [0, 45, 90]) await clock.playbackRenderer()(t)
  expect(draw.mock.calls).toEqual([[0, 0], [45, .5], [90, 1]])
  expect(media).not.toHaveBeenCalled()
  await clock.playbackRenderer()(0)
  draw.mockClear()
  await clock.step(0)
  await clock.step(.04)
  expect(draw.mock.calls).toEqual([[0, 0], [.04, .04 / 90]])
  expect(media.mock.results[0].value).toBe(.015)
  expect(raf).not.toHaveBeenCalled()
})

it('原稿、离线页与独立播放页复用模块和底栏，保留作者的映射及普通网页', async () => {
  const source = '<script type="module">import {film} from "guoling/film";film(4, t => document.title=String(t))</script>'
  const packed = await packageHtmlModules(source)
  const bytes = await preparePortableHtml({ filename: 'film.html', text: source,
    closure: extractHtmlResources({ html: source, portableData: true }) }, [], { readerProfile: 'uncompressed' })
  const offline = new TextDecoder().decode(bytes)
  const url = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(offline)![1]).imports['guoling/film']
  expect(packed).toContain(url)
  expect(Buffer.from(url.split(',')[1], 'base64').toString()).toBe(filmModule())
  expect(await packageHtmlModules(packed)).toBe(packed)
  const custom = '<script type="importmap">{"imports":{"guoling/film":"./mine.js"}}</script>' + source
  expect(await packageHtmlModules(custom)).toBe(custom)
  const ordinary = '<button>下一步</button><script>const text="import guoling/film"</script>'
  expect(await packageHtmlModules(ordinary)).toBe(ordinary)
  const shell = playbackShell({ title: '演示', width: 640, height: 360, fps: 30, duration: 4, source: offline, stage: '{}' })
  expect(shell).toContain('#controls{position:fixed;bottom:calc(')
  expect(shell).toContain('safe-area-inset-bottom')
  expect(shell).not.toContain('safe-area-inset-top')
  expect(shell).toContain('controls.getBoundingClientRect().top')
})

it('只提取实际 film 回调时钟与 data-at 同起点表行，忽略遮蔽变量和模板', () => {
  const source = `<audio data-at="42" data-duration="2" data-video-track="speech"></audio>
    <script type="module">
    import { film as run } from "guoling/film"
    const lines = [[42, "对白"]]
    let T
    function cut() { if (T < 49 || T >= 52) return; paint() }
    function unrelated(T) { if(T > 60) wrong() }
    run(80, t => { T=t; if (t >= 40 && t < 47) show(); cut() })
    </script><template><script>broken(</script></template>`
  const { roots } = inspectHtmlSource(source)
  const find = (key: string) => movieSourceTimes(source, roots, [{ from: source.indexOf(key), to: source.indexOf(key) + key.length }])
  expect(find('show()')).toEqual([{ start: 40, end: 47, label: '时钟条件区间' }])
  expect(find('paint()')).toEqual([{ start: 49, end: 52, label: '时钟条件区间' }])
  expect(find('wrong()')).toEqual([])
  expect(find('对白')).toEqual([{ start: 42, end: 44, label: '表行与音轨同起点' }])
  const read = readFilmAudio(source, { audio: [42, 43] })
  expect(read).toContain('时钟条件区间 40–47 秒')
  expect(read).toContain('表行与音轨同起点 42–44 秒')
  expect(read).not.toContain('49–52')
})

// Keep the real preparation, render loop, virtual clock and observation
// service. Replace Electron's window/compositor and FFmpeg at their boundaries.
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), cpus: () => Array(8) }))
vi.mock('electron', () => ({ screen: { getPrimaryDisplay: () => ({ workAreaSize: {}, scaleFactor: 1 }) } }))
vi.mock('../../src/main/workbench/video/videoSource', () => ({
  captureVideoHtml: async (_host: unknown, snapshot: DocumentSnapshot) => snapshot.model.source,
  withCapturedVideo: (html: string, _signal: AbortSignal, capture: Parameters<typeof captureWindow>[1]) => captureWindow(html, capture),
}))
const streams = new Map<string, number[]>()
let encoding: (() => Promise<void>) | undefined
vi.mock('../../src/main/workbench/video/videoEncoder', async load => {
  const real = await load<typeof import('../../src/main/workbench/video/videoEncoder')>()
  return { ...real, muxVideo: vi.fn(), encodeVideo: async (...[input, file, signal, render]: Parameters<typeof real.encodeVideo>) => {
    const frames: number[] = []
    streams.set(path.basename(file), frames)
    await encoding?.()
    const capture: typeof render = write => render(async frame => { frames.push(frame[0]); await write(frame) })
    if (path.basename(file).startsWith('part-')) return real.encodeVideo(input, file, signal, capture)
    await capture(async () => {})
  } }
})

async function captureWindow(html: string, capture: (win: unknown, load: () => void, issues: string[]) => Promise<unknown>) {
  const { win, doc, film } = page(html)
  // jsdom has no layout viewport or scroll implementation.
  Object.defineProperty(doc, 'scrollingElement', { value: doc.documentElement })
  win.scrollTo = vi.fn()
  const client = Object.assign(new EventEmitter(), {
    attach() {},
    async sendCommand(name: string, params?: { source?: string }) {
      if (name === 'Page.addScriptToEvaluateOnNewDocument') win.eval(params!.source!)
    }
  })
  const main = {
    frames: [], get framesInSubtree(): unknown[] { return [this] },
    executeJavaScript: async (code: string) => win.eval(code)
  }
  type Size = { width: number; height: number }
  async function capturePage({ width, height }: Size) {
    const value = Number(doc.title)
    const pixels = Buffer.alloc(width * height * 4, value)
    const png = async (w: number, h: number) => sharp(pixels, { raw: { width, height, channels: 4 } })
      .extract({ left: 0, top: 0, width: w, height: h }).png().toBuffer()
    const full = await png(width, height)
    const cropped = await png(2, 2)
    return {
      isEmpty: () => false, getSize: () => ({ width, height }), toBitmap: () => pixels, toPNG: () => full,
      crop: (region: Size) => {
        expect(region).toEqual({ x: 1, y: 1, width: 2, height: 2 })
        return { getSize: () => ({ width: 2, height: 2 }), toBitmap: () => pixels.subarray(0, 16), toPNG: () => cropped }
      }
    }
  }
  const window = Object.assign(new EventEmitter(), {
    removeMenu() {}, setResizable() {}, setContentSize() {}, center() {},
    webContents: { debugger: client, mainFrame: main, capturePage, executeJavaScript: main.executeJavaScript }
  })
  let value = 0
  return capture(window, () => {
    if (!html.includes('no-clock')) film(90, seconds => {
      if (html.includes('bad-frame') && seconds >= 10) throw new Error('画面脚本异常')
      doc.title = html.includes('accumulate') ? String(++value) : html.includes('still') ? '0' : String(Math.floor(seconds * 10) % 100)
    }, html.includes('stateless') ? { ...portrait, renderMode: 'stateless' } : html.includes('portrait') ? portrait : undefined)
    client.emit('message', {}, 'Runtime.exceptionThrown', { exceptionDetails: { lineNumber: 2, columnNumber: 4, text: 'bad draw' } })
    client.emit('message', {}, 'Network.responseReceived', { response: { status: 404, url: 'https://example.invalid/missing.png' } })
  }, [])
}

const host = {} as DocumentHostService
const snapshot: DocumentSnapshot = {
  documentId: 'draft', epoch: 'e', revision: 3, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  binding: { kind: 'untitled', suggestedName: '动画.html' },
  model: { kind: 'text', source: '<audio data-at="51" data-video-track="speech"></audio>', resources: { assets: {}, components: {} } }
}
const settings: VideoExportRequest = { documentId: 'draft', epoch: 'e', revision: 3, requestId: 'movie',
  bindingVersion: null, format: 'mp4', width: 8, height: 4, mode: 'frames', duration: .2, fps: 24, audio: true }
const signal = new AbortController().signal

it.each(['mp4', 'webm'] as const)('%s 要求有声但实际 0 轨时，拒绝给出成功回执', async format => {
  await expect(prepareVideo(host, snapshot, { ...settings, format }, signal, tmpdir())).rejects.toMatchObject({
    name: 'UserFacingError', message: expect.stringContaining('未捕获到任何音轨'), suggestion: expect.stringContaining('guoling/film')
  })
  expect(muxVideo).not.toHaveBeenCalled()
})

it('不凭有限采样推断全片静止，长短无声画面均可导出', async () => {
  const still = { ...snapshot, model: { ...snapshot.model, source: '<p>still</p>' } }
  const input = { ...settings, duration: 2.1, audio: false }
  for (const [draft, duration] of [[still, .1], [still, 2.1], [snapshot, 2.1]] as const) {
    const movie = await prepareVideo(host, draft, { ...input, duration }, signal, tmpdir())
    try { expect(movie.hasAudio).toBe(false) } finally { await movie.dispose() }
  }
})

it('观察自动采用竖屏实际舞台，显式视口继续有效', async () => {
  const input = { host, snapshot: { ...snapshot, model: { ...snapshot.model, source: '<canvas id="portrait"></canvas>' } } }
  const result = await observeWork(input)
  expect(result).toMatchObject({ ...portrait, duration: 90 })
  expect(result.frames[0]).toMatchObject({ width: 36, height: 64 })
  expect((await observeWork({ ...input, width: 16, height: 10 })).frames[0]).toMatchObject({ width: 16, height: 10 })
})

it('观察长片时按实际片长取 PNG、裁剪、标记同像素帧，并传回异常和音轨事实', async () => {
  const input = { host, snapshot, width: 8, height: 4, duration: 30, times: [0, 50, 51], includeAudio: true,
    region: { x: 1, y: 1, width: 2, height: 2 } }
  const result = await observeWork(input)
  expect(result.duration).toBe(90)
  expect(result.frames.map(f => f.seconds)).toEqual([0, 50, 51])
  expect(result.frames.map(f => f.duplicateOf)).toEqual([undefined, 0, undefined])
  for (const frame of result.frames) {
    expect(frame.pixelHash).toMatch(/^[a-f0-9]{64}$/)
    expect(frame.url).toMatch(/^data:image\/png;base64,/)
    expect(await sharp(Buffer.from(frame.url.split(',')[1], 'base64')).metadata()).toMatchObject({ width: 2, height: 2 })
  }
  expect(result.errors).toEqual(['JS 3:5 bad draw', 'HTTP 404 https://example.invalid/missing.png'])
  expect(result.audio?.tracks).toMatchObject([{ at: 51, track: 'speech' }])
  expect(result.audio?.levels?.[2].sound).toBe('无法取样')
  const range = await observeWork({ host, snapshot, width: 8, height: 4, range: [40, 70], count: 3 })
  expect(range.frames.map(f => f.seconds)).toEqual([40, 55, 70])
  expect(range.audio).toBeUndefined()
  const statelessSnapshot = { ...snapshot, model: { ...snapshot.model, source: '<p>stateless</p>' } }
  const close = await observeWork({ host, snapshot: statelessSnapshot, width: 8, height: 4, times: [42.001, 42.002] })
  expect(close.frames.map(f => f.seconds)).toEqual([42.001, 42.002])
  expect(close.frames[1].duplicateOf).toBe(42.001)
  await expect(observeWork({ ...input, duration: 200, times: [91] })).rejects.toThrow('90 秒')
  const requested = Array.from({ length: 17 }, (_, i) => i + 1)
  expect((await observeWork({ ...input, times: requested })).frames.map(frame => frame.seconds)).toEqual(requested)
  await expect(observeWork({ ...input, times: [-1] })).rejects.toThrow('非负')
  await expect(observeWork({ ...input, region: { ...input.region, x: 7 } })).rejects.toThrow('region')
})

it('画面异常保留已取帧和失败时间，普通页面零秒观察不虚报片长', async () => {
  const observe = (source: string, times?: number[]) => observeWork({ host, times, width: 8, height: 4,
    snapshot: { ...snapshot, model: { ...snapshot.model, source } } })
  const partial = await observe('<canvas id="bad-frame"></canvas>', [1, 10, 20])
  expect(partial.frames.map(f => f.seconds)).toEqual([1])
  expect(partial.errors).toContain('10 秒取帧失败，画面脚本异常')
  const ordinary = await observe('<p>no-clock</p>')
  expect(ordinary.frames[0].seconds).toBe(0)
  expect(ordinary.duration).toBeUndefined()
  const draft = { host, width: 8, height: 4, selectTimes: () => [1, 2],
    snapshot: { ...snapshot, model: { ...snapshot.model, source: '<canvas id="no-clock"></canvas>' } } }
  expect((await observeWork(draft)).frames.map(f => f.seconds)).toEqual([0])
  const fallbackViews = ['top', 'mid', 'bottom']
  expect((await observeWork({ ...draft, fallbackViews })).frames.map(f => f.label)).toEqual(fallbackViews)
  const film = await observeWork({ ...draft, fallbackViews,
    snapshot: { ...snapshot, model: { ...snapshot.model, source: '<canvas id="portrait"></canvas>' } } })
  expect(film.frames.map(f => f.seconds)).toEqual([1, 2])
})

it('实测 PCM 能量与时间窗，静音和未测到声音分别报告', async () => {
  const frame = { executeJavaScript: async (code: string) => {
    if (code.includes('finish(')) return { audio: true, warnings: [] }
    if (!code.includes('"speech"') || code.includes('.read(0,')) return ''
    return Buffer.from(new Float32Array(19200).fill(.25).buffer).toString('base64')
  } } as Electron.WebFrameMain
  const [level, quiet] = await listenVideoAudio([frame], [42, 0], 60, signal)
  expect(level).toMatchObject({ from: 41.9, to: 42.1, measurement: { rms: .25, peak: .25, partial: false } })
  expect(quiet).toMatchObject({ sound: '混音静音', measurement: { peak: 0, rms: 0 } })
})

it.each(['accumulate', 'absolute', 'stateless'])('uses ordered pixels or real FFmpeg segments for %s film', async mode => {
  streams.clear()
  expect([1, 2, 4, 32].map(cores => parallelSegmentCount(900, cores))).toEqual([1, 1, 2, 3])
  const movie = await prepareVideo(host, { ...snapshot, model: { ...snapshot.model, source: '<p>' + mode + '</p>' } },
    { ...settings, duration: 6, fps: 10, audio: false }, signal, tmpdir())
  try {
    if (mode !== 'stateless') {
      expect([...streams.keys()]).toEqual(['picture.mp4'])
      if (mode === 'accumulate')
        expect(streams.get('picture.mp4')).toEqual(Array.from({ length: 60 }, (_, i) => i + 1))
      else
        expect(streams.get('picture.mp4')).toEqual(Array.from({ length: 60 }, (_, i) => i))
    } else {
      expect([...streams.keys()].sort()).toEqual(['part-0.mp4', 'part-1.mp4'])
      expect([...streams.get('part-0.mp4')!, ...streams.get('part-1.mp4')!]).toEqual(Array.from({ length: 60 }, (_, i) => i))
      expect(await readdir(path.dirname(movie.path))).toEqual(['picture.mp4'])
      const { FilePathSource, Input, MP4 } = await import('mediabunny')
      const file = new Input({ source: new FilePathSource(movie.path), formats: [MP4] })
      try { expect(await file.computeDuration()).toBeCloseTo(6, 2) } finally { file.dispose() }
    }
  } finally { await movie.dispose() }
})

it.each([false, true])('overlaps timed mixing and encoding and drains both before cleanup (cancel=%s)', async cancel => {
  const root = await mkdtemp(path.join(tmpdir(), 'overlap-'))
  const controller = new AbortController()
  const { promise: mixing, resolve: mix } = Promise.withResolvers<void>()
  const { promise: encodingStarted, resolve: start } = Promise.withResolvers<void>()
  encoding = async () => { start(); await mixing }
  const audio = vi.spyOn(videoAudio, 'writeVideoAudio').mockImplementationOnce(async (_frames, _file, _duration, signal) => {
    await encodingStarted
    mix()
    if (cancel) controller.abort(new Error('停止重叠导出'))
    signal?.throwIfAborted()
    return { audio: true, timedOnly: true, warnings: [] }
  })
  try {
    const movie = prepareVideo(host, snapshot, settings, controller.signal, root)
    if (cancel) await expect(movie).rejects.toThrow('停止重叠导出')
    else { const result = await movie; expect(result.hasAudio).toBe(true); await result.dispose() }
    expect(audio).toHaveBeenCalledOnce()
    expect(await readdir(root)).toEqual([])
  } finally { encoding = undefined; audio.mockRestore(); await rm(root, { recursive: true, force: true }) }
})
