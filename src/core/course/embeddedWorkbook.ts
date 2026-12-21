import { confirmWorkbookReadings, workbookReadingCandidates } from './workbookRowIdentity'
import { nanoid } from 'nanoid'
import { WEB_DEFINITION } from '../../components/web/data'
import { hasWebContentData } from '../../components/web/sourcePreparation'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { hasEmbeddedDocumentView, workbookProgramLinks, type ComponentAsset, type ComponentInstance, type CourseProjectV10,
  type WorkbookProgramSelection, type WorkbookView } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import type { WorkbookStructureEdit } from '../../shared/workbench/workbookStructure'
import { freezeWorkbookReadings, remainingWorkbookSnapshot, workbookHasSheet, workbookReadings } from '../../shared/workbench/workbookRuntime'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from './courseInsertionGeometry'
import { definitionInsertionEdits, resolveCourseInsertionPlacement, type CourseInsertionOptions } from './courseElementInsertion'
import { linkageEdits, linkageSnapshot, type EmbeddedSourceAddress } from './embeddedSourceLink'
import type { OfficeProjection } from './embeddedOfficeFields'
import { designProjection } from './embeddedDesignFields'
import { webTextStatus } from './webWorkbookFields'
import * as book from '../office/linkage/workbook'
import { workbookViewHtml, defaultRange, visibleSheet, type WorkbookRunner, type WorkbookLinkInput } from '../office/linkage/workbook'

export { SourceLinkConflict as WorkbookLinkConflict } from './embeddedSourceLink'
export { workbookViewHtml, type WorkbookRunner, type WorkbookLinkInput }

type Model = { project: CourseProjectV10; resources: DocumentResources }
export type WorkbookInsertOptions = Pick<CourseInsertionOptions, 'x' | 'y' | 'width' | 'height' | 'center' | 'container' | 'destination'> & {
  bytes?: Uint8Array; name?: string; sheet?: string; range?: string; assetId?: string
  workspaceLink?: NonNullable<ComponentAsset['workspaceLink']>
  workbookMoves?: WorkbookStructureEdit[]
}

export function embeddedSource(model: Model, address: EmbeddedSourceAddress) {
  return book.embeddedSource(linkageSnapshot(model), address)
}

export async function planWorkbookInsertion(model: Model, surfaceId: string, options: WorkbookInsertOptions, run: WorkbookRunner) {
  const { project } = model
  if (project.instances[surfaceId]?.container?.kind === 'flow') throw new Error('请在演示页或空间画布插入可双击编辑的工作簿。正文仍可插入 Excel 选区表格。')
  const { id, name, result: { snapshot }, edits: originals } = await book.prepareWorkbook(linkageSnapshot(model), options, run)
  const sheet = options.sheet ? visibleSheet(snapshot, options.sheet) : snapshot.inspection.sheets.find(tab => !tab.state)
  if (!sheet) throw new Error('工作簿没有可显示的工作表。')
  const workbook = { assetId: id, sheet: sheet.name, range: options.range || defaultRange(sheet) }
  const target = { project, surfaceId }, instanceId = 'instance_' + nanoid()
  const instance: ComponentInstance = { id: instanceId, name, definitionId: WEB_DEFINITION.id,
    data: { html: workbookViewHtml(snapshot, workbook) }, authoring: { workbook },
    frame: courseInsertionFrame(target, 620, 310, options) }
  const edits: ComponentEdit[] = definitionInsertionEdits(target, WEB_DEFINITION)
  edits.push(...linkageEdits(project, originals))
  const placement = resolveCourseInsertionPlacement(target, options, [instanceId])
  instance.frame = placeCourseInsertionFrames(project, placement.container, [
    { frame: instance.frame, automatic: !hasExplicitCourseInsertionPosition(options) },
  ]).frames[0]
  edits.push({ type: 'instance.insert', instances: [instance], rootIds: [instanceId], container: placement.container, index: placement.index }, ...placement.edits)
  return { instanceId, edits }
}

export async function planWorkbookView(model: Model, instanceId: string, view: Pick<WorkbookView, 'sheet' | 'range'>, run: WorkbookRunner) {
  return linkageEdits(model.project, await book.planWorkbookView(linkageSnapshot(model), instanceId, view, run))
}

function programReadings({ project }: Model): book.ProgramReadings {
  return {
    canBind(id) {
      const instance = project.instances[id]
      return !hasEmbeddedDocumentView(instance) && hasWebContentData(instance.data)
    },
    validate(links) {
      const { error } = JSON.parse(workbookReadings({ workbookProgram: workbookProgramLinks(links) })!)
      if (error) throw new Error(error)
    },
    hasSheet: workbookHasSheet,
    remaining: remainingWorkbookSnapshot,
    freeze: freezeWorkbookReadings,
  }
}

export async function planWorkbookBinding(model: Model, address: EmbeddedSourceAddress, programId: string, selection: WorkbookProgramSelection,
  read: string[], run: WorkbookRunner, append = false): Promise<ComponentEdit[]> {
  return planProgramWorkbook(model, { assetId: embeddedSource(model, address).id }, programId, selection, read, run, append)
}

export async function planProgramWorkbook(model: Model, source: book.ProgramSource, programId: string,
  selection: WorkbookProgramSelection, read: string[], run: WorkbookRunner, append = false): Promise<ComponentEdit[]> {
  return linkageEdits(model.project, await book.planProgramWorkbook(linkageSnapshot(model), programReadings(model),
    source, programId, selection, read, run, append))
}

export async function planProgramCell(model: Model, programId: string, cell: { assetId: string; sheet: string; cell: string },
  version: string, run: WorkbookRunner) {
  const { edits, reading, value } = await book.planProgramCell(linkageSnapshot(model), programReadings(model),
    programId, cell, version, run)
  return { edits: linkageEdits(model.project, edits), reading, value }
}

export function planWorkbookUnbinding(model: Model, address: EmbeddedSourceAddress, programId: string): ComponentEdit[] {
  return linkageEdits(model.project, book.planWorkbookUnbinding(linkageSnapshot(model), programReadings(model), address, programId))
}

const reviewReadings: book.ReviewWorkbookReadings = async (after, readings, previous, id, path, confirmation) => {
  const candidates = workbookReadingCandidates(after.inspection.sheets, readings)
  if (!candidates.size) return
  const before = await previous()
  return confirmWorkbookReadings(before.inspection.sheets, candidates,
    [id, before.binding.fileVersion, path, after.binding.fileVersion], confirmation)
}

function workbookModel(model: Model) {
  return { ...linkageSnapshot(model), textStatus: webTextStatus(model.project) }
}

export async function planWorkbookLink(model: Model, address: EmbeddedSourceAddress, input: WorkbookLinkInput, run: WorkbookRunner,
  host?: OfficeProjection, report?: (message: string) => void): Promise<ComponentEdit[]> {
  return linkageEdits(model.project, await book.planWorkbookLink(workbookModel(model), address, input, run, reviewReadings,
    { ...host, projectDesign: designProjection(model) }, report))
}

export async function planEmbeddedWorkbookEdit(model: Model, address: EmbeddedSourceAddress, content: OfficeEditContent, run: WorkbookRunner,
  expectedVersion?: string, host?: OfficeProjection) {
  const result = await book.planEmbeddedWorkbookEdit(workbookModel(model), address, content, run, expectedVersion,
    { ...host, projectDesign: designProjection(model) })
  return { ...result, edits: linkageEdits(model.project, result.edits) }
}
