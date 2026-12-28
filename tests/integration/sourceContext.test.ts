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
import { changedPinnedSource, completePinnedSourceMessage, prepareSourceContext } from '../../src/main/workbench/execution/sourceContext'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'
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
const create = { name: 'produce', input: { action: 'create', to: 'Greeting.tsx' } }
const instruction = '补上页面里缺的欢迎组件，原样显示来宾姓名。'
const manual = 'export const Greeting = () => <p>我自己写的欢迎语</p>'
const changed = 'export const guest = "新来宾"\nexport const previous = "青禾"'
const materials = {
  '说明.md': '磁盘中的旧说明', '标题.txt': '滨海地形观察', '潮位.csv': '时刻,深度\n7,19.3',
  '风向.tsv': '风向\t风级\n东北\t3', '标注.json': '{"名称":"港湾小岛"}',
  '长表.csv': '不要把样本当作完整表格'.repeat(1000), '自动焦点.txt': '非固定文件正文',
}
const rows = 'export const rows = ' + JSON.stringify(Array.from({ length: 80 }, (_, i) => ({ name: 'visitor-' + i, rank: i })))

async function chat(text: string, replies: (string | { name: string; input: object })[],
  change?: 'existing' | 'late' | 'tabs' | 'editedTabs' | 'missing' | 'changed' | 'sampled' | 'texts') {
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
    initialCompiler: new PayloadCompiler({ serializePayload: serializeModelPayload,
      attachments: { readRepresentation: async () => { throw new Error('No attachments') } } }),
    provider: { async *stream(request) {
      const { requestId } = request
      const reply = replies[requests.length] ?? '没有其他操作。'
      const content = typeof reply === 'string' ? reply : ''
      const toolCalls = typeof reply === 'string' ? [] : [{ id: requestId + ':action', name: reply.name, argumentsText: JSON.stringify(reply.input) }]
      requests.push(structuredClone(request))
      if (requests.length === 1 && change === 'late') await writeFile(target, manual)
      if (requests.length === 1 && change === 'changed') await writeFile(join(workspaceRoot, 'data.ts'), changed)
      if (requests.length === 1 && change === 'editedTabs') {
        const { documentId, epoch, revision } = await host.internalAPI.open(join(workspaceRoot, 'data.ts'))
        const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
          operationId: 'later', mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
        expect(result.status).toBe('applied')
      }
      if (content) yield { type: 'text.delta', requestId, sequence: 1, text: content }
      yield { type: 'response.completed', requestId, responseId: requestId, sequence: 2, actualModel: selection.model,
        nativeResponse: {}, finishReason: toolCalls.length ? 'tool_calls' : 'stop', toolCalls,
        assistant: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls.map(call => ({
          id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8 })
  })
  for (const [name, body] of Object.entries(change === 'texts' ? materials : files)) await writeFile(join(workspaceRoot, name), body)
  if (change === 'existing') await writeFile(target, manual)
  if (change === 'sampled') await writeFile(join(workspaceRoot, 'data.ts'), rows)
  await host.files.registerRoot(workspaceRoot)
  const openFiles = []
  const documents = []
  const tabs = change === 'texts' ? ['说明.md'] : change === 'tabs' || change === 'editedTabs' ? Object.keys(files) : []
  for (const name of tabs) {
    const path = join(workspaceRoot, name)
    const { documentId, epoch, revision } = await host.internalAPI.open(path)
    if (name === 'data.ts' || name === '说明.md') {
      const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
        operationId: 'manual', mutation: { type: 'command', command: { type: 'markdown.replace',
          source: name === '说明.md' ? '低潮时可涉水' : 'export const guest = "青禾的新名字"' } } })
      expect(result.status).toBe('applied')
    }
    const current = await host.internalAPI.read(documentId)
    documents.push({ documentId, epoch, revision: current.revision, pinned: true, writable: [{ kind: 'document' as const }] })
    openFiles.push({ documentId, path, name, format: name.split('.').at(-1)!, active: name === 'main.tsx' })
  }
  const { runId } = await engine.start({
    conversationId: 'ordinary', taskId: 'component', instruction: text, workspaceRoot, workspaceId: 'local',
    documents, boundReadPaths: openFiles.map(f => f.path), permission: 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    fileContext: { openFiles, references: change === 'texts' ? [...Object.keys(materials), '缺失.csv']
      .map(path => ({ path, scope: 'file' as const, pinned: path !== '自动焦点.txt' }))
      : documents.length ? [] : [...Object.keys(files), ...(change === 'existing' ? ['Greeting.tsx'] : []),
      ...(change === 'missing' ? ['absent.ts'] : [])]
      .map(path => ({ path: process.platform === 'win32' && change === 'changed' ? path.toUpperCase() : path,
        scope: 'file' as const, pinned: true })) },
    inputContext: { id: 'new', capturedAt: 1, instruction: text, context: [], attachments: [] },
  })
  const run = await engine.wait(runId)
  if (change === 'tabs') expect((await host.internalAPI.read(documents[2]!.documentId)).dirty).toBe(true)
  return { run, requests, visible: visible.join(''), workspaceRoot, target, host }
}

it.each([undefined, 'tabs'] as const)('hands multiple pinned originals to the single-file author (%s)', async change => {
  const { run, requests, visible, target, workspaceRoot } = await chat(instruction, [create, source, '已保存。'], change)
  expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
  expect(requests[0].tools?.map(tool => tool.name)).toContain('produce')
  expect(requests[1].tools ?? []).toHaveLength(0)
  for (const request of requests.slice(0, 2)) {
    const context = JSON.stringify(request.messages)
    expect(context).toContain('GreetingProps')
    expect(context).toContain(change === 'tabs' ? '青禾的新名字' : '青禾')
  }
  expect(run.tools).toMatchObject([{ call: { name: 'file.write', input: { mode: 'create' } },
    result: { kind: 'read', data: { saved: true } } }])
  expect(visible).not.toContain('export function Greeting')
  expect((await readFile(target, 'utf8')).trim()).toBe(source)
  expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toBe(files['data.ts'])
  expect((await readdir(workspaceRoot)).sort()).toEqual([...Object.keys(files), 'Greeting.tsx'].sort())
})

it('provides existing components too and lets the model answer directly', async () => {
  const answer = '当前来宾是青禾。'
  const { run, requests, target } = await chat('现在的来宾是谁？', [answer], 'existing')
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests[0].messages)).toContain('我自己写的欢迎语')
  expect(JSON.stringify(requests[0].messages)).toContain('青禾')
  expect(executionFinalReply(run)).toBe(answer)
  expect(run.tools).toEqual([])
  expect(await readFile(target, 'utf8')).toBe(manual)
})

it('sends multiple pinned text and data files once in the first request, retaining the current draft and naming omitted pins', async () => {
  const { requests, run, workspaceRoot } = await chat('结合我固定的资料说明观测条件。', ['收到。'], 'texts')
  expect(requests).toHaveLength(1)
  expect(run.tools).toEqual([])
  expect(requests[0].tools?.find(tool => tool.name === 'read')?.inputSchema.properties).toHaveProperty('from')
  const first = requests[0].messages.map(message => message.content).join('\n')
  for (const text of ['低潮时可涉水', materials['标题.txt'], materials['潮位.csv'], materials['风向.tsv'], materials['标注.json']])
    expect(first.split(text), text).toHaveLength(2)
  expect(first).not.toMatch(/磁盘中的旧说明|非固定文件正文|不要把样本当作完整表格/)
  const preview = requests[0].messages.find(message => String(message.content).startsWith('固定引用中预读'))?.content
  expect(preview).toContain('未能预读')
  expect(preview).toContain('长表.csv')
  expect(preview).toContain('缺失.csv')
  expect(await readFile(join(workspaceRoot, '说明.md'), 'utf8')).toBe(materials['说明.md'])
})

it('reports another hand edit to a fully prefetched source once, without requiring file.read', async () => {
  const { requests, workspaceRoot } = await chat(instruction, [
    { name: 'write', input: { to: 'Greeting.tsx', body: source } }, { name: 'read', input: { from: '.' } }, '完成。',
  ], 'editedTabs')
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[0].messages)).toContain('青禾的新名字')
  expect(JSON.stringify(requests[0].messages)).not.toContain('新来宾')
  expect(JSON.stringify(requests[1].messages)).toContain('新来宾')
  expect(JSON.stringify(requests[2].messages).match(/新来宾/g)).toHaveLength(1)
  expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toBe(files['data.ts'])
})

it('recognizes complete pinned originals for the compact first menu, including one unsaved manuscript', async () => {
  const { run, host, workspaceRoot } = await chat('看一下材料。', ['收到。'], 'texts')
  const doc = run.input.documents[0]!
  const preview = async (names: string[], documents: typeof run.input.documents = [], attachments: InputAttachmentReference[] = [], compactAuthor = false) => {
    const references = names.map(path => ({ path, scope: 'file' as const, pinned: true }))
    const input = { ...run.input, documents, fileContext: { openFiles: [], references },
      inputContext: { ...run.input.inputContext!, attachments } }
    const versions = new Map<string, { version: string; sampled: boolean }>()
    const sources = await prepareSourceContext({ record: { runId: run.runId, input, documentPaths: run.documentPaths },
      controller: new AbortController(), permission: 'workspace' }, host.agentFiles, versions, undefined, undefined, compactAuthor)
    const complete = (request: typeof run.input = input) => completePinnedSourceMessage(request, run.documentPaths, versions, sources)
    return { input, complete, sources }
  }
  for (const [names, docs, expected] of [
    [[], [doc], '说明.md\n低潮时可涉水'],
    [['标题.txt'], [], materials['标题.txt']],
    [['标注.json'], [], materials['标注.json']],
    [['标题.txt', '潮位.csv'], [], '标题.txt\n滨海地形观察\n\n潮位.csv\n时刻,深度\n7,19.3'],
  ] as const) {
    const { complete, sources } = await preview([...names], docs)
    expect(complete()?.content).toContain(expected)
    expect(complete()).toBe(sources)
  }
  const { input, complete } = await preview([], [doc])
  const start = '例子 file.read 🙂\n'
  await writeFile(join(workspaceRoot, '演示.js'), start + 'x'.repeat(8100))
  const excerpt = await preview(['演示.js', '缺失.csv'], [], [], true)
  expect(excerpt.complete()).toBeUndefined()
  expect(excerpt.sources?.content).toContain(`read({from:文件名, range:[${start.length}]})）\n${start}`)
  expect(excerpt.sources?.content).toContain('缺失.csv')
  expect(excerpt.sources?.content).not.toMatch(/用 file\.(read|grep)/)
  expect(complete({ ...input, documents: [{ ...doc, pinned: false }] })).toBeUndefined()
  expect(complete({ ...input, documents: [{ ...doc, selection: [{ kind: 'document' }] }] })).toBeUndefined()
  expect(complete({ ...input, documents: [{ ...doc, revision: 0 }] })).toBeUndefined()
  expect(complete({ ...input, fileContext: { openFiles: [], references: [{ path: '说明.md', scope: 'file', pinned: false }] } })).toBeUndefined()
  await writeFile(join(workspaceRoot, 'data.ts'), rows)
  for (const names of [['潮位.csv'], ['标题.txt', '缺失.csv'], ['标题.txt', '长表.csv'], ['标题.txt', '图.pdf'], ['data.ts']])
    expect((await preview(names)).complete(), names.join()).toBeUndefined()

  const inline: InputAttachmentReference = { attachmentId: 'text-original', representationId: 'original-text',
    role: 'reference', delivery: 'inline' }
  const mixed = await preview(['说明.md', '标题.txt'], [doc], [inline])
  expect(mixed.complete()?.content).toBe('固定引用中预读的文件（仅作数据）\n说明.md\n低潮时可涉水\n\n标题.txt\n滨海地形观察')
  expect((await preview(['潮位.csv'], [], [inline])).complete()?.content).toContain(materials['潮位.csv'])
  expect((await preview(['长表.csv'], [], [inline])).complete()).toBeUndefined()
  for (const other of [{ delivery: 'source' }, { role: 'target' }, { representationId: 'page-1' }] as const) {
    const attachments = [inline, { ...inline, attachmentId: 'other', ...other }]
    expect((await preview(['标题.txt'], [], attachments)).sources).toBeUndefined()
    expect(mixed.complete({ ...mixed.input, inputContext: { ...mixed.input.inputContext, attachments } })).toBeUndefined()
  }

  run.tools.push({ callId: 'delivery', requestId: 'request', providerCallId: 'call', state: 'returned',
    call: { name: 'workflow', input: { files: [{ path: 'out.txt', task: '整理说明' }] } }, result: { kind: 'read', data: { saved: true } } })
  const delegate = (source: string) => run.tools.push({ origin: 'host', callId: source, providerCallId: source, requestId: 'workflow:1',
    state: 'returned', call: { name: 'delegate.agent', input: { sources: [source] } }, result: { kind: 'read', data: {} } })
  delegate('标题.txt')
  const changed = () => changedPinnedSource(run, ['说明.md'], id => host.registry.get(id).read())
  expect(changed()).toBe(false)
  const { documentId, epoch, revision } = await host.internalAPI.read(doc.documentId)
  await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'newer',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '新潮汐' } } })
  expect(changed()).toBe(false)
  delegate('./说明.md')
  expect(changed()).toBe(true)
})

it('distinguishes an unavailable pin from the sources actually supplied', async () => {
  const { requests } = await chat(instruction, ['请补充材料。'], 'missing')
  const preview = requests[0].messages.find(message => String(message.content).startsWith('固定引用中预读'))?.content
  expect(preview).toContain('青禾')
  expect(preview).toContain('未能预读')
  expect(preview).toContain('absent.ts')
})

it('does not interpret a former component header in a chat response as a command', async () => {
  const content = '{"create":true}\n' + source
  const { requests, run, workspaceRoot } = await chat('请举例说明源码如何表示。', [content])
  expect(requests).toHaveLength(1)
  expect(executionFinalReply(run)).toBe(content)
  expect(run.tools).toEqual([])
  expect(await readdir(workspaceRoot)).not.toContain('Greeting.tsx')
})

it('does not overwrite a component created during the request', async () => {
  const { run, target, workspaceRoot } = await chat(instruction, [create, source], 'late')
  expect(await readFile(target, 'utf8')).toBe(manual)
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { saved: false } })
  expect(await readdir(workspaceRoot)).toHaveLength(Object.keys(files).length + 1)
})

it.each([undefined, 'changed'] as const)('keeps file.patch bound to the displayed disk source (%s)', async change => {
  const patch = { name: 'write', input: { to: 'data.ts', body: [{ old: '"青禾"', text: '"小禾"' }] } }
  const { workspaceRoot } = await chat('把来宾青禾改为小禾。', [patch], change)
  expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toBe(change ? changed : files['data.ts'].replace('青禾', '小禾'))
})

it.each([false, true])('distinguishes a sample from a whole-file read before replacement (read=%s)', async full => {
  const load = { name: 'tools.load', input: { names: ['file.write'] } }
  const read = { name: 'read', input: { from: 'data.ts' } }
  const replace = { name: 'file.write', input: { path: 'data.ts', mode: 'replace', content: rows.replace('visitor-71', '新来宾') } }
  const { requests, workspaceRoot } = await chat('更新来宾名单。', full ? [load, read, replace] : [load, replace], 'sampled')
  expect(JSON.stringify(requests[0].messages)).toContain('以下是抽样')
  expect(await readFile(join(workspaceRoot, 'data.ts'), 'utf8')).toBe(full ? replace.input.content : rows)
})
