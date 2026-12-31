// @vitest-environment node
import { registryDocuments } from '../fixtures/registryDocuments'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { createDocumentJournal } from '../../src/main/workbench/documentJournal'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

vi.mock('../../src/main/workbench/localProjectProcess', () => ({
  startProjectProcess: vi.fn(),
}))

function testSelection(): ModelSelection {
  return {
    model: 'local-audit-fixture',
    outputLimit: 2048,
    connection: {
      id: 'local-fixture',
      revision: 1,
      provider: 'fixture',
      protocol: 'openai-chat',
      baseURL: 'https://fixture.invalid/v1',
      accountId: 'fixture-account',
      auth: { kind: 'api-key', credentialRef: 'unused' },
      billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' },
    },
  }
}

describe('deepAuditBatchN', () => {
  it('CR-06: publishes cancellation and restores running state when a programmatic write retires during approval', async () => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'batch-n-cr06-'))
    try {
      const targetPath = path.join(directory, 'note.md')
      await fs.writeFile(targetPath, '# 原始\n', 'utf8')
      const driver = new MarkdownDriver()
      const journal = createDocumentJournal({ directory: path.join(directory, 'documents') })
      const registry = new DocumentRegistry({ drivers: [driver], persistence: journal, createId: randomUUID, bindingKey: binding => binding.path })
      const opened = await registry.open({ kind: 'file', path: targetPath, version: 'v1', bindingVersion: 1 }, async () => driver.load(new TextEncoder().encode('# 原始\n')))
      const identity = opened.readIdentity()
      const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
      const runs = new ExecutionRunStore(path.join(directory, 'runs'))
      const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
      let approvalSeen!: () => void
      const approvalPublished = new Promise<void>(resolve => { approvalSeen = resolve })
      let releaseSecondTurn!: () => void
      const secondTurnHeld = new Promise<void>(resolve => { releaseSecondTurn = resolve })
      let secondTurnStarted!: () => void
      const secondTurnEntered = new Promise<void>(resolve => { secondTurnStarted = resolve })
      let turns = 0
      const complete = (request: ModelRequest, id?: string, name?: string, input?: unknown): Extract<ModelEvent, { type: 'response.completed' }> => {
        const calls = id ? [{ id, name: name!, argumentsText: JSON.stringify(input) }] : []
        return {
          requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${turns}`,
          nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
          assistant: {
            role: 'assistant', content: calls.length ? '' : '结束',
            ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}),
          },
        }
      }
      const provider: ModelProvider = {
        async *stream(request): AsyncGenerator<ModelEvent> {
          turns++
          if (turns === 1) {
            yield complete(request, 'ptc', 'programmatic.execute', { code: 'fire-and-forget write' })
            return
          }
          secondTurnStarted()
          await secondTurnHeld
          yield complete(request)
        },
      }
      const programmatic = new ProgrammaticToolRunner({
        execute: async input => {
          void input.call('file.write', { mode: 'replace', path: 'note.md', content: '# 改写\n' })
          await approvalPublished
          return { status: 'completed', value: 'returned-early' }
        },
      })
      const engine = new ThinExecutionEngine({ documents: registryDocuments(registry), gateway, runs, events, provider })
      const unsubscribe = engine.subscribe(event => {
        if (event.type === 'tool' && event.data.status === 'approval') approvalSeen()
      })
      const started = await engine.start({
        conversationId: 'cr06-conv',
        taskId: 'cr06-task',
        instruction: '写入文件',
        permission: 'ask',
        selection: { ...testSelection(), contextWindow: 128_000 },
        documents: [{ documentId: identity.documentId, epoch: identity.epoch, revision: identity.revision, writable: [{ kind: 'document' }] }],
        workspaceRoot: directory,
      }, undefined, undefined, { delegatedBy: { runId: 'cr06-owner', jobId: 'cr06-worker' } })
      await secondTurnEntered
      const page = await events.readPage({ conversationId: 'cr06-conv', after: 0, limit: 200 })
      const summary = page.events.map(event => `${event.type}:${event.itemId}:${event.data.status ?? ''}`)
      const approvalEvent = page.events.find(event => event.type === 'tool' && event.data.status === 'approval')
      expect(approvalEvent, JSON.stringify(summary)).toBeTruthy()
      const cancelledEvent = page.events.find(event => event.type === 'tool' && event.itemId === approvalEvent!.itemId && event.data.status === 'cancelled')
      expect(cancelledEvent).toBeTruthy()
      const runStates = page.events.filter(event => event.type === 'run.state' && event.itemId === 'run-state')
      expect(runStates.at(-1)?.data.status).toBe('running')
      expect(await fs.readFile(targetPath, 'utf8')).toBe('# 原始\n')
      releaseSecondTurn()
      const final = await engine.wait(started.runId)
      unsubscribe()
      expect(final.status).toBe('partial')
      expect(await fs.readFile(targetPath, 'utf8')).toBe('# 原始\n')
    } finally {
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('CR-08: resumes stdout and stderr after Vite startup readline cleanup so large writes keep draining', async () => {
    const { startProjectProcess } = await import('../../src/main/workbench/localProjectProcess')
    const { startLocalDevProcess } = await import('../../src/main/workbench/htmlPreview/localDevProcess')
    const stdout = new PassThrough({ highWaterMark: 1024 })
    const stderr = new PassThrough({ highWaterMark: 1024 })
    const child = Object.assign(new EventEmitter(), { stdout, stderr })
    const stop = vi.fn(async () => {})
    vi.mocked(startProjectProcess).mockReturnValue({ child: child as never, closed: Promise.resolve(), stop })
    const controller = new AbortController()
    const startedPromise = startLocalDevProcess('D:/project', controller.signal, 4173)
    stdout.write('  ➜  Local:   http://127.0.0.1:4173/\n')
    const started = await startedPromise
    expect(started.origin).toBe('http://127.0.0.1:4173')
    expect(stdout.isPaused()).toBe(false)
    expect(stderr.isPaused()).toBe(false)
    const chunk = Buffer.alloc(512, 'x')
    for (let i = 0; i < 64; i++) {
      stdout.write(chunk)
      stderr.write(chunk)
    }
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(stdout.readableLength).toBe(0)
    expect(stderr.readableLength).toBe(0)
    await started.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
