import path from 'node:path'
import { z } from 'zod'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { readPresetMaterial, type PresetRead, type PresetRun } from './presetMaterial'
import { workbookReference } from './workbookBrief'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { OfficeCalculation, OfficeContentInspection } from '../../../shared/workbench/officeFiles'
import { studioMaterialViews, studioTargetFileSchema, workflowFileName } from '../../../shared/workbench/studioPlan'
import type { WorkflowMaterialInput } from '../../../shared/workbench/workflowDiscovery'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { workflowSaveNode, type WorkflowDefinition, type WorkflowNode } from '../../../shared/workbench/workflow'
import type { WorkflowComposition } from '../../../shared/workbench/workflowComposition'
import { prepareWorkflowTable, savedTableValues, workflowTableInstruction } from '../office/workflowTable'
import { prepareWorkflowDocument } from '../office/workflowDocument'
import { briefRequest, briefTool, prepareWorkflowBrief } from '../office/workflowBrief'
import { compileSite, siteMethod, siteRequest, siteSave } from './dataSiteWorkflow'

type TableRun = PresetRun & { preset?: { workbookBrief?: ReturnType<typeof prepareWorkflowBrief>; versions: string[] } }
const method = 'builtin.table@1'
const documentMethod = 'builtin.document@1'
const briefMethod = 'builtin.brief@1'
const pageMethod = 'builtin.data-page@1'
const svgMethod = 'builtin.data-svg@1'
const pageId = 'table:page'
const authorId = 'table:formulas', createId = 'table:save'
const secondAuthor = 'table:companion', secondSave = 'table:publish'
const tableDescription = '仅在用户要求用当前 JSON 新建以下文件时直接调用。系统自动读全表及未保存的修改，按原话完成分析和制作，无需先 file.read。Word 摘要、可编辑原表与打印排版用 builtin.document@1。Excel 原表导入、公式、冻结和筛选用 builtin.table@1。'
export const tableWorkflowHint = tableDescription + '每个文件提交一项 goals，kind 选 xlsx 或 docx，use 填对应方法。两种文件可各做一件。'
const quickTable = z.strictObject({ method: z.enum([method, documentMethod]), targetFile: studioTargetFileSchema.optional(),
  companionFile: studioTargetFileSchema.optional().describe('同时要求 Excel 和 Word 时填另一种文件名。'),
  shared: z.string().trim().optional().describe('仅补充本轮未写出的前文要求。') })

// Avoid publishing the full composition schema just to select one method.
export function tableTool(history: boolean): ModelToolDefinition {
  const schema = history ? quickTable : quickTable.omit({ shared: true })
  return { name: 'workflow', description: tableDescription,
    inputSchema: z.toJSONSchema(schema) as ModelToolDefinition['inputSchema'] }
}
const tableWithPlan = quickTable.extend({ plan: z.record(z.string(), z.unknown()).optional() })
const pageData = z.union([z.literal('all'), z.strictObject({
  where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  fields: z.array(z.string()).min(1).optional(),
}).refine(v => !!v.fields || !!v.where && Object.keys(v.where).length > 0)])
// Some routers restate the request in the shared tool's plan field. The original
// user brief goes to the author verbatim. Only embed controls the source data.
const pageRequest = z.strictObject({ method: z.literal(pageMethod), targetFile: studioTargetFileSchema.optional(),
  // Keep the original JSON after validation. Rebuilding a record with z.record
  // drops a literal "__proto__" column and can silently widen a filter.
  embed: z.custom<z.infer<typeof pageData>>(v => pageData.safeParse(v).success),
  plan: z.record(z.string(), z.string()).optional() })
const svgRequest = z.strictObject({ method: z.literal(svgMethod), targetFile: workflowFileName.regex(/\.svg$/i).optional(),
  embed: pageRequest.shape.embed.optional() })

function pageRows(bytes: Uint8Array, instruction?: string) {
  const table = prepareWorkflowTable(new TextDecoder('utf-8', { fatal: true }).decode(bytes), instruction)
  const row = table.rows?.[0]
  const keys = row && Object.keys(row)
  const rows = keys && table.rows?.every(item => Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item, k)))
    ? table.rows : undefined
  return { summary: table.schema, rows }
}

export async function prepareTableEntry(run: PresetRead, files?: AgentFileService) {
  const { version, bytes } = await readTable(run, files)
  let input: ReturnType<typeof pageRows>
  try {
    input = pageRows(bytes, run.record.input.instruction)
  } catch {
    // Mixed notes and matrix data do not fit the record-oriented spreadsheet
    // entry. Keep that existing menu and its small schema unchanged for records.
    const brief = prepareWorkflowBrief(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return { tool: briefTool, summary: '完整资料（每张表首行为表头）\n' + brief.schema, versions: [version] }
  }
  const { summary, rows } = input
  const pageHint = rows ? '离线单页或交互应用用 builtin.data-page@1，只填 method、targetFile、embed。按用户原话编写交互、计算和本地保存，不填 plan。同版式按原顺序排成单张可编辑 SVG 用 builtin.data-svg@1，限制行列时也填 embed。多页网站（index.html 目录和每条一个 HTML）用 builtin.data-site@1，填 titleField 标题列和 plan，按指定列命名才加 slugField，默认自动编号。站点搜索及筛选值写入源码。复杂脱敏、逐项绘图或其他交付请用通用工具。' : ''
  const tool: ModelToolDefinition = { name: 'workflow',
    description: pageHint + tableDescription + 'Word 作者会自行读取全表并按原话合并统计、核算和排版，只需文件名。双件加 companionFile。Word 要用 Excel 计算结果时在同一次调用交公式 plan，软件先存表再交实算值给 Word。两件独立时省略 plan。Excel 自动导入原列和类型、设置表头与列宽。单做 Excel 或联动时按表头交 plan，如 {"表名":{"add":{"新列":"=B2*C2"},"format":{"原列名":"0.00","新列":"0.00"}}}。第2行英文公式依次加列填至末行，四舍五入用 ROUND。跨行汇总按实际首末行用 $ 锁定范围，避免整列引用。format 要覆盖所有要求的原列和新增列。无需计算和格式填 {}。',
    inputSchema: z.toJSONSchema((rows ? tableWithPlan.extend({ method: z.enum([method, documentMethod, pageMethod, svgMethod, siteMethod]),
      embed: pageData.optional().describe('单页必填，SVG 省略时使用全表。允许内嵌全表（含网页上临时筛选）填 "all"。限制交付数据时用 where 指定列与原值相等的条件，fields 列出允许写入的列。无法表达请用通用工具。'),
      targetFile: workflowFileName.optional().describe('仅用于单文件，含扩展名。多页站点省略此字段，直接生成 index.html 和相邻内页。'),
      plan: tableWithPlan.shape.plan.describe('多页站点必填 {"name":"站名","tag":"栏目","intro":"导语","paper":"#底色","ink":"#正文色","accent":"#强调色","grid":false,"serif":true,"mark":"180×112 SVG 内部图形，用 currentColor 不画字","list":{"列名":"短标签"},"detail":{"列名":"短标签"},"back":"返回文字"}。六位色，首页和内页按需列出字段，标题及原值自动填。可加 next 或 previous 循环链接文字、search 搜索列名数组、filters 精确筛选列名到标签对象。Excel 按公式说明。'),
      titleField: siteRequest.shape.titleField.optional(), slugField: siteRequest.shape.slugField })
      : tableWithPlan).omit({ shared: true })) as ModelToolDefinition['inputSchema'] }
  return { tool, summary: '当前完整表结构，原始行由宿主直接导入。\n' + summary, versions: [version] }
}
export function expandTableRequest(input: unknown, instruction: string) {
  if (typeof input === 'object' && input && 'method' in input && input.method === siteMethod) {
    if (!siteRequest.safeParse(input).success)
      throw new Error('多页站点首页固定为 index.html。请传 method、titleField、plan 和可选的 slugField。其他路径请用通用工具。')
    return { goals: [{ goal: instruction, kind: 'html', use: siteMethod }] }
  }
  const brief = briefRequest.safeParse(input)
  if (brief.success) return { goals: [{ goal: instruction, kind: 'pptx', use: briefMethod, targetFile: brief.data.targetFile }] }
  // The studio canvas has no SVG node. Keep its file name on the preset request.
  if (svgRequest.safeParse(input).success) return { goals: [{ goal: instruction, use: svgMethod }] }
  const page = pageRequest.safeParse(input)
  if (page.success) return { goals: [{ goal: instruction, kind: 'html', use: pageMethod, targetFile: page.data.targetFile }] }
  if (typeof input === 'object' && input && 'method' in input && input.method === pageMethod)
    throw new Error('单页只需 method、targetFile 和 embed，省略 plan。允许内嵌全表用 embed:"all"，部分记录或列用 embed 对象中的 where 或 fields。')
  const quick = tableWithPlan.safeParse(input)
  if (!quick.success) return input
  const { method: use, targetFile, companionFile, shared } = quick.data
  const goal = (key: string, file?: string) => ({
    goal: instruction, kind: key === method ? 'xlsx' : 'docx', use: key, targetFile: file,
  })
  const goals = [goal(use, targetFile)]
  if (companionFile) goals.push(goal(use === method ? documentMethod : method, companionFile))
  return { goals, shared: shared || undefined }
}

/** The composer represents an open text file as a document, never infer selection from open tabs. */
export function tableReference(input: ExecutionStart, paths?: ExecutionRunRecord['documentPaths']) {
  const { fileContext, documents } = input
  if (fileContext?.officeCard || input.inputContext?.attachments.length || input.materials) return
  const refs = fileContext?.references ?? []
  if (documents.length + refs.length !== 1) return
  const doc = documents[0]
  const source = doc ? paths?.[doc.documentId] : refs[0].path
  if (!source || !/\.json$/i.test(source)) return
  const canonical = (file: string) => normalizeWorkspacePath(path.resolve(input.workspaceRoot ?? '.', file))
  if (input.boundReadPaths?.some(file => canonical(file) !== canonical(source))) return
  if (doc) {
    if (doc.selection?.length || doc.glxSelection || doc.glxReferences?.length) return
    const version = doc.epoch && doc.revision !== undefined
      ? sourceDocumentVersion({ documentId: doc.documentId, epoch: doc.epoch, revision: doc.revision }) : undefined
    return { path: source, documentId: doc.documentId, version }
  }
  const ref = refs[0]
  if (ref.scope === 'file' && !ref.focus)
    return { path: ref.path, version: ref.fileVersion }
}

export function requestsTable(input: WorkflowComposition) {
  return input.goals.some(goal => goal.use === method || goal.use === documentMethod || goal.use === pageMethod || goal.use === svgMethod || goal.use === briefMethod || goal.use === siteMethod)
}
const pinSchema = z.strictObject({ source: z.string(), version: z.string().min(1), name: z.string(),
  documentId: z.string().optional(), kind: z.enum(['docx', 'xlsx', 'pptx']).optional() })
type Pin = z.infer<typeof pinSchema>

async function readTable(run: PresetRead, files?: AgentFileService, pin?: Pick<Pin, 'source' | 'version' | 'kind'>, brief = false) {
  const ref = tableReference(run.record.input, run.record.documentPaths)
    ?? (brief || pin?.kind === 'pptx' ? workbookReference(run.record.input) : undefined)
  if (!ref)
    throw new Error('请在可写工作区引用一份完整 JSON 表格。')
  const source = await readPresetMaterial(run, files, ref.path)
  if ((ref.version && source.version !== ref.version) || (pin && (ref.path !== pin.source || source.version !== pin.version)))
    throw new Error('制作期间原始数据已变更，未保存过时的文件。')
  return { source: ref.path, version: source.version, bytes: source.bytes, ...(ref.documentId ? { documentId: ref.documentId } : {}) }
}

function prepare(bytes: Uint8Array, word: boolean, instruction?: string) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  return word ? prepareWorkflowDocument(source)
    : { ...prepareWorkflowTable(source, instruction), instruction: workflowTableInstruction }
}

export async function readSiteTable(run: TableRun, files?: AgentFileService, pin?: Pick<Pin, 'source' | 'version'>) {
  const { bytes, ...source } = await readTable(run, files, pin)
  const { rows } = pageRows(bytes)
  if (!rows) throw new Error('目录站点需要相同字段的记录数组。')
  return { rows, source }
}

// Project before sampling or computing aggregates for either author.
function pageRecords(rows: NonNullable<ReturnType<typeof pageRows>['rows']>, embed: z.infer<typeof pageData>) {
  if (embed === 'all') return rows
  const { where = {}, fields } = embed
  const conditions = Object.entries(where)
  if ([...Object.keys(where), ...(fields ?? [])].some(key => !Object.hasOwn(rows[0], key)))
    throw new Error('请按原表列名指定筛选条件和保留字段。')
  const selected = rows.filter(row => conditions.every(([key, value]) => row[key] === value))
  if (!selected.length) throw new Error('指定条件没有匹配的记录，请核对原表的字段值和类型。')
  return fields ? selected.map(row => Object.fromEntries(fields.map(key => [key, row[key]]))) : selected
}

/** The formula author needs field references. A writer summarizing records needs values too. */
export async function compileTableWorkflow(request: WorkflowComposition, run: TableRun, files?: AgentFileService,
  entry?: { input: unknown; callId: string; versions?: string[] }) {
  const { goals } = request
  if (goals.length === 1 && goals[0].use === siteMethod && goals[0].kind === 'html') {
    const { rows, source } = await readSiteTable(run, files)
    if (source.version !== entry?.versions?.[0]) throw new Error('目录引用的原表已变更，请重新读取。')
    return compileSite(run, siteRequest.parse(entry.input), rows, source, entry.callId)
  }
  if (goals.length === 1 && goals[0].use === briefMethod && goals[0].kind === 'pptx') {
    const { version, source, documentId } = await readTable(run, files, undefined, true)
    if (version !== entry?.versions?.[0]) throw new Error('演示稿引用的资料已变更，请重新读取。')
    const brief = briefRequest.parse(entry.input)
    const name = brief.targetFile ?? '简报.pptx'
    const definition: WorkflowDefinition = { name: '资料简报', schemaVersion: 2, nodes: [
      { id: createId, kind: 'tool', label: '排版并保存演示文稿', call: { name: 'office.create',
        input: { table: { source, version, name, kind: 'pptx', ...(documentId && { documentId }) },
          author: { text: JSON.stringify(brief.slides) } } } },
    ] }
    return { status: 'ready' as const, definition, bindings: undefined }
  }
  const svg = goals[0].use === svgMethod
  if (goals.length === 1 && (svg || goals[0].kind === 'html' && goals[0].use === pageMethod)) {
    const { bytes, version, source } = await readTable(run, files)
    const preset = (svg ? svgRequest : pageRequest).safeParse(entry?.input)
    if (version !== entry?.versions?.[0] || !preset.success)
      throw new Error('请引用当前完整的 JSON 数组，并确认输出文件名。')
    const { rows } = pageRows(bytes)
    if (!rows) throw new Error('数据需为相同字段的记录数组。')
    // Keep user keys out of the workflow expression language. Only the host
    // opens this field, the isolated model receives a sample.
    const bound: WorkflowMaterialInput[] = [{ slot: pageId, id: pageId, workbook: source, sourceVersion: version,
      fields: { json: JSON.stringify(pageRecords(rows, preset.data.embed ?? 'all')) } }]
    const label = svg ? '设计数据图' : '制作互动网页'
    const product = { file: preset.data.targetFile ?? (svg ? '设计.svg' : 'index.html'), format: 'text' as const,
      ...(!svg && { portableHtml: true as const }) }
    const definition: WorkflowDefinition = { name: svg ? '数据矢量图' : '数据互动网页', schemaVersion: 2, nodes: [
      { id: pageId, kind: 'worker', label, task: run.record.input.instruction, singlePass: true,
        inputs: { materials: studioMaterialViews(bound, true) }, product, delegation: { delivery: 'text' } },
      workflowSaveNode(pageId, label, product),
    ] }
    return { status: 'ready' as const, definition, bindings: new Map([[pageId, bound]]) }
  }
  if (goals.some(g => !(g.kind === 'docx' && g.use === documentMethod || g.kind === 'xlsx' && g.use === method))
    || new Set(goals.map(g => g.kind)).size !== goals.length)
    throw new Error('请为 Word 或 Excel 新建目标选择对应方法，每种最多一件。')
  const { bytes, ...source } = await readTable(run, files)
  const paired = goals.length === 2
  const plan = tableWithPlan.safeParse(entry?.input).data?.plan
  if (plan && !goals.some(g => g.kind === 'xlsx')) throw new Error('公式方案需要工作簿目标。')
  if (plan && entry?.versions?.[0] !== source.version) throw new Error('未核实公式对应的原稿版本，请重新读取。')
  const definition: WorkflowDefinition = {
    name: paired ? '制表与成文' : goals[0].kind === 'docx' ? '表格成文' : '数据制表', schemaVersion: 2, nodes: [],
  }
  for (const [index, goal] of goals.entries()) {
    const word = goal.kind === 'docx'
    const name = goal.targetFile ?? (word ? '文稿.docx' : '数据.xlsx')
    const author = index ? secondAuthor : authorId, save = index ? secondSave : createId
    if (plan && !word) {
      definition.nodes.push({ id: save, kind: 'tool', label: '生成工作簿', call: { name: 'office.create',
        input: { table: { ...source, name, kind: goal.kind }, author: { text: JSON.stringify(plan) } } } })
      continue
    }
    const { schema, instruction } = prepare(bytes, word, run.record.input.instruction)
    const fromWorkbook = word && paired && !!plan
    const role = paired ? word ? (fromWorkbook
      ? '只负责 Word。上游是已保存 Excel 的实算数据，首行为表头。直接用实算值，error 表示未算出，勿推测或当零。逐项核对时保留列名，让读者能逐行对照对象和数值，明确下一步行动。'
      : '只负责 Word，按原表自行核算。') + '仅原封不动的原表用 source。增列或筛选时，直接交一张含所需列的 {"type":"table","rows":[["文字"]]}。'
      : '只负责 Excel，另有节点制作 Word。' : undefined
    definition.nodes.push(
      { id: author, kind: 'worker', label: word ? '撰写正文' : '编写公式', singlePass: true, delegation: { delivery: 'text' },
        ...(fromWorkbook && { needs: [index ? createId : secondSave] }),
        task: [run.record.input.instruction, request.shared, goal.goal, role, instruction, fromWorkbook ? undefined : schema]
          .filter((part, i, all) => part && all.indexOf(part) === i).join('\n') },
      { id: save, kind: 'tool', label: word ? '排版并保存文稿' : '生成工作簿', needs: [author], call: { name: 'office.create',
        input: { table: { ...source, name, kind: goal.kind }, author: { $ref: { node: author, path: ['data'] } } } } },
    )
  }
  return { status: 'ready' as const, definition, bindings: undefined }
}

function tablePin(node?: WorkflowNode) {
  if (!node || (node.id !== createId && node.id !== secondSave) || node.kind !== 'tool' || node.call.name !== 'office.create') return
  const pin = pinSchema.safeParse((node.call.input as { table?: unknown } | null)?.table).data
  if (!node.needs?.length) return pin?.kind === 'xlsx' || pin?.kind === 'pptx' ? pin : undefined
  if (node.needs.length === 1 && node.needs[0] === (node.id === createId ? authorId : secondAuthor)) return pin
}

/** Only the built-in paired author consumes this receipt as data. Other workers
 * and explicit references retain the ordinary tool result. */
export function tableAuthorInput(id: string, upstream: WorkflowNode, result: unknown) {
  if (id !== authorId && id !== secondAuthor) return result
  const pin = tablePin(upstream)
  if (pin?.kind !== 'xlsx') return result
  const receipt = savedTable(upstream, result)
  const data = (result as { data?: { inspection?: OfficeContentInspection; calculation?: OfficeCalculation } })?.data
  if (!receipt || data?.inspection?.format !== 'xlsx') throw new Error('未读回本次保存的工作簿，无法按计算结果成文。')
  return { kind: 'saved-table', data: { tables: savedTableValues(data.inspection, data.calculation),
    ...(receipt.issues.length && { issues: receipt.issues }) } }
}

export async function composeTableCall(node: WorkflowNode, call: ModelToolCall, run: TableRun, files?: AgentFileService) {
  const pin = tablePin(node)
  if (!pin) return call
  const { author } = call.input as { author?: { text?: string; nextOffset?: number; truncated?: boolean; candidateComplete?: boolean } }
  if (!author?.text || author.nextOffset !== undefined || author.truncated || author.candidateComplete === false)
    throw new Error('未收到完整方案，未写入文件。')
  const { bytes } = await readTable(run, files, pin)
  // Reuse the visible values sent on this run. Recalculating a volatile
  // formula again could put different numbers into the finished chart.
  const workbook = run.preset?.workbookBrief
  if (pin.kind === 'pptx' && /\.xlsx$/i.test(pin.source) && (!workbook || run.preset?.versions[0] !== pin.version))
    throw new Error('请重新读取工作簿，确认制作时的单元格读数。')
  const material = pin.kind === 'pptx' ? workbook ?? prepareWorkflowBrief(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    : prepare(bytes, pin.kind === 'docx')
  const { operation: _operation, ...content } = material.create(author.text)
  return { name: 'office.create', input: { name: pin.name, content } }
}

export function pageTableSource(record: ExecutionRunRecord) {
  const author = record.workflow?.definition.nodes.find(n => n.id === pageId)
  if (author?.kind !== 'worker' || !author.singlePass) return
  const input = author.inputs as { materials?: WorkflowMaterialInput[] } | undefined
  const version = input?.materials?.[0]?.sourceVersion
  const ref = tableReference(record.input, record.documentPaths)
  if (ref && version) return { source: ref.path, version, documentId: ref.documentId }
}

/** A user can edit the data while the ordinary approval dialog is open. */
export async function recheckTableSource(run: TableRun, callId: string, files?: AgentFileService) {
  const state = run.record.workflow
  if (!state) return
  const node = state.definition.nodes.find(n => state.nodes[n.id]?.callId === callId)
  const pin = node?.id === pageId + ':save' ? pageTableSource(run.record) : tablePin(node)
  if (pin) await readTable(run, files, pin)
}

export async function tableSourceChanged(run: TableRun, snapshot: (id: string) => DocumentSnapshot, files?: AgentFileService) {
  const { record } = run
  const pin = siteSave(record.workflow?.definition.nodes[0]) ?? pageTableSource(record)
    ?? tablePin(record.workflow?.definition.nodes.find(n => n.id === createId))
  if (pin && 'kind' in pin && pin.kind === 'pptx' && /\.xlsx$/i.test(pin.source)) {
    try { await readTable(run, files, pin); return false }
    catch { return true }
  }
  if (!pin?.documentId) return false
  try { return sourceDocumentVersion(snapshot(pin.documentId)) !== pin.version }
  catch { return true }
}

export function savedTable(node: WorkflowNode, output: unknown) {
  const pin = tablePin(node)
  if (!pin) return
  type Diagnostic = { message: string; location?: string }
  const receipt = output as { kind?: string; data?: { status?: string; saved?: boolean; path?: string
    diagnostics?: Diagnostic[]; inspection?: { diagnostics?: Diagnostic[] } } } | undefined
  const data = receipt?.data
  if (receipt?.kind !== 'read' || data?.status !== 'saved' || !data.saved || !data.path || path.basename(data.path) !== pin.name) return
  const issues = [...data.diagnostics ?? [], ...data.inspection?.diagnostics ?? []]
    .map(d => [d.location, d.message].filter(Boolean).join(' '))
  return { ...pin, issues: [...new Set(issues)] }
}
