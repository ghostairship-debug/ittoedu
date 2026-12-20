import { programCanvasEntry, programMemberText } from '../../core/course/embeddedProgramFiles'
import { programJsxValues } from '../../core/course/programJsxText'
import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { CourseInteractionSelection, selectedTextNeighbors } from './interactionSelection'

type Neighbors = ReturnType<typeof selectedTextNeighbors>
type Assets = DocumentResources['assets']

// Keep just the reference seen by this inspector, never the old file, an edit
// range or authority to write. A rebuild can come from any editing surface.
const references = new WeakMap<CourseInteractionSelection, {
  version: string; reference: string; neighbors: Neighbors
}>()

function candidates(instance: ComponentInstance, assets: Assets, tag: string, neighbors: Neighbors, value?: string) {
  const directory = instance.authoring?.programOriginal
  if (instance.authoring?.programLink || !directory?.files.some(f => /\.[jt]sx$/i.test(f.path))) return []
  const canvas = programCanvasEntry(instance, assets)
  if (!canvas) return []
  const files = directory.files.flatMap(({ path, assetId }) => {
    const bytes = assets[assetId]
    if (!bytes || !/\.(?:[jt]sx?|json)$/i.test(path)) return []
    return [{ path, source: canvas.changed.get(path) ?? programMemberText(path, bytes) }]
  })
  return programJsxValues(files, tag, value, neighbors)
}

export function programFieldCandidates(selection: CourseInteractionSelection, instance: ComponentInstance,
  assets: Assets, tag: string, baseline: string, neighbors: Neighbors) {
  // An override can mask the underlying value and equal another source field.
  const hits = candidates(instance, assets, tag, neighbors, baseline)
  const version = instance.authoring?.programOriginal?.version
  if (version && hits.length === 1) {
    references.set(selection, { version, reference: hits[0]!.reference, neighbors })
  }
  return hits
}

export function rebuiltProgramField(selection: CourseInteractionSelection, instance: ComponentInstance, assets: Assets) {
  const last = references.get(selection)
  const tag = selection.kind === 'author-field' && selection.field.binding?.path.at(-1)?.tag
  if (!last || !tag || last.version === instance.authoring?.programOriginal?.version) return
  const hits = candidates(instance, assets, tag, last.neighbors)
  const hit = hits[0]
  if (hits.length === 1 && hit && hit.reference === last.reference)
    return { baseline: String(hit.value), neighbors: last.neighbors }
}
