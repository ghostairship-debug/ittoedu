import path from 'node:path'
import { z } from 'zod'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { delegationArtifactSource } from '../../../core/tools/HostArtifactTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode, WorkflowState } from '../../../shared/workbench/workflow'
import { validateWorkspaceEntryName } from '../WorkspaceFiles'
import { readPresetMaterial, type PresetRun } from './presetMaterial'

const author = 'pdf:plan', save = 'pdf:save'
const method = 'builtin.pdf@1'
const quick = z.strictObject({ method: z.literal(method),
  outputName: z.string().max(255).regex(/\.pdf$/i).optional().describe('仅填要另存的新文件名。原件已由宿主绑定。'),
  shared: z.string().trim().optional().describe('仅补充本轮未写出的前文要求。') })
const description = '按用户原话整理引用的 PDF 并另存新文件。选页、按内容调序、合并普通页、设置标题和西文页脚、填写单份主稿的单行西文表单和勾选框时直接调用。系统读取全部原件，省去查找、预读与复述。仅指定输出文件名。'
type Request = z.infer<typeof quick>
export function pdfRequest(input: unknown) {
  if ((input as { method?: unknown } | null)?.method === method) return quick.parse(input)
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
  sources: z.array(z.strictObject({ path: z.string(), version: z.string(), fileVersion: z.string().optional() })).min(1),
})
type Plan = z.infer<typeof plan>
async function prepare(run: PresetRun, files: AgentFileService | undefined, expected?: Plan) {
  const refs = pdfReferences(run.record.input)
  if (!refs) throw new Error('请引用要整理的完整 PDF 原稿。')
  const inputs = [], sources: Plan['sources'] = []
  for (const ref of refs) {
    const source = await readPresetMaterial(run, files, ref.path, ref)
    inputs.push({ name: source.name, bytes: source.bytes })
    sources.push({ path: ref.path, version: source.version, ...(ref.fileVersion ? { fileVersion: ref.fileVersion } : {}) })
  }
  if (expected && (sources.length !== expected.sources.length || sources.some(({ path, version }, i) =>
    path !== expected.sources[i].path || version !== expected.sources[i].version)))
    throw new Error('PDF 原稿已变化，未按旧内容生成副本。')
  const { prepareWorkflowPdf, workflowPdfInstruction } = await import('../mediaFiles/workflowPdf.js')
  const prepared = await prepareWorkflowPdf(inputs, { indexPages: !expected })
  run.controller.signal.throwIfAborted()
  return { ...prepared, sources, workflowPdfInstruction }
}

export async function compilePdfWorkflow(request: Request, run: PresetRun, files?: AgentFileService) {
  const destination = request.outputName ?? '整理结果.pdf'
  validateWorkspaceEntryName(destination)
  if (pdfReferences(run.record.input)?.some(ref => path.basename(ref.path).toLowerCase() === destination.toLowerCase()))
    throw new Error('outputName 需要另存的新文件名，不能使用原稿名。')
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
  if (node?.id !== save || node.kind !== 'tool' || node.call.name !== 'file.save'
    || node.needs?.length !== 1 || node.needs[0] !== author) return
  const pin = (node.call.input as { pdf?: unknown } | null)?.pdf
  return pin === undefined ? undefined : plan.parse(pin)
}

/** Only the two normal save arguments go through preflight and approval. */
export function pdfSaveCall(node: WorkflowNode, call: ModelToolCall) {
  const expected = savePlan(node)
  if (!expected) return call
  const { source } = call.input as { source: string }
  return { name: 'file.save', input: { source, destination: expected.destination } }
}

type Composition = { used: string[]; pages: number; omitted: string[] }
export function pdfAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun, files?: AgentFileService) {
  const expected = savePlan(node)
  if (!expected) return
  return async (gateway: DocumentToolGateway, callId: string) => {
    const job = run.record.workflow?.nodes[author]?.jobId
    const input = call.input as { source: string; destination: string }
    if (!job || input.source !== delegationArtifactSource(job, 'report.md') || input.destination !== expected.destination)
      throw new Error('PDF 修改方案与本次委派不一致，未保存副本。')
    let composition: Composition | undefined
    const result = await gateway.executeWorkflowAssemblySave(run.record.runId, callId, call, async text => {
      const { create } = await prepare(run, files, expected)
      const bytes = await create(text, ({ used, pages }) => {
        const omitted = expected.sources.map(s => path.basename(s.path)).filter(name => !used.includes(name))
        composition = { used, pages, omitted }
      })
      run.controller.signal.throwIfAborted()
      return bytes
    })
    if (composition && result.kind === 'read' && result.data && typeof result.data === 'object')
      return { ...result, data: { ...result.data, composition } }
    return result
  }
}

export function savedPdf(state: WorkflowState, node: WorkflowNode, output: unknown) {
  const expected = savePlan(node), job = state.nodes[author]?.jobId
  if (!expected || !job) return
  const receipt = output as { kind?: string; data?: { status?: string; path?: string; sourceId?: string; purpose?: string; composition?: Composition } } | undefined
  const data = receipt?.data
  if (receipt?.kind === 'read' && data?.status === 'written' && data.purpose !== 'assembly' && data.composition
    && data.path && path.basename(data.path) === expected.destination && data.sourceId === delegationArtifactSource(job, 'report.md'))
    return { ...expected, ...data.composition }
}
