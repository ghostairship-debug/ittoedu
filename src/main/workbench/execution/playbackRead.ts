// playbackShell serializes the export settings before the embedded source.
// The first authorized page is enough. Never evaluate the player or unpack media.
export function playbackRead(text: string): string | undefined {
  const ready = text.indexOf('guoling.playback.ready')
  if (ready < 0 || !text.includes('<script>((__name) => (') || !text.includes('guoling.export.clock')) return
  const start = text.indexOf(')({"title":', ready)
  if (start < 0) return
  const end = text.indexOf(',"source":"', start)
  if (end < 0) return
  try {
    const { width, height, fps, duration } = JSON.parse(text.slice(start + 2, end) + '}')
    if (![width, height, fps, duration].every(n => Number.isFinite(n) && n > 0)) return
    return `果铃导出的纯播放网页，内嵌动画副本。画面 ${width}×${height}，${fps} fps，时长 ${duration} 秒。用同一路径和 range（如 [0,2000]）读取原文。`
  } catch { return }
}
