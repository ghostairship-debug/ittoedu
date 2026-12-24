import { encode } from './liveLiteral'

type Fragment = { from: number; to: number; text: string; quote?: string }

// A delimiter must have the same location walking either direction. For
// instance a name may itself contain punctuation used between two names.
function splitAround(value: string, anchors: readonly string[]) {
  const positions: number[] = []
  let start = 0
  for (const anchor of anchors) {
    if (!anchor) return
    const i = value.indexOf(anchor, start)
    if (i < 0) return
    positions.push(i)
    start = i + anchor.length
  }
  let end = value.length
  const chunks = [value.slice(start)]
  for (let i = anchors.length - 1; i >= 0; i--) {
    if (positions[i] !== value.lastIndexOf(anchors[i], end - anchors[i].length)) return
    end = positions[i]
    chunks.push(value.slice(i ? positions[i - 1] + anchors[i - 1].length : 0, end))
  }
  return chunks.reverse()
}

/** For a known textContent/innerText writer, only its literal spans belong
 * to the editor. Preserve live names, numbers and the expressions behind
 * them even when the program redraws the same label with different data. */
export function templateCaptionField(source: string, value: string, fragments: readonly Fragment[]) {
  if (fragments.length < 2 || !fragments.some(part => part.text.trim())) return
  const first = fragments[0], last = fragments[fragments.length - 1]
  if (!value.startsWith(first.text) || !value.endsWith(last.text)) return
  const slots = splitAround(value.slice(first.text.length, value.length - last.text.length),
    fragments.slice(1, -1).map(p => p.text))
  if (!slots?.some(text => /\p{L}/u.test(text)) || slots.some(text => !text.trim()) || !splitAround(value, slots)) return
  return {
    from: first.from, to: last.to, value, override: false, linkedNumber: true,
    program: { record: '程序原文', key: '文字（保留联动内容）' },
    replace(next: string) {
      if (next === value) return source
      const chunks = splitAround(next, slots)
      if (!chunks || String(next.match(/\d+/g)) !== String(value.match(/\d+/g)))
        throw new Error('请保留联动内容和数字，只修改旁边的文字。')
      let result = source
      for (let i = fragments.length - 1; i >= 0; i--) {
        const part = fragments[i], text = chunks[i]
        if (part.text === text) continue
        const literal = part.quote ? encode(text, part.quote)
          : '"' + encode(text, '"') + '" + (' + source.slice(part.from, part.to) + ')'
        result = result.slice(0, part.from) + literal + result.slice(part.to)
      }
      return result
    },
  }
}
