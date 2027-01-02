import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { cpus } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { app, dialog, screen, type BrowserWindow, type WebContents } from 'electron'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { UserFacingError } from '../../../shared/errors'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import type { VideoExportProgress, VideoExportRequest, VideoExportResult } from '../../../shared/workbench/videoExport'
import { DocumentSaveFailure } from '../../../shared/workbench/documentSave'
import { publishNewFile } from '../publishNewFile'
import { matchesHtmlSource, publishSelectedExport, selectedExportStamp } from '../selectedExport'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { normalizeDesktopError } from '../../errors'
import { shouldShowApplicationWindows } from '../../windowVisibility'
import { writeHtmlFile } from '../../fileDialogs'
import type { DocumentHostService } from '../DocumentHostService'
import { FairWorkQueue } from '../FairWorkQueue'
import { checkPortableResources } from '../htmlImport/preparePortableHtml'
import { withIsolatedReaderWindow } from '../delivery/GlxReaderCheck'
import { originalSettings } from './originalPicture'
import { motionReviewTimes, type ObservationSelection } from './motionReview'
import { filmStageSchema } from '../../../shared/workbench/htmlPreview'
import { filmTracks, listenRadius } from './filmListen'
import { listenVideoAudio, videoAudioSource, writeVideoAudio } from './videoAudio'
import { reviewClockSteps, runFrameScript, videoClockFrame, videoClockSource, videoFrameCount } from './videoClock'
import type { RenderSamples, VideoRenderOptions } from '../delivery/DocumentDeliveryService'
import { encode, encodePlayerAudio, encodeVideo, muxVideo } from './videoEncoder'
import { picturePrefix, submittedPictures, type PicturePrefix } from './pictureReuse'
import { concatSegments, splicePicture } from './videoSplice'
import { captureVideoHtml, withCapturedVideo, withVideoSource } from './videoSource'
import { videoStageSource } from './videoStage'
import { checkPlaybackControls, playbackShell } from './playbackShell'

// GLX hides reader chrome from the movie. Let the presenter turn a page
// even when keyboard focus is inside one of its srcdoc views.
const pageKeySource = `window.addEventListener('keydown', event => {
  if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (event.key !== 'PageUp' && event.key !== 'PageDown') return
  if (event.target?.isContentEditable || event.target?.matches?.('input, textarea, select')) return
  const id = event.key === 'PageUp' ? 'back' : 'next'
  const button = window.top.document.querySelector('body > nav #' + id)
  if (button) {
    event.preventDefault()
    button.click()
  }
})`

async function resizeViewport(win: BrowserWindow, width: number, height: number, mode: VideoExportRequest['mode']) {
  const { workAreaSize, scaleFactor } = screen.getPrimaryDisplay()
  const scale = mode === 'realtime'
    ? Math.min(1 / scaleFactor, (workAreaSize.width - 32) / width, (workAreaSize.height - 96) / height)
    : 1 / scaleFactor
  const rect = { x: 0, y: 0, width: Math.ceil(width * scale), height: Math.ceil(height * scale) }
  win.setContentSize(rect.width, rect.height)
  win.center()
  await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false, scale, dontSetVisibleSize: true,
  })
  return rect
}

async function configure(win: BrowserWindow, input: Pick<VideoExportRequest, 'width' | 'height' | 'mode' | 'audio' | 'duration'>, glx: boolean, listen = false) {
  const { width, height, mode, audio, duration } = input
  win.removeMenu()
  win.setResizable(false)
  const client = win.webContents.debugger
  client.attach('1.3')
  await client.sendCommand('Page.enable')
  const rect = await resizeViewport(win, width, height, mode)
  const source = [mode === 'frames' ? videoClockSource(!glx) : "window[Symbol.for('guoling.export.recording')]=true",
    audio && videoAudioSource(duration, listen),
    glx && mode === 'realtime' && pageKeySource].filter(Boolean).join(';\n')
  if (source) await client.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source })
  return rect
}

// Advance the host first. A GLX page change can replace its child frames.
// Newly mounted frames start at zero, not at the elapsed time of the movie.
async function sample(contents: WebContents, seconds: number, warnings: Set<string>, signal: AbortSignal,
  glx: boolean, paint: boolean | 'inline' = true, absolute = false, mainStepped = false, origin?: number) {
  let painted = false
  const main = contents.mainFrame
  const advance = async (frame: Electron.WebFrameMain) => {
    try {
      const step = absolute && frame === main
        ? `${clock}.playbackRenderer()(${seconds}).then(() => ({time: ${clock}.time}))`
        : videoClockFrame(seconds, frame === main ? origin : undefined)
      // On single-frame pages let Chromium begin compositing before the
      // main process has finished converting the preceding captured image.
      const script = paint === 'inline' && frame === main ? `(async () => {
        const result = await (${step})
        if (result && !window.frames.length) {
          await ${clock}.paint()
          result.painted = true
        }
        return result
      })()` : step
      const result = await runFrameScript(frame, script, signal) as { time: number; pendingMedia: number; painted?: boolean } | null
      if (result?.painted) painted = true
      if (!result) {
        if (frame === main) throw new Error('无法启动逐帧时间轴，请改用实时录制。')
        if (frame.url !== 'about:blank') warnings.add('部分嵌入页面未按时间轴播放，请检查动画或尝试实时录制。')
      } else if (result.pendingMedia) warnings.add('部分视频帧未能及时解码，请检查嵌入的视频。')
      return result?.time
    } catch (error) {
      signal.throwIfAborted()
      if (!frame.detached) throw error
    }
  }
  const time = mainStepped ? seconds : await advance(main)
  const stepped = new Set([main])
  let parents = [main]
  for (;;) {
    if (glx) await runFrameScript(main, `(async () => {
      const page = document.querySelector('body > section[data-page]:not([hidden])')
      if (page && [...page.querySelectorAll('iframe[data-view]')].some(frame =>
        frame.contentDocument?.URL === 'about:blank' || frame.contentDocument?.readyState !== 'complete'))
        await window.reader.ready()
    })()`, signal)
    // A child can mount its own scene on this very tick. Read each layer
    // only after its parents have advanced, keeping siblings concurrent.
    const frames = glx ? main.framesInSubtree : parents.flatMap(parent => parent.detached ? [] : parent.frames)
    const children = frames.filter(frame => !stepped.has(frame) && !frame.detached)
    if (!children.length) break
    children.forEach(frame => stepped.add(frame))
    await Promise.all(children.map(advance))
    parents = children
  }
  if (paint && (!painted || stepped.size > 1)) await runFrameScript(main, clock + '.paint()', signal)
  return time
}

const clock = "window[Symbol.for('guoling.export.clock')]"

async function captureFrame(contents: WebContents, rect: Electron.Rectangle, signal: AbortSignal, realtime = false) {
  // Chromium can return the preceding surface after paint, even on adjacent
  // frames. Flush a tiny region without replaying the drawing or its audio.
  // A live recording has no frozen clock and shouldn't wait for a second copy.
  if (!realtime) {
    await contents.capturePage({ x: 0, y: 0, width: 2, height: 2 }, { stayAwake: true })
    signal.throwIfAborted()
  }
  return contents.capturePage(rect, { stayAwake: true })
}

// Only an explicitly stateless complete scene without embedded timelines can
// jump directly to arbitrary instants or split frames across parallel workers.
async function reviewMode(main: Electron.WebFrameMain, signal: AbortSignal) {
  return runFrameScript(main, `(() => {
    const clock = ${clock}
    const stage = window[Symbol.for('guoling.playback.stage')]
    const hasScenes = !!clock?.hasScenes()
    const stateless = stage?.renderMode === 'stateless'
    const absolute = !!clock?.playbackRenderer() && stateless
    return { absolute, direct: absolute && !hasScenes, hasScenes }
  })()`, signal) as Promise<{ absolute: boolean; direct: boolean; hasScenes: boolean }>
}

// On the first cut, fill gaps in the author's selection with small images
// from known speech intervals. No extra model request or timeline replay.
export function speechReviewTimes(chosen: number[], lines: [number, number][], duration: number) {
  const times: number[] = []
  for (const [start, length] of lines) {
    const end = Math.min(duration, start + length)
    if (!(start >= 0 && end > start && Number.isFinite(length))) continue
    if (!chosen.some(t => t >= start && t < end)) times.push((start + end) / 2)
  }
  const limit = 12
  return times.length <= limit ? times : Array.from({ length: limit }, (_, i) => times[Math.round(i * (times.length - 1) / (limit - 1))])
}

type Stage = Pick<VideoExportRequest, 'stageSelector' | 'hideSelector' | 'framing'>

type ObservationOptions = Pick<ObservationSelection, 'region'> & {
  autoSize?: boolean
  views?: string[]
  fallbackViews?: string[]
  selectTimes?: (duration: number) => number[]
  duration?: number; fps?: number; width?: number; height?: number; includeAudio?: boolean
}
type PageFrame = { seconds: number; url: string; label?: string; dialogue?: boolean; motion?: boolean; sound?: string
  width?: number; height?: number; pixelHash?: string }

// Subscribe before navigation in this disposable window. A blocked offline
// request is distinct from an HTTP response with an actual error status.
async function observeRuntime(client: Electron.Debugger, errors: Set<string>) {
  client.on('message', (_event, method, params) => {
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails
      errors.add('JS ' + (details.lineNumber + 1) + ':' + (details.columnNumber + 1) + ' ' +
        String(details.exception?.description ?? details.text).slice(0, 500))
    } else if (method === 'Network.responseReceived' && params.response.status >= 400) {
      errors.add('HTTP ' + params.response.status + ' ' + params.response.url.split(/[?#]/, 1)[0].slice(0, 240))
    } else if (method === 'Network.loadingFailed' && !params.canceled) {
      errors.add(params.type + ' ' + params.errorText)
    }
  })
  await client.sendCommand('Runtime.enable')
  await client.sendCommand('Network.enable')
}

async function readFilmStage(main: Electron.WebFrameMain, signal: AbortSignal) {
  const info = await runFrameScript(main, `(async () => {
    const stage = window[Symbol.for('guoling.playback.stage')]
    if (!stage?.clockReady) return
    await stage.waitAssetsReady()
    const { duration, width, height, fps, renderMode, parallelAudio, assetsReady, fixedSize } = stage
    return { duration, width, height, fps, renderMode, parallelAudio, assetsReady, fixedSize }
  })()`, signal)
  return filmStageSchema.safeParse(info).data
}

/** Inspect an ordered selection of instants from an isolated copy of the requested revision. */
export async function samplePageFrames(host: DocumentHostService, snapshot: DocumentSnapshot, seconds: number[], signal: AbortSignal,
  timing?: Stage & { duration: number; fps?: number; width?: number; height?: number; dialogue?: boolean; motion?: boolean; audio?: boolean },
  observation?: ObservationOptions) {
  if (!isHtmlDocument(snapshot)) throw new Error('需要 HTML 原稿才能核对动画。')
  let views = observation?.views
  if (views?.length) seconds = [0]
  if (!seconds.every(second => Number.isFinite(second) && second >= 0))
    throw new Error('动画核对时间点无效。')
  const page = await captureVideoHtml(host, snapshot, signal)
  let width = observation?.width ?? timing?.width ?? 1024, height = observation?.height ?? timing?.height ?? 576
  return withCapturedVideo(page, signal, async (win, load, issues) => {
    const audio = !!(observation?.includeAudio ?? timing?.audio)
    let rect = await configure(win, { width, height, mode: 'frames', audio,
      duration: observation ? Math.max(...seconds) + listenRadius : timing?.duration ?? seconds.at(-1) ?? 0 }, false, audio)
    const errors = new Set<string>()
    if (observation) await observeRuntime(win.webContents.debugger, errors)
    await load()
    const warnings = new Set<string>()
    const frames: PageFrame[] = []
    const main = win.webContents.mainFrame
    const stage = await readFilmStage(main, signal)
    if (stage && !stage.assetsReady) warnings.add('部分素材未就绪，取帧可能不完整。')
    const autoSize = observation?.autoSize ?? !(observation?.width || observation?.height || timing?.width || timing?.height)
    if (stage && autoSize
        && (stage.width !== width || stage.height !== height)) {
      const scale = Math.min(1, 1920 / Math.max(stage.width, stage.height))
      width = Math.max(2, Math.round(stage.width * scale))
      height = Math.max(2, Math.round(stage.height * scale))
      rect = await resizeViewport(win, width, height, 'frames')
    }
    const region = observation?.region
    if (region && (region.x + region.width > width || region.y + region.height > height))
      throw new Error('region 超出实际舞台。')
    let observedDuration: number | undefined
    if (observation) {
      const duration = stage?.duration ?? (views?.length ? undefined
        : await runFrameScript(main, "window[Symbol.for('guoling.playback.duration')]", signal) ?? observation.duration)
      if (duration === undefined && seconds.every(t => t === 0)) {
        views ??= observation.fallbackViews
        // An ordinary page (including a failed startup) has a frame zero
        // even without a declared movie duration. Don't invent a film length.
        timing = { duration: listenRadius, fps: observation.fps, audio }
      } else {
        if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)
          throw new Error(['作品未声明有效片长，请提供实际 duration。', ...errors].join('\n'))
        // Plan a draft review in this same renderer, once the film has registered its real duration.
        if (observation.selectTimes) seconds = observation.selectTimes(duration)
        if (seconds.some(t => t > duration)) throw new Error(`观察时间超出作品片长 ${duration} 秒。`)
        observedDuration = duration
        timing = { duration, fps: stage?.fps ?? observation.fps, audio }
      }
      await runFrameScript(main, clock + '.paint()', signal)
    } else {
      if (stage && !timing) timing = { duration: stage.duration, fps: stage.fps, framing: 'page' }
      if (timing) {
        if (stage && timing.fps === undefined) timing = { ...timing, fps: stage.fps }
        await fitStage(win.webContents, timing, warnings, signal)
      }
    }
    const { absolute, direct, hasScenes } = await reviewMode(main, signal)
    const extra = timing?.dialogue && absolute ? speechReviewTimes(seconds, await runFrameScript(main,
      `Array.from(document.querySelectorAll('audio[data-video-track="speech"][data-at]'),
          clip => [Number(clip.dataset.at), clip.duration || Number(clip.dataset.length)])`, signal) as [number, number][], timing.duration) : []
    const motion = timing?.motion ? motionReviewTimes(seconds, timing) : []
    const chosen = new Set([...reviewClockSteps(seconds, timing, true)].map(step => step.seconds))
    // Only explicit stateless scenes skip ticks. Stateful and default films
    // advance sequentially from t=0 through the exact movie tick schedule.
    const steps = observation && direct
      ? [...seconds].sort((a, b) => a - b).map(seconds => ({ seconds, capture: true }))
      : [...reviewClockSteps([...seconds, ...extra, ...motion], timing, direct)]
    let batchSkip = !direct && !hasScenes
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!
      signal.throwIfAborted()
      if (!step.capture && batchSkip) {
        let stop = i
        while (stop < steps.length && !steps[stop]!.capture && stop - i < 24) stop++
        if (stop - i > 1) {
          const times = steps.slice(i, stop).map(s => s.seconds)
          try {
            const res = await runFrameScript(main, `(async () => {
              const clock = ${clock}
              const list = ${JSON.stringify(times)}
              let pending = false
              for (let k = 0; k < list.length; k++) {
                const out = await clock.step(list[k])
                if (out?.pendingMedia) pending = true
                if (window.frames.length) return { k, pending }
              }
              return { pending }
            })()`, signal) as { k?: number; pending: boolean }
            if (res.pending) warnings.add('部分视频帧未能及时解码，请检查嵌入的视频。')
            if (res.k !== undefined) {
              batchSkip = false
              i += res.k
              await sample(win.webContents, steps[i]!.seconds, warnings, signal, false, false, false, true)
            } else {
              i = stop - 1
            }
            continue
          } catch (error) {
            signal.throwIfAborted()
            if (!observation) throw error
            errors.add(`${step.seconds} 秒取帧失败，${error instanceof Error ? error.message : String(error)}`)
            break
          }
        }
      }
      let time: number | undefined
      try {
        time = await sample(win.webContents, step.seconds, warnings, signal, false, direct ? 'inline' : step.capture, absolute)
      } catch (error) {
        signal.throwIfAborted()
        if (!observation) throw error
        errors.add(`${step.seconds} 秒取帧失败，${error instanceof Error ? error.message : String(error)}`)
        break
      }
      if (!step.capture) continue
      if (time === undefined) throw new Error('当前动画页面已关闭，未取到画面。')
      if (observation) {
        for (const label of views?.length ? views : [undefined]) {
          if (label !== undefined) {
            const percent = label === 'top' ? 0 : label === 'mid' ? 50 : label === 'bottom' ? 100
              : /^\d+(?:\.\d+)?%$/.test(label) ? Number.parseFloat(label) : undefined
            // The export clock replaces page rAF. paint() awaits native rAF without advancing film time.
            await runFrameScript(main, `(() => {
              ${percent !== undefined && percent <= 100
                ? `window.scrollTo({ left: 0, top: (document.scrollingElement.scrollHeight - innerHeight) * ${percent / 100}, behavior: 'instant' })`
                : `const target = document.querySelector(${JSON.stringify(label)})
                   if (!target) throw new Error(${JSON.stringify('未找到网页区域 ' + label)})
                   target.scrollIntoView({ block: 'center', behavior: 'instant' })`}
              return ${clock}.paint()
            })()`, signal)
          }
          const captured = await captureFrame(win.webContents, rect, signal)
          if (captured.isEmpty()) throw new Error('无法取得当前动画画面。')
          const size = captured.getSize()
          const image = size.width === width && size.height === height ? captured : captured.resize({ width, height, quality: 'best' })
          const frame = observation.region ? image.crop(observation.region) : image
          frames.push({ seconds: time, ...(label !== undefined && { label }), ...frame.getSize(),
            url: 'data:image/png;base64,' + frame.toPNG().toString('base64'),
            pixelHash: createHash('sha256').update(frame.toBitmap()).digest('hex') })
        }
        continue
      }
      const captured = await captureFrame(win.webContents, rect, signal)
      if (captured.isEmpty()) throw new Error('无法取得当前动画画面。')
      if (!observation && !chosen.has(step.seconds)) {
        const neighbour = motion.includes(step.seconds)
        const image = captured.resize({ width: neighbour ? 320 : 448, quality: 'best' })
        frames.push({ seconds: time, url: 'data:image/jpeg;base64,' + image.toJPEG(85).toString('base64'),
          ...(neighbour ? { motion: true } : { dialogue: true }) })
        continue
      }
      const size = captured.getSize()
      const image = size.width === width && size.height === height ? captured : captured.resize({ width, height, quality: 'best' })
      let url = image.toDataURL()
      if (timing && url.length > 350_000) {
        const jpeg = 'data:image/jpeg;base64,' + image.toJPEG(92).toString('base64')
        if (jpeg.length < url.length) url = jpeg
      }
      frames.push({ seconds: time, url })
    }
    let tracks: ReturnType<typeof filmTracks> | undefined
    let levels: Awaited<ReturnType<typeof listenVideoAudio>> | undefined
    if (timing?.audio) {
      try {
        if (observation) tracks = await runFrameScript(main, `(${filmTracks.toString()})()`, signal) as ReturnType<typeof filmTracks>
        levels = await listenVideoAudio(main.framesInSubtree, frames.map(f => f.seconds), timing.duration, signal)
        for (const [i, frame] of frames.entries()) frame.sound = levels[i]?.sound
      } catch {
        signal.throwIfAborted()
        warnings.add('未测到选点音量，已保留画面。')
      }
    }
    return { frames, warnings: [...new Set([...warnings, ...issues])],
      ...(stage && { stage }),
      ...(observation && { viewport: { width, height }, duration: observedDuration, errors: [...errors], tracks, levels }) }
  })
}

// The picture already exists. Advance the real frame clock in small batches
// within one renderer, without skipping callbacks that can change the mix.
// If the page mounts a child, finish that same tick there and resume normally.
async function advanceSound(contents: WebContents, total: number, fps: number, warnings: Set<string>,
  signal: AbortSignal, progress: (i: number) => void) {
  let batch = total > 1 && !(await reviewMode(contents.mainFrame, signal)).hasScenes
  for (let i = 0; i < total;) {
    signal.throwIfAborted()
    if (i % fps === 0) progress(i)
    if (!batch) {
      await sample(contents, i++ / fps, warnings, signal, false, false)
      continue
    }
    const stop = Math.min(total, i + 12, (Math.floor(i / fps) + 1) * fps)
    const result = await runFrameScript(contents.mainFrame, `(async () => {
      const clock = ${clock}
      let pending = false
      for (let tick = ${i}; tick < ${stop}; tick++) {
        const step = await clock.step(tick / ${fps})
        if (step.pendingMedia) pending = true
        if (window.frames.length) return { tick, pending }
      }
      return { pending }
    })()`, signal) as { tick?: number; pending: boolean }
    if (result.pending) warnings.add('部分视频帧未能及时解码，请检查嵌入的视频。')
    if (result.tick !== undefined) {
      batch = false
      i = result.tick
      await sample(contents, i++ / fps, warnings, signal, false, false, false, true)
    } else i = stop
  }
}

function checkExportAudio(input: VideoExportRequest, hasAudio: boolean, warnings: Set<string>) {
  if (!input.audio || hasAudio || input.format === 'gif') return
  if (input.autoAudio && !input.replaceSound) {
    warnings.add('未采集到音轨，已导出无声版本。')
    return
  }
  throw Object.assign(new UserFacingError('视频导出失败', `${input.format.toUpperCase()} 要求有声，但未捕获到任何音轨（0 条）。`,
    '请确认原稿使用 guoling/film 统一时钟并实际触发了声音调度，或明确选择无声导出。'), { code: 'missing-audio' })
}

type Report = (progress: number, message: string) => void
async function render(win: BrowserWindow, rect: Electron.Rectangle, input: VideoExportRequest, picture: string, audio: string,
  signal: AbortSignal, report: Report, warnings: Set<string>, glx: boolean, samples?: RenderSamples, prefix?: PicturePrefix,
  pictures?: Awaited<ReturnType<typeof submittedPictures>>, pictureReady?: () => void, range?: { from: number; to: number }) {
  const { width, height, mode, duration, fps } = input
  const realtime = mode === 'realtime'
  const contents = win.webContents
  const total = range?.to ?? videoFrameCount(duration, fps)
  const targets = samples && new Set([...reviewClockSteps(samples.seconds, input, true)].map(step => Math.round(step.seconds * fps)))
  const startTime = input.format === 'gif' ? input.startTime ?? 0 : 0
  const { absolute, direct } = input.format === 'gif' && !glx
    ? await reviewMode(contents.mainFrame, signal) : { absolute: false, direct: false }
  // Stateful scenes need the same preceding timer and rAF ticks as playback.
  // No paint or bitmap capture is needed before the requested GIF interval.
  if (!direct && startTime > 0) {
    const ticks = videoFrameCount(startTime, fps)
    for (let i = 0; i < ticks; i++) {
      signal.throwIfAborted()
      if (i % fps === 0) report(0.04, `正在定位 GIF 起点 · ${i / fps} / ${startTime} 秒`)
      await sample(contents, i / fps, warnings, signal, glx, false, absolute)
    }
  }
  const first = range?.from ?? prefix?.frames ?? 0
  // Preserve all stateful drawing, input timers and the current soundtrack.
  // Only the approved prefix can skip compositing, readback and encoding.
  if (first && !range) await advanceSound(contents, first, fps, warnings, signal,
    index => report(0.05 + 0.85 * index / total, `正在采集原片画面对应的新声音 · ${index} / ${first} 帧`))
  let startedAt: number | undefined
  let index = first, lastUpdate = -Infinity
  const pipeline = input.format === 'mp4' && !realtime && !glx && contents.mainFrame.framesInSubtree.length === 1
  async function capture(start: number, write: (image: Buffer, same?: boolean) => Promise<void>) {
    signal.throwIfAborted()
    if (realtime) {
      const wait = start + index * 1000 / fps - performance.now()
      if (wait > 0) await delay(wait, undefined, { signal })
    } else if (!pipeline || index === first) {
      await sample(contents, startTime + index / fps, warnings, signal, glx, pipeline || direct ? 'inline' : true, absolute, false, range ? 0 : undefined)
    }
    const captured = await captureFrame(contents, rect, signal, realtime)
    signal.throwIfAborted()
    if (captured.isEmpty()) throw new Error('无法读取作品画面，请检查页面是否正常显示。')
    // Use the same surface for inspection, reuse and encoding. Step only one
    // frame ahead while consuming it, with backpressure from the encoder.
    const sendFrame = async () => {
      if (samples && targets?.has(index)) {
        try {
          const thumbnail = captured.resize({ width: Math.min(576, width), quality: 'best' })
          samples.frames.push({ seconds: index / fps, url: 'data:image/jpeg;base64,' + thumbnail.toJPEG(86).toString('base64') })
        } catch { /* A failed thumbnail must not break the movie. */ }
      }
      const size = captured.getSize()
      const image = (size.width === width && size.height === height ? captured :
        captured.resize({ width, height, quality: 'best' })).toBitmap()
      if (image.length !== width * height * 4) throw new Error('作品窗口像素尺寸已改变，请重新导出。')
      await write(image, pictures?.record(index, image))
      return image
    }
    const next = pipeline && index + 1 < total ? sample(contents, (index + 1) / fps, warnings, signal, false, 'inline') : undefined
    const [, image] = await Promise.all([next, sendFrame()])
    index++
    if (performance.now() - lastUpdate >= 125 || index === total) {
      lastUpdate = performance.now()
      const message = realtime ? `正在录制 · ${(index / fps).toFixed(1)} / ${duration} 秒` : `正在渲染 · ${index} / ${total} 帧`
      report(0.05 + 0.85 * index / total, message)
    }
    return image
  }

  // x264 veryfast may reorder up to three B frames. Hold only the unresolved
  // group, then switch once to a streaming tail at the last proved boundary.
  const pending: Buffer[] = []
  if (pictures?.comparing) {
    let matching = true
    while (matching && index < total && pending.length < 4) {
      await capture(0, async (image, same) => {
        matching = !!same
        if (matching && pictures.boundaries.has(index + 1)) pending.length = 0
        else pending.push(image)
      })
    }
    if (index > pending.length) prefix = { file: pictures.file, frames: index - pending.length }
  }
  const reused = prefix?.frames ?? 0
  const tail = prefix ? path.join(path.dirname(picture), 'tail.mp4') : picture
  if (reused < total) await encodeVideo(input, tail, signal, async write => {
    for (const image of pending) await write(image)
    pending.length = 0
    if (realtime && shouldShowApplicationWindows()) {
      const pageKeys = glx && await runFrameScript(contents, "!!document.querySelector('body > nav #next')", signal)
      win.setSkipTaskbar(false)
      win.setTitle('实时录制中 · ' + (pageKeys ? 'Page Up / Page Down 翻页 · ' : '') + '关闭窗口将取消导出')
      contents.setAudioMuted(!input.audio)
      win.show()
    }
    const start = performance.now()
    if (realtime) startedAt = Date.now()
    let repeated = 0
    while (index < total) {
      const image = await capture(start, write)
      // Slow machines must not speed up interactive playback or move its sound.
      if (realtime) {
        const due = Math.min(total, Math.floor((performance.now() - start) * fps / 1000))
        while (index < due) {
          await write(image)
          index++
          repeated++
        }
      }
    }
    if (realtime) {
      const wait = start + duration * 1000 - performance.now()
      if (wait > 0) await delay(wait, undefined, { signal })
      contents.setAudioMuted(true)
      win.hide()
      if (repeated) warnings.add(`实时录制有 ${repeated} 帧沿用了上一帧画面，降低帧率或选择逐帧渲染可改善流畅度。`)
    }
    report(0.91, input.format === 'gif' ? '正在完成 GIF 编码…' : '正在完成视频编码…')
  })
  pictureReady?.()
  if (prefix) {
    await splicePicture(input, prefix.file, reused, reused < total ? tail : undefined, picture, signal)
    report(0.92, `已复用前 ${reused} 帧画面`)
  }
  const renderStats = { frames: total, redrawn: total, encoded: total - reused, reusedPrefix: reused, reusedSuffix: 0 }
  if (!input.audio) return { hasAudio: false, speechEnd: undefined, renderStats }
  report(0.94, '正在合成作品声音…')
  const plan = await writeVideoAudio(contents.mainFrame.framesInSubtree, audio, duration, signal, startedAt, samples?.frames)
  for (const warning of plan.warnings) warnings.add(warning)
  return { hasAudio: plan.audio, speechEnd: plan.speechEnd, renderStats }
}

class RecordingCancelled extends Error {}

function stageFor(input: Stage) {
  return videoStageSource({ stageSelector: input.stageSelector, hideSelector: input.hideSelector })
}

async function fitStage(contents: WebContents, input: Stage, warnings: Set<string>, signal: AbortSignal) {
  const stage = await runFrameScript(contents, stageFor(input), signal) as { warning?: string }
  if (stage.warning) warnings.add(stage.warning)
  // ResizeObserver can replace the WebGL drawing buffer before frame zero.
  await runFrameScript(contents, clock + '.paint()', signal)
}

type CapturedPage = Awaited<ReturnType<typeof captureVideoHtml>>

async function encodePlaybackTrack(pcm: string, signal: AbortSignal) {
  const mp3 = path.join(path.dirname(pcm), 'mix.mp3')
  try {
    await encodePlayerAudio(pcm, mp3, signal)
    return 'data:audio/mpeg;base64,' + (await readFile(mp3, { signal })).toString('base64')
  } finally {
    // A transient failure can leave an incomplete track in the private
    // directory. It must not block a retry of the companion alone.
    await rm(mp3, { force: true }).catch(() => {})
  }
}

// Advance author code at the movie frame rate without screenshots or video encoding.
async function collectAudio(page: CapturedPage, input: VideoExportRequest, pcm: string,
  signal: AbortSignal, report: Report, warnings: Set<string>, samples?: { seconds: number; sound?: string }[]) {
  return withCapturedVideo(page, signal, async (win, load, issues) => {
    await configure(win, input, false)
    await load({ encoding: true })
    await readFilmStage(win.webContents.mainFrame, signal)
    await fitStage(win.webContents, input, warnings, signal)
    const total = videoFrameCount(input.duration, input.fps)
    await advanceSound(win.webContents, total, input.fps, warnings, signal,
      i => report(0.1 + 0.6 * i / total, '正在采集作品声音…'))
    const plan = await writeVideoAudio(win.webContents.mainFrame.framesInSubtree, pcm, input.duration, signal, undefined, samples)
    for (const warning of [...issues, ...plan.warnings]) warnings.add(warning)
    return plan
  })
}

async function playerAudio(page: CapturedPage, input: VideoExportRequest,
  signal: AbortSignal, report: Report, warnings: Set<string>) {
  const directory = await mkdtemp(path.join(app.getPath('temp'), '.guoling-playback-'))
  try {
    const pcm = path.join(directory, 'mix.pcm')
    const mix = await collectAudio(page, input, pcm, signal, report, warnings)
    if (!mix.audio) return
    report(0.72, '正在合成播放音轨…')
    return { track: await encodePlaybackTrack(pcm, signal), speechEnd: mix.speechEnd }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

/** A standalone player drives the same source, stage and clock as the encoder. */
export async function preparePlaybackHtml(host: DocumentHostService, snapshot: DocumentSnapshot, input: VideoExportRequest,
  signal: AbortSignal, report: Report = () => {}) {
  if (!isHtmlDocument(snapshot) || input.mode !== 'frames' || input.format !== 'playback-html')
    throw new Error('纯播放 HTML 需要独立网页原稿和逐帧播放。')
  signal.throwIfAborted()
  report(0.1, '正在装配当前稿和本地素材…')
  const page = await captureVideoHtml(host, snapshot, signal, true)
  const warnings = new Set(page.warnings)
  const audioTrack = input.audio ? await playerAudio(page, input, signal, report, warnings) : undefined
  checkExportAudio(input, !!audioTrack?.track, warnings)
  report(0.8, '正在载入播放画面…')
  const player = await buildPlayer(page, input, warnings, signal, audioTrack?.track, audioTrack?.speechEnd)
  // A separately retried player captures live resources again. Verify it
  // against its pinned revision, unlike the paired player reusing the movie.
  const { captureStatus } = page
  return { ...player, matchesSavedSources: () => captureStatus() === 'saved' }
}

async function buildPlayer({ html: source, captured, sourcePaths, navigationPaths }: CapturedPage, input: VideoExportRequest,
  warnings: Set<string>, signal: AbortSignal, audioTrack?: string, speechEnd?: number) {
  const { width, height, fps, duration } = input
  const player = playbackShell({ title: path.parse(captured.filename).name, width, height, fps, duration, source, stage: stageFor(input), audioTrack })
  const playerCheck = await withIsolatedReaderWindow(player, { signal, video: true }, async (win, load, issues) => {
    const result = await load("window[Symbol.for('guoling.playback.ready')]") as { error?: string; warning?: string } | undefined
    if (!result || result.error) throw new Error(result?.error ?? issues[0] ?? '纯播放页面未能显示，请检查原稿。')
    if (result.warning) warnings.add(result.warning)
    for (const issue of issues) warnings.add(issue)
    return checkPlaybackControls(win.webContents, fps).catch(() => undefined)
  })
  signal.throwIfAborted()
  return { bytes: new TextEncoder().encode(player), hasAudio: !!audioTrack, speechEnd, playerCheck,
    sourcePaths: sourcePaths(), navigationPaths, warnings: [...warnings] }
}

// Each submitted movie uses a Chromium compositor and a multithreaded
// encoder. Keep one active stream, with editor previews outside the queue.
const movieQueue = new FairWorkQueue(1)

export function parallelSegmentCount(frames: number, cores = cpus().length) {
  return Math.max(1, Math.min(Math.floor(frames / 30), Math.floor(cores / 2), 3))
}

export async function canRenderSegmentsInParallel(mode: string, _probe?: (sequential: boolean) => Promise<string>) {
  return mode === 'stateless'
}

// Cancel sibling windows/encoders on the first failure, but wait for their
// finally blocks before releasing the movie slot or removing temporary files.
async function together<T extends readonly unknown[]>(controller: AbortController, tasks: T) {
  try { return await Promise.all(tasks) }
  catch (error) {
    controller.abort(error)
    await Promise.allSettled(tasks)
    throw error
  }
}

/** The caller owns the completed movie until dispose(), including after a failed publish. */
export async function prepareVideo(host: DocumentHostService, snapshot: DocumentSnapshot, input: VideoExportRequest,
  signal: AbortSignal, directory: string, report: Report = () => {}, options?: VideoRenderOptions) {
  const { paired = input.alsoPlayback, original, samples, destination, keepUntil } = options ?? {}
  signal.throwIfAborted()
  if (input.format === 'playback-html') throw new Error('请使用纯播放网页导出。')
  const htmlFrames = isHtmlDocument(snapshot) && input.mode === 'frames'
  if (!htmlFrames && (input.stageSelector || input.hideSelector || input.framing === 'content'))
    throw new Error('指定画面区域需要独立网页的逐帧渲染。')
  report(0.02, '正在载入当前稿和本地素材…')
  const closed = new AbortController()
  const rendering = AbortSignal.any([signal, closed.signal])
  const temporary = await mkdtemp(path.join(directory, '.guoling-video-'))
  const dispose = () => rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  let take: { file: string; silent: boolean; discard: string[] } | undefined
  let release: (() => void) | undefined
  try {
    const ext = '.' + input.format
    const picture = path.join(temporary, 'picture' + ext), audio = path.join(temporary, 'audio.pcm')
    const movie = path.join(temporary, 'movie' + ext)
    const warnings = new Set<string>()
    // The default filename (e.g. lantern.gif for lantern.html) may itself
    // be a source asset. Check the same capture that will be rendered.
    const source = isHtmlDocument(snapshot) ? await captureVideoHtml(host, snapshot, rendering) : undefined
    const checkTarget = async (filename: string, replacing?: boolean) => {
      if (source && await matchesHtmlSource(filename, source.sourcePaths(),
        replacing ?? (await selectedExportStamp(filename) !== undefined), source.navigationPaths))
        throw new Error('视频不能覆盖原稿引用的文件或正在编辑的文档，请另选文件名。')
    }
    if (destination) await checkTarget(destination)
    const page = htmlFrames && input.format === 'mp4' ? source : undefined
    if (options?.submitted) release = await movieQueue.acquire(rendering)
    if (samples) samples.frames.length = 0
    if (original && !page) throw new Error('保留原片画面需要逐帧导出独立网页。')
    if (keepUntil !== undefined && !original) throw new Error('保留前段画面需要指定原 MP4。')
    const prefix = original && keepUntil !== undefined ? await picturePrefix(original, keepUntil, input, temporary, rendering) : undefined
    const pictures = options?.submitted && page && !original
      ? await submittedPictures(input, temporary, rendering, options.previous) : undefined
    if (keepUntil !== undefined && !prefix) warnings.add('原片无法按指定位置无损拼接，已用当前稿重新渲染全部画面。')
    if (paired && !page) throw new Error('同时导出纯播放 HTML 需要逐帧导出独立网页的 MP4。')
    const count = videoFrameCount(input.duration, input.fps)
    type WindowRender<T> = (win: BrowserWindow, rect: Electron.Rectangle, stage: Awaited<ReturnType<typeof readFilmStage>>) => Promise<T>
    function prepared<T>(use: WindowRender<T>) {
      return async (win: BrowserWindow, load: (options: { encoding: boolean }) => Promise<void>, issues: string[]) => {
        const cancel = () => closed.abort(new RecordingCancelled('已取消实时录制。'))
        const interrupted = () => closed.abort(new Error('视频渲染窗口意外关闭，请重新导出。'))
        if (input.mode === 'realtime') win.once('close', cancel)
        win.once('closed', interrupted)
        try {
          const rect = await configure(win, input, isGlxV2Model(snapshot.model))
          await load({ encoding: true })
          const stage = htmlFrames ? await readFilmStage(win.webContents.mainFrame, rendering) : undefined
          if (stage && !stage.assetsReady) warnings.add('部分素材未就绪，画面可能不完整。')
          if (htmlFrames) await fitStage(win.webContents, input, warnings, rendering)
          const value = await use(win, rect, stage)
          for (const issue of issues) warnings.add(issue)
          return value
        } finally {
          win.removeListener('closed', interrupted)
          win.removeListener('close', cancel)
        }
      }
    }
    const sequential: WindowRender<Awaited<ReturnType<typeof render>>> = (win, rect) =>
      render(win, rect, input, picture, audio, rendering, report, warnings, isGlxV2Model(snapshot.model), samples, prefix, pictures, () => {
        if (input.mode === 'realtime') take = { file: picture, silent: true, discard: [audio, movie] }
      })
    const capture = prepared(async (win, rect, stage) => {
      const main = win.webContents.mainFrame
      if (!page || !stage?.assetsReady || original || pictures?.comparing)
        return sequential(win, rect, stage)
      const modeInfo = await reviewMode(main, rendering)
      if (modeInfo.hasScenes) return sequential(win, rect, stage)
      const timed = input.audio && await runFrameScript(main,
        "!!document.querySelector('audio[data-at]') && !document.querySelector('video,audio:not([data-at])')", rendering)
      if (input.audio && !stage.parallelAudio && !timed) return sequential(win, rect, stage)
      // Only explicitly stateless scenes without embedded timelines split frames in parallel.
      const segments = modeInfo.direct ? parallelSegmentCount(count) : 1
      if (segments === 1 && !input.audio) return sequential(win, rect, stage)
      const silent = { ...input, audio: false }
      const frames = async () => {
        if (segments === 1) return render(win, rect, silent, picture, audio, rendering, report, warnings, false, samples, undefined, pictures)
        const parts = Array.from({ length: segments }, (_, i) => {
          const from = Math.floor(i * count / segments), to = Math.floor((i + 1) * count / segments)
          return { from, to, frames: to - from, file: path.join(temporary, 'part-' + i + '.mp4') }
        })
        const progress = parts.map(() => 0)
        await together(closed, parts.map((part, i) => {
          const draw: WindowRender<Awaited<ReturnType<typeof render>>> = async (copy, area, info) => {
            if (!info?.assetsReady) throw new Error('分段渲染素材未就绪')
            const update: Report = fraction => {
              progress[i] = Math.min(part.frames, Math.max(0, Math.round((fraction - .05) / .85 * part.to) - part.from))
              const done = progress.reduce((sum, n) => sum + n, 0)
              report(.05 + .85 * done / count, '正在渲染 · ' + done + ' / ' + count + ' 帧')
            }
            return render(copy, area, silent, part.file, audio, rendering, update, warnings, false, samples, undefined, pictures, undefined, part)
          }
          return i ? withCapturedVideo(page, rendering, prepared(draw)) : draw(win, rect, stage)
        }))
        await concatSegments(parts, input.fps, picture, rendering)
        samples?.frames.sort((a, b) => a.seconds - b.seconds)
        return { hasAudio: false, speechEnd: undefined,
          renderStats: { frames: count, redrawn: count, encoded: count, reusedPrefix: 0, reusedSuffix: 0 } }
      }
      if (!input.audio) return frames()
      const levels = samples && [...reviewClockSteps(samples.seconds, input, true)].map(({ seconds }) => ({ seconds, sound: undefined as string | undefined }))
      const [video, track] = await together(closed, [frames(),
        collectAudio(page, input, audio, rendering, () => {}, warnings, levels)] as const)
      // Authored Web Audio or extra media can appear after startup. Discard
      // speculative outputs and record from one clock unless explicitly allowed.
      if (!stage.parallelAudio && !track.timedOnly) {
        await Promise.all([picture, audio].map(file => rm(file, { force: true })))
        if (samples) samples.frames.length = 0
        return withCapturedVideo(page, rendering, prepared(sequential))
      }
      for (const frame of samples?.frames ?? []) frame.sound = levels?.find(l => l.seconds === frame.seconds)?.sound
      return { ...video, hasAudio: track.audio, speechEnd: track.speechEnd }
    })
    const mix = original && page && keepUntil === undefined ? await collectAudio(page, input, audio, rendering, report, warnings) : undefined
    const { hasAudio, speechEnd, renderStats } = mix ? { hasAudio: mix.audio, speechEnd: mix.speechEnd,
      renderStats: { frames: count, redrawn: count, encoded: 0, reusedPrefix: count, reusedSuffix: 0 } }
      : source ? await withCapturedVideo(source, rendering, capture)
      : await withVideoSource(host, snapshot, { signal: rendering, pageId: input.pageId }, capture)
    checkExportAudio(input, hasAudio, warnings)
    if (mix && !mix.audio) throw new Error('当前稿没有采集到声音，未替换原片音轨。')
    report(0.98, mix ? '正在保留画面并替换声音…' : input.format === 'gif' ? '正在写入 GIF 文件…' : '正在写入视频文件…')
    if (hasAudio) await muxVideo(input, mix && original ? original : picture, audio, movie, rendering)
    if (hasAudio && take) take = { file: movie, silent: false, discard: [picture, audio] }
    rendering.throwIfAborted()
    // The second operation owns its own permission, cancellation and output.
    // Keep only the captured source and original PCM, even for silent movies.
    let encodedTrack: string | undefined
    const playback = paired ? page && (async (playerSignal: AbortSignal) => {
      playerSignal.throwIfAborted()
      checkPortableResources(page.captured.closure)
      if (hasAudio) encodedTrack ??= await encodePlaybackTrack(audio, playerSignal)
      return buildPlayer(page, input, new Set(warnings), playerSignal, encodedTrack, speechEnd)
    }) : undefined
    // A completed live take can be recovered independently of its temporary tracks.
    if (take && !paired) for (const part of take.discard) await rm(part, { force: true }).catch(() => {})
    return { path: hasAudio ? movie : picture, hasAudio, speechEnd, warnings: [...warnings], dispose, playback, checkTarget,
      captureStatus: source?.captureStatus, renderStats, pictureFrames: pictures?.packed() }
  } catch (error) {
    if (take && !signal.aborted && !(closed.signal.reason instanceof RecordingCancelled)) {
      for (const part of take.discard) await rm(part, { force: true }).catch(() => {})
      throw new UserFacingError('实时录制待取回', error instanceof Error ? error.message : '视频导出未完成。',
        (error instanceof UserFacingError ? error.suggestion : '') +
        (take.silent ? '已保留无声画面，请打开 ' : '已保留成片，请打开 ') + take.file)
    }
    await dispose()
    rendering.throwIfAborted()
    throw error
  } finally { release?.() }
}

// Cancellation can coincide with an unconfirmed publication. Always show both
// possible locations, including the generated filename after a collision.
class UnconfirmedVideoPublication extends UserFacingError {
  constructor(target: string, candidate: string) {
    super('视频导出结果待确认', '未能确认目标视频是否已写入。',
      '请先检查 ' + target + '。若未写入，请检查 ' + candidate + '，可将临时文件的扩展名改为 ' + path.extname(target) + ' 后播放。')
  }
}

async function publishVideo(candidate: string, target: string, selected: string | undefined, signal: AbortSignal, realtime: boolean) {
  let retain = false
  try {
    await publishSelectedExport(candidate, target, selected, signal)
    return target
  } catch (error) {
    retain = error instanceof DocumentSaveFailure && error.publication === 'unknown'
    if (retain) throw new UnconfirmedVideoPublication(target, candidate)
    signal.throwIfAborted()
    const conflict = (error as NodeJS.ErrnoException).code === 'EEXIST'
    if (!realtime) {
      if (!conflict) throw error
      throw new UserFacingError('视频导出失败', '编码期间目标文件发生变化，未覆盖。', '请核对文件或选择新文件名。')
    }
    // Only a confirmed collision permits another publication. For an occupied
    // or inaccessible target keep this take in place for manual recovery.
    retain = true
    const recovery = '请将 ' + candidate + ' 的扩展名改为 ' + path.extname(target) + ' 后播放。'
    if (!conflict) throw new UserFacingError('实时录制待取回', '请先核对目标视频。若未写入，可取回本次录制。', recovery)
    const recovered = path.join(path.dirname(target), '实时录制-' + randomUUID() + path.extname(target))
    try {
      await publishNewFile(candidate, recovered)
      retain = false
      return recovered
    } catch (failure) {
      if (failure instanceof DocumentSaveFailure && failure.publication === 'unknown') throw new UnconfirmedVideoPublication(recovered, candidate)
      throw new UserFacingError('实时录制已保留', '目标文件已变化，未覆盖。无法自动另存本次录制。', recovery)
    }
  } finally { if (!retain && (selected === undefined || realtime)) await rm(candidate, { force: true }).catch(() => {}) }
}

export async function exportVideo(parent: BrowserWindow, host: DocumentHostService, input: VideoExportRequest,
  controller: AbortController, send: (update: VideoExportProgress) => void): Promise<VideoExportResult | null> {
  const { signal } = controller
  const report: Report = (progress, message) => send({ requestId: input.requestId, progress, message })
  try {
    const snapshot = await host.registry.get(input.documentId).drain()
    const { binding, revision, epoch } = snapshot
    if (epoch !== input.epoch || revision !== input.revision ||
      (binding.kind === 'file' ? binding.bindingVersion : null) !== input.bindingVersion)
      throw new Error('文档或文件位置已变化，请重新导出。')
    const filename = binding.kind === 'file' ? binding.path : binding.suggestedName
    if (input.format === 'playback-html') {
      const { bytes, sourcePaths, navigationPaths, warnings } = await preparePlaybackHtml(host, snapshot, input, signal, report)
      report(0.95, '请选择纯播放网页的保存位置…')
      const result = await writeHtmlFile(parent, path.parse(filename).name + ' - 纯播放.html',
        { bytes, sourcePaths, navigationPaths, signal }, binding.kind === 'file' ? binding.path : undefined)
      return result && { ...result, warning: warnings.join(' ') || undefined }
    }
    let original: string | undefined
    if (input.replaceSound) {
      if (!isHtmlDocument(snapshot)) throw new Error('请打开用来采集声音的网页原稿。')
      const source = await dialog.showOpenDialog(parent, { title: '选择要保留画面的 MP4', properties: ['openFile'],
        filters: [{ name: 'MP4 视频', extensions: ['mp4'] }] })
      if (source.canceled || signal.aborted) return null
      original = source.filePaths[0]
      if (!original) return null
      input = { ...input, ...await originalSettings(original, signal) }
      report(0.01, '请选择换声后 MP4 的保存位置…')
    }
    const stamp = original && await selectedExportStamp(original)
    const ext = '.' + input.format
    const { canceled, filePath } = await dialog.showSaveDialog(parent, {
      title: input.format === 'gif' ? '导出 GIF' : '导出视频', defaultPath: path.join(binding.kind === 'file' ? path.dirname(filename) : app.getPath('videos'),
        original ? path.parse(original).name + ' - 换声.mp4' : path.parse(filename).name + ext),
      filters: [{ name: input.format === 'gif' ? 'GIF 动图' : input.format === 'mp4' ? 'MP4 视频' : 'WebM 视频', extensions: [input.format] }],
      properties: ['showOverwriteConfirmation'],
    })
    if (canceled || !filePath || signal.aborted) return null
    if (original && sameWorkspacePath(original, filePath)) throw new Error('请另存换声成片，保留原片。')
    if (path.extname(filePath).toLowerCase() !== ext) throw new Error('保存文件名应以 ' + ext + ' 结尾。')
    // A long render must not overwrite a file changed since the save dialog.
    const selected = await selectedExportStamp(filePath)
    const realtime = input.mode === 'realtime'
    const video = await prepareVideo(host, snapshot, input, signal, path.dirname(filePath), report,
      { destination: filePath, paired: input.alsoPlayback, original })
    let retain = realtime
    try {
      if (original && await selectedExportStamp(original) !== stamp) throw new Error('原片已变化，请重新选择。')
      // The picker owns overwrite intent. The publication owner handles a changed
      // destination, including a directory that replaced the selected file.
      await video.checkTarget(filePath, selected !== undefined)
      signal.throwIfAborted()
      // New files and non-repeatable takes must survive an uncertain publication.
      let candidate = video.path
      if (selected === undefined || realtime) {
        candidate = path.join(path.dirname(filePath), '.guoling-video-' + randomUUID() + '.tmp')
        await fs.rename(video.path, candidate)
      }
      retain = false
      const saved = await publishVideo(candidate, filePath, selected, signal, realtime)
      if (saved !== filePath) video.warnings.push('录制期间目标文件发生变化，未覆盖。本次录制已另存到同一目录。')
      const movie = { path: saved, warning: video.warnings.join(' ') || undefined }
      if (!video.playback) return movie
      // Publication is final. A cancelled or failed second save must still
      // return the first path, without attempting to render or write it again.
      try {
        send({ requestId: input.requestId, progress: 0.99, message: 'MP4 已导出，正在生成纯播放 HTML…', written: movie })
        const { bytes, sourcePaths, navigationPaths, warnings } = await video.playback(signal)
        report(0.99, '请选择纯播放 HTML 的保存位置…')
        const result = await writeHtmlFile(parent, path.parse(filePath).name + ' - 纯播放.html',
          { bytes, sourcePaths, navigationPaths, signal }, filePath)
        const warning = warnings.filter(issue => !video.warnings.includes(issue)).join(' ') || undefined
        return { ...movie, playback: result ? { status: 'written', path: result.path, warning } : { status: 'cancelled' } }
      } catch (error) {
        if (signal.aborted) return { ...movie, playback: { status: 'cancelled' } }
        const { message, suggestion } = normalizeDesktopError(error, { code: 'VIDEO_PLAYER_FAILED', title: '纯播放 HTML 未导出',
          message: error instanceof Error ? error.message : '未能生成播放网页。', suggestion: '请检查网页素材和保存位置。' })
        return { ...movie, playback: { status: 'failed', reason: message + suggestion } }
      }
    } catch (error) {
      if (retain && !signal.aborted) throw new UserFacingError('实时录制待取回',
        error instanceof Error ? error.message : '未能保存录制。', '已保留成片，请打开 ' + video.path)
      throw error
    } finally {
      if (!retain || signal.aborted) await video.dispose()
    }
  } catch (error) {
    if (error instanceof UnconfirmedVideoPublication) throw error
    if (signal.aborted || error instanceof RecordingCancelled) return null
    if (error instanceof UserFacingError) throw error
    throw new UserFacingError(input.format === 'gif' ? 'GIF 导出失败' : '视频导出失败', error instanceof Error ? error.message : '无法生成视频。',
      '请检查本地素材和保存位置后重试。', { cause: error })
  }
}
