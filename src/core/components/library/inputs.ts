import { z } from 'zod'
import type { ComponentLibraryEntry } from '../../../shared/contracts/component-platform/library'
import type { ComponentDefinition, ComponentInstance, CourseProjectV10, JsonValue } from '../../../shared/contracts/component-platform/project'
import { componentDefinitionBuiltinKey, componentSurface } from '../../../shared/contracts/component-platform/project'
import { componentInteractionDataSchema } from '../../../shared/componentInteractionData'
import { choiceDataSchema } from '../../../components/choice'
import { inputDataSchema } from '../../../components/input/data'
import { feedbackDataSchema, visibilityDataSchema } from '../../../components/input/behaviors'
import { validateComponentData } from '../validateComponentData'
import type { LibraryInputValues } from './types'

const record = (value: JsonValue | undefined): value is Record<string, JsonValue> => !!value && typeof value === 'object' && !Array.isArray(value)
export type LibraryInputReferenceResolver = (reference: { kind: 'instance' | 'surface' | 'asset'; id: string; role: string }) => string

function setInput(data: JsonValue, path: string[], value: JsonValue): JsonValue {
  if (!path.length) return structuredClone(value)
  let target = data
  for (const part of path.slice(0, -1)) {
    if (!target || typeof target !== 'object' || !Object.hasOwn(target, part)) throw new Error('库输入字段已不存在')
    target = (target as Record<string, JsonValue>)[part]
  }
  if (!target || typeof target !== 'object') throw new Error('库输入字段无效')
  Object.defineProperty(target, path.at(-1)!, { value: structuredClone(value), configurable: true, writable: true, enumerable: true })
  return data
}

/** References are identified by the declared consumer, never by an arbitrary input's spelling or shape. */
function inputReferences(instance: ComponentInstance, definition: ComponentDefinition): { path: string[]; kind: 'instance' | 'surface' | 'asset'; id: string }[] {
  const references: ReturnType<typeof inputReferences> = [], key = componentDefinitionBuiltinKey(definition), data = instance.data
  const target = (value: JsonValue | undefined, path: string[]) => {
    if (record(value) && value.kind === 'instance' && typeof value.instanceId === 'string') references.push({ path: [...path, 'instanceId'], kind: 'instance', id: value.instanceId })
    else if (record(value) && value.kind === 'surface' && typeof value.surfaceId === 'string') references.push({ path: [...path, 'surfaceId'], kind: 'surface', id: value.surfaceId })
  }
  const named = (value: JsonValue | undefined, path: string[]) => {
    if (!record(value)) return
    for (const field of ['nodeId', 'sceneId', 'locationId', 'containerId'] as const) if (typeof value[field] === 'string') references.push({
      path: [...path, field], kind: field === 'nodeId' ? 'instance' : 'surface', id: value[field],
    })
    if (Array.isArray(value.sceneIds)) value.sceneIds.forEach((id, index) => { if (typeof id === 'string') references.push({ path: [...path, 'sceneIds', String(index)], kind: 'surface', id }) })
  }
  if (record(data)) {
    if (key === 'guoling.feedback' || key === 'guoling.visibility') target(data.target, ['target'])
    if (key === 'guoling.interactions' && Array.isArray(data.rules)) data.rules.forEach((rule, index) => {
      if (!record(rule)) return
      const path = ['rules', String(index)]
      named(rule.trigger, [...path, 'trigger'])
      if (Array.isArray(rule.conditions)) rule.conditions.forEach((condition, i) => named(condition, [...path, 'conditions', String(i)]))
      if (Array.isArray(rule.actions)) rule.actions.forEach((step, i) => { if (record(step)) named(step.action, [...path, 'actions', String(i), 'action']) })
    })
    if (key === 'guoling.navigation' && Array.isArray(data.buttons)) data.buttons.forEach((button, index) => {
      if (record(button)) named(button.action, ['buttons', String(index), 'action'])
    })
  }
  const assets = (value: JsonValue, schema: JsonValue | undefined, path: string[]) => {
    if (record(schema) && (schema.format === 'image' || schema.format === 'image-asset') && typeof value === 'string' && value) references.push({ path, kind: 'asset', id: value })
    if (Array.isArray(value)) value.forEach((item, index) => assets(item, record(schema) ? schema.items : undefined, [...path, String(index)]))
    else if (record(value)) for (const [field, item] of Object.entries(value)) {
      if (key && (field === 'assetId' || field === 'originalAssetId' || key === 'guoling.navigation' && field === 'backgroundAssetId') && typeof item === 'string' && item) references.push({ path: [...path, field], kind: 'asset', id: item })
      else if ((key === 'guoling.web' || key === 'guoling.html-program') && path.length === 0 && field === 'resourceBindings' && record(item)) {
        for (const [token, id] of Object.entries(item)) if (typeof id === 'string' && id) references.push({ path: [field, token], kind: 'asset', id })
      }
      assets(item, record(schema) && record(schema.properties) ? schema.properties[field] : undefined, [...path, field])
    }
  }
  assets(data, definition.dataSchema, [])
  return references
}

export function applyComponentLibraryInputs(project: CourseProjectV10, original: ComponentLibraryEntry, values?: LibraryInputValues, resolveInputReference?: LibraryInputReferenceResolver) {
  const bindings = { instances: new Set<string>(), surfaces: new Set<string>(), assets: new Set<string>(), changed: new Set<string>(),
    references: new Map<string, { path: string[]; id: string }[]>() }
  if (!values || !Object.keys(values).length) return { entry: original, bindings }
  for (const role of Object.keys(values)) if (!original.inputs?.some(input => input.role === role)) throw new Error(`资产没有声明输入角色：${role}`)
  const entry = structuredClone(original)
  for (const input of entry.inputs ?? []) if (Object.hasOwn(values, input.role)) {
    const instance = entry.example.instances[input.instanceId]
    if (!instance) throw new Error(`库输入“${input.role}”的对象已不存在：${input.instanceId}`)
    try { instance.data = setInput(instance.data, input.path, values[input.role]) }
    catch (error) { throw new Error(`库输入“${input.role}”：${error instanceof Error ? error.message : String(error)}`) }
    bindings.changed.add(instance.id)
  }
  for (const id of bindings.changed) {
    const instance = entry.example.instances[id], definition = entry.definitions[instance.definitionId]
    const resolvedPaths = new Set<string>()
    for (const reference of inputReferences(instance, definition)) {
      const input = entry.inputs?.find(input => input.instanceId === id && Object.hasOwn(values, input.role)
        && input.path.slice(0, Math.min(input.path.length, reference.path.length)).every((part, i) => part === reference.path[i]))
      if (!input) continue
      const internal = reference.kind === 'instance' ? Object.hasOwn(entry.example.instances, reference.id)
        : reference.kind === 'surface' ? !!entry.example.instances[reference.id]?.container : Object.hasOwn(entry.assets, reference.id)
      if (internal) continue
      const pathKey = JSON.stringify(reference.path)
      if (resolvedPaths.has(pathKey)) continue
      resolvedPaths.add(pathKey)
      const destinationId = resolveInputReference?.({ kind: reference.kind, id: reference.id, role: input.role }) ?? reference.id
      const exists = reference.kind === 'instance' ? Object.hasOwn(project.instances, destinationId)
        : reference.kind === 'surface' ? !!componentSurface(project, destinationId) || project.rootIds.includes(destinationId) : Object.hasOwn(project.assets, destinationId)
      if (!exists) throw new Error(`库输入“${input.role}”引用的${reference.kind === 'asset' ? '素材' : reference.kind === 'surface' ? '表面' : '对象'}不存在：${destinationId}`)
      instance.data = setInput(instance.data, reference.path, destinationId)
      bindings[reference.kind === 'instance' ? 'instances' : reference.kind === 'surface' ? 'surfaces' : 'assets'].add(destinationId)
      const references = bindings.references.get(id) ?? []
      references.push({ path: reference.path, id: destinationId }); bindings.references.set(id, references)
    }
  }
  return { entry, bindings }
}

/** A resolved destination may share a spelling with a copied source ID; only this explicit input leaf stays external. */
export function retainResolvedLibraryInputReferences(instance: ComponentInstance, references: readonly { path: string[]; id: string }[] = []): ComponentInstance {
  for (const reference of references) instance.data = setInput(instance.data, reference.path, reference.id)
  return instance
}

/** Validate only data changed by declared inputs, through its actual native or declared Source contract. */
export function validateComponentLibraryInput(instance: ComponentInstance, definition: ComponentDefinition): void {
  const key = componentDefinitionBuiltinKey(definition), data = instance.data
  if (key === 'guoling.choice') choiceDataSchema.parse(data)
  else if (key === 'guoling.input') inputDataSchema.parse(data)
  else if (key === 'guoling.feedback') feedbackDataSchema.parse(data)
  else if (key === 'guoling.visibility') visibilityDataSchema.parse(data)
  else if (key === 'guoling.interactions') componentInteractionDataSchema.parse(data)
  else validateComponentData({ schemaVersion: 11, id: 'library-input', title: '', revision: 0, definitions: { [definition.id]: definition },
    instances: { [instance.id]: { ...instance, definitionId: definition.id } }, rootIds: [instance.id], assets: {}, global: { underlay: [], overlay: [] } })
  if (definition.dataSchema) z.fromJSONSchema(definition.dataSchema).parse(data)
}
