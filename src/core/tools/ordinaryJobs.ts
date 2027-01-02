import { z } from 'zod'
import type { ToolResult } from '../../shared/workbench/tools'
import type { DelegationReadInput, HostJobRef, HostToolCoordinator } from './HostToolServices'
import { computeArtifactSource, delegationArtifactSource, hostArtifactSaveSchema, resolveJobArtifactSource } from './HostArtifactTools'
import { jobUsage } from './ordinaryTools'

const id = z.string().min(1)
const strings = z.array(id).optional()
const offset = z.number().int().nonnegative().optional()
const limit = z.number().int().positive().optional()
export const computeRunSchema = z.strictObject({
  language: z.enum(['python', 'javascript']).optional(), timeoutMs: z.int().positive().max(2147483647).optional(),
  code: id.optional(), script: id.optional(), dependencies: strings, project: id.optional(),
  projectSources: strings, sources: strings, inputArgs: z.boolean().optional(), outputNames: strings,
}).refine(input => !!input.code !== !!input.script, 'code 与 script 须任选一个。')
  .refine(input => input.language !== 'javascript' || !input.script && !input.dependencies?.length, 'JavaScript 使用 code，不加载 Python 脚本或依赖。')
export const localRunSchema = z.strictObject({
  command: id, args: z.array(z.string()).optional(), cwd: id.optional(), stdin: z.string().optional(),
  sources: strings, sourceVersion: z.enum(['current', 'disk']).optional(), outputs: strings,
  timeoutMs: z.number().int().positive().optional(),
})
export const jobCancelSchema = z.strictObject({ job: id, cancel: z.literal(true) })
export function parseJobCancellation(input: unknown) {
  if (!input || typeof input !== 'object' || !('job' in input || 'cancel' in input)) return
  const result = jobCancelSchema.safeParse(input)
  if (!result.success) throw new Error('作业参数不匹配，启动时请省略 job 和 cancel。' + jobUsage)
  return result.data
}
const jobs = z.strictObject({ source: z.literal('jobs'), query: z.string().optional(), offset, limit })
const jobRead = z.strictObject({ source: z.literal('jobs'), job: id, after: offset, limit,
  waitMs: z.number().int().min(0).max(30_000).optional(), detail: z.literal('diagnostic').optional() })
const artifactRead = z.strictObject({ source: z.literal('artifact'), sourceId: id, offset, limit, version: id.optional() })

export function jobRef(jobId: string): Omit<HostJobRef, 'runId'> {
  const kind = jobId.startsWith('image-') ? 'image' : jobId.startsWith('compute-') ? 'compute'
    : jobId.startsWith('delegate-') ? 'delegation' : undefined
  if (!kind) throw new Error('作业引用无效，请原样使用创建返回的 job')
  return { kind, jobId }
}

/** Only the owner reads and verifies the sealed bytes. Binary files retain their delivery reference. */
export function readJobArtifactPage(input: DelegationReadInput, result: {
  artifact: { name: string; digest: string; byteLength: number }
  bytes: Uint8Array; candidateComplete?: boolean; childRunId?: string
}, kind: 'delegation' | 'compute' = 'delegation'): ToolResult {
  const { artifact, bytes, candidateComplete, childRunId } = result
  if (input.version && input.version !== artifact.digest) throw new Error('作业成果版本已变化')
  const source = (kind === 'compute' ? computeArtifactSource : delegationArtifactSource)(input.job, artifact.name)
  const binary = { kind: 'read' as const, data: { status: 'binary', job: input.job, artifact, source } }
  let content: string
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return binary }
  if (content.includes('\0')) return binary
  const start = input.offset ?? 0, count = input.limit ?? 20_000
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 1)
    throw new Error('作业成果分页无效')
  if (start > content.length) throw new Error('作业成果读取位置超过末尾')
  const text = content.slice(start, start + Math.min(count, 20_000))
  return { kind: 'read', data: { status: 'read', job: input.job, name: artifact.name,
    version: artifact.digest, byteLength: artifact.byteLength, verifiedBytes: true, offset: start, text,
    ...(candidateComplete !== undefined ? { candidateComplete } : {}), ...(childRunId ? { childRunId } : {}),
    ...(start + text.length < content.length ? { nextOffset: start + text.length } : {}),
    source, trust: kind === 'delegation' ? 'delegated-candidate-untrusted' : 'compute-output-untrusted' } }
}

/** The durable services retain all run, continuation, permission and cancellation checks. */
export async function ordinaryJobCall(host: HostToolCoordinator, runId: string, operationId: string, requestDigest: string,
  { name, input }: { name: string; input: unknown }, signal?: AbortSignal): Promise<ToolResult> {
  if (name === 'file.save') return host.saveArtifact(runId, operationId, requestDigest, hostArtifactSaveSchema.parse(input))
  if (name === 'file.list') {
    const { query, offset = 0, limit = 100 } = jobs.parse(input)
    const visible = await host.listJobs(runId)
    const needle = query?.trim().toLowerCase()
    const refs = needle ? visible.filter(({ jobId }) => jobId.toLowerCase().includes(needle)) : visible
    const page = refs.slice(offset, offset + Math.min(limit, 100))
    const entries = page.map(({ kind, jobId, status, runId: owner }) => ({ kind, job: jobId, status, historical: owner !== runId }))
    const next = offset + page.length
    return { kind: 'read', data: { source: 'jobs', entries, ...(next < refs.length ? { nextOffset: next } : {}) } }
  }
  if (name === 'file.read') {
    if ((input as { source?: unknown } | null)?.source === 'artifact') {
      const { sourceId, offset, limit, version } = artifactRead.parse(input)
      const ref = resolveJobArtifactSource(sourceId)
      if (!ref) throw new Error('请使用作业返回的成果 source')
      const page = { job: ref.job, name: ref.name, offset, limit, version }
      if (ref.kind === 'delegation') return host.readDelegation(runId, page)
      return readJobArtifactPage(page, await host.readComputeArtifact(runId, ref.job, ref.name), 'compute')
    }
    const { job, after, limit, waitMs, detail } = jobRead.parse(input)
    const ref = jobRef(job)
    if (after !== undefined) return host.jobLogs(runId, { ...ref, after, limit })
    if (waitMs !== undefined) return host.jobWait(runId, { ...ref, milliseconds: waitMs }, signal)
    return host.jobStatus(runId, { ...ref, detail })
  }
  if (name !== 'compute.run' && name !== 'local.run') throw new Error('不支持的作业操作')
  const cancellation = parseJobCancellation(input)
  if (cancellation) {
    const ref = jobRef(cancellation.job)
    if (ref.kind !== (name === 'compute.run' ? 'compute' : 'delegation')) throw new Error('作业与执行环境不匹配')
    if (name === 'local.run') {
      const current = await host.jobStatus(runId, ref)
      if (current.kind !== 'read') return current
      if ((current.data as { snapshot?: { executionKind?: string } }).snapshot?.executionKind !== 'local')
        throw new Error('此作业不属于本机命令')
    }
    return host.jobCancel(runId, ref)
  }
  return name === 'compute.run'
    ? host.runCompute(runId, operationId, { language: 'python', ...computeRunSchema.parse(input) })
    : host.runLocalTool(runId, operationId, localRunSchema.parse(input))
}
