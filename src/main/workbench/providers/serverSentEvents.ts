/** Decode SSE framing without imposing a content or generation quota. */
export async function* serverSentEvents(body: ReadableStream<Uint8Array>, options: { onBytes?: () => void; yieldActivity?: boolean } = {}): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending: string[] = [], skipLF = false
  let data: string[] = [], first = true
  const line = (value: string): string | undefined => {
    if (first) { value = value.replace(/^\uFEFF/, ''); first = false }
    if (value === '') { const result = data.length ? data.join('\n') : undefined; data = []; return result }
    if (value.startsWith(':')) return
    const colon = value.indexOf(':')
    const field = colon < 0 ? value : value.slice(0, colon)
    let text = colon < 0 ? '' : value.slice(colon + 1)
    if (text.startsWith(' ')) text = text.slice(1)
    if (field === 'data') {
      data.push(text)
    }
  }
  const append = (value: string) => {
    if (value) pending.push(value)
  }
  const finishLine = () => {
    const value = pending.join('')
    pending = []
    return line(value)
  }
  try {
    for (;;) {
      const chunk = await reader.read()
      // Validate trailing UTF-8 without dispatching an unterminated event.
      if (chunk.done) { decoder.decode(); break }
      options.onBytes?.()
      // Opt-in empty event wakes a transport consumer even for SSE comments/heartbeats.
      if (options.yieldActivity) yield ''
      const text = decoder.decode(chunk.value, { stream: true })
      let start = 0
      if (skipLF && text.length) {
        skipLF = false
        start = text[0] === '\n' ? 1 : 0
      }
      // Scan only newly decoded text. An unfinished line is joined once at its
      // delimiter, rather than copied and rescanned for every network fragment.
      const endings = /[\r\n]/g
      endings.lastIndex = start
      for (let match = endings.exec(text); match; match = endings.exec(text)) {
        const index = match.index
        append(text.slice(start, index))
        skipLF = text[index] === '\r' && index === text.length - 1
        start = index + (text[index] === '\r' && text[index + 1] === '\n' ? 2 : 1)
        endings.lastIndex = start
        const event = finishLine()
        if (event !== undefined) yield event
      }
      append(text.slice(start))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
