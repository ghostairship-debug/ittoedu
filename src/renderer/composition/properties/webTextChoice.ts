import { equalComponentValue } from '../../../shared/componentValue'
import type { ComponentEdit } from '../../../shared/contracts/component-platform/operations'
import type { ComponentInstance, JsonValue } from '../../../shared/contracts/component-platform/project'
import type { ComponentAuthorField, ComponentAuthorRecord } from '../../../shared/contracts/component-platform/runtime'
import type { AuthorFieldPropertiesContext } from '../../ui/properties/AuthorFieldPropertiesPanel'

function presentationLabel({ geometry, style }: ComponentAuthorRecord['overrides']) {
  return geometry && style ? '位置和样式' : geometry ? '位置' : '样式'
}

/** A matching address offers a choice. Only the author's selection reattaches the edit. */
export function webTextChoice(instance: ComponentInstance | undefined | null, field: ComponentAuthorField,
  apply: (prepare: (current: ComponentInstance | null) => ComponentEdit[]) => void): AuthorFieldPropertiesContext['textChoice'] {
  const records = instance?.authoring?.records ?? {}
  const { authorKey, binding } = field
  if (!instance || field.kind !== 'text' || field.bindingStatus !== 'bound'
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
  // A moved caption can have a different parent. The user's click supplies
  // the address, never a surviving occurrence of the old words.
  if (!matches.length) {
    const waiting = instance.authoring?.unplacedCaptions ?? {}
    const candidates = Object.entries(waiting).filter(([, prior]) => prior.kind === 'text'
      && (prior.overrides.text !== undefined || prior.overrides.geometry || prior.overrides.style)
      && prior.binding.path.at(-1)?.tag === binding.path.at(-1)?.tag
      && equalComponentValue(prior.scope ?? {}, field.scope ?? {}))
    if (!candidates.length) return
    return { source: binding.baseline, applied: false,
      unplaced: candidates.map(([key, prior]) => ({ key, local: prior.overrides.text ??
        '「' + prior.binding.baseline + '」的' + presentationLabel(prior.overrides) })),
      choose: (_, key) => apply(current => {
        const prior = key && waiting[key]
        const pending = current?.authoring?.unplacedCaptions
        if (!key || !prior || !current || !pending || !equalComponentValue(pending[key], prior)
          || current.authoring?.records?.[authorKey] || !equalComponentValue(current.data, instance.data))
          throw new Error('网页已经更新，请重新选择文字。')
        const next = { ...pending }
        delete next[key]
        const active = { ...current.authoring?.records, [authorKey]: { ...prior, binding } }
        return [
          { type: 'authoring.set', instanceId: current.id, path: ['unplacedCaptions'], value: next as unknown as JsonValue },
          { type: 'authoring.set', instanceId: current.id, path: ['records'], value: active as unknown as JsonValue },
        ]
      }) }
  }
  const key = matches[0]
  if (matches.length !== 1 || !key) return
  const previous = records[key]!
  const local = previous.overrides.text
  // After a source rewrite the same visible words can belong to a new
  // binding. The author can still adopt it and keep the old presentation.
  if (applied && (local === undefined || local === binding.baseline)) return
  // A later rename can orphan only the position or style. Show the old
  // caption for comparison without turning it back into a text override.
  const presentation = local === undefined ? {
    caption: previous.binding.baseline, label: presentationLabel(previous.overrides),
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
