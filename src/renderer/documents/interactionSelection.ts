import type { ComponentAuthorField, ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import type { DocumentSelection } from '../../shared/document/ports'

/** Surface coordinates describe a click on one rendered revision, never an editable address. */
export interface CanvasSelectionPoint {
  surfaceId: string; stateId: string | null; epoch: string; revision: number; x: number; y: number
  /** Recheck this mark in the current workbook projection. Never reuse a cell address. */
  plot?: { mark: string; rendered?: string }
}

/** Current author intent. Browser geometry and AI authorization are separate facts. */
export type CourseInteractionSelection =
  | { readonly kind: 'objects'; readonly instanceIds: readonly string[]; readonly point?: CanvasSelectionPoint }
  | { readonly kind: 'author-field'; readonly instanceId: string; readonly field: ComponentAuthorField }
  | { readonly kind: 'author-fields'; readonly instanceId: string; readonly fields: readonly ComponentAuthorField[] }
  | { readonly kind: 'document'; readonly selection: DocumentSelection }

const derivedIds = new WeakMap<CourseInteractionSelection, readonly string[]>()

export function interactionInstanceIds(selection: CourseInteractionSelection | null | undefined): readonly string[] {
  if (!selection) return []
  if (selection.kind === 'objects') return selection.instanceIds
  const cached = derivedIds.get(selection)
  if (cached) return cached
  const ids = selection.kind !== 'document' ? [selection.instanceId] : selection.selection.kind === 'text'
    ? [...new Set([selection.selection.anchor.blockId, selection.selection.head.blockId])]
    : [selection.selection.kind === 'object' ? selection.selection.blockId : selection.selection.tableId]
  derivedIds.set(selection, ids)
  return ids
}

/** A field's value can advance after its own ACK without changing its author identity. */
export function authorFieldIdentity(instanceId: string, field: ComponentAuthorField): string {
  const scope = Object.entries(field.scope ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([instanceId, field.kind, scope, field.authorKey
    ? ['author', field.authorKey]
    : field.dataPath ? ['data', field.fieldScope ?? 'data', field.dataPath]
      : field.sourceRegion ? ['source', field.sourceRegion]
        : ['binding', field.binding?.path, field.binding?.textIndex]])
}

export function interactionSelectionIdentity(selection: CourseInteractionSelection | null | undefined): string {
  return !selection ? '' : selection.kind === 'author-field' ? authorFieldIdentity(selection.instanceId, selection.field)
    : selection.kind === 'author-fields' ? JSON.stringify(['author-fields', selection.fields.map(field => authorFieldIdentity(selection.instanceId, field))])
    : selection.kind === 'objects' ? JSON.stringify(['objects', selection.instanceIds, ...(selection.point ? [selection.point] : [])])
      : JSON.stringify(['document', selection.selection])
}

/** Drop live registration, DOM geometry and mount identity at the view boundary. */
export function authorFieldFromSpot(spot: ComponentAuthorSpot): ComponentAuthorField {
  const { kind, authorKey, scope, binding, bindingStatus, fieldScope, dataPath, sourceRegion, initialValue } = spot
  return { kind, authorKey, scope, binding, bindingStatus, fieldScope, dataPath, sourceRegion, initialValue }
}

export function selectionMatchesSpot(selection: CourseInteractionSelection | null | undefined, spot: ComponentAuthorSpot): boolean {
  return selection?.kind === 'author-field' && authorFieldIdentity(selection.instanceId, selection.field) === authorFieldIdentity(spot.instanceId, spot)
}

/** Only the mounted text runs of this same element can describe a hit.
 * These excerpts accompany the selection, never its writable address. */
export function selectedTextNeighbors(spot: ComponentAuthorSpot, spots: readonly ComponentAuthorSpot[]) {
  const { binding, authorKey, instanceId } = spot
  if (spot.kind !== 'text' || !authorKey || binding?.textIndex === undefined || spot.readingState === 'hidden') return
  const parent = JSON.stringify([spot.layerPath ?? binding.path, spot.scope])
  const runs = spots.filter(s => s.instanceId === instanceId && s.kind === 'text' && s.readingState !== 'hidden' &&
    s.binding && JSON.stringify([s.layerPath ?? s.binding.path, s.scope]) === parent)
  const index = binding.textIndex
  const at = (i: number) => {
    const candidates = runs.filter(s => s.binding!.textIndex === i)
    return candidates.length === 1 ? candidates[0] : undefined
  }
  if (at(index)?.authorKey !== authorKey) return
  const text = (s?: ComponentAuthorSpot) => String(s?.displayText ?? s?.initialValue ?? '')
  const before = text(at(index - 1)).slice(-80)
  const after = text(at(index + 1)).slice(0, 80)
  if (before.trim() || after.trim()) return { instanceId, authorKey, before, after }
}
