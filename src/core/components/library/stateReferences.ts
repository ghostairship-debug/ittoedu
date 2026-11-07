import type { ComponentDefinition, ComponentInstance, JsonValue } from '../../../shared/contracts/component-platform/project'
import { componentDefinitionBuiltinKey } from '../../../shared/contracts/component-platform/project'
import { componentInputStateReferences } from '../../../components/input/authoring'
import { componentInteractionDataSchema } from '../../../shared/componentInteractionData'

/** Only known consumers and explicit author bindings declare state; Source text is never searched. */
export function componentLibraryStateReferences(instance: ComponentInstance, definition: ComponentDefinition): string[] {
  const keys = new Set(Object.values(instance.stateBindings ?? {})), key = componentDefinitionBuiltinKey(definition)
  const data = instance.data
  if (key === 'guoling.input') componentInputStateReferences(data).forEach(reference => keys.add(reference.key))
  if (key === 'guoling.choice' || key === 'guoling.input') {
    keys.add(data && typeof data === 'object' && !Array.isArray(data) && typeof data.stateKey === 'string'
      ? data.stateKey : `interaction:${instance.id}`)
  } else if (key === 'guoling.feedback' || key === 'guoling.visibility') {
    if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.stateKey === 'string') keys.add(data.stateKey)
  } else if (key === 'guoling.interactions') for (const rule of componentInteractionDataSchema.parse(data).rules) {
    for (const condition of rule.conditions) if (condition.type === 'course-state.exists' || condition.type === 'course-state.compare') keys.add(condition.key)
    for (const { action } of rule.actions) if (action.type === 'course-state.set') keys.add(action.key)
  }
  return [...keys]
}

export function remapLegacyChoiceState(data: JsonValue, instanceId: string, stateKeys: ReadonlyMap<string, string>): JsonValue {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data
  const key = typeof data.stateKey === 'string' ? data.stateKey : `interaction:${instanceId}`
  const mapped = stateKeys.get(key)
  return mapped === undefined ? structuredClone(data) : { ...structuredClone(data), stateKey: mapped }
}
