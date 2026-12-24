import type { guolingFields } from '../../core/v2/guolingLinkageFields'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { OfficeCalculation, OfficeContentInspection, OfficeDiagnostic } from './officeFiles'
import type { OfficeObjectSourceInspection } from './officeObjectEdit'
import type { findXlsxMatches } from './xlsxProductivity'

type Scalar = string | number | boolean
export interface XlsxTrial { sheet: string; inputs: Record<string, Scalar>; read: string[] }
export interface XlsxTrialResult extends Pick<OfficeCalculation, 'engine' | 'status'> {
  sheet: string
  inputs: Array<{ cell: string; before: Scalar | null; after: Scalar; beforeFormula?: string }>
  read: Array<{ cell: string; before: Scalar | null; after: Scalar | null; formula?: string; error?: boolean }>
  diagnostics: OfficeDiagnostic[]
}

type Anchor = { x: number; y: number } & ({ paragraph: number } | { sheet: string; cell: string } | { slide: number; shapeId: string })
export interface GlxOfficeData {
  path: string
  revision: number
  binding: { path: string; fileVersion: string; bindingVersion: number }
  writable: boolean
  inspection?: OfficeContentInspection
  object?: OfficeObjectSourceInspection
  preview?: { unavailable: string } | {
    engine: { name: string; version: string }
    pageCount: number
    pages: Array<{
      page: number; width: number; height: number; anchors: Anchor[]
      paperMm?: { width: number; height: number }
      inkBoundsMm?: { left: number; top: number; right: number; bottom: number } | null
    }>
    guide: string
    notices: string[]
  }
  trial?: XlsxTrialResult
  frozenTrial?: { cells: Record<string, Scalar | null>; columns: Record<string, (Scalar | null)[]> }
  frozenWorkbook?: Pick<ProjectData['bindings'], 'publicCells' | 'trials'>
  matches?: ReturnType<typeof findXlsxMatches>
  links?: Awaited<ReturnType<ReturnType<typeof guolingFields>['inspect']>>
  diagnostics?: OfficeDiagnostic[]
  notices?: string[]
  status?: 'draft'
  applied?: boolean
  saved?: false
}
