import { useEffect, useRef, useState } from 'react'
import { Check, Frame, MousePointerClick, X } from 'lucide-react'
import { multiplyMatrices, translationMatrix } from '../../../shared/affineGeometry'
import type { CanvasBox } from '../../../shared/html/v2/canvasBox'
import { canvasDelta, canvasRecord } from '../../../shared/html/v2/glxCanvasRows'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { DocumentHostAPI } from '../../../shared/workbench/desktop'
import { QuickBarButton, QuickBarLabel, SelectionQuickBar, type SelectionQuickBarProps } from '../../editing/quickbar/SelectionQuickBar'
import { commitHtmlSource } from './commitHtmlSource'
import type { HtmlPreviewGesture, HtmlSelectedTarget } from './htmlPreviewController'

type CanvasSelection = {
  snapshot: DocumentSnapshot; press: HtmlPreviewGesture; box: CanvasBox; record: NonNullable<ReturnType<typeof canvasRecord>>
  left: number; top: number; dx: number; dy: number; ready: boolean; together: boolean
}

/** Reuse the page's selection and pointer capture. A painted item has its
 * own frame inside the canvas, but no DOM transform or replacement URL. */
export function useHtmlCanvasDrag(enabled: boolean, selected: HtmlSelectedTarget | null, committed: DocumentSnapshot,
  documents: DocumentHostAPI | undefined, issue: (text: string) => void) {
  const [pick, setPick] = useState<CanvasSelection>()
  const moving = useRef(false)
  const handle = enabled ? selected?.report.handle : undefined
  const whole = useRef<string | undefined>(undefined)
  const current = pick?.press.handle === handle ? pick : undefined
  useEffect(() => {
    if (!handle || handle !== whole.current) whole.current = undefined
    setPick(item => item?.press.handle === handle ? item : undefined)
  }, [handle])
  useEffect(() => { moving.current = false; setPick(undefined) }, [committed.documentId, committed.epoch, committed.revision])
  function gesture(g: HtmlPreviewGesture, target: HtmlSelectedTarget) {
    if (g.phase === 'start') {
      moving.current = false
      const box = g.canvasRow
      if (enabled && box && !g.alt && whole.current !== g.handle && committed.model.kind === 'text'
        && target.resolved.status === 'editable' && target.resolved.locator.revision === committed.revision) {
        const record = canvasRecord('index.html', { 'index.html': committed.model.source }, box)
        if (record) {
          moving.current = true
          setPick({ snapshot: committed, press: g, box, record, left: target.report.rect.x, top: target.report.rect.y,
            dx: 0, dy: 0, ready: false, together: false })
          return true
        }
      }
      if (pick) setPick(undefined)
      return false
    }
    if (!moving.current) return false
    if (g.phase !== 'update') moving.current = false
    setPick(item => {
      if (!item || g.phase === 'cancel') return
      const x = g.x - item.press.x, y = g.y - item.press.y
      const delta = Math.hypot(x,y) < 3 ? { dx: 0, dy: 0 } : canvasDelta(item.box, x, y)
      return delta && { ...item, ...delta, ready: g.phase === 'end' }
    })
    return true
  }
  if (!current || !selected) return { gesture }
  const { snapshot, box, record, dx, dy, together } = current
  const frame = { width: box.w, height: box.h, transform: multiplyMatrices(
    translationMatrix(selected.report.rect.x - current.left, selected.report.rect.y - current.top),
    multiplyMatrices(box.matrix, translationMatrix(dx, dy))) }
  async function apply() {
    try {
      const change = record.move(dx, dy, together)
      if (!change) throw new Error('无法写入绘图坐标，请重新选择图形。')
      await commitHtmlSource(snapshot, change.source, documents)
      setPick(undefined)
    } catch (error) { issue(error instanceof Error ? error.message : String(error)) }
  }
  const moved = !!dx || !!dy
  function toolbar(position: Pick<SelectionQuickBarProps, 'anchor' | 'bounds'>) {
    return current?.ready && <SelectionQuickBar {...position} label="Canvas 图形">
      <QuickBarLabel>{record.title}{moved ? ' · Δ ' + dx + ', ' + dy : ''}</QuickBarLabel>
      {moved && record.area && <QuickBarButton icon={<MousePointerClick size={14} />} text="同移点击范围" label="同移点击范围"
        pressed={together} onClick={() => setPick({ ...current, together: !together })} />}
      {moved ? <>
        <QuickBarButton icon={<Check size={14} />} text="应用移动" label="应用移动" onClick={() => void apply()} />
        <QuickBarButton icon={<X size={14} />} text="取消" label="取消移动" onClick={() => setPick(undefined)} />
      </> : <QuickBarButton icon={<Frame size={14} />} text="选回整图" label="选回整图"
        onClick={() => { whole.current = handle; setPick(undefined) }} />}
    </SelectionQuickBar>
  }
  return { gesture, frame, toolbar }
}
