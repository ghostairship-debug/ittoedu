import { z } from 'zod'
import type { ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { WorkflowDefinition } from '../../shared/workbench/workflow'
import { taskCapabilitySelectionSchema } from '../../shared/workbench/taskCapabilities'
import { compileInlineProgram, compileWorkflowPlan, existingDeliverySchema, inlineProgramSchema, workflowPlanSchema, workflowProductSchema, workflowWorkerExecutorSchema } from './WorkflowIntent'
import { creationWorkflowSchema } from './CreationWorkflowInput'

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
const nodeFields = { id: nodeId, label: nonempty.optional(), needs: z.array(nodeId).optional(), when: condition.optional() }
const callSchema = z.object({ name: nonempty, input: jsonValue }).strict()
const workerFields = { task: nonempty, shared: nonempty.optional(),
  executor: workflowWorkerExecutorSchema.optional(),
  product: workflowProductSchema.optional(),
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
      { id: 'design', kind: 'agent', task: '完整新作先形成或复用供用户审阅的策划MD，说明内容主线、关键正文、视觉与体验取舍；默认确认后再给出简短技术计划并制作，已有自动授权只免等待。已有确认且适用的策划直接沿用，简单局部编辑不重走整作流程。不强制导航、长篇文件或逐页审批。' },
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
const planStart = z.object({ action: z.literal('start'), plan: workflowPlanSchema }).strict()
export const inlineProgramDescription = '新建 GLX 并保存，提交 HTML、逐页 HTML 或工作空间网页入口。可同时导出离线网页，仅需交付时设 finish 为 true。'
export const inlineProgramStart = z.object({ action: z.literal('start'), program: inlineProgramSchema }).strict()
export const existingDeliveryStart = z.object({ action: z.literal('start'), delivery: existingDeliverySchema }).strict()
export const existingDeliveryTool: ModelToolDefinition = {
  name: 'workflow', description: '仅按明确要求在修改后一次交付当前 GLX 的另存工程或离线网页，可两者同时选。软件自动避让重名并按实际回执答复，纯修改无需交付。',
  inputSchema: z.toJSONSchema(existingDeliveryStart) as ModelToolDefinition['inputSchema'],
}
const creationStart = creationWorkflowSchema.safeExtend({ action: z.literal('start'), preset: z.literal('creation') }).strict()
const planRevise = z.object({ action: z.literal('revise'), plan: workflowPlanSchema,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), reason: nonempty }).strict()
export const workflowRepairInputSchema = z.object({ action: z.literal('revise'),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), reason: nonempty,
  repairs: z.array(z.union([
    z.object({ task: nonempty, check: callSchema }).strict(),
    z.object({ node: nodeId, call: callSchema }).strict(),
  ])).min(1),
}).strict()
export type WorkflowRepairInput = z.infer<typeof workflowRepairInputSchema>
const describeGraph = z.object({ action: z.literal('describe'), detail: z.literal('graph') }).strict()
/** A reusable branch recipe. The host supplies identities, dependency edges,
 * job waiting and handoff; callers describe only independent work and checks. */
const parallelStart = z.object({ action: z.literal('start'), preset: z.literal('parallel'), name: nonempty.optional(),
  tasks: z.array(z.object({ id: nodeId, ...workerFields, check: callSchema.optional() }).strict()).min(1),
  finish: z.object(workerFields).strict().optional(),
}).strict()
export const workflowInputSchema = z.union([
  inlineProgramStart,
  existingDeliveryStart,
  creationStart,
  planStart,
  planRevise,
  workflowRepairInputSchema,
  describeGraph,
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
export const workflowAdvancedInputSchema = z.toJSONSchema(workflowInputSchema)

// Keep the complete low-level schema discoverable, without serializing it on
// every ordinary request. The execution parser and old graph wire stay intact.
function modelSchema(): ModelToolDefinition['inputSchema'] {
  const schema = z.toJSONSchema(workflowInputSchema) as { $defs?: Record<string, unknown>; anyOf?: Array<{ properties?: Record<string, unknown> }> }
  const plans = (schema.anyOf ?? []).filter(variant => variant.properties?.plan)
  const plan = plans[0]?.properties?.plan
  if (plans.length > 1 && plans.every(variant => JSON.stringify(variant.properties!.plan) === JSON.stringify(plan))) {
    schema.$defs = { ...schema.$defs, workflowPlan: plan }
    for (const variant of plans) variant.properties!.plan = { $ref: '#/$defs/workflowPlan' }
  }
  for (const variant of schema.anyOf ?? []) {
    const repairs = variant.properties?.repairs as { items?: { anyOf?: Array<{ properties?: Record<string, unknown> }> } } | undefined
    const businessRepair = repairs?.items?.anyOf?.find(item => item.properties?.task)
    if (repairs && businessRepair) variant.properties!.repairs = { ...repairs, items: businessRepair }
    if (variant.properties?.definition) variant.properties.definition = { type: 'object',
      description: '高级图编辑；action=describe,detail=graph 按需读取完整合同。普通任务用 plan。' }
    if (variant.properties?.tasks) variant.properties.tasks = { type: 'array', items: { type: 'object' },
      description: '兼容旧 parallel 短图；新任务优先使用 plan。完整合同由 describe graph 返回。' }
    if (variant.properties?.finish) variant.properties.finish = { type: 'object' }
  }
  return { ...schema, type: 'object' } as ModelToolDefinition['inputSchema']
}

export const workflowTool: ModelToolDefinition = {
  name: 'workflow',
  description: inlineProgramDescription + '复杂任务交给软件协调，简单任务默认直接完成。普通编排用action=start,plan:{shared?,materials?,tasks:[{name,task,after?,materials?,output?}]}。name/after是业务任务名；materials点名必要的已授权文件或材料；output.path 是相对文件名，可声明 JSON requiredKeys。明确授权新建并保存连续互动作品时，output.program 指定 GLX，path 只作组内 HTML 入口。软件生成身份、图、冻结来源、交接、等待、格式检查和保存。task完整说明本项要求，shared只放必要共同约定。复用已有设计，需另做策划时按授权审阅。局改直接接续。已建工程的分工制作可用preset=creation:{project,design,requirements?:{criteria,checks?,conditions?,maxRepairs?},units:[{name,paths,task,after?,materials?,review?}]}，按真实耦合与工作量分组，可一页或多页，无固定worker数；pages兼容独立页分工。design仅为承接策划的内联技术摘要。共同设计用design.shared，links可声明跨组出口与入口供宿主正式接线，entryCheck可提交一段必要播放路径供宿主实点。生产提交正式内容后即结束，软件接收版本、机械检查并保存；普通draft不因原请求非空或默认模板给每页每组派模型checker，原要求与已知缺陷仍须保留。requirements承接必要内容、编辑性、布局和作者功能；checks按真实要求、具体风险或明确审查指令列出仍需独立判断的维度，省略或空数组不派额外模型检查；conditions由软件核对适用路径上的精确文字或正式作者动作。单元review:{criteria,checks?,maxRepairs?}补充局部独立判断，不能降低任务requirements；不追加生产者自检循环。独立只读checker在隔离预览中直接读取暂时只读的正式范围、原始目标和必要证据，阻断缺陷触发有限局部返修，无进展或证据不足即保留事实。status看原结果；revise带plan/revision/reason只调未开始任务，已执行历史保留。失败读检查用revise/revision/reason和repairs:[{task,check:{name,input}}]显式替代；声明文件已确认未发布时可用retry/node/reason继续原成果交付；未知结果先查原回执，不重放。worker可显式executor选择已配置ACP，省略沿原生任务，不自动改供应商。完整图按describe detail=graph读取。旧create/change/research及schema1仅兼容主助手阶段，正常回复默认完成该阶段。运行完成、保存和作品合格分别判断。',
  // Function providers expect an object root even when action variants use anyOf.
  inputSchema: modelSchema(),
}

/** Return an isolated structural definition; graph semantics remain with the
 * existing execution owner. Other actions do not introduce a new definition. */
export function resolveWorkflowDefinition(raw: unknown, previous?: WorkflowDefinition, supportsSlidePlayback = true, instruction = ''): WorkflowDefinition | undefined {
  const input = workflowInputSchema.parse(raw)
  // Creation compilation uses the same graph owner, in the main composition layer.
  if (input.action === 'start' && 'preset' in input && input.preset === 'creation') return undefined
  if (input.action === 'start' && 'program' in input) return compileInlineProgram(input.program, instruction)
  if ((input.action === 'start' || input.action === 'revise') && 'plan' in input)
    return compileWorkflowPlan(input.plan, input.action === 'revise' ? previous : undefined, supportsSlidePlayback)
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
  if ((input.action === 'start' || input.action === 'revise') && 'definition' in input) return structuredClone(input.definition)
  return undefined
}
