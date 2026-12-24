import path from 'node:path'
import { z } from 'zod'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { AgentFileContext, AgentFileService } from '../../../core/tools/AgentFileTools'
import type { ExecutionRunRecord, ExecutionStart } from '../../../shared/workbench/execution'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../../shared/workbench/document'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { studioTargetFileSchema } from '../../../shared/workbench/studioPlan'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode } from '../../../shared/workbench/workflow'
import type { WorkflowComposition } from '../../../shared/workbench/workflowComposition'
import { prepareWorkflowTable, workflowTableInstruction } from '../office/workflowTable'

const method = 'builtin.table@1'
const authorId = 'table:formulas', createId = 'table:save'
const tableDescription = '引用的 JSON 记录直接制成可编辑 Excel，支持原表导入、计算列、数字格式、冻结和筛选。此任务请直接调用，系统会读取当前稿、按用户原话制表并保存，无需先列目录、读取数据或复述要求。'
export const tableWorkflowHint = tableDescription + '制表提交单项 goals，kind=xlsx、use=builtin.table@1。'
const quickTable = z.strictObject({ method: z.literal(method), targetFile: studioTargetFileSchema.optional(),
  shared: z.string().trim().optional().describe('仅补充本轮未写出的前文要求。') })

// Avoid publishing the full composition schema just to select one method.
export const tableTool: ModelToolDefinition = {
  name: 'workflow', description: tableDescription,
  inputSchema: z.toJSONSchema(quickTable) as ModelToolDefinition['inputSchema'],
}
export function expandTableRequest(input: unknown, instruction: string) {
  const quick = quickTable.safeParse(input)
  return quick.success ? { goals: [{ goal: instruction, kind: 'xlsx', use: method, targetFile: quick.data.targetFile }],
    shared: quick.data.shared || undefined } : input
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
  return input.goals.some(goal => goal.use === method)
}
type TableRun = {
  record: ExecutionRunRecord
  controller: AbortController
  permission: AgentFileContext['permission']
  boundPaths: AgentFileContext['boundPaths']
  readOnlyRoots?: AgentFileContext['readOnlyRoots']
}
const pinSchema = z.strictObject({ source: z.string(), version: z.string().min(1), name: z.string(),
  documentId: z.string().optional() })
type Pin = z.infer<typeof pinSchema>

async function readTable(run: TableRun, files?: AgentFileService, pin?: Pin) {
  const { record: { runId, input }, controller: { signal } } = run
  const ref = tableReference(input, run.record.documentPaths)
  if (!ref || !files?.readCurrentMaterial || !input.workspaceRoot || run.permission === 'read-only')
    throw new Error('请在可写工作区引用一份要制成工作簿的完整 JSON 表格。')
  signal.throwIfAborted()
  const source = await files.readCurrentMaterial({ runId, workspaceRoot: input.workspaceRoot, permission: run.permission,
    boundPaths: run.boundPaths, readOnlyRoots: run.readOnlyRoots, signal, assertActive: () => signal.throwIfAborted(),
    conversationHomeRoot: input.conversationHomeRoot, conversationHome: input.conversationHome }, ref.path)
  signal.throwIfAborted()
  if ((ref.version && source.version !== ref.version) || (pin && (ref.path !== pin.source || source.version !== pin.version)))
    throw new Error('制表期间原始数据已变更，未保存过时的工作簿。')
  return { source: ref.path, version: source.version, bytes: source.bytes, ...(ref.documentId ? { documentId: ref.documentId } : {}) }
}

function table(bytes: Uint8Array) {
  return prepareWorkflowTable(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

/** The parent picks the method. The author sees column names and row ranges, never a tool catalog or a copy of the records. */
export async function compileTableWorkflow(request: WorkflowComposition, run: TableRun, files?: AgentFileService) {
  const [goal] = request.goals
  if (request.goals.length !== 1 || goal.use !== method || goal.kind !== 'xlsx')
    throw new Error('表格导入仅支持单个 Excel 新建目标。')
  const name = goal.targetFile ?? '数据.xlsx'
  const { bytes, ...source } = await readTable(run, files)
  const { schema } = table(bytes)
  const definition: WorkflowDefinition = { name: '数据制表', schemaVersion: 2, nodes: [
    { id: authorId, kind: 'worker', label: '编写公式', singlePass: true, delegation: { delivery: 'text' },
      task: [run.record.input.instruction, request.shared, goal.goal, workflowTableInstruction, schema]
        .filter((part, i, all) => part && all.indexOf(part) === i).join('\n') },
    { id: createId, kind: 'tool', label: '生成工作簿', needs: [authorId], call: { name: 'office.create',
      input: { table: { ...source, name }, author: { $ref: { node: authorId, path: ['data'] } } } } },
  ] }
  return { status: 'ready' as const, definition, bindings: undefined }
}

function tablePin(node?: WorkflowNode) {
  if (node?.id !== createId || node.kind !== 'tool' || node.call.name !== 'office.create'
    || node.needs?.length !== 1 || node.needs[0] !== authorId) return
  return pinSchema.safeParse((node.call.input as { table?: unknown } | null)?.table).data
}

export async function composeTableCall(node: WorkflowNode, call: ModelToolCall, run: TableRun, files?: AgentFileService) {
  const pin = tablePin(node)
  if (!pin) return call
  const { author } = call.input as { author?: { text?: string; nextOffset?: number; truncated?: boolean; candidateComplete?: boolean } }
  if (!author?.text || author.nextOffset !== undefined || author.truncated || author.candidateComplete === false)
    throw new Error('未收到完整公式方案，未写入工作簿。')
  const { bytes } = await readTable(run, files, pin)
  const { operation: _operation, ...content } = table(bytes).create(author.text)
  return { name: 'office.create', input: { name: pin.name, content } }
}

/** A user can edit the data while the ordinary Office approval dialog is open. */
export async function recheckTableSource(run: TableRun, callId: string, files?: AgentFileService) {
  const state = run.record.workflow
  if (!state || state.nodes[createId]?.callId !== callId) return
  const pin = tablePin(state.definition.nodes.find(n => n.id === createId))
  if (pin) await readTable(run, files, pin)
}

export function tableSourceChanged(record: ExecutionRunRecord, snapshot: (id: string) => DocumentSnapshot) {
  const pin = tablePin(record.workflow?.definition.nodes.find(n => n.id === createId))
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
