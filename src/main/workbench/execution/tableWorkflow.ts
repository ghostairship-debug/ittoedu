import path from 'node:path'
import { csvRecords } from '../../../core/office/csvRecords'
import { tableMethod as method, documentMethod, tableWithPlan, tableWithPage, recordOfficeInstructions } from './recordOffice'
import { z } from 'zod'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { readPresetMaterial, type PresetRead, type PresetRun } from './presetMaterial'
import { workbookReference, type WorkbookMaterial } from './workbookBrief'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { OfficeCalculation, OfficeContentInspection } from '../../../shared/workbench/officeFiles'
import { studioMaterialViews, studioTargetFileSchema, workflowFileName } from '../../../shared/workbench/studioPlan'
import type { WorkflowMaterialInput } from '../../../shared/workbench/workflowDiscovery'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { workflowSaveNode, type WorkflowDefinition, type WorkflowNode } from '../../../shared/workbench/workflow'
import type { WorkflowComposition } from '../../../shared/workbench/workflowComposition'
import { prepareWorkflowTable, savedTableValues, workflowTableInstruction, type RecordSheet } from '../office/workflowTable'
import { prepareWorkflowDocument } from '../office/workflowDocument'
import { dataPageMethod as pageMethod, dataRange, dataRangeSchema, selectRecords } from '../office/workflowData'
import { briefRequest, briefTool, prepareWorkflowBrief } from '../office/workflowBrief'
import { compileSite, siteMethod, siteRequest, siteSave } from './dataSiteWorkflow'

export { tableTool, tableWorkflowHint } from './recordOffice'

type TableRun = PresetRun & { preset?: WorkbookMaterial & { versions: string[] } }
const briefMethod = 'builtin.brief@1'
const svgMethod = 'builtin.data-svg@1'
const pageId = 'table:page'
const authorId = 'table:formulas', createId = 'table:save'
const secondAuthor = 'table:companion', secondSave = 'table:publish'
// Some routers restate the request in the shared tool's plan field. The original
// user brief goes to the author verbatim. Only embed controls the source data.
const pageRequest = z.strictObject({ method: z.literal(pageMethod), targetFile: studioTargetFileSchema.optional(),
  embed: dataRange, sheet: z.string().min(1).optional(),
  plan: z.record(z.string(), z.string()).optional() })
const svgRequest = z.strictObject({ method: z.literal(svgMethod), targetFile: workflowFileName.regex(/\.svg$/i).optional(),
  embed: pageRequest.shape.embed.optional() })
const officeRequest = tableWithPage.extend({ embed: dataRange.optional() })

function recordSource(source: string, bytes: Uint8Array) {
  return /\.csv$/i.test(source) ? csvRecords(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function pageRows(text: string | RecordSheet, instruction?: string) {
  const table = prepareWorkflowTable(text, instruction)
  const row = table.rows?.[0]
  const keys = row && Object.keys(row)
  const rows = keys && table.rows?.every(item => Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item, k)))
    ? table.rows : undefined
  return { summary: table.schema, rows }
}

export async function prepareTableEntry(run: PresetRead, files?: AgentFileService) {
  const { version, bytes, source } = await readTable(run, files)
  const text = await recordSource(source, bytes)
  let input: ReturnType<typeof pageRows>
  try {
    input = pageRows(text, run.record.input.instruction)
  } catch (error) {
    if (typeof text !== 'string') throw error
    // Mixed notes and matrix data do not fit the record-oriented spreadsheet
    // entry. Keep that existing menu and its small schema unchanged for records.
    const brief = prepareWorkflowBrief(text)
    return { tool: briefTool, summary: '完整资料（每张表首行为表头）\n' + brief.schema, versions: [version] }
  }
  const { summary, rows } = input
  const csv = /\.csv$/i.test(source)
  const pageHint = rows ? '离线单页或交互应用用 builtin.data-page@1，只填 method、targetFile、embed。按用户原话编写交互、计算和本地保存，不填 plan。同版式按原顺序排成单张可编辑 SVG 用 builtin.data-svg@1，限制行列时也填 embed。多页网站（index.html 目录和每条一个 HTML）用 builtin.data-site@1，填 titleField 标题列和 plan，按指定列命名才加 slugField，默认自动编号。站点搜索及筛选值写入源码，限制发布范围时也填 embed。复杂脱敏、逐项绘图或其他交付请用通用工具。' : ''
  const tool: ModelToolDefinition = { name: 'workflow',
    description: pageHint + recordOfficeInstructions,
    inputSchema: z.toJSONSchema((rows ? tableWithPage.extend({ method: z.enum([method, documentMethod, pageMethod, svgMethod, siteMethod]),
      embed: dataRangeSchema.optional().describe('单页必填，SVG 和目录站点省略时使用全表。允许内嵌全表（含网页上临时筛选）填 "all"。限制交付数据时用 where 指定列与原值相等的条件，fields 列出允许写入的列。无法表达请用通用工具。'),
      targetFile: workflowFileName.optional().describe('仅用于单文件，含扩展名。多页站点省略此字段，直接生成 index.html 和相邻内页。'),
      plan: tableWithPlan.shape.plan.describe('多页站点必填 {"name":"站名","tag":"栏目","intro":"导语","paper":"#底色","ink":"#正文色","accent":"#强调色","grid":false,"serif":true,"mark":"180×112 SVG 内部图形，用 currentColor 不画字","list":{"列名":"短标签"},"detail":{"列名":"短标签"},"back":"返回文字"}。六位色，首页和内页按需列出字段，标题及原值自动填。可加 next 或 previous 循环链接文字、search 搜索列名数组、filters 精确筛选列名到标签对象。Excel 按公式说明。'),
      titleField: siteRequest.shape.titleField.optional(), slugField: siteRequest.shape.slugField })
      : tableWithPlan).omit({ shared: true })) as ModelToolDefinition['inputSchema'] }
  return { tool, summary: (csv ? 'CSV 原始字段均按文本读取，筛选值也用字符串。' : '') + '当前完整表结构，原始行由宿主直接导入。\n' + summary, versions: [version] }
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
  const quick = officeRequest.safeParse(input)
  if (!quick.success) return input
  const { method: use, targetFile, companionFile, shared, embed } = quick.data
  if (embed && !companionFile) throw new Error('embed 只用于指定网页发布范围，请同时提供网页文件名。')
  const goal = (key: string, file?: string) => ({
    goal: instruction, kind: key === pageMethod ? 'html' : key === method ? 'xlsx' : 'docx', use: key, targetFile: file,
  })
  const goals = [goal(use, targetFile)]
  if (companionFile) goals.push(goal(embed ? pageMethod : use === method ? documentMethod : method, companionFile))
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
  if (!source || !/\.(?:json|csv)$/i.test(source)) return
  const canonical = (file: string) => normalizeWorkspacePath(path.resolve(input.workspaceRoot ?? '.', file))
  if (input.boundReadPaths?.some(file => canonical(file) !== canonical(source))) return
  if (doc) {
    if (doc.selection?.length || doc.htmlReferences?.length || doc.glxSelection || doc.glxReferences?.length) return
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

async function readTable(run: PresetRead, files?: AgentFileService, pin?: Pick<Pin, 'source' | 'version'>, workbook = false) {
  const ref = tableReference(run.record.input, run.record.documentPaths)
    ?? (workbook || (pin && /\.xlsx$/i.test(pin.source)) ? workbookReference(run.record.input) : undefined)
  if (!ref)
    throw new Error('请在可写工作区引用一份完整数据表。')
  const source = await readPresetMaterial(run, files, ref.path)
  if ((ref.version && source.version !== ref.version) || (pin && (ref.path !== pin.source || source.version !== pin.version)))
    throw new Error('制作期间原始数据已变更，未保存过时的文件。')
  return { source: ref.path, version: source.version, bytes: source.bytes, ...(ref.documentId ? { documentId: ref.documentId } : {}) }
}

function officeSource(run: TableRun, path: string, version: string, bytes: Uint8Array, word: boolean) {
  if (!/\.xlsx$/i.test(path)) return recordSource(path, bytes)
  const preset = run.preset
  if (!preset?.workbookOffice || preset.versions[0] !== version)
    throw new Error('请重新固定一份仅有一张可见数据表的工作簿。')
  return preset.workbookOffice.records(word)
}

function prepare(source: string | RecordSheet, word: boolean, instruction?: string) {
  return word ? prepareWorkflowDocument(typeof source === 'string' ? source : JSON.stringify({ [source.name]: [source.columns, ...source.rows] }))
    : { ...prepareWorkflowTable(source, instruction), instruction: workflowTableInstruction }
}

export async function readSiteTable(run: TableRun, files?: AgentFileService, pin?: Pick<Pin, 'source' | 'version'>) {
  const { bytes, ...source } = await readTable(run, files, pin)
  return { source, readRows: async () => {
    const { rows } = pageRows(await recordSource(source.source, bytes))
    if (!rows) throw new Error('目录站点需要相同字段的记录数组。')
    return rows
  } }
}

/** The formula author needs field references. A writer summarizing records needs values too. */
export async function compileTableWorkflow(request: WorkflowComposition, run: TableRun, files?: AgentFileService,
  entry?: { input: unknown; callId: string; versions?: string[] }) {
  const { goals } = request
  if (goals.length === 1 && goals[0].use === siteMethod && goals[0].kind === 'html') {
    const { readRows, source } = await readSiteTable(run, files)
    if (source.version !== entry?.versions?.[0]) throw new Error('目录引用的原表已变更，请重新读取。')
    return compileSite(run, siteRequest.parse(entry.input), await readRows(), source, entry.callId)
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
  // Compile all requested carriers against one read. Range selection applies
  // only to the published page, not to the editable source records.
  const visual = goals.find(g => g.use === svgMethod || (g.kind === 'html' && g.use === pageMethod))
  const office = goals.filter(g => g !== visual)
  if (office.some(g => !(g.kind === 'docx' && g.use === documentMethod || g.kind === 'xlsx' && g.use === method))
    || new Set(office.map(g => g.kind)).size !== office.length)
    throw new Error('请为 Word 或 Excel 新建目标选择对应方法，每种最多一件。')
  const svg = visual?.use === svgMethod
  const book = !svg && !!workbookReference(run.record.input)
  const { bytes, ...source } = await readTable(run, files, undefined, book)
  const quick = officeRequest.safeParse(entry?.input).data
  const definition: WorkflowDefinition = { schemaVersion: 2, name: '数据交付', nodes: [] }
  const bindings = new Map<string, WorkflowMaterialInput[]>()
  if (visual) {
    const preset = (svg ? svgRequest : pageRequest).safeParse(office.length
      ? { method: pageMethod, targetFile: visual.targetFile, embed: quick?.embed } : entry?.input)
    if (source.version !== entry?.versions?.[0] || !preset.success)
      throw new Error('请核对当前数据源的版本与输出文件名。')
    const sheet = 'sheet' in preset.data ? preset.data.sheet : undefined
    if (sheet && !book) throw new Error('仅工作簿使用 sheet。')
    const records = !book ? pageRows(await recordSource(source.source, bytes)).rows : undefined
    const rows = records ? selectRecords(records, preset.data.embed)
      : book && preset.data.embed ? run.preset?.workbookPage?.(sheet, preset.data.embed) : undefined
    if (!rows?.length) throw new Error('数据需为相同字段的记录数组或当前工作簿中的表格。')
    // Keep user keys out of the workflow expression language. Only the host
    // opens this field, the isolated model receives a sample.
    const bound: WorkflowMaterialInput[] = [{ slot: pageId, id: pageId, workbook: source.source, sourceVersion: source.version,
      fields: { json: JSON.stringify(rows) } }]
    const label = svg ? '设计数据图' : '制作互动网页'
    const product = { file: preset.data.targetFile ?? (svg ? '设计.svg' : 'index.html'), format: 'text' as const,
      ...(!svg && { portableHtml: true as const }) }
    bindings.set(pageId, bound)
    definition.name = svg ? '数据矢量图' : office.length ? '同源数据交付' : '数据互动网页'
    definition.nodes.push(
      { id: pageId, kind: 'worker', label, task: office.length ? '只负责互动网页。\n' + visual.goal : run.record.input.instruction, singlePass: true,
        inputs: { materials: studioMaterialViews(bound, true) }, product, delegation: { delivery: 'text' } },
      workflowSaveNode(pageId, label, product),
    )
  }
  const paired = office.length === 2
  const plan = quick?.plan
  if (plan && !office.some(g => g.kind === 'xlsx')) throw new Error('公式方案需要工作簿目标。')
  if (plan && entry?.versions?.[0] !== source.version) throw new Error('未核实公式对应的原稿版本，请重新读取。')
  if (!visual) definition.name = paired ? '制表与成文' : goals[0].kind === 'docx' ? '表格成文' : '数据制表'
  for (const [index, goal] of office.entries()) {
    const word = goal.kind === 'docx'
    const name = goal.targetFile ?? (word ? '文稿.docx' : '数据.xlsx')
    const author = index ? secondAuthor : authorId, save = index ? secondSave : createId
    if (plan && !word) {
      definition.nodes.push({ id: save, kind: 'tool', label: '生成工作簿', call: { name: 'office.create',
        input: { table: { ...source, name, kind: goal.kind }, author: { text: JSON.stringify(plan) } } } })
      continue
    }
    const data = await officeSource(run, source.source, source.version, bytes, word)
    const { schema, instruction } = prepare(data, word, run.record.input.instruction)
    const fromWorkbook = word && paired && !!plan
    const role = paired ? word ? (fromWorkbook
      ? '只负责 Word。上游是已保存 Excel 的实算数据，首行为表头。直接用实算值，error 表示未算出，勿推测或当零。逐项核对时保留列名，让读者能逐行对照对象和数值，明确下一步行动。'
      : '只负责 Word，按原表自行核算。') + '仅原封不动的原表用 source。增列或筛选时，直接交一张含所需列的 {"type":"table","rows":[["文字"]]}。'
      : '只负责 Excel，另有节点制作 Word。' : visual ? (word ? '只负责 Word。' : '只负责 Excel。') : undefined
    definition.nodes.push(
      { id: author, kind: 'worker', label: word ? '撰写正文' : '编写公式', singlePass: true, delegation: { delivery: 'text' },
        ...(fromWorkbook && { needs: [index ? createId : secondSave] }),
        task: [run.record.input.instruction, request.shared, goal.goal, role, instruction, fromWorkbook ? undefined : schema]
          .filter((part, i, all) => part && all.indexOf(part) === i).join('\n') },
      { id: save, kind: 'tool', label: word ? '排版并保存文稿' : '生成工作簿', needs: [author], call: { name: 'office.create',
        input: { table: { ...source, name, kind: goal.kind }, author: { $ref: { node: author, path: ['data'] } } } } },
    )
  }
  return { status: 'ready' as const, definition, bindings: bindings.size ? bindings : undefined }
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
  const word = pin.kind === 'docx'
  const material = pin.kind === 'pptx' ? workbook ?? prepareWorkflowBrief(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    : prepare(await officeSource(run, pin.source, pin.version, bytes, word), word)
  const { operation: _operation, ...content } = material.create(author.text)
  if (content.format === 'xlsx') run.preset?.workbookOffice?.applyFormats(content.sheets[0])
  return { name: 'office.create', input: { name: pin.name, content } }
}

export function pageTableSource(record: ExecutionRunRecord) {
  const author = record.workflow?.definition.nodes.find(n => n.id === pageId)
  if (author?.kind !== 'worker' || !author.singlePass) return
  const input = author.inputs as { materials?: WorkflowMaterialInput[] } | undefined
  const version = input?.materials?.[0]?.sourceVersion
  const ref = tableReference(record.input, record.documentPaths) ?? workbookReference(record.input)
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
  if (pin && !pin.documentId) {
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
