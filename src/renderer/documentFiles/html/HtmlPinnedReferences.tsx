import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { workbenchSelection } from '../../workbench/SelectionContextController'
import type { HtmlPreviewController } from './htmlPreviewController'

/** Reuse the preview's live card anchors, including iframe scroll and zoom.
 * A newly selected field must not move an earlier pinned outline. */
export function HtmlPinnedReferences({ committed, frame, controller, view }: {
  committed: DocumentSnapshot; frame: RefObject<HTMLIFrameElement | null>; controller: RefObject<HtmlPreviewController | null>
  view: { left: number; top: number; scale: number }
}) {
  const pin = useSyncExternalStore(workbenchSelection.subscribe, () => workbenchSelection.getPinned(committed.documentId))
  const [boxes, show] = useState<{ key: string; left: number; top: number; width: number; height: number }[]>([])
  const targets = useMemo(() => pin?.revision === committed.revision && pin.epoch === committed.epoch
    ? pin.targets.filter(target => target.kind === 'html-author-field') : [], [pin, committed.epoch, committed.revision])
  useLayoutEffect(() => {
    const preview = controller.current
    if (!preview) return
    const releases = targets.map(target => preview.retainCard(target.authorKey))
    return () => releases.forEach(release => release())
  }, [controller, targets])
  useLayoutEffect(() => {
    const canvas = frame.current?.parentElement
    if (!canvas || !targets.length) {
      show(old => old.length ? [] : old)
      return
    }
    const update = () => {
      const origin = canvas.getBoundingClientRect()
      const next = targets.flatMap(target => {
        const box = controller.current?.cardRect(target.authorKey)
        return box && box.width && box.height ? [{ key: target.authorKey, left: box.left - origin.left,
          top: box.top - origin.top, width: box.width, height: box.height }] : []
      })
      show(old => JSON.stringify(old) === JSON.stringify(next) ? old : next)
    }
    update()
    window.addEventListener('guoling:text-card-anchor-changed', update)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('guoling:text-card-anchor-changed', update)
      window.removeEventListener('resize', update)
    }
  }, [targets, controller, frame, view.left, view.top, view.scale])
  return <>{boxes.map(({ key, ...style }) => <div key={key} aria-hidden="true"
    className="native-selection-context__pinned" style={{ ...style, position: 'absolute', zIndex: 2 }} />)}</>
}
