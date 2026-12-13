const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Find a whole-glyph wrap point without remeasuring every growing prefix. */
function lineEnd(ctx: CanvasRenderingContext2D, text: string, segments: Intl.Segments, start: number, width: number) {
  let fit = start, probe = Math.min(text.length, start + 16)
  for (;;) {
    const last = segments.containing(probe - 1)!
    const end = last.index + last.segment.length
    if (ctx.measureText(text.slice(start, end)).width <= width) {
      if (end === text.length) return end
      fit = end
      probe = Math.min(text.length, start + 2 * (fit - start))
      continue
    }
    let high = last.index
    while (fit < high) {
      const middle = segments.containing(Math.floor((fit + high) / 2))!
      const next = middle.index + middle.segment.length
      if (ctx.measureText(text.slice(start, next)).width <= width) fit = next
      else high = middle.index
    }
    // A glyph wider than its box still owns a line, even when it spans many code points.
    return fit === start ? start + segments.containing(start)!.segment.length : fit
  }
}

/** Lazy so clipped layers don't pay the layout cost for offscreen paragraphs. */
export function* canvasTextLines(ctx: CanvasRenderingContext2D, text: string, width: number) {
  for (const paragraph of text.split(/\r\n?|\n/)) {
    if (!paragraph || paragraph.length <= 64 && ctx.measureText(paragraph).width <= width) {
      yield paragraph
      continue
    }
    const segments = graphemes.segment(paragraph)
    for (let start = 0; start < paragraph.length;) {
      const end = lineEnd(ctx, paragraph, segments, start, width)
      yield paragraph.slice(start, end)
      start = end
    }
  }
}
