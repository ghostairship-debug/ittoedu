import path from 'node:path'
import { z } from 'zod'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { delegationArtifactSource, workflowArtifactSource } from '../../../core/tools/HostArtifactTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import { validateWorkspaceEntryName } from '../WorkspaceFiles'
import { readPresetMaterial, type PresetRead, type PresetRun } from './presetMaterial'

const author = 'pdf:plan', save = 'pdf:save'
const method = 'builtin.pdf@1'
const defaultName = '整理结果.pdf'
const quick = z.strictObject({ method: z.literal(method),
  outputName: z.string().max(255).regex(/\.pdf$/i).optional().describe('仅填要另存的新文件名。原件已由宿主绑定。'),
  shared: z.string().trim().optional().describe('仅补充本轮未写出的前文要求。') })
const description = '按用户原话整理引用的 PDF 并另存新文件。选页、按内容调序、合并普通页、设置标题和西文页脚、填写单份主稿的单行西文表单和勾选框时直接调用。系统读取全部原件，省去查找、预读与复述。仅指定输出文件名。'
// The PDF owner validates the operations against the selected originals at assembly.
const dispatch = quick.extend({ plan: z.record(z.string(), z.unknown()).optional() })
type Request = z.infer<typeof dispatch>
export function pdfRequest(input: unknown) {
  if ((input as { method?: unknown } | null)?.method === method) return dispatch.parse(input)
}

export function pdfReferences(input: ExecutionStart) {
  const { fileContext: context, documents, workspaceRoot } = input
  if (!context?.references.length || documents.length || input.inputContext?.attachments.length || input.materials || context.officeCard) return
  const refs = context.references
  if (refs.some(ref => ref.scope !== 'file' || ref.focus || !/\.pdf$/i.test(ref.path))) return
  const canonical = (file: string) => normalizeWorkspacePath(path.resolve(workspaceRoot ?? '.', file))
  const selected = new Set(refs.map(ref => canonical(ref.path)))
  if (input.boundReadPaths?.some(file => !selected.has(canonical(file)))) return
  return refs.map(ref => {
    const opened = context.openFiles.find(file => canonical(file.path) === canonical(ref.path))
    return { path: ref.path, fileVersion: ref.fileVersion ?? opened?.fileVersion, bindingVersion: ref.bindingVersion ?? opened?.bindingVersion }
  })
}

export function pdfTool(library?: ModelToolDefinition, history = false): ModelToolDefinition {
  const schema = z.toJSONSchema(quick)
  if (!history && schema.properties) delete schema.properties.shared
  if (library) {
    // Keep the existing library's goals and choices available in the same tool.
    schema.properties = { ...library.inputSchema.properties as object, ...schema.properties }
    delete schema.required
  }
  return { name: 'workflow', description: description + (library?.description ?? ''),
    inputSchema: schema as ModelToolDefinition['inputSchema'] }
}

const plan = z.strictObject({
  destination: z.string(),
  callId: z.string().min(1).optional(),
  sources: z.array(z.strictObject({ path: z.string(), version: z.string(), fileVersion: z.string().optional() })).min(1),
})
type Plan = z.infer<typeof plan>
async function readInputs(run: PresetRead, files?: AgentFileService) {
  const refs = pdfReferences(run.record.input)
  if (!refs) throw new Error('请引用要整理的完整 PDF 原稿。')
  const inputs = [], sources: Plan['sources'] = []
  for (const ref of refs) {
    const source = await readPresetMaterial(run, files, ref.path, ref)
    inputs.push({ name: source.name, bytes: source.bytes })
    sources.push({ path: ref.path, version: source.version, ...(ref.fileVersion ? { fileVersion: ref.fileVersion } : {}) })
  }
  return { inputs, sources }
}

async function prepare(run: PresetRead, files: AgentFileService | undefined, expected?: Plan, maxIndexPages?: number) {
  const { inputs, sources } = await readInputs(run, files)
  if (expected && (sources.length !== expected.sources.length || sources.some(({ path, version }, i) =>
    path !== expected.sources[i].path || version !== expected.sources[i].version)))
    throw new Error('PDF 原稿已变化，未按旧内容生成副本。')
  const { prepareWorkflowPdf, workflowPdfInstruction } = await import('../mediaFiles/workflowPdf.js')
  const prepared = await prepareWorkflowPdf(inputs, { indexPages: !expected, maxIndexPages })
  run.controller.signal.throwIfAborted()
  return { ...prepared, sources, workflowPdfInstruction }
}

export async function preparePdfEntry(run: PresetRead, files?: AgentFileService) {
  // At 160 characters per page preview, 15 pages fill the optional 2400-character entry.
  const { schema: summary, sources } = await prepare(run, files, undefined, 15)
  const tool: ModelToolDefinition = { name: 'workflow',
    description: '整理引用的 PDF 并另存。要求明确时直接填 plan 对象，否则可省略，由工作流生成方案。'
      + 'base 保留整份原稿（文件名），append 按顺序追加普通页 [[文件名,原页码从1起]]，纯重排只填 append。'
      + 'fill 用 base 的字段键映射单行西文值或勾选布尔值。可设 title、西文 footer:{from:1,text:"{n}/{total}",bold:true}。',
    inputSchema: z.toJSONSchema(dispatch.omit({ shared: true })) as ModelToolDefinition['inputSchema'] }
  return { summary, versions: sources.map(s => s.version), tool }
}

export async function compilePdfWorkflow(request: Request, run: PresetRun, files?: AgentFileService,
  entry?: { callId: string; versions?: string[] }) {
  const destination = request.outputName ?? defaultName
  validateWorkspaceEntryName(destination)
  if (pdfReferences(run.record.input)?.some(ref => path.basename(ref.path).toLowerCase() === destination.toLowerCase()))
    throw new Error('outputName 需要另存的新文件名，不能使用原稿名。')
  if (request.plan) {
    const versions = entry?.versions
    if (!entry?.callId || !versions) throw new Error('缺少直接方案对应的 PDF 原稿摘要，请省略 plan 交由工作流处理。')
    const { sources } = await readInputs(run, files)
    if (versions.length !== sources.length || sources.some((s, i) => s.version !== versions[i]))
      throw new Error('PDF 原稿已变化，未按旧内容生成副本。')
    const definition: WorkflowDefinition = { name: 'PDF 整理', schemaVersion: 2, nodes: [
      { id: save, kind: 'tool', label: '另存 PDF', call: { name: 'file.save', input: {
        source: workflowArtifactSource(entry.callId), destination, pdf: { destination, sources, callId: entry.callId } } } },
    ] }
    return { status: 'ready' as const, definition, bindings: undefined }
  }
  const { sources, schema, workflowPdfInstruction } = await prepare(run, files)
  const definition: WorkflowDefinition = { name: 'PDF 整理', schemaVersion: 2, nodes: [
    { id: author, kind: 'worker', label: '编写 PDF 修改方案', singlePass: true, delegation: { delivery: 'text' },
      task: [workflowPdfInstruction, schema, request.shared, run.record.input.instruction].filter(Boolean).join('\n') },
    { id: save, kind: 'tool', label: '另存 PDF', needs: [author], call: { name: 'file.save', input: {
      source: { $artifact: { node: author, name: 'report.md' } }, destination, pdf: { destination, sources } } } },
  ] }
  return { status: 'ready' as const, definition, bindings: undefined }
}

function savePlan(node?: WorkflowNode) {
  if (node?.id !== save || node.kind !== 'tool' || node.call.name !== 'file.save') return
  const pin = (node.call.input as { pdf?: unknown } | null)?.pdf
  if (pin === undefined) return
  const expected = plan.parse(pin)
  if (expected.callId ? !node.needs?.length : node.needs?.length === 1 && node.needs[0] === author) return expected
}

/** Only the two normal save arguments go through preflight and approval. */
export function pdfSaveCall(node: WorkflowNode, call: ModelToolCall) {
  const expected = savePlan(node)
  if (!expected) return call
  const { source } = call.input as { source: string }
  return { name: 'file.save', input: { source, destination: expected.destination } }
}

type Composition = { used: string[]; pages: number; omitted: string[] }
function sourceId(expected: Plan, state?: WorkflowState) {
  if (expected.callId) return workflowArtifactSource(expected.callId)
  const job = state?.nodes[author]?.jobId
  return job && delegationArtifactSource(job, 'report.md')
}

export function pdfAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun, files?: AgentFileService) {
  const expected = savePlan(node)
  if (!expected) return
  return async (gateway: DocumentToolGateway, callId: string) => {
    const input = call.input as { source: string; destination: string }
    if (input.source !== sourceId(expected, run.record.workflow) || input.destination !== expected.destination)
      throw new Error('PDF 修改方案与本次工作流不一致，未保存副本。')
    let composition: Composition | undefined
    const assemble = async (text: string) => {
      const { create } = await prepare(run, files, expected)
      const bytes = await create(text, ({ used, pages }) => {
        const omitted = expected.sources.map(s => path.basename(s.path)).filter(name => !used.includes(name))
        composition = { used, pages, omitted }
      })
      run.controller.signal.throwIfAborted()
      return bytes
    }
    // A plan belongs to the accepted model tool call. Neither a chat message
    // nor a graph-supplied PDF body is an instruction to save a file.
    const result = await gateway.executeWorkflowAssemblySave(run.record.runId, callId, call, expected.callId ? {
      callId: expected.callId, create: async () => {
        const owner = run.record.tools.find(t => t.callId === expected.callId && t.origin !== 'host'
          && t.call.name === 'workflow' && t.state === 'returned' && t.result?.kind === 'read' && !t.notInvokedReason)
        const request = owner && pdfRequest(owner.call.input)
        if (!request?.plan || (request.outputName ?? defaultName) !== expected.destination)
          throw new Error('未找到本次 PDF 工作流的原始修改方案。')
        return assemble(JSON.stringify(request.plan))
      },
    } : assemble)
    if (composition && result.kind === 'read' && result.data && typeof result.data === 'object')
      return { ...result, data: { ...result.data, composition } }
    return result
  }
}

export function savedPdf(state: WorkflowState, node: WorkflowNode, output: unknown) {
  const expected = savePlan(node)
  if (!expected) return
  const receipt = output as { kind?: string; data?: { status?: string; path?: string; sourceId?: string; sourceKind?: string; purpose?: string; composition?: Composition } } | undefined
  const data = receipt?.data
  if (receipt?.kind === 'read' && data?.status === 'written' && data.purpose !== 'assembly' && data.composition
    && data.path && path.basename(data.path) === expected.destination && data.sourceId && data.sourceId === sourceId(expected, state)
    && (!expected.callId || data.sourceKind === 'workflow'))
    return { ...expected, ...data.composition }
}
