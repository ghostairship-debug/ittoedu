import { useState } from 'react'

/** Return the previously displayed editor page on the very render that
 * switches pages. An effect would let React dispose its browsing context.
 * Real playback navigation and document replacement clear this one slot. */
export function useGlxRecentPage(pageId: string | undefined, preview: boolean, epoch: string | undefined) {
  const current = preview ? undefined : pageId
  const [visit, remember] = useState({ epoch, current, previous: undefined as string | undefined })
  if (visit.epoch === epoch && visit.current === current) return visit.previous
  const previous = current && visit.epoch === epoch ? visit.current : undefined
  remember({ epoch, current, previous })
  return previous
}
