import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, dialog, screen, type BrowserWindow, type WebContents } from 'electron'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { UserFacingError } from '../../../shared/errors'
import { DocumentSaveFailure } from '../../../shared/workbench/documentSave'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import type { VideoExportProgress, VideoExportRequest } from '../../../shared/workbench/videoExport'
import { shouldShowApplicationWindows } from '../../windowVisibility'
import type { DocumentHostService } from '../DocumentHostService'
import { documentFileStamp } from '../documentJournal'
import { publishNewFile } from '../publishNewFile'
import { serializeExport } from '../workbenchDeliveryAdapters'
import { videoAudioSource, writeVideoAudio } from './videoAudio'
import { videoClockFrame, videoClockSource } from './videoClock'
import { encodeVideo, muxVideo } from './videoEncoder'
import { withVideoSource } from './videoSource'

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

async function configure(win: BrowserWindow, input: Pick<VideoExportRequest, 'width' | 'height' | 'mode' | 'audio' | 'duration'>, glx: boolean) {
  const { width, height, mode, audio, duration } = input
  const { workAreaSize, scaleFactor } = screen.getPrimaryDisplay()
  // Capture the viewport at output pixel density. A 2x display otherwise
  // asks Chromium to read back four times as many pixels per frame.
  const scale = mode === 'realtime'
    ? Math.min(1 / scaleFactor, (workAreaSize.width - 32) / width, (workAreaSize.height - 96) / height)
    : 1 / scaleFactor
  const rect = { x: 0, y: 0, width: Math.ceil(width * scale), height: Math.ceil(height * scale) }
  win.removeMenu()
  win.setResizable(false)
  win.setContentSize(rect.width, rect.height)
  win.center()
  const client = win.webContents.debugger
  client.attach('1.3')
  await client.sendCommand('Page.enable')
  await client.sendCommand('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false, scale, dontSetVisibleSize: true,
  })
  const source = [mode === 'frames' && videoClockSource(), audio && videoAudioSource(duration),
    glx && mode === 'realtime' && pageKeySource].filter(Boolean).join(';\n')
  if (source) await client.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source })
  return rect
}

// Advance the host first. A GLX page change can replace its child frames.
// Newly mounted frames start at zero, not at the elapsed time of the movie.
async function sample(contents: WebContents, seconds: number, warnings: Set<string>, glx: boolean, paint = true) {
  const main = contents.mainFrame
  const advance = async (frame: Electron.WebFrameMain) => {
    try {
      const result = await frame.executeJavaScript(videoClockFrame(seconds)) as { time: number; pendingMedia: number } | null
      if (!result) {
        if (frame === main) throw new Error('无法启动逐帧时间轴，请改用实时录制。')
        if (frame.url !== 'about:blank') warnings.add('部分嵌入页面未按时间轴播放，请检查动画或尝试实时录制。')
      } else if (result.pendingMedia) warnings.add('部分视频帧未能及时解码，请检查嵌入的视频。')
      return result?.time
    } catch (error) {
      if (!frame.detached) throw error
    }
  }
  const time = await advance(main)
  const stepped = new Set([main])
  do {
    if (glx) await main.executeJavaScript(`(async () => {
      const page = document.querySelector('body > section[data-page]:not([hidden])')
      if (page && [...page.querySelectorAll('iframe[data-view]')].some(frame =>
        frame.contentDocument?.URL === 'about:blank' || frame.contentDocument?.readyState !== 'complete'))
        await window.reader.ready()
    })()`)
    const children = main.framesInSubtree.filter(frame => !stepped.has(frame) && !frame.detached)
    if (!children.length) break
    children.forEach(frame => stepped.add(frame))
    await Promise.all(children.map(advance))
  } while (glx)
  if (paint) await main.executeJavaScript("window[Symbol.for('guoling.export.clock')].paint()")
  return time
}

/** Inspect an ordered selection of instants from one isolated playback of the saved page. */
export async function samplePageFrames(host: DocumentHostService, snapshot: DocumentSnapshot, seconds: number[], signal: AbortSignal) {
  if (snapshot.dirty || snapshot.binding.kind !== 'file' || !isHtmlDocument(snapshot))
    throw new Error('需要已保存的 HTML 原稿才能核对动画。')
  if (!seconds.every(second => Number.isFinite(second) && second >= 0))
    throw new Error('动画核对时间点无效。')
  return withVideoSource(host, snapshot, { signal }, async (win, load, issues) => {
    const destroy = () => { if (!win.isDestroyed()) win.destroy() }
    signal.addEventListener('abort', destroy, { once: true })
    try {
      const width = 1024, height = 576
      const rect = await configure(win, { width, height, mode: 'frames', audio: false, duration: seconds.at(-1) ?? 0 }, false)
      await load()
      const warnings = new Set<string>()
      const frames: { seconds: number; url: string }[] = []
      // The first step sets the time origin. Run rAF and timers at 25 fps
      // between captures, waiting for a composite only on the requested frames.
      let tick = 0
      for (const target of seconds) {
        while (tick / 25 < target) {
          signal.throwIfAborted()
          await sample(win.webContents, tick++ / 25, warnings, false, false)
        }
        if (tick / 25 === target) tick++
        signal.throwIfAborted()
        const time = await sample(win.webContents, target, warnings, false)
        if (time === undefined) throw new Error('当前动画页面已关闭，未取到画面。')
        const captured = await win.webContents.capturePage(rect, { stayAwake: true })
        if (captured.isEmpty()) throw new Error('无法取得当前动画画面。')
        const size = captured.getSize()
        const image = size.width === width && size.height === height ? captured : captured.resize({ width, height, quality: 'best' })
        frames.push({ seconds: time, url: image.toDataURL() })
      }
      return { frames, warnings: [...new Set([...warnings, ...issues])] }
    } finally {
      signal.removeEventListener('abort', destroy)
    }
  })
}

type Report = (progress: number, message: string) => void
async function render(win: BrowserWindow, rect: Electron.Rectangle, input: VideoExportRequest, picture: string, audio: string,
  signal: AbortSignal, report: Report, warnings: Set<string>, glx: boolean) {
  const { width, height, mode, duration, fps } = input
  const realtime = mode === 'realtime'
  const contents = win.webContents
  const total = Math.ceil(duration * fps)
  let startedAt: number | undefined
  await encodeVideo(input, picture, signal, async write => {
    if (realtime && shouldShowApplicationWindows()) {
      const pageKeys = glx && await contents.executeJavaScript("!!document.querySelector('body > nav #next')")
      win.setSkipTaskbar(false)
      win.setTitle('实时录制中 · ' + (pageKeys ? 'Page Up / Page Down 翻页 · ' : '') + '关闭窗口将取消导出')
      contents.setAudioMuted(!input.audio)
      win.show()
    }
    const start = performance.now()
    if (realtime) startedAt = Date.now()
    let lastUpdate = -Infinity, repeated = 0
    for (let index = 0; index < total;) {
      signal.throwIfAborted()
      if (realtime) {
        const wait = start + index * 1000 / fps - performance.now()
        if (wait > 0) await delay(wait, undefined, { signal })
      } else await sample(contents, index / fps, warnings, glx)
      const captured = await contents.capturePage(rect, { stayAwake: true })
      if (captured.isEmpty()) throw new Error('无法读取作品画面，请检查页面是否正常显示。')
      const size = captured.getSize()
      const image = (size.width === width && size.height === height ? captured :
        captured.resize({ width, height, quality: 'best' })).toBitmap()
      if (image.length !== width * height * 4) throw new Error('作品窗口像素尺寸已改变，请重新导出。')
      await write(image)
      index++
      // Slow machines must not speed up interactive playback or move its sound.
      if (realtime) {
        const due = Math.min(total, Math.floor((performance.now() - start) * fps / 1000))
        while (index < due) {
          await write(image)
          index++
          repeated++
        }
      }
      if (performance.now() - lastUpdate >= 125 || index === total) {
        lastUpdate = performance.now()
        const message = realtime ? `正在录制 · ${(index / fps).toFixed(1)} / ${duration} 秒` : `正在渲染 · ${index} / ${total} 帧`
        report(0.05 + 0.85 * index / total, message)
      }
    }
    if (realtime) {
      const wait = start + duration * 1000 - performance.now()
      if (wait > 0) await delay(wait, undefined, { signal })
      contents.setAudioMuted(true)
      win.hide()
      if (repeated) warnings.add(`实时录制有 ${repeated} 帧沿用了上一帧画面，降低帧率或选择逐帧渲染可改善流畅度。`)
    }
    report(0.91, '正在完成视频编码…')
  })
  if (!input.audio) return false
  report(0.94, '正在合成作品声音…')
  const plan = await writeVideoAudio(contents.mainFrame.framesInSubtree, audio, duration, signal, startedAt)
  for (const warning of plan.warnings) warnings.add(warning)
  return plan.audio
}

async function videoTargetStamp(filename: string) {
  try {
    const stat = await lstat(filename, { bigint: true })
    if (!stat.isFile()) throw new Error('视频导出目标不是普通文件，请另选保存位置。')
    return documentFileStamp(stat)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

// The picker confirms only the file present before encoding. Serialize the
// final check and publication with other workbench exports to this path.
function publishVideo(encoded: string, target: string, selected: string | undefined, signal: AbortSignal) {
  return serializeExport(target, async () => {
    const changed = () => new UserFacingError('视频导出失败', '编码期间目标文件发生变化，未覆盖。', '请核对文件或选择新文件名。')
    signal.throwIfAborted()
    if (selected !== undefined) {
      if (await videoTargetStamp(target) !== selected) throw changed()
      signal.throwIfAborted()
      return rename(encoded, target)
    }
    // publishNewFile requires a sibling. Move the completed video on its
    // own volume so even large recordings need no second copy.
    const candidate = path.join(path.dirname(target), '.guoling-video-' + randomUUID() + '.tmp')
    await rename(encoded, candidate)
    let retain = false
    try {
      signal.throwIfAborted()
      await publishNewFile(candidate, target)
    } catch (error) {
      retain = error instanceof DocumentSaveFailure && error.publication === 'unknown'
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw changed()
      throw error
    } finally { if (!retain) await rm(candidate, { force: true }).catch(() => {}) }
  })
}

export async function exportVideo(parent: BrowserWindow, host: DocumentHostService, input: VideoExportRequest,
  controller: AbortController, send: (update: VideoExportProgress) => void) {
  const { signal } = controller
  const report: Report = (progress, message) => send({ requestId: input.requestId, progress, message })
  let temporary: string | undefined
  try {
    const snapshot = await host.registry.get(input.documentId).drain()
    const { binding, revision, epoch } = snapshot
    if (epoch !== input.epoch || revision !== input.revision ||
      (binding.kind === 'file' ? binding.bindingVersion : null) !== input.bindingVersion)
      throw new Error('文档或文件位置已变化，请重新导出。')
    const filename = binding.kind === 'file' ? binding.path : binding.suggestedName
    const ext = '.' + input.format
    const { canceled, filePath } = await dialog.showSaveDialog(parent, {
      title: '导出视频', defaultPath: path.join(binding.kind === 'file' ? path.dirname(filename) : app.getPath('videos'),
        path.parse(filename).name + ext),
      filters: [{ name: input.format === 'mp4' ? 'MP4 视频' : 'WebM 视频', extensions: [input.format] }],
      properties: ['showOverwriteConfirmation'],
    })
    if (canceled || !filePath || signal.aborted) return null
    if (path.extname(filePath).toLowerCase() !== ext) throw new Error('保存文件名应以 ' + ext + ' 结尾。')
    const selected = await videoTargetStamp(filePath)
    report(0.02, '正在载入当前稿和本地素材…')
    // Publish on the same volume, only after a complete encode and audio mux.
    temporary = await mkdtemp(path.join(path.dirname(filePath), '.guoling-video-'))
    const picture = path.join(temporary, 'picture' + ext), audio = path.join(temporary, 'audio.pcm')
    const movie = path.join(temporary, 'movie' + ext)
    const warnings = new Set<string>()
    const hasAudio = await withVideoSource(host, snapshot, { signal, pageId: input.pageId }, async (win, load, issues) => {
      const cancel = () => controller.abort()
      const destroy = () => { if (!win.isDestroyed()) win.destroy() }
      win.once('close', cancel)
      signal.addEventListener('abort', destroy, { once: true })
      try {
        const glx = isGlxV2Model(snapshot.model)
        const rect = await configure(win, input, glx)
        await load()
        const sound = await render(win, rect, input, picture, audio, signal, report, warnings, glx)
        for (const issue of issues) warnings.add(issue)
        return sound
      } finally {
        signal.removeEventListener('abort', destroy)
        win.removeListener('close', cancel)
      }
    })
    report(0.98, '正在写入视频文件…')
    if (hasAudio) await muxVideo(input, picture, audio, movie, signal)
    signal.throwIfAborted()
    await publishVideo(hasAudio ? movie : picture, filePath, selected, signal)
    return { path: filePath, warning: [...warnings].join(' ') || undefined }
  } catch (error) {
    if (error instanceof DocumentSaveFailure && error.publication === 'unknown')
      throw new UserFacingError('视频导出结果待确认', '未能确认目标视频是否已写入。',
        '请先检查目标视频和同目录下的 .guoling-video-*.tmp 临时文件。', { cause: error })
    if (signal.aborted) return null
    if (error instanceof UserFacingError) throw error
    throw new UserFacingError('视频导出失败', error instanceof Error ? error.message : '无法生成视频。',
      '请检查本地素材和保存位置后重试。', { cause: error })
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
