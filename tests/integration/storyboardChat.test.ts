// @vitest-environment node
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { proposedStoryboard, storyboardMessage, timelineSnapshot } from '../../src/shared/workbench/storyboardChat'
import { executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const edit = '把第一镜的字幕改成「新」。'
const proposal = { changes: [{ id: 1, patch: { caption: '新' } }] }
const storyboard = { version: 'v1', data: '镜头数据' }

async function chat(instruction: string, steps: (string | { name: string; input: object })[], referenced = true, textOnly = false) {
  const root = await mkdtemp(join(tmpdir(), 'storyboard-chat-'))
  const workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const host = new DocumentHostService(join(root, 'documents'))
  await host.files.registerRoot(workspaceRoot)
  const requests: ModelRequest[] = []
  const engine = new ThinExecutionEngine({ documents: host, gateway: host.tools, runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }), initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }), provider: { async *stream(request) {
      const step = steps[requests.length] ?? '未预期的额外请求'
      requests.push(structuredClone(request))
      const { requestId } = request
      const calls = typeof step === 'string' ? [] : [{ id: requestId + '-call', name: step.name,
        argumentsText: JSON.stringify(step.input) }]
      if (typeof step === 'string') yield { type: 'text.delta', requestId, sequence: 1, text: step }
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 2, actualModel: selection.model,
        nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: typeof step === 'string' ? step : '', ...(calls.length && { tool_calls:
          calls.map(c => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })) }) } }
    } } })
  onTestFinished(async () => {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  const displayed: string[] = []
  engine.subscribe(event => { if (event.type === 'text' && event.data.text) displayed.push(event.data.text) })
  const fileContext = { openFiles: [], references: [], storyboard }
  const { runId } = await engine.start({ conversationId: 'ordinary', taskId: 'story', instruction, workspaceRoot,
    workspaceId: 'local', permission: 'workspace', selection: textOnly ? { ...selection, connection: { ...selection.connection,
      capabilities: { ...selection.connection.capabilities, tools: 'unsupported' } } } : selection,
    selectionSource: { role: 'conversation', reason: 'fixture' },
    documents: [], ...(referenced && { fileContext }),
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } })
  const run = await engine.wait(runId)
  expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(steps.length)
  return { run, requests, displayed, workspaceRoot, files: await readdir(workspaceRoot) }
}

it('proposes a storyboard change in one ordinary chat turn without saving a file', async () => {
  const { run, requests: [first], displayed, files } = await chat(edit, [JSON.stringify(proposal)])
  expect(files).toEqual([])
  expect(JSON.stringify(first.messages)).toContain('镜头数据')
  expect(run.tools).toEqual([])
  expect(proposedStoryboard(run)).toEqual({ version: 'v1', reply: JSON.stringify(proposal) })
  expect(executionFinalReply(run)).toBe(storyboardMessage)
  expect(displayed).toEqual([storyboardMessage])
})

it.each([
  ['第一镜的字幕需要多停一下吗？', '第一镜再留半秒，观众会有时间读完字幕。'],
  ['只返回网页标题的替换示例', JSON.stringify({ changes: [{ old: '海边', text: '暮色' }] })],
])('keeps an ordinary answer visible with a storyboard open (%s)', async (instruction, answer) => {
  const { run, displayed } = await chat(instruction, [answer])
  expect(run.tools).toEqual([])
  expect(run.messages.at(-1)?.content).toBe(answer)
  expect(proposedStoryboard(run)).toBeUndefined()
  expect(displayed).toEqual([answer])
})

it('includes the visible storyboard and accepts a proposal on a text-only connection', async () => {
  const { run, requests: [first] } = await chat(edit, [JSON.stringify(proposal)], true, true)
  expect(JSON.stringify(first.messages)).toContain('镜头数据')
  expect(first.tools ?? []).toEqual([])
  expect(proposedStoryboard(run)?.version).toBe('v1')
})

it('recognizes a timeline-only proposal and includes a pinned snapshot just once', async () => {
  const reply = '```json\n{"intent":{"order":[2,1]}}\n```'
  const { run, requests: [first] } = await chat('交换两个镜头\n\n' + timelineSnapshot(storyboard), [reply])
  expect(JSON.stringify(first.messages).match(/镜头数据/g)).toHaveLength(1)
  expect(proposedStoryboard(run)).toEqual({ version: 'v1', reply })
})

it('can directly read the workspace instead of proposing edits', async () => {
  const { run, requests } = await chat('当前工作区里有什么文件？', [
    { name: 'read', input: { directory: '.' } }, '工作区为空。',
  ])
  expect(requests[0].tools?.map(t => t.name)).toContain('read')
  expect(run.tools).toMatchObject([
    { call: { name: 'read' }, result: { kind: 'read', data: [] } },
  ])
  expect(executionFinalReply(run)).toBe('工作区为空。')
  expect(proposedStoryboard(run)).toBeUndefined()
})

it('does not enable storyboard changes based on the wording alone', async () => {
  const { run, requests: [first] } = await chat(edit, [JSON.stringify(proposal)], false)
  expect(proposedStoryboard(run)).toBeUndefined()
  expect(JSON.stringify(first.messages)).not.toContain('镜头数据')
  expect(first.tools?.map(tool => tool.name)).toContain('produce')
})

it('keeps normal HTML creation available while a storyboard is visible', async () => {
  const to = 'page.html', text = '<main>新网页</main>'
  const { run, requests, workspaceRoot } = await chat('另外新建一份网页', [
    { name: 'produce', input: { action: 'create', mode: 'html', to } },
    { name: 'write', input: { to, text, done: true } },
  ])
  expect(requests[0].tools?.map(tool => tool.name)).toContain('produce')
  expect(JSON.stringify(requests[1].messages)).not.toContain('镜头数据')
  expect(await readFile(join(workspaceRoot, to), 'utf8')).toBe(text)
  expect(proposedStoryboard(run)).toBeUndefined()
})
