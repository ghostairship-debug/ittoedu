import { equalComponentValue } from '../../../shared/componentValue'
import type { ComponentEdit } from '../../../shared/contracts/component-platform/operations'
import type { ComponentInstance, JsonValue } from '../../../shared/contracts/component-platform/project'
import type { ComponentAuthorField } from '../../../shared/contracts/component-platform/runtime'
import type { AuthorFieldPropertiesContext } from '../../ui/properties/AuthorFieldPropertiesPanel'

/** A matching address offers a choice. Only the author's selection reattaches the edit. */
export function webTextChoice(instance: ComponentInstance | undefined | null, field: ComponentAuthorField,
  apply: (prepare: (current: ComponentInstance | null) => ComponentEdit[]) => void): AuthorFieldPropertiesContext['textChoice'] {
  const records = instance?.authoring?.records
  const { authorKey, binding } = field
  if (!instance || !records || field.kind !== 'text' || field.bindingStatus !== 'bound'
    || !authorKey || !binding || binding.textSlot || binding.context?.length) return
  const applied = Boolean(records[authorKey])
  const matches = applied ? [authorKey] : Object.keys(records).filter(key => {
    const prior = records[key]!
    const { text, style, geometry } = prior.overrides
    return prior.kind === 'text' && (text !== undefined || style || geometry) && !prior.binding.textSlot && !prior.binding.context?.length
      && equalComponentValue(prior.scope ?? {}, field.scope ?? {})
      && equalComponentValue(prior.binding.path, binding.path)
      && (prior.binding.textIndex ?? 0) === (binding.textIndex ?? 0)
  })
  const key = matches[0]
  if (matches.length !== 1 || !key) return
  const previous = records[key]!
  const local = previous.overrides.text
  // After a source rewrite the same visible words can belong to a new
  // binding. The author can still adopt it and keep the old presentation.
  if (applied && (local === undefined || local === binding.baseline)) return
  // A later rename can orphan only the position or style. Show the old
  // caption for comparison without turning it back into a text override.
  const { style, geometry } = previous.overrides
  const presentation = local === undefined ? {
    caption: previous.binding.baseline, label: geometry && style ? '位置和样式' : geometry ? '位置' : '样式',
  } : undefined
  return { source: binding.baseline, local, presentation, applied, choose: keep => apply(current => {
    const live = current?.authoring?.records
    if (!current || !live || !equalComponentValue(live[key], previous) || (!applied && live[authorKey])
      || !equalComponentValue(current.data, instance.data)) throw new Error('网页已经更新，请重新选择文字。')
    const next = { ...live }
    delete next[key]
    const overrides = { ...previous.overrides }
    if (!keep) delete overrides.text
    if (Object.keys(overrides).length) next[authorKey] = { ...previous, binding, overrides }
    return [{ type: 'authoring.set', instanceId: current.id, path: ['records'], value: next as unknown as JsonValue }]
  }) }
}
