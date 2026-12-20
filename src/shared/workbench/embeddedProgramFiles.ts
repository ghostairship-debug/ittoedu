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
  // Only an explicit removal has a null value. Omission leaves the file alone.
  changes: z.record(documentRelativePathSchema, z.string().nullable()),
})
export type EmbeddedProgramRequest = z.infer<typeof embeddedProgramFilesSchema>
export const embeddedProgramInputSchema = z.union([embeddedProgramFilesSchema, z.strictObject({
  documentId: z.string().min(1), instance: componentInstanceSchema,
})])
export type EmbeddedProgramInput = z.infer<typeof embeddedProgramInputSchema>
/** Keep importer diagnostics machine-readable through the same assembly used by the editor. */
export type EmbeddedProgramRunner = (input: EmbeddedProgramRequest) => Promise<WorkspaceProgramSource & {
  diagnostics?: { level: 'info' | 'warning' | 'error'; code: string; message: string; reference?: string }[]
}>

// A new ../ dependency can add an ancestor directory to an embedded folder.
// Resolve member names from the HTML entry, independently of that folder.
export function programRelativePath(entry: string, file: string) {
  if (entry === file) return ''
  const base = entry.split('/').slice(0, -1), parts = file.split('/')
  let i = 0
  while (i < base.length && base[i] === parts[i]) i++
  return '../'.repeat(base.length - i) + parts.slice(i).join('/')
}
