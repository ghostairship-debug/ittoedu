import { resolveJobArtifactSource } from '../../../core/tools/HostArtifactTools'
import { creationCandidateValue } from './creationWorkflow'

type ObjectValue = Record<string, unknown>
interface Artifact { name: string; source: string }
interface Artifacts { files: Artifact[]; entries?: string[] }

export class WorkflowArtifactError extends Error {
  constructor(readonly code: 'artifact-missing' | 'artifact-ambiguous' | 'artifact-not-ready' | 'artifact-incomplete' | 'artifact-protocol', message: string) {
    super(message); this.name = 'WorkflowArtifactError'
  }
}
const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : undefined
const protocol = (message: string): never => { throw new WorkflowArtifactError('artifact-protocol', message) }

function assertReady(value: ObjectValue, read = false): void {
  if (value.stopped === true || value.terminal === false || value.status !== (read ? 'read' : 'ready'))
    throw new WorkflowArtifactError('artifact-not-ready', '工作流成果尚未封存完成或已停止，未交接来源')
  if (value.candidateComplete === false)
    throw new WorkflowArtifactError('artifact-incomplete', '工作流依赖只交付部分成果，未把作业 ready 当作目标完成')
}
function jobIdentity(value: ObjectValue): string | undefined {
  const job = value.job, jobId = value.jobId
  if (job !== undefined && (typeof job !== 'string' || !job) || jobId !== undefined && (typeof jobId !== 'string' || !jobId)
    || job !== undefined && jobId !== undefined && job !== jobId) return protocol('工作流成果的原作业身份不一致')
  return (job ?? jobId) as string | undefined
}
function artifact(value: unknown, job?: string): Artifact {
  const item = object(value)
  if (!item || typeof item.name !== 'string' || !item.name || typeof item.source !== 'string' || !item.source)
    return protocol('工作流成果缺少封存名称或宿主来源，未猜测文件路径')
  let source: ReturnType<typeof resolveJobArtifactSource>
  try { source = resolveJobArtifactSource(item.source) }
  catch { return protocol('工作流成果来源编码无效') }
  if (!source || source.name !== item.name || job !== undefined && source.job !== job)
    return protocol('工作流成果来源与原作业或文件名称不一致')
  return { name: item.name, source: item.source }
}

/** Read only the existing job/byte-read contracts; arbitrary nested content is never a source authority. */
function artifacts(value: unknown): Artifacts | undefined {
  const result = object(value), data = result?.kind === 'read' ? object(result.data) : undefined
  if (!data) return undefined
  const creation = object(data.candidate)
  if (creation?.schemaVersion === 1 && typeof creation.id === 'string' && creation.id.startsWith('candidate:')) {
    // Creation's host receipt points at an already sealed immutable Job group.
    // The next unit freezes those original bytes through the same input owner;
    // it does not reread current parent pages or rely on text in a handoff note.
    const candidate = creationCandidateValue(data.candidate)
    return { files: candidate.files.map(value => artifact(value)) }
  }
  const snapshot = object(data.snapshot), owner = snapshot ?? data
  if (Object.hasOwn(owner, 'artifacts')) {
    assertReady(owner)
    if (snapshot) assertReady(data)
    if (!Array.isArray(owner.artifacts)) return protocol('工作流成果封存清单格式无效')
    const ownerJob = jobIdentity(owner), outerJob = snapshot ? jobIdentity(data) : undefined
    if (ownerJob && outerJob && ownerJob !== outerJob) return protocol('工作流成果快照不属于原作业')
    const files = owner.artifacts.map(value => artifact(value, ownerJob ?? outerJob))
    if (new Set(files.map(file => file.name)).size !== files.length || new Set(files.map(file => file.source)).size !== files.length)
      throw new WorkflowArtifactError('artifact-ambiguous', '工作流成果封存清单含重复名称或来源，未按位置猜测')
    if (owner.outputNames === undefined) return { files }
    if (!Array.isArray(owner.outputNames) || owner.outputNames.some(name => typeof name !== 'string' || !name))
      return protocol('工作流声明成果名称格式无效')
    const entries = owner.outputNames as string[]
    if (new Set(entries).size !== entries.length)
      throw new WorkflowArtifactError('artifact-ambiguous', '工作流声明成果名称重复')
    if (entries.some(name => !files.some(file => file.name === name)))
      throw new WorkflowArtifactError('artifact-missing', '工作流声明成果不在原封存清单中，未交接不完整文件组')
    return { files, entries }
  }
  // delegate.read has already checked ready, owner lineage and the sealed bytes.
  // Its source selects the same complete group when taskSourcePreparation consumes it.
  if (typeof data.source === 'string' && /^(?:compute|delegate)-/.test(data.source)) {
    assertReady(data, true)
    if (data.verifiedBytes !== true) return protocol('工作流来源缺少原成果的字节核验回执')
    const selected = artifact(data, jobIdentity(data))
    return { files: [selected], entries: [selected.name] }
  }
  return undefined
}

/** Select an exact declared name, or the sole entry; never require a model-written result JSON path. */
export function workflowArtifactSource(value: unknown, name?: string): string {
  if (name !== undefined && (typeof name !== 'string' || !name))
    throw new WorkflowArtifactError('artifact-missing', '工作流成果选择需要明确的文件名称')
  const captured = artifacts(value)
  const selected = captured?.files.filter(file => name === undefined
    ? captured.entries === undefined || captured.entries.includes(file.name) : file.name === name) ?? []
  if (!selected.length) throw new WorkflowArtifactError('artifact-missing', name
    ? `工作流未封存声明成果“${name}”` : '工作流没有可唯一选择的封存成果')
  if (selected.length !== 1) throw new WorkflowArtifactError('artifact-ambiguous', '工作流有多个封存成果入口，请明确文件名称')
  return selected[0]!.source
}

/** Preserve every sealed sibling; the existing input owner freezes and verifies the complete file group. */
export function workflowDependencySources(value: unknown): string[] {
  return artifacts(value)?.files.map(file => file.source) ?? []
}
