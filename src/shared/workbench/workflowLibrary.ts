import { z } from 'zod'
import { studioBoardPlanSchema, studioKinds, studioOriginSchema } from './studioPlan'

const id = z.string().min(1)
const version = z.object({ id, revision: z.int().positive() }).strict()
const previous = version.extend({ updatedAt: z.int().optional() })
const port = z.object({
  id, label: z.string(), kind: z.enum(studioKinds), targets: z.array(id),
  inputTargets: z.array(id).optional(),
  positions: z.array(z.int().nonnegative()).optional(),
  source: studioOriginSchema.optional(),
}).strict()

/** A library definition never contains a run's delivery key, granted paths or document handles. */
export const workflowLibraryDraftSchema = z.object({
  summary: z.string().optional(), whenToUse: z.string().optional(), observation: z.string().optional(),
  input: z.string().optional(), output: z.string().optional(), forkedFrom: id.optional(),
  plan: studioBoardPlanSchema, inputs: z.array(port), outputs: z.array(id),
  aliases: z.array(z.string()), enabled: z.boolean(), favorite: z.boolean(), replaceBrief: z.boolean().optional(),
}).strict()
export type WorkflowLibraryInput = z.infer<typeof port>
export type WorkflowLibraryDraft = z.infer<typeof workflowLibraryDraftSchema>
export type WorkflowLibraryItem = WorkflowLibraryDraft & z.infer<typeof version> & { updatedAt: number; builtin?: true }
export type WorkflowLibraryVersion = z.infer<typeof previous>

export const workflowLibraryRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), includeBuiltins: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('save'), draft: workflowLibraryDraftSchema, previous: previous.optional() }).strict(),
  z.object({ action: z.literal('remove'), previous }).strict(),
])
export interface WorkflowLibraryAPI {
  list(workspaceId: string): Promise<WorkflowLibraryItem[]>
  save(workspaceId: string, draft: WorkflowLibraryDraft, previous?: WorkflowLibraryVersion): Promise<WorkflowLibraryItem>
  remove(workspaceId: string, previous: WorkflowLibraryVersion): Promise<void>
}
