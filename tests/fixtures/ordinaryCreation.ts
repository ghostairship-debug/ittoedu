import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import type { InputAttachmentReference, InputContext } from '../../src/shared/workbench/attachments'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { resolveExportDestination, resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { ThinExecutionEngine, type ThinExecutionEngineOptions } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { readMaterialResource, readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

const selection: ModelSelection = { model: 'creation-fixture', connection: { id: 'test', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }

type Reply = ModelToolCall | ModelToolCall[] | string | { content: string | ModelToolCall; finishReason: 'length' }
type Answer = Reply | { events: ModelEvent[] }
function reply({ requestId }: ModelRequest, answer: Reply): ModelEvent {
  let finishReason: 'stop' | 'length' = 'stop'
  if (typeof answer === 'object' && 'finishReason' in answer) {
    finishReason = answer.finishReason
    answer = answer.content
  }
  const toolCalls = (typeof answer === 'string' ? [] : Array.isArray(answer) ? answer : [answer])
    .map((call, i) => ({ id: requestId + '-tool-' + i, name: call.name, argumentsText: JSON.stringify(call.input) }))
  return { type: 'response.completed', requestId, sequence: 1, responseId: requestId, actualModel: selection.model,
    finishReason: toolCalls.length && finishReason === 'stop' ? 'tool_calls' : finishReason, nativeResponse: {}, toolCalls,
    usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, raw: {} },
    assistant: { role: 'assistant', content: typeof answer === 'string' ? answer : '',
      ...(toolCalls.length && { tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.argumentsText } })) }) } }
}

/** Native workers, source binding and artifact writes are real. Only the model response is scripted. */
export async function creationWorkspace(
  answer: (turn: number, request: ModelRequest) => Answer | Promise<Answer>,
  onSaved?: (engine: ThinExecutionEngine, runId: string, path: string) => Promise<void>,
  creationCoordination?: boolean,
  htmlActions?: HostToolServices['htmlActions'],
  delivery = false,
  samplePageFrames?: ThinExecutionEngineOptions['samplePageFrames'],
  extractor?: import('../../src/shared/workbench/attachments').AttachmentExtractor,
) {
  const dir = await mkdtemp(join(tmpdir(), 'general-creation-'))
  const workspaceRoot = join(dir, 'workspace')
  await mkdir(workspaceRoot)
  const host = new DocumentHostService(join(dir, 'documents')), files = new AgentFileService(host)
  const materials = new AttachmentService({ directory: join(dir, 'attachments'), extractor })
  const attachmentIds = new Set<string>()
  let engine: ThinExecutionEngine
  onTestFinished(async () => {
    await engine?.shutdown()
    for (const { documentId } of host.registry.list()) await host.operate({ type: 'close', documentId, discardDirty: true })
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  const delegation = new DelegationJobService({ directory: join(dir, 'jobs'), copyRootBase: join(dir, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  function fileContext(runId: string) {
    const access = host.tools.runFileAccess(runId)!
    return { runId, workspaceRoot: access.workspaceRoot!, permission: access.permission }
  }
  host.tools.configureHostServices({
    htmlActions,
    deliveries: delivery ? new DocumentDeliveryService({
      documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host),
        lookupSave: host.lookupSave.bind(host),
        withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
      operations: new DocumentDeliveryOperationStore(join(dir, 'delivery')), authorize: async () => {},
      workspaceRoot: runId => host.tools.runFileAccess(runId)?.workspaceRoot,
      resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
        () => ({ permission: 'workspace', workspaceRoot })),
      resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
        resolveExportDestination(runId, snapshot, requested, suggestedName, format, () => ({ permission: 'workspace', workspaceRoot })),
      buildHtml: (runId, snapshot, options) => buildHtmlDocumentDelivery(host, snapshot,
        { runId, permission: 'workspace', workspaceRoot }, options),
      writer: workbenchExportWriter,
    }) : undefined,
    jobs: new HostJobService({ delegation, images: {} as ImageGenerationService }),
    materials: {
      admit: async (_, ids) => {
        for (const id of ids) { await materials.readSnapshot(id); attachmentIds.add(id) }
      },
      read: (runId, name, raw) => readRunMaterial(materials, attachmentIds, runId, name, raw,
        source => files.readCurrentMaterial(fileContext(runId), source)),
      readResource: ({ resourceId, purpose }) => readMaterialResource(materials, attachmentIds, resourceId, undefined, purpose),
    },
    taskInputs: { freeze: (runId, sources, options) => {
      const context = fileContext(runId)
      return freezeTaskInputs(sources, {
        assertActive: () => { host.tools.runFileAccess(runId) }, isMaterial: source => attachmentIds.has(source),
        material: async source => {
          const { snapshot, bytes } = await materials.readOriginal(source)
          return { name: snapshot.name, bytes, mimeType: snapshot.mediaType, version: snapshot.digest }
        },
        authorize: path => files.authorizeTaskInput(context, path),
        directory: (path, signal) => files.taskInputDirectory(context, path, signal),
        opened: path => host.readOpenedTaskInput(path), disk: path => files.readAuthorizedFile(context, path),
      }, options)
    } },
    artifacts: {
      lookup: (runId, operationId) => host.artifactDeliveries.lookup(operationId, runId),
      portableHtml: group => preparePortableHtml(group),
      preflight: ({ grant, destination, prepareParent }) => host.artifactDeliveries.preflight({
        workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination, prepareParent }),
      save: async ({ grant, operationId, source, bytes, assertActive, prepareParent }) => {
        const saved = await host.artifactDeliveries.deliver({
          runId: grant.runId, operationId, workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission,
          destination: source.destination, ...artifactDeliverySource(source), bytes, assertActive, prepareParent })
        await onSaved?.(engine, grant.runId, source.destination)
        return saved
      },
    },
    delegation: {
      availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => delegation.nativeAvailable(),
      startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
      cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: runId => delegation.cancelRun(runId),
    },
    stopRun: runId => files.releaseRun(runId),
  })

  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    const result = await answer(requests.length, request)
    if (typeof result === 'object' && 'events' in result) yield* result.events
    else yield reply(request, result)
  } }
  const runs = new ExecutionRunStore(join(dir, 'runs'))
  const events = new ExecutionEventStore({ directory: join(dir, 'events') })
  engine = new ThinExecutionEngine({ documents: host, gateway: host.tools, provider, runs, materials, events, samplePageFrames, initialCompiler: new PayloadCompiler({ attachments: materials, serializePayload: serializeModelPayload }) })
  let runId: string
  async function send(instruction: string, pinned?: string[], documents: ExecutionStart['documents'] = [],
    attachments: InputAttachmentReference[] = [], context: InputContext['context'] = [], contextWindow?: number, workflow?: ExecutionStart['workflow'],
    capabilities?: Partial<ModelSelection['connection']['capabilities']>, lockedWorkflow?: ExecutionStart['lockedWorkflow']) {
    for (const a of attachments) attachmentIds.add(a.attachmentId)
    const model = structuredClone(selection)
    Object.assign(model.connection.capabilities, capabilities)
    if (contextWindow !== undefined) model.contextWindow = contextWindow
    if (attachments.some(a => a.region)) model.connection.capabilities.vision = 'supported'
    const start = await engine.start({ conversationId: 'chat', taskId: 'create', instruction, selection: model,
      workspaceId: 'local', workspaceRoot, permission: 'workspace', documents, workflow, lockedWorkflow,
      ...(pinned && { fileContext: { openFiles: [], references: pinned.map(path => ({ path, scope: 'file' as const, pinned: true })) } }),
      selectionSource: { role: 'conversation', reason: 'fixture' },
      inputContext: { id: 'new', capturedAt: 1, instruction, context, attachments } },
    undefined, async record => { runId = record.runId })
    return engine.wait(start.runId)
  }
  return { host, runs, events, requests, workspaceRoot, send, materials, provider, stop: () => engine.stop(runId) }
}
