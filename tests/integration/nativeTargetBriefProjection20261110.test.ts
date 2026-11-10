// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'

const selection: ModelSelection = { model: 'native-target-brief-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } }
const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
  input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })

it.each(['isolated', 'ordinary', 'bad-digest', 'bad-file-version', 'bad-entry', 'explicit-reuse'] as const)(
  'projects only a verified isolated target group while keeping its complete materialized sources (%s)', async mode => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'native-target-brief-'))
    const host = new DocumentHostService(path.join(directory, 'documents')), files = new AgentFileService(host)
    const parent = record('parent', { conversationId: 'parent', taskId: 'parent-task', instruction: 'Parent instruction',
      selection, documents: [], permission: 'workspace' })
    const goal = 'Finish the explicit local target'
    const entry = '__task_target/pages/scene.view.js', dependency = '__task_target/pages/scene.dependencies/helper.view.js'
    const context = { documentId: 'original-document', epoch: 'original-epoch', revision: 7,
      path: 'pages/scene.view.js', project: 'parent-observed-handle', viewport: { width: 960, height: 640 },
      target: { kind: 'container', container: { kind: 'surface', surfaceId: 'scene' } },
      neighbors: [{ title: 'Existing neighbor', frame: { x: 0, y: 0, width: 100, height: 30 }, coordinates: 'surface' }],
      inputs: { access: 'frozen-input', note: 'Frozen material is not a new document writer.',
        entry: { projectPath: 'pages/scene.view.js', path: entry,
          read: { tool: 'file.read', path: mode === 'bad-entry' ? dependency : entry } },
        files: [{ projectPath: 'pages/scene.view.js', path: entry, kind: 'source' },
          { projectPath: 'pages/scene.dependencies/helper.view.js', path: dependency, kind: 'source' }] } }
    const version = 'document:original-document:original-epoch:7'
    const text = JSON.stringify(context), prefix = mode === 'explicit-reuse' ? 'user-picked.glx' : 'project:original-document'
    const sources: PreparedTaskSource[] = [
      { source: 'facts.md', name: 'facts.md', mimeType: 'text/plain', version: 'user-facts-v1',
        bytes: new TextEncoder().encode('EXPLICIT_USER_FACTS'), modelRepresentation: { mimeType: 'text/plain', text: 'EXPLICIT_USER_FACTS' } },
      { source: prefix + '#project:pages/scene.view.js', name: entry, mimeType: 'text/plain', version,
        bytes: new TextEncoder().encode('CURRENT_TARGET_SOURCE') },
      { source: prefix + '#project:pages/scene.dependencies/helper.view.js', name: dependency, mimeType: 'text/plain',
        version: mode === 'bad-file-version' ? 'document:original-document:original-epoch:8' : version,
        bytes: new TextEncoder().encode('COMPLETE_DEPENDENCY_SOURCE') },
      { source: 'project:original-document#project:unmatched.txt', name: 'unmatched.txt', mimeType: 'text/plain', version,
        bytes: new TextEncoder().encode('NOT_COVERED_BY_TARGET_MANIFEST') },
      { source: 'task-target:parent', name: '__task_target_context.json', mimeType: 'application/json',
        version: mode === 'bad-digest' ? 'unverified-context-version' : documentDigest(context),
        bytes: new TextEncoder().encode(text), modelRepresentation: { mimeType: 'application/json', text } },
    ]
    const originalSources = structuredClone(sources)
    // Every valid-digest case exercises the existing whole-tree relocation.
    // The invalid digest case stays at its original path so relocation cannot rehash it.
    const output = mode === 'bad-digest' ? 'candidate.md' : 'facts.md', relocated = mode === 'bad-digest' ? '' : 'inputs/'
    let child!: ExecutionRunRecord
    const engine: NativeExecutionEnginePort = {
      workflowHandoff: async () => mode === 'ordinary' ? undefined : { name: 'isolated-target', revision: 1,
        current: { id: 'worker', task: goal, inputs: {} }, context: { mode: 'isolated', capabilityProfile: 'general', skills: [] } },
      start: async (input, _continuation, onPrepared) => {
        child = record('child', input); await onPrepared?.(child)
        const marker = '共享约定、目标、来源版本和成果如下：\n'
        const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
        const target = brief.sources.find((source: { source: string }) => source.source === 'task-target:parent')
        expect(input.documents).toEqual([])
        expect(target.path).toBe(relocated + '__task_target_context.json')
        const readContext = { runId: 'child', workspaceRoot: input.workspaceRoot!, permission: 'workspace' as const }
        const result = await files.execute(readContext, 'file.read', { path: target.path, limit: 64000 }, 'read-full-manifest')
        expect(typeof (result.data as { text: unknown }).text).toBe('string')
        const manifestText = (result.data as { text: string }).text, manifest = JSON.parse(manifestText)
        expect(manifest.inputs.files.map((file: { path: string }) => file.path)).toEqual([relocated + entry, relocated + dependency])
        expect(manifest.inputs.entry.path).toBe(relocated + entry)
        const sourceRead = await files.execute(readContext, 'file.read', { path: manifest.inputs.files[0].path }, 'read-entry')
        const dependencyRead = await files.execute(readContext, 'file.read', { path: manifest.inputs.files[1].path }, 'read-dependency')
        expect(sourceRead).toMatchObject({ data: { text: 'CURRENT_TARGET_SOURCE' } })
        expect(dependencyRead).toMatchObject({ data: { text: 'COMPLETE_DEPENDENCY_SOURCE' } })
        for (const source of sources.filter(source => !source.source.startsWith('task-target:')))
          expect(new Uint8Array(await fs.readFile(path.join(input.workspaceRoot!, relocated + source.name)))).toEqual(source.bytes)
        expect(brief.sources.find((source: { source: string }) => source.source === 'facts.md')).toMatchObject({
          path: relocated + 'facts.md', version: 'user-facts-v1', representation: { mimeType: 'text/plain' } })
        expect(brief.sources.some((source: { path: string }) => source.path === relocated + 'unmatched.txt')).toBe(true)
        expect(brief.requirements).toHaveLength(1)
        expect(brief.sources.some((source: { source: string }) => source.source === 'task-requirements:parent')).toBe(true)
        if (mode === 'isolated') {
          expect(brief.sources).toHaveLength(sources.length - 2 + 1)
          expect(target).not.toHaveProperty('text')
          expect(target.read).toEqual({ tool: 'file.read', input: { path: target.path } })
          expect(target.summary).toMatchObject({ documentId: context.documentId, epoch: context.epoch, revision: 7,
            target: context.target, viewport: context.viewport, neighbors: context.neighbors,
            inputs: { fileCount: 2, entry: { path: relocated + entry, read: { tool: 'file.read', path: relocated + entry } },
              access: 'frozen-input', note: context.inputs.note } })
          expect(target.summary.inputs).not.toHaveProperty('files')
          expect(target.version).toBe(documentDigest(manifest))
          expect(target.byteLength).toBe(new TextEncoder().encode(manifestText).byteLength)
          expect(brief.requirements[0].mode).toBe('isolated')
          expect(JSON.stringify(brief)).not.toContain('COMPLETE_DEPENDENCY_SOURCE')
        } else {
          expect(brief.sources).toHaveLength(sources.length + 1)
          expect(target.text).toBe(manifestText)
          expect(target).not.toHaveProperty('summary')
          expect(target).not.toHaveProperty('read')
        }
        await fs.writeFile(path.join(input.workspaceRoot!, output), 'reviewable candidate')
        return child
      },
      resume: async () => { throw new Error('No continuation') },
      read: async id => id === 'parent' ? parent : id === 'child' ? child : null,
      wait: async () => ({ ...child, status: 'completed' }), stop: async () => child,
      subscribe: () => () => {}, message: async () => parent,
    }
    const service = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
      nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
    try {
      await service.startNative({ runId: 'parent', jobId: 'target-brief', taskId: 'target-call', permission: 'workspace', sources,
        intent: { goal, target: { path: context.path }, outputs: [output],
          sources: ['facts.md', ...(mode === 'explicit-reuse' ? ['user-picked.glx'] : [])] } })
      const ready = await service.wait('parent', 'target-brief', 5000)
      expect(ready, ready.reason).toMatchObject({ status: 'ready', candidateComplete: true })
      expect(sources).toEqual(originalSources)
    } finally {
      await service.cancelRun('parent'); files.releaseRun('child')
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }
  })

