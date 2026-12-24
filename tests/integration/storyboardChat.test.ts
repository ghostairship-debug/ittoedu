// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { proposedStoryboard, storyboardMessage } from '../../src/shared/workbench/storyboardChat'
import { executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const edit = '把第一镜的字幕改成「新」。'
const proposal = { changes: [{ id: 1, patch: { caption: '新' } }] }

async function chat(instruction: string, steps: (string | { name: string; input: object })[], referenced = true, textOnly = false) {
  const root = await mkdtemp(join(tmpdir(), 'storyboard-chat-'))
  const workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const host = new DocumentHostService(join(root, 'documents'))
  await host.files.registerRoot(workspaceRoot)
  const requests: ModelRequest[] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { hasEnabled: async () => false, enabled: async () => [] },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      const step = steps[requests.length] ?? '未预期的额外请求'
      requests.push(structuredClone(request))
      const { requestId } = request
      const calls = typeof step === 'string' ? [] : [{ id: requestId + '-call', name: step.name,
        argumentsText: JSON.stringify(step.input) }]
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 1, actualModel: selection.model,
        nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: typeof step === 'string' ? step : '', ...(calls.length && { tool_calls:
          calls.map(c => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })) }) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  const fileContext = { openFiles: [], references: [], storyboard: { version: 'v1', data: '镜头数据' } }
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'story', instruction, workspaceRoot,
    workspaceId: 'local', permission: 'workspace', selection: textOnly ? { ...selection, connection: { ...selection.connection,
      capabilities: { ...selection.connection.capabilities, tools: 'unsupported' } } } : selection,
    selectionSource: { role: 'conversation', reason: 'fixture' },
    documents: [], ...(referenced && { fileContext }),
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const run = await engine.wait(runId)
  expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(steps.length)
  expect(await readdir(workspaceRoot)).toEqual([])
  return { run, requests }
}

it('proposes a storyboard change in one ordinary chat turn without saving a file', async () => {
  const { run, requests: [first] } = await chat(edit, [JSON.stringify(proposal)])
  expect(first.tools ?? []).toEqual([])
  expect(JSON.stringify(first.messages)).toContain('镜头数据')
  expect(run.tools).toEqual([])
  expect(proposedStoryboard(run)).toEqual({ version: 'v1', reply: JSON.stringify(proposal) })
  expect(executionFinalReply(run)).toBe(storyboardMessage)
})

it('keeps a discussion about the referenced shots as an ordinary answer', async () => {
  const answer = '第一镜再留半秒，观众会有时间读完字幕。'
  const { run } = await chat('第一镜的字幕需要多停一下吗？', [answer])
  expect(run.tools).toEqual([])
  expect(run.messages.at(-1)?.content).toBe(answer)
})

it('includes the visible storyboard and accepts a proposal on a text-only connection', async () => {
  const { run, requests: [first] } = await chat(edit, [JSON.stringify(proposal)], true, true)
  expect(JSON.stringify(first.messages)).toContain('镜头数据')
  expect(first.tools ?? []).toEqual([])
  expect(proposedStoryboard(run)?.version).toBe('v1')
})

it('can load the ordinary tools and read the workspace instead of proposing edits', async () => {
  const { run, requests } = await chat('当前工作区里有什么文件？', [
    '{"other":true}', { name: 'file.list', input: {} }, '工作区为空。',
  ])
  expect(requests[1].tools?.map(t => t.name)).toContain('file.list')
  expect(run.tools).toMatchObject([
    { call: { name: 'file.list' }, result: { kind: 'read', data: { entries: [] } } },
  ])
})

it('does not enable storyboard changes based on the wording alone', async () => {
  const { run, requests: [first] } = await chat(edit, [JSON.stringify(proposal)], false)
  expect(proposedStoryboard(run)).toBeUndefined()
  expect(JSON.stringify(first.messages)).not.toContain('镜头数据')
})
