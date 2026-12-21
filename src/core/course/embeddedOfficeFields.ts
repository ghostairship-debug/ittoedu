import type { CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedWorkbookResult, WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import * as fields from '../office/linkage/officeFields'
import type { OfficeProjection, OfficeFieldChange } from '../office/linkage/officeFields'
import type { OfficeRunner } from './embeddedOffice'
import type { WorkbookRunner } from './embeddedWorkbook'
import { linkageEdits, linkageSnapshot, type EmbeddedSourceAddress } from './embeddedSourceLink'

type Model = { project: CourseProjectV10; resources: DocumentResources }
export type { OfficeProjection, OfficeFieldChange }

export async function readFieldWorkbook(model: Model, id: string, run: WorkbookRunner, expected?: string) {
  return fields.readFieldWorkbook(linkageSnapshot(model), id, run, expected)
}

export async function readFieldWord(model: Model, id: string, run: OfficeRunner, expected?: string) {
  return fields.readFieldWord(linkageSnapshot(model), id, run, expected)
}

export async function planOfficeField(model: Model, address: EmbeddedSourceAddress, change: OfficeFieldChange,
  expectedVersion: string, sourceVersion: string | undefined, runWorkbook: WorkbookRunner | undefined, host: OfficeProjection) {
  return linkageEdits(model.project, await fields.planOfficeField(linkageSnapshot(model), address, change,
    expectedVersion, sourceVersion, runWorkbook, host))
}

export async function planWorkbookFields(model: Model, workbookId: string, workbook: EmbeddedWorkbookResult['snapshot'],
  content: WorkbookReferenceChange | undefined, host?: OfficeProjection) {
  const { edits, notices } = await fields.planWorkbookFields(linkageSnapshot(model), workbookId, workbook, content, host)
  return { edits: linkageEdits(model.project, edits), notices }
}
