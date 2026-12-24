import type { LiveTarget } from '../../../shared/html/liveTarget'

export type TextBoxSample = { box: NonNullable<LiveTarget['textBox']>; text: string }

// A one-shot formatting action. Let the browser break the actual text in
// both axes, then save ordinary CSS. No observer or runtime in the artwork.
export function fitTextBox({ box, text }: TextBoxSample, patch: Record<string, string>) {
  const { width, height, fontSize, lineHeight, ...style } = box
  const line = patch['line-height'] ?? (lineHeight === 'normal' ? 'normal' : String(parseFloat(lineHeight) / fontSize))
  const probe = document.createElement('div')
  probe.textContent = text
  probe.style.cssText = 'all:initial;display:block;position:fixed;visibility:hidden;pointer-events:none;overflow:hidden;contain:strict'
  Object.assign(probe.style, style, { width: width + 'px', height: height + 'px', lineHeight: line })
  for (const [key, value] of Object.entries(patch)) probe.style.setProperty(key, value)
  document.body.append(probe)
  try {
    const fits = (size: number) => {
      probe.style.fontSize = size + 'px'
      return probe.scrollHeight <= probe.clientHeight && probe.scrollWidth <= probe.clientWidth
    }
    if (fits(fontSize)) return { status: 'fits' as const }
    let low = 1, high = Math.ceil(fontSize * 4)
    if (!fits(low / 4)) return { status: 'overflow' as const }
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2)
      if (fits(mid / 4)) low = mid
      else high = mid
    }
    return { status: 'shrink' as const, size: low / 4, line }
  } finally { probe.remove() }
}
