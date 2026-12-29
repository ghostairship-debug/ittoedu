/** One source clock for the author, the preview and the offline reader.
 * The author can scrub the full original while stopped. */
export const mediaClock = `function watchClip(media, editing = false) {
  let timer
  // Seeking hides a native poster, even while playback is still paused.
  let poster = !editing && media.paused && !!media.poster
  function sync(event) {
    clearTimeout(timer)
    if (event?.type === 'play' || event?.type === 'seeking' || !media.paused) poster = false
    if (!media.readyState || editing && media.paused) return
    const start = Number(media.dataset.clipStart ?? 0)
    const end = Number(media.dataset.clipEnd ?? Infinity)
    const stop = Math.min(end, media.duration)
    if (stop <= start) {
      media.pause()
      if (!editing) media.replaceWith('入点超出原片时长（' + media.duration.toFixed(2) + ' 秒），请调整裁剪。')
      return
    }
    if (poster) return
    const now = media.currentTime
    if (now < start - 0.000001 || (event?.type === 'play' && now >= stop - 0.000001)) {
      media.currentTime = start
      return
    }
    if (now >= stop) {
      if (media.loop && !media.paused && !media.seeking) {
        media.currentTime = start
        return
      }
      // A trimmed cut stops before native playback ends. A user scrubbing
      // with playback paused must not produce an extra completion.
      const finished = !media.paused && !media.seeking && end < media.duration
      media.pause()
      if (now > stop + 0.000001) media.currentTime = stop
      if (finished) media.dispatchEvent(new Event('ended'))
      return
    }
    if (!media.paused && !media.seeking && media.readyState >= 3 && media.playbackRate > 0 && end < media.duration) {
      timer = setTimeout(sync, Math.max(5, (stop - now) * 1000 / media.playbackRate))
    }
  }
  for (const name of ['loadedmetadata','durationchange','play','playing','pause','timeupdate','seeking','seeked','ratechange','glx.clip'])
    media.addEventListener(name, sync)
  sync()
}`
