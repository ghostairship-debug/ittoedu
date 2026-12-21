// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { NativeDocumentGrant, ObservationResult } from '../../src/shared/workbench/toolPorts'
import { taskModel, firstPage as pagePath, otherPage } from '../helpers/glxTaskProject'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const selection: ModelSelection = { model: 'no-network-fixture', connection: { id: 'no-network-fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture-only',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' } } }
function completed(request: ModelRequest, call?: ModelToolCall): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = call ? [{ id: request.requestId + '-call', name: call.name, argumentsText: JSON.stringify(call.input) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: 'fixture-only', nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content: call ? '' : '已完成页内标题修改，未保存整份工程。',
      ...(call ? { tool_calls: calls.map(value => ({ id: value.id, type: 'function' as const,
        function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
}

it('commits an outside-copy formal page edit without approval while preserving save, current-page, detach and Stop boundaries', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'native-page-approval-'))
  cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const parentRoot = path.join(root, 'parent'), childRoot = path.join(root, 'child-copy')
  await Promise.all([fs.mkdir(parentRoot), fs.mkdir(childRoot)])
  const host = new DocumentHostService(path.join(root, 'documents'))
  let identity: ObservationResult['identity'] | null = null, previewActions = 0
  const deliveries = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host), lookupSave: host.lookupSave.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => null,
    writer: { writeNew: async () => { throw new Error('Unexpected export') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries, observations: {
    async observe() { throw new Error('No renderer observation in this fixture') },
    async readResource() { throw new Error('No observation image in this fixture') },
    actionIdentity: () => identity,
    async click() { previewActions++; throw new Error('An outside-page control must not dispatch') },
    async input() { previewActions++; throw new Error('An outside-page input must not dispatch') },
  } })
  const initial = await host.createGlx(taskModel(800, 'formal-page'))
  cleanups.push(() => host.registry.close(initial.documentId, { discardDirty: true }))
  await host.internalAPI.save(initial.documentId, path.join(parentRoot, 'formal.glx'))
  const snapshot = () => host.registry.get(initial.documentId).read()
  const documentPath = snapshot().binding
  expect(documentPath.kind).toBe('file')
  if (documentPath.kind !== 'file') throw new Error('Expected a physically saved formal project')
  expect(path.relative(childRoot, documentPath.path).startsWith('..')).toBe(true)
  await host.tools.beginRun({ runId: 'parent', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: parentRoot } })
  expect(await host.tools.executeOrdinary('parent', 'observe-formal', { name: 'file.read', input: { source: 'project', path: pagePath } })).toMatchObject({ kind: 'read' })
  const grant = await host.tools.prepareNativeDocument('parent', { path: pagePath })
  const previewCall: ModelToolCall = { name: 'view.check', input: { steps: [{ action: 'click', target: { handle: 'outside-page-return-control' } }] } }
  let mode: 'file.patch' | 'file.save' | 'view.check' = 'file.patch', turns = 0
  const provider: ModelProvider = { async *stream(request) {
    if (turns++) { yield completed(request); return }
    const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith('本次固定文档与权限'))!
    const refs = JSON.parse(String(message.content).split('：')[1]!) as Array<{ target: string; writable: Array<{ target: string }> }>
    yield completed(request, mode === 'file.patch'
      ? { name: 'file.patch', input: { source: 'project', path: pagePath, oldText: '开场', newText: 'Formal native title' } }
      : mode === 'file.save' ? { name: 'file.save', input: { target: refs[0]!.target } }
        : previewCall)
  } }
  const events = new ExecutionEventStore({ directory: path.join(root, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider,
    files: new AgentFileService(host), runs: new ExecutionRunStore(path.join(root, 'runs')), events })
  cleanups.push(async () => { await engine.shutdown(); await host.tools.stop('parent'); await host.tools.stop('scope-check') })
  const approvals: string[] = []
  let receivedApproval: (() => void) | undefined
  const unsubscribe = events.subscribe(event => {
    if (event.type === 'tool' && event.data.status === 'approval') {
      approvals.push(event.data.approval!.reason); receivedApproval?.()
    }
  })
  cleanups.push(async () => { unsubscribe() })
  const execute = async (currentGrant: NativeDocumentGrant): Promise<{ kind: 'ended'; record: ExecutionRunRecord | null } | { kind: 'approval'; record: ExecutionRunRecord | null }> => {
    const approval = new Promise<void>(resolve => { receivedApproval = resolve })
    turns = 0
    const opened = await engine.start({ conversationId: 'conversation-' + mode, taskId: 'task-' + mode,
      instruction: mode === 'file.patch' ? '仅增加当前正式页的原生标题。' : '保存当前正式工程。', selection,
      permission: 'workspace', workspaceRoot: childRoot,
      documents: [{ documentId: currentGrant.documentId, epoch: currentGrant.epoch, revision: currentGrant.revision,
        writable: [currentGrant.target], selection: [currentGrant.target] }] }, undefined, undefined,
    { documentGrant: currentGrant, delegatedBy: { runId: 'parent', jobId: 'job-' + mode } })
    const outcome = await Promise.race([
      engine.wait(opened.runId).then(record => ({ kind: 'ended' as const, record })),
      approval.then(() => ({ kind: 'approval' as const, record: null })),
    ])
    receivedApproval = undefined
    if (outcome.kind === 'approval') return { kind: 'approval', record: await engine.stop(opened.runId) }
    return outcome
  }
  const before = snapshot(), inserted = await execute(grant)
  expect(inserted.kind).toBe('ended')
  expect(approvals).toEqual([])
  expect(inserted.record?.tools.find(tool => tool.call.name === 'file.patch')?.result)
    .toMatchObject({ kind: 'read', data: { status: 'applied', documentId: grant.documentId } })
  expect(snapshot().undoDepth).toBe(before.undoDepth + 1)
  const files = modelToProjectData(snapshot().model).files
  expect(files[otherPage]).toBe(modelToProjectData(before.model).files[otherPage])
  expect(files[pagePath]).toContain('Formal native title')
  mode = 'file.save'
  const save = await execute(grant)
  expect(save.kind, JSON.stringify(save.record?.tools.map(tool => tool.result))).toBe('approval')
  expect(approvals).toEqual(['outside-workspace'])

  // A previous permitted Next action can leave the preview on another page.
  // The child's remaining control is a scope refusal, not new user approval.
  mode = 'view.check'
  identity = { documentId: grant.documentId, epoch: grant.epoch, revision: snapshot().revision,
    locationId: 'other', stateId: null, viewGeneration: 'outside-page-preview' }
  const rejected = await execute(grant)
  expect(rejected.kind).toBe('ended')
  expect(rejected.record?.tools.find(tool => tool.call.name === 'view.check')?.result)
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(approvals).toEqual(['outside-workspace'])
  expect(previewActions).toBe(0)

  await host.tools.beginRun({ runId: 'scope-check', actor: 'agent', delegatedBy: { runId: 'parent', jobId: 'scope-job' },
    delegatedDocument: grant, documents: [{ documentId: grant.documentId, writable: [grant.target] }] })
  const page = await host.tools.issueTarget('scope-check', grant.documentId, grant.target)
  const call: ModelToolCall = { name: 'file.patch', input: { source: 'project', path: pagePath, oldText: 'Formal native title', newText: 'Not dispatched' } }
  const effects = await host.tools.effectTargets('scope-check', call)
  host.tools.captureHostOperation('scope-check', host.tools.operationIdentity('scope-check', 'scope-call'), call)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', call, effects)).toBe(true)
  const outside = [{ documentId: grant.documentId, epoch: grant.epoch,
    target: { kind: 'course-surface' as const, surfaceId: 'other' } }]
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', call, outside)).toBe(false)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', { name: 'file.save', input: { target: page } }, effects)).toBe(false)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', { name: 'file.write', input: {
    path: path.join(parentRoot, 'external.txt'), mode: 'create', content: 'Do not write' } }, effects)).toBe(false)
  identity = { documentId: grant.documentId, epoch: grant.epoch, revision: snapshot().revision,
    locationId: 'formal-page', stateId: null, viewGeneration: 'fixture-preview' }
  const inputCall: ModelToolCall = { name: 'view.check', input: { steps: [{ action: 'input', target: { handle: 'opaque-preview-control' }, value: '2' }] } }
  for (const action of [previewCall, inputCall])
    expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', action)).toBe(true)
  host.tools.captureHostOperation('scope-check', host.tools.operationIdentity('scope-check', 'preview-scope-check'), previewCall)
  expect(host.tools.nativeDocumentActionPreflight('scope-check', 'preview-scope-check', previewCall)).toBe(true)
  identity = { ...identity, locationId: 'other' }
  expect(host.tools.nativeDocumentActionPreflight('scope-check', 'preview-scope-check', previewCall))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  // Direct Gateway dispatch must recheck after the preview moves beyond preflight.
  expect(await host.tools.execute('scope-check', 'preview-scope-check', previewCall))
    .toMatchObject({ kind: 'read', data: { check: { steps: [{ result: { kind: 'error', code: 'not-authorized' } }] } } })
  expect(previewActions).toBe(0)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', previewCall)).toBe(false)
  identity = { ...identity, locationId: 'formal-page', revision: snapshot().revision - 1 }
  // Approval recognizes the live page grant; the existing action consumer owns
  // stale-preview rejection and re-observation instead of another user approval.
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', inputCall)).toBe(true)
  identity = { ...identity, documentId: 'external-html-document', revision: snapshot().revision }
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', previewCall)).toBe(false)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', { name: 'mcp.invoke', input: {} }, effects)).toBe(false)
  await host.tools.stopRunDocument('parent', grant.documentId)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', call, effects)).toBe(false)
  await host.tools.stop('parent')
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', call, effects)).toBe(false)
}, 15000)
