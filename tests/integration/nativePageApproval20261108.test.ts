// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import type { NativeDocumentGrant, ObservationResult } from '../../src/shared/workbench/toolPorts'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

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
  const base = process.env.AI_SCRATCH ?? path.resolve('output/scoped-page-production-20261108')
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'native-page-approval-'))
  const parentRoot = path.join(root, 'parent'), childRoot = path.join(root, 'child-copy')
  await Promise.all([fs.mkdir(parentRoot), fs.mkdir(childRoot)])
  const host = new DocumentHostService(path.join(root, 'documents'))
  let identity: ObservationResult['identity'] | null = null, previewActions = 0
  host.tools.configureHostServices({ observations: {
    async observe() { throw new Error('No renderer observation in this fixture') },
    async readResource() { throw new Error('No observation image in this fixture') },
    actionIdentity: () => identity,
    async click() { previewActions++; throw new Error('An outside-page control must not dispatch') },
    async input() { previewActions++; throw new Error('An outside-page input must not dispatch') },
  } })
  const project = createBlankCourseProjectV10('Formal page approval')
  const first = testContainerInstance(project, 0)
  first.name = 'Other human page'
  appendRootContainers(project, { id: 'formal-page', kind: 'slide', title: 'Formal page', childIds: [] })
  const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'formal.glx')
  await host.internalAPI.save(initial.documentId, path.join(parentRoot, 'formal.glx'))
  const snapshot = () => {
    const current = host.registry.get(initial.documentId).read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected native project')
    return current as typeof current & { model: Extract<typeof current.model, { kind: 'course-v10' }> }
  }
  const documentPath = snapshot().binding
  expect(documentPath.kind).toBe('file')
  if (documentPath.kind !== 'file') throw new Error('Expected a physically saved formal project')
  expect(path.relative(childRoot, documentPath.path).startsWith('..')).toBe(true)
  await host.tools.beginRun({ runId: 'parent', actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: parentRoot } })
  const pagePath = componentProjectFiles(snapshot().model.project, snapshot().model.resources)
    .find(file => file.kind === 'structure' && file.target?.kind === 'container'
      && file.target.container.kind === 'surface' && file.target.container.surfaceId === 'formal-page')!.path
  expect(await host.tools.execute('parent', 'observe-formal', { name: 'file.read', input: { source: 'project', path: pagePath } })).toMatchObject({ kind: 'read' })
  const grant = await host.tools.prepareNativeDocument('parent', { path: pagePath })
  const previewCall: ModelToolCall = { name: 'view.check', input: { steps: [{ action: 'click', target: { handle: 'outside-page-return-control' } }] } }
  let mode: 'object.insert' | 'file.save' | 'view.check' = 'object.insert', turns = 0
  const provider: ModelProvider = { async *stream(request) {
    if (turns++) { yield completed(request); return }
    const message = request.messages.find(value => typeof value.content === 'string' && value.content.startsWith('本次固定文档与权限'))!
    const refs = JSON.parse(String(message.content).split('：')[1]!) as Array<{ target: string; writable: Array<{ target: string }> }>
    yield completed(request, mode === 'object.insert'
      ? { name: 'object.insert', input: { target: refs[0]!.writable[0]!.target, kind: 'text', text: 'Formal native title' } }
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
      instruction: mode === 'object.insert' ? '仅增加当前正式页的原生标题。' : '保存当前正式工程。', selection,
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
  expect(inserted.record?.tools.find(tool => tool.call.name === 'object.insert')?.result)
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(snapshot().undoDepth).toBe(before.undoDepth + 1)
  expect(snapshot().model.project.instances[first.id]).toEqual(before.model.project.instances[first.id])
  expect(snapshot().model.project.instances['formal-page']!.childIds).toHaveLength(1)
  mode = 'file.save'
  expect((await execute(grant)).kind).toBe('approval')
  expect(approvals).toEqual(['outside-workspace'])

  // A previous permitted Next action can leave the preview on another page.
  // The child's remaining control is a scope refusal, not new user approval.
  mode = 'view.check'
  identity = { documentId: grant.documentId, epoch: grant.epoch, revision: snapshot().revision,
    locationId: first.id, stateId: null, viewGeneration: 'outside-page-preview' }
  const rejected = await execute(grant)
  expect(rejected.kind).toBe('ended')
  expect(rejected.record?.tools.find(tool => tool.call.name === 'view.check')?.result)
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(approvals).toEqual(['outside-workspace'])
  expect(previewActions).toBe(0)

  await host.tools.beginRun({ runId: 'scope-check', actor: 'agent', delegatedBy: { runId: 'parent', jobId: 'scope-job' },
    delegatedDocument: grant, documents: [{ documentId: grant.documentId, writable: [grant.target] }] })
  const page = await host.tools.issueTarget('scope-check', grant.documentId, grant.target)
  const call: ModelToolCall = { name: 'object.insert', input: { target: page, kind: 'text', text: 'Not dispatched' } }
  const effects = await host.tools.effectTargets('scope-check', call)
  host.tools.captureHostOperation('scope-check', host.tools.operationIdentity('scope-check', 'scope-call'), call)
  expect(host.tools.nativeDocumentActionAuthorized('scope-check', 'scope-call', call, effects)).toBe(true)
  const outside = [{ documentId: grant.documentId, epoch: grant.epoch,
    target: { kind: 'course-surface' as const, surfaceId: first.id } }]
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
  identity = { ...identity, locationId: first.id }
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
  await fs.writeFile(path.join(root, 'receipt.json'), JSON.stringify({ status: 'passed', approvals, insert: inserted.record?.tools[0]?.result,
    claims: 'Real Engine/Gateway/Session object.insert commit with no approval; file.save still outside-workspace; direct current-page/preview/detach/Stop checks only.' }, null, 2))
}, 15000)
