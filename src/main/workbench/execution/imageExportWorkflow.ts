import path from 'node:path'
import { z } from 'zod'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { workflowArtifactSource } from '../../../core/tools/HostArtifactTools'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode } from '../../../shared/workbench/workflow'
import { workflowFileName } from '../../../shared/workbench/studioPlan'
import { validateWorkspaceEntryName } from '../WorkspaceFiles'
import { inspectImageFile } from '../mediaFiles/imageFileEditing'
import { exportWorkflowImage, imageExportSpec, imageLayout } from '../mediaFiles/workflowImageExport'
import { readPresetMaterial, type PresetRead, type PresetRun } from './presetMaterial'

const method = 'builtin.image-export@1'
const name = workflowFileName.regex(/\.(?:png|jpe?g|webp)$/i)
const dispatch = z.strictObject({ method: z.literal(method), outputs: z.record(z.string(), z.unknown()) })
const request = dispatch.extend({ outputs: z.record(name, imageExportSpec) })
const pin = z.strictObject({ callId: z.string().min(1), destination: name, source: z.string(), version: z.string() })
type Pin = z.infer<typeof pin>

export function imageExportRequest(input: unknown) {
  if ((input as { method?: unknown } | null)?.method === method) return request.parse(input)
}

export function imageReference(input: ExecutionStart) {
  const { fileContext, documents, workspaceRoot } = input
  if (documents.length || input.inputContext?.attachments.length || input.materials || fileContext?.officeCard
    || fileContext?.references.length !== 1) return
  const [ref] = fileContext.references
  if (!ref.pinned || ref.scope !== 'file' || ref.focus || !/\.(png|jpe?g|webp|avif)$/i.test(ref.path)) return
  const key = (file: string) => normalizeWorkspacePath(path.resolve(workspaceRoot ?? '.', file))
  if (input.boundReadPaths?.some(file => key(file) !== key(ref.path))) return
  const open = fileContext.openFiles.find(f => key(f.path) === key(ref.path))
  return { path: ref.path, fileVersion: ref.fileVersion ?? open?.fileVersion, bindingVersion: ref.bindingVersion ?? open?.bindingVersion }
}

async function current(run: PresetRead, files?: AgentFileService, expected?: Pick<Pin, 'source' | 'version'>) {
  const ref = imageReference(run.record.input)
  if (!ref) throw new Error('请引用一张完整的静态原图。')
  const { bytes, version } = await readPresetMaterial(run, files, ref.path, ref)
  if (expected && (expected.source !== ref.path || expected.version !== version))
    throw new Error('当前图片已更改，未按旧规格继续另存。')
  const image = await inspectImageFile(bytes)
  if (!image.editable) throw new Error(image.editReason)
  return { image, source: ref.path, version }
}

export async function prepareImageEntry(run: PresetRead, files?: AgentFileService) {
  const { image, version } = await current(run, files)
  const tool: ModelToolDefinition = { name: 'workflow', inputSchema: z.toJSONSchema(dispatch) as ModelToolDefinition['inputSchema'],
    description: '按明确规格另存静态图。outputs 一次列全，新文件名(png/jpg/webp)对应规格对象，均从原图开始。仅用以下可选字段：'
      + 'crop:[左,上,宽,高]像素先裁，size:[宽,高]原样填目标或上限，仅指定一边则另一边填null，软件算比例。fit:contain(默认居中留边)/cover(居中裁满)/inside(框内不补边)，'
      + 'noEnlarge:true 禁放大，background:"#RRGGBB" 铺底(默认透明，JPEG 白)，maxKB 限重(1024字节)。选材、绘制、改原件用通用工具。' }
  return { summary: '当前静态图片 ' + image.width + '×' + image.height + '，' + image.mimeType, versions: [version], tool }
}

export async function compileImageExport(input: z.infer<typeof request>, run: PresetRun, files: AgentFileService | undefined,
  entry: { callId: string; versions?: string[] }) {
  const { image, source, version } = await current(run, files)
  if (!entry.callId || entry.versions?.[0] !== version) throw new Error('当前图片已更改，请重新确认导出规格。')
  const used = new Set([path.basename(source).toLowerCase()])
  const definition: WorkflowDefinition = { name: '图片另存', schemaVersion: 2, nodes: [] }
  for (const [destination, spec] of Object.entries(input.outputs)) {
    validateWorkspaceEntryName(destination)
    if (used.has(destination.toLowerCase())) throw new Error('请为每份图片指定不同于原件和其他副本的新文件名。')
    used.add(destination.toLowerCase())
    imageLayout(spec, image)
    definition.nodes.push({ id: 'image:export:' + definition.nodes.length, kind: 'tool', label: '另存 ' + destination,
      call: { name: 'file.save', input: { source: workflowArtifactSource(entry.callId), destination,
        imageExport: { source, version, destination, callId: entry.callId } } } })
  }
  if (!definition.nodes.length) throw new Error('请指定至少一份图片的输出规格。')
  return { status: 'ready' as const, definition, bindings: undefined }
}

function savePin(node: WorkflowNode) {
  if (node.kind !== 'tool' || node.call.name !== 'file.save' || !/^image:export:\d+$/.test(node.id) || node.needs?.length) return
  const value = (node.call.input as { imageExport?: unknown }).imageExport
  if (value !== undefined) return pin.parse(value)
}

export function imageSaveCall(node: WorkflowNode, call: ModelToolCall) {
  const expected = savePin(node)
  if (expected) return { name: 'file.save', input: { source: (call.input as { source: string }).source, destination: expected.destination } }
}

export function imageAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun, files?: AgentFileService) {
  const expected = savePin(node)
  if (!expected) return
  return async (gateway: DocumentToolGateway, callId: string) => {
    const { source, destination } = call.input as { source: string; destination: string }
    if (source !== workflowArtifactSource(expected.callId) || destination !== expected.destination)
      throw new Error('图片副本与原工作流不一致。')
    return gateway.executeWorkflowAssemblySave(run.record.runId, callId, call, {
      callId: expected.callId, create: async () => {
        const owner = run.record.tools.find(t => t.callId === expected.callId && t.origin !== 'host'
          && t.call.name === 'workflow' && t.state === 'returned' && t.result?.kind === 'read' && !t.notInvokedReason)
        const plan = owner && imageExportRequest(owner.call.input)
        if (!plan || !Object.hasOwn(plan.outputs, destination)) throw new Error('未找到副本对应的原始导出要求。')
        const { image } = await current(run, files, expected)
        return exportWorkflowImage(image.bytes, image, destination, plan.outputs[destination], run.controller.signal)
      },
    })
  }
}

export function savedImageExport(node: WorkflowNode, output: unknown) {
  const expected = savePin(node)
  if (!expected) return
  const result = output as { kind?: string; data?: { status?: string; purpose?: string; path?: string; sourceKind?: string; sourceId?: string } } | undefined
  const data = result?.data
  if (result?.kind === 'read' && data?.status === 'written' && data.purpose !== 'assembly' && data.sourceKind === 'workflow'
    && data.sourceId === workflowArtifactSource(expected.callId) && data.path && path.basename(data.path) === expected.destination)
    return expected
}
