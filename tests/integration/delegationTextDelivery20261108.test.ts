// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { workbenchServiceSchemas } from '../../src/core/tools/WorkbenchServiceTools'
import type { DelegationExecutionResult } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.cancelRun('parent')))
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })))
})
const input = { runId: 'parent', jobId: 'native-text', taskId: 'text-delivery', permission: 'workspace' as const,
  intent: { goal: '使用工具核对来源，只交付文字', delivery: 'text' as const } }
const result: DelegationExecutionResult = { taskId: input.taskId, status: 'verified', artifacts: [],
  candidateComplete: true, childRunId: 'child', summary: 'A compact summary is not a final deliverable.',
  reason: 'child completed', externalChangesPossible: true }
async function fixture(run: NativeTaskRunner['run']) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-text-delivery-'))
  roots.push(root)
  const locations = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const options = { ...locations, nativeRunner: { run, available: () => true, message: async () => {} } }
  const service = new DelegationJobService(options)
  services.push(service)
  return { service, options }
}

it('requires an explicit, exclusive text branch on agent and resume; omitted delivery still requires actual files', () => {
  for (const name of ['delegate.agent', 'delegate.resume'] as const) {
    const task = { goal: 'one unit', ...(name === 'delegate.resume' ? { job: 'old-job' } : {}) }
    const schema = workbenchServiceSchemas[name]
    expect(schema.safeParse({ ...task, delivery: 'text' }).success).toBe(true)
    expect(schema.safeParse({ ...task, outputs: ['candidate.html'] }).success).toBe(true)
    expect(schema.safeParse(task).success).toBe(false)
    expect(schema.safeParse({ ...task, outputs: [] }).success).toBe(false)
    expect(schema.safeParse({ ...task, delivery: 'text', outputs: ['missing.html'] }).success).toBe(false)
  }
})

it('seals the full final body with incomplete status and keeps a frozen report.md source intact', async () => {
  const text = '完整保留目前正文，任务仍有未完部分。'.repeat(700)
  let workspace = ''
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    workspace = request.copyRoot
    expect(request.sources[0].name).toBe('report.md')
    return { ...result, textDelivery: { text, complete: false } }
  })
  const h = await fixture(run)
  await h.service.startNative({ ...input, sources: [{ source: 'report.md', name: 'report.md', mimeType: 'text/markdown',
    bytes: new TextEncoder().encode('原始材料，不可被宿主报告覆盖'), version: 'frozen' }] })
  const ready = await h.service.wait('parent', input.jobId, 5000)
  expect(ready).toMatchObject({ status: 'ready', candidateComplete: false, childRunId: 'child',
    artifacts: [{ name: 'report.md', byteLength: Buffer.byteLength(text) }] })
  expect(ready.summary).toContain('文字成果已封存（不完整）')
  expect(ready.summary).toContain(`${input.jobId}@report.md`)
  expect(ready.summary).not.toContain(text.slice(0, 30))
  expect(ready.summary).not.toContain(result.summary)
  expect(await fs.readFile(path.join(workspace, 'report.md'), 'utf8')).toBe('原始材料，不可被宿主报告覆盖')
  const restored = new DelegationJobService(h.options)
  expect((await restored.status('parent', input.jobId)).summary).toBe(ready.summary)
  const sealed = await restored.readArtifact('parent', input.jobId, 'report.md')
  expect(Buffer.from(sealed.bytes).toString()).toBe(text)
  expect(sealed.candidateComplete).toBe(false)
})

it('does not seal a progress summary when the executor has no authoritative final text', async () => {
  const h = await fixture(async () => result)
  await h.service.startNative(input)
  const failed = await h.service.wait('parent', input.jobId, 5000)
  expect(failed).toMatchObject({ status: 'failed', childRunId: 'child', artifacts: [] })
  expect(failed.summary).toContain('无可交付的封存正文')
  expect(failed.summary).not.toContain(result.summary)
  expect(failed.reason).toContain('没有可封存的最终正文')
  await expect(h.service.readArtifact('parent', input.jobId, 'report.md')).rejects.toMatchObject({ code: 'artifact-not-ready' })
})

it.each(['progress', 'truncated', 'failed'] as const)('does not promote %s child text into a completed text delivery', async mode => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-text-final-'))
  roots.push(root)
  const selection = { model: 'fixture', connection: { id: 'fixture' } } as ModelSelection
  const parent: ExecutionRunRecord = { schemaVersion: 1, runId: 'parent', version: 1, status: 'running',
    createdAt: 0, updatedAt: 0, messages: [], tools: [], requests: [], initialMessageCount: 0,
    input: { conversationId: 'fixture', taskId: 'fixture', instruction: 'fixture', selection, permission: 'workspace', documents: [] } }
  const child: ExecutionRunRecord = { ...parent, runId: 'child', status: mode === 'failed' ? 'failed' : 'completed', initialMessageCount: 0,
    messages: [{ role: 'assistant', content: '仅进度或截断正文' }], tools: [],
    requests: [{ requestId: 'request', state: 'completed', finishReason: mode === 'truncated' ? 'length' : 'stop',
      ...(mode !== 'progress' ? { assistantMessageIndex: 0 } : {}) }] }
  const port = { read: async () => parent, start: async () => child, wait: async () => child,
    subscribe: () => () => {}, stop: async () => child } as unknown as NativeExecutionEnginePort
  const runner = new NativeTaskRunner({ engine: () => port })
  const settled = await runner.run({ ...input, copyRoot: root, sources: [] })
  expect(settled).toMatchObject({ status: 'failed', candidateComplete: false, childRunId: 'child' })
  expect(settled.textDelivery).toBeUndefined()
})
