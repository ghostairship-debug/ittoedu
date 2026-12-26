// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

it('hands a named source author the complete frozen current input once, retaining tools for unresolved materials', async () => {
  const selection: ModelSelection = { model: 'source-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
    auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unknown' } } }
  const parent: ExecutionRunRecord = { schemaVersion: 1, version: 1, runId: 'parent', status: 'running', createdAt: 1, updatedAt: 1,
    messages: [], initialMessageCount: 0, requests: [], tools: [], input: { conversationId: 'parent', taskId: 'parent',
      instruction: 'PRIVATE_PARENT', selection, workspaceRoot: path.resolve('original'), documents: [], permission: 'workspace' } }
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, prepared) => {
    const child = { ...parent, runId: 'child', input }
    await prepared?.(child)
    return child
  })
  const runner = new NativeTaskRunner({ engine: () => ({ start, resume: vi.fn(), read: async () => parent,
    wait: async () => ({ ...parent, runId: 'child', status: 'completed' }), stop: async () => null,
    subscribe: () => () => {}, message: vi.fn() }) })
  const current = { documentId: 'doc', epoch: 'current', revision: 7, dirty: true,
    model: { kind: 'markdown', source: '用户未存的图例', resources: { assets: {}, components: {} } } } as DocumentSnapshot
  const [draft, table] = await freezeTaskInputs(['label.md', 'rows.csv'], {
    assertActive() {}, isMaterial: () => false, material: vi.fn(), authorize: async source => path.resolve(source),
    opened: async file => file.endsWith('label.md') ? current : undefined,
    disk: async source => ({ name: source, bytes: new TextEncoder().encode(source === 'rows.csv' ? 'x,y\n1,7' : 'OLD_DISK'), version: 'v1' }),
  })
  expect(draft.version).toBe('document:doc:current:7')
  const generate = async (materials: PreparedTaskSource[], dependencies = {}, task = '任意交互形式') => {
    const current = { id: 'n1', task, textProduct: 'view.html', singlePass: true, inputs: { dependencies } }
    const requirements = createNativeTaskRequirementsSource(parent, { current, context: { mode: 'isolated', shared: '用于课堂' } })
    const before = start.mock.calls.length
    await runner.run({ runId: 'parent', jobId: 'job', taskId: 'task', copyRoot: path.resolve('candidate'), permission: 'workspace',
      intent: { goal: current.task, delivery: 'text', sources: materials.map(m => m.source) }, requirements, sources: [...materials, requirements] })
    expect(start).toHaveBeenCalledTimes(before + 1)
    return start.mock.calls[before][3]?.singlePass
  }
  const instruction = await generate([draft, table])
  expect(instruction).toContain('任意交互形式')
  expect(instruction).toContain('该 HTML 文件的完整源码')
  expect(instruction).not.toContain('单文件')
  expect(await generate([], {}, '仅交付离线单文件 HTML')).toContain('仅交付离线单文件 HTML')
  expect(instruction).toContain('用于课堂')
  expect(instruction?.match(/用户未存的图例/g)).toHaveLength(1)
  expect(instruction).toContain('rows.csv')
  expect(instruction).toContain('1,7')
  expect(instruction).not.toMatch(/PRIVATE_PARENT|OLD_DISK|task-requirements|delegate\.agent/)
  expect(await generate([draft, { ...table, bytes: new Uint8Array([0xff]) }])).toBeUndefined()
  expect(await generate([draft, { ...table, bytes: new Uint8Array(80_000) }])).toBeUndefined()
  expect(await generate([], { read: { output: { kind: 'read', data: { text: '仅第 1 页', source: 'more', nextOffset: 5 } } } }))
    .toBeUndefined()
  const read = (text: string, extra = {}) => ({ read: { output: { kind: 'read', data: { source: draft.source, text, ...extra } } } })
  const full = '完整材料'.repeat(1100) + '文末'
  expect(await generate([table], read(full))).toContain(full)
  expect(await generate([table], read(full.repeat(2)))).toBeUndefined()
  expect(await generate([], read('仅最后一页', { offset: 20 }))).toBeUndefined()
  const page = read('摘录', { version: draft.version, offset: 2, nextCursor: 'more' })
  const fromOriginal = await generate([draft, table], page)
  expect(fromOriginal).toContain('用户未存的图例')
  expect(fromOriginal).not.toContain('摘录')
  expect(await generate([{ ...draft, version: 'changed' }], page)).toBeUndefined()
  const pathRead = (dir: string) => read('部分原稿', { source: undefined, path: path.resolve(dir, draft.source),
    version: draft.version, truncated: true })
  expect(await generate([draft, table], pathRead('original'))).toContain('用户未存的图例')
  expect(await generate([draft, table], pathRead('other'))).toBeUndefined()
})

it('shows the web author only directly linked generated images, paired with their frozen relative paths on the first request', async () => {
  const selection: ModelSelection = { model: 'web-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
    auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unknown' } } }
  const parent: ExecutionRunRecord = { schemaVersion: 1, version: 1, runId: 'parent', status: 'running', createdAt: 1, updatedAt: 1,
    messages: [], initialMessageCount: 0, requests: [], tools: [], input: { conversationId: 'parent', taskId: 'parent',
      instruction: '使用连线图片制作网页', selection, documents: [], permission: 'workspace' } }
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, prepared) => {
    child = { ...parent, runId: 'child', input }
    await prepared?.(child)
    return child
  })
  const engine: NativeExecutionEnginePort = { start, resume: vi.fn(), read: async () => parent,
    wait: async () => ({ ...child, status: 'completed' }), stop: async () => null, subscribe: () => () => {}, message: vi.fn() }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const bytes = await sharp({ create: { width: 960, height: 640, channels: 4, background: '#33669980' } }).png().toBuffer()
  const image = 'job-a@image_' + 'a'.repeat(64), other = 'job-b@image_' + 'b'.repeat(64)
  const sources = [image, other, 'photo.png'].map((source, i) => ({ source, name: 'assets/image-' + (i + 1) + '.png',
    bytes, mimeType: 'image/png' }))
  async function open(output: string, references: string[]) {
    await runner.run({ runId: 'parent', jobId: 'job', taskId: 'task', copyRoot: path.resolve('candidate'),
      permission: 'workspace', intent: { goal: '写稿', outputs: [output], sources: references }, sources })
    return child.input
  }
  const first = await open('page.html', ['photo.png', image, image])
  expect(start).toHaveBeenCalledOnce()
  expect(first.context).toMatchObject([{ role: 'user', content: [
    { type: 'text' }, { type: 'text', text: JSON.stringify({ path: 'assets/image-1.png', width: 480, height: 320 }) },
    { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
  ] }])
  expect((await open('page.html', ['photo.png'])).context).toBeUndefined()
  expect((await open('notes.md', [image])).context).toBeUndefined()
  selection.connection.capabilities.vision = 'unsupported'
  const plain = await open('page.html', [image])
  expect(plain.context).toBeUndefined()
  expect(plain.instruction).toContain('assets/image-1.png')
  expect(start).toHaveBeenCalledTimes(4)
})

it('starts native long-source reads at the first page while preserving complete provenance and target context', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'native-task-brief-'))
  const workspaceRoot = path.join(root, 'parent')
  await fs.mkdir(workspaceRoot)
  const originalPath = path.join(workspaceRoot, 'material.md')
  const longText = 'BEGIN-FIRST-PAGE\n' + '首'.repeat(64000) + '\nEND-LAST-PAGE'
  await fs.writeFile(originalPath, longText)
  const host = new DocumentHostService(path.join(root, 'documents')), files = new AgentFileService(host)
  const parentAccess = { runId: 'parent', workspaceRoot, permission: 'workspace' as const }
  const frozen = await freezeTaskInputs([originalPath], {
    assertActive: () => {}, isMaterial: () => false,
    material: async () => { throw new Error('This source is an ordinary file') },
    authorize: source => files.authorizeTaskInput(parentAccess, source), opened: async () => undefined,
    disk: source => files.readAuthorizedFile(parentAccess, source),
  }, { sourceVersion: 'disk' })
  expect(frozen).toHaveLength(1)
  expect(frozen[0]!.modelRepresentation?.read?.offset).toBe(64000)
  const selection: ModelSelection = { model: 'native-brief-fixture', connection: { id: 'native-brief-fixture', revision: 1,
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
    auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } }
  const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
    input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
  const parent = record('parent', { conversationId: 'parent-conversation', taskId: 'parent-task', instruction: 'Parent work',
    selection, workspaceRoot, documents: [], permission: 'workspace' })
  const targetContext = { project: 'lesson.glx', path: 'pages/scene', revision: 7,
    explanation: 'A frozen observation, not a writer grant', labels: ['保留目标身份', 'source/version unchanged'] }
  const targetText = JSON.stringify(targetContext)
  const sources: PreparedTaskSource[] = [
    { ...frozen[0]!, name: 'unit1/material.md' },
    { source: 'attachment:notes', name: 'unit1/notes.docx', mimeType: 'application/octet-stream', version: 'attachment:notes:v4',
      bytes: new Uint8Array([0x50, 0x4b, 0, 0xff]), modelRepresentation: { mimeType: 'text/plain', text: 'Extracted notes',
        read: { source: 'attachment:notes', version: 'attachment:notes:v4', offset: 0 } } },
    { source: 'task-target:parent', name: '__task_target_context.json', mimeType: 'application/json', version: 'target-context-v7',
      bytes: new TextEncoder().encode(targetText), modelRepresentation: { mimeType: 'application/json', text: targetText } },
  ]
  // The declared output collides with an input, so the real job owner must prefix
  // the complete input tree; the model's advertised path must follow that owner.
  const intent = { goal: '保留来源身份并完成这个独立单元', sharedBrief: '只形成声明候选，不修改父文档', role: '局部作者',
    outputs: ['unit1/material.md'] }
  const beforeSources = structuredClone(sources), beforeIntent = structuredClone(intent)
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared) => {
    child = record('child', input)
    await onPrepared?.(child)
    const marker = '共享约定、目标、来源版本和成果如下：\n'
    const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
    expect(brief).toMatchObject({ goal: intent.goal, sharedBrief: intent.sharedBrief, rolePreference: intent.role,
      replyToParentJob: 'brief-job', outputs: intent.outputs })
    expect(brief.sources).toHaveLength(sources.length + 1)
    expect(brief.requirements).toEqual([expect.objectContaining({ text: 'Parent work', source: 'task-requirements:parent' })])
    for (const source of sources) {
      const item = brief.sources.find((entry: { source: string }) => entry.source === source.source)
      expect(item).toBeDefined()
      expect(item).not.toHaveProperty('name')
      expect(item).not.toHaveProperty('bytes')
      expect(item).toMatchObject({ source: source.source, path: `inputs/${source.name}`, mimeType: source.mimeType,
        version: source.version, byteLength: source.bytes.byteLength })
      expect(item.representation).not.toHaveProperty('read')
      expect(item.representation).toEqual({ mimeType: source.modelRepresentation!.mimeType })
      expect(new Uint8Array(await fs.readFile(path.join(input.workspaceRoot!, item.path)))).toEqual(source.bytes)
    }
    const ordinary = brief.sources.find((entry: { source: string }) => entry.source === originalPath)
    expect(ordinary).not.toHaveProperty('text')
    const readContext = { runId: 'child', workspaceRoot: input.workspaceRoot!, permission: 'workspace' as const }
    let cursor: string | undefined, actualText = '', pages = 0
    do {
      // These are the actual file.read parameters. No invented source/version/offset API.
      const result = await files.execute(readContext, 'file.read', {
        path: ordinary.path, limit: 32000, ...(cursor ? { cursor } : {}),
      }, `read-page-${pages}`)
      const page = result.data as { text: string; offset: number; nextCursor?: string }
      expect(page.offset).toBe(actualText.length)
      if (pages === 0) expect(page.text).toMatch(/^BEGIN-FIRST-PAGE/)
      actualText += page.text; pages++
      cursor = page.nextCursor
    } while (cursor)
    expect(pages).toBeGreaterThan(2)
    expect(actualText).toBe(longText)
    const target = brief.sources.find((entry: { source: string }) => entry.source === 'task-target:parent')
    expect(target.text).toBe(targetText)
    expect(JSON.parse(target.text)).toEqual(targetContext)
    await fs.mkdir(path.join(input.workspaceRoot!, 'unit1'), { recursive: true })
    await fs.writeFile(path.join(input.workspaceRoot!, intent.outputs[0]!), 'reviewable candidate')
    return child
  })
  const engine: NativeExecutionEnginePort = {
    start, resume: async () => { throw new Error('No continuation is exercised') },
    read: async runId => runId === 'parent' ? parent : runId === 'child' ? child : null,
    wait: async () => ({ ...child, status: 'completed' }),
    stop: async () => child ? { ...child, status: 'stopped' } : null,
    subscribe: () => () => {}, message: async () => parent,
  }
  const service = new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  try {
    await service.startNative({ runId: 'parent', jobId: 'brief-job', taskId: 'brief-task', permission: 'workspace', intent, sources })
    const ready = await service.wait('parent', 'brief-job', 5000)
    expect(ready, ready.reason).toMatchObject({ status: 'ready', candidateComplete: true })
    expect(start).toHaveBeenCalledOnce()
    expect(Buffer.from((await service.readArtifact('parent', 'brief-job', intent.outputs[0]!)).bytes).toString('utf8'))
      .toBe('reviewable candidate')
    expect(sources).toEqual(beforeSources)
    expect(intent).toEqual(beforeIntent)
    expect(await fs.readFile(originalPath, 'utf8')).toBe(longText)
    // The source owner and the separate readonly projection still retain the
    // excerpt and its genuine continuation position; only Native's view differs.
    let readonlyCalls = 0
    const provider: ModelProvider = { async *stream(request) {
      readonlyCalls++
      expect(request.tools ?? []).toEqual([])
      const payload = JSON.parse(String(request.messages.find(message => message.role === 'user')?.content))
      const text = payload.sources.find((entry: { source: string }) => entry.source === originalPath)
      expect(text.text).toBe(frozen[0]!.modelRepresentation!.text)
      expect(text.read).toEqual(frozen[0]!.modelRepresentation!.read)
      expect(text.representation.read).toEqual(frozen[0]!.modelRepresentation!.read)
      expect(text.read.offset).toBe(64000)
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'readonly-brief-proof',
        actualModel: selection.model, assistant: { role: 'assistant', content: 'Readonly source contract retained.' },
        toolCalls: [], finishReason: 'stop', nativeResponse: {} }
    } }
    const readonlyRoot = path.join(root, 'readonly')
    await fs.mkdir(readonlyRoot)
    const readonly = new ReadonlyTaskRunner({ provider, parentSelection: () => selection })
    expect(await readonly.run({ runId: 'parent', taskId: 'readonly-proof', copyRoot: readonlyRoot,
      intent: { goal: 'Keep the separate readonly projection', sources: sources.map(source => source.source) }, sources }))
      .toMatchObject({ status: 'verified' })
    expect(readonlyCalls).toBe(1)
    expect(sources).toEqual(beforeSources)
  } finally {
    await service.cancelRun('parent')
    files.releaseRun('child'); files.releaseRun('parent')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})

it('keeps actual target file.read locators valid when the native owner relocates colliding input trees', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'native-target-locators-'))
  const host = new DocumentHostService(path.join(root, 'documents')), files = new AgentFileService(host)
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'unused',
    auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } }
  const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
    input, status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
  const parent = record('parent', { conversationId: 'parent', taskId: 'task', instruction: 'Parent', documents: [],
    permission: 'full', selection, workspaceRoot: root })
  const entry = '__task_target/pages/scene.view.js', dependency = '__task_target/pages/scene.dependencies/helper.view.js'
  const context = { documentId: 'formal-parent', epoch: 'epoch', revision: 7, path: 'pages/scene.view.js', inputs: {
    entry: { projectPath: 'pages/scene.view.js', path: entry, read: { tool: 'file.read', path: entry } },
    files: [{ projectPath: 'pages/scene.view.js', path: entry }, { projectPath: 'pages/scene.dependencies/helper.view.js', path: dependency }],
  } }
  const targetText = JSON.stringify(context)
  const sources: PreparedTaskSource[] = [
    { source: 'facts.md', name: 'facts.md', mimeType: 'text/plain', bytes: new TextEncoder().encode('original input') },
    { source: 'project:formal-parent#project:pages/scene.view.js', name: entry, mimeType: 'text/plain', bytes: new TextEncoder().encode('CURRENT_TARGET_SOURCE') },
    { source: 'project:formal-parent#project:pages/scene.dependencies/helper.view.js', name: dependency, mimeType: 'text/plain', bytes: new TextEncoder().encode('CURRENT_DEPENDENCY') },
    { source: 'task-target:parent', name: '__task_target_context.json', mimeType: 'application/json',
      bytes: new TextEncoder().encode(targetText), version: 'before-relocation', modelRepresentation: { mimeType: 'application/json', text: targetText } },
  ]
  let child!: ExecutionRunRecord
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared) => {
    child = record('child', input); await onPrepared?.(child)
    expect(input.documents).toEqual([])
    expect(input.permission).toBe('full')
    const marker = '共享约定、目标、来源版本和成果如下：\n'
    const brief = JSON.parse(input.instruction.slice(input.instruction.indexOf(marker) + marker.length))
    const target = brief.sources.find((source: { source: string }) => source.source === 'task-target:parent')
    const frozenContext = JSON.parse(target.text)
    expect(frozenContext.path).toBe(context.path)
    expect(frozenContext.inputs.entry.read.path).toBe('inputs/' + entry)
    expect(frozenContext.inputs.files.map((file: { path: string }) => file.path)).toEqual(['inputs/' + entry, 'inputs/' + dependency])
    expect(await fs.readFile(path.join(input.workspaceRoot!, target.path), 'utf8')).toBe(target.text)
    const read = await files.execute({ runId: 'child', workspaceRoot: input.workspaceRoot!, permission: 'workspace' },
      'file.read', { path: frozenContext.inputs.entry.read.path }, 'read-target')
    expect(read).toMatchObject({ data: { text: 'CURRENT_TARGET_SOURCE' } })
    for (const file of frozenContext.inputs.files) expect((await fs.stat(path.join(input.workspaceRoot!, file.path))).isFile()).toBe(true)
    await fs.writeFile(path.join(input.workspaceRoot!, 'facts.md'), 'new candidate')
    return child
  })
  const engine: NativeExecutionEnginePort = { start, resume: async () => { throw new Error('No resume') },
    read: async runId => runId === 'parent' ? parent : runId === 'child' ? child : null,
    wait: async () => ({ ...child, status: 'completed' }), stop: async () => child ? { ...child, status: 'stopped' } : null,
    subscribe: () => () => {}, message: async () => parent }
  const service = new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  try {
    await service.startNative({ runId: 'parent', jobId: 'target-collision', taskId: 'target-collision', permission: 'full',
      intent: { goal: 'Read target, deliver independent candidate', outputs: ['facts.md'] }, sources })
    const result = await service.wait('parent', 'target-collision', 5000)
    expect(result, result.reason).toMatchObject({ status: 'ready', candidateComplete: true })
    expect(start).toHaveBeenCalledOnce()
    expect(new TextDecoder().decode(sources[3]!.bytes)).toBe(targetText)
  } finally {
    await service.cancelRun('parent'); files.releaseRun('child')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
