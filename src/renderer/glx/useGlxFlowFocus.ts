import type { FlowEdge } from './glxFlowSource'
import { useGlxAiFocus } from './useGlxAiFocus'

export function useGlxFlowFocus(edge: FlowEdge | undefined, pages: string[]) {
  useGlxAiFocus(edge
    ? { kind: 'edge', id: edge.id, pageId: edge.from, blockId: edge.blockId, path: edge.path,
        source: edge.source, triggerLabel: edge.triggerLabel, to: edge.to, cameraId: edge.cameraId,
        back: edge.back, disabled: edge.disabled, issue: edge.issue }
    : { kind: 'flow', pages })
}
