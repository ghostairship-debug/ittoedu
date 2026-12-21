import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { programWorkbooks, workbookProgramLinks, type ComponentAsset, type CourseProjectV10,
  type WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import { workspaceFormatMatches, type WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'
import type { LinkagePlanOperation, LinkageProjectSnapshot, OriginalChange } from '../office/linkage/model'
import * as links from '../office/linkage/sourceLink'
import { courseAuthorData } from './courseElementInsertion'

export type { EmbeddedSourceAddress } from '../office/linkage/model'
export { SourceLinkConflict, WorkspaceViewConflict, type SourceLinkInput, type SourceRevision } from '../office/linkage/sourceLink'

/** Translate the serialized primary/others representation only at the boundary. */
function references(project: CourseProjectV10) {
  const placements: LinkageProjectSnapshot['placements'] = {}
  for (const { id, name, authoring } of Object.values(project.instances)) {
    const fields = Object.fromEntries(Object.entries(authoring?.records ?? {}).flatMap(([key, record]) =>
      record.workbookField ? [[key, { reference: record.workbookField, text: record.overrides.text }]] : []))
    placements[id] = { id, name, workbook: authoring?.workbook, officeView: authoring?.officeView,
      designId: authoring?.designView?.assetId, programs: programWorkbooks(authoring),
      workbookSnapshot: authoring?.workbookSnapshot, fields }
  }
  return { assets: project.assets, placements, filesOf: (id: string) => project.assets[id]?.programDirectory?.files }
}

export function linkageSnapshot({ project, resources }: { project: CourseProjectV10; resources: DocumentResources }): LinkageProjectSnapshot {
  return { ...references(project), bytes: resources.assets }
}

function originalEdit(change: OriginalChange): ComponentEdit {
  const { asset, bytes } = change
  return change.kind === 'add' ? { type: 'asset.add', asset, bytes }
    : { type: 'asset.replace', asset, bytes, expectedBytes: change.expectedBytes }
}

/** The caller submits the whole list to the existing document history once. */
export function linkageEdits(project: CourseProjectV10, changes: LinkagePlanOperation[]): ComponentEdit[] {
  const edits: ComponentEdit[] = []
  for (const change of changes) {
    if (change.kind === 'replace' || change.kind === 'add') {
      edits.push(originalEdit(change))
      continue
    }
    const instanceId = change.placement.id
    const authoring = project.instances[instanceId]?.authoring
    if (change.kind === 'program') {
      const workbookProgram = workbookProgramLinks(change.programs)
      edits.push('workbookSnapshot' in change
        ? { type: 'authoring.set', instanceId, path: [],
          value: courseAuthorData({ ...authoring, workbookProgram, workbookSnapshot: change.workbookSnapshot }) }
        : { type: 'authoring.set', instanceId, path: ['workbookProgram'], value: courseAuthorData(workbookProgram) })
    } else if (change.kind === 'text') {
      const record = authoring!.records![change.key]
      const overrides = { ...record.overrides, text: change.field.text }
      edits.push({ type: 'authoring.set', instanceId, path: ['records', change.key],
        value: courseAuthorData({ ...record, overrides, workbookField: change.field.reference }) })
    } else {
      if (change.kind !== 'design') edits.push({ type: 'authoring.set', instanceId,
        path: [change.kind === 'office' ? 'officeView' : 'workbook'], value: change.view })
      edits.push({ type: 'data.set', instanceId, path: ['html'], value: change.html })
    }
  }
  return edits
}

export function usedOriginalIds(project: CourseProjectV10) {
  return links.usedOriginalIds(references(project))
}

export function requireUsedOriginal(project: CourseProjectV10, assetId: string) {
  return links.requireUsedOriginal(references(project), assetId)
}

export function insertedSourceLink(options: { workspaceLink?: WorkspaceSourceLink; assetId?: string; copyOf?: string },
  version: string, format: WorkspaceSourceFormat) {
  return links.insertedSourceLink(options, version, format, workspaceFormatMatches)
}

export function planSourceLink(asset: ComponentAsset, bytes: Uint8Array, input: links.SourceLinkInput) {
  const result = links.planSourceLink(asset, bytes, input)
  return 'edits' in result ? { edits: result.edits.map(originalEdit) } : result
}

export function adoptSource(asset: ComponentAsset, bytes: Uint8Array, change: links.SourceRevision, version: string, local?: string) {
  const result = links.adoptSource(asset, bytes, change, version, local)
  return 'edits' in result ? { link: result.link, edits: result.edits.map(originalEdit) } : result
}
