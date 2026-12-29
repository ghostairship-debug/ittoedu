import { useLayoutEffect, useRef } from 'react'
import type { VideoTimeline } from '../../shared/html/videoTimeline'
import { stopVideoTimeline, syncVideoTimeline } from '../../shared/html/videoTimelineRuntime'

/** Use the delivered player's clock. Existing WebVTT remains on source time. */
export function GlxClipPreview({ url, timeline, vtt, close, fail }: {
  url: string; timeline: VideoTimeline; vtt?: string; close(): void; fail(error: unknown): void
}) {
  const player = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    const video = player.current!
    const path = vtt && URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
    if (path) {
      const track = document.createElement('track')
      track.default = true
      track.kind = 'captions'
      track.src = path
      video.append(track)
    }
    video.src = url
    video.setAttribute('data-gl-video-timeline', JSON.stringify(timeline))
    syncVideoTimeline(video)
    void video.play().catch(() => { /* Native controls remain available. */ })
    return () => {
      video.pause()
      stopVideoTimeline(video)
      video.removeAttribute('src')
      video.replaceChildren()
      if (path) URL.revokeObjectURL(path)
    }
  }, [url, vtt, timeline])
  return <div className="glx-clip-preview">
    <video ref={player} controls playsInline aria-label="成片预览"
      crossOrigin={timeline.audio && url.startsWith('glx-media://stream/') ? 'anonymous' : undefined}
      onError={() => {
      fail(new Error('无法预览成片，请先检查媒体。')); close()
    }} />
    <button type="button" onClick={close}>返回原片</button>
  </div>
}
