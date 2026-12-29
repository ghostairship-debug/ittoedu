import { z } from 'zod'
import type { DocumentSnapshot } from './document'

const id = z.string().min(1)
const sourcePath = z.string().min(1)
const version = z.enum(['current', 'saved'])
const sessionCommand = z.strictObject({ action: z.enum(['unlink', 'refresh', 'pause', 'resume', 'retarget', 'recover', 'baseline']), sessionId: id })
const decision = z.strictObject({ id, choice: z.enum(['local', 'returned', 'merged', 'copy', 'defer']), path: sourcePath.optional() })
export const glxExternalCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inspect') }),
  z.strictObject({ action: z.literal('pin'), sessionId: id, versionId: id.optional() }),
  z.strictObject({ action: z.literal('unpin'), sessionId: id, reviewId: id }),
  z.strictObject({ action: z.literal('checkout'), sourcePath: sourcePath.optional(), version: version.optional(),
    dependencies: z.boolean().optional(), additionalFiles: z.array(sourcePath).optional() }),
  z.strictObject({ action: z.literal('review'), sourcePath: sourcePath.optional(), sessionId: id.optional(), directory: z.boolean().optional() }),
  z.strictObject({ action: z.literal('link'), sourcePath, version: version.optional(),
    upstream: z.strictObject({ documentId: id, epoch: id, sourcePath }).optional() }),
  z.strictObject({ action: z.literal('apply'), reviewId: id, decisions: z.array(decision) }),
  sessionCommand,
])

export type GlxExternalCommand = z.output<typeof glxExternalCommandSchema>
export type GlxExternalDecision = z.output<typeof decision>
export type GlxExternalSession = {
  sessionId: string; sourcePath?: string; bundleEntry?: string; origin: string; version: 'current' | 'saved'
  versions?: { id: string; at: number }[]
  revision?: number; linked: boolean; paused: boolean; pending: number; message?: string; hasBaseline?: boolean; material?: boolean
}
export type GlxExternalItem = {
  id: string; path: string; previousPath?: string; field?: string; binary?: boolean
  kind: 'added' | 'deleted' | 'renamed' | 'changed' | 'conflict' | 'missing'
  base?: string; local?: string; returned?: string; merged?: string
  reason?: string; choices: GlxExternalDecision['choice'][]; suggested: GlxExternalDecision['choice']
}
export type GlxExternalReview = {
  reviewId: string; sessionId: string; revision: number; items: GlxExternalItem[]
  dependencies: string[]; pin?: boolean; versionId?: string
}
export type GlxExternalResult = {
  snapshot?: DocumentSnapshot; sessions: GlxExternalSession[]; review?: GlxExternalReview
  path?: string; message?: string; cancelled?: boolean
  upstreams?: { documentId: string; epoch: string; sourcePath: string; title: string; dirty: boolean }[]
}
