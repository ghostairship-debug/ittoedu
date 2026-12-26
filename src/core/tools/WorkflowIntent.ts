import { z } from 'zod'
import { documentDigest } from '../documents/documentDigest'
import { taskCapabilitySelectionSchema } from '../../shared/workbench/taskCapabilities'
import { workflowSaveNode, type WorkflowArtifactReference, type WorkflowDefinition, type WorkflowNode, type WorkflowProductContract } from '../../shared/workbench/workflow'
import { acpExternalAgentIds, type AcpWorkerExecutor } from '../../shared/workbench/acp'
import { fileSaveInputSchema } from './DocumentDeliveryTools'

const text = z.string().trim().min(1)
export const workflowWorkerExecutorSchema = z.object({
  kind: z.literal('acp'), agentId: z.enum(acpExternalAgentIds),
  modelId: text.optional(), effort: text.optional(), configuration: z.record(text, z.union([z.string(), z.boolean()])).optional(),
}).strict() satisfies z.ZodType<AcpWorkerExecutor>
const relativePath = text.refine(value => !/^(?:[a-z]:|[\\/])/i.test(value)
  && !value.replace(/\\/g, '/').split('/').some(part => !part || part === '.' || part === '..')
  && !value.includes(':') && !value.includes('\0'), 'Use an explicit relative output file without traversal')
const inlineHtml = z.string().refine(value => value.trim().length > 0)
const projectFormat = z.literal('glx-v2').optional()
export const programWorkbookSchema = z.strictObject({
  attachmentId: text.optional(),
  from: relativePath.regex(/\.xlsx$/i).optional(),
  live: z.boolean().optional().describe('默认内嵌可编辑副本。仅在用户明确要求持续跟随时设为 true，关联工作空间 XLSX 已存版，可暂停或断开。'),
  sheet: text,
  read: z.array(text).min(1),
  append: z.boolean().optional().describe('给已有程序另加一本时设为 true，保留已关联工作簿。'),
}).refine(value => !!value.from !== !!value.attachmentId, '请选择已提供的 XLSX 附件或工作空间路径之一。')
  .refine(value => !value.live || !!value.from, '实时跟随需要指定工作空间中的 XLSX 相对路径 from，附件仅作独立副本。')
export const manuscriptSource = {
  html: z.union([inlineHtml, z.array(inlineHtml).min(1)]).optional().describe('完整 HTML 或按页排列的 HTML 数组。与 from 二选一。'),
  from: relativePath.regex(/\.html?$/i).optional().describe('已有多文件网页只交工作空间中的 HTML 入口相对路径，连同引用文件保存为可编辑工程。'),
  workbook: programWorkbookSchema.optional().describe('内嵌 Excel 用附件 attachmentId 或工作空间相对路径 from，指定 sheet 与本工作簿的 read（如 ["B2","另一表!C3"]）。网页用 workbook.sheet("表名").cell("B2") 读取，原表改动后会重算。'),
}
export const hasOneManuscript = ({ html, from }: { html?: string | string[]; from?: string }) =>
  (html === undefined) !== (from === undefined)
export const inlineProgramSchema = z.object({
  create: relativePath.regex(/\.glx$/i).describe('工作空间中要新建的 .glx 相对路径。'),
  projectFormat,
  ...manuscriptSource,
  offline: relativePath.regex(/\.html$/i).optional().describe('用户同时要离线网页时，填写要另存的 .html 相对路径。'),
  finish: z.literal(true).optional().describe('只需交付工程和已选的离线网页时设 true，软件按实际回执结束。仍需其他操作或验证时省略。'),
}).strict().refine(hasOneManuscript, '请提交 html 或 from 之一。')
  .refine(value => !value.workbook || !Array.isArray(value.html), '工作簿联动需提交一个完整 HTML 程序或入口文件。')
export const existingDeliverySchema = z.object({
  target: fileSaveInputSchema.shape.target.unwrap(),
  saveAs: z.union([z.literal(true), relativePath.regex(/\.glx$/i)]).optional()
    .describe('要求保留旧工程并另存时设 true，或指定 .glx 相对路径。'),
  offline: z.union([z.literal(true), relativePath.regex(/\.html$/i)]).optional()
    .describe('要求断网网页时设 true，或指定 .html 相对路径。'),
  continueAfterSave: z.literal(true).optional().describe('交付后还有其他操作或验证时设 true。'),
}).strict().refine(value => value.saveAs || value.offline, '请选择另存工程或导出离线网页。')
export type ExistingDelivery = z.infer<typeof existingDeliverySchema>
export const workflowProductSchema = z.object({
  file: relativePath,
  format: z.enum(['json', 'text']).optional(),
  requiredKeys: z.array(text).optional(),
  portableHtml: z.literal(true).optional(),
}).strict().refine(value => !value.requiredKeys?.length || value.format === 'json',
  { path: ['requiredKeys'], message: 'requiredKeys requires an explicit JSON product format' })
  .refine(value => !value.portableHtml || /\.html?$/i.test(value.file) && value.format !== 'json',
    { path: ['portableHtml'], message: 'Single-file packaging needs an HTML entry.' })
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
      path: relativePath.describe('工作文件的相对路径。指定 program 时为封存组内的 HTML 入口，只在父工作区交付对应 GLX。'),
      program: z.object({ create: relativePath, save: z.literal(true), projectFormat }).strict().optional()
        .describe('经授权新建、保存可连续运行的 GLX，create 填 .glx 相对路径。按入口引用装配同组文件，无需分页。'),
      format: z.enum(['json', 'text']).optional()
        .describe('单个文本原件可设 text（HTML 默认），材料齐备时直接返回正文由宿主保存。其他文件可省略格式，JSON 校验用 json。'),
      requiredKeys: z.array(text).optional().describe('Optional top-level JSON keys; business correctness still needs its own evidence.'),
      slides: z.union([z.object({
        create: relativePath.describe('新讲演的工作区相对文件名，如 展览.glx。软件在呈现稿就绪后创建工程、绑定首个空白页。'),
        projectFormat,
        assetBase: text.optional(), save: z.literal(true),
      }).strict(), z.object({
        project: fileSaveInputSchema.shape.target.unwrap(),
        firstPage: text.describe('已有空白 GLX 工程的首页原件 path，例如 index.html。'),
        assetBase: text.optional(), save: z.boolean().optional(),
      }).strict()]).optional().describe('按稿装配标准 HTML 页面。授权新建和保存时只需 create 和 save:true，已有空白稿沿用 project 和 firstPage。'),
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

/** Source bytes belong to the create operation. The next node receives only
 * project.edit metadata and the revision of the document just created. */
export const glxWorkflowCreateSchema = z.strictObject({
  mode: z.literal('create'), kind: z.literal('glx-v2'), destination: relativePath.regex(/\.glx$/i),
  manuscript: z.union([
    z.strictObject({ content: inlineHtml, workbook: programWorkbookSchema.optional() }),
    z.strictObject({ slides: z.array(inlineHtml).min(1) }),
    z.strictObject({ from: text, workbook: programWorkbookSchema.optional() }),
    z.strictObject({ pagesFrom: relativePath, assetBase: text.optional() }),
  ]),
})
export type GlxWorkflowManuscript = z.infer<typeof glxWorkflowCreateSchema>['manuscript']

function glxWorkNodes(id: string, label: string, destination: string,
  manuscript: GlxWorkflowManuscript | { from: WorkflowArtifactReference }
    | { pagesFrom: WorkflowArtifactReference; assetBase?: string }, after?: string): WorkflowNode[] {
  if (!/\.glx$/i.test(destination)) throw new WorkflowIntentError('请指定新建工程的 .glx 文件名。')
  const kind = 'slides' in manuscript || 'pagesFrom' in manuscript ? 'slides' : 'program'
  const creation = id + ':create-' + kind, edit = id + ':' + kind
  const created = (key: string) => ({ $ref: { node: creation, path: ['data', key] } })
  return [
    { id: creation, label: label + ' · 新建工程', kind: 'tool', ...(after && { needs: [after] }),
      call: { name: 'file.write', input: { mode: 'create', kind: 'glx-v2', destination, manuscript } } },
    { id: edit, label: label + ' · 装配页面', kind: 'tool', needs: [creation],
      call: { name: 'project.edit', input: { operationId: created('operationId'),
        expectedRevision: created('revision'), operations: created('operations') } } },
    { id: id + ':save-' + kind, label: label + ' · 保存工程', kind: 'tool', needs: [edit],
      call: { name: 'file.save', input: { target: created('target') } } },
  ]
}

export function compileInlineProgram({ create, html, from, workbook, offline }: z.infer<typeof inlineProgramSchema>): WorkflowDefinition {
  // Preserve the distinction between a single document and explicit slides.
  // The source resolver can inspect local styles and give a split document
  // reader navigation. At this stage neither is available.
  const content = html
  const id = workflowTaskIdentity(create)
  const nodes = glxWorkNodes(id, create, create, Array.isArray(content) ? { slides: content }
    : { ...(content === undefined ? { from: from! } : { content }), ...(workbook && { workbook }) })
  if (offline) {
    const kind = Array.isArray(content) ? 'slides' : 'program'
    nodes.push({ id: id + ':export-' + kind, label: create + ' · 导出离线网页', kind: 'tool', needs: [id + ':save-' + kind],
      call: { name: 'document.export', input: { target: { $ref: { node: id + ':create-' + kind, path: ['data', 'target'] } },
        format: 'html-offline', destination: offline } } })
  }
  return { schemaVersion: 2, name: create, nodes }
}

/** Existing works are already editable. The only steps left are the requested outputs. */
export function compileExistingDelivery(target: string, saveAs?: string, offline?: string): WorkflowDefinition {
  const nodes: WorkflowNode[] = []
  if (saveAs) nodes.push({ id: 'existing:save', label: '另存工程 ' + saveAs, kind: 'tool',
    call: { name: 'file.save', input: { target, destination: saveAs } } })
  if (offline) nodes.push({ id: 'existing:export', label: '导出离线网页 ' + offline, kind: 'tool',
    ...(saveAs && { needs: ['existing:save'] }),
    call: { name: 'document.export', input: { target, format: 'html-offline', destination: offline } } })
  return { schemaVersion: 2, name: '交付当前工程', nodes }
}

/** Compile once into the existing graph. This owns no execution state or permissions. */
export function compileWorkflowPlan(raw: WorkflowPlan, previous?: WorkflowDefinition, _supportsSlidePlayback = true): WorkflowDefinition {
  const plan = workflowPlanSchema.parse(raw)
  const tasks = new Map(plan.tasks.map(task => [task.name, task]))
  const priorTasks = new Map((previous?.nodes ?? []).filter(node => node.kind === 'worker' && node.label
    && node.id === workflowTaskIdentity(node.label)).map(node => [node.label!, node]))
  if (tasks.size !== plan.tasks.length) throw new WorkflowIntentError('Task names must be unique')
  const outputs = plan.tasks.flatMap(({ output }) => !output ? [] : output.program ? [output.program.create]
    : output.slides && 'create' in output.slides ? [output.path, output.slides.create] : [output.path])
    .map(file => file.replace(/\\/g, '/').toLowerCase())
  if (new Set(outputs).size !== outputs.length) throw new WorkflowIntentError('Independent tasks cannot deliver to the same output path')
  const previousIds = new Set(previous?.nodes.map(node => node.id))
  const deliveryIds = (name: string): string[] => {
    const task = tasks.get(name), id = workflowTaskIdentity(name)
    if (task) {
      if (task.check) return [id + ':check']
      if (task.output?.program) return [id + ':save-program']
      if (task.output?.slides) return [id + (task.output.slides.save ? ':save-slides' : ':slides')]
      return task.output ? [id + ':save'] : []
    }
    if (previousIds.has(id + ':check')) return [id + ':check']
    if (previousIds.has(id + ':save-program')) return [id + ':save-program']
    if (previousIds.has(id + ':save-slides')) return [id + ':save-slides']
    return [id + ':slides', id + ':save'].filter(nodeId => previousIds.has(nodeId)).slice(0, 1)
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
    const needs = [...new Set((task.after ?? []).flatMap(name => [workflowTaskIdentity(name), ...deliveryIds(name)]))]
    const materials = [...new Set(task.materials ?? plan.materials ?? [])]
    const output = task.output
    const file = output?.path.replace(/\\/g, '/')
    const slides = output?.slides, program = output?.program
    // Text is declared per product, independently of the other branches or file extension.
    // Existing HTML deliveries default to text. The runner checks the actual frozen inputs.
    const directText = !program && !slides && file
      && (output?.format === 'text' || !output?.format && /\.html?$/i.test(file))
      && !task.executor && !task.skills?.length && (!task.capabilityProfile || task.capabilityProfile === 'general')
    const format = output?.format ?? (slides || directText ? 'text' : file?.toLowerCase().endsWith('.json') ? 'json' : undefined)
    if (program && (slides || format === 'json' || !file || !/\.html?$/i.test(file)))
      throw new WorkflowIntentError('output.program 需要独立的 HTML 入口，不能同时指定 slides 或 JSON。')
    if (slides && (format !== 'text' || !file || !/\.(?:md|markdown)$/i.test(file)))
      throw new WorkflowIntentError('output.slides 需要 .md 或 .markdown 呈现脚本，可省略 format 或使用 text。')
    if (output?.requiredKeys?.length && format !== 'json') throw new WorkflowIntentError('requiredKeys requires a JSON output')
    const product: WorkflowProductContract | undefined = file ? { file, ...(format ? { format } : {}),
      ...(output?.requiredKeys ? { requiredKeys: output.requiredKeys } : {}) } : undefined
    const manuscript = !program && product?.format === 'text' && slides !== undefined
    const contract = directText ? '\n交付 ' + file + ' 的完整原文，不加外层包装。'
      : manuscript ? '\n最终回复直接交付完整稿件正文。宿主按原路径“' + product.file + '”封存并保存；取材后即可交稿，无需另写文件或复读自检。'
      : product && program ? '\n将完整互动源码写入 ' + product.file + '，素材按实际相对路径引用。宿主从同组文件装配 GLX。'
      : product ? '\n交付文件：' + product.file + (format === 'json' ? '。写入完整有效 JSON，不含 Markdown 围栏。' : '。')
      + (product.requiredKeys?.length ? 'JSON 顶层必须是对象并含字段：' + product.requiredKeys.join('、') + '。' : '')
      + '宿主已预备声明路径的父目录。写好候选文件后结束本项，宿主封存、验证并保存到父工作区。' : ''
    const slideManuscript = slides
      ? '\n每幕用标题命名，在独立的顶层 html 围栏内写完整标准网页。共用样式放在 css 围栏，讲者说明放在围栏外。页内交互直接用 HTML、CSS 和 JavaScript。跨页按钮用 data-jump="start" 或 data-jump="page-2" 等页标识。'
      : ''
    nodes.push({ id, label: task.name, kind: 'worker', task: task.task + contract + slideManuscript,
      ...(needs.length ? { needs } : {}), ...(plan.shared ? { shared: plan.shared } : {}),
      ...(task.capabilityProfile ? { capabilityProfile: task.capabilityProfile } : {}),
      ...(task.skills ? { skills: task.skills } : {}),
      ...(task.executor ? { executor: task.executor } : {}),
      ...(directText ? { singlePass: true } : {}),
      delegation: { ...(product && !manuscript && !directText ? { delivery: 'files', outputs: [product.file] } : { delivery: 'text' }), sources: materials },
      ...(product ? { product } : {}),
    })
    let delivered = id
    if (product && !program) {
      nodes.push(workflowSaveNode(id, task.name, product))
      delivered = id + ':save'
    }
    if (program && product) {
      // Use the sealed entry and its own dependencies, never a same-named workspace draft.
      nodes.push(...glxWorkNodes(id, task.name, program.create, { from: { $artifact: { node: id, name: product.file } } }, id))
      delivered = id + ':save-program'
    }
    if (slides && product) {
      const manuscript = { pagesFrom: { $artifact: { node: id, name: product.file } },
        ...(slides.assetBase ? { assetBase: slides.assetBase } : {}) }
      if ('create' in slides) {
        nodes.push(...glxWorkNodes(id, task.name, slides.create, manuscript, delivered))
        delivered = id + ':save-slides'
      } else {
        nodes.push({ id: id + ':slides', label: task.name + ' · 装配页面', kind: 'tool', needs: [delivered],
          call: { name: 'project.edit', input: { project: slides.project, firstPage: slides.firstPage, ...manuscript } } })
        delivered = id + ':slides'
        if (slides.save) {
          nodes.push({ id: id + ':save-slides', label: task.name + ' · 保存讲演', kind: 'tool', needs: [delivered],
            call: { name: 'file.save', input: { target: slides.project } } })
          delivered = id + ':save-slides'
        }
      }
    }
    if (task.check) nodes.push({ id: id + ':check', label: task.name + ' · 检查', kind: 'tool',
      needs: [delivered], call: task.check })
  }
  return { schemaVersion: 2, name: plan.name ?? '任务编排', nodes }
}

/** Only a named text product uses the terminal reply as its sealed artifact.
 * Persisted file workers retain their original delivery and publication contract. */
export function workflowTextProduct(node: Extract<WorkflowNode, { kind: 'worker' }>): string | undefined {
  const delegation = node.delegation
  return node.product?.format === 'text' && delegation && typeof delegation === 'object' && !Array.isArray(delegation)
    && delegation.delivery === 'text' ? node.product.file : undefined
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
  if (node.kind !== 'tool' || !['file.save', 'artifact.save'].includes(node.call.name) || node.when || node.needs?.length !== 1) return undefined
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
