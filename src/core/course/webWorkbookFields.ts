import type { ComponentAuthorField, ComponentAuthorRecord, ComponentAuthorSpot, ComponentEdit, ComponentInstance, CourseProjectV10 } from '../../shared/contracts/component-platform'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedWorkbookResult, WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'
import { assertAuthorRecordBinding } from '../../components/web/authoringRecords'
import { authorSpotPresentationEdits } from '../components/authoring/componentAuthorEdits'
import { courseAuthorData } from './courseElementInsertion'
import type { WorkbookRunner } from './embeddedWorkbook'
import { bindWorkbookText, refreshWebTextFields as refreshFields, type WorkbookTextSelection } from '../office/linkage/textFields'
import type { LinkageProjectSnapshot } from '../office/linkage/model'
import { linkageEdits, linkageSnapshot } from './embeddedSourceLink'

type Model = { project: CourseProjectV10; resources: DocumentResources }
type TextChange = WorkbookTextSelection | { type: 'unlink' }

export function canBindWebText(spot: ComponentAuthorField, instance: ComponentInstance) {
  const key = spot.authorKey
  if (!key || spot.kind !== 'text') return false
  const record = instance.authoring?.records?.[key], binding = record?.binding ?? spot.binding
  if (!binding || record?.workbookReading || binding.textSlot || binding.textOrigin || binding.textRevision ||
    binding.context || Object.keys(spot.scope ?? {}).some(k => !k.startsWith('dom:'))) return false
  const address = record ?? { kind: 'text', binding, overrides: {}, scope: spot.scope } as const
  return !!textSource(instance)?.locateAuthorRecord(address, key)?.valueSpan
}

function textSource(instance: ComponentInstance) {
  const data = instance.data
  const html = data && typeof data === 'object' && !Array.isArray(data) && data.html
  return typeof html === 'string' ? createHtmlSourceLocator(html) : undefined
}

function replaceRecord(instanceId: string, key: string, record: ComponentAuthorRecord): ComponentEdit {
  return { type: 'authoring.set', instanceId, path: ['records', key], value: courseAuthorData(record) }
}

/** A workbook supplies only the chosen text. It never grants the page a script
 * API to this workbook or permission to modify the author's source. */
export async function planWebTextField(model: Model, spot: ComponentAuthorSpot, change: TextChange,
  run: WorkbookRunner, version?: string): Promise<ComponentEdit[]> {
  const { instanceId, authorKey: key, binding, initialValue } = spot
  const instance = model.project.instances[instanceId]
  if (!instance || !key || !binding || spot.kind !== 'text' || typeof initialValue !== 'string'
    || componentIsLocked(model.project, instanceId)) throw new Error('请重新选取未锁定的网页文字。')
  const record = instance.authoring?.records?.[key]
  assertAuthorRecordBinding(record, spot)
  if (change.type === 'unlink') {
    if (!record?.workbookField) throw new Error('此处关联已改变，请重新选择。')
    const { workbookField, ...local } = record
    return [replaceRecord(instanceId, key, local)]
  }
  if (record?.workbookField || !canBindWebText(spot, instance)
    || (record?.overrides.text ?? binding.baseline) !== initialValue)
    throw new Error('未能核对所选文字的来源，已保留原稿。')
  const field = await bindWorkbookText(linkageSnapshot(model), initialValue, change, run, version)
  const { prefix, lastValue, suffix } = field.text
  return [...authorSpotPresentationEdits(model.project, spot, { text: prefix + lastValue + suffix }),
    { type: 'authoring.set', instanceId, path: ['records', key, 'workbookField'], value: courseAuthorData(field) }]
}

export function webWorkbookFields(instances: ComponentInstance[], assetId: string) {
  return instances.flatMap(instance => Object.entries(instance.authoring?.records ?? {}).flatMap(([key, record]) =>
    record.workbookField?.assetId === assetId ? [{ instance, key, record, field: record.workbookField }] : []))
}

export function webTextStatus(project: CourseProjectV10): NonNullable<LinkageProjectSnapshot['textStatus']> {
  const sources = new Map<ComponentInstance, ReturnType<typeof textSource>>()
  return (id, key) => {
    const instance = project.instances[id]
    if (componentIsLocked(project, id)) return 'locked'
    if (!sources.has(instance)) sources.set(instance, textSource(instance))
    const record = instance.authoring?.records?.[key]
    if (!record || !sources.get(instance)?.locateAuthorRecord(record, key)?.valueSpan) return 'detached'
  }
}

export function refreshWebTextFields(project: CourseProjectV10, fields: ReturnType<typeof webWorkbookFields>,
  workbook: EmbeddedWorkbookResult['snapshot'], content?: WorkbookReferenceChange) {
  const { edits, notices } = refreshFields({ textStatus: webTextStatus(project) },
    fields.map(({ instance, key, field, record }) => ({
      placement: { id: instance.id, name: instance.name }, key, field, text: record.overrides.text,
    })), workbook, content)
  return { edits: linkageEdits(project, edits), notices }
}
