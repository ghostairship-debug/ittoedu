import { nanoid } from 'nanoid'
import { WEB_DEFINITION } from '../../components/web/data'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import type { ComponentAsset, ComponentInstance, CourseProjectV10, OfficeView, OfficeViewRange } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from './courseInsertionGeometry'
import { definitionInsertionEdits, resolveCourseInsertionPlacement, type CourseInsertionOptions } from './courseElementInsertion'
import { insertedSourceLink, linkageEdits, linkageSnapshot, type EmbeddedSourceAddress } from './embeddedSourceLink'
import * as office from '../office/linkage/office'
import { defaultName, officeView, type OfficeRenderer, type OfficeRunner, type OfficeLinkInput, type OfficeReadings } from '../office/linkage/office'

export type { OfficeRenderer, OfficeRunner, OfficeLinkInput, OfficeReadings }

type Model = { project: CourseProjectV10; resources: DocumentResources }
export type OfficeInsertOptions = Pick<CourseInsertionOptions, 'x' | 'y' | 'width' | 'height' | 'center' | 'container' | 'destination'> & {
  name?: string; range?: OfficeViewRange; assetId?: string; copyOf?: string
  workspaceLink?: NonNullable<ComponentAsset['workspaceLink']>
}

const mime = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export function embeddedOfficeSource(model: Model, address: EmbeddedSourceAddress) {
  return office.embeddedOfficeSource(linkageSnapshot(model), address)
}

export function embeddedOfficeAsset(model: Model, id: string, format?: OfficeView['format']) {
  return office.embeddedOfficeAsset({ assets: model.project.assets, bytes: model.resources.assets }, id, format)
}

export async function planOfficeInsertion(model: Model, surfaceId: string, options: OfficeInsertOptions,
  snapshot: EmbeddedOfficeSnapshot, render: OfficeRenderer) {
  const { project } = model
  if (project.instances[surfaceId]?.container?.kind === 'flow') throw new Error('请在演示页或空间画布插入内嵌文档。')
  const { inspection, binding, bytes } = snapshot
  const id = options.assetId ?? inspection.format + '_' + nanoid()
  const existing = project.assets[id]
  if (options.assetId && (existing?.officeVersion !== binding.fileVersion || !model.resources.assets[id]))
    throw new Error('要复用的 Office 原件已变化，请重新选择。')
  const name = existing?.filename || options.name || defaultName[inspection.format]
  const view = officeView(id, snapshot, options.range)
  const target = { project, surfaceId }, instanceId = 'instance_' + nanoid()
  const frame = inspection.format === 'pptx'
    ? courseInsertionFrame(target, 640, Math.round(640 * inspection.height / inspection.width), options)
    : courseInsertionFrame(target, 470, 560, options)
  const placement = resolveCourseInsertionPlacement(target, options, [instanceId])
  const instance: ComponentInstance = { id: instanceId, name, definitionId: WEB_DEFINITION.id,
    data: { html: await render(snapshot, view) }, authoring: { officeView: view },
    frame: placeCourseInsertionFrames(project, placement.container, [
      { frame, automatic: !hasExplicitCourseInsertionPosition(options) },
    ]).frames[0] }
  const edits = definitionInsertionEdits(target, WEB_DEFINITION)
  const cells = options.copyOf && project.assets[options.copyOf]?.officeCells
  if (!existing) edits.push({ type: 'asset.add', bytes, asset: { id, filename: name,
    ...insertedSourceLink(options, binding.fileVersion, inspection.format),
    ...(cells && { officeCells: structuredClone(cells) }),
    officeVersion: binding.fileVersion, path: 'office/' + id + '.' + inspection.format,
    byteLength: bytes.byteLength, mimeType: mime[inspection.format] } })
  edits.push({ type: 'instance.insert', instances: [instance], rootIds: [instanceId], container: placement.container, index: placement.index }, ...placement.edits)
  return { instanceId, edits }
}

export async function planOfficeView(model: Model, instanceId: string, range: OfficeViewRange,
  snapshot: EmbeddedOfficeSnapshot, render: OfficeRenderer) {
  return linkageEdits(model.project, await office.planOfficeView(linkageSnapshot(model), instanceId, range, snapshot, render))
}

export async function planOfficeLink(model: Model, address: EmbeddedSourceAddress, input: OfficeLinkInput, run: OfficeRunner,
  render: OfficeRenderer, notice?: (message: string) => void,
  retainBase?: (link: NonNullable<ComponentAsset['workspaceLink']>) => void): Promise<ComponentEdit[]> {
  return linkageEdits(model.project, await office.planOfficeLink(linkageSnapshot(model), address, input, run, render, notice, retainBase))
}

export async function planPresentationCopy(model: Model, id: string, base: Uint8Array, incoming: Uint8Array,
  run: OfficeRunner, render: OfficeRenderer) {
  return linkageEdits(model.project, await office.planPresentationCopy(linkageSnapshot(model), id, base, incoming, run, render))
}

export async function planEmbeddedOfficeEdit(model: Model, address: EmbeddedSourceAddress, snapshot: EmbeddedOfficeSnapshot,
  render: OfficeRenderer, expectedVersion: string, content?: OfficeEditContent,
  officeCells?: ComponentAsset['officeCells'], run?: OfficeRunner, notice?: (message: string) => void): Promise<ComponentEdit[]> {
  return linkageEdits(model.project, await office.planEmbeddedOfficeEdit(linkageSnapshot(model), address, snapshot,
    render, expectedVersion, content, officeCells, run, notice))
}

export async function planOfficeReadings(model: Model, readings: OfficeReadings,
  run?: OfficeRunner, render?: OfficeRenderer, changedWord?: { id: string; snapshot: EmbeddedOfficeSnapshot }) {
  const { edits, notices } = await office.planOfficeReadings(linkageSnapshot(model), readings, run, render, changedWord)
  return { edits: linkageEdits(model.project, edits), notices }
}
