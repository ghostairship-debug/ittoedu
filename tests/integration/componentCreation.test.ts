// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }

const files = {
  'main.tsx': `import './base.css'
import { Greeting } from './Greeting'
import { guest } from './data'
export default function App() { return <Greeting guest={guest}/> }`,
  'schema.ts': 'export interface GreetingProps { guest: string }',
  'data.ts': 'export const guest = "青禾"',
  'base.css': '.welcome { color: teal }',
}
const source = `import type { GreetingProps } from './schema'
export function Greeting({ guest }: GreetingProps) { return <p className="welcome">欢迎，{guest}</p> }`
const create = '{"create":true}\n' + source
const instruction = '补上页面里缺的欢迎组件，原样显示来宾姓名。'
const manual = 'export const Greeting = () => <p>我自己写的欢迎语</p>'

async function chat(text: string, replies: string[], change?: 'existing' | 'late' | 'data' | 'tabs') {
  const root = await mkdtemp(join(tmpdir(), 'component-creation-'))
  const workspaceRoot = await mkdtemp(join(root, 'workspace-'))
  const target = join(workspaceRoot, 'Greeting.tsx')
  const host = new DocumentHostService(join(root, 'documents'))
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  const visible: string[] = []
  events.subscribe(event => { if (event.type === 'text' && event.data.text) visible.push(event.data.text) })
  const requests: ModelRequest[] = []
  const engine = new ExecutionEngine({
    registry: host.registry, gateway: host.tools, files: host.agentFiles, events,
    runs: new ExecutionRunStore(join(root, 'runs')),
    workflowLibrary: { hasEnabled: async () => false, enabled: async () => [] },
    initialCompiler: new PayloadCompiler({ serializePayload: serializeModelPayload,
      attachments: { readRepresentation: async () => { throw new Error('No attachments') } } }),
    provider: { async *stream(request) {
      const { requestId } = request
      const content = replies[requests.length] ?? '没有其他操作。'
      requests.push(structuredClone(request))
      if (requests.length === 1) {
        if (change === 'late') await writeFile(target, manual)
        if (change === 'data') await writeFile(join(workspaceRoot, 'data.ts'), 'export const guest = "新来宾"')
      }
      yield { type: 'text.delta', requestId, sequence: 1, text: content }
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 2, actualModel: selection.model,
        nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  for (const [name, body] of Object.entries(files)) await writeFile(join(workspaceRoot, name), body)
  if (change === 'existing') await writeFile(target, manual)
  await host.files.registerRoot(workspaceRoot)
  const openFiles = []
  const documents = []
  if (change === 'tabs') for (const name of Object.keys(files)) {
    const path = join(workspaceRoot, name)
    const { documentId, epoch, revision } = await host.internalAPI.open(path)
    if (name === 'data.ts') {
      const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
        operationId: 'manual', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'export const guest = "青禾的新名字"' } } })
      expect(result.status).toBe('applied')
    }
    const current = await host.internalAPI.read(documentId)
    documents.push({ documentId, epoch, revision: current.revision, pinned: true, writable: [{ kind: 'document' as const }] })
    openFiles.push({ documentId, path, name, format: name.split('.').at(-1)!, active: name === 'main.tsx' })
  }
  const { runId } = await engine.start({
    conversationId: 'ordinary', taskId: 'component', instruction: text, workspaceRoot, workspaceId: 'local',
    documents, boundReadPaths: openFiles.map(f => f.path), permission: 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    fileContext: { openFiles, references: documents.length ? [] : Object.keys(files).map(path => ({ path, scope: 'file' as const, pinned: true })) },
    inputContext: { id: 'new', capturedAt: 1, instruction: text, context: [], attachments: [] },
  })
  const run = await engine.wait(runId)
  if (change === 'tabs') expect((await host.internalAPI.read(documents[2]!.documentId)).dirty).toBe(true)
  return { run, requests, visible: visible.join(''), workspaceRoot, target }
}

it('creates just the missing component in one private request and never streams its source into the chat', async () => {
  const { run, requests, visible, target, workspaceRoot } = await chat(instruction, [create])
  expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools ?? []).toEqual([])
  expect(JSON.stringify(requests[0].messages)).toContain('GreetingProps')
  expect(run.requests).toMatchObject([{ kind: 'component-creation', state: 'completed' }])
  expect(run.tools).toMatchObject([{ origin: 'host', call: { name: 'file.write', input: { mode: 'create' } },
    result: { kind: 'read', data: { saved: true } } }])
  expect(visible).not.toContain('export function Greeting')
  expect(executionFinalReply(run)).toContain('Greeting.tsx')
  expect(executionFinalReply(run)).not.toContain('export function Greeting')
  expect((await readFile(target, 'utf8')).trim()).toBe(source)
  expect((await readdir(workspaceRoot)).sort()).toEqual([...Object.keys(files), 'Greeting.tsx'].sort())
})

it('uses pinned source tabs including the unsaved current text without saving the inputs', async () => {
  const framed = '{"create":true}\r\n```tsx\r\n' + source + '\r\n```'
  const { run, requests, target, workspaceRoot } = await chat(instruction, [framed], 'tabs')
  expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools ?? []).toEqual([])
  expect(JSON.stringify(requests[0].messages)).toContain('青禾的新名字')
  expect((await readFile(target, 'utf8')).trim()).toBe(source)
  expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toBe(files['data.ts'])
})

it('publishes just the answer when the supplied project is the subject of a question', async () => {
  const answer = '当前来宾是青禾。'
  const { run, requests, visible, workspaceRoot } = await chat('现在的来宾是谁？', [JSON.stringify({ answer })])
  expect(run.status).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(executionFinalReply(run)).toBe(answer)
  expect(visible).not.toContain('"answer"')
  expect(run.tools).toEqual([])
  expect(await readdir(workspaceRoot)).not.toContain('Greeting.tsx')
})

it.each(['{"other":true}', '{"create":true}', JSON.stringify({ source }), '{\n"create":true\n}\n' + source,
  '{"create":true}\n```tsx\n```', '{"create":true}\n```tsx\n' + source + '\n```\n解释',
])('keeps ordinary replies inert after handoff (%#)', async reply => {
  const { run, requests, workspaceRoot } = await chat('请举例说明源码如何表示。', [reply, create])
  expect(requests).toHaveLength(2)
  expect(requests[0].tools ?? []).toEqual([])
  expect(requests[1].tools?.map(tool => tool.name)).toContain('file.read')
  expect(executionFinalReply(run)).toBe(create)
  expect(run.tools).toEqual([])
  expect(await readdir(workspaceRoot)).not.toContain('Greeting.tsx')
})

it.each(['existing', 'late', 'data'] as const)('keeps user work when the component or its inputs change (%s)', async change => {
  const { requests, target, workspaceRoot } = await chat(instruction, [create], change)
  if (change === 'existing') expect(requests[0].tools?.map(tool => tool.name)).toContain('file.read')
  else expect(requests[0].tools ?? []).toEqual([])
  if (change === 'data') {
    expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toContain('新来宾')
    expect(await readdir(workspaceRoot)).not.toContain('Greeting.tsx')
  } else expect(await readFile(target, 'utf8')).toBe(manual)
})
