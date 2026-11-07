import type { ComponentLibraryEntry } from '../../../shared/contracts/component-platform/library'
import { componentLibraryProject } from './entryProject'
import { extractComponentLibraryEntry } from './extract'
import type { LibraryExtractResult, LibraryReferenceAdapter } from './types'

/** Full-root selection retains the exact asset contract; a subtree retains only applicable metadata. */
export function selectComponentLibraryRoots(entry: ComponentLibraryEntry, rootIds: readonly string[],
  adapters?: Readonly<Record<string, LibraryReferenceAdapter>>): LibraryExtractResult {
  const selected = new Set(rootIds)
  if (selected.size === entry.example.rootIds.length && entry.example.rootIds.every(id => selected.has(id))) return { entry, diagnostics: [] }
  const result = extractComponentLibraryEntry(componentLibraryProject(entry), entry.resources,
    { id: entry.id, title: entry.title, rootIds: [...rootIds], adapters })
  const next = result.entry
  if (entry.kind && rootIds.every(id => entry.example.rootIds.includes(id))) next.kind = entry.kind
  if (entry.inputs) next.inputs = entry.inputs.filter(input => Object.hasOwn(next.example.instances, input.instanceId)).map(input => structuredClone(input))
  if (entry.usage) {
    const roots = next.example.rootIds.map(id => next.example.instances[id]), usage = entry.usage
    const applicable = usage.kind === 'background' || usage.kind === 'content' || usage.kind === 'transition' && !!usage.transition
      || usage.kind === 'program' && roots.some(instance => (instance.implementationOverride ?? next.definitions[instance.definitionId]?.implementation)?.kind === 'source')
      || usage.kind === 'container' && roots.some(instance => instance.container)
      || usage.kind === 'presentation' && roots.some(instance => instance.container?.presentation)
      || usage.kind === 'camera' && roots.some(instance => instance.container?.spatial)
      || usage.kind === 'template' && roots.every(instance => selected.has(instance.id) && entry.example.rootIds.includes(instance.id))
    if (applicable) next.usage = structuredClone(usage)
    else result.diagnostics.push({ code: 'usage-not-applicable', message: `所选子树不再具备资产用途“${usage.kind}”，已按普通对象插入；原资产用途保留。` })
  }
  return result
}
