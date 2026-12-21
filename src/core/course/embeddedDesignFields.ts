import type { EmbeddedWorkbookResult, WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import type { DesignModel } from './embeddedDesign'
import { projectDesignLayerJumps } from './designLayerJumps'
import type { WorkbookRunner } from './embeddedWorkbook'
import { linkageEdits, linkageSnapshot } from './embeddedSourceLink'
import * as fields from '../office/linkage/designFields'
import type { DesignRenderer, DesignFieldChange } from '../office/linkage/designFields'

export { designFieldConflict, designFieldSpan } from '../office/linkage/designFields'
export type { DesignRenderer, DesignFieldChange }

/** Per-placement navigation belongs to the host, separately from the board. */
export function designProjection({ project }: DesignModel): fields.DesignProjection {
  return (id, html, board) => {
    const jumps = project.instances[id].authoring?.designView?.layerJumps
    return jumps ? projectDesignLayerJumps(html, board, jumps) : html
  }
}

export async function planDesignField(model: DesignModel, instanceId: string, change: DesignFieldChange,
  expectedVersion: string, workbookVersion: string | undefined, runWorkbook: WorkbookRunner, renderDesign: DesignRenderer) {
  return linkageEdits(model.project, await fields.planDesignField(linkageSnapshot(model), instanceId, change, expectedVersion,
    workbookVersion, runWorkbook, renderDesign, designProjection(model)))
}

export async function planDesignWorkbookFields(model: DesignModel, workbookId: string,
  workbook: EmbeddedWorkbookResult['snapshot'], content: WorkbookReferenceChange | undefined, renderDesign?: DesignRenderer) {
  const { edits, notices } = await fields.planDesignWorkbookFields(linkageSnapshot(model), workbookId,
    workbook, content, renderDesign, designProjection(model))
  return { edits: linkageEdits(model.project, edits), notices }
}
