// @vitest-environment node
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { WebFrameMain } from 'electron'
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { observeWork, type FrameSampler } from '../../src/main/workbench/execution/hostObserveService'
import { filmModule } from '../../src/main/workbench/htmlImport/filmModule'
import { canRenderSegmentsInParallel, prepareVideo, samplePageFrames } from '../../src/main/workbench/video/exportVideo'
import { listenRadius } from '../../src/main/workbench/video/filmListen'
import { observationTimes } from '../../src/main/workbench/video/motionReview'
import { listenVideoAudio, videoAudioSource } from '../../src/main/workbench/video/videoAudio'
import { videoClockSource } from '../../src/main/workbench/video/videoClock'
import { WorkflowLibraryStore } from '../../src/main/workbench/WorkflowLibraryStore'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { freezeStudioSubmission, studioInstruction } from '../../src/shared/workbench/studioPlan'
import { libraryPlan } from '../../src/shared/workbench/workflowComposition'
import type { VideoExportRequest } from '../../src/shared/workbench/videoExport'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { diagramPng } from '../fixtures/r19LessonMaterials'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), cpus: () => Array(8) }))
vi.mock('electron', () => ({ app: undefined, screen: { getPrimaryDisplay: () => ({ workAreaSize: {}, scaleFactor: 1 }) } }))
vi.mock('../../src/main/workbench/video/videoSource', () => ({
  captureVideoHtml: async (_host: unknown, snapshot: DocumentSnapshot) => snapshot.model.source,
  withCapturedVideo: (html: string, _signal: AbortSignal, capture: Parameters<typeof captureWindow>[1]) => captureWindow(html, capture),
}))

const streams = new Map<string, number[]>()
vi.mock('../../src/main/workbench/video/videoEncoder', async load => {
  const real = await load<typeof import('../../src/main/workbench/video/videoEncoder')>()
  return {
    ...real,
    muxVideo: vi.fn(),
    encodeVideo: async (...[input, file, signal, render]: Parameters<typeof real.encodeVideo>) => {
      const frames: number[] = []
      streams.set(path.basename(file), frames)
      const capture: typeof render = write => render(async frame => { frames.push(frame[0]); await write(frame) })
      if (path.basename(file).startsWith('part-')) return real.encodeVideo(input, file, signal, capture)
      await capture(async () => {})
    },
  }
})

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
    (duration: number, draw: (time: number, progress: number) => void, options?: { width: number; height: number; fps: number; renderMode?: string }) => void
  return { win: window, doc: window.document, film }
}

async function captureWindow(html: string, capture: (win: unknown, load: () => void, issues: string[]) => Promise<unknown>) {
  const { win, doc, film } = page(html)
  Object.defineProperty(doc, 'scrollingElement', { value: doc.documentElement })
  win.scrollTo = vi.fn()
  const client = Object.assign(new EventEmitter(), {
    attach() {},
    async sendCommand(name: string, params?: { source?: string }) {
      if (name === 'Page.addScriptToEvaluateOnNewDocument') win.eval(params!.source!)
    },
  })
  const main = {
    frames: [],
    get framesInSubtree(): unknown[] { return [this] },
    executeJavaScript: async (code: string) => win.eval(code),
  }
  type Size = { width: number; height: number }
  async function capturePage({ width, height }: Size) {
    const value = Number(doc.title)
    const pixels = Buffer.alloc(width * height * 4, value)
    const full = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
    return {
      isEmpty: () => false, getSize: () => ({ width, height }), toBitmap: () => pixels, toPNG: () => full,
      toDataURL: () => 'data:image/png;base64,' + full.toString('base64'),
    }
  }
  const window = Object.assign(new EventEmitter(), {
    removeMenu() {}, setResizable() {}, setContentSize() {}, center() {},
    webContents: { debugger: client, mainFrame: main, capturePage, executeJavaScript: main.executeJavaScript },
  })
  let value = 0
  return capture(window, () => {
    const mode = html.includes('stateless') ? 'stateless' : html.includes('stateful') ? 'stateful' : undefined
    film(3, seconds => {
      if (mode === 'stateless') {
        doc.title = String(16 + Math.round(seconds * 30))
      } else {
        if (seconds >= 1.2) value++
        doc.title = String(16 + 4 * value)
      }
    }, { width: 32, height: 16, fps: 30, ...(mode ? { renderMode: mode } : {}) })
  }, [])
}

function wavDataUrl(amplitude = 8192, duration = 1) {
  const samples = Math.round(48000 * duration)
  const bytes = Buffer.alloc(44 + 2 * samples)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(48000, 24)
  bytes.writeUInt32LE(96000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(2 * samples, 40)
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(i % 16 < 8 ? amplitude : -amplitude, 44 + 2 * i)
  return 'data:audio/wav;base64,' + bytes.toString('base64')
}

const host = {} as DocumentHostService
const baseSnapshot: DocumentSnapshot = {
  documentId: 'draft', epoch: 'e', revision: 1, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  binding: { kind: 'untitled', suggestedName: '动画.html' },
  model: { kind: 'text', source: '<canvas id="late-trail"></canvas>', resources: { assets: {}, components: {} } },
}

it('E1: stateful and default late-trail animations produce identical t=2s frame (value=25) across TimeReference, observeWork, and 8-core MP4 export, while stateless splits cleanly', async () => {
  expect(await canRenderSegmentsInParallel('stateless')).toBe(true)
  expect(await canRenderSegmentsInParallel('absolute')).toBe(false)
  expect(await canRenderSegmentsInParallel('stateful')).toBe(false)

  const signal = new AbortController().signal
  for (const tag of ['default', 'stateful'] as const) {
    const doc: DocumentSnapshot = {
      ...baseSnapshot,
      model: { ...baseSnapshot.model, source: `<canvas id="late-trail" data-mode="${tag}"></canvas>` },
    }
    const readVal = async (times: number[], timeline = false) => {
      const out = timeline
        ? await samplePageFrames(host, doc, times, signal, { duration: 2 + 1 / 30, width: 32, height: 16, fps: 30, framing: 'page' })
        : await observeWork({ host, snapshot: doc, width: 32, height: 16, times })
      const last = out.frames.at(-1)!
      const decoded = await sharp(Buffer.from(last.url.split(',')[1], 'base64')).raw().toBuffer()
      return (decoded[0] - 16) / 4
    }
    // Every single entry path yields exact value=25 at t=2s (frame 60)!
    expect(await readVal([2], true)).toBe(25)
    expect(await readVal([1.5, 2], true)).toBe(25)
    expect(await readVal([2], false)).toBe(25)
    expect(await readVal([1.5, 2], false)).toBe(25)

    // 8-core MP4 export stays sequential (no broken jump-frame split) and frame 60 has pixel 16 + 4*25 = 116!
    streams.clear()
    const settings: VideoExportRequest = {
      documentId: 'draft', epoch: 'e', revision: 1, requestId: 'movie',
      bindingVersion: null, format: 'mp4', width: 32, height: 16, mode: 'frames', duration: 3, fps: 30, audio: false,
    }
    const dir = await mkdtemp(path.join(tmpdir(), 'r4-mp4-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const movie = await prepareVideo(host, doc, settings, signal, dir)
    try {
      expect([...streams.keys()]).toEqual(['picture.mp4'])
      expect(streams.get('picture.mp4')?.[60]).toBe(116)
    } finally { await movie.dispose() }
  }
})

it('E3: stateful animation with sound starting in the second half measures real dBFS under both auto-sampled and explicit sequential observation', async () => {
  const browser = await launchTestChromium({ channel: 'msedge', args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
  onTestFinished(() => browser.close())
  const audioSrc = wavDataUrl(12000, 1)

  for (const auto of [true, false]) {
    const chosen = [1, 3, 5, 7]
    const initialInput = observationTimes(auto ? {} : { times: chosen })
    const initialLength = Math.max(...initialInput) + listenRadius // 0.1s when auto=true!
    const browserPage = await browser.newPage({ offline: true })
    await browserPage.addInitScript({ content: videoClockSource() + ';' + videoAudioSource(initialLength, true) })
    await browserPage.goto('data:text/html,<body>')
    await browserPage.evaluate(async src => {
      const a = new Audio(src)
      a.dataset.at = '4.6'
      a.dataset.videoTrack = 'sfx'
      document.body.append(a)
      if (a.readyState < 2) await new Promise((ok, err) => { a.onloadeddata = ok; a.onerror = err })
    }, audioSrc)
    await browserPage.evaluate(
      filmModule().replace('export const film =', 'window.film =')
      + ';window.__ticks=0;window.film(8, t => { if (t >= 4) window.__ticks++; }, { width: 360, height: 640, fps: 10, renderMode: "stateful" })',
    )
    // Drive through sequential clock.step() from 0 to 7s (the non-stateless path!)
    await browserPage.evaluate(async () => {
      const clock = Reflect.get(window, Symbol.for('guoling.export.clock')) as { step(s: number): Promise<unknown> }
      for (let tick = 0; tick <= 70; tick++) await clock.step(tick / 10)
    })
    const ticks = await browserPage.evaluate(() => (window as unknown as { __ticks: number }).__ticks)
    expect(ticks).toBe(31) // 4.0..7.0 inclusive at 10fps
    const levels = await listenVideoAudio(
      [{ executeJavaScript: (js: string) => browserPage.evaluate(js) } as WebFrameMain],
      chosen, 8, new AbortController().signal,
    )
    // At t=5s (inside 4.6..5.6s clip), sound MUST be detected with real dBFS even when auto=true!
    const at5 = levels.find(l => l.seconds === 5)!
    expect(at5.sound).toContain('音效')
    expect(at5.sound).toContain('dBFS')
    expect(at5.measurement?.peak).toBeGreaterThan(0.1)
    // At t=1s (before 4.6s), silence
    expect(levels.find(l => l.seconds === 1)?.sound).toBe('混音静音')
    await browserPage.close()
  }
}, 25_000)

it('E2: multi-round observe invalidates cache immediately after patching linked style.css while keeping cache hits on unchanged revisions', async () => {
  const stage = { width: 360, height: 640, fps: 24, duration: 8, renderMode: 'absolute', assetsReady: true }
  const sample = vi.fn<FrameSampler>(async (_, times, _signal, _timing, options) => {
    const url = 'data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64')
    const selected = options?.selectTimes?.(stage.duration) ?? times
    return {
      stage, warnings: [], errors: [],
      frames: selected.map(seconds => ({ seconds, width: stage.width, height: stage.height, url, pixelHash: 'same' })),
    }
  })

  const f = await creationWorkspace(n => {
    if (n === 1) return [
      { name: 'write', input: { to: 'style.css', text: 'body{background:red}' } },
      { name: 'write', input: { to: 'work.html', text: '<!doctype html><link href="style.css" rel="stylesheet"><p>Hi</p>' } },
    ]
    if (n === 2) return { name: 'observe', input: { times: [0] } }
    if (n === 3) return { name: 'observe', input: { times: [0] } } // Unchanged -> cache hit!
    if (n === 4) return { name: 'patch', input: { to: 'style.css', changes: [{ old: 'red', text: 'blue' }] } }
    if (n === 5) return { name: 'observe', input: { times: [0] } } // style.css changed -> MUST re-observe!
    return '完成'
  }, undefined, true, undefined, true, sample)

  const item = (await new WorkflowLibraryStore(f.workspaceRoot).list('local', true)).find(x => x.id === 'builtin:multi')!
  const plan = libraryPlan(item, '修改背景样式并核查')
  plan.nodes[0].targetFile = 'work.html'
  plan.nodes[0].author!.rounds = 3
  const wf = freezeStudioSubmission(plan, studioInstruction(plan)).workflow!
  const run = await f.send('修改背景样式并核查', [], [], [], [], undefined, wf, { vision: 'supported' })
  expect(run.status, JSON.stringify(run.remainingGoal)).toBe('completed')
  // Turn 2 captured (#1), Turn 3 hit cache (still #1), Turn 4 patched style.css, Turn 5 re-observed (#2)!
  expect(sample).toHaveBeenCalledTimes(2)
  expect(await readFile(path.join(f.workspaceRoot, 'style.css'), 'utf8')).toBe('body{background:blue}')
})
