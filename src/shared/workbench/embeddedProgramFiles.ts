import { z } from 'zod'
import { componentInstanceSchema } from '../contracts/component-platform/schema'
import { documentRelativePathSchema } from '../document/resources'
import type { WorkspaceProgramSource } from './workspaceLinks'

/** Source files belong to a single instance. The compiler can only see the
 * bytes in this snapshot, including when a file references ../ siblings. */
export const embeddedProgramFilesSchema = z.strictObject({
  instance: componentInstanceSchema,
  assetVersions: z.record(z.string(), z.string()),
  priorFiles: z.record(z.string(), z.custom<Uint8Array>(value => value instanceof Uint8Array)),
  changes: z.record(documentRelativePathSchema, z.string()),
})
export type EmbeddedProgramRequest = z.infer<typeof embeddedProgramFilesSchema>
/** Keep importer diagnostics machine-readable through the same assembly used by the editor. */
export type EmbeddedProgramRunner = (input: EmbeddedProgramRequest) => Promise<WorkspaceProgramSource & {
  diagnostics?: { level: 'info' | 'warning' | 'error'; code: string; message: string; reference?: string }[]
}>
