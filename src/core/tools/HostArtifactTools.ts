import { z } from 'zod'
import { parseGeneratedImageReference } from '../../shared/workbench/images'

const id = z.string().min(1)
const destination = z.string().min(1).max(32767)
/** Source identities are owner receipts; the user supplies only the destination. */
export const hostArtifactSaveSchema = z.object({ source: id, destination: destination.optional() }).strict()
export type HostArtifactSaveInput = z.infer<typeof hostArtifactSaveSchema>
type ToolArtifactSource = ({ kind: 'image'; job: string; resourceId: string }
  | { kind: 'image-resource'; resource: string }
  | { kind: 'media-resource'; resource: string }
  | { kind: 'compute' | 'delegation'; job: string; name: string }) & { destination: string }
/** Only the host can supply the assembly for an admitted workflow call. */
export const workflowArtifactSource = (callId: string) => 'workflow:' + callId
export type HostArtifactResolvedSource = ToolArtifactSource | { kind: 'workflow'; sourceId: string; destination: string }
/** Delivery retains the owner's source identity; temporary image handles are not job references. */
export function artifactDeliverySource(source: HostArtifactResolvedSource): { sourceKind: 'image' | 'media' | 'compute' | 'delegation' | 'workflow'; sourceId: string } {
  if (source.kind === 'workflow') return { sourceKind: source.kind, sourceId: source.sourceId }
  if (source.kind === 'image-resource') return { sourceKind: 'image', sourceId: source.resource }
  if (source.kind === 'media-resource') return { sourceKind: 'media', sourceId: source.resource }
  return { sourceKind: source.kind, sourceId: source.kind === 'image'
    ? `${source.job}@${source.resourceId}` : `${source.job}@${source.name}` }
}
/** Encoding belongs to the result owner; callers copy a returned source unchanged. */
export const computeArtifactSource = (job: string, name: string): string => `${job}@${encodeURIComponent(name)}`
export const delegationArtifactSource = (job: string, name: string): string => `${job}@${encodeURIComponent(name)}`
export function resolveJobArtifactSource(source: string): { kind: 'compute' | 'delegation'; job: string; name: string } | null {
  const match = /^((compute|delegate)-[^@\s]+)@(.+)$/.exec(source)
  return match ? { kind: match[2] === 'compute' ? 'compute' : 'delegation', job: match[1]!, name: decodeURIComponent(match[3]!) } : null
}
export function resolveArtifactSource(input: Required<HostArtifactSaveInput>): ToolArtifactSource {
  if (input.source.startsWith('media:')) return { kind: 'media-resource', resource: input.source, destination: input.destination }
  const image = parseGeneratedImageReference(input.source)
  if (image) return { kind: 'image', job: image.jobId, resourceId: image.resourceId, destination: input.destination }
  const job = resolveJobArtifactSource(input.source)
  if (job) return { ...job, destination: input.destination }
  if (/^workspace-image:[a-f0-9]{64}:image_[a-f0-9]{64}$/.test(input.source))
    return { kind: 'image-resource', resource: input.source, destination: input.destination }
  // Gateway-issued image resources are checked against the current run/document/epoch by their reader.
  if (/^r[^@\s]+$/.test(input.source)) return { kind: 'image-resource', resource: input.source, destination: input.destination }
  throw new Error('成果来源无效；请使用创建、状态或等待返回的 source')
}
