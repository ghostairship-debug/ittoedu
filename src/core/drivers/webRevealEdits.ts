import type { ComponentEdit, ComponentPresentation, CourseProjectV10, JsonObject } from '../../shared/contracts/component-platform'

/** Removing a step removes its timing, never the content. Keep the same HTML,
 * author records and ordinary state overrides, including in a mixed deck. */
export function preserveWebRevealContent(project: CourseProjectV10, edits: ComponentEdit[]): ComponentEdit[] {
  const changes = new Map<string, { index: number; next?: ComponentPresentation | null }>()
  edits.forEach((edit, index) => {
    if (edit.type === 'surface.presentation.set') changes.set(edit.surfaceId, { index, next: edit.presentation })
    if (edit.type === 'container.patch' && edit.patch.presentation !== undefined)
      changes.set(edit.instanceId, { index, next: edit.patch.presentation })
  })
  let result = edits
  for (const [id, { index, next }] of changes) {
    const old = project.instances[id]?.container?.presentation
    if (!old) continue
    const removed = new Map<string, Set<string>>()
    for (const state of old.states) {
      const current = next?.states.find(value => value.id === state.id)
      for (const [instanceId, override] of Object.entries(state.overrides)) {
        if (!override.style || current?.overrides[instanceId]?.style) continue
        const data = project.instances[instanceId]?.data
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.css !== 'string'
          || !data.css.includes('--guoling-reveal-preview')) continue
        for (const [key, value] of Object.entries(override.style)) if (/^--guoling-reveal-\d+$/.test(key) && value === 'visible') {
          const keys = removed.get(instanceId) ?? new Set<string>()
          keys.add(key)
          removed.set(instanceId, keys)
        }
      }
    }
    if (!removed.size) continue
    const presentation = structuredClone(next)
    if (result === edits) result = edits.slice()
    for (const [instanceId, keys] of removed) {
      const styles = presentation?.states.map(state => state.overrides[instanceId]?.style)
        .filter((style): style is JsonObject => !!style) ?? []
      for (const key of keys) {
        if (styles.some(style => style[key] === 'visible')) continue
        const last = styles.findLast(style => style[key] === 'hidden')
        if (last) last[key] = 'visible'
        else {
          // No step remains for this content. Make it visible on the master
          // and any hand-authored state with its own complete style object.
          result.push({ type: 'style.set', instanceId, path: [key], value: 'visible' })
          for (const style of styles) style[key] ??= 'visible'
        }
      }
    }
    const edit = edits[index]!
    if (edit.type === 'surface.presentation.set') result[index] = { ...edit, presentation: presentation ?? null }
    if (edit.type === 'container.patch') result[index] = { ...edit, patch: { ...edit.patch, presentation: presentation ?? null } }
  }
  return result
}
