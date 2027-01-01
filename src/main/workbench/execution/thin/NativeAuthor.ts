import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ordinaryProjectSchemas } from '../../../../core/tools/ordinaryProject'
import { officeDraftSaveCall } from '../../../../core/tools/OfficeContentTools'
import { projectEditInputSchema } from '../../../../core/v2/projectEdit'
import { currentSave, saveFact } from '../../../../core/tools/modelToolResult'
import { sameWorkspacePath } from '../../../../shared/workspaceIdentity'
import type { ToolResult } from '../../../../shared/workbench/tools'
import { isObject } from '../executors/types'
import { installOfficeTools } from './DesktopOfficeTools'
import { authorizedFile, HostDeliveryCoordinator, projectPath } from './HostDeliveryCoordinator'
import { result } from './HostNodeTools'
import type { DesktopInput } from './DesktopInput'
import type { ThinExecutionEngineOptions } from './ThinExecutionEngine'
import type { TurnJournal } from './TurnJournal'
import type { NativeAuthor, Produce, TargetReceipt, ThinHost } from './types'

export async function prepareNativeAuthor(options: ThinExecutionEngineOptions, desktop: DesktopInput,
  log: TurnJournal, plan: Produce, kind: 'office' | 'glx', signal: AbortSignal, host: ThinHost): Promise<NativeAuthor> {
  const { documents, gateway } = options
  const { runId, tools: journal } = log.record
  const destination = projectPath(host.workspaceRoot, plan.to)
  const tools: NativeAuthor['tools'] = []
  const source = { kind: 'source' as const, destination }
  const failed = (error: string): TargetReceipt => ({ ...source, status: 'failed', error })
  const start = journal.length
  if (kind === 'office') {
    const draftOnly = plan.save === false
    if (draftOnly) {
      const { exists } = await authorizedFile(host, runId, destination, 'read')
      if (!exists) throw new Error('Office 新建会直接写盘，已按要求取消新建。已有原件可只改草稿。')
      await documents.agentFiles.openOfficeDraftForRun(runId, destination)
    }
    await installOfficeTools(options, log, desktop, signal, { destination, tools, draftOnly })
    const officeWrite = (tool: typeof journal[number]) => {
      const data = tool.result?.kind === 'read' && isObject(tool.result.data) ? tool.result.data : undefined
      if (!tool.call.name.startsWith('office.') || typeof data?.path !== 'string' || !sameWorkspacePath(data.path, destination)) return
      if (data.status === 'draft' && data.applied === true) return 'draft'
      if (data.status === 'saved' && data.saved === true) return 'saved'
    }
    return { tools, systemPrompt: draftOnly ? '先用 office.inspect 读指定原件，只修改草稿，保留磁盘原件。'
      : '使用原生 Office 工具制作指定原件。office.create 的 path 是目录，name 是含后缀的文件名。按实际写入回执简答。',
      async finish() {
        let write = journal.slice(start).findLast(officeWrite)
        if (!write) return failed(draftOnly ? '没有取得草稿修改回执' : '没有取得指定 Office 原件的保存回执')
        if (!draftOnly && officeWrite(write) === 'draft') {
          const call = officeDraftSaveCall({ name: 'file.save', input: { target: destination } }, [write])
          if (call.name !== 'office.save') return failed('未取得 Office 草稿版本')
          signal.throwIfAborted()
          write = await log.call(randomUUID(), call.name, call.input, true)
          const receipt = await gateway.execute(runId, write.callId, call)
          await log.returned(write, receipt)
          if (receipt.kind === 'error') return { ...failed(receipt.message), unknown: receipt.code === 'tool-outcome-unknown' }
          if (officeWrite(write) !== 'saved') return failed('未确认 Office 草稿保存')
        }
        return { ...source, status: draftOnly ? 'skipped' : 'delivered', operationId: gateway.operationIdentity(runId, write.callId) }
      } }
  }

  const { exists } = await authorizedFile(host, runId, destination, 'read')
  if (!exists && plan.action !== 'create') throw new Error('未找到要修改的工程 ' + plan.to)
  const access = gateway.runFileAccess(runId)!
  const context = { ...access, runId, workspaceRoot: host.workspaceRoot, signal, assertActive: () => signal.throwIfAborted(),
    boundPaths: Object.values(access.boundPaths ?? {}) }
  const draft = !exists && plan.save === false
  const name = exists ? 'file.read' : 'file.write'
  const input = exists ? { path: destination, detail: 'object' }
    : { mode: 'create', kind: 'glx-v2', content: '', ...(!draft && {
        name: path.basename(destination), path: path.dirname(destination), prepareParent: true }) }
  if (!exists) await desktop.authorize(destination, { name })
  const opening = await log.call(randomUUID(), name, input, true)
  const { data, opened } = await documents.agentFiles.execute(context, name, input, gateway.operationIdentity(runId, opening.callId))
  if (!opened) throw new Error('未能打开 GLX 工程 ' + plan.to)
  const project = await gateway.completeOpenedDocument(runId, opened)
  const { documentId, target } = project
  const { epoch } = await documents.internalAPI.read(documentId)
  if (!draft) (log.record.documentPaths ??= {})[documentId] = destination
  await log.returned(opening, { kind: 'read', data: { ...data as object, ...project } })
  let revision: number | undefined
  let saved: TargetReceipt | undefined
  const coordinator = new HostDeliveryCoordinator(host)
  const save = async (task: typeof opening, auto: boolean): Promise<ToolResult> => {
    const live = await documents.internalAPI.read(documentId)
    if (revision === undefined && live.dirty)
      return { kind: 'error', code: 'unmodified-draft', message: '本次未修改该工程，已保留现有草稿' }
    const prior = saved ?? await coordinator.recover('source', destination, live)
    if (prior) {
      saved = prior
      task.notInvokedReason = 'kept-current'
      return prior.status === 'delivered' ? { kind: 'read', data: prior.fact }
        : { kind: 'error', code: prior.unknown ? 'tool-outcome-unknown' : 'delivery-failed', message: prior.error! }
    }
    const { callId } = task
    const expected = { documentId, epoch, revision: revision ?? project.revision }
    task.call.input = { target }
    task.hostExpectedDocument = expected
    await log.save()
    signal.throwIfAborted()
    const operationId = gateway.operationIdentity(runId, callId)
    const receipt = auto ? await gateway.completeTaskDelivery(runId, callId, { target }, signal, expected)
      : await gateway.execute(runId, callId, { name: 'file.save', input: { target } }, expected)
    const fact = saveFact(task.call.name, receipt)
    if (receipt.kind === 'error' && receipt.code === 'tool-outcome-unknown')
      saved = { ...failed('工程保存结果未知，请核对原目标，未重放'), operationId, unknown: true }
    else if (revision !== undefined && fact && currentSave(fact) && fact.savedRevision === revision)
      saved = { ...source, status: 'delivered', operationId, revision, fact }
    return receipt
  }
  const mount = (name: string, schema: z.ZodType, description: string) => {
    const { $schema, ...parameters } = z.toJSONSchema(schema, { io: 'input', target: 'draft-7' })
    tools.push({ name, label: name, description, parameters, executionMode: 'sequential',
      async execute(id, args) {
        const call = journal.findLast(t => t.providerCallId === id && t.state === 'executing')!
        const writing = name !== 'file.read'
        if (writing) await desktop.authorize(documentId, { name, callId: call.callId })
        signal.throwIfAborted()
        const input = { ...args as object, project: target, ...(name === 'project.edit' ? {} : { source: 'project' }) }
        let receipt: ToolResult
        if (name === 'file.save') receipt = await save(call, false)
        else {
          receipt = await gateway.execute(runId, call.callId, { name, input })
          if (writing && receipt.kind === 'read') {
            const change = receipt.data as { revision?: number; status?: string; beforeRevision?: number }
            if (change.revision !== undefined && change.status !== 'unchanged' && change.revision !== change.beforeRevision) {
              revision = change.revision
              if (saved?.status === 'delivered') saved = undefined
              await log.commit({ documentId, revision, path: draft ? '' : destination })
            }
          }
        }
        return { ...result(receipt), details: { receipt }, isError: receipt.kind === 'error' }
      } })
  }
  mount('file.read', ordinaryProjectSchemas['file.read'], '读取本工程内的原件或结构。')
  mount('file.patch', ordinaryProjectSchemas['file.patch'], '用唯一原文修改本工程内的原件。')
  mount('file.write', ordinaryProjectSchemas['file.write'], '新建或按读取版本替换工程内原件。')
  mount('project.edit', projectEditInputSchema, '按工程修订号编辑页面、编排和关系。')
  if (plan.save !== false) mount('file.save', z.strictObject({ target: z.string().optional() }), '保存本次修改的工程。')
  return { tools, systemPrompt: '你是 GLX 原生工程作者。工具已绑定本工程。编辑工程内原件和编排，完成后简答。' +
    (plan.save === false ? '只改草稿。' : '宿主保存本次交稿。') + JSON.stringify(project),
    async finish() {
      if (plan.save === false) return { ...source, revision, status: 'skipped' }
      if (!saved) {
        const attempt = journal.slice(start).findLast(t => t.call.name === 'file.save')
        if (attempt?.result?.kind === 'error') return failed(attempt.result.message)
        if (revision === undefined) return failed('未收到工程内容修改回执')
        const live = await documents.internalAPI.read(documentId)
        if (!live.dirty && live.revision === revision && live.binding.kind === 'file')
          return { ...source, revision, status: 'delivered', commit: { path: destination, documentId, revision,
            savedVersion: live.binding.version ?? undefined } }
        const task = await log.call(randomUUID(), 'task.delivery', { target }, true)
        const receipt = await save(task, true)
        await log.returned(task, receipt)
        if (!saved) return failed(receipt.kind === 'error' ? receipt.message : '未确认工程保存')
      }
      if (saved.status !== 'delivered' || saved.revision === undefined) return saved
      return { ...saved, commit: { path: destination, documentId, revision: saved.revision, savedVersion: saved.fact?.fileVersion ?? undefined } }
    } }
}
