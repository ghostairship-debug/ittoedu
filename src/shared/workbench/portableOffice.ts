import type { EmbeddedWorkbookOrigin } from './workbookStructureSchema'

/** Updating outdated live fields and adopting matching fields are independent
 * selections. Manual, conflicted and pinned fields never enter either set. */
export interface PortableOfficeGroup {
  id: string
  source: string
  embedded?: EmbeddedWorkbookOrigin
  kind: 'embedded' | 'include'
  refresh?: boolean
  consumers: { document: string; count: number; locations: string[] }[]
}

export interface PortableOfficeSummary {
  groups: PortableOfficeGroup[]
  skipped: { document: string; source: string; reason: string; count: number; refresh?: boolean }[]
  updates?: PortableOfficeGroup[]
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
