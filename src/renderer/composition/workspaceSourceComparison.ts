import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { WorkspaceProgramSource, WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'

/** Only the two copies the user chose to compare. No draft is changed by a read. */
export type WorkspaceSourceComparison = {
  path: string
  version: string
} & (
  | { format: 'html'; current: ComponentInstance; assets: Record<string, Uint8Array>; incoming: WorkspaceProgramSource }
  | { format: Exclude<WorkspaceSourceFormat, 'html'>; current: Uint8Array; incoming: Uint8Array }
)
