import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { DocumentToolGateway } from '../../../core/tools/DocumentToolGateway'
import { workflowArtifactSource } from '../../../core/tools/HostArtifactTools'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import type { WorkflowDefinition, WorkflowNode } from '../../../shared/workbench/workflow'
import type { WorkflowFields, WorkflowMaterialInput } from '../../../shared/workbench/workflowDiscovery'
import { dataSite, siteDesign } from '../delegation/dataSite'
import { dataRange, selectRecords } from '../office/workflowData'
import type { PresetRun } from './presetMaterial'

export const siteMethod = 'builtin.data-site@1'
const prefix = 'table:site:'
export const siteRequest = z.strictObject({
  method: z.literal(siteMethod), targetFile: z.literal('index.html').optional(),
  titleField: z.string().min(1), slugField: z.string().min(1).optional(), plan: siteDesign, embed: dataRange.optional(),
})
const page = z.strictObject({
  source: z.string(), version: z.string().min(1), documentId: z.string().optional(),
  destination: z.string(), callId: z.string().min(1),
})
type Pin = z.infer<typeof page>
type SiteSource = Pick<Pin, 'source' | 'version' | 'documentId'>
const sites = new WeakMap<PresetRun, { key: string; site: Promise<ReturnType<typeof dataSite>> }>()

function preparedSite(run: PresetRun, request: z.infer<typeof siteRequest>, source: SiteSource, callId: string,
  readRows: () => Promise<WorkflowFields[]>) {
  const key = JSON.stringify([callId, source.source, source.documentId, source.version, request])
  const cached = sites.get(run)
  if (cached?.key === key) return cached.site
  const site = readRows().then(rows => dataSite(selectRecords(rows, request.embed), request.titleField, request.slugField))
  sites.set(run, { key, site })
  void site.catch(() => { if (sites.get(run)?.site === site) sites.delete(run) })
  return site
}

export async function compileSite(run: PresetRun, request: z.infer<typeof siteRequest>, rows: WorkflowFields[],
  source: SiteSource, callId: string) {
  const { workspaceRoot } = run.record.input
  if (!workspaceRoot) throw new Error('请先打开可写工作区。')
  const { files } = await preparedSite(run, request, source, callId, async () => rows)
  // The ordinary create-only owner still checks each page at publication time.
  const existing = new Set((await readdir(workspaceRoot)).map(file => file.toLowerCase()))
  const conflict = files.find(file => existing.has(file.toLowerCase()))
  if (conflict) throw new Error('站点文件已存在，未写入任何网页：' + conflict)
  const bindings = new Map<string, WorkflowMaterialInput[]>()
  const definition: WorkflowDefinition = { schemaVersion: 2, name: '数据目录站点', nodes: [] }
  for (const [index, destination] of files.entries()) {
    const id = prefix + index
    bindings.set(id, [{ id, slot: id, workbook: source.source, sourceVersion: source.version }])
    // Publish the index only once all linked pages are on disk.
    const needs = destination === 'index.html' ? definition.nodes.map(node => node.id) : []
    definition.nodes.push({ id, kind: 'tool', label: '保存 ' + destination, needs,
      call: { name: 'file.save', input: { source: workflowArtifactSource(callId), destination,
        site: { ...source, callId, destination } } } })
  }
  return { status: 'ready' as const, definition, bindings }
}

export function siteSave(node?: WorkflowNode) {
  if (node?.kind !== 'tool' || node.call.name !== 'file.save' || !node.id.startsWith(prefix)) return
  const pin = (node.call.input as { site?: unknown } | null)?.site
  if (pin !== undefined) return page.parse(pin)
}

export function siteSaveCall(node: WorkflowNode, call: ModelToolCall) {
  const pin = siteSave(node)
  if (pin) return { name: 'file.save', input: { source: (call.input as { source: string }).source, destination: pin.destination } }
}

export function siteAssembly(node: WorkflowNode, call: ModelToolCall, run: PresetRun,
  confirmTable: (pin: Pin) => Promise<{ source: SiteSource; readRows(): Promise<WorkflowFields[]> }>) {
  const pin = siteSave(node)
  if (!pin) return
  return async (gateway: DocumentToolGateway, callId: string) => {
    const input = call.input as { source: string; destination: string }
    if (input.source !== workflowArtifactSource(pin.callId) || input.destination !== pin.destination)
      throw new Error('网页与站点交付计划不一致。')
    return gateway.executeWorkflowAssemblySave(run.record.runId, callId, call, {
      callId: pin.callId, create: async () => {
        const owner = run.record.tools.find(t => t.callId === pin.callId && t.origin !== 'host'
          && t.call.name === 'workflow' && t.state === 'returned' && t.result?.kind === 'read' && !t.notInvokedReason)
        const request = siteRequest.parse(owner?.call.input)
        // An edit may have arrived while the approval dialog was open.
        const { source, readRows } = await confirmTable(pin)
        const site = await preparedSite(run, request, source, pin.callId, readRows)
        if (site.files[Number(node.id.slice(prefix.length))] !== pin.destination)
          throw new Error('原表与站点文件名不一致。')
        return new TextEncoder().encode(site.render(request.plan, pin.destination))
      },
    })
  }
}

export function savedSitePage(node: WorkflowNode, output: unknown) {
  const pin = siteSave(node)
  if (!pin) return
  const receipt = output as { kind?: string; data?: { status?: string; purpose?: string; sourceKind?: string
    sourceId?: string; path?: string; version?: string } } | undefined
  const data = receipt?.data
  if (receipt?.kind === 'read' && data?.status === 'written' && data.purpose !== 'assembly' && data.version
    && data.sourceKind === 'workflow' && data.sourceId === workflowArtifactSource(pin.callId)
    && data.path && path.basename(data.path) === pin.destination) return pin
}
