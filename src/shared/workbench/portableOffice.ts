import type { EmbeddedWorkbookOrigin } from '../contracts/component-platform/project'

/** Transfer only references whose values match the adopted document.
 * A workbook read from disk is always an explicit file-level selection. */
export interface PortableOfficeGroup {
  id: string
  source: string
  embedded?: EmbeddedWorkbookOrigin
  kind: 'embedded' | 'include'
  consumers: { document: string; count: number; locations: string[] }[]
}

export interface PortableOfficeSummary {
  groups: PortableOfficeGroup[]
  skipped: { document: string; source: string; reason: string; count: number }[]
}

export interface PortableOfficePreview extends PortableOfficeSummary {
  revision: number
}

export interface PortableOfficeSelection {
  revision: number
  selected: string[]
  directory?: string
}

export interface IndependentCopyReceipt {
  path: string
  detached: number
  converted?: number
  remaining?: number
}
