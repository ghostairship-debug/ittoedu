import { z } from 'zod'
import type { ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { WorkflowDefinition } from '../../shared/workbench/workflow'
import { taskCapabilitySelectionSchema } from '../../shared/workbench/taskCapabilities'

const reservedKeys = new Set(['__proto__', 'constructor', 'prototype'])
const nonempty = z.string().refine(value => value.trim().length > 0, 'Expected nonempty text')
const nodeId = nonempty.refine(value => !reservedKeys.has(value), 'Reserved workflow node id')
const pathSegment = z.string().refine(value => !reservedKeys.has(value), 'Reserved output path segment')
const jsonValue = z.json()
const condition = z.object({
  node: nodeId,
  path: z.array(pathSegment).optional(),
  equals: jsonValue,
}).strict()
const nodeFields = { id: nodeId, needs: z.array(nodeId).optional(), when: condition.optional() }
const callSchema = z.object({ name: nonempty, input: jsonValue }).strict()
const workerFields = { task: nonempty, shared: nonempty.optional(),
  inputs: jsonValue.optional().describe('本子任务的局部 JSON 上下文；路径字符串不会隐式复制文件。实际文件材料使用 delegation.sources，已封存依赖成果由宿主核验后传递。'),
  delegation: jsonValue.optional().describe('沿用 delegate.agent 的 delivery/outputs/target/sources/sourceVersion/model；outputs 和 sources 均放在此对象中，不是 worker 顶层字段。task 须说明文件内容格式；省略 delegation 时交付文字。无需 goal、作业编号或等待参数。'),
  ...taskCapabilitySelectionSchema.shape }

/** Structural input contract only. The execution owner validates graph dependencies,
 * pending-node revision rules and output references before changing its checkpoint. */
export const workflowDefinitionSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  name: nonempty,
  nodes: z.array(z.discriminatedUnion('kind', [
    z.object({ ...nodeFields, kind: z.literal('agent'), task: nonempty }).strict(),
    z.object({ ...nodeFields, kind: z.literal('worker'), ...workerFields }).strict(),
    z.object({ ...nodeFields, kind: z.literal('tool'), call: z.object({
      name: nonempty,
      input: jsonValue.describe('正式工具的 JSON 参数；依赖阶段输出用 {$ref:{node:"阶段id",path:["字段"]}}，软件解析并传递。'),
    }).strict() }).strict(),
  ])).min(1),
}).strict()

export const workflowPresetIds = ['create', 'change', 'research'] as const
export type WorkflowPresetId = typeof workflowPresetIds[number]

/** Short starting points, not an additional authority over the user's task. */
export const workflowPresets: Readonly<Record<WorkflowPresetId, WorkflowDefinition>> = {
  create: {
    schemaVersion: 1, name: '创作', nodes: [
      { id: 'design', kind: 'agent', task: '用简短判断说明整体内容、使用方式和主要动作到结果的关系。可自主选择开放使用、设计推进或沿用已有体验；无需强制导航或长篇策划文件。只明确本次制作真正需要的约定，随后推进。' },
      { id: 'make', kind: 'agent', needs: ['design'], task: '承接上一阶段约定完成内容与实现。主任务维护整体、共享状态和必要衔接；只有边界明确且有收益的独立工作才委派。复用当前工具与已有成果，允许根据实际发现修订尚未执行的阶段。' },
      { id: 'check', kind: 'agent', needs: ['design', 'make'], task: '对照设计阶段约定和实际制作成果，从作品实际入口走通一条代表性的完整使用过程，核对主要动作、结果与必要衔接，修复关键遗漏；开放使用就验证其代表性操作，无需补固定导航。可用首版达到要求后及时交给用户接手；保存、导出及精修按用户要求执行，不追加无关检查。' },
    ],
  },
  change: {
    schemaVersion: 1, name: '修改', nodes: [
      { id: 'understand', kind: 'agent', task: '读取足以定位修改的现状，确认本次目标、影响范围和需保留的人工内容。已有上下文足够就直接使用，不重复盘点；仅在影响结果的条件确实缺失时澄清。' },
      { id: 'change', kind: 'agent', needs: ['understand'], task: '沿现有工具和正式编辑边界完成受控修改，保留无关内容与用户操作能力。根据实际回执处理冲突或失败；边界清楚且有收益的工作可并行，不重放结果未知的操作。' },
      { id: 'check', kind: 'agent', needs: ['understand', 'change'], task: '对照最初确认的目标、保留边界与实际修改结果，做足以发现此次修改错误的检查。达到用户要求即可交付，保存按用户要求和既有行为执行；不把普通短修改扩展成全作品检查或额外精修。' },
    ],
  },
  research: {
    schemaVersion: 1, name: '研究与处理', nodes: [
      { id: 'frame', kind: 'agent', task: '明确用户要解决的问题、已有资料及会影响结论的关键未知。优先复用有效证据，按需补充资料；不为完整目录或形式化计划延迟实质工作。' },
      { id: 'analyze', kind: 'agent', needs: ['frame'], task: '围绕关键问题分析证据并完成所需文件或数据处理。独立检索、分析或处理可以按收益委派；主任务保留结论与整合责任，软件承担已声明的计算和机械操作。' },
      { id: 'check', kind: 'agent', needs: ['frame', 'analyze'], task: '对照原问题、关键未知与分析成果，交叉核对影响核心结论的依据及处理结果，区分事实、推断和未解决的不确定性。按用户需要交付答案或文件；证据足以支持当前结果时结束，不追求无边界复核。' },
    ],
  },
}

const presetStart = z.object({ action: z.literal('start'), preset: z.enum(workflowPresetIds) }).strict()
const customStart = z.object({ action: z.literal('start'), definition: workflowDefinitionSchema }).strict()
/** A reusable branch recipe. The host supplies identities, dependency edges,
 * job waiting and handoff; callers describe only independent work and checks. */
const parallelStart = z.object({ action: z.literal('start'), preset: z.literal('parallel'), name: nonempty.optional(),
  tasks: z.array(z.object({ id: nodeId, ...workerFields, check: callSchema.optional() }).strict()).min(1),
  finish: z.object(workerFields).strict().optional(),
}).strict()
export const workflowInputSchema = z.union([
  parallelStart,
  presetStart,
  customStart,
  z.object({ action: z.literal('status') }).strict(),
  z.object({
    action: z.literal('revise'),
    definition: workflowDefinitionSchema,
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    reason: nonempty,
  }).strict(),
  z.object({
    action: z.literal('complete'),
    output: jsonValue.optional(),
    outcome: z.enum(['succeeded', 'failed', 'skipped']).default('succeeded'),
    reason: nonempty.optional(),
  }).strict(),
  z.object({ action: z.literal('pause'), reason: nonempty }).strict(),
  z.object({ action: z.literal('retry'), node: nodeId, reason: nonempty }).strict(),
  z.object({ action: z.literal('resume') }).strict(),
])
export type WorkflowInput = z.infer<typeof workflowInputSchema>

export const workflowTool: ModelToolDefinition = {
  name: 'workflow',
  description: '复杂任务可交给软件编排，简单任务默认直接完成。并行短写法：action=start,preset=parallel,tasks=[{id,task,shared?,inputs?,capabilityProfile?,skills?,delegation?,check?}]；每项独立子助手只收到该项目标和必要材料，check是该项完成后立即执行的正式工具call，可选finish是汇合后的独立任务。软件负责派发、等待原job、收集成果，不必另写job.wait。自适应图用definition:{schemaVersion:2,name,nodes}：worker为独立子助手，tool为机械工具；needs依赖、when条件，输入用{$ref:{node,path}}引用真实结果。task必须完整说明本项目标，shared补必要共同约定；不要复制完整父历史。profile只控制能力披露，不增加权限，更多工具仍可按需加载。status查看revision和回执；revise带revision/definition/reason修改尚未开始的部分；pause/resume控制流程。未知副作用不重放，失败保留原身份；retry仅适用于已确认失败的纯读。结果与保存、作品合格分别判断。schemaVersion1和旧create/change/research预设仅兼容原单助手阶段语义，正常回复默认完成该阶段；新隔离编排使用版本2或parallel。',
  // Function providers expect an object root even when action variants use anyOf.
  inputSchema: { ...z.toJSONSchema(workflowInputSchema), type: 'object' } as unknown as ModelToolDefinition['inputSchema'],
}

/** Return an isolated structural definition; graph semantics remain with the
 * existing execution owner. Other actions do not introduce a new definition. */
export function resolveWorkflowDefinition(raw: unknown): WorkflowDefinition | undefined {
  const input = workflowInputSchema.parse(raw)
  if (input.action === 'start' && 'preset' in input && input.preset === 'parallel') {
    const nodes: WorkflowDefinition['nodes'] = input.tasks.flatMap(({ check, ...worker }) => [
      { ...worker, kind: 'worker' as const },
      ...(check ? [{ id: `${worker.id}:check`, kind: 'tool' as const, needs: [worker.id], call: check }] : []),
    ])
    if (input.finish) nodes.push({ ...input.finish, id: 'integrate', kind: 'worker',
      inputs: { results: Object.fromEntries(input.tasks.map(task => [task.id, { $ref: { node: task.id } }])),
        ...(input.finish.inputs === undefined ? {} : { provided: input.finish.inputs }) },
      needs: input.tasks.map(task => task.check ? `${task.id}:check` : task.id) })
    return { schemaVersion: 2, name: input.name ?? '并行任务', nodes }
  }
  if (input.action === 'start' && 'preset' in input) return structuredClone(workflowPresets[input.preset])
  if (input.action === 'start' || input.action === 'revise') return structuredClone(input.definition)
  return undefined
}
