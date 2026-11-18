import { z } from 'zod'
import { documentDigest } from '../documents/documentDigest'
import { taskCapabilitySelectionSchema } from '../../shared/workbench/taskCapabilities'
import type { WorkflowDefinition, WorkflowNode, WorkflowProductContract } from '../../shared/workbench/workflow'
import type { AcpWorkerExecutor } from '../../shared/workbench/acp'

const text = z.string().trim().min(1)
export const workflowWorkerExecutorSchema = z.object({
  kind: z.literal('acp'), agentId: z.enum(['codex', 'claude', 'opencode']),
  modelId: text.optional(), effort: text.optional(), configuration: z.record(text, z.union([z.string(), z.boolean()])).optional(),
}).strict() satisfies z.ZodType<AcpWorkerExecutor>
const relativePath = text.refine(value => !/^(?:[a-z]:|[\\/])/i.test(value)
  && !value.replace(/\\/g, '/').split('/').some(part => !part || part === '.' || part === '..')
  && !value.includes(':') && !value.includes('\0'), 'Use an explicit relative output file without traversal')
export const workflowProductSchema = z.object({
  file: relativePath,
  format: z.enum(['json', 'text']).optional(),
  requiredKeys: z.array(text).optional(),
}).strict().refine(value => !value.requiredKeys?.length || value.format === 'json',
  { path: ['requiredKeys'], message: 'requiredKeys requires an explicit JSON product format' })
export const workflowPlanSchema = z.object({
  name: text.optional(),
  shared: text.optional().describe('Only the shared business/design agreements needed by these tasks.'),
  materials: z.array(text).optional().describe('Explicit authorized files/material references shared by these tasks; software freezes their actual bytes and versions.'),
  tasks: z.array(z.object({
    name: text.describe('Business task name, used by after; node/operation identities are generated.'),
    task: text,
    after: z.array(text).optional().describe('Names of business tasks whose validated outputs this task needs.'),
    materials: z.array(text).optional().describe('Override shared materials for this task; [] passes none. Dependency results are automatic.'),
    output: z.object({
      path: relativePath.describe('The relative file to deliver to the parent workspace. Software supplies candidate identity and saves the sealed original bytes.'),
      format: z.enum(['json', 'text']).optional(),
      requiredKeys: z.array(text).optional().describe('Optional top-level JSON keys; business correctness still needs its own evidence.'),
    }).strict().optional(),
    check: z.object({ name: text, input: z.json() }).strict().optional()
      .describe('Optional existing deterministic tool call after delivery; reusable procedures should supply this.'),
    ...taskCapabilitySelectionSchema.shape,
    executor: workflowWorkerExecutorSchema.optional().describe('Explicit configured ACP executor; omit to use the native child runner. No automatic provider fallback.'),
  }).strict()).min(1),
}).strict()
export type WorkflowPlan = z.infer<typeof workflowPlanSchema>
export class WorkflowIntentError extends Error {
  readonly code = 'workflow-protocol'
}
export function workflowTaskIdentity(name: string): string { return 'task:' + documentDigest(name) }

/** Compile once into the existing graph. This owns no execution state or permissions. */
export function compileWorkflowPlan(raw: WorkflowPlan, previous?: WorkflowDefinition): WorkflowDefinition {
  const plan = workflowPlanSchema.parse(raw)
  const tasks = new Map(plan.tasks.map(task => [task.name, task]))
  const priorTasks = new Map((previous?.nodes ?? []).filter(node => node.kind === 'worker' && node.label
    && node.id === workflowTaskIdentity(node.label)).map(node => [node.label!, node]))
  if (tasks.size !== plan.tasks.length) throw new WorkflowIntentError('Task names must be unique')
  const outputs = plan.tasks.flatMap(task => task.output ? [task.output.path.replace(/\\/g, '/').toLowerCase()] : [])
  if (new Set(outputs).size !== outputs.length) throw new WorkflowIntentError('Independent tasks cannot deliver to the same output path')
  const finalId = (name: string) => {
    const task = tasks.get(name), id = workflowTaskIdentity(name)
    if (task) return id + (task.check ? ':check' : task.output ? ':save' : '')
    return previous!.nodes.some(node => node.id === id + ':check') ? id + ':check'
      : previous!.nodes.some(node => node.id === id + ':save') ? id + ':save' : id
  }
  const visiting = new Set<string>(), visited = new Set<string>()
  function visit(name: string): void {
    if (visited.has(name)) return
    if (visiting.has(name)) throw new WorkflowIntentError('Task dependencies contain a cycle')
    const task = tasks.get(name)
    if (!task) {
      if (priorTasks.has(name)) return
      throw new WorkflowIntentError('Unknown dependency task: ' + name)
    }
    visiting.add(name)
    for (const prior of task.after ?? []) visit(prior)
    visiting.delete(name); visited.add(name)
  }
  for (const task of plan.tasks) visit(task.name)
  const nodes: WorkflowNode[] = []
  for (const task of plan.tasks) {
    const id = workflowTaskIdentity(task.name)
    const needs = [...new Set((task.after ?? []).flatMap(name => [workflowTaskIdentity(name), finalId(name)]))]
    const materials = [...new Set(task.materials ?? plan.materials ?? [])]
    const output = task.output
    const file = output?.path.replace(/\\/g, '/')
    const format = output?.format ?? (file?.toLowerCase().endsWith('.json') ? 'json' : undefined)
    if (output?.requiredKeys?.length && format !== 'json') throw new WorkflowIntentError('requiredKeys requires a JSON output')
    const product: WorkflowProductContract | undefined = file ? { file, ...(format ? { format } : {}),
      ...(output?.requiredKeys ? { requiredKeys: output.requiredKeys } : {}) } : undefined
    const contract = product ? '\n交付文件：' + product.file + (format === 'json' ? '。写入完整有效 JSON，不含 Markdown 围栏。' : '。')
      + (product.requiredKeys?.length ? 'JSON 顶层必须是对象并含字段：' + product.requiredKeys.join('、') + '。' : '')
      + '宿主已预备声明路径的父目录。写好候选文件后结束本项，宿主封存、验证并保存到父工作区。' : ''
    nodes.push({ id, label: task.name, kind: 'worker', task: task.task + contract,
      ...(needs.length ? { needs } : {}), ...(plan.shared ? { shared: plan.shared } : {}),
      ...(task.capabilityProfile ? { capabilityProfile: task.capabilityProfile } : {}),
      ...(task.skills ? { skills: task.skills } : {}),
      ...(task.executor ? { executor: task.executor } : {}),
      delegation: { ...(product ? { delivery: 'files', outputs: [product.file] } : { delivery: 'text' }), sources: materials },
      ...(product ? { product } : {}),
    })
    if (product) nodes.push({ id: id + ':save', label: task.name + ' · 保存', kind: 'tool', needs: [id],
      call: { name: 'artifact.save', input: { source: { $artifact: { node: id, name: product.file } }, destination: product.file } } })
    if (task.check) nodes.push({ id: id + ':check', label: task.name + ' · 检查', kind: 'tool',
      needs: [product ? id + ':save' : id], call: task.check })
  }
  return { schemaVersion: 2, name: plan.name ?? '任务编排', nodes }
}

/** Contract checks concern bytes/shape, not whether the creative/business result is correct. */
export function validateWorkflowProduct(contract: WorkflowProductContract, content: string): void {
  contract = workflowProductSchema.parse(contract)
  if (contract.format !== 'json') return
  let value: unknown
  try { value = JSON.parse(content) }
  catch { throw Object.assign(new Error('成果 ' + contract.file + ' 不是有效 JSON；原候选保留，未保存或交给下游。'), { code: 'workflow-product-contract' }) }
  if (contract.requiredKeys?.length && (value === null || typeof value !== 'object' || Array.isArray(value)
    || contract.requiredKeys.some(key => !Object.prototype.hasOwnProperty.call(value, key)))) {
    throw Object.assign(new Error('成果 ' + contract.file + ' 不符合声明的 JSON 顶层字段：' + contract.requiredKeys.join('、')
      + '；原候选保留，需语义修订。'), { code: 'workflow-product-contract' })
  }
}

export function workflowProductFormat(product: WorkflowProductContract): WorkflowProductContract['format'] {
  if (product.format) return product.format
  if (/\.json$/i.test(product.file)) return 'json'
  if (/\.(md|markdown|txt)$/i.test(product.file)) return 'text'
  return undefined
}

/** A plan's named publication receives the same declared product. Other
 * graphs may still consume a worker directly and validate it before handoff. */
export function plannedWorkflowProduct(definition: WorkflowDefinition, node: WorkflowNode): WorkflowProductContract | undefined {
  if (node.kind !== 'tool' || node.call.name !== 'artifact.save' || node.when || node.needs?.length !== 1) return undefined
  const producer = definition.nodes.find(value => value.id === node.needs![0])
  if (producer?.kind !== 'worker' || !producer.product || node.id !== `${producer.id}:save`) return undefined
  const input = node.call.input as { source?: { $artifact?: { node?: string; name?: string } }; destination?: string } | null
  if (input?.source?.$artifact?.node !== producer.id || input.source.$artifact.name !== producer.product.file
    || typeof input.destination !== 'string' || input.destination.replace(/\\/g, '/') !== producer.product.file
    || Object.keys(input).length !== 2 || Object.keys(input.source).length !== 1 || Object.keys(input.source.$artifact).length !== 2) return undefined
  return producer.product
}

export function workflowProductValidatedOnSave(definition: WorkflowDefinition, producer: WorkflowNode): boolean {
  const publication = definition.nodes.find(value => value.id === `${producer.id}:save`)
  if (!publication || !plannedWorkflowProduct(definition, publication)) return false
  const nodes = new Map(definition.nodes.map(node => [node.id, node]))
  const reached = new Map<string, boolean>([[publication.id, true], [producer.id, false]])
  const reachesSave = (id: string): boolean => {
    const known = reached.get(id)
    if (known !== undefined) return known
    const result = nodes.get(id)?.needs?.some(reachesSave) ?? false
    reached.set(id, result)
    return result
  }
  return definition.nodes.every(node => !node.needs?.includes(producer.id) || reachesSave(node.id))
}
