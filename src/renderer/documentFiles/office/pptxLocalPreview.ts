import type { Paragraph, Presentation, Slide } from '@web-ppt/core'

export interface PageNotice { externalAssets: number; media: number; unsupported: string[] }

/** Policy applies only to a disposable render projection; the original OOXML is untouched. */
export function prepareLocalPreview(presentation: Presentation,
  number?: typeof import('@web-ppt/core').formatDrawingAutoNumber): Map<number, PageNotice> {
  const sourceSlides = presentation.slides
  const notices = new Map<number, PageNotice>()
  const slides = new Array<Slide>(sourceSlides.length)
  for (let index = 0; index < sourceSlides.length; index++) {
    Object.defineProperty(slides, index, { enumerable: true, configurable: true, get: () => {
      const slide = sourceSlides[index]!
      if (!notices.has(index)) {
        const notice: PageNotice = { externalAssets: 0, media: 0, unsupported: [] }
        const visited = new WeakSet<object>()
        const walk = (value: unknown) => {
          if (!value || typeof value !== 'object' || visited.has(value)) return
          visited.add(value)
          const record = value as Record<string, unknown>
          if (number && Array.isArray(record.paragraphs)) {
            // The SDK's default counter continues across scheme changes.
            // Only the preview label changes, preserving text offsets and OOXML.
            const counters: { scheme: string; start: number; value: number }[] = []
            for (const paragraph of record.paragraphs as Paragraph[]) {
              const numbering = paragraph.editInfo?.autoNumbering
              const level = paragraph.lvl
              if (!Number.isInteger(level) || level < 0 || level > 8) continue
              counters.length = numbering ? level + 1 : level
              if (!numbering) continue
              const { scheme, startAt } = numbering
              const previous = counters[level]?.scheme === scheme ? counters[level] : undefined
              const start = startAt > 1 ? startAt : previous?.start ?? 1
              const value = previous?.start === start ? previous.value + 1 : start
              counters[level] = { scheme, start, value }
              paragraph.bullet = number(scheme, value)
            }
          }
          if (record.kind === 'unsupported' && typeof record.label === 'string') notice.unsupported.push(record.label)
          if ((record.kind === 'audio' || record.kind === 'video') && 'src' in record) notice.media++
          for (const [key, child] of Object.entries(record)) {
            // Package assets are blob/data URLs. A linked image must not silently
            // contact an external site merely because a teacher previews a file.
            if ((key === 'src' || key === 'preview') && typeof child === 'string'
              && /^(?:https?:|file:|ftp:|\/\/)/i.test(child)) {
              record[key] = ''; notice.externalAssets++
            } else walk(child)
          }
        }
        walk(slide)
        notices.set(index, notice)
      }
      return slide
    } })
  }
  // Retain lazy parsing: preparing the first slide must not parse a whole large deck.
  presentation.slides = slides
  return notices
}
