import type { MediaEvidence } from '../../editing/media/MediaEditContext'
import { base64ToBytes } from '../../../shared/base64'
import { clipEvidence, type ClipEvidenceInput } from './clipEvidence'
import type { VideoTimeline } from '../../../shared/html/videoTimeline'
import type { VideoRow } from '../../documentFiles/html/HtmlVideoEdits'
import { silenceInstruction } from '../../documentFiles/html/HtmlVideoSilence'

/** Keep evidence on the source clock, including when a shot has changed speed. */
export async function clipContext(input: ClipEvidenceInput, row?: VideoRow, mix?: VideoTimeline['audio']): Promise<MediaEvidence> {
  const { frames, audio, issues } = await clipEvidence(input)
  const images = frames.map(({ time, dataUrl }) => ({
    name: 'frame-' + time.toFixed(3) + 's.jpg',
    mimeType: 'image/jpeg',
    bytes: base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1)),
  }))
  return {
    instruction: [
      frames.length ? '附原片画面（秒）' + frames.map(f => f.time.toFixed(3)).join('、') : '未附画面。',
      audio ? '附原声音轨（秒）' + audio.start + '–' + audio.end : '未附声音。',
      row && silenceInstruction(audio, row, input.start, input.end, mix),
      ...issues,
    ].filter(Boolean).join(' '),
    images,
    ...(audio && { audio: { name: 'clip.wav', mimeType: audio.mimeType, bytes: audio.bytes } }),
  }
}
