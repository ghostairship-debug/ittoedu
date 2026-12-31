// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { videoExportSchema, type VideoExportRequest } from '../../src/shared/workbench/videoExport'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService, withVideoPlaybackPair } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { readDocumentFileVersion } from '../../src/main/workbench/documentJournal'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { filmModule } from '../../src/main/workbench/htmlImport/filmModule'
import { playbackAssetEdits } from '../../src/main/workbench/video/playbackAssets'
import { playbackShell } from '../../src/main/workbench/video/playbackShell'
import { videoStageSource } from '../../src/main/workbench/video/videoStage'
import { videoClockFrame, videoClockSource } from '../../src/main/workbench/video/videoClock'
import { videoAudioSource } from '../../src/main/workbench/video/videoAudio'

const spec = { width: 640, height: 360, duration: 1, fps: 30, audio: true } as const
const identity = { documentId: 'doc', epoch: 'epoch', revision: 3 }

function wav() {
  const bytes = Buffer.alloc(44 + 8000)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return 'data:audio/wav;base64,' + bytes.toString('base64')
}

describe('取景、混音播放和采音', () => {
  let browser: Awaited<ReturnType<typeof launchTestChromium>>
  beforeAll(async () => { browser = await launchTestChromium({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] }) })
  afterAll(async () => { await browser?.close() })

  it.each(['static', 'absolute'])('保留主画布的同级字幕和控件，显式选择才裁剪（%s）', async position => {
    const page = await browser.newPage({ viewport: spec })
    try {
      await page.setContent(`<style>body{margin:0}canvas{display:block}#caption{position:${position};bottom:80px}</style>
        <canvas width="640" height="288"></canvas><div id="caption">字幕</div><button>开始</button>`)
      const caption = page.locator('#caption')
      const before = await caption.boundingBox()
      expect(before).toBeTruthy()
      await page.evaluate(videoStageSource({}))
      expect(await caption.boundingBox()).toEqual(before)
      expect(await caption.isVisible()).toBe(true)
      expect(await page.locator('button').isVisible()).toBe(true)
      expect(await page.locator('canvas').boundingBox()).toMatchObject({ width: 640, height: 288 })
      await page.evaluate(videoStageSource({ hideSelector: 'button' }))
      expect(await page.locator('button').isVisible()).toBe(false)
      expect(await caption.isVisible()).toBe(true)
      await page.evaluate(videoStageSource({ stageSelector: 'canvas' }))
      expect(await caption.isVisible()).toBe(false)
      expect(await page.locator('canvas').boundingBox()).toMatchObject({ width: 640, height: 360 })
    } finally { await page.close() }
  })

  it('尊重作者的舞台与隐藏标记，保留舞台内的控件', async () => {
    const page = await browser.newPage()
    try {
      await page.setContent('<section data-video-stage><button>场内</button><i data-video-hide>隐藏</i></section><b>场外</b>')
      await page.evaluate(videoStageSource({}))
      expect(await page.locator('button').isVisible()).toBe(true)
      expect(await page.locator('i').isVisible()).toBe(false)
      expect(await page.locator('b').isVisible()).toBe(false)
    } finally { await page.close() }
  })

  it('混音页保留 film 定时 WAV 的 src 和相邻字幕，仅替换显式 mix-only 音源', async () => {
    const page = await browser.newPage()
    const url = wav()
    const module = 'data:text/javascript;base64,' + Buffer.from(filmModule()).toString('base64')
    const source = `<!doctype html><style>#caption{display:none} audio[src]+#caption{display:block}</style>
      <script type="importmap">{"imports":{"guoling/film":"${module}"}}</script>
      <audio data-at="0" src="${url}"></audio><div id="caption"></div>
      <audio data-video-mix-only data-at=".1" src="${url}"></audio>
      <script type="module">import { film } from 'guoling/film'
      film(1, t => document.getElementById('caption').textContent = '对白 ' + t)</script>`
    const edits = playbackAssetEdits(source, scanHtmlSource(source).tokens)
    expect([...edits.keys()]).toEqual([source.indexOf('<audio data-video-mix-only')])
    try {
      await page.setContent(playbackShell({ ...spec, title: '字幕', source, stage: videoStageSource({}), audioTrack: url }))
      const ready = await page.evaluate(() => Reflect.get(window, Symbol.for('guoling.playback.ready')))
      expect(ready).toMatchObject({ audio: true })
      const inner = page.frameLocator('#screen iframe')
      expect(await inner.locator('audio').first().getAttribute('src')).toBe(url)
      expect(await inner.locator('#caption').isVisible()).toBe(true)
      expect(await inner.locator('#caption').textContent()).toBe('对白 0')
      expect(await inner.locator('[data-video-mix-only]').getAttribute('src')).toBeNull()
      expect(await inner.locator('[data-video-mix-only]').evaluate(el => (el as HTMLAudioElement).duration)).toBe(.5)
    } finally { await page.close() }
  })

  it('按主时钟接回已移除 iframe 的 Web Audio，并采到最后一帧之后的定时对白', async () => {
    const page = await browser.newPage()
    try {
      const preload = videoClockSource(true) + ';' + videoAudioSource(1)
      await page.evaluate(preload)
      await page.evaluate(videoClockFrame(0))
      await page.evaluate(videoClockFrame(.25))
      await page.evaluate(() => document.body.appendChild(document.createElement('iframe')).id = 'scene')
      const child = page.frames()[1]
      await child.evaluate(preload)
      await child.evaluate(videoClockFrame(.25))
      const shared = await child.evaluate(() => {
        const key = Symbol.for('guoling.export.audio')
        const context = new AudioContext()
        const tone = context.createConstantSource()
        tone.offset.value = .25
        tone.connect(context.destination)
        tone.start()
        return Reflect.get(window, key).routed === Reflect.get(window.top!, key).routed
      })
      expect(shared).toBe(true)
      await page.evaluate(videoClockFrame(.5))
      await page.evaluate(() => document.getElementById('scene')!.remove())
      await page.evaluate((url) => {
        const clip = new Audio(url)
        clip.dataset.videoTrack = 'speech'
        setTimeout(() => void clip.play(), 490)
      }, wav())
      await page.evaluate(videoClockFrame(29 / 30))
      const result = await page.evaluate(async () => {
        const audio = Reflect.get(window, Symbol.for('guoling.export.audio'))
        const plan = await audio.finish()
        const data = atob(await audio.read(0, 48000))
        const pcm = new Float32Array(Uint8Array.from(data, x => x.charCodeAt(0)).buffer)
        return { plan, samples: [.15, .35, .55].map(t => pcm[Math.round(t * 96000)]) }
      })
      expect(result.samples).toEqual([0, .25, 0])
      expect(result.plan.speech[0].slice(0, 2)).toEqual([.99, 1])
    } finally { await page.close() }
  })

  it.each([true, false])('逐帧与实时模式都观察游离的 new Audio（逐帧 %s）', async frames => {
    const page = await browser.newPage()
    try {
      await page.evaluate(() => {
        const add = EventTarget.prototype.addEventListener
        EventTarget.prototype.addEventListener = function (...args) {
          if (this instanceof HTMLAudioElement && args[0] === 'playing') this.dataset.observed = 'yes'
          add.apply(this, args)
        }
      })
      if (frames) await page.evaluate(videoClockSource())
      await page.evaluate(videoAudioSource(1))
      expect(await page.evaluate(() => new Audio().dataset.observed)).toBe('yes')
    } finally { await page.close() }
  })
})

it('原视口和未指定取景都允许逐帧双件导出、换声和独立播放页', () => {
  for (const framing of [undefined, 'page', 'content']) {
    const input = { ...spec, ...identity, requestId: 'request', bindingVersion: null, mode: 'frames', framing }
    expect(videoExportSchema.safeParse({ ...input, format: 'mp4', alsoPlayback: true }).success).toBe(true)
    expect(videoExportSchema.safeParse({ ...input, format: 'mp4', replaceSound: true }).success).toBe(true)
    expect(videoExportSchema.safeParse({ ...input, format: 'playback-html' }).success).toBe(true)
  }
})

async function deliveryFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'stage2-video-'))
  const file = (name: string) => path.join(root, name)
  const draft: DocumentSnapshot = {
    ...identity, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
    binding: { kind: 'untitled', suggestedName: '动画.html' },
    model: { kind: 'text', source: '<canvas></canvas>', resources: { assets: {}, components: {} } },
  }
  const operations = new DocumentDeliveryOperationStore(file('receipts'))
  const controller = new AbortController()
  const dispose = vi.fn(async () => { await rm(file('render.tmp'), { force: true }) })
  const player = { bytes: Buffer.from('player'), sourcePaths: [], warnings: [], hasAudio: true }
  const playback = vi.fn(async (_signal: AbortSignal) => player)
  const buildVideo = vi.fn(async (_snapshot: DocumentSnapshot, input: VideoExportRequest, _signal: AbortSignal,
    render?: { paired?: boolean }) => {
    if (input.format === 'playback-html') return player
    await writeFile(file('render.tmp'), 'movie')
    return { path: file('render.tmp'), dispose, warnings: [], playback: render?.paired ? playback : undefined,
      captureStatus: () => draft.dirty ? 'draft' as const : 'saved' as const }
  })
  const service = new DocumentDeliveryService({
    documents: { read: async () => draft, withFileLease: async (_id, work) => work(() => draft),
      saveWithFact: async (_id, filename) => {
        await writeFile(filename!, draft.model.source)
        draft.binding = { kind: 'file', path: filename!, version: await readDocumentFileVersion(filename!, 'text'), bindingVersion: 1 }
        draft.dirty = false
        return { snapshot: draft, savedRevision: draft.revision }
      } },
    operations, authorize: async () => {}, resolveSaveDestination: async () => file('draft.html'),
    resolveExportDestination: async ({ suggestedName }) => file(suggestedName),
    buildHtml: async () => ({ bytes: Buffer.from('offline'), warnings: [] }),
    buildVideo, writer: workbenchExportWriter, signalForRun: () => controller.signal,
  })
  const request = (operationId: string) => ({ ...identity, runId: 'run', operationId, requestDigest: operationId })
  return { service, operations, draft, request, file, controller, buildVideo, playback, dispose,
    cleanup: () => rm(root, { recursive: true, force: true }) }
}

it('保存只交可编辑稿，随后按需导出的两件回执标识同一提交版', async () => {
  const { service, request, draft, buildVideo, cleanup } = await deliveryFixture()
  try {
    const saved = await service.save({ ...request('save'), baseRevision: draft.revision })
    expect(saved.status).toBe('saved')
    expect(await readFile(saved.path!, 'utf8')).toBe(draft.model.source)
    expect(buildVideo).not.toHaveBeenCalled()
    const expectedRevision = saved.savedRevision
    await withVideoPlaybackPair(async () => {
      const movie = await service.export({ ...request('video'), format: 'mp4', options: spec, expectedRevision })
      const player = await service.export({ ...request('page'), format: 'playback-html', expectedRevision })
      expect(movie.playbackSourceVersion).toBeTruthy()
      expect(player).toMatchObject({ status: 'written', playbackSourceVersion: movie.playbackSourceVersion })
    }, { submitted: true, paired: true })
    expect(buildVideo).toHaveBeenCalledTimes(1)
  } finally { await cleanup() }
})

it('普通离线网页不启动渲染，独立播放页不生成 MP4', async () => {
  const { service, request, buildVideo, file, cleanup } = await deliveryFixture()
  try {
    const reader = await service.export({ ...request('reader'), format: 'html-offline' })
    expect(await readFile(reader.path!, 'utf8')).toBe('offline')
    expect(buildVideo).not.toHaveBeenCalled()
    const page = await withVideoPlaybackPair(() => service.export({
      ...request('player'), format: 'playback-html', options: spec,
    }), { submitted: true, paired: false })
    expect(page).toMatchObject({ status: 'written', format: 'playback-html', video: { framing: 'page' } })
    expect(await readFile(page.path!, 'utf8')).toBe('player')
    expect(buildVideo.mock.calls.map(([, input]) => input.format)).toEqual(['playback-html'])
    expect((await readdir(file('.'))).some(name => name.endsWith('.mp4'))).toBe(false)
  } finally { await cleanup() }
})

it.each(['成功', '失败', '取消'])('同版整页配对共用一次采集，第二件%s都保留首件回执', async outcome => {
  const { service, request, operations, playback, buildVideo, dispose, controller, cleanup } = await deliveryFixture()
  try {
    const first = { ...request('movie'), format: 'mp4', options: { ...spec, framing: 'page' } } as const
    const second = { ...request('player'), format: 'playback-html' } as const
    if (outcome === '失败') playback.mockRejectedValueOnce(new Error('播放页装配失败'))
    if (outcome === '取消') playback.mockImplementationOnce(async signal => {
      controller.abort(new Error('已取消播放页'))
      throw signal.reason
    })
    await withVideoPlaybackPair(async () => {
      const movie = await service.export(first)
      expect(movie.status).toBe('written')
      expect(await operations.lookup(first.runId, first.operationId)).toMatchObject({ status: 'completed', receipt: movie })
      expect(dispose).not.toHaveBeenCalled()
      const player = await service.export(second)
      if (outcome === '成功') {
        expect(player).toMatchObject({ status: 'written', renderStats: { encoded: 0, sharedMix: true } })
        expect(await readFile(player.path!, 'utf8')).toBe('player')
      } else {
        expect(player.status).not.toBe('written')
        expect(player.reason).toContain(outcome)
        expect(await operations.lookup(second.runId, second.operationId)).toMatchObject({ status: 'failed' })
      }
      expect(await service.lookup(first)).toEqual(movie)
      expect(await readFile(movie.path!, 'utf8')).toBe('movie')
    })
    expect(buildVideo).toHaveBeenCalledTimes(1)
    expect(playback).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledTimes(1)
  } finally { await cleanup() }
})

it('取景或修订不同，播放页独立采集，不能借用首件画面和混音', async () => {
  const { service, request, draft, playback, buildVideo, cleanup } = await deliveryFixture()
  try {
    await withVideoPlaybackPair(async () => {
      await service.export({ ...request('movie'), format: 'mp4', options: spec })
      await service.export({ ...request('stage'), format: 'playback-html', options: { ...spec, stageSelector: 'canvas' } })
      draft.revision++
      await service.export({ ...request('new'), revision: draft.revision, format: 'playback-html', options: spec })
    })
    expect(buildVideo).toHaveBeenCalledTimes(3)
    expect(playback).not.toHaveBeenCalled()
  } finally { await cleanup() }
})
