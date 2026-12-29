import type { pagePreviewChoices } from '../../../core/tools/ordinaryTools'

// A rehearsal owns a separate preview from the first action, even when
// the teacher has the same version open in playback. No pixels by default.
export type PagePreview = typeof pagePreviewChoices[number] | 'lesson'
const sizes = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } }
export const trialViewport = sizes.desktop
type Stage = () => Promise<boolean>

/** One host sequence for a submitted manuscript, a batch of existing receipts
 * or a repaired entry. Never schedule another author or replay a prior action.
 * Only an explicitly selected view captures pixels on a plain submission. */
export async function runPageSubmission(steps: {
  artwork?: Stage
  write?: Stage
  preview?: PagePreview | false
  observe: (size: keyof typeof sizes, input: { viewport?: { width: number; height: number }; detail: 'state' | 'low' }) => Promise<unknown>
  check?: Stage
}, signal?: AbortSignal) {
  if (signal?.aborted || steps.artwork && !await steps.artwork()) return
  if (signal?.aborted || steps.write && !await steps.write()) return
  const { preview } = steps
  if (!signal?.aborted && preview !== false && preview !== 'mobile')
    await steps.observe('desktop', preview ? { viewport: sizes.desktop, detail: preview === 'lesson' ? 'state' : 'low' } : { detail: 'state' })
  if (!signal?.aborted && (preview === 'mobile' || preview === 'both'))
    await steps.observe('mobile', { viewport: sizes.mobile, detail: 'low' })
  if (!signal?.aborted) await steps.check?.()
}
