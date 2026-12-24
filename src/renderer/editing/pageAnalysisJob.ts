import { sharedPageSource } from '../../core/v2/sharedPageSource'
import { htmlPageStructure, type OutlineEntry } from './htmlPageStructure'

export type PageAnalysisRequest =
  | { kind: 'shared'; source: string }
  | { kind: 'html'; source: string; items: readonly OutlineEntry[] }

/** Only the page controls cross the worker boundary. Actual writes still
 * resolve their addresses against the editor's current document. */
export function readPageControls(request: PageAnalysisRequest) {
  const inspected = request.kind === 'shared'
    ? sharedPageSource(request.source)
    : htmlPageStructure(request.source, request.items)
  if (!inspected) return
  const { update: _update, ...controls } = inspected
  return controls
}
