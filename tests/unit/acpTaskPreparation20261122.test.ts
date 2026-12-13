// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { AcpDelegationRunner, type AcpDelegationRequest } from '../../src/main/workbench/delegation/AcpDelegationRunner'
import type { AcpDomainBinding } from '../../src/main/workbench/external/acp/AcpAgentHost'
import { emptyAcpHandoff } from '../../src/main/workbench/external/acp/AcpHandoff'
import { acpTransportFixture } from '../fixtures/acpTransportFixture'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture(activate: AcpDomainBinding['activate']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-acp-preparation-'))
  roots.push(root)
  const events: string[] = []
  let peer: ReturnType<typeof acpTransportFixture>
  peer = acpTransportFixture({ onPrompt: () => {
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '当前单元的完整成果' } })
    peer.finish()
  } })
  const runner = new AcpDelegationRunner({
    discover: async () => ({ agents: [], launches: [{ id: 'codex', command: 'fixture-only', args: [] }] }),
    createTransport: () => peer.transport,
    createBinding: async () => ({ cwd: root, mcpServers: [], handoff: emptyAcpHandoff(),
      activate: async input => { events.push('activate'); return activate(input) },
      revoke: async () => { events.push('revoke') },
      settle: async () => { events.push('settle') },
      dispose: async () => { events.push('dispose') } }),
    sessionOptions: { requestTimeoutMs: 1000, cancellationTimeoutMs: 200 },
  })
  const request: AcpDelegationRequest = { runId: 'parent', jobId: 'worker', taskId: 'worker-task',
    goal: '完成当前工作单元', copyRoot: root, permission: 'workspace', executor: { kind: 'acp', agentId: 'codex' },
    capabilityProfile: 'glx', skills: ['orchestrate-courseware#references/production.md'],
    delivery: 'text', expectedArtifacts: [] }
  return { runner, request, peer, events }
}

it('puts owner-prepared Skill content in the first worker prompt and preserves the original receipt', async () => {
  let task: unknown
  const method = { skill: 'orchestrate-courseware', path: 'references/production.md', result: { kind: 'read' as const,
    data: { skill: 'orchestrate-courseware', path: 'references/production.md', version: 'production-v3',
      content: '使用当前单元目标、必要材料和共享约定制作。', truncated: false } } }
  const h = await fixture(async input => {
    task = structuredClone(input)
    return { taskSkills: [method], capabilityContext: '当前任务能力：glx；按需调用 tools.load。' }
  })
  const result = await h.runner.run(h.request, { verify: async () => ({ accepted: true, detail: 'unused for text' }) })
  expect(task).toEqual({ taskId: 'worker-task', documents: [], capabilityProfile: 'glx',
    skills: ['orchestrate-courseware#references/production.md'] })
  const prompts = h.peer.calls.filter(call => call.method === 'session/prompt')
  expect(prompts).toHaveLength(1)
  const content = prompts[0].params?.prompt as Array<{ type: string; text: string }>
  const brief = JSON.parse(content[0].text)
  expect(brief).toMatchObject({ task: { runId: 'parent', jobId: 'worker', taskId: 'worker-task' }, goal: h.request.goal })
  expect(brief.instructions).not.toContain('先用果铃 MCP 的 skills.read')
  const skill = content.find(block => block.text.startsWith('本任务明确指定的 Skill'))!
  expect(JSON.parse(skill.text.slice(skill.text.indexOf('\n') + 1))).toEqual(method)
  expect(result).toMatchObject({ status: 'verified', candidateComplete: true, externalChangesPossible: true,
    textDelivery: { text: '当前单元的完整成果', complete: true },
    acpSession: { nativeSessionId: 'fixture-session', phase: 'settled', stopReason: 'end_turn' } })
  expect(h.events).toEqual(['activate', 'revoke', 'settle', 'dispose'])
})

it('revokes a worker stopped during method preparation without sending the late prompt', async () => {
  const started = deferred(), prepared = deferred(), controller = new AbortController()
  const h = await fixture(async () => {
    started.resolve(); await prepared.promise
    return { taskSkills: [{ skill: 'user/method', result: { kind: 'read', data: { content: '迟到正文' } } }], capabilityContext: '' }
  })
  const run = h.runner.run(h.request, { signal: controller.signal, verify: async () => ({ accepted: true, detail: 'unused' }) })
  await started.promise; controller.abort(); prepared.resolve()
  expect(await run).toMatchObject({ status: 'cancelled', externalChangesPossible: false,
    acpSession: { nativeSessionId: 'fixture-session', phase: 'settled' } })
  expect(h.peer.calls.some(call => call.method === 'session/prompt')).toBe(false)
  expect(h.events.indexOf('revoke')).toBeLessThan(h.events.indexOf('settle'))
  expect(h.peer.closeCount).toBeGreaterThan(0)
})

it('uses only the prepared general planning profile despite an explicit GLX source profile', async () => {
  const h = await fixture(async () => ({ taskSkills: [], capabilityContext: '当前任务能力：general。' }))
  h.request.skills = ['orchestrate-courseware#references/presentation-script.md']
  const result = await h.runner.run(h.request, { verify: async () => ({ accepted: true, detail: 'unused for text' }) })
  const content = h.peer.calls.find(call => call.method === 'session/prompt')?.params?.prompt as Array<{ text: string }>
  expect(JSON.parse(content[0].text)).toMatchObject({ skills: h.request.skills })
  expect(JSON.parse(content[0].text)).not.toHaveProperty('capabilityProfile')
  expect(content.filter(block => block.text.includes('当前任务能力：general'))).toHaveLength(1)
  expect(content.some(block => block.text.includes('"capabilityProfile":"glx"'))).toBe(false)
  expect(result.status).toBe('verified')
})
