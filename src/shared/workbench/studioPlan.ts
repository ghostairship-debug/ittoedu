import { z } from 'zod'
import { materialHandoffSchema, materialSources } from './studioMaterials'
import { materialRequestSchema, type WorkflowMaterialInput } from './workflowDiscovery'
import { workflowSaveNode, type WorkflowDefinition, type WorkflowNode } from './workflow'

const studioFileKinds = ['html', 'docx', 'xlsx', 'pptx'] as const
export const studioKinds = ['worker', 'search', 'webpage', 'files', 'image', ...studioFileKinds] as const
const nodeId = z.string().regex(/^n[\w-]{1,64}$/)
export const workflowFileName = z.string().max(255).refine(file =>
  file === file.trim() && !file.startsWith('.') && !file.includes('..') && !/[\x00-\x1f\\/:*?"<>|]/.test(file)
  && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(file),
  '请使用不含目录的交付文件名。')
export const studioTargetFileSchema = workflowFileName.refine(file =>
  studioFileKinds.some(kind => file.toLowerCase().endsWith('.' + kind)),
  '请使用不含目录的交付文件名，扩展名须与成果类型一致。')
export const matchesStudioTarget = ({ kind, targetFile }: { kind?: string; targetFile?: string }) =>
  !targetFile || !kind || targetFile.toLowerCase().endsWith('.' + kind)
export function distinctStudioTargets(files: (string | undefined)[]) {
  const names = files.flatMap(file => file ? [file.toLowerCase()] : [])
  return names.length === new Set(names).size
}
export const studioOriginSchema = z.object({ id: z.string().min(1), revision: z.number().int().positive(), node: nodeId }).strict()
export const libraryRefSchema = studioOriginSchema.omit({ node: true })
const authorSchema = z.strictObject({
  mode: z.enum(['html', 'project', 'animation']).optional(), observation: z.enum(['none', 'single', 'multi']),
  rounds: z.int().positive().optional(), reportOnly: z.boolean().optional(),
  action: z.enum(['create', 'edit']).optional(), memory: z.literal('work'),
  offline: workflowFileName.optional(), playback: workflowFileName.optional(), mp4: workflowFileName.optional(),
})
export const studioNodeSchema = z.object({
  id: nodeId, label: z.string().max(100), task: z.string().max(16000),
  kind: z.enum(studioKinds), needs: z.array(nodeId).max(100), inputNeeds: z.array(nodeId).max(100).optional(),
  deliver: z.boolean().optional(),
  targetFile: studioTargetFileSchema.optional(),
  singlePass: z.literal(true).optional(), author: authorSchema.optional(),
  materials: z.array(materialRequestSchema).min(1).optional(),
  context: z.string().max(16000).optional(), origin: studioOriginSchema.optional(),
}).strict().refine(n => !n.inputNeeds || new Set(n.inputNeeds).size === n.inputNeeds.length
  && n.inputNeeds.every(id => n.needs.includes(id)), 'inputNeeds 必须是 needs 的无重复子集')
  .refine(matchesStudioTarget, '交付文件扩展名与节点类型不一致。')
export const studioBoardPlanSchema = z.object({
  libraryRef: libraryRefSchema.optional(), name: z.string().max(120), brief: z.string().max(16000),
  nodes: z.array(studioNodeSchema).min(1).max(100),
}).strict()
// Only a reviewed run carries this selection. Old submissions keep their original graph and text.
export const studioPlanSchema = studioBoardPlanSchema.extend({
  nodes: z.array(studioNodeSchema.safeExtend({ materialHandoff: materialHandoffSchema.optional() })).min(1).max(100),
  delivery: z.object({ key: z.string().regex(/^[a-f0-9]{12}$/), nodes: z.array(nodeId).max(100) }).strict().optional(),
})
export type StudioPlan = z.infer<typeof studioPlanSchema>
export type StudioNode = StudioPlan['nodes'][number]
export type StudioKind = StudioNode['kind']
export const studioLabels: Record<StudioKind, string> = {
  worker: '分析与写作', search: '网页检索', webpage: '读取网址', files: '查找文件', image: '图片创作',
  html: '交互网页', docx: 'Word 文档', xlsx: 'Excel 表格', pptx: '演示文稿',
}

export const isStudioSource = (kind: StudioKind) => kind === 'files' || kind === 'search' || kind === 'webpage'
export const isStudioFile = (kind: StudioKind) => studioFileKinds.some(fileKind => kind === fileKind)

/** Bound slots are provided by the host. Unresolved upstream files still need a reader. */
export function studioSinglePass(node: StudioNode, nodes: StudioNode[]) {
  if (node.author) return false
  if (node.materials) return node.kind === 'html' && !node.needs.length
  if (node.materialHandoff) return node.kind === 'html' && node.materialHandoff.allowed && !node.needs.length
  return !!node.singlePass && (node.kind === 'worker' || node.kind === 'html')
    && !nodes.some(n => (node.inputNeeds ?? node.needs).includes(n.id) && (n.kind === 'files' || n.kind === 'image' || isStudioFile(n.kind)))
}

export function acceptsStudioInput(kind: StudioKind, upstream: StudioKind): boolean {
  if (isStudioSource(kind)) return false
  if (upstream === 'image') return kind === 'image' || kind === 'html'
  return kind !== 'image'
}

export function studioDeliveryIds(plan: StudioPlan): string[] | undefined {
  const files = plan.nodes.filter(node => isStudioFile(node.kind))
  if (!files.length) return undefined
  const upstream = new Set(plan.nodes.flatMap(node => node.needs))
  return files.filter(node => node.deliver ?? !upstream.has(node.id)).map(node => node.id)
}

export function studioDeliverySelection(plan: StudioPlan): StudioPlan['delivery'] {
  const nodes = studioDeliveryIds(plan)
  return nodes && { key: crypto.randomUUID().replaceAll('-', '').slice(0, 12), nodes }
}

/** A label is never a path. The position disambiguates identical labels within this run. */
export function studioDeliveryName(node: StudioNode, index: number, key: string): string {
  if (node.targetFile) return node.targetFile
  const stem = [...node.label.trim().replace(/[^\p{L}\p{N}_-]+/gu, '-')].slice(0, 36).join('')
  return [String(index + 1).padStart(2, '0'), stem, key].join('-') + '.' + node.kind
}

export function studioLevels(nodes: StudioNode[]): Map<string, number> {
  const pending = new Map(nodes.map(node => [node.id, node]))
  const levels = new Map<string, number>()
  if (pending.size !== nodes.length) throw new Error('节点标识重复')
  for (const node of nodes) {
    if (new Set(node.needs).size !== node.needs.length || node.needs.some(id => !pending.has(id))) throw new Error('存在重复或失效的连线')
    if (node.needs.length && isStudioSource(node.kind)) throw new Error('检索节点必须是起点')
    if (node.needs.some(id => !acceptsStudioInput(node.kind, pending.get(id)!.kind)))
      throw new Error(node.kind === 'image' ? '图片节点只能连接上游图片作为参考图' : '图片结果只能连接到图片创作或交互网页节点')
  }
  while (pending.size) {
    const before = pending.size
    for (const node of pending.values()) {
      if (!node.needs.every(id => levels.has(id))) continue
      levels.set(node.id, Math.max(0, ...node.needs.map(id => levels.get(id)! + 1)))
      pending.delete(node.id)
    }
    if (before === pending.size) throw new Error('这条连线会形成循环，请调整上下游关系')
  }
  return levels
}

/** Library placeholders can only be checked after substituting this goal. */
export function studioTask(node: StudioNode, index: number) {
  const task = node.task.trim(), label = node.label.trim()
  if (!task || !label) throw new Error('请补全第 ' + (index + 1) + ' 个节点的名称和内容')
  if (node.kind !== 'webpage') return { task, label }
  // web.open rechecks public destinations and redirects before each request.
  if (!/^https?:\/\//i.test(task) || /\s/.test(task) || !URL.canParse(task))
    throw new Error('第 ' + (index + 1) + ' 个节点需要完整的 HTTP 或 HTTPS 网址')
  const url = new URL(task)
  if (url.username || url.password) throw new Error('网址不能包含账号或密码')
  return { task: url.href, label }
}

function prepareStudioPlan(value: StudioPlan) {
  const plan = studioPlanSchema.parse(value)
  studioLevels(plan.nodes)
  if (!plan.name.trim()) throw new Error('请为流程命名')
  const delivery = plan.delivery
  if (delivery && plan.nodes.filter(node => isStudioFile(node.kind) && delivery.nodes.includes(node.id)).length !== delivery.nodes.length)
    throw new Error('交付选择包含重复或失效的文件节点，请重新核对。')
  const destinations = plan.nodes.map((node, index) => delivery?.nodes.includes(node.id)
    ? studioDeliveryName(node, index, delivery.key) : undefined)
  if (!distinctStudioTargets(destinations)) throw new Error('交付文件名重复，请为各件成果指定不同的文件名。')
  return { plan, delivery, destinations }
}

/** Keep paths out of the author's context. Two slots can share one frozen image. */
export function studioMaterialViews(bound: WorkflowMaterialInput[], singlePass?: boolean) {
  const images = new Map<string, number>()
  return bound.map(({ source, workbook, ...view }) => {
    if (!singlePass || !source) return view
    if (!images.has(source)) images.set(source, images.size)
    return { ...view, imageIndex: images.get(source)! }
  })
}

export function isUnboundAuthorPlan(plan: StudioPlan): boolean {
  if (plan.nodes.length !== 1) return false
  const [node] = plan.nodes
  return !!node.author && !node.targetFile && !node.author.action && !node.materials && !node.materialHandoff
}

/** Only a reviewed delivery can publish a file. Its name carries no grant. */
export function compileStudioPlan(value: StudioPlan, bindings?: ReadonlyMap<string, WorkflowMaterialInput[]>): WorkflowDefinition {
  const { plan, delivery, destinations } = prepareStudioPlan(value)
  const saves: WorkflowNode[] = []
  // Only workers bound to the workbook can project the shared brief against its private cells.
  const materialPlan = plan.nodes.some(node => node.materialHandoff)
  const images = new Set(plan.nodes.filter(node => node.kind === 'image').map(node => node.id))
  const nodes = plan.nodes.map((node, index): WorkflowNode => {
    const { task, label } = studioTask(node, index)
    const common = { id: node.id, label, needs: node.needs, ...(node.inputNeeds && { inputNeeds: node.inputNeeds }) }
    const bound = node.materials && bindings?.get(node.id)
    if (node.materials && (node.kind !== 'html' || node.materialHandoff || bound?.length !== node.materials.length))
      throw new Error('请从当前授权的素材重新组合 HTML 候选。')
    if (node.materialHandoff && node.kind !== 'html') throw new Error('已有图表交接仅用于网页节点')
    if (node.author) {
      if (node.kind !== 'html' || node.singlePass || node.materials || node.materialHandoff)
        throw new Error('连续作者需要独立的网页节点')
      const to = destinations[index] ?? node.targetFile ?? node.id + '.html'
      const save = !!destinations[index]
      if (save) saves.push({ id: node.id + ':save', label: label + ' · 交付', needs: [node.id],
        kind: 'host', hostKind: 'deliver', payload: { author: node.id } })
      const instruction = [plan.brief, node.context, task].filter(Boolean).join('\n')
      return { ...common, kind: 'host', hostKind: 'author', payload: { ...node.author,
        action: node.author.action ?? 'create', mode: node.author.mode ?? 'html', instruction, to, save } }
    }
    if (node.kind === 'webpage') return { ...common, kind: 'tool', call: { name: 'web.open', input: { url: task } } }
    if (node.kind === 'search' || node.kind === 'files') return {
      ...common, kind: 'tool', call: { name: node.kind === 'search' ? 'web.search' : 'file.list', input: { query: task } },
    }
    // Only direct image edges select the first result. The canvas carries no resource handles.
    const references = (node.inputNeeds ?? node.needs).filter(id => images.has(id))
      .map(id => ({ $ref: { node: id, path: ['data', 'snapshot', 'resources', '0', 'source'] } }))
    const shared = [!materialPlan || node.materialHandoff ? plan.brief.trim() : '', node.context?.trim()].filter(Boolean).join('\n')
    if (node.kind === 'image') {
      const prompt = [shared, task].filter(Boolean).join('\n')
      return { ...common, kind: 'tool', call: references.length
        ? { name: 'image.edit', input: { prompt, references } }
        : { name: 'image.generate', input: { prompt } } }
    }
    const published = destinations[index]
    const output = published ?? (node.kind === 'worker' ? undefined : node.id + '.' + node.kind)
    const singlePass = studioSinglePass(node, plan.nodes)
    const materials = node.materialHandoff
    const sources = [...references, ...(materials ? materialSources(materials) : []),
      ...new Set(bound?.flatMap(input => input.source ? [input.source] : []))]
    const product = (delivery || singlePass) && output ? { file: output, ...(singlePass ? { format: 'text' as const } : {}),
      ...(published && node.kind === 'html' ? { portableHtml: true as const } : {}) } : undefined
    if (published && product) saves.push(workflowSaveNode(node.id, label, product))
    // Current workers get the exact filename from outputs. Preserve the old task text only for frozen graphs.
    return { ...common, kind: 'worker', task: !delivery && !singlePass && output ? task + '\n请生成并验证候选文件 ' + output : task,
      ...(shared ? { shared } : {}),
      ...(bound && { inputs: { materials: studioMaterialViews(bound, singlePass) } }),
      ...(materials ? { materialHandoff: materials } : {}),
      ...(singlePass ? { singlePass: true } : {}),
      capabilityProfile: ['docx', 'xlsx', 'pptx'].includes(node.kind) ? 'office' : 'general',
      delegation: { ...(output && !singlePass ? { outputs: [output] } : { delivery: 'text' }),
        ...(sources.length ? { sources } : {}) },
      ...(product ? { product } : {}) }
  })
  return { schemaVersion: 2, name: plan.name.trim(), nodes: [...nodes, ...saves], ...(plan.libraryRef && { libraryRef: plan.libraryRef }) }
}

const summaryEnd = '按此工作流执行，汇总实际结果，列出来源和可用成果。'
export const isStudioInstruction = (value: string) => value.startsWith('/workflow ') && value.endsWith('\n\n' + summaryEnd)

// Only the material worker can check free text against the frozen workbook.
// The coordinator receives the stage receipts separately. Keep the submission intact for recovery.
type StudioInput = { instruction: string; workflow?: WorkflowDefinition }
type StudioSource = StudioInput | { input: StudioInput; workflow?: { definition: WorkflowDefinition } }

export function hasStudioMaterials(source: StudioSource) {
  // A same-task continuation can inherit its graph without resubmitting the plan.
  const bound = (graph?: WorkflowDefinition) => !!graph?.nodes.some(node => node.kind === 'worker' && node.materialHandoff)
  return 'input' in source ? bound(source.input.workflow) || bound(source.workflow?.definition) : bound(source.workflow)
}

export function studioModelInstruction(source: StudioSource, goal?: string) {
  return hasStudioMaterials(source) ? summaryEnd : goal ?? ('input' in source ? source.input : source).instruction
}

export function studioModelNote<T extends { goal: string }>(source: StudioSource, note: T) {
  return hasStudioMaterials(source) ? { ...note, goal: summaryEnd } : note
}

/** Visible history and the exact definition are submitted and recovered as one immutable pair. */
export function studioInstruction(plan: StudioPlan): string {
  const order = new Map(plan.nodes.map((node, i) => [node.id, i + 1]))
  return ['/workflow ' + plan.name.trim(), plan.brief.trim(), ...plan.nodes.map((node, i) =>
    (i + 1) + '. ' + node.label.trim() + '（' + studioLabels[node.kind] +
      (node.author ? '，连续作者 · ' + ({ none: '不观察', single: '成稿核查一次', multi: '按需观察' })[node.author.observation]
        + (node.author.reportOnly ? '，只报告' : '') : studioSinglePass(node, plan.nodes) ? '，直接生成' : '') +
      (node.needs.length ? '，依赖 ' + node.needs.map(id => order.get(id)).join('、') : '') +
      (node.inputNeeds ? node.inputNeeds.length ? '，仅接收 ' + node.inputNeeds.map(id => order.get(id)).join('、') + ' 的结果' : '，仅等待完成' : '') +
      (plan.delivery && isStudioFile(node.kind) ? plan.delivery.nodes.includes(node.id)
        ? '，交付文件 ' + studioDeliveryName(node, i, plan.delivery.key) : '，仅作候选' : '') + '）\n' +
      (node.context?.trim() ? node.context.trim() + '\n' : '') + node.task.trim()),
  summaryEnd].filter(Boolean).join('\n\n')
}

export function freezeStudioPlan(plan: StudioPlan, text: string, mode?: string): WorkflowDefinition {
  if (mode === 'adjust' || text !== studioInstruction(plan)) throw new Error('画布内容与提交不一致，请从画布重新运行')
  return compileStudioPlan(plan)
}

/** The host requires write authority for image tools and all delegated workers. */
export function studioRequiresWrite(plan: StudioPlan): boolean {
  return plan.nodes.some(node => !isStudioSource(node.kind))
}

/** A reviewed canvas freezes requests, never a guessed path, value or grant.
 * Keep previously compilable boards paired with their original graph. */
export function freezeStudioSubmission(plan: StudioPlan, text: string, mode?: string) {
  if (!plan.delivery && isUnboundAuthorPlan(plan)) {
    if (mode === 'adjust') throw new Error('工作流切换需要新任务提交')
    const { plan: lockedWorkflow } = prepareStudioPlan(plan)
    lockedWorkflow.nodes.forEach((node, index) => studioTask(node, index))
    return { lockedWorkflow }
  }
  if (!plan.nodes.some(node => node.materials)) return { workflow: freezeStudioPlan(plan, text, mode) }
  const { plan: pendingStudioPlan } = prepareStudioPlan(plan)
  if (mode === 'adjust' || text !== studioInstruction(pendingStudioPlan))
    throw new Error('画布内容与提交不一致，请从画布重新运行')
  pendingStudioPlan.nodes.forEach((node, index) => {
    studioTask(node, index)
    if (node.materials && (node.kind !== 'html' || !node.origin || node.materialHandoff))
      throw new Error('请从流程库重新选择「' + node.label + '」的素材来源和版本。')
  })
  return { pendingStudioPlan }
}
