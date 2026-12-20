// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexDelegationRunner, type CodexDelegationRequest } from '../../src/main/workbench/delegation/CodexDelegationRunner'
import { createStdioAcpTransport } from '../../src/main/workbench/external/acp/AcpAgentSession'
import { fakeAcpProgram } from '../fixtures/fakeAcpExecutable20261110'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'g20-delegation-acp-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const executable = path.join(root, 'fake-acp.mjs'), audit = path.join(root, 'audit.jsonl')
  await writeFile(executable, fakeAcpProgram)
  return { root, executable, audit }
}
const request = (root: string, goal = 'Create a checked test artifact'): CodexDelegationRequest => ({
  taskId: 'parent-child-1', goal, copyRoot: root, permission: 'workspace', expectedArtifacts: ['answer.txt'],
})
const options = (value: Awaited<ReturnType<typeof fixture>>) => ({
  discover: async () => ({ agents: [], launches: [{ id: 'codex' as const, command: process.execPath, nativeCommand: process.execPath, args: [value.executable, value.audit] }] }),
})

it('uses the ACP receipt and real artifact readback for the old API without a fixed model or JSONL loop', async () => {
  const f = await fixture(), events: string[] = []
  const runner = new CodexDelegationRunner({ acpOptions: options(f) })
  const result = await runner.run(request(f.root), { onEvent: event => events.push(event.kind),
    verify: async input => ({ accepted: JSON.parse(await readFile(input.artifacts[0].path, 'utf8')).goal === request(f.root).goal, detail: '成果已回读' }) })
  expect(result).toMatchObject({ status: 'verified', verification: { accepted: true },
    acpSession: { agentId: 'codex', modelId: 'fixture-small', phase: 'settled', stopReason: 'end_turn' } })
  expect(result.actualModel).toBeUndefined()
  expect(result.configuredModel).toBeUndefined(); expect(result.configuredSpeed).toBeUndefined()
  expect(events).toContain('finished')
  const audit = await readFile(f.audit, 'utf8')
  expect(audit).toContain('session/prompt'); expect(audit).not.toContain('gpt-6-luna')
})

it('refuses a former native executable instead of treating it as an ACP adapter or invoking the old loop', async () => {
  const f = await fixture(), launch = vi.fn()
  const runner = new CodexDelegationRunner({ acp: { run: launch } })
  const result = await runner.run({ ...request(f.root), executablePath: process.execPath }, { verify: vi.fn() })
  expect(result).toMatchObject({ status: 'unconfigured', externalChangesPossible: false })
  expect(result.reason).toContain('ACP'); expect(launch).not.toHaveBeenCalled()
})

it('keeps cancellation unknown if owned-process cleanup cannot be confirmed and never verifies a late artifact', async () => {
  const f = await fixture(), controller = new AbortController(), verify = vi.fn()
  const runner = new CodexDelegationRunner({ acpOptions: { ...options(f),
    createTransport: (launch, cwd) => {
      const transport = createStdioAcpTransport({ command: launch.command, args: launch.args, cwd })
      return { ...transport, close: async () => { await transport.close(); throw new Error('fixture process-tree cleanup unconfirmed') } }
    },
  } })
  const result = await runner.run(request(f.root, 'wait-for-cancel'), {
    signal: controller.signal, onEvent: event => { if (event.kind === 'started') controller.abort() }, verify,
  })
  expect(result).toMatchObject({ status: 'unknown', externalChangesPossible: true })
  expect(verify).not.toHaveBeenCalled()
})

it('keeps refused turns, rejected verification and outside artifacts from becoming successful delegation', async () => {
  const f = await fixture(), verify = vi.fn(async () => ({ accepted: false, detail: 'actual candidate rejected' }))
  const runner = new CodexDelegationRunner({ acpOptions: options(f) })
  expect(await runner.run(request(f.root, 'refusal'), { verify })).toMatchObject({ status: 'failed' })
  expect(verify).not.toHaveBeenCalled()
  expect(await runner.run(request(f.root), { verify })).toMatchObject({ status: 'failed', reason: 'actual candidate rejected' })
  const escaped = await runner.run({ ...request(f.root), expectedArtifacts: ['../other.txt'] }, { verify })
  expect(escaped.status).toBe('unconfigured')
  expect(verify).toHaveBeenCalledTimes(1)
})

it('keeps ACP output alive after more than 32 MiB of legitimate stdout and stderr', async () => {
  const f = await fixture(), runner = new CodexDelegationRunner({ acpOptions: options(f) })
  const result = await runner.run(request(f.root, 'large-output'), {
    verify: async input => ({ accepted: JSON.parse(await readFile(input.artifacts[0].path, 'utf8')).goal === 'large-output', detail: 'large output preserved' }),
  })
  expect(result.status).toBe('verified')
  expect(result.diagnostic?.length).toBe(4000)
  expect(result.diagnostic).toBe('y'.repeat(4000))
}, 15_000)
