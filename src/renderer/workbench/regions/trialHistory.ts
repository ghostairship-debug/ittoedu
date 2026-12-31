import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { base64ToBytes } from '../../../shared/base64'
import { visualRegionSchema } from '../../../shared/workbench/visualRegion'
import { htmlPreviewSource } from '../../documentFiles/html/htmlRegionTargets'
import { regionView, type RegionFrame } from './captureRegionFrame'
import { intersection, type Box } from './regionGeometry'

const durationMs = 8000
const sampleMs = 100
const maxDataLength = 32 * 1024 * 1024

export type TrialSample = { seconds: number; capturedAt: number; dataUrl: string }
export type TrialHistory = Pick<RegionFrame, 'bounds' | 'location'> & { samples: TrialSample[]; notice?: string }

function frameBounds(frame: HTMLIFrameElement, viewport: Box) {
  const clip = intersection(frame.getBoundingClientRect(), viewport)
  if (!clip) return
  const x = Math.ceil(clip.x), y = Math.ceil(clip.y)
  const width = Math.floor(clip.x + clip.width) - x, height = Math.floor(clip.y + clip.height) - y
  if (width > 0 && height > 0) return { x, y, width, height }
}

/** One active, visible preview. A slow capture delays the next one instead of queuing screenshots. */
export function recordTrial(documents: () => readonly ExecutionDocumentReference[], progress: (seconds: number) => void,
  complete: (history: TrialHistory) => void) {
  const view = regionView(documents())
  const frame = view.tab.querySelector<HTMLIFrameElement>('.html-preview-pane__body > iframe[title="HTML 预览"]')
  const bounds = frame && frameBounds(frame, view.bounds)
  if (!frame || !bounds) throw new Error('请先打开网页预览。')
  if (frame.dataset.authoringActive) throw new Error('请先结束编辑或拖动画布，恢复网页交互。')
  const source = htmlPreviewSource(frame)
  const location = { ...view.location, revision: source && source.documentId === view.location.documentId ? source.revision : undefined }
  const current = () => documents().find(ref => ref.documentId === location.documentId)
  const sameView = () => frame.isConnected && !frame.dataset.authoringActive && view.sameView()
    && (source ? source.current() : !htmlPreviewSource(frame)) && current()?.revision === view.location.revision
    && JSON.stringify(frameBounds(frame, view.bounds)) === JSON.stringify(bounds)
  const samples: TrialSample[] = []
  let active = true, rolling = false, started = 0, timer = 0, deadline = 0, paint = 0, size = 0
  const trim = (now: number) => {
    while (samples.length && (now - samples[0].capturedAt >= durationMs || size > maxDataLength))
      size -= samples.shift()!.dataUrl.length
  }
  const dispose = () => {
    if (!active) return
    active = false
    cancelAnimationFrame(paint)
    window.clearTimeout(timer)
    window.clearTimeout(deadline)
    frame.removeEventListener('load', changed)
    document.removeEventListener('visibilitychange', hidden)
    window.removeEventListener('blur', hidden)
    document.body.classList.remove('visual-region-capturing', 'trial-recording')
  }
  const stop = (notice?: string) => {
    if (!active) return
    dispose()
    if (rolling) trim(Date.now())
    complete({ bounds, location, samples, notice })
  }
  function changed() { stop('预览已切换，记录已停止。') }
  // Moving focus into the preview also blurs its parent window.
  function hidden() {
    if (document.hidden || !document.hasFocus()) stop('窗口已切换，记录已停止。')
  }
  const tick = async () => {
    const request = Date.now()
    hidden()
    if (!active) return
    if (!rolling && started && request - started >= durationMs) return stop()
    try {
      if (!sameView()) return changed()
      // Electron can still return the previous compositor surface on the first read,
      // even after two paints. Flush it with one pixel before starting the clock.
      if (!started) {
        await view.capture({ x: bounds.x, y: bounds.y, width: 1, height: 1 })
        if (active) paint = requestAnimationFrame(() => {
          started = Date.now()
          // A delayed screenshot must not hold the controls past the recording window.
          if (!rolling) deadline = window.setTimeout(() => stop(), durationMs)
          void tick()
        })
        return
      }
      const { capturedAt, dataUrl } = await view.capture(bounds)
      hidden()
      if (!active) return
      if (!rolling && capturedAt - started >= durationMs) return stop()
      if (!sameView()) return changed()
      if (current()?.htmlFocus?.page?.index !== location.page) location.page = undefined
      const seconds = (capturedAt - started) / 1000
      samples.push({ capturedAt, seconds, dataUrl })
      size += dataUrl.length
      if (rolling) trim(capturedAt)
      else {
        if (size >= maxDataLength) return stop('本次画面较大，已保留前面的记录。')
        progress(seconds)
      }
      timer = window.setTimeout(tick, Math.max(0, request + sampleMs - Date.now()))
    } catch (error) {
      stop(error instanceof Error ? error.message : '读取试播画面失败。')
    }
  }
  frame.addEventListener('load', changed)
  document.addEventListener('visibilitychange', hidden)
  window.addEventListener('blur', hidden)
  document.body.classList.add('visual-region-capturing', 'trial-recording')
  // Wait for the selection menu and author controls to leave the compositor.
  paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => void tick()) })
  return { bounds, stop, dispose, keepRecent() { rolling = true; window.clearTimeout(deadline) } }
}

export function nearestSample(samples: readonly TrialSample[], seconds: number) {
  return samples.reduce((best, sample, i) =>
    Math.abs(sample.seconds - seconds) < Math.abs(samples[best].seconds - seconds) ? i : best, 0)
}

/** An explicit moment survives trimming. A range-only selection uses the actual sample nearest its middle. */
export function trialSelection(samples: readonly TrialSample[], cursor?: number, range?: [number, number]) {
  const last = samples.length - 1
  const main = cursor ?? (range ? nearestSample(samples, (samples[range[0]].seconds + samples[range[1]].seconds) / 2) : last)
  const [start, end] = range ?? [main, main]
  const others = cursor === undefined || main < start || main > end ? [start, end] : [main - 1, main + 1]
  const frames = [...new Set(others)].filter(i => i >= start && i <= end && i !== main).map(i => samples[i])
  return { main, trial: { seconds: samples[main].seconds, start: samples[start].seconds, end: samples[end].seconds, frames } }
}

/** The recorder already clipped each frame to the visible site. Only user-drawn crops need a mask. */
export async function wholeTrial(history: TrialHistory, { main, trial }: ReturnType<typeof trialSelection>, id: string) {
  const { width, height } = history.bounds, viewport = { width, height }
  const sample = history.samples[main]
  const bytes = ({ dataUrl }: TrialSample) => base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const region = visualRegionSchema.parse({ ...history.location, id, capturedAt: sample.capturedAt,
    viewport, mode: 'rectangle', crop: { x: 0, y: 0, ...viewport }, candidates: [], trialSeconds: trial.seconds,
    comparison: { source: 'trial', start: trial.start, end: trial.end, frames: [] } })
  return { region, bytes: bytes(sample), frames: trial.frames.map(frame => ({ seconds: frame.seconds, bytes: bytes(frame) })) }
}
