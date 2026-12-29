import { createHash } from 'node:crypto'
import path from 'node:path'
import { sourceDocumentVersion } from '../../../shared/workbench/document'
import { pageTableSource, savedTable } from './tableWorkflow'
import { workbookReference } from './workbookBrief'
import { savedPdf } from './pdfWorkflow'
import { imageReference, savedImageExport } from './imageExportWorkflow'
import { siteSave } from './dataSiteWorkflow'
import { workflowMaterialPin } from './workspaceWorkflowMaterials'
import { sourceVersionAt } from './sourceContext'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { extractHtmlResources } from '../../../core/htmlImport/extractHtmlResources'
import { pageSource } from '../../../shared/html/htmlReplyCandidates'
import type { ExecutionRunRecord } from '../../../shared/workbench/execution'
import type { PreparedTaskSource } from '../../../shared/workbench/toolPorts'
import type { WorkflowNode } from '../../../shared/workbench/workflow'
import { studioMaterialViews } from '../../../shared/workbench/studioPlan'
import { materialBindingSchema, materialHandoffSchema, materialSources, type ConsumedMaterialRecord,
  type MaterialBinding, type MaterialHandoff } from '../../../shared/workbench/studioMaterials'
import type { DelegationJobSnapshot } from '../delegation/DelegationJobService'
import { getImageDecoder } from '../imageDecoder'
import { OfficePackage } from '../office/officePackage'
import { address, inspectXlsx } from '../office/xlsxContent'
import { assemblePageAssets } from './pageAssetAssembly'
import { containsPrivateMaterial, hasMaterialPlaceholder, pageTargets, unsafeContent } from './materialPageChecks'

export type { ConsumedMaterialRecord } from '../../../shared/workbench/studioMaterials'

type Admitted = Extract<MaterialHandoff, { allowed: true }>
type Worker = Extract<WorkflowNode, { kind: 'worker' }>
const targetLocators = { date: '#event-date', remaining: '#remaining' }
const roles = ['background', 'character'] as const
const publicHeaders = new Set(['场次', '日期', '容量', '已报', '余位'])
const privateHeaders = ['内部备注', '联系人电话']
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const denied = (reasons: string[], sources: string[] = []): MaterialHandoff =>
  ({ allowed: false, reasons: [...new Set(reasons)], consumedMaterials: [], sources })

interface Pending {
  selection?: unknown
  attachments?: readonly unknown[]
  references?: readonly unknown[]
  steering?: readonly unknown[]
}
function pendingReasons(input: Pending) {
  const reasons: string[] = []
  if (Array.isArray(input.selection) ? input.selection.length : input.selection) reasons.push('选区未处理')
  if (input.attachments?.length) reasons.push('附件未处理')
  if (input.references?.length) reasons.push('额外文件引用未处理')
  if (input.steering?.length) reasons.push('用户指令已调整')
  return reasons
}

function outstanding(record: ExecutionRunRecord, sources: readonly { source: string; sourceVersion: string }[]) {
  const { input } = record
  const references = input.fileContext?.references.filter(item => item.scope !== 'file' || item.focus
    || item.bindingVersion !== undefined || !sources.some(s => s.source === item.path && (!item.fileVersion || s.sourceVersion === item.fileVersion)))
  const reasons = pendingReasons({ attachments: input.inputContext?.attachments, references, steering: record.steering,
    selection: input.fileContext?.officeCard || input.documents.some(d => d.pinned || d.selection?.length || d.htmlReferences?.length || d.glxSelection || d.glxReferences?.length) })
  if (input.materials) reasons.push('课程材料未处理')
  return reasons
}

/** The original run owns the source grant. No paths, versions or bytes from shared prose are accepted. */
export function isolatedMaterials(record: ExecutionRunRecord, node: Worker) {
  const plan = node.materialHandoff
  if (!plan?.allowed) return plan
  const reasons = outstanding(record, [...plan.binding.images, plan.binding.projection])
  if (node.needs?.length || node.inputs !== undefined) reasons.push('上游引用未处理，目录清单不能替代读表')
  return reasons.length ? denied(reasons, materialSources(plan)) : plan
}

// These flags describe incomplete source reads, not part of a public field projection.
const readFlags = z.object({ truncated: z.boolean().optional(), paginated: z.boolean().optional(),
  opaque: z.boolean().optional(), needsCropReview: z.boolean().optional(), nextOffset: z.number().optional(),
  nextCursor: z.string().optional() })
function completePart(value: unknown, reasons: string[]) {
  const flags = readFlags.safeParse(value)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  if (!flags.success) for (const issue of flags.error.issues)
    reasons.push('材料标记 ' + issue.path.join('.') + ' 类型无效')
  const { truncated, paginated, opaque, needsCropReview, nextOffset, nextCursor } = value as Record<string, unknown>
  if (truncated === true) reasons.push('材料摘要已截断')
  if (paginated === true || typeof nextOffset === 'number' || typeof nextCursor === 'string') reasons.push('材料分页未读完')
  if (opaque === true) reasons.push('不透明原件未解析')
  if (needsCropReview === true) reasons.push('图片需要裁切观察')
  return Object.fromEntries(Object.entries(value as object).filter(([key]) => !Object.hasOwn(readFlags.shape, key)))
}

function workbookView(source: PreparedTaskSource) {
  const privateValues = new Set(privateHeaders)
  const sheets = inspectXlsx(new OfficePackage(source.bytes)).sheets.map(sheet => {
    const cells = sheet.cells.map(cell => ({ ...cell, ...address(cell.cell) }))
    const columns = new Set(cells.filter(c => c.row === 1 && publicHeaders.has(String(c.value))).map(c => c.column))
    for (const cell of cells) if (!columns.has(cell.column) && cell.value != null && cell.value !== '')
      privateValues.add(String(cell.value))
    return { name: sheet.name, cells, columns }
  })
  return { sheets, privateTokens: [...privateValues] }
}

/** Match one key in the original parsed sheet. A cached formula result alone cannot prove the subtraction. */
function readProjection(book: ReturnType<typeof workbookView>, projection: MaterialBinding['projection']) {
  const sheet = book.sheets.find(item => item.name === projection.sheet)
  if (!sheet) throw new Error('工作表未解析')
  const { cells } = sheet
  const headers = cells.filter(cell => cell.row === 1)
  function column(name: string) {
    const matches = headers.filter(h => h.value === name)
    if (matches.length !== 1) throw new Error('读表字段缺失或重复')
    return matches[0].column
  }
  const key = column(projection.keyColumn)
  const rows = cells.filter(c => c.column === key && c.row > 1 && c.value === projection.keyValue)
  if (rows.length !== 1) throw new Error('读表场次不唯一')
  if (rows[0].formula !== undefined) throw new Error('读表场次不是静态值')
  const row = cells.filter(c => c.row === rows[0].row)
  function get(name: string) {
    const index = column(name)
    const cell = row.find(c => c.column === index)
    if (!cell) throw new Error('读表字段不完整')
    return cell
  }
  const date = get('日期'), capacity = get('容量'), registered = get('已报'), remaining = get('余位')
  const fields = projection.fields
  if (date.formula || capacity.formula || registered.formula || date.value !== fields.date
    || capacity.value !== fields.capacity || registered.value !== fields.registered
    || fields.capacity - fields.registered !== fields.remaining
    || remaining.value !== fields.remaining
    || remaining.formula && remaining.formula.replace(/^=|\$|\s/g, '').toUpperCase() !== capacity.cell + '-' + registered.cell)
    throw new Error('读表字段或计算结果不一致')
}

/** Reconstruct the evidence from the compiled slots, independently of the three recorded copies. */
function bindingRecords({ images, projection }: MaterialBinding): ConsumedMaterialRecord[] | undefined {
  if (images.length !== roles.length || new Set(images.map(item => item.selector)).size !== roles.length) return
  const records: ConsumedMaterialRecord[] = []
  for (const role of roles) {
    const slot = images.find(image => image.id === role)
    if (!slot?.digest || slot.role !== role || slot.ref !== 'cw-result:' + role) return
    records.push({ role, slotId: slot.id, ref: slot.ref, sourceVersion: slot.sourceVersion, digest: slot.digest,
      purpose: role === 'background' ? '背景' : '角色', selector: slot.selector, consumed: true })
  }
  const { sheet, keyColumn, keyValue, fields, sourceVersion, digest } = projection
  if (digest !== hash(JSON.stringify(fields))) return
  records.push({ slotId: 'publicFields', role: 'projection', ref: sheet + '/' + keyColumn + '=' + keyValue,
    sourceVersion, digest, purpose: '日期与余位', selector: Object.values(targetLocators).join(', '), consumed: true })
  return records
}

const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')
type Checked = { decision: MaterialHandoff; privateTokens: string[] }
async function verify(input: unknown, sources: readonly PreparedTaskSource[], book?: ReturnType<typeof workbookView>): Promise<Checked> {
  const raw = input as Pending & { projection?: { kind?: string }; images?: unknown[]; shared?: string; sharedBrief?: string }
  const reasons = pendingReasons(raw ?? {})
  completePart(raw, reasons)
  const fallback = () => ({ decision: denied(reasons, sources.map(s => s.source)), privateTokens: [] })
  if (raw?.projection?.kind === 'files') reasons.push('files 目录清单不能替代读表')
  if (!raw?.projection || raw.projection.kind === 'shared') reasons.push('shared 描述没有读表绑定')
  const images = Array.isArray(raw?.images) ? raw.images.map(image => completePart(image, reasons)) : []
  const parsed = materialBindingSchema.safeParse({ images, projection: completePart(raw?.projection, reasons) })
  if (!parsed.success) {
    for (const issue of parsed.error.issues) reasons.push(issue.path[0] === 'images' ? '图片未解析或槽位不完整'
      : issue.code === 'unrecognized_keys' ? '公开摘要含私有列或未声明字段' : '读表字段或来源绑定未解析')
    return fallback()
  }
  const binding = parsed.data
  const { projection } = binding
  const expected = [...binding.images, projection]
  const bySource = new Map(sources.map(s => [s.source, s]))
  if (new Set(expected.map(s => s.source)).size !== 3 || sources.length > 3) reasons.push('额外或重复的材料引用')
  for (const item of expected) {
    const source = bySource.get(item.source)
    const label = 'id' in item ? item.id + ' 图片' : '工作簿'
    if (!source) reasons.push(label + '未授权或未解析')
    else if (source.version !== item.sourceVersion) reasons.push(label + '来源版本不一致')
  }
  if (reasons.length) return fallback()
  for (const slot of binding.images) {
    const source = bySource.get(slot.source)!
    try {
      if (source.bytes[0] !== 0x89 || Buffer.from(source.bytes.subarray(1, 4)).toString() !== 'PNG'
        || !Buffer.from(source.bytes.subarray(-pngEnd.length)).equals(pngEnd)) throw new Error()
      await getImageDecoder()(source.bytes, { failOn: 'error' }).resize(1, 1).raw().toBuffer()
    } catch {
      reasons.push(slot.role + ' 图片未解析或 PNG 不完整')
      return fallback()
    }
    slot.digest = hash(source.bytes)
  }
  try {
    book ??= workbookView(bySource.get(projection.source)!)
    readProjection(book, projection)
  } catch (error) {
    reasons.push(error instanceof Error && error.message.startsWith('读表') ? error.message : '读表未解析')
    return fallback()
  }
  const { privateTokens } = book
  if (containsPrivateMaterial(JSON.stringify([raw.shared, raw.sharedBrief, binding]), privateTokens)) {
    reasons.push('共享文字或公开摘要含私有列或图片字节')
    return fallback()
  }
  projection.digest = hash(JSON.stringify(projection.fields))
  const consumedMaterials = bindingRecords(binding)
  if (!consumedMaterials) {
    reasons.push('图片槽位或用途不匹配')
    return fallback()
  }
  return { decision: { allowed: true, reasons, binding, consumedMaterials }, privateTokens }
}

export async function evaluateMaterialShortPath(input: unknown, sources: readonly PreparedTaskSource[]) {
  return (await verify(input, sources)).decision
}

function cw04Handoff(plan: Admitted) {
  const { fields, sheet, keyColumn, keyValue, sourceVersion } = plan.binding.projection
  return { publicFields: fields, sourceVersion, sheet, keyColumn, keyValue, targetLocators: { ...targetLocators },
    initialValues: { date: fields.date, remaining: fields.remaining }, consumedMaterials: structuredClone(plan.consumedMaterials) }
}
export interface MaterialReceipt {
  allowed: boolean
  reasons: string[]
  consumedMaterials: ConsumedMaterialRecord[]
  cw04Handoff?: ReturnType<typeof cw04Handoff>
}

async function assemble(content: string, plan: Admitted, sources: readonly PreparedTaskSource[], privateTokens: string[]) {
  const manuscript = pageSource(content)
  const targets = pageTargets(manuscript, [...privateTokens, ...sources.flatMap(s => [s.name, s.source])])
  const { images, projection } = plan.binding
  const slots = images.map(({ id, role, selector, ref, source }) => {
    const image = targets(selector)
    if (image.name !== 'img' || image.attribs.src !== ref || image.attribs.srcset) throw new Error(selector + ' 图片串位')
    const bytes = sources.find(item => item.source === source)!.bytes
    return { id, role, ref, selector, source: 'data:image/png;base64,' + Buffer.from(bytes).toString('base64') }
  })
  // Fill only the designated text leaves. A conflicting manuscript is not silently rewritten.
  const edits = (Object.keys(targetLocators) as (keyof typeof targetLocators)[]).map(field => {
    const target = targets(targetLocators[field])
    const start = target.sourceCodeLocation?.startTag?.endOffset, end = target.sourceCodeLocation?.endTag?.startOffset
    const value = String(projection.fields[field])
    if (start === undefined || end === undefined || !['', value].includes(manuscript.slice(start, end).trim()))
      throw new Error(field + ' 不是空白或匹配的文本目标')
    return { start, end, value }
  })
  let filled = manuscript
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start))
    filled = filled.slice(0, start) + value + filled.slice(end)
  const page = await assemblePageAssets({ content: filled, slots, canGenerate: false,
    authorizedSources: new Set(slots.map(slot => slot.source)),
    runTool: async () => { throw new Error('已有素材不得发起图片作业') } })
  const saved = pageTargets(page.content)
  if (!page.applied || page.assets.length !== 2 || page.assets.some(asset => !asset.applied || !asset.inlined)
    || slots.some(slot => saved(slot.selector).attribs.src !== slot.source) || hasMaterialPlaceholder(page.content))
    throw new Error('已有图片装配未完成')
  const resources = extractHtmlResources({ html: page.content, portableData: true })
  if (resources.localReferences.length || resources.remoteReferences.length || resources.diagnostics.some(d => d.code === 'unsupported-network-sink'))
    throw new Error('正文仍引用外部资源或数据')
  const handoff = cw04Handoff(plan)
  for (const [field, value] of Object.entries(handoff.initialValues)) {
    const node = saved(targetLocators[field as keyof typeof targetLocators])
    const text = node.children[0]
    if (text?.type !== 'text' || text.data !== String(value)) throw new Error('公开字段落值不一致')
  }
  return { content: page.content, cw04Handoff: handoff }
}

export async function assembleMaterialPage(content: string, plan: MaterialHandoff, sources: readonly PreparedTaskSource[]) {
  if (!plan.allowed) throw new Error(plan.reasons.join('；'))
  const checked = await verify(plan.binding, sources)
  if (!checked.decision.allowed || !isDeepStrictEqual(checked.decision, plan)) throw new Error('装配材料与已核验来源不符')
  return assemble(content, checked.decision, sources, checked.privateTokens)
}

export type MaterialAuthor = {
  receipt: MaterialReceipt
  instruction?: string
  assemble?: (content: string) => ReturnType<typeof assemble>
}

type MaterialTask = { singlePass?: true; text: string; sharedBrief?: string; textProduct?: string; skills?: readonly string[]
  advisory?: { workflow?: unknown } }
type MaterialWorkflow = { modelDelivery?: unknown; current?: { inputs?: {
  dependencies?: Record<string, unknown>; materialHandoff?: unknown; provided?: { materials?: unknown }
} } }
function workflowInputs(task?: Pick<MaterialTask, 'advisory'>) {
  return (task?.advisory?.workflow as MaterialWorkflow | undefined)?.current?.inputs
}
export function frozenMaterialHandoff(task?: Pick<MaterialTask, 'advisory'>) {
  return workflowInputs(task)?.materialHandoff
}

/** The job owner freezes the explicit sources at admission. Recheck after queuing, before the author starts. */
export async function prepareMaterialAuthor(parent: ExecutionRunRecord, request: {
  requirements?: PreparedTaskSource; sources: readonly PreparedTaskSource[]; resumeRunId?: string
  intent: { delivery?: string; sources?: string[] }
}, task: MaterialTask, book?: ReturnType<typeof workbookView>): Promise<MaterialAuthor | undefined> {
  const workflow = task.advisory?.workflow as MaterialWorkflow | undefined
  const raw = frozenMaterialHandoff(task)
  if (!raw) return
  const reject = (reasons: string[]): MaterialAuthor => ({ receipt: { allowed: false, reasons, consumedMaterials: [] } })
  const parsed = materialHandoffSchema.safeParse(raw)
  if (!parsed.success) return reject(['材料交接截断或无效'])
  const plan = parsed.data
  if (!plan.allowed) return reject(plan.reasons)
  const expected = materialSources(plan)
  const reasons = outstanding(parent, [...plan.binding.images, plan.binding.projection])
  if (!task.singlePass || !task.textProduct?.endsWith('.html') || request.intent.delivery !== 'text'
    || workflow?.modelDelivery || task.skills?.length || request.resumeRunId) reasons.push('当前委派需保留工具')
  if (!isDeepStrictEqual([...(request.intent.sources ?? [])].sort(), [...expected].sort())) reasons.push('委派材料引用不一致')
  if (reasons.length) return reject(reasons)
  const sources = request.sources.filter(s => s.source !== request.requirements?.source)
  const { decision, privateTokens } = await verify(plan.binding, sources, book)
  if (!decision.allowed) return reject(decision.reasons)
  if (!isDeepStrictEqual(plan, decision)) return reject(['已核验材料与编译证据不符'])
  const { sheet, keyColumn, keyValue, fields } = decision.binding.projection
  const images = decision.binding.images.map(({ id, role, ref, selector }) => ({ id, role, ref, selector }))
  const instruction = [task.sharedBrief, task.text, JSON.stringify({ sheet, keyColumn, keyValue, fields, images, targetLocators }),
    '直接返回完整单文件 HTML。按 selector 放置两张 img，src 使用对应 ref。日期和余位各留一个指定 id 的可见空文本元素，宿主填入首次值和图片。无需原件路径或表格连接。'].filter(Boolean).join('\n')
  if (unsafeContent(instruction, privateTokens)) return reject(['交接文字含私有字段、路径或图片字节'])
  const receipt: MaterialReceipt = { allowed: true, reasons: [], consumedMaterials: decision.consumedMaterials }
  return { instruction, receipt, assemble: (content: string) => assemble(content, decision, sources, privateTokens) }
}

// Build a fresh values-only workbook. Deleting columns in the original ZIP would
// leave shared strings, formulas and other references to the withheld cells.
async function publicWorkbook(source: PreparedTaskSource, book: ReturnType<typeof workbookView>) {
  const { default: ExcelJS } = await import('exceljs')
  const result = new ExcelJS.Workbook()
  for (const sheet of book.sheets) {
    if (!sheet.columns.size || containsPrivateMaterial(sheet.name, book.privateTokens)) continue
    const view = result.addWorksheet(sheet.name)
    for (const cell of sheet.cells) {
      if (!sheet.columns.has(cell.column) || cell.value == null) continue
      if (!containsPrivateMaterial(String(cell.value), book.privateTokens)) view.getCell(cell.cell).value = cell.value
    }
  }
  if (!result.worksheets.length) result.addWorksheet('公开字段')
  const bytes = new Uint8Array(await result.xlsx.writeBuffer())
  return { ...source, bytes, version: 'sha256:' + hash(bytes), modelRepresentation: undefined }
}

/** Use the full frozen declaration even if the model-window projection omitted it. */
export function frozenWorkflowInputs(source: PreparedTaskSource) {
  const frozen = JSON.parse(new TextDecoder().decode(source.bytes))
  return frozen.mode === 'isolated' ? workflowInputs(frozen) : undefined
}

export function materialDeclaration(source: PreparedTaskSource) {
  return frozenWorkflowInputs(source)?.materialHandoff
}

function publicMaterialValue(value: unknown, privateTokens: string[], filterKeys = false): unknown {
  if (Array.isArray(value)) return value.map(item => publicMaterialValue(item, privateTokens, filterKeys))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !filterKeys || !containsPrivateMaterial(key, privateTokens))
    .map(([key, item]) => [key, publicMaterialValue(item, privateTokens, filterKeys)]))
  if (typeof value !== 'string' && typeof value !== 'number') return value
  let text = String(value)
  if (!containsPrivateMaterial(text, privateTokens)) return value
  for (const token of privateTokens) text = text.replaceAll(token, '[已移除非公开内容]')
  return containsPrivateMaterial(text, privateTokens) ? '[已移除非公开内容]' : text
}

/** The original workbook remains host-owned. Only this view enters the child workspace and its brief. */
export async function materialWorkerView(parent: ExecutionRunRecord, request: {
  requirements: PreparedTaskSource; sources: readonly PreparedTaskSource[]; resumeRunId?: string
  intent: { delivery?: string; sources?: string[]; outputs?: string[] }
}, task: MaterialTask) {
  const { requirements } = request
  const frozen = JSON.parse(new TextDecoder().decode(requirements.bytes))
  const inputs = frozen.advisory.workflow.current.inputs
  const books = new Map<PreparedTaskSource, ReturnType<typeof workbookView>>()
  const tokens = new Set(privateHeaders)
  for (const source of request.sources) {
    if (!/\.xlsx$/i.test(source.name) && !/spreadsheetml\.sheet/i.test(source.mimeType)
      && source.source !== inputs.materialHandoff.binding?.projection?.source) continue
    const book = workbookView(source)
    books.set(source, book)
    for (const token of book.privateTokens) tokens.add(token)
  }
  const projection = request.sources.find(s => s.source === inputs.materialHandoff.binding?.projection?.source)
  const author = await prepareMaterialAuthor(parent, request, { ...task,
    advisory: { workflow: { ...frozen.advisory.workflow, modelDelivery: (task.advisory?.workflow as MaterialWorkflow)?.modelDelivery } } },
    projection && books.get(projection))
  if (!author) throw new Error('缺少已冻结的材料交接')
  const privateTokens = [...tokens]
  const occupied = new Set([...request.sources.map(s => s.name), ...request.intent.outputs ?? []]
    .map(name => name.split('/')[0].toLowerCase()))
  let serial = 0
  const sources = await Promise.all(request.sources.map(async source => {
    if (source === requirements) return source
    const book = books.get(source)
    let { name } = source
    if (containsPrivateMaterial(name, privateTokens)) {
      const extension = book ? '.xlsx' : name.match(/\.[a-z]{2,5}$/i)?.[0] ?? ''
      do { name = 'material-' + ++serial + extension } while (occupied.has(name.toLowerCase()))
    }
    // Keep the host identifier for source authorization and thumbnail selection only.
    const version = source.version && containsPrivateMaterial(source.version, privateTokens)
      ? 'sha256:' + hash(source.bytes) : source.version
    const named = { ...source, name, version }
    return book ? publicWorkbook(named, book) : named
  }))
  let view = requirements
  if (!author.receipt.allowed) {
    // Fallback needs tools. Only the supplied business data has user-defined keys.
    // A cell named "mode" or "inputs" must never change the host's isolated envelope.
    delete frozen.singlePass
    const workflow = frozen.advisory.workflow
    const project = (value: unknown) => publicMaterialValue(value, privateTokens)
    frozen.instruction = project(frozen.instruction)
    frozen.sharedBrief = project(frozen.sharedBrief)
    workflow.name = project(workflow.name)
    workflow.current.task = project(workflow.current.task)
    workflow.context.shared = project(workflow.context.shared)
    inputs.provided = publicMaterialValue(inputs.provided, privateTokens, true)
    for (const dependency of Object.values<{ output?: unknown; sourceId?: unknown }>(inputs.dependencies ?? {})) {
      dependency.output = project(dependency.output)
      dependency.sourceId = project(dependency.sourceId)
    }
    inputs.materialHandoff = denied(author.receipt.reasons.map(reason => String(project(reason))),
      sources.filter(s => s !== requirements).map(s => s.name))
    const bytes = new TextEncoder().encode(JSON.stringify(frozen))
    view = { ...requirements, bytes, version: 'sha256:' + hash(bytes) }
  }
  return { author, sources: sources.map(source => source === requirements ? view : source), requirements: view }
}

type WorkerInputs = Pick<DelegationJobSnapshot, 'inputs'>

/** Only the terminal job's actual projection and assembled locators can settle a compiled binding. */
export function studioMaterialsSettled(record: ExecutionRunRecord, output: (id: string) => unknown,
  bindings?: ReadonlyMap<string, import('../../../shared/workbench/workflowDiscovery').WorkflowMaterialInput[]>,
  previews?: ReadonlyMap<string, { version: string }>) {
  const covered: { source: string; sourceVersion: string }[] = []
  const verified = new Map<string, string>()
  for (const node of record.workflow!.definition.nodes) {
    if (node.kind === 'tool' && node.call.name === 'file.save') {
      const pdf = savedPdf(record.workflow!, node, output(node.id))
      const image = savedImageExport(node, output(node.id))
      if (image) {
        const ref = imageReference(record.input)
        if (!ref || ref.path !== image.source) return false
        verified.set(ref.path, ref.fileVersion ?? image.version)
      }
      // An intentionally selected subset is legal. Only the parent can decide
      // whether a partial selection satisfies the user's request.
      if (pdf?.omitted.length) return false
      for (const ref of pdf?.sources ?? []) verified.set(ref.path, ref.fileVersion ?? ref.version)
    }
    if (node.kind === 'tool' && (node.call.name === 'office.create' || node.call.name === 'file.save')) {
      const table = node.call.name === 'office.create' ? savedTable(node, output(node.id)) : siteSave(node) ?? pageTableSource(record)
      if (table?.documentId) {
        const { documentId } = table
        if (record.documentPaths?.[documentId] !== table.source) return false
        const documents = record.input.documents.map(doc => doc.documentId === documentId ? { ...doc, pinned: false } : doc)
        record = { ...record, input: { ...record.input, documents } }
      } else if (table) verified.set(table.source, table.version)
    }
    if (node.kind !== 'worker') continue
    const delegation = node.delegation as { sources?: unknown } | undefined
    const bound = bindings?.get(node.id)
    const inputs = node.inputs as { materials?: unknown } | undefined
    if (bound || inputs?.materials) {
      if (!bound?.length || node.materialHandoff || record.workflow!.nodes[node.id]?.status !== 'succeeded'
        || !isDeepStrictEqual(inputs?.materials, studioMaterialViews(bound, node.singlePass))) return false
      const result = output(node.id) as { kind?: string; data?: WorkerInputs & { snapshot?: WorkerInputs } } | undefined
      const frozen = result?.kind === 'read' ? (result.data?.snapshot ?? result.data)?.inputs : undefined
      for (const { source, workbook, sourceVersion } of bound) {
        if (source) {
          if (!Array.isArray(delegation?.sources) || !delegation.sources.includes(source) || !Array.isArray(frozen)) return false
          const matches = frozen.filter(input => input?.source === source)
          if (matches.length !== 1 || matches[0].version !== sourceVersion) return false
        }
        const path = source ?? workbook
        // The whole-file pin is the editor's base. Only after the frozen job
        // matches the complete draft version above can it satisfy that pin.
        const pin = source ? workflowMaterialPin(record.input.workspaceRoot, record.input.fileContext, source) : undefined
        const base = pin?.fileVersion
        if (path) verified.set(pin?.path ?? path, base && sourceVersion.startsWith('image-draft:' + base + ':') ? base : sourceVersion)
      }
      continue
    }
    const plan = node.materialHandoff
    // Plain native authors also have frozen input receipts. Use a pinned
    // document only at the revision seen by the parent, never just by name.
    if (!plan && node.singlePass && previews && record.input.workspaceRoot && Array.isArray(delegation?.sources)) {
      const result = output(node.id) as { kind?: string; data?: WorkerInputs & { snapshot?: WorkerInputs } } | undefined
      const frozen = result?.kind === 'read' ? (result.data?.snapshot ?? result.data)?.inputs : undefined
      for (const item of frozen ?? []) {
        if (!item.version || !delegation.sources.includes(item.source)) continue
        const context = record.input.inputContext
        if (context?.attachments.length && record.initialPayload?.explicitAttachments.some(ref =>
          ref.attachmentId === item.source && ref.originalDigest === item.version && ref.representationId === 'original-text')) {
          const attachments = context.attachments.filter(ref => ref.attachmentId !== item.source)
          record = { ...record, input: { ...record.input, inputContext: { ...context, attachments } } }
          continue
        }
        const absolute = path.resolve(record.input.workspaceRoot!, item.source)
        const seen = sourceVersionAt(previews, absolute)
        if (seen && seen.version !== item.version && seen.version !== 'sha256:' + item.version) return false
        const pin = workflowMaterialPin(record.input.workspaceRoot, record.input.fileContext, item.source)
        if (pin) verified.set(pin.path, pin.fileVersion === item.version ? item.version : seen?.version ?? item.version)
        const documents = record.input.documents.map(doc =>
          doc.pinned && doc.epoch && doc.revision !== undefined &&
            sourceDocumentVersion({ documentId: doc.documentId, epoch: doc.epoch, revision: doc.revision }) === item.version
            ? { ...doc, pinned: false } : doc)
        record = { ...record, input: { ...record.input, documents } }
      }
    }
    if (!plan) continue
    if (!plan.allowed || !node.singlePass || !isDeepStrictEqual(bindingRecords(plan.binding), plan.consumedMaterials)
      || !isDeepStrictEqual(delegation?.sources, materialSources(plan))) return false
    const result = output(node.id) as { kind?: string; data?: { materialReceipt?: MaterialReceipt; snapshot?: { materialReceipt?: MaterialReceipt } } } | undefined
    const receipt = result?.data?.snapshot?.materialReceipt ?? result?.data?.materialReceipt
    if (result?.kind !== 'read' || !receipt?.allowed || receipt.reasons?.length !== 0
      || !isDeepStrictEqual(receipt.consumedMaterials, plan.consumedMaterials)
      || !isDeepStrictEqual(receipt.cw04Handoff, cw04Handoff(plan))) return false
    covered.push(...plan.binding.images, plan.binding.projection)
  }
  // A whole-file desktop pin can also carry a bindingVersion. The actual
  // working fileVersion identifies the read, including an unsaved Office edit.
  const context = record.input.fileContext
  if (context && verified.size) {
    // The editor can also send the active cell of the same explicitly pinned
    // workbook. Only that automatic cursor is covered by a whole-book read.
    const book = workbookReference(record.input)
    const references = context.references.filter(ref => {
      if (!ref.pinned && book && verified.has(book.path)) return false
      return ref.scope !== 'file' || ref.focus || !verified.has(ref.path)
        || (ref.fileVersion ? ref.fileVersion !== verified.get(ref.path) : ref.bindingVersion !== undefined)
    })
    record = { ...record, input: { ...record.input, fileContext: { ...context, references } } }
  }
  return !outstanding(record, covered).length
}
