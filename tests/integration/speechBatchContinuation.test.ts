// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'

it('on continuation blocks every unknown speech target but permits a confirmed rejection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'speech-batch-'))
  const documents = new DocumentHostService(join(root, 'documents'))
  const call = (name: string, args: object) => ({ name, id: randomUUID(), argumentsText: JSON.stringify(args) })
  const author = () => call('produce', { action: 'create', mode: 'animation', to: 'index.html' })
  const speak = (...names: string[]) => call('speak', { lines: names.map(text => ({ text, to: text + '.wav' })) })
  const replies = [[author()], [speak('a', 'rejected', 'b')], [author()], [speak('rejected'), speak('b')]]
  const rejected = { status: 'rejected', kind: 'speech', reason: 'invalid input' } as const
  const unknown = { status: 'unknown', kind: 'speech', reason: 'lost reply' } as const
  const submit = vi.fn(async (_id: string, input: { prompt: string }) => rejected)
  const engine = new ThinExecutionEngine({
    documents, gateway: documents.tools, runs: new ExecutionRunStore(join(root, 'runs')),
    events: new ExecutionEventStore({ directory: join(root, 'events') }),
    media: { authorSpeechEngine: () => 'codex', start: submit, readResource: vi.fn(),
      startSpeechBatch: async () => [unknown, rejected, unknown] },
    provider: { async *stream(request) {
      const toolCalls = replies.shift()
      if (!toolCalls) throw new Error('Unexpected model request')
      yield { type: 'response.completed', sequence: 1, requestId: request.requestId, responseId: randomUUID(),
        assistant: { role: 'assistant', content: null }, nativeResponse: {}, finishReason: 'tool_calls', toolCalls }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const first = await engine.wait((await engine.start({ conversationId: randomUUID(), taskId: randomUUID(),
    instruction: '合成旁白', documents: [], workspaceRoot: root, permission: 'full',
    selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
      protocol: 'openai-chat', baseURL: 'https://example.invalid', accountId: 'fixture',
      auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
      capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unsupported', vision: 'unsupported' } } },
  })).runId)
  expect(first.tools.find(t => t.call.name === 'speak')?.result).toMatchObject({
    code: 'tool-outcome-unknown', data: { unknownTargets: ['a.wav', 'b.wav'] },
  })
  const resumed = await engine.wait((await engine.resume(first.runId, first.input)).runId)
  expect(resumed.tools.filter(t => t.call.name === 'speak').map(t => t.result)).toMatchObject([
    { code: 'tool-error' }, { code: 'tool-outcome-unknown', message: expect.stringContaining('仍待核对') },
  ])
  expect(submit.mock.calls.map(([, input]) => input.prompt)).toEqual(['rejected'])
})
