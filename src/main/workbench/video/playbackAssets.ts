import type { HtmlSourceToken, HtmlSpan } from '../../../shared/html/htmlSourceScanner'
import { wavDuration } from '../admittedMediaResource'
import { voiceEnvelope } from '../htmlImport/voiceModule'

type Edit = HtmlSpan & { text: string }

// Only explicit mix-only audio can lose its embedded payload. In particular,
// a timed cue can also be a CSS sibling selector or a script's data source.
export function playbackAssetEdits(_html: string, tokens: readonly HtmlSourceToken[]) {
  const edits = new Map<number, Edit>()
  for (const token of tokens) {
    if (token.kind !== 'start-tag' || token.name !== 'audio'
      || !token.attributes?.some(attr => attr.name === 'data-video-mix-only')) continue
    const src = token.attributes.find(attr => attr.name === 'src')
    const url = src?.decodedValue
    if (!src?.valueSpan || !url || !/^data:audio\//i.test(url)) continue
    const wav = /^data:audio\/(?:x-)?wav;base64,/i.test(url)
      ? Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') : undefined
    const speech = token.attributes.some(attr => attr.name === 'data-video-track' && attr.decodedValue === 'speech')
    const envelope = speech && wav ? voiceEnvelope(wav) : undefined
    const duration = envelope?.duration ?? (wav && wavDuration(wav))
    const levels = envelope ? ' data-guoling-voice="' + JSON.stringify(envelope.levels) + '"' : ''
    edits.set(token.span.start, { start: src.span.start, end: src.valueSpan.end + src.quote.length,
      text: duration ? 'data-guoling-duration="' + duration + '"' + levels : '' })
  }
  return edits
}
