// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { frozenNativeTaskTargetContexts } from '../../src/main/workbench/delegation/frozenNativeTaskTargetContexts'
import type { ExecutionRunRecord, ExecutionStart, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { NativeDocumentGrant, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

it.each(['ordinary', 'isolated'] as const)('compacts the %s two-page Job brief and cold-settles the original commits without source files', async mode => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'native-target-receipt-'))
  const runId = 'parent', jobId = 'two-page-job', childRunId = 'two-page-child', goal = 'Produce exactly these two formal pages'
  const paths = ['pages/01-original.html', 'pages/02-original.html']
  const grant: NativeDocumentGrant = { documentId: 'document', epoch: 'original-epoch', revision: 6,
    target: { kind: 'course-surface', surfaceId: 'page-a' },
    targets: [{ kind: 'course-surface', surfaceId: 'page-a' }, { kind: 'course-surface', surfaceId: 'page-b' }], parentLease: 'LIVE_LEASE_NEVER_PERSISTED' }
  const selection = { model: 'no-provider-fixture', connection: { id: 'fixture-only' } } as ModelSelection
  const record = (id: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId: id, version: 1,
    input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
  const parent = record(runId, { conversationId: 'parent', taskId: 'parent-task', instruction: 'Original full parent requirements', selection,
    permission: 'workspace', documents: [{ documentId: grant.documentId, epoch: grant.epoch, revision: grant.revision, writable: [{ kind: 'document' }] }] })
  const sources: PreparedTaskSource[] = [], version = 'document:document:original-epoch:6'
  sources.push({ source: 'facts.md', name: 'facts.md', version: 'facts-v1',
    mimeType: 'text/plain', bytes: new TextEncoder().encode('Explicit facts for both pages') })
  const shared = { projectPath: 'project.json', path: '__target/project.json', kind: 'structure' }
  sources.push({ source: 'project:document#project:project.json', name: shared.path, version,
    mimeType: 'application/json', bytes: new TextEncoder().encode('{}') })
  for (const [index, logical] of paths.entries()) {
    const files = [logical, logical.replace(/html$/, 'json')].map((projectPath, offset) => ({ projectPath,
      path: '__target/' + projectPath, kind: offset ? 'structure' : 'page' }))
    for (const file of files) sources.push({ source: 'project:document#project:' + file.projectPath, name: file.path, version,
      mimeType: file.kind === 'page' ? 'text/html' : 'application/json', bytes: new TextEncoder().encode(file.kind === 'page' ? '<main></main>' : '{}') })
    const context = { documentId: grant.documentId, epoch: grant.epoch, revision: 6, path: logical, fileKind: 'page',
      target: { kind: 'container', container: { kind: 'surface', surfaceId: grant.targets![index]!.surfaceId } },
      inputs: { access: 'frozen-input', entry: { ...files[0]!, read: { tool: 'file.read', path: files[0]!.path } }, files: [...files, shared] } }
    sources.push({ source: 'task-target:parent:' + index, name: '__task_target-' + index + '.json', mimeType: 'application/json',
      version: documentDigest(context), bytes: new TextEncoder().encode(JSON.stringify(context)) })
  }
  const stateFile = path.join(root, 'jobs', createHash('sha256').update(jobId).digest('hex'), 'state.json')
  let child!: ExecutionRunRecord, resumedChild: ExecutionRunRecord | undefined
  const engine: NativeExecutionEnginePort = {
    read: vi.fn(async id => id === runId ? parent : id === childRunId ? child : id === resumedChild?.runId ? resumedChild! : null),
    workflowHandoff: async () => mode === 'ordinary' ? undefined : ({ name: 'two-pages', revision: 1,
      current: { id: 'worker', task: goal, inputs: {} }, context: { mode: 'isolated', capabilityProfile: 'general', skills: [] } }),
    start: vi.fn(async (input, _continuation, onPrepared, options) => {
      // The real Engine maps stable scopes to the current document revision at
      // start. A sibling's unrelated commit must not invalidate original identity.
      child = { ...record(childRunId, { ...input, documents: input.documents.map((document: ExecutionStart['documents'][number]) => ({ ...document, revision: 7 })) }),
        delegatedBy: options?.delegatedBy }
      await onPrepared?.(child)
      const stored = JSON.parse(await fs.readFile(stateFile, 'utf8'))
      expect(stored.nativeTargets.contexts.map((context: { path: string }) => context.path)).toEqual(paths)
      expect(stored).not.toHaveProperty('targetContext')
      expect(JSON.stringify(stored.nativeTargets)).not.toContain(grant.parentLease)
      const marker = '共享约定、目标、来源版本和成果如下：\n'
      const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
      const targets = brief.sources.filter((source: { source: string }) => source.source.startsWith('task-target:'))
      expect(targets).toHaveLength(2)
      expect(brief.goal).toBe(goal)
      if (mode === 'ordinary') expect(brief.requirements[0].text).toBe(parent.input.instruction)
      else expect(brief.requirements[0].mode).toBe('isolated')
      expect(brief.sources).toHaveLength(4) // two summaries, the requirements and explicit user facts
      expect(brief.sources).toContainEqual(expect.objectContaining({ source: 'facts.md', path: 'facts.md', version: 'facts-v1' }))
      for (const target of targets) {
        expect(target).not.toHaveProperty('text')
        expect(target.summary.inputs.fileCount).toBe(3)
        expect(target.summary.inputs).not.toHaveProperty('files')
        expect(target.read).toEqual({ tool: 'file.read', input: { path: target.path } })
        const manifest = JSON.parse(await fs.readFile(path.join(input.workspaceRoot!, target.path), 'utf8'))
        expect(manifest.inputs.files).toHaveLength(3)
        expect(documentDigest(manifest)).toBe(target.version)
      }
      const tools = [7, 8].map((revision, index): ExecutionToolRecord => ({ callId: 'insert-' + index,
        providerCallId: 'insert-' + index, requestId: 'fixture', call: { name: 'object.insert', input: {} }, state: 'returned',
        result: { kind: 'document-operation', result: { documentId: grant.documentId, operationId: 'commit-' + index,
          status: 'applied', beforeRevision: revision - 1, revision, persistence: 'recoverable' }, affected: [] } }))
      child = { ...child, status: 'completed', tools }
      return child
    }),
    resume: vi.fn(async (_id, input, onPrepared, options) => {
      resumedChild = { ...record('resumed-two-page-child', input), delegatedBy: options?.delegatedBy }
      await onPrepared?.(resumedChild)
      resumedChild.status = 'completed'
      return resumedChild
    }),
    wait: vi.fn(async id => id === resumedChild?.runId ? resumedChild! : child),
    stop: vi.fn(async () => child), subscribe: () => () => {}, message: async () => child,
  }
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) }
  const service = new DelegationJobService(options)
  try {
    await service.startNative({ runId, jobId, taskId: 'formal-two-pages', permission: 'workspace', documentGrant: grant, sources,
      intent: { goal, delivery: 'document', sources: ['facts.md'], target: { path: paths[0]!, paths: paths.slice(1) } } })
    const ready = await service.wait(runId, jobId, 5000)
    expect(ready, ready.reason).toMatchObject({ status: 'ready', candidateComplete: true, artifacts: [],
      target: { path: paths[0], paths: paths.slice(1) }, documentDelivery: { status: 'committed', revision: 8 } })
    const resumed = await service.resumeFromUser({ runId, jobId, submissionId: 'user-continue', text: 'Keep both original pages',
      permission: 'workspace', documentGrant: { ...grant, revision: 8, parentLease: 'FRESH_LIVE_LEASE' } })
    const resumedReady = await service.wait(runId, resumed.jobId, 5000)
    expect(resumedReady, resumedReady.reason).toMatchObject({ status: 'ready', documentDelivery: { status: 'no-change', revision: 8 },
      nativeTargets: { document: { revision: 8 }, contexts: ready.nativeTargets!.contexts } })
    expect(frozenNativeTaskTargetContexts({ ownerRunId: runId, jobId: resumed.jobId, childRunId: resumedChild!.runId,
      child: resumedChild!, paths, receipt: resumedReady.nativeTargets }).size).toBe(2)
    const prior = JSON.parse(await fs.readFile(stateFile, 'utf8'))
    child.input.instruction = 'Model brief deliberately no longer contains target identities'
    await fs.rm(child.input.workspaceRoot!, { recursive: true, force: true })
    expect(frozenNativeTaskTargetContexts({ ownerRunId: runId, jobId, childRunId, child, paths,
      receipt: ready.nativeTargets }).size).toBe(2)
    // A host interruption after the child settled but before the Job published
    // its result is recovered from the original journals, with no executor retry.
    await fs.writeFile(stateFile, JSON.stringify({ ...prior, status: 'running', terminal: false, documentDelivery: undefined }))
    const cold = new DelegationJobService(options), recovered = await cold.status(runId, jobId)
    expect(recovered, recovered.reason).toMatchObject({ status: 'ready', candidateComplete: true,
      documentDelivery: ready.documentDelivery, nativeTargets: ready.nativeTargets })
    expect(engine.start).toHaveBeenCalledTimes(1)
    expect(engine.wait).toHaveBeenCalledTimes(2)
    expect(engine.resume).toHaveBeenCalledTimes(1); expect(engine.stop).not.toHaveBeenCalled()
  } finally {
    await service.cancelRun(runId)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
