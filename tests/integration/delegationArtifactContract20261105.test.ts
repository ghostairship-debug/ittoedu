// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { DelegationExecutionResult } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import type { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const roots: string[] = [], services: DelegationJobService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.cancelRun('parent')))
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })))
})
async function fixture(options: Omit<ConstructorParameters<typeof DelegationJobService>[0], 'directory' | 'copyRootBase'>) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'guoling-artifact-contract-'))
  roots.push(root)
  const locations = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies') }
  const service = new DelegationJobService({ ...locations, ...options })
  services.push(service)
  return { root, service, locations }
}
const usage = { inputTokens: 80, outputTokens: 30, cachedInputTokens: 60, reasoningTokens: 20,
  raw: { input_tokens: 80, output_tokens: 30 } }
const executionFacts = { configuredModel: 'fixture-selected', actualModel: 'fixture-actual', connectionId: 'fixture-connection',
  requestId: 'fixture-request', childRunId: 'fixture-child', candidateComplete: true, summary: '已完成分析；文件交付需由作业封存确认。', usage }
const complete = (taskId: string): DelegationExecutionResult => ({ taskId, status: 'verified', artifacts: [],
  reason: 'Executor completed', externalChangesPossible: false, ...executionFacts })
const nativeInput = (outputs: string[]) => ({ runId: 'parent', jobId: 'native-artifact', taskId: 'artifact-contract',
  permission: 'workspace' as const, sources: [], intent: { goal: 'Deliver the declared candidate files', outputs } })

it.each(['absent', 'parent-is-file'] as const)('keeps executor facts and identifies the missing declared path when %s', async scenario => {
  const name = '交付/分析报告'
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    if (scenario === 'parent-is-file') {
      const parent = path.join(request.copyRoot, '交付')
      await fs.rmdir(parent)
      await fs.writeFile(parent, 'This is a file, not a directory')
    }
    return complete(request.taskId)
  })
  const options = { nativeRunner: { available: () => true, run, message: async () => {} } }
  const h = await fixture(options), input = nativeInput([name])
  await h.service.startNative(input)
  const failed = await h.service.wait('parent', input.jobId, 5000)
  expect(failed).toMatchObject({ status: 'failed', terminal: true, stopped: false, executionStarted: true,
    artifacts: [], ...executionFacts })
  expect(failed.reason).toContain(`未找到声明成果文件“${name}”`)
  expect(failed.reason).toContain('实际保存的相对文件路径')
  expect(failed.reason).not.toContain(h.root)
  expect(failed.reason).not.toMatch(/ENOENT|ENOTDIR|realpath/)
  expect((await h.service.logs('parent', input.jobId)).entries.some(entry => entry.message === failed.reason)).toBe(true)
  // The existing durable job writer, not a second in-memory diagnostic, owns these facts.
  const restored = new DelegationJobService({ ...h.locations, ...options })
  expect(await restored.status('parent', input.jobId)).toMatchObject({ status: 'failed', reason: failed.reason, ...executionFacts })
  expect(await restored.startNative(input)).toMatchObject({ status: 'failed', childRunId: executionFacts.childRunId })
  expect(run).toHaveBeenCalledOnce()
})

it('seals an actual Chinese nested filename without an extension using the unchanged file contract', async () => {
  const name = '校园行动/分析报告', content = '先核对原始总量，再独立审阅结论。'
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    const filename = path.join(request.copyRoot, ...name.split('/'))
    await fs.writeFile(filename, content)
    return complete(request.taskId)
  })
  const h = await fixture({ nativeRunner: { available: () => true, run, message: async () => {} } }), input = nativeInput([name])
  await h.service.startNative(input)
  const ready = await h.service.wait('parent', input.jobId, 5000)
  expect(ready).toMatchObject({ status: 'ready', terminal: true, artifacts: [{ name, byteLength: Buffer.byteLength(content) }], ...executionFacts })
  expect(Buffer.from((await h.service.readArtifact('parent', input.jobId, name)).bytes).toString('utf8')).toBe(content)
  expect(run).toHaveBeenCalledOnce()
})

it('keeps the existing no-tool readonly path: the host saves the returned analysis as report.md', async () => {
  const selection: ModelSelection = { model: 'fixture-selected', parameters: { reasoning: { effort: 'high' } },
    connection: { id: 'fixture-connection', revision: 1, provider: 'fixture', protocol: 'anthropic-messages',
      baseURL: 'https://fixture.invalid', accountId: 'fixture-account', auth: { kind: 'api-key', credentialRef: 'unused-test-only' },
      billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'supported' } } }
  const requests: ModelRequest[] = [], analysis = '四处场所应按原始总量计算总体比例。'
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'readonly-response', actualModel: 'fixture-actual',
      assistant: { role: 'assistant', content: analysis }, toolCalls: [], finishReason: 'stop', usage, nativeResponse: {} }
  } }
  const h = await fixture({ readonlyRunner: new ReadonlyTaskRunner({ provider, parentSelection: () => selection }) })
  await h.service.startReadonly({ runId: 'parent', jobId: 'readonly-report', taskId: 'readonly-contract',
    intent: { goal: 'Return analysis only; do not create files', sources: [] }, sources: [] })
  const ready = await h.service.wait('parent', 'readonly-report', 5000)
  expect(ready).toMatchObject({ status: 'ready', candidateComplete: true, summary: analysis, actualModel: 'fixture-actual', usage,
    artifacts: [{ name: 'report.md' }] })
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ selection, tools: [] })
  expect(Buffer.from((await h.service.readArtifact('parent', 'readonly-report', 'report.md')).bytes).toString('utf8')).toContain(analysis)
})

it('freezes a complete source snapshot with empty styles while retaining nonempty production requirements', async () => {
  const run = vi.fn<NativeTaskRunner['run']>(async request => {
    await fs.writeFile(path.join(request.copyRoot, 'result.css'), '')
    return complete(request.taskId)
  })
  const h = await fixture({ nativeRunner: { available: () => true, run, message: async () => {} } })
  const structure = new TextEncoder().encode(JSON.stringify({ title: '雨水去哪儿', children: [{ text: '一场雨之后' }] }))
  await h.service.startSnapshot({ runId: 'parent', jobId: 'frozen-page', taskId: 'freeze-page', sources: [
    { source: 'course:page/structure.json', name: 'page/structure.json', mimeType: 'application/json', version: 'v1', bytes: structure },
    { source: 'course:page/style.css', name: 'page/style.css', mimeType: 'text/css', version: 'empty-v1', bytes: new Uint8Array() },
  ] })
  const ready = await h.service.wait('parent', 'frozen-page', 5000)
  expect(ready).toMatchObject({ executionKind: 'snapshot', status: 'ready', candidateComplete: true,
    artifacts: [{ name: 'page/structure.json', byteLength: structure.byteLength }, { name: 'page/style.css', byteLength: 0 }] })
  expect(Buffer.from((await h.service.readArtifact('parent', 'frozen-page', 'page/structure.json')).bytes)).toEqual(Buffer.from(structure))
  expect((await h.service.readArtifact('parent', 'frozen-page', 'page/style.css')).bytes).toHaveLength(0)
  expect(run).not.toHaveBeenCalled()
  const reopened = new DelegationJobService(h.locations)
  expect((await reopened.readArtifact('parent', 'frozen-page', 'page/style.css')).bytes).toHaveLength(0)
  const production = nativeInput(['result.css'])
  await h.service.startNative(production)
  expect(await h.service.wait('parent', production.jobId, 5000)).toMatchObject({ status: 'failed', artifacts: [],
    failure: { code: 'artifact-invalid' } })
  expect(run).toHaveBeenCalledOnce()
})
