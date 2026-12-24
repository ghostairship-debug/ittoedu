import { liveFrameSource } from './GlxLiveFrame'
import { blankHit, inlinePlacement, requestInlineHit } from './glxInlineTarget'
import type { InlineMember } from './glxInlineSelection'

export function contextFrame(viewport: HTMLElement, id?: string) {
  const holder = id ? '.glx-surface-block[data-block-id="' + CSS.escape(id) + '"]' : '.glx-surface-page'
  const frame = viewport.querySelector<HTMLIFrameElement>(holder + ' > .glx-surface-original iframe.glx-frame')
  return frame && liveFrameSource(frame) ? frame : undefined
}

/** Right-click and insertion resolve through exactly the same live frame
 * and source revision as a direct click. Never send a synthetic mouse event. */
export async function contextTarget(frame: HTMLIFrameElement, pageId: string, path: string, blockId: string | undefined,
  signal: AbortSignal, point?: { clientX: number; clientY: number }): Promise<InlineMember | undefined> {
  const viewport = frame.closest<HTMLElement>('.glx-surface-viewport')
  const snapshot = liveFrameSource(frame)
  if (!snapshot || !viewport) return
  const r = frame.getBoundingClientRect()
  const p = inlinePlacement(viewport, blockId, point ?? { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 },
    path, snapshot.source, snapshot.revision)
  if (!p || p.frame !== frame) return
  const hit = await requestInlineHit(p, signal)
  if (!hit || blankHit(frame, hit) || signal.aborted || liveFrameSource(frame) !== snapshot) return
  return { placement: { ...p, pageId }, hit }
}
