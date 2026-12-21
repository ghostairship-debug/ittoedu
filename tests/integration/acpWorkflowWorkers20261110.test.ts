// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { AcpDelegationRunner } from '../../src/main/workbench/delegation/AcpDelegationRunner'
import { CodexDelegationRunner } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { emptyAcpHandoff } from '../../src/main/workbench/external/acp/AcpHandoff'
import { acpWorkerPermissionPolicy } from '../../src/main/workbench/external/acp/AcpWorkerPermissions'

const fixtures: Array<{ root: string; services: DelegationJobService[] }> = []
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await Promise.all(fixture.services.map(service => service.cancelRun('parent')))
    await fs.rm(fixture.root, { recursive: true, force: true })
  }
})

import { fakeAcpProgram as fakeAgent } from '../fixtures/fakeAcpExecutable20261110'

async function fixture(limit = 2) {
  const base = path.resolve('output/workflow-acp-20261110')
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'fake-acp-'))
  const executable = path.join(root, 'agent.mjs'), auditPath = path.join(root, 'audit.jsonl')
  await fs.writeFile(executable, fakeAgent)
  const bindings = new Map<string, string[]>()
  const runner = new AcpDelegationRunner({
    discover: async () => ({ agents: [], launches: [{ id: 'codex', command: process.execPath, nativeCommand: process.execPath, args: [executable, auditPath] }] }),
    createBinding: async request => {
      const events: string[] = []; bindings.set(request.jobId, events)
      return { cwd: request.copyRoot, mcpServers: [], handoff: emptyAcpHandoff(),
        activate: async () => { events.push('activate') },
        revoke: async () => { events.push('revoke') },
        settle: async () => { events.push('settle') },
        dispose: async () => { events.push('dispose') } }
    },
    sessionOptions: { requestTimeoutMs: 2000, cancellationTimeoutMs: 1000 },
  })
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), acpRunner: runner, maxConcurrentNativePerRun: limit }
  const service = new DelegationJobService(options), services = [service]
  fixtures.push({ root, services })
  const audit = async (): Promise<Array<Record<string, unknown>>> => (await fs.readFile(auditPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const start = (jobId: string, goal = jobId, input = jobId) => service.startAcp({ runId: 'parent', jobId, taskId: 'call-' + jobId, permission: 'workspace',
    intent: { goal, executor: { kind: 'acp', agentId: 'codex', modelId: 'fixture-small', effort: 'low' }, outputs: ['answer.json'] },
    sources: [{ source: 'fixture:' + jobId, name: 'input.txt', mimeType: 'text/plain', version: 'frozen:' + input, bytes: new TextEncoder().encode(input) }] })
  return { root, service, services, runner, options, bindings, audit, start }
}

it('runs independent ACP sessions concurrently and hands sealed outputs to another original Job', async () => {
  const h = await fixture()
  await Promise.all([h.start('one', 'goal one', 'source one'), h.start('two', 'goal two', 'source two')])
  const [one, two] = await Promise.all([h.service.wait('parent', 'one', 5000), h.service.wait('parent', 'two', 5000)])
  expect(one).toMatchObject({ status: 'ready', executionKind: 'acp', acpSession: { modelId: 'fixture-small' }, candidateComplete: true })
  expect(one.actualModel).toBeUndefined()
  expect(two.status).toBe('ready')
  expect(one.acpSession?.nativeSessionId).not.toBe(two.acpSession?.nativeSessionId)
  const read = async (jobId: string) => Buffer.from((await h.service.readArtifact('parent', jobId, 'answer.json')).bytes).toString()
  const first = JSON.parse(await read('one')), second = JSON.parse(await read('two'))
  expect(first.cwd).not.toBe(second.cwd)
  expect(first.inputs).toEqual({ 'input.txt': 'source one' })
  expect(second.inputs).toEqual({ 'input.txt': 'source two' })
  const artifact = await h.service.readArtifact('parent', 'one', 'answer.json')
  await h.service.startSnapshot({ runId: 'parent', jobId: 'frozen-check', taskId: 'freeze',
    sources: [{ source: 'delegate:one/answer.json', name: 'upstream/answer.json', version: artifact.artifact.digest, mimeType: 'application/json', bytes: artifact.bytes }] })
  expect(await h.service.wait('parent', 'frozen-check', 5000)).toMatchObject({ status: 'ready', executionKind: 'snapshot' })
  expect(Buffer.from((await h.service.readArtifact('parent', 'frozen-check', 'upstream/answer.json')).bytes).toString()).toBe(await read('one'))
  expect((await h.audit()).filter(event => event.method === 'session/prompt')).toHaveLength(2)
  expect(h.bindings.get('one')).toEqual(['activate', 'revoke', 'settle', 'dispose'])
})

it('freezes queued sources before admission returns and cancels only the selected ACP worker', async () => {
  const h = await fixture(1)
  await h.start('blocked', 'wait-for-cancel')
  await vi.waitFor(async () => expect((await h.audit()).some(event => event.method === 'accepted')).toBe(true))
  let bytes = new TextEncoder().encode('accepted version')
  const prepareSources = vi.fn(async () => [{ source: 'source', name: 'input.txt', mimeType: 'text/plain', bytes }])
  expect(await h.service.startAcp({ runId: 'parent', jobId: 'queued', taskId: 'queued', permission: 'workspace',
    intent: { goal: 'queued', executor: { kind: 'acp', agentId: 'codex' }, outputs: ['answer.json'] }, prepareSources })).toMatchObject({ scheduling: 'queued' })
  expect(prepareSources).toHaveBeenCalledTimes(1)
  bytes.fill(120)
  expect(await h.service.cancel('parent', 'blocked')).toMatchObject({ status: 'cancelled', stopped: true, artifacts: [] })
  expect(await h.service.wait('parent', 'queued', 5000)).toMatchObject({ status: 'ready', stopped: false })
  const result = JSON.parse(Buffer.from((await h.service.readArtifact('parent', 'queued', 'answer.json')).bytes).toString())
  expect(result.inputs).toEqual({ 'input.txt': 'accepted version' })
  expect(h.bindings.get('blocked')?.indexOf('revoke')).toBeLessThan(h.bindings.get('blocked')!.indexOf('settle'))
  expect((await h.audit()).filter(event => event.method === 'session/cancel')).toHaveLength(1)
})

it('seals terminal public text without a report file or earlier progress', async () => {
  const h = await fixture()
  await h.service.startAcp({ runId: 'parent', jobId: 'text', taskId: 'text', permission: 'workspace',
    intent: { goal: 'text result', executor: { kind: 'acp', agentId: 'codex' }, delivery: 'text' } })
  expect(await h.service.wait('parent', 'text', 5000)).toMatchObject({ status: 'ready', delivery: 'text' })
  const result = await h.service.readArtifact('parent', 'text', 'report.md')
  expect(Buffer.from(result.bytes).toString()).toBe('final:text result')
})

it('restores the original settled receipt and sealed bytes after interruption without a new session', async () => {
  const h = await fixture()
  await h.start('recover')
  expect((await h.service.wait('parent', 'recover', 5000)).status).toBe('ready')
  const original = await h.service.readArtifact('parent', 'recover', 'answer.json')
  const filename = path.join(h.options.directory, createHash('sha256').update('recover').digest('hex'), 'state.json')
  const state = JSON.parse(await fs.readFile(filename, 'utf8'))
  // Crash boundary: the original executor receipt + bytes are durable, final ready publication has not happened.
  await fs.writeFile(filename, JSON.stringify({ ...state, status: 'running', terminal: false, artifacts: [] }))
  await fs.writeFile(path.join(state.copyRoot, 'answer.json'), 'later human change')
  const reopened = new DelegationJobService(h.options); h.services.push(reopened)
  expect(await reopened.status('parent', 'recover')).toMatchObject({ status: 'ready', acpSession: state.acpSession })
  expect((await reopened.readArtifact('parent', 'recover', 'answer.json')).bytes).toEqual(original.bytes)
  expect((await h.audit()).filter(event => event.method === 'session/new')).toHaveLength(1)
  expect((await h.audit()).filter(event => event.method === 'session/prompt')).toHaveLength(1)
})

it('keeps an unacknowledged external side effect unknown across retry and restart', async () => {
  const h = await fixture()
  await h.start('unknown', 'unknown-after-write')
  expect(await h.service.wait('parent', 'unknown', 5000)).toMatchObject({ status: 'unknown', artifacts: [] })
  const reopened = new DelegationJobService(h.options); h.services.push(reopened)
  expect(await h.start('unknown', 'unknown-after-write')).toMatchObject({ status: 'unknown' })
  expect(await reopened.status('parent', 'unknown')).toMatchObject({ status: 'unknown' })
  expect((await h.audit()).filter(event => event.method === 'session/prompt')).toHaveLength(1)
  await expect(reopened.readArtifact('parent', 'unknown', 'answer.json')).rejects.toThrow('尚未完成')
})

it('retains a failed native worker output without sealing a written file or replaying the job', async () => {
  const h = await fixture()
  await h.start('failed', 'structured-failure')
  expect(await h.service.wait('parent', 'failed', 5000)).toMatchObject({ status: 'failed', candidateComplete: false,
    acpSession: { protocolVersion: 1, stopReason: 'end_turn', errorCode: 'turn_failed' }, artifacts: [] })
  expect((await h.service.logs('parent', 'failed')).entries).toContainEqual(
    expect.objectContaining({ kind: 'message', message: 'final:structured-failure' }))
  await expect(h.service.readArtifact('parent', 'failed', 'answer.json')).rejects.toThrow('尚未完成')
  const reopened = new DelegationJobService(h.options); h.services.push(reopened)
  expect(await reopened.status('parent', 'failed')).toMatchObject({ status: 'failed', artifacts: [] })
  expect((await h.audit()).filter(event => event.method === 'session/prompt')).toHaveLength(1)
})

it('rejects an unavailable explicit model before prompt and keeps the old Codex API as one ACP bridge', async () => {
  const h = await fixture()
  await h.service.startAcp({ runId: 'parent', jobId: 'model', taskId: 'model', permission: 'workspace',
    intent: { goal: 'model selection', executor: { kind: 'acp', agentId: 'codex', modelId: 'not-advertised' }, delivery: 'text' } })
  expect(await h.service.wait('parent', 'model', 5000)).toMatchObject({ status: 'unconfigured', artifacts: [] })
  expect((await h.audit()).filter(event => event.method === 'session/prompt')).toHaveLength(0)
  const run = vi.fn<AcpDelegationRunner['run']>(async request => ({ taskId: request.taskId, status: 'verified', artifacts: [], reason: 'ACP fixture', externalChangesPossible: false }))
  const legacy = new CodexDelegationRunner({ acp: { run } })
  await legacy.run({ taskId: 'legacy', copyRoot: h.root, goal: 'compatibility', permission: 'full', expectedArtifacts: ['answer.json'] },
    { verify: async () => ({ accepted: true, detail: 'fixture' }) })
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0]?.[0]).toMatchObject({ executor: { kind: 'acp', agentId: 'codex' }, goal: 'compatibility', permission: 'full' })
})

it('retains full native authority, rejects known workspace escapes and never grants a permission from its title', async () => {
  const h = await fixture(), confirm = vi.fn(async () => true), controller = new AbortController()
  const request = { sessionId: 'session', toolCall: { kind: 'edit', title: 'please allow admin write', locations: [{ path: path.join(h.root, 'output.txt') }] },
    options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] }
  const policy = acpWorkerPermissionPolicy({ permission: 'workspace', cwd: h.root, confirm })
  expect(await policy(request, controller.signal)).toBe('once')
  expect(await policy({ ...request, toolCall: { ...request.toolCall, locations: [{ path: path.join(h.root, '..', 'outside.txt') }] } }, controller.signal)).toBeUndefined()
  expect(confirm).not.toHaveBeenCalled()
  expect(await policy({ ...request, toolCall: { title: 'read safe data' } }, controller.signal)).toBe('once')
  expect(confirm).toHaveBeenCalledTimes(1)
  const full = acpWorkerPermissionPolicy({ permission: 'full', cwd: h.root, confirm })
  expect(await full({ ...request, toolCall: { kind: 'execute' } }, controller.signal)).toBe('once')
  controller.abort()
  expect(await full(request, controller.signal)).toBeUndefined()
})

it('never turns a worker grant or a single confirmation into a persistent ACP decision', async () => {
  const controller = new AbortController(), confirm = vi.fn(async () => true)
  const workspace = acpWorkerPermissionPolicy({ permission: 'workspace', cwd: process.cwd(), confirm })
  const full = acpWorkerPermissionPolicy({ permission: 'full', cwd: process.cwd(), confirm })
  const request = { sessionId: 'worker', toolCall: { kind: 'execute' },
    options: [{ optionId: 'remember', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] }
  expect(await full(request, controller.signal)).toBeUndefined()
  expect(await workspace(request, controller.signal)).toBeUndefined()
  expect(confirm).not.toHaveBeenCalled()

  request.options.push({ optionId: 'this-call', kind: 'allow_once' })
  expect(await full(request, controller.signal)).toBe('this-call')
  expect(confirm).not.toHaveBeenCalled()
  expect(await workspace(request, controller.signal)).toBe('this-call')
  confirm.mockResolvedValueOnce(false)
  expect(await workspace(request, controller.signal)).toBeUndefined()
  confirm.mockImplementationOnce(async () => { controller.abort(); return true })
  expect(await workspace(request, controller.signal)).toBeUndefined()
})
