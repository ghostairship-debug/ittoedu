import { FLOW_TEXT_LANE_WITH_GAP_PX, resolveFlowObjectWidth } from '../../shared/flowMediaLayout'

/** The pointer and reading lane come from the same paragraph before any asynchronous file read. */
export interface FlowImageDrop {
  bodyId: string
  targetId: string
  xRatio: number
  laneWidth: number
}

export function flowImageDropLayout({ xRatio, laneWidth }: Pick<FlowImageDrop, 'xRatio' | 'laneWidth'>,
  imageWidth?: number, authoredPercent?: number) {
  // Leave room for one readable side without shrinking a large illustration to a sliver.
  // A deliberately resized object keeps its allocation even on a narrow page.
  const availablePercent = Math.floor(100 * (1 - FLOW_TEXT_LANE_WITH_GAP_PX / laneWidth))
  const widthPercent = authoredPercent ?? Math.min(48, Math.max(100 / 3, availablePercent),
    imageWidth === undefined ? 48 : imageWidth * 100 / laneWidth)
  const side = xRatio <= .5 ? 'left' : 'right'
  const centered = xRatio >= .3 && xRatio <= .7
  const fitsBoth = centered && resolveFlowObjectWidth({ wrap: 'both', widthPercent }, laneWidth).wrap === 'both'
  const wrap = fitsBoth ? 'both' : resolveFlowObjectWidth({ wrap: side, widthPercent }, laneWidth).wrap
  return { width: 'content-width' as const, wrap, widthPercent }
}
