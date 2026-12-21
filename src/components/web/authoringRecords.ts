import type { ComponentAuthorRecord, ComponentAuthorField, ComponentAuthorSpot } from '../../shared/contracts/component-platform/runtime'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { CourseProjectV10, JsonValue } from '../../shared/contracts/component-platform/project'
import { webAuthoringRecordSchema, webAuthoringRecordsSchema } from './data'
import { atTextRevision } from './authoringDom'
import { mergedDocumentSource, planDocumentSourceMerge } from '../../shared/document/sourceMerge'
import { captionFormat } from './workbookCaption'
import { equalComponentValue } from '../../shared/componentValue'
import { anchorOwnedDocumentAuthoring } from './ownedDocumentIdentity'

export function assertAuthorRecordBinding(previous: ComponentAuthorRecord | undefined, spot: ComponentAuthorField): void {
  if (previous && (previous.kind !== spot.kind || !equalComponentValue(previous.scope ?? {}, spot.scope ?? {})
    || !equalComponentValue(previous.binding, spot.binding)))
    throw new Error('此处对象绑定已变化，修改内容已保留，请重新选择')
}

export function sharedStepImage(project: CourseProjectV10, spot: ComponentAuthorSpot) {
  if (spot.kind !== 'image' || !spot.binding?.context?.length) return
  const { context: _, ...common } = spot.binding
  return Object.entries(project.instances[spot.instanceId]?.authoring?.records ?? {}).find(([key, record]) =>
    key !== spot.authorKey && record.kind === 'image' && equalComponentValue(record.binding, common)
      && equalComponentValue(record.scope ?? {}, spot.scope ?? {}))?.[0]
}

/** Restrict the existing image record without changing the program's navigation or shared source file. */
export function prepareWebImageScopeEdits(project: CourseProjectV10, spot: ComponentAuthorSpot, local: boolean): ComponentEdit[] {
  const { authorKey, binding, instanceId } = spot
  const step = spot.geometry?.imageStep
  if (spot.kind !== 'image' || !authorKey || !binding || !step || spot.sourceRegion || spot.bindingStatus !== 'bound')
    throw new Error('当前步骤或图片已变化，请重新选择图片。')
  const authoring = project.instances[instanceId]?.authoring
  const previous = authoring?.records?.[authorKey]
  assertAuthorRecordBinding(previous, spot)
  if (Boolean(binding.context?.length) === local) return []
  const { context: _, ...common } = binding
  const next = local ? { ...common, context: [step] } : common
  if (!previous) return prepareWebAuthoringRecordEdits(project, { ...spot, binding: next }, {})
  // Restoring an existing shared position drops the exception. Never promote
  // two competing records to the same owner. Follow cameras keep their target.
  const shared = sharedStepImage(project, spot)
  if (shared) {
    const { [authorKey]: _removed, ...records } = authoring!.records!
    const edits: ComponentEdit[] = [{ type: 'authoring.set', instanceId, path: ['records'], value: records as unknown as JsonValue }]
    const cameras = authoring!.programCameras
    if (cameras?.some(c => c.kind === 'follow' && c.authorKey === authorKey))
      edits.push({ type: 'authoring.set', instanceId, path: ['programCameras'],
        value: cameras.map(c => c.kind === 'follow' && c.authorKey === authorKey ? { ...c, authorKey: shared } : c) })
    return edits
  }
  return [{ type: 'authoring.set', instanceId, path: ['records', authorKey, 'binding'], value: next as unknown as JsonValue }]
}

/** Widen only the presentation of an identified readout. The program
 * continues to own all values and the other states' captions. */
export function prepareWebReadoutScopeEdits(project: CourseProjectV10, spot: ComponentAuthorField & { instanceId: string },
  allStates: boolean): ComponentEdit[] {
  const { authorKey, binding, instanceId } = spot
  if (!authorKey || !binding?.textSlot || spot.bindingStatus !== 'bound') throw new Error('请重新选中要调整的动态读数')
  const record = project.instances[instanceId]?.authoring?.records?.[authorKey]
  assertAuthorRecordBinding(record, spot)
  if (Boolean(binding.textSlot.allStates) === allStates) return []
  const textSlot = { ...binding.textSlot, allStates }
  if (!record) return prepareWebAuthoringRecordEdits(project, { ...spot, binding: { ...binding, textSlot } }, {})
  return [{ type: 'authoring.set', instanceId, path: ['records', authorKey, 'binding', 'textSlot'], value: textSlot }]
}

/** Compile an observed local object into the canonical component author writer. */
export function prepareWebAuthoringRecordEdits(project: CourseProjectV10,
  spot: ComponentAuthorField & { instanceId: string }, patch: ComponentAuthorRecord['overrides']): ComponentEdit[] {
  const instance = project.instances[spot.instanceId]
  if (!instance) throw new Error('原可编辑对象已不存在')
  if (!spot.authorKey || !spot.binding || spot.bindingStatus === 'unresolved' || spot.bindingStatus === 'source-required')
    throw new Error('此处对象尚未唯一绑定，修改内容已保留')
  const authorKey = spot.authorKey
  const documentPath = spot.scope?.['document:path']
  let identityEdits: ComponentEdit[] = []
  if (documentPath) {
    const data = instance.data
    if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string')
      throw new Error('原子文档源码已不存在，作者修改已保留')
    const anchored = anchorOwnedDocumentAuthoring(data.html, documentPath)
    spot = { ...spot, scope: { ...spot.scope, 'document:path': anchored.documentPath } }
    if (anchored.html !== data.html) identityEdits = [{ type: 'data.set', instanceId: instance.id, path: ['html'], value: anchored.html }]
  }
  const records = webAuthoringRecordsSchema.parse(instance.authoring?.records ?? {})
  const stored = records[authorKey]
  const previous = stored && spot.bindingStatus === 'bound' ? atTextRevision(stored, spot.binding?.baseline) : stored
  // Re-preparation reads the current project; CAS alone cannot prove that a reused local key is still this object.
  assertAuthorRecordBinding(previous, spot)
  const property = spot.kind === 'text' ? 'text' : 'src'
  // Reverse just the previously edited suffix. The current program owns
  // the number, so a new edit starts from the rendered reading.
  if (previous?.workbookReading && previous.overrides.text !== undefined && patch.text !== undefined
    && typeof spot.initialValue === 'string') {
    const live = captionFormat(previous.overrides.text, previous.binding.baseline)?.display(spot.initialValue)
    if (live !== undefined && live !== previous.binding.baseline) {
      const next = { ...previous, binding: { ...previous.binding, baseline: live }, overrides: { ...previous.overrides, ...patch } }
      return [...identityEdits, { type: 'authoring.set', instanceId: spot.instanceId,
        path: ['records', authorKey], value: next as unknown as JsonValue }]
    }
  }
  // Only a submitted content field conflicts. Geometry and other local records can evolve independently.
  if (Object.hasOwn(patch, property) && previous
    && (previous.overrides[property] ?? previous.binding.baseline) !== spot.initialValue)
    throw new Error('此处内容已变化，修改内容已保留，请重新比较')
  const record = webAuthoringRecordSchema.parse(previous ? { ...previous, overrides: { ...previous.overrides, ...patch,
    ...(patch.geometry ? { geometry: { ...previous.overrides.geometry, ...patch.geometry } } : {}),
    ...(patch.style ? { style: { ...previous.overrides.style, ...patch.style } } : {}),
  } } : { kind: spot.kind, ...(spot.scope ? { scope: spot.scope } : {}), binding: spot.binding, overrides: patch })
  const set = (path: string[], value: unknown): ComponentEdit => ({ type: 'authoring.set', instanceId: instance.id, path, value: value as JsonValue })
  if (!instance.authoring?.records) return [...identityEdits, set(['records'], { [authorKey]: record })]
  if (!previous) return [...identityEdits, set(['records', authorKey], record)]
  if (patch.text !== undefined && stored.binding.textVersion && stored.binding.textRevision) {
    // Only a live hit can consume a revision. A directory edit made off
    // screen must apply to both readings without undoing the source patch.
    const revision = record.binding.textRevision
    if (revision && typeof spot.initialValue === 'string') {
      const merge = planDocumentSourceMerge(spot.initialValue, patch.text, revision.text ?? revision.baseline)
      if (merge.conflicts.length) throw new Error('此处内容已变化，修改内容已保留，请重新比较')
      revision.text = mergedDocumentSource(merge)
    }
    return [...identityEdits, set(['records', authorKey], record)]
  }
  return [...identityEdits, ...Object.keys(patch).flatMap(key => {
    const name = key as keyof ComponentAuthorRecord['overrides'], value = record.overrides[name]
    if (value === undefined) return []
    const path = ['records', authorKey, 'overrides', key]
    if ((name === 'style' || name === 'geometry') && previous.overrides[name]) {
      return Object.entries(patch[name]!).map(([field, value]) => set([...path, field], value))
    }
    return [set(path, value)]
  })]
}
