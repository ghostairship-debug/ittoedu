import type { ChangeSet } from '@codemirror/state'

export const editorText = (source: string): string => source.replace(/\r\n?/g, '\n')

// Only CRLF occupies an extra UTF-16 unit. ChangeSet reports positions in
// ascending order, so even a batch of edits needs just one scan of the source.
function orderedSourceOffsets(source: string) {
  let cr = source.indexOf('\r'), extra = 0
  return (position: number) => {
    while (cr >= 0 && cr < position + extra) {
      if (source[cr + 1] === '\n') extra++
      cr = source.indexOf('\r', cr + 1)
    }
    return Math.min(source.length, Math.max(0, position + extra))
  }
}

export function sourceOffset(source: string, editorOffset: number): number {
  return orderedSourceOffsets(source)(editorOffset)
}

export function editorOffset(source: string, rawOffset: number): number {
  const prefix = source.slice(0, rawOffset)
  let visible = prefix.length
  for (let cr = prefix.indexOf('\r'); cr >= 0; cr = prefix.indexOf('\r', cr + 1)) {
    if (prefix[cr + 1] === '\n') visible--
  }
  return visible
}

function lineEnding(source: string, from: number): string {
  // Prefer the first replaced or following separator, then the nearest preceding one.
  const following = /\r\n?|\n/.exec(source.slice(from))
  if (following) return following[0]
  const last = Math.max(source.lastIndexOf('\r'), source.lastIndexOf('\n'))
  return last < 0 ? '\n' : source[last] === '\n' && source[last - 1] === '\r' ? '\r\n' : source[last]
}

function preserveLineEndings(source: string, from: number, to: number, insert: string): string {
  let text = /[\r\n]/.test(insert) ? insert.replace(/\r\n?|\n/g, lineEnding(source, from)) : insert
  // Joining two separate line breaks as CR + LF would erase one visible line
  // and shift all subsequent edits. Complete the CR as CRLF at that seam.
  if (source[from - 1] === '\r' && (text[0] ?? source[to]) === '\n') text = '\n' + text
  if (text.endsWith('\r') && source[to] === '\n') text += '\n'
  return text
}

export function applyEditorChange(source: string, from: number, to: number, insert: string): string {
  const raw = orderedSourceOffsets(source), rawFrom = raw(from), rawTo = raw(to)
  return source.slice(0, rawFrom) + preserveLineEndings(source, rawFrom, rawTo, insert) + source.slice(rawTo)
}

export function applyEditorChanges(source: string, changes: ChangeSet): string {
  const raw = orderedSourceOffsets(source)
  let result = '', cursor = 0
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const rawFrom = raw(from), rawTo = raw(to)
    result += source.slice(cursor, rawFrom) + preserveLineEndings(source, rawFrom, rawTo, inserted.toString())
    cursor = rawTo
  })
  return result + source.slice(cursor)
}

/** A textarea reports one normalized value even if several lines were edited. */
function restoreMatchingLineEndings(source: string, current: string): string | undefined {
  let result = '', start = 0, afterCR = false
  for (const [separator] of source.matchAll(/\r\n?|\n/g)) {
    const end = current.indexOf('\n', start)
    if (end < 0) return
    // An emptied line between CR and LF still represents two breaks.
    if (afterCR && end === start && separator === '\n') result += '\n'
    result += current.slice(start, end) + separator
    afterCR = separator === '\r'
    start = end + 1
  }
  if (current.indexOf('\n', start) < 0) return result + current.slice(start)
}

export function reconcileEditorText(source: string, current: string): string {
  const previous = editorText(source)
  if (current === previous) return source
  let from = 0, before = previous.length, after = current.length
  while (from < before && from < after && previous[from] === current[from]) from++
  while (before > from && after > from && previous[before - 1] === current[after - 1]) { before--; after-- }
  const insert = current.slice(from, after)
  if (insert.indexOf('\n') !== insert.lastIndexOf('\n') && source.includes('\r') && !current.includes('\r')) {
    const restored = restoreMatchingLineEndings(source, current)
    if (restored !== undefined) return restored
  }
  return applyEditorChange(source, from, before, insert)
}
