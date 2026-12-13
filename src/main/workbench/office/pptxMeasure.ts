// Estimate visual lines, preserving the author's paragraphs and leaving actual
// wrapping to Office. A full-width ideograph takes one em, unlike a Latin digit.
export function emWidth(text: string) {
  let width = 0
  for (const char of text) {
    if (/[ ilI.,:!|'‘’]/.test(char)) width += .35
    else if (/[a-z0-9]/.test(char)) width += .65
    else if (/[A-Z]/.test(char) && char !== 'M' && char !== 'W') width += .8
    else width++
  }
  return width
}

export function measure(text: string, width: number, height: number, max: number, paragraphGap = 0) {
  const paragraphs = text.split(/\r?\n/).map(emWidth)
  const longest = paragraphs.reduce((a, b) => Math.max(a, b), 1)
  // Keep a short headline, question or number together instead of a dangling word.
  const allowance = paragraphGap ? 1.06 : 1.1
  const single = Math.floor(width / (Math.ceil(longest) * allowance) + 1e-6)
  let size = single >= max * (paragraphGap ? .8 : .68) ? Math.min(single, max) : max
  for (;; size--) {
    const capacity = Math.max(1, Math.floor(width / (size * allowance) + 1e-6))
    // One long paragraph may have to wrap. Avoid a second, almost full
    // paragraph wrapping by just a character or two when a small step fits.
    if (paragraphGap && size > max - 2 && size > 2 &&
      paragraphs.some(length => length > capacity && length * (max - 2) * allowance <= width)) continue
    const lines = paragraphs.reduce((sum, length) => sum + Math.max(1, Math.ceil(length / capacity)), 0)
    const gap = Math.round(size * paragraphGap)
    const h = Math.ceil(lines * size * 1.45 + (paragraphs.length - 1) * gap)
    // Office may let the final glyph hang past the edge on wrapped lines.
    // Use part of the existing width allowance as an inset for those lines.
    const inset = lines > paragraphs.length ? size / 3 : 0
    if (h <= height || size <= 1) return { size, gap, inset, h: Math.min(height, h) }
  }
}
