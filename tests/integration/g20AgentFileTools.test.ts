// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createGlxModel, decodeGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxKey, openGlxBytes, serializeGlx } from '../../src/core/glx/container'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { legacyHtml } from '../helpers/legacyHtml'
import type { WorkspaceFilesDependencies } from '../../src/main/workbench/WorkspaceFiles'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { attachmentHostToolServices } from '../helpers/attachmentHostToolServices'
import { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import { AgentFileMissingParent, type AgentFileContext } from '../../src/core/tools/AgentFileTools'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { ModelEvent, ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import { executionCompletionIssues, fileCreated, persistedToolWork, serviceToolOutcome } from '../../src/main/workbench/execution/executionOutcome'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import { DocumentFileSession } from '../../src/renderer/documentFiles/documentFileSession'
import { SelectionContextController } from '../../src/renderer/workbench/SelectionContextController'

const cleanup: string[] = []
afterEach(async () => { for (const root of cleanup.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) })

async function fixture(fileDependencies: WorkspaceFilesDependencies = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'g20-files-')); cleanup.push(root)
  const workspace = path.join(root, 'workspace'), outside = path.join(root, 'outside')
  await mkdir(workspace); await mkdir(outside)
  await mkdir(path.join(workspace, 'lesson'))
  await writeFile(path.join(workspace, 'lesson', 'existing.md'), '正文')
  await writeFile(path.join(outside, 'external.md'), '外部')
  const host = new DocumentHostService(path.join(root, 'journal'), fileDependencies)
  const files = new AgentFileService(host)
  const context: AgentFileContext = { runId: 'run', workspaceRoot: workspace, conversationHome: { kind: 'file', path: 'lesson/existing.md' }, permission: 'workspace' }
  return { root, workspace, outside, host, files, context }
}

describe('general agent file tools', () => {
  it('keeps bundled reference roots readable but never opens or edits their originals as writable, even at full permission', async () => {
    const h = await fixture(), filename = path.join(h.outside, 'external.md')
    const context = { ...h.context, permission: 'full' as const, readOnlyRoots: [h.outside] }
    expect((await h.files.execute(context, 'file.open', { path: filename }, 'reference-open')).opened).toMatchObject({ writable: false })
    await expect(h.files.execute(context, 'file.patch', { path: filename, oldText: '外部', newText: '覆盖' }, 'reference-write')).rejects.toThrow()
    expect(await readFile(filename, 'utf8')).toBe('外部')
  })
  it.each([{ path: 'new-lesson/plan.md', name: undefined, content: '教学策划' },
    { path: '导览制作/插图', name: '晾衣绳.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }
  ])('creates a nested workspace file in one tool round ($path)', async fields => {
    const h = await fixture(), input = { mode: 'create', ...fields }
    const filename = path.join(h.workspace, input.path, input.name ?? '')
    await expect(h.files.preflightMutation(h.context, 'file.write', input)).resolves.toMatchObject({ paths: [filename], outside: false })
    await expect(stat(path.dirname(filename))).rejects.toMatchObject({ code: 'ENOENT' })
    let turn = 0, dispatches = 0
    const actualExecute = h.files.execute.bind(h.files)
    h.files.execute = async (...args) => { dispatches++; return actualExecute(...args) }
    const create = { name: 'file.write', input }
    const steps = [[create]]
    const provider: ModelProvider = { async *stream(request) {
      const step = steps[turn++]
      const calls = (step ?? []).map((call, index) => ({ id: `step-${turn}-${index}`, type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.input) } }))
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r${turn}`, actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
        toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })), assistant: { role: 'assistant', content: calls.length ? '' : '已创建所需文件。', ...(calls.length ? { tool_calls: calls } : {}) } }
    } }
    const engine = new ExecutionEngine({ registry: h.host.registry, gateway: h.host.tools, provider, files: h.files,
      runs: new ExecutionRunStore(path.join(h.root, 'create-runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'create-events') }) })
    const started = await engine.start({ conversationId: 'c', taskId: 'create', instruction: '新建教学策划', documents: [], workspaceRoot: h.workspace,
      selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
        auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
    const result = await engine.wait(started.runId)
    expect(result.tools.map(tool => tool.call.name)).toEqual(['file.write'])
    expect(result.tools[0]).toMatchObject({ effectPaths: [filename],
      result: { kind: 'read', data: { saved: true } } })
    expect(result.requests).toHaveLength(2)
    expect(dispatches).toBe(1)
    expect(result.status).toBe('completed')
    expect(await readFile(filename, 'utf8')).toBe(input.content)
    await expect(h.files.execute(h.context, 'file.write', { ...input, path: input.name ? h.outside : path.join(h.outside, 'out.md') }, 'outside')).rejects.toThrow()
  })
  it('keeps an unnamed file.write draft off disk, and opens a named creation without overwriting a prior file', async () => {
    const h = await fixture(), draft = { mode: 'create', content: '有效稿' }
    expect(await h.files.preflightMutation(h.context, 'file.write', draft)).toEqual({ paths: [], outside: false })
    const untitled = await h.files.execute(h.context, 'file.write', draft, 'unnamed')
    expect(untitled.data).toMatchObject({ saved: false, dirty: true, status: 'applied' })
    expect(h.host.registry.get(untitled.opened!.documentId).read()).toMatchObject({ binding: { kind: 'untitled' },
      model: { kind: 'text', source: draft.content } })
    expect(await readdir(h.workspace)).toEqual(['lesson'])
    for (const parent of ['lesson', '新目录/讲义']) {
      const input = { ...draft, path: parent, name: '新建', kind: 'markdown' }
      const file = path.join(h.workspace, parent, '新建.md')
      expect(await h.files.preflightMutation(h.context, 'file.write', input)).toMatchObject({ paths: [file], outside: false })
      const created = await h.files.execute(h.context, 'file.write', input, 'new-' + parent)
      expect(created.opened).toMatchObject({ name: file, kind: 'markdown' })
      expect(created.data).toMatchObject({ path: file, saved: true, operation: { status: 'success' } })
      const collision = await h.files.execute(h.context, 'file.write', { ...input, content: '不得覆盖' }, 'duplicate-' + parent)
      expect(collision.data).toMatchObject({ saved: false, operation: { status: 'failed' } })
      expect(await readFile(file, 'utf8')).toBe(draft.content)
    }
  })
  it('does not prepare missing parents for read-only, stopped, invalid, external or replace writes', async () => {
    const h = await fixture(), input = { path: 'lesson/new/plan.md', mode: 'create', content: '正文' }
    await expect(h.files.execute({ ...h.context, permission: 'read-only' }, 'file.write', input, 'read-only')).rejects.toThrow('只读')
    await expect(h.files.execute({ ...h.context, permission: 'full', readOnlyRoots: [path.join(h.workspace, 'lesson')] },
      'file.write', input, 'protected')).rejects.toThrow()
    await expect(h.files.execute({ ...h.context, assertActive() { throw new Error('任务已停止') } },
      'file.write', input, 'stopped')).rejects.toThrow('任务已停止')
    await expect(h.files.execute(h.context, 'file.write', { ...input, path: 'lesson/new/plan.glx' }, 'invalid')).rejects.toThrow()
    await expect(h.files.execute(h.context, 'file.write', { ...input, mode: 'replace' }, 'replace')).rejects.toThrow()
    await expect(stat(path.join(h.workspace, 'lesson/new'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(h.files.execute(h.context, 'file.write', { ...input, path: '../outside/new/plan.md' }, 'external'))
      .rejects.toBeInstanceOf(AgentFileMissingParent)
    await expect(stat(path.join(h.outside, 'new'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('creates explicit formats without suffixes at the same preflight path and reports the actual initial course', async () => {
    const h = await fixture()
    for (const [kind, extension] of [['glx-v2', '.glx'], ['markdown', '.md'], ['html', '.html']] as const) {
      const input = { mode: 'create', content: '', name: `无后缀-${kind}`, kind }
      const scope = await h.files.preflightMutation(h.context, 'file.write', input)
      const expected = path.join(h.workspace, input.name + extension)
      expect(scope).toEqual({ paths: [expected], outside: false })
      const result = await h.files.execute(h.context, 'file.write', input, `create-suffix-${kind}`)
      expect(result.opened?.name).toBe(expected)
      expect(h.host.registry.get(result.opened!.documentId).read()).toMatchObject({ model: { kind: kind === 'markdown' ? 'markdown' : 'text' }, binding: { kind: 'file', path: expected } })
      if (kind === 'glx-v2') expect(result.data).toMatchObject({ kind: 'glx-v2', project: { pages: [{ id: 'start', path: 'index.html' }], blocks: [] } })
      else expect(await readFile(expected, 'utf8')).toBe('')
    }
    await expect(h.files.preflightMutation(h.context, 'file.create', { name: 'conflicting.md', kind: 'glx-v2' })).rejects.toThrow('格式不符')
    await expect(h.files.execute(h.context, 'file.create', { name: '无后缀-glx-v2', kind: 'glx-v2' }, 'same-name')).resolves.toMatchObject({ data: { operation: { status: 'failed' } } })
    const text = await h.files.execute(h.context, 'file.create', { name: '无后缀文本', kind: 'text' }, 'text-no-suffix')
    expect(text.opened?.name).toBe(path.join(h.workspace, '无后缀文本'))
  })
  it('uses the workspace root independently of conversation classification and opens formal DocumentSession', async () => {
    const h = await fixture()
    const listed = await h.files.execute(h.context, 'file.list', {}, 'list')
    expect(listed.data).toMatchObject({ path: h.workspace, entries: [{ name: 'lesson', kind: 'folder' }] })
    const created = await h.files.execute(h.context, 'file.create', { name: 'new.md' }, 'create-1')
    expect(created.data).toMatchObject({ operation: { status: 'success' }, homeMissingFallback: false })
    expect(created.opened).toMatchObject({ writable: true, kind: 'markdown' })
    expect(await readFile(path.join(h.workspace, 'new.md'), 'utf8')).toBe('')
    expect(h.host.registry.get(created.opened!.documentId).read().binding).toMatchObject({ kind: 'file', path: path.join(h.workspace, 'new.md') })
    const text = await h.files.execute(h.context, 'file.create', { name: 'notes.txt', kind: 'text' }, 'create-txt')
    expect(text.opened).toMatchObject({ writable: true, kind: 'text' })
    expect(await readFile(path.join(h.workspace, 'notes.txt'), 'utf8')).toBe('')
    expect(h.host.registry.get(text.opened!.documentId).read()).toMatchObject({ model: { kind: 'text', source: '' }, binding: { kind: 'file', path: path.join(h.workspace, 'notes.txt') } })
  })

  it('confines workspace permission, permits outside only at full level, and never writes at read-only', async () => {
    const h = await fixture()
    await expect(h.files.execute(h.context, 'file.open', { path: path.join(h.outside, 'external.md') }, 'open-1')).rejects.toThrow('工作空间外')
    await expect(h.files.execute(h.context, 'file.create', { path: h.outside, name: 'new.md' }, 'create-1')).rejects.toThrow('工作空间外')
    const full = { ...h.context, permission: 'full' as const }
    expect((await h.files.execute(full, 'file.open', { path: path.join(h.outside, 'external.md') }, 'open-2')).opened).toMatchObject({ writable: true })
    expect((await h.files.execute(full, 'file.create', { path: h.outside, name: 'new.md' }, 'create-2')).opened).toMatchObject({ writable: true })
    const readonly = { ...h.context, permission: 'read-only' as const }
    expect((await h.files.execute(readonly, 'file.open', { path: 'lesson/existing.md' }, 'open-3')).opened).toMatchObject({ writable: false })
    await expect(h.files.execute(readonly, 'file.create', { name: 'blocked.md' }, 'create-3')).rejects.toThrow('只读')
  })
  it('keeps list/search inside the workspace except at full level, while read-only can inspect inside', async () => {
    const h = await fixture()
    await expect(h.files.execute(h.context, 'file.list', { path: h.outside }, 'outside-list')).rejects.toThrow('工作空间外')
    await expect(h.files.execute(h.context, 'file.list', { path: h.outside, query: 'external' }, 'outside-search')).rejects.toThrow('工作空间外')
    const full = { ...h.context, permission: 'full' as const }
    expect((await h.files.execute(full, 'file.list', { path: h.outside }, 'full-list')).data).toMatchObject({ entries: [{ name: 'external.md', kind: 'file' }] })
    expect((await h.files.execute(full, 'file.list', { path: h.outside, query: 'external' }, 'full-search')).data).toMatchObject({ matches: [path.join(h.outside, 'external.md')] })
    const readonly = { ...h.context, permission: 'read-only' as const }
    expect((await h.files.execute(readonly, 'file.list', { path: 'lesson' }, 'readonly-list')).data).toMatchObject({ entries: [{ name: 'existing.md', kind: 'file' }] })
    expect((await h.files.execute(readonly, 'file.list', { path: 'lesson', query: 'existing' }, 'readonly-search')).data).toMatchObject({ matches: [path.join(h.workspace, 'lesson', 'existing.md')] })
  })

  it('keeps the workspace root when a classification folder was deleted', async () => {
    const h = await fixture()
    const context = { ...h.context, conversationHome: { kind: 'folder' as const, path: 'removed', missing: true as const } }
    const created = await h.files.execute(context, 'file.create', { name: 'fallback.md' }, 'create-fallback')
    expect(created.data).toMatchObject({ homeMissingFallback: false })
    expect(created.opened?.name).toBe(path.join(h.workspace, 'fallback.md'))
  })
  it('does not widen an existing selection grant when the same file is opened again', async () => {
    const h = await fixture()
    const snapshot = await h.host.open(path.join(h.workspace, 'lesson', 'existing.md'))
    await h.host.tools.beginRun({ runId: 'selection-run', actor: 'agent', documents: [{ documentId: snapshot.documentId,
      writable: [{ kind: 'markdown-range', from: 0, to: 1 }] }] })
    expect(await h.host.tools.attachRunDocument('selection-run', snapshot.documentId, true)).toBe(false)
    const whole = await h.host.tools.issueTarget('selection-run', snapshot.documentId, { kind: 'document' })
    const outside = await h.host.tools.issueTarget('selection-run', snapshot.documentId, { kind: 'markdown-range', from: 0, to: 2 })
    expect((await h.host.tools.execute('selection-run', 'whole-edit', { name: 'text.replace', input: { target: whole, content: '越权' } })).kind).toBe('error')
    expect((await h.host.tools.execute('selection-run', 'outside-edit', { name: 'text.replace', input: { target: outside, content: '越权' } })).kind).toBe('error')
    expect(h.host.registry.get(snapshot.documentId).read().model).toMatchObject({ source: '正文' })
  })
  it('ignores an outside conversation classification root and requires approval only for an explicit outside create', async () => {
    const h = await fixture()
    const moved = { ...h.context, conversationHomeRoot: h.outside }
    expect(await h.files.preflightCreate(moved, { name: 'moved.md' })).toEqual({ directory: h.workspace, outside: false })
    const regular = await h.files.execute(moved, 'file.create', { name: 'moved.md' }, 'default-create')
    expect(regular.opened?.name).toBe(path.join(h.workspace, 'moved.md'))
    const input = { path: h.outside, name: 'outside.md' }
    const preflight = await h.files.preflightCreate(moved, input)
    expect(preflight).toEqual({ directory: h.outside, outside: true })
    await expect(h.files.execute(moved, 'file.create', input, 'unapproved')).rejects.toThrow('明确批准')
    const result = await h.files.execute({ ...moved, approvedOutsideDirectory: preflight.directory }, 'file.create', input, 'approved')
    expect(result.opened?.name).toBe(path.join(h.outside, 'outside.md'))
  })
  it('reads an explicitly bound outside file without granting its siblings, directory or writes', async () => {
    const h = await fixture(), bound = path.join(h.outside, 'external.md')
    await writeFile(path.join(h.outside, 'private.md'), '未提供')
    const context = { ...h.context, boundPaths: [bound] }
    expect((await h.files.execute(context, 'file.read', { path: bound }, 'bound-read')).data).toMatchObject({ text: '外部' })
    expect((await h.files.execute(context, 'file.open', { path: bound }, 'bound-open')).opened).toMatchObject({ writable: false })
    await expect(h.files.execute(context, 'file.read', { path: path.join(h.outside, 'private.md') }, 'sibling-read')).rejects.toThrow('工作空间外')
    await expect(h.files.execute(context, 'file.list', { path: h.outside }, 'parent-list')).rejects.toThrow('工作空间外')
    await expect(h.files.execute(context, 'file.patch', { path: bound, oldText: '外部', newText: '越权' }, 'bound-write')).rejects.toThrow('明确批准')
  })
  it('settles failed and successful file receipts as side effects, not generic reads', () => {
    const failed = { kind: 'read' as const, data: { operation: { operationId: 'create-1', status: 'failed', items: [{ error: { message: '同名文件已存在' } }] } } }
    const success = { kind: 'read' as const, data: { operation: { operationId: 'create-2', status: 'success', items: [{ status: 'success' }] } } }
    expect(serviceToolOutcome('file.create', failed)).toMatchObject({ status: 'failed', message: '同名文件已存在' })
    expect(fileCreated('file.create', failed)).toBe(false)
    expect(fileCreated('file.create', success)).toBe(true)
  })
  it('never replays an unresolved file create under a second call ID', async () => {
    const h = await fixture()
    let turn = 0
    const create = h.host.files.createFile.bind(h.host.files)
    const writes = vi.spyOn(h.host.files, 'createFile').mockImplementationOnce(async (...args) => {
      await create(...args)
      throw new Error('ACK 丢失')
    })
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const calls = turn <= 2 ? [{ id: `create-${turn}`, type: 'function' as const, function: { name: 'file.write', arguments: JSON.stringify({ mode: 'create', content: '', name: 'uncertain.md' }) } }] : []
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r${turn}`, actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
        toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })), assistant: { role: 'assistant', content: calls.length ? '' : '文件创建的原结果仍未确认，没有重复执行；当前无法确认文件已创建。', ...(calls.length ? { tool_calls: calls } : {}) } }
    } }
    const engine = new ExecutionEngine({ registry: h.host.registry, gateway: h.host.tools, provider, files: h.files,
      runs: new ExecutionRunStore(path.join(h.root, 'unknown-runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'unknown-events') }) })
    const started = await engine.start({ conversationId: 'c', taskId: 'unknown', instruction: '新建', documents: [], workspaceRoot: h.workspace,
      selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
        auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
    const result = await engine.wait(started.runId)
    expect(writes).toHaveBeenCalledOnce()
    expect(await readFile(path.join(h.workspace, 'uncertain.md'), 'utf8')).toBe('')
    expect(result.tools.map(tool => tool.result?.kind === 'error' ? tool.result.code : tool.result?.kind)).toEqual(['file-create-outcome-unknown', 'unresolved-prior-tool'])
    expect(result.status).toBe('partial')
    expect(result.failure).toBeUndefined()
    expect(turn).toBe(3)
    expect(executionCompletionIssues(result)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'file.write', status: 'unknown' })]))
  })
  it('reports partial completion if a committed new file is followed by a model failure', async () => {
    const h = await fixture()
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      if (++turn > 1) throw new Error('模型后续失败')
      const call = { id: 'create', type: 'function' as const, function: { name: 'file.write', arguments: JSON.stringify({ mode: 'create', content: '', name: 'kept.md' }) } }
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'r1', actualModel: 'fixture', nativeResponse: {}, finishReason: 'tool_calls',
        toolCalls: [{ id: call.id, name: call.function.name, argumentsText: call.function.arguments }], assistant: { role: 'assistant', content: '', tool_calls: [call] } }
    } }
    const engine = new ExecutionEngine({ registry: h.host.registry, gateway: h.host.tools, provider, files: h.files,
      runs: new ExecutionRunStore(path.join(h.root, 'partial-runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'partial-events') }) })
    const started = await engine.start({ conversationId: 'c', taskId: 'partial', instruction: '新建', documents: [], workspaceRoot: h.workspace,
      conversationHome: h.context.conversationHome, selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
        auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
    const result = await engine.wait(started.runId)
    expect(result.status).toBe('partial')
    expect(fileCreated('file.write', result.tools[0]?.result)).toBe(true)
    expect(await readFile(path.join(h.workspace, 'kept.md'), 'utf8')).toBe('')
  })
  it('reads and edits a file from a document-free run without changing ordinary tools', async () => {
    const h = await fixture()
    let turn = 0, first: ModelRequest['tools']
    const complete = (request: ModelRequest, name?: string, input?: object): Extract<ModelEvent, { type: 'response.completed' }> => {
      const calls = name ? [{ id: `call-${turn}`, type: 'function' as const, function: { name, arguments: JSON.stringify(input) } }] : []
      return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${turn}`, actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
        toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })), assistant: { role: 'assistant', content: calls.length ? '' : '已将当前正文改为“改写正文”。', ...(calls.length ? { tool_calls: calls } : {}) } }
    }
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) {
        first = request.tools
        expect(first?.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.list', 'file.read', 'file.patch', 'file.write']))
        yield complete(request, 'file.read', { path: 'lesson/existing.md' }); return
      }
      expect(request.tools).toEqual(first)
      if (turn === 2) {
        const prior = [...request.messages].reverse().find(message => message.role === 'tool')
        expect(JSON.parse(String(prior?.content)).data.text).toBe('正文')
        yield complete(request, 'file.patch', { path: 'lesson/existing.md', oldText: '正文', newText: '改写正文' }); return
      }
      yield complete(request)
    } }
    const engine = new ExecutionEngine({ registry: h.host.registry, gateway: h.host.tools, provider, files: h.files,
      runs: new ExecutionRunStore(path.join(h.root, 'runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'events') }) })
    const started = await engine.start({ conversationId: 'conversation', taskId: 'task', instruction: '读取并修改文件',
      documents: [], workspaceRoot: h.workspace, conversationHome: h.context.conversationHome,
      selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1',
        accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
    const result = await engine.wait(started.runId)
    expect(result.status, JSON.stringify(result.tools.map(tool => tool.result))).toBe('completed')
    expect(result.tools.map(tool => tool.result?.kind)).toEqual(['read', 'read'])
    expect(await readFile(path.join(h.workspace, 'lesson', 'existing.md'), 'utf8')).toBe('改写正文')
  })
  it('opens an existing GLX through file.read with its live session and the current read grant', async () => {
    const h = await fixture()
    const course = await h.files.execute(h.context, 'file.write', { mode: 'create', path: 'course.glx' }, 'course-fixture')
    expect(course.data).toMatchObject({ kind: 'glx-v2', saved: true, revision: 0, project: { pages: [{ id: 'start' }] } })
    const read = await h.files.execute({ ...h.context, permission: 'read-only' }, 'file.read', { path: 'course.glx' }, 'course-read')
    expect(read.data).toMatchObject({ kind: 'glx-v2', path: path.join(h.workspace, 'course.glx'), documentId: course.opened!.documentId })
    expect(read.opened).toMatchObject({ documentId: course.opened!.documentId, writable: false })
  })
  it.each(['md', 'html', 'js'])('attaches only an explicit object read and continues the same %s text without widening rights', async extension => {
    const h = await fixture(), file = path.join(h.workspace, 'plan.' + extension)
    const original = '甲乙丙丁'
    await writeFile(file, original)
    const read = (input: object, context = h.context) => h.files.execute(context, 'file.read', { path: file, ...input }, randomUUID())
    const first = await read({ limit: 1 })
    expect(first.opened).toBeUndefined()
    expect(h.host.registry.list()).toHaveLength(0)
    const attached = await read({ detail: 'object', limit: 1, cursor: (first.data as { nextCursor: string }).nextCursor })
    const { documentId } = attached.opened!
    expect(attached.opened).toMatchObject({ writable: true, kind: extension === 'md' ? 'markdown' : 'text' })
    expect(attached.data).toMatchObject({ documentId, text: '乙', offset: 1, truncated: true, dirty: false })
    const { nextCursor, version } = attached.data as { nextCursor: string; version: string }
    expect((await read({ cursor: nextCursor })).data).toMatchObject({ text: '丙丁', version })
    const current = h.host.registry.get(documentId).read()
    await h.host.internalAPI.dispatch({ documentId, epoch: current.epoch, baseRevision: current.revision, operationId: 'human', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: '手改' } } })
    await expect(read({ cursor: nextCursor })).rejects.toThrow('版本')
    const seen = await read({ detail: 'object' }, { ...h.context, permission: 'read-only' })
    expect(seen.opened).toMatchObject({ documentId, writable: false })
    expect(seen.data).toMatchObject({ text: '手改', dirty: true })
    expect(await readFile(file, 'utf8')).toBe(original)
  })
  it.each(['ask', 'workspace'] as const)('waits for explicit approval before creating a file in %s mode', async permission => {
    const h = await fixture()
    const targetDirectory = permission === 'workspace' ? h.outside : h.workspace
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const calls = turn === 1 ? [{ id: 'create', type: 'function' as const, function: { name: 'file.write', arguments: JSON.stringify({ mode: 'create', content: '', name: 'approved.md', ...(permission === 'workspace' ? { path: targetDirectory } : {}) }) } }] : []
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `r${turn}`, actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
        toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })), assistant: { role: 'assistant', content: calls.length ? '' : '已在你批准的目录创建 approved.md。', ...(calls.length ? { tool_calls: calls } : {}) } }
    } }
    const engine = new ExecutionEngine({ registry: h.host.registry, gateway: h.host.tools, provider, files: h.files,
      runs: new ExecutionRunStore(path.join(h.root, 'ask-runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'ask-events') }) })
    let resolveApproval!: (value: { runId: string; callId: string }) => void
    const pending = new Promise<{ runId: string; callId: string }>(resolve => { resolveApproval = resolve })
    engine.subscribe(event => { if (event.type === 'tool' && event.data.status === 'approval') resolveApproval({ runId: event.runId, callId: event.itemId }) })
    const started = await engine.start({ conversationId: 'c', taskId: 't', instruction: '新建', documents: [], permission, workspaceRoot: h.workspace,
      conversationHome: h.context.conversationHome, selection: { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
        auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } } })
    const approval = await pending
    expect(approval.runId).toBe(started.runId)
    await expect(stat(path.join(targetDirectory, 'approved.md'))).rejects.toThrow()
    await engine.decide({ ...approval, decision: permission === 'workspace' ? 'allow-all' : 'allow' })
    expect((await engine.wait(started.runId)).status).toBe('completed')
    expect(await readFile(path.join(targetDirectory, 'approved.md'), 'utf8')).toBe('')
  })
})


it('M27 generic UTF-8 data/code and extensionless sources share one dirty document and save/reopen exact bytes', async () => {
  const h = await fixture()
  for (const name of ['data.json', 'table.csv', 'lesson.py', 'Dockerfile']) {
    const filename = path.join(h.workspace, name), source = '\ufeff# 原稿\r\n中文,1\r\n'
    await writeFile(filename, source)
    const result = await h.files.execute(h.context, 'file.open', { path: filename }, `open-${name}`)
    expect(result.opened).toMatchObject({ kind: 'text', writable: true })
    const snapshot = await h.host.internalAPI.read(result.opened!.documentId)
    const edited = source.replace('原稿', '已修改')
    expect(await h.host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      operationId: `edit-${name}`, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })).toMatchObject({ status: 'applied' })
    expect((await h.files.execute(h.context, 'file.open', { path: filename }, `again-${name}`)).opened?.documentId).toBe(snapshot.documentId)
    expect((await h.host.internalAPI.read(snapshot.documentId))).toMatchObject({ dirty: true, undoDepth: 1, model: { source: edited } })
    expect(await readFile(filename, 'utf8')).toBe(source)
    await h.host.saveToPath(snapshot.documentId)
    await h.host.operate({ type: 'close', documentId: snapshot.documentId })
    expect((await h.host.open(filename)).model).toMatchObject({ kind: 'text', source: edited })
    expect(await readFile(filename)).toEqual(Buffer.from(edited, 'utf8'))
  }
  const created = await h.files.execute(h.context, 'file.create', { name: 'new-script.py', kind: 'text' }, 'create-code')
  expect(created.opened).toMatchObject({ kind: 'text' })
  expect(await readFile(path.join(h.workspace, 'new-script.py'), 'utf8')).toBe('')
})

it('infers file.create kind from the extension and rejects utf-8 or incompatible formats', async () => {
  const h = await fixture()
  for (const name of ['data.json', 'results.csv', 'icon.svg', 'manifest.xml', 'no-extension']) {
    const created = await h.files.execute(h.context, 'file.create', { name }, `create-${name}`)
    expect(created.opened, name).toMatchObject({ writable: true, kind: 'text' })
    expect(await readFile(path.join(h.workspace, name), 'utf8')).toBe('')
    // Clean the open session so other creates can re-use the binding without conflict.
    await h.host.operate({ type: 'close', documentId: created.opened!.documentId })
  }
  // Strict kinds still enforce extension consistency.
  await expect(h.files.execute(h.context, 'file.create', { name: 'wrong.json', kind: 'markdown' }, 'wrong-md')).rejects.toThrow('格式不符')
  await expect(h.files.execute(h.context, 'file.create', { name: 'css.css', kind: 'html' }, 'wrong-html')).rejects.toThrow('格式不符')
  await expect(h.files.execute(h.context, 'file.create', { name: 'lesson.md', kind: 'glx-v2' }, 'wrong-course')).rejects.toThrow('格式不符')
  for (const name of ['lesson.md', 'lesson.markdown', 'page.html', 'lesson.glx', 'legacy.chapter.h5lesson']) {
    const created = await h.files.execute(h.context, 'file.create', { name }, `create-${name}`)
    const kind = /\.(?:glx|h5lesson|html)$/.test(name) ? 'text' : 'markdown'
    if (/\.(?:glx|h5lesson)$/.test(name)) expect(created.data).toMatchObject({ kind: 'glx-v2' })
    expect(created.data).toMatchObject({ operation: { status: 'success' } })
    expect(created.opened).toMatchObject({ kind, writable: true, name: path.join(h.workspace, name.replace(/\.h5lesson$/, '.glx')) })
    expect(h.host.registry.get(created.opened!.documentId).read().model.kind).toBe(kind)
  }
  for (const input of [{ name: 'picture.png' }, { name: 'broken.h5lesson', kind: 'text' }, { name: 'raw.json', kind: 'utf-8' }]) {
    await expect(h.files.execute(h.context, 'file.create', input, `reject-${input.name}`)).rejects.toThrow()
    await expect(stat(path.join(h.workspace, 'lesson', input.name))).rejects.toMatchObject({ code: 'ENOENT' })
  }
})


it('M27 binary and structured files are not misrepresented as editable source', async () => {
  const h = await fixture()
  const binary = path.join(h.workspace, 'lesson', 'binary.dat'), document = path.join(h.workspace, 'lesson', 'report.pdf')
  const unknown = path.join(h.workspace, 'lesson', 'opaque-source.unknown')
  await writeFile(binary, Buffer.from([65, 0, 66])); await writeFile(document, '%PDF-1.7\n')
  await writeFile(unknown, Buffer.from([65, 0, 66]))
  // Known binary formats are refused by the shared classifier before decoding;
  // unknown extensions still reach TextDriver and must reject binary bytes.
  await expect(h.files.execute(h.context, 'file.open', { path: binary }, 'binary')).rejects.toThrow('相应的文档、素材或二进制入口')
  await expect(h.files.execute(h.context, 'file.open', { path: unknown }, 'unknown-binary')).rejects.toMatchObject({ code: 'TEXT_ENCODING_UNSUPPORTED' })
  await expect(h.files.execute(h.context, 'file.open', { path: document }, 'pdf')).rejects.toThrow('相应的文档')
  expect(await readFile(binary)).toEqual(Buffer.from([65, 0, 66]))
  expect(await readFile(unknown)).toEqual(Buffer.from([65, 0, 66]))
  expect(await readFile(document, 'utf8')).toBe('%PDF-1.7\n')
  await expect(h.files.execute(h.context, 'file.create', { name: 'fake.pdf', kind: 'text' }, 'fake')).rejects.toThrow()
  await expect(h.files.execute(h.context, 'file.create', { name: 'wrong.md', kind: 'text' }, 'wrong')).rejects.toThrow('格式不符')
})

it('M27 file listing continues across all pages and rejects a changed-directory or foreign-run cursor', async () => {
  const h = await fixture(), folder = path.join(h.workspace, 'pages'); await mkdir(folder)
  for (let i = 0; i < 12; i++) await writeFile(path.join(folder, `file-${String(i).padStart(2, '0')}.txt`), '')
  const first = (await h.files.execute(h.context, 'file.list', { path: folder, limit: 5 }, 'page-one')).data as any
  const second = (await h.files.execute(h.context, 'file.list', { path: folder, limit: 5, cursor: first.nextCursor }, 'page-two')).data as any
  const last = (await h.files.execute(h.context, 'file.list', { path: folder, limit: 5, cursor: second.nextCursor }, 'page-three')).data as any
  expect([...first.entries, ...second.entries, ...last.entries].map(entry => entry.name))
    .toEqual(Array.from({ length: 12 }, (_, i) => `file-${String(i).padStart(2, '0')}.txt`))
  expect([first.truncated, second.truncated, last.truncated]).toEqual([true, true, false])
  expect([first.unscannedEntries, second.unscannedEntries, last.unscannedEntries]).toEqual([7, 2, 0])
  await expect(h.files.execute({ ...h.context, runId: 'different' }, 'file.list', { path: folder, cursor: first.nextCursor }, 'foreign')).rejects.toThrow('本次查询')
  await writeFile(path.join(folder, 'new.txt'), '')
  await expect(h.files.execute(h.context, 'file.list', { path: folder, cursor: first.nextCursor }, 'stale')).rejects.toThrow('目录内容已改变')
})

it('M27 filename search makes default exclusions visible and does not claim an unscanned dependency tree', async () => {
  const h = await fixture(), folder = path.join(h.workspace, 'filename-search')
  await mkdir(folder); await mkdir(path.join(folder, 'node_modules'))
  await writeFile(path.join(folder, 'match.txt'), '')
  await writeFile(path.join(folder, 'node_modules', 'match-inside.txt'), '')
  const result = (await h.files.execute(h.context, 'file.list', { path: folder, query: 'match' }, 'filename-exclusions')).data as any
  expect(result.matches).toEqual([path.join(folder, 'match.txt')])
  expect(result).toMatchObject({ truncated: false, excludedCount: 1, failedCount: 0,
    excluded: [{ path: path.join(folder, 'node_modules'), reason: '默认排除目录' }] })
})


it('M27 filename search preserves its position inside the last directory rather than losing remaining matches', async () => {
  const h = await fixture(), folder = path.join(h.workspace, 'search'); await mkdir(folder)
  for (let i = 0; i < 5; i++) await writeFile(path.join(folder, `hit-${i}.txt`), '')
  const all: string[] = []; let cursor: string | undefined
  do {
    const result = (await h.files.execute(h.context, 'file.list', { path: folder, query: 'hit', limit: 2, ...(cursor ? { cursor } : {}) }, `search-${all.length}`)).data as any
    all.push(...result.matches); cursor = result.nextCursor
    expect(result.truncated).toBe(Boolean(cursor))
  } while (cursor)
  expect(all).toEqual(Array.from({ length: 5 }, (_, i) => path.join(folder, `hit-${i}.txt`)))
  const first = (await h.files.execute(h.context, 'file.list', { path: folder, query: 'hit', limit: 2 }, 'again')).data as any
  await expect(h.files.execute(h.context, 'file.list', { path: folder, query: 'different', cursor: first.nextCursor }, 'wrong-query')).rejects.toThrow('本次查询')
})

it('reads a text companion in a page batch without changing pagination or version checks', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', '使用说明.txt')
  await writeFile(filename, '两张八元，三张十一元。')
  const read = async (id: string, input: object) => (await h.files.execute(h.context, 'file.read',
    { path: filename, ...input }, id)).data as { text: string; nextCursor: string }
  const first = await read('first', { view: 'author', limit: 4 })
  expect(first.text).toBe('两张八元')
  expect(first).not.toHaveProperty('view')
  const next = await read('next', { cursor: first.nextCursor, view: 'raw', limit: 2 })
  expect(next.text).toBe('，三')
  await writeFile(filename, '营业时间有变。')
  await expect(read('stale', { cursor: next.nextCursor, view: 'author' })).rejects.toThrow('版本已改变')
})

it('M27 file read, versioned replace and unique patch preserve UTF-8 BOM, emoji and CRLF', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'source.py')
  const original = '\ufefflabel = "😀"\r\nvalue = 1\r\n'
  await writeFile(filename, original)
  const first = (await h.files.execute(h.context, 'file.read', { path: filename, limit: 11 }, 'read-1')).data as any
  expect(first).toMatchObject({ path: filename, version: expect.stringMatching(/^sha256:/), dirty: false, truncated: true })
  const second = (await h.files.execute(h.context, 'file.read', { path: filename, cursor: first.nextCursor, limit: 20 }, 'read-2')).data as any
  expect(first.text + second.text).toBe(original)
  const patch = (await h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: first.version,
    oldText: 'value = 1', newText: 'value = 2' }, 'patch-1')).data as any
  expect(patch).toMatchObject({ status: 'written', saved: true, beforeVersion: first.version, afterVersion: expect.stringMatching(/^sha256:/) })
  expect(await readFile(filename)).toEqual(Buffer.from(original.replace('value = 1', 'value = 2'), 'utf8'))
  await expect(h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: first.version,
    oldText: 'value = 2', newText: 'value = 3' }, 'stale')).rejects.toThrow('版本已改变')
  await writeFile(filename, 'same\nsame\n')
  const repeated = (await h.files.execute(h.context, 'file.read', { path: filename }, 'repeat-read')).data as any
  await expect(h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: repeated.version,
    oldText: 'same', newText: 'other' }, 'ambiguous')).rejects.toThrow('匹配多处')
  const ranged = (await h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: repeated.version,
    oldText: 'same', newText: 'other', range: { from: 5, to: 9 } }, 'ranged')).data as any
  expect(ranged.status).toBe('written')
  expect(await readFile(filename, 'utf8')).toBe('same\nother\n')
  const created = (await h.files.execute(h.context, 'file.write', { mode: 'create', path: 'lesson/new.json', content: '{"ok":true}\n' }, 'write-create')).data as any
  expect(created.operation.status).toBe('success')
  expect(await readFile(path.join(h.workspace, 'lesson', 'new.json'), 'utf8')).toBe('{"ok":true}\n')
  await expect(h.files.execute(h.context, 'file.write', { mode: 'create', path: 'lesson/new.json', content: 'overwrite' }, 'duplicate'))
    .resolves.toMatchObject({ data: { operation: { status: 'failed' } } })
})

it('rebases a complete author-view disk read without overwriting a later hand edit', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'signup.html')
  const address = process.platform === 'win32' ? path.join(h.workspace, 'LESSON', 'Signup.HTML') : filename
  const source = '<h1>周五</h1><p>原署名</p>'
  await writeFile(filename, source)
  const result = await h.files.execute({ ...h.context, preferHtmlAuthorSource: true }, 'file.read', { path: address }, 'read-author')
  expect(result.data).toMatchObject({ view: 'author', text: source, truncated: false })
  const { version } = result.data as { version: string }
  const context = { ...h.context, sourceBasis: () => ({ diskVersion: version }) }
  const hand = source.replace('原署名', '手改署名')
  await writeFile(filename, hand)
  const patch = (oldText: string, newText: string) =>
    h.files.execute(context, 'file.patch', { path: filename, oldText, newText }, 'update-' + oldText)
  await expect(patch('原署名', '新署名')).rejects.toThrow()
  expect(await readFile(filename, 'utf8')).toBe(hand)
  expect((await patch('周五', '周六')).data).toMatchObject({ status: 'written', saved: true })
  expect(await readFile(filename, 'utf8')).toBe('<h1>周六</h1><p>手改署名</p>')
})

it('plans file.patch edits on one disk version and leaves no partial output after a late mismatch or overlap', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'edits.js')
  const source = '\ufeffa😀\r\nb\r\nkeep\r\nkeep'
  await writeFile(filename, source)
  const { version } = (await h.files.execute(h.context, 'file.read', { path: filename }, 'start')).data as { version: string }
  const patch = (edits: object[]) => h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: version, edits }, randomUUID())
  const first = { oldText: 'a😀\nb', newText: 'longer\nkeep' }
  await expect(patch([first, { oldText: 'longer', newText: 'bad' }])).rejects.toThrow('第 2 处')
  await expect(patch([first, { oldText: '😀', newText: 'bad' }])).rejects.toThrow('重叠')
  await expect(patch([first, { oldText: 'keep', newText: 'bad' }])).rejects.toThrow('匹配多处')
  expect(await readFile(filename, 'utf8')).toBe(source)
  const from = source.lastIndexOf('keep')
  const result = await patch([first, { oldText: 'keep', newText: 'end', range: { from, to: from + 4 } }])
  expect(result.data).toMatchObject({ status: 'written', saved: true, beforeVersion: version })
  await expect(patch([{ oldText: 'end', newText: 'oops' }])).rejects.toThrow('版本已改变')
  expect(await readFile(filename, 'utf8')).toBe('\ufefflonger\r\nkeep\r\nkeep\r\nend')
})

it('checks each file.patch range before committing disjoint selections in a single undoable operation', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'parts.md'), source = '红-中-蓝'
  await writeFile(filename, source)
  const { documentId, epoch } = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId, writable: [
    { kind: 'markdown-range', from: 0, to: 1 }, { kind: 'markdown-range', from: 4, to: 5 },
  ] }] })
  const patch = (oldText: string) => h.files.execute(h.context, 'file.patch', { path: filename, edits: [
    { oldText: '红', newText: '蓝灯' }, { oldText, newText: '红' },
  ] }, randomUUID())
  await expect(patch('中')).rejects.toThrow('可写范围')
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: 0, undoDepth: 0, model: { source } })
  expect((await patch('蓝')).data).toMatchObject({ status: 'applied', saved: false, dirty: true })
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: 1, undoDepth: 1, model: { source: '蓝灯-中-红' } })
  await h.host.internalAPI.dispatch({ documentId, epoch, baseRevision: 1, operationId: 'undo-both', actor: 'human', mutation: { type: 'undo' } })
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ undoDepth: 0, model: { source } })
  expect(await readFile(filename, 'utf8')).toBe(source)
})

it.each(['txt', 'md', 'draft'])('keeps a deletion preceding an adjacent replacement in one transaction (%s)', async kind => {
  const h = await fixture(), { runId } = h.context, filename = path.join(h.workspace, 'adjacent.' + kind)
  if (kind !== 'draft') await writeFile(filename, 'ABC')
  const { documentId, revision, undoDepth } = kind === 'draft'
    ? await h.host.internalAPI.create({ kind: 'text', source: 'ABC', resources: { assets: {}, components: {} } }, '未命名.html')
    : await h.host.open(filename)
  await h.host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const edits = [{ oldText: 'A', newText: '' }, { oldText: 'B', newText: 'Z' }]
  if (kind === 'draft') {
    const target = await h.host.tools.issueTarget(runId, documentId, { kind: 'document' })
    expect(await h.host.tools.executeOrdinary(runId, 'adjacent', { name: 'file.patch', input: { target, edits } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  } else {
    expect((await h.files.execute(h.context, 'file.patch', { path: filename, edits }, 'adjacent')).data)
      .toMatchObject({ status: 'applied', saved: false })
  }
  expect(await h.host.internalAPI.read(documentId)).toMatchObject({ revision: revision + 1, undoDepth: undoDepth + 1, model: { source: 'ZC' } })
})

it('requires an actual source handle and copies its unsaved HTML hand edits and files without an engine snapshot', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'guide.html')
  const original = '<!doctype html><html><body><h1 id="title">旧站</h1></body></html>'
  const script = 'document.title = "新站"'
  const source = original.replace('</body>', '<script src="guide.js"></script></body>')
  await writeFile(filename, original)
  await writeFile(path.join(h.workspace, 'lesson', 'guide.js'), script)
  const { documentId, epoch, revision } = await h.host.open(filename)
  const edited = legacyHtml(source, {
    title: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: '旧站',
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }] },
      overrides: { geometry: { translateX: 11 } } },
  })
  await h.host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'drag', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
  const runId = h.context.runId
  await h.host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [] }] })
  const file = path.join(h.workspace, 'copy', 'page.html'), content = source.replace('旧站', '新站')
  const copy = (from: string) => h.files.execute(h.context, 'file.write', { path: file, kind: 'html', mode: 'create', content, from }, randomUUID())
  await expect(copy('unknown-handle')).rejects.toThrow('目标句柄')
  await expect(stat(path.dirname(file))).rejects.toMatchObject({ code: 'ENOENT' })
  const target = await h.host.tools.issueTarget(runId, documentId, { kind: 'document' }, { readOnly: true })
  expect((await copy(target)).data).toMatchObject({ saved: true })
  expect((await h.files.execute(h.context, 'file.read', { path: file, view: 'author' }, randomUUID())).data)
    .toMatchObject({ text: content.replace('<h1 id="title">', '<h1 id="title" style="translate: 11px 0px;">') })
  expect(await readFile(path.join(h.workspace, 'copy', 'guide.js'), 'utf8')).toBe(script)
  expect(await readFile(filename, 'utf8')).toBe(original)
  expect(h.host.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: edited } })
})

it.each(['disk', 'open'])('maps later file.patch edits past legacy records and preserves native hand edits (%s)', async mode => {
  const h = await fixture(), filename = path.join(h.workspace, 'guide.html')
  const source = '<!doctype html><html><body><h1 id="title">旧站</h1><p>署名</p></body></html>'
  const disk = legacyHtml(source, {
    title: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: '旧站',
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }] },
      overrides: { geometry: { translateX: 11 } } },
  })
  await writeFile(filename, disk)
  const opened = mode === 'open' ? await h.host.open(filename) : undefined
  if (opened) {
    await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: opened.documentId, writable: [{ kind: 'document' }] }] })
    await h.host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'signature', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: disk.replace('署名', '张老师') } } })
    h.context.sourceBasis = () => opened.revision
  }
  const first = { oldText: '旧站', newText: '新站直播' }
  if (opened) await expect(h.files.execute(h.context, 'file.patch', { path: filename, edits: [first,
    { oldText: '署名', newText: '覆盖' }] }, randomUUID())).rejects.toThrow('第 2 处')
  const result = await h.files.execute(h.context, 'file.patch', { path: filename, edits: [first,
    { oldText: '</body>', newText: '<footer>补充</footer></body>' }] }, randomUUID())
  expect(result.data).toMatchObject({ saved: !opened, dirty: !!opened })
  const expected = source.replace('旧站', '新站直播').replace('署名', opened ? '张老师' : '署名').replace('</body>', '<footer>补充</footer></body>')
  expect((await h.files.execute(h.context, 'file.read', { path: filename, view: 'author' }, randomUUID())).data)
    .toMatchObject({ text: expected.replace('<h1 id="title">', '<h1 id="title" style="translate: 11px 0px;">') })
  if (opened) {
    expect(await h.host.internalAPI.read(opened.documentId)).toMatchObject({ revision: 2, undoDepth: 2 })
    expect(await readFile(filename, 'utf8')).toBe(disk)
  }
})

it('saves two HTML owners with the acknowledged current version of their shared unopened module', async () => {
  const h = await fixture(), module = path.join(h.workspace, 'lesson', 'shared.js')
  const html = '<script type="module" src="./shared.js"></script>'
  await writeFile(module, 'export const value = 1;')
  const owners = []
  for (const name of ['first.html', 'second.html']) {
    const filename = path.join(h.workspace, 'lesson', name)
    await writeFile(filename, html)
    owners.push(await h.host.open(filename))
  }
  expect((await h.files.execute(h.context, 'file.patch', { path: module, oldText: 'value = 1', newText: 'value = 2' }, 'shared-module-edit')).data)
    .toMatchObject({ saved: true, dirty: false })
  for (const owner of owners) {
    expect(await h.host.saveToPath(owner.documentId)).toMatchObject({ dirty: false })
    expect(await readFile(owner.binding.kind === 'file' ? owner.binding.path : '', 'utf8')).toBe(html)
  }
  expect(await readFile(module, 'utf8')).toBe('export const value = 2;')
  const cold = new DocumentHostService(path.join(h.root, 'shared-cold'))
  const reopened = await cold.open(path.join(h.workspace, 'lesson', 'second.html'))
  expect(Buffer.from(reopened.model.resources.assets['shared.js']!).toString('utf8')).toBe('export const value = 2;')
})

it('keeps unknown external module edits protected after an acknowledged source patch', async () => {
  const h = await fixture(), module = path.join(h.workspace, 'lesson', 'shared.js'), filename = path.join(h.workspace, 'lesson', 'owner.html')
  const html = '<script type="module" src="./shared.js"></script>'
  await writeFile(module, 'export const value = 1;'); await writeFile(filename, html)
  const owner = await h.host.open(filename)
  await h.files.execute(h.context, 'file.patch', { path: module, oldText: 'value = 1', newText: 'value = 2' }, 'known-before-external')
  await writeFile(module, 'export const value = 3;')
  await expect(h.host.saveToPath(owner.documentId)).rejects.toThrow('shared.js')
  expect(await readFile(module, 'utf8')).toBe('export const value = 3;')
  expect(await readFile(filename, 'utf8')).toBe(html)
})

it('keeps a disk version valid on open only while both sources match, using the live transaction', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'open.html')
  const content = '<style>.tip{opacity:.5}</style><p>内容</p>'
  const created = (await h.files.execute(h.context, 'file.write', { mode: 'create', path: filename, content }, 'create-html')).data as any
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  const patch = { path: filename, expectedVersion: created.afterVersion, oldText: '.5', newText: '.8' }
  await writeFile(filename, content + '外改')
  await expect(h.files.execute(h.context, 'file.patch', patch, 'disk-changed')).rejects.toThrow('版本已改变')
  await writeFile(filename, content)
  const applied = (await h.files.execute(h.context, 'file.patch', patch, 'open-patch')).data as any
  expect(applied).toMatchObject({ status: 'applied', saved: false, dirty: true,
    beforeVersion: expect.stringMatching(/^document:/), afterVersion: expect.stringMatching(/^document:/) })
  await expect(h.files.execute(h.context, 'file.write', { path: filename, mode: 'replace',
    expectedVersion: created.afterVersion, content: '过时覆盖' }, 'dirty-replace')).rejects.toThrow('版本已改变')
  expect(await h.host.internalAPI.read(snapshot.documentId)).toMatchObject({ model: { source: content.replace('.5', '.8') }, undoDepth: 1 })
  expect(await readFile(filename, 'utf8')).toBe(content)
})

it('validates the live write scope when a closed file read precedes opening', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const { version } = (await h.files.execute(h.context, 'file.read', { path: filename }, 'read-before-open')).data as any
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'markdown-range', from: 0, to: 1 }] }] })
  const input = { path: filename, expectedVersion: version, oldText: '文', newText: '字' }
  await expect(h.files.execute(h.context, 'file.patch', input, 'outside-selection')).rejects.toThrow()
  expect((await h.files.execute(h.context, 'file.patch', { ...input, oldText: '正', newText: '本' }, 'inside-selection')).data)
    .toMatchObject({ status: 'applied', saved: false })
  expect(await h.host.internalAPI.read(snapshot.documentId)).toMatchObject({ model: { source: '本文' }, undoDepth: 1 })
})

it('reads current material by path and keeps paging the version already delivered after a second hand edit', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const { host } = h, opened = await host.open(filename)
  host.tools.configureHostServices(attachmentHostToolServices(new AttachmentService({ directory: path.join(h.root, 'materials') }), host))
  const context = { ...h.context, permission: 'read-only' as const }
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [],
    fileAccess: { permission: context.permission, workspaceRoot: h.workspace } })
  const edit = async (source: string) => {
    const snapshot = await host.internalAPI.read(opened.documentId)
    expect(await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: snapshot.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
      .toMatchObject({ status: 'applied' })
  }
  const material = (input: object) => host.tools.executeOrdinary(context.runId, randomUUID(),
    { name: 'file.read', input: { source: 'material', ...input } })
  await edit('第一版手改')
  expect((await h.files.execute(context, 'file.read', { path: filename }, 'read')).data).toMatchObject({ text: '第一版手改', dirty: true })
  const first = await material({ path: filename, maxChars: 3 })
  expect(first).toMatchObject({ kind: 'read', data: { sections: [{ text: '第一版' }], truncated: true } })
  if (first.kind !== 'read') throw new Error('Missing material')
  const { sourceId, nextCursor } = first.data as { sourceId: string; nextCursor: string }
  await edit('第二版续改')
  expect(await material({ sourceId, cursor: nextCursor })).toMatchObject({ kind: 'read', data: { sections: [{ text: '手改' }] } })
  expect(await material({ path: filename })).toMatchObject({ kind: 'read', data: { sections: [{ text: '第二版续改' }] } })
  expect(await host.internalAPI.read(opened.documentId)).toMatchObject({ dirty: true, undoDepth: 2 })
  expect(new TextDecoder().decode((await h.files.readAuthorizedFile(context, filename)).bytes)).toBe('正文')
  const external = path.join(h.outside, 'external.md')
  await host.open(external)
  expect(await material({ path: external })).toMatchObject({ kind: 'error', code: 'file-not-authorized' })
})

it('reports the actual draft state when an opened source operation leaves the saved text unchanged', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  try {
    const result = await h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename, content: '正文' }, 'same-text')
    expect(await h.host.internalAPI.read(snapshot.documentId)).toMatchObject({ dirty: false, undoDepth: 0 })
    expect(result.data).toMatchObject({ status: 'unchanged', dirty: false })
    const replace = (content: string, id: string) =>
      h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename, content }, id)
    expect((await replace('新稿', 'change')).data).toMatchObject({ status: 'applied', dirty: true })
    expect((await replace('新稿', 'repeat')).data).toMatchObject({ status: 'unchanged', dirty: true })
    const reverted = await replace('正文', 'restore')
    const current = await h.host.internalAPI.read(snapshot.documentId)
    expect(reverted.data).toMatchObject({ status: 'applied', dirty: current.dirty })
    expect(await readFile(filename, 'utf8')).toBe('正文')
  } finally { await h.host.tools.stop(h.context.runId) }
})

it('M27 an opened dirty file stays under DocumentSession and selected targets do not widen', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  expect(await h.host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'human-first', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '未保存正文' } } }))
    .toMatchObject({ status: 'applied' })
  const read = (await h.files.execute(h.context, 'file.read', { path: filename }, 'dirty-read')).data as any
  expect(read).toMatchObject({ text: '未保存正文', dirty: true, version: expect.stringMatching(/^document:/) })
  const patched = (await h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: read.version,
    oldText: '正文', newText: '内容' }, 'dirty-patch')).data as any
  expect(patched).toMatchObject({ status: 'applied', saved: false, dirty: true })
  expect((await h.host.internalAPI.read(snapshot.documentId))).toMatchObject({ model: { source: '未保存内容' }, dirty: true, undoDepth: 2 })
  expect(await readFile(filename, 'utf8')).toBe('正文')
  const next = await h.host.internalAPI.read(snapshot.documentId)
  expect(await h.host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: next.epoch, baseRevision: next.revision,
    operationId: 'undo-patch', actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect((await h.host.internalAPI.read(snapshot.documentId)).model).toMatchObject({ source: '未保存正文' })
  const narrow = await fixture(), narrowPath = path.join(narrow.workspace, 'lesson', 'existing.md')
  const narrowSnapshot = await narrow.host.open(narrowPath)
  await narrow.host.tools.beginRun({ runId: narrow.context.runId, actor: 'agent', documents: [{ documentId: narrowSnapshot.documentId,
    writable: [{ kind: 'markdown-range', from: 0, to: 1 }] }] })
  const narrowRead = (await narrow.files.execute(narrow.context, 'file.read', { path: narrowPath }, 'narrow-read')).data as any
  await expect(narrow.files.execute(narrow.context, 'file.write', { mode: 'replace', path: narrowPath,
    expectedVersion: narrowRead.version, content: '越权整篇' }, 'narrow-write')).rejects.toThrow()
  expect((await narrow.host.internalAPI.read(narrowSnapshot.documentId)).model).toMatchObject({ source: '正文' })
})

it('starts file.read at a UTF-16 offset without splitting characters or bypassing cursor and path checks', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'offset.txt')
  const text = '首😀行🌊末'
  await writeFile(filename, text)
  const read = async (input: object) =>
    (await h.files.execute(h.context, 'file.read', { path: filename, ...input }, randomUUID())).data as any
  const page = await read({ offset: 1, limit: 1 })
  expect(page).toMatchObject({ text: '😀', offset: 1, total: text.length, truncated: true })
  expect(await read({ cursor: page.nextCursor, limit: 2 })).toMatchObject({ text: '行', offset: 3, version: page.version })
  await expect(read({ offset: 0, cursor: page.nextCursor })).rejects.toThrow('不能同时')
  await expect(read({ path: path.join(h.outside, 'external.md'), offset: 1 })).rejects.toThrow()
  await writeFile(filename, text + '改')
  await expect(read({ cursor: page.nextCursor })).rejects.toThrow('版本')
  for (const opened of [false, true]) {
    if (opened) await h.host.open(filename)
    await expect(read({ offset: 2 })).rejects.toThrow('切断')
    await expect(read({ offset: text.length + 2 })).rejects.toThrow('范围')
    expect(await read({ offset: 4 })).toMatchObject({ text: '🌊末改', offset: 4, truncated: false })
    expect(await read({ offset: text.length + 1 })).toMatchObject({ text: '', truncated: false })
  }
})

it('reads one drained snapshot after queued commits with matching paged text and version without Gateway observation', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  let entered!: () => void, release!: () => void, beganRead!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const acquired = new Promise<void>(resolve => { entered = resolve })
  const reading = new Promise<void>(resolve => { beganRead = resolve })
  const lease = session.withFileLease(async () => { entered(); await held })
  await acquired
  const committed = session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'queued-source-edit', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '当前😀正文' } } })
  const drain = session.drain.bind(session)
  const draining = vi.spyOn(session, 'drain').mockImplementation(() => { beganRead(); return drain() })
  const gateway = vi.spyOn(h.host.tools, 'execute').mockImplementation(async () => { throw new Error('file.read must not execute Gateway observation') })
  const attach = vi.spyOn(h.host.tools, 'attachRunDocument').mockImplementation(async () => { throw new Error('file.read must not attach a run document') })
  try {
    const pending = h.files.execute(h.context, 'file.read', { path: filename, limit: 3 }, 'queued-file-read')
    expect(await Promise.race([reading.then(() => 'draining'), pending.then(() => 'returned')])).toBe('draining')
    expect(session.read().model).toMatchObject({ source: '正文' })
    release()
    expect(await committed).toMatchObject({ status: 'applied' })
    const first = (await pending).data as any
    const second = (await h.files.execute(h.context, 'file.read', { path: filename, limit: 20, cursor: first.nextCursor }, 'queued-file-next')).data as any
    const version = `document:${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision + 1}`
    expect(first).toMatchObject({ text: '当前', offset: 0, total: '当前😀正文'.length, version, dirty: true, truncated: true })
    expect(second).toMatchObject({ text: '😀正文', offset: 2, version, dirty: true, truncated: false })
    expect(first.text + second.text).toBe('当前😀正文')
    expect(gateway).not.toHaveBeenCalled()
    expect(attach).not.toHaveBeenCalled()
    expect(await readFile(filename, 'utf8')).toBe('正文')
  } finally {
    release(); await lease; await committed
    draining.mockRestore(); gateway.mockRestore(); attach.mockRestore()
  }
})

it.each(['html', 'js', 'json'])('captures and patches the settled current %s source while its disk stays unchanged', async extension => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', `current.${extension}`)
  await writeFile(filename, 'disk source')
  expect(await h.host.readOpenedSource(filename)).toBeUndefined()
  expect((await h.files.execute(h.context, 'file.read', { path: filename }, 'closed-read')).data).toMatchObject({ text: 'disk source', dirty: false })
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  let entered!: () => void, release!: () => void
  const acquired = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const lease = session.withFileLease(async () => { entered(); await held })
  await acquired
  const queued = session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'queued-current-source', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'current source' } } })
  const captured = h.host.readOpenedSource(filename)
  const patched = h.files.execute(h.context, 'file.patch', { path: filename, oldText: 'current', newText: 'edited' }, 'patch-current-source')
  try {
    release()
    expect(await queued).toMatchObject({ status: 'applied' })
    expect(await captured).toMatchObject({ documentId: snapshot.documentId, dirty: true, model: { source: 'current source' } })
    expect((await patched).data).toMatchObject({ status: 'applied', dirty: true, saved: false })
    expect(await h.host.readOpenedSource(filename)).toMatchObject({ undoDepth: 2, model: { source: 'edited source' } })
    expect(await readFile(filename, 'utf8')).toBe('disk source')
  } finally { release(); await lease; await queued }
})

it('prepares the original renderer source input before capture and never returns an old source after preparation fails', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'unconfirmed.js')
  await writeFile(filename, 'export const value = "disk";')
  const { host, documents } = createMarkdownTestHost(path.join(h.root, 'source-input-host'))
  const files = createLessonDocumentFiles({ recoveryDirectory: path.join(h.root, 'source-input-files'), validateTarget: async () => {}, documents })
  const view = new DocumentFileSession({ kind: 'file', path: filename }, { ...files, documents })
  await view.open()
  const controller = new SelectionContextController(id => documents.read(id)), documentId = view.documentId!
  const stop = controller.register(documentId, async () => {
    if (!await view.drain() || !view.committedDocument) throw new Error('输入尚未确认')
    return view.committedDocument
  })
  let preparing!: () => void
  const entered = new Promise<void>(resolve => { preparing = resolve })
  host.setDocumentInputPreparer(async id => { expect(id).toBe(documentId); preparing(); await controller.prepare(id) })
  try {
    view.setComposing(true); view.edit('export const value = "current";')
    expect(host.registry.get(documentId).read().model).toMatchObject({ source: 'export const value = "disk";' })
    const capture = host.readOpenedSource(filename)
    expect(await Promise.race([entered.then(() => 'preparing'), capture.then(() => 'captured')])).toBe('preparing')
    view.setComposing(false)
    expect(await capture).toMatchObject({ documentId, dirty: true, model: { source: 'export const value = "current";' } })
    const destination = path.join(h.workspace, 'current-copy'); await mkdir(destination)
    let copyPreparing!: () => void
    const copyEntered = new Promise<void>(resolve => { copyPreparing = resolve })
    host.setDocumentInputPreparer(async id => { expect(id).toBe(documentId); copyPreparing(); await controller.prepare(id) })
    view.setComposing(true); view.edit('export const value = "copied current";')
    const copy = host.agentFiles.execute(h.context, 'file.copy', { sources: [filename], destination, sourceVersion: 'current' }, 'copy-current-input')
    expect(await Promise.race([copyEntered.then(() => 'preparing'), copy.then(() => 'copied')])).toBe('preparing')
    view.setComposing(false)
    expect((await copy).data).toMatchObject({ operation: { status: 'success' } })
    expect(await readFile(path.join(destination, path.basename(filename)), 'utf8')).toBe('export const value = "copied current";')
    view.setComposing(true); view.edit('export const value = "retained input";')
    host.setDocumentInputPreparer(async () => { throw new Error('当前输入未完成') })
    await expect(host.readOpenedSource(filename)).rejects.toThrow('当前输入未完成')
    await expect(host.agentFiles.execute(h.context, 'file.read', { path: filename }, 'unconfirmed-read')).rejects.toThrow('当前输入未完成')
    expect(view.getSnapshot()).toMatchObject({ source: 'export const value = "retained input";', composing: true, dirty: true })
    expect(host.registry.get(documentId).read().model).toMatchObject({ source: 'export const value = "copied current";' })
    expect(await readFile(filename, 'utf8')).toBe('export const value = "disk";')
  } finally { stop(); view.dispose() }
})

it('rejects an opened file.read stopped after draining and before returning the snapshot', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  const drain = session.drain.bind(session)
  let stopped = false
  const draining = vi.spyOn(session, 'drain').mockImplementationOnce(async () => { const current = await drain(); stopped = true; return current })
  const assertActive = vi.fn(() => { if (stopped) throw new Error('任务已停止') })
  try {
    await expect(h.files.execute({ ...h.context, assertActive }, 'file.read', { path: filename }, 'stopped-file-read')).rejects.toThrow('任务已停止')
    expect(assertActive).toHaveBeenCalledOnce()
    expect(session.read()).toMatchObject({ model: { source: '正文' }, revision: snapshot.revision, undoDepth: 0 })
  } finally { draining.mockRestore() }
})

it('M27 grep resumes inside a file and across folders, with explicit exclusions', async () => {
  const h = await fixture(), folder = path.join(h.workspace, 'sources')
  await mkdir(folder); await mkdir(path.join(folder, 'node_modules'))
  for (let i = 0; i < 12; i++) await writeFile(path.join(folder, `part-${String(i).padStart(2, '0')}.txt`), `中文 needle ${i}\n`)
  await writeFile(path.join(folder, 'node_modules', 'ignored.txt'), 'needle')
  const matches: string[] = []; let cursor: string | undefined; let excluded = 0
  do {
    const page = (await h.files.execute(h.context, 'file.grep', { path: folder, query: 'needle', limit: 5,
      ...(cursor ? { cursor } : {}) }, `grep-${matches.length}`)).data as any
    matches.push(...page.matches.map((match: any) => match.path))
    excluded = page.excludedCount
    cursor = page.nextCursor
  } while (cursor)
  expect(matches).toHaveLength(12)
  expect(new Set(matches).size).toBe(12)
  expect(excluded).toBeGreaterThan(0)
  const exact = (await h.files.execute(h.context, 'file.grep', { path: folder, query: 'needle', limit: 12 }, 'grep-folder-end')).data as any
  expect(exact).toMatchObject({ scannedFiles: 12, truncated: false })
  expect(exact.nextCursor).toBeUndefined()
  const first = (await h.files.execute(h.context, 'file.grep', { path: folder, query: 'needle', limit: 1 }, 'grep-stale-first')).data as any
  await writeFile(path.join(folder, 'new.txt'), 'needle')
  await expect(h.files.execute(h.context, 'file.grep', { path: folder, query: 'needle', limit: 1,
    cursor: first.nextCursor }, 'grep-stale-second')).rejects.toThrow('目录内容已改变')
})

it('searches the same open HTML revision as file.read, distinguishes hand edits and patches a later occurrence', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'coast.html')
  const source = '<!doctype html><html><body>\n<a id="label">Rural Harbour</a>\n'
    + '<script>document.querySelector("a").addEventListener("click",()=>alert(3))</script>\n</body></html>'
  const disk = source.replace('</body>', legacyHtml('', {
    label: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'Rural Harbour',
      path: [{ tag: 'body', index: 0 }, { tag: 'a', index: 0, attributes: { id: 'label' } }] },
    overrides: { text: 'Green Quay', style: { color: 'red' }, geometry: { translateX: 11 } } },
  }) + '</body>')
  await writeFile(filename, disk)
  const { documentId, epoch } = await h.host.open(filename)
  const context = { ...h.context, preferHtmlAuthorSource: 'opened' as const }
  await h.host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  const grep = async (query: string, input: object = {}) =>
    (await h.files.execute(context, 'file.grep', { path: filename, query, ...input }, randomUUID())).data as any
  const read = async () => (await h.files.execute(context, 'file.read', { path: filename }, randomUUID())).data as any
  const opened = await read()
  expect(opened.text).toBe(source)
  expect((await grep('addEventListener')).matches).toMatchObject([{ view: 'author', offset: source.indexOf('addEventListener'), version: opened.version }])
  const only = await grep('Rural Harbour', { limit: 1 })
  expect(only.matches).toHaveLength(1)
  expect(only).toMatchObject({ scannedFiles: 1, truncated: false })
  expect(only.nextCursor).toBeUndefined()
  expect(await grep('Green Quay')).toMatchObject({ matches: [], handEdits: [{ key: 'label', text: 'Green Quay' }] })
  const raw = await grep('Rural Harbour', { view: 'raw', limit: 1 })
  expect((await grep('Rural Harbour', { cursor: raw.nextCursor })).matches).toMatchObject([{ view: 'raw', offset: disk.lastIndexOf('Rural Harbour') }])
  const live = disk.replace('</body>', '<footer>Rural Harbour</footer></body>')
  expect(await h.host.internalAPI.dispatch({ documentId, epoch, baseRevision: 0, actor: 'human', operationId: 'footer',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: live } } })).toMatchObject({ status: 'applied' })
  const current = await read()
  const first = await grep('Rural Harbour', { limit: 1 })
  await expect(grep('Rural Harbour', { cursor: first.nextCursor, view: 'raw' })).rejects.toThrow('游标')
  const tail = await grep('Rural Harbour', { limit: 1, cursor: first.nextCursor })
  expect(tail).toMatchObject({ scannedFiles: 1, truncated: false })
  const [last] = tail.matches
  expect(last).toMatchObject({ offset: current.text.lastIndexOf('Rural Harbour'), version: current.version,
    range: { from: live.lastIndexOf('Rural Harbour'), to: live.lastIndexOf('Rural Harbour') + 'Rural Harbour'.length } })
  expect(last.range.from).toBeGreaterThan(last.offset)
  const readAt = async (input: object) =>
    (await h.files.execute(context, 'file.read', { path: filename, ...input }, randomUUID())).data as any
  const hit = await readAt({ offset: last.offset, view: last.view, limit: 5 })
  expect(hit).toMatchObject({ view: 'author', offset: last.offset, text: 'Rural', dirty: true, version: last.version,
    authoring: current.authoring, truncated: true })
  expect(await readAt({ cursor: hit.nextCursor, limit: 8 })).toMatchObject({ text: ' Harbour', view: 'author' })
  expect(await readAt({ offset: last.range.from, view: 'raw', limit: 5 })).toMatchObject({ view: 'raw', text: 'Rural', version: last.version })
  await expect(readAt({ cursor: hit.nextCursor, view: 'raw' })).rejects.toThrow('分页')
  const change = await h.files.execute(context, 'file.patch', { path: filename, expectedVersion: last.version,
    oldText: 'Rural Harbour', newText: 'Market Pier', range: last.range }, 'targeted')
  expect(change.data).toMatchObject({ status: 'applied', saved: false })
  await expect(readAt({ cursor: hit.nextCursor })).rejects.toThrow('版本')
  await expect(grep('Rural Harbour', { cursor: first.nextCursor })).rejects.toThrow('版本')
  const materialized = (await read()).text
  expect(materialized).toContain('<footer>Market Pier</footer></body>')
  expect(materialized).toContain('>Green Quay</a>')
  expect(materialized).toMatch(/translate:\s*11px 0px/)
  expect(materialized).toContain('color: red')
  expect(materialized).not.toContain('cw-html-authoring-')
  const snapshot = await h.host.internalAPI.read(documentId)
  expect(snapshot.undoDepth).toBe(2)
  expect(await h.host.internalAPI.dispatch({ documentId, epoch, baseRevision: snapshot.revision, actor: 'human',
    operationId: 'undo', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(await read()).toMatchObject({ dirty: true, text: current.text, authoring: current.authoring })
  expect(await readFile(filename, 'utf8')).toBe(disk)
})

it('pages from the final source match into matching hand edits without an empty last page', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'captions.html')
  const labels = ['oak', 'spruce', 'birch']
  const source = '<html><body>' + labels.map(text => '<p>' + text + '</p>').join('') + '</body></html>'
  await writeFile(filename, legacyHtml(source, Object.fromEntries(labels.map((baseline, index) => [baseline, {
    kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline, path: [{ tag: 'body', index: 0 }, { tag: 'p', index }] },
    overrides: { text: ['oak grove', 'oak tree', 'cedar'][index] },
  }]))))
  const grep = async (cursor?: string) => (await h.files.execute(h.context, 'file.grep',
    { path: filename, query: 'oak', view: 'author', limit: 1, cursor }, randomUUID())).data as any
  const first = await grep()
  expect(first).toMatchObject({ truncated: true, matches: [{ offset: source.indexOf('oak') }] })
  const second = await grep(first.nextCursor)
  expect(second).toMatchObject({ truncated: true, matches: [], handEdits: [{ key: 'oak' }] })
  const last = await grep(second.nextCursor)
  expect(last).toMatchObject({ truncated: false, matches: [], handEdits: [{ key: 'spruce' }], scannedFiles: 1 })
  expect(last.nextCursor).toBeUndefined()
})

it('M27 grep cursor keeps exact line positions inside one long file', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'many.txt')
  await writeFile(filename, Array.from({ length: 12 }, (_, i) => `行${i} needle`).join('\r\n'))
  const hits: Array<{ line: number; column: number }> = []; let cursor: string | undefined
  do {
    const page = (await h.files.execute(h.context, 'file.grep', { path: filename, query: 'needle', limit: 5,
      ...(cursor ? { cursor } : {}) }, `grep-file-${hits.length}`)).data as any
    hits.push(...page.matches.map(({ line, column }: { line: number; column: number }) => ({ line, column })))
    cursor = page.nextCursor
  } while (cursor)
  expect(hits).toEqual(Array.from({ length: 12 }, (_, i) => ({ line: i + 1, column: i < 10 ? 4 : 5 })))
})

it('M27 file organization reports per-item partials and external read grants stay read-only', async () => {
  const h = await fixture(), readGrant = { ...h.context, readOnlyRoots: [h.outside] }
  expect((await h.files.execute(readGrant, 'file.read', { path: path.join(h.outside, 'external.md') }, 'outside-read')).data)
    .toMatchObject({ text: '外部' })
  expect((await h.files.execute(readGrant, 'file.open', { path: path.join(h.outside, 'external.md') }, 'outside-open')).opened)
    .toMatchObject({ writable: false })
  const externalVersion = (await h.files.execute(readGrant, 'file.read', { path: path.join(h.outside, 'external.md') }, 'outside-version')).data as any
  await expect(h.files.execute(readGrant, 'file.write', { mode: 'replace', path: path.join(h.outside, 'external.md'),
    expectedVersion: externalVersion.version, content: '越权' }, 'outside-write')).rejects.toThrow('只读原件')
  expect(await readFile(path.join(h.outside, 'external.md'), 'utf8')).toBe('外部')
  expect((await h.files.execute(h.context, 'file.mkdir', { path: 'lesson', name: 'sub' }, 'mkdir')).data)
    .toMatchObject({ operation: { status: 'success' } })
  await writeFile(path.join(h.workspace, 'lesson', 'a.txt'), 'a')
  await writeFile(path.join(h.workspace, 'lesson', 'b.txt'), 'b')
  await writeFile(path.join(h.workspace, 'lesson', 'sub', 'b.txt'), 'collision')
  const copy = (await h.files.execute(h.context, 'file.copy', { sources: ['lesson/a.txt', 'lesson/b.txt'],
    destination: 'lesson/sub' }, 'copy')).data as any
  expect(copy.operation).toMatchObject({ status: 'partial', items: [{ status: 'success' }, { status: 'failed' }] })
  expect(await readFile(path.join(h.workspace, 'lesson', 'sub', 'a.txt'), 'utf8')).toBe('a')
  expect(await readFile(path.join(h.workspace, 'lesson', 'sub', 'b.txt'), 'utf8')).toBe('collision')
  expect((await h.files.execute(h.context, 'file.rename', { path: 'lesson/sub/a.txt', name: 'renamed.txt' }, 'rename')).data)
    .toMatchObject({ operation: { status: 'success' } })
  expect((await h.files.execute(h.context, 'file.move', { sources: ['lesson/sub/renamed.txt'], destination: 'lesson' }, 'move')).data)
    .toMatchObject({ operation: { status: 'success' } })
  expect(await readFile(path.join(h.workspace, 'lesson', 'renamed.txt'), 'utf8')).toBe('a')
})

it('M27 a continued run can patch a scoped file directly without a pre-read gate', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  const version = `document:${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision}`
  expect((await h.files.execute(h.context, 'file.patch', { path: filename, expectedVersion: version,
    oldText: '正', newText: '新', range: { from: 0, to: 1 } }, 'direct-patch')).data)
    .toMatchObject({ status: 'applied', saved: false })
  expect((await h.host.internalAPI.read(snapshot.documentId)).model).toMatchObject({ source: '新文' })
})

it('M27 file.write mode=replace without expectedVersion auto-reads current version and commits, while false expectedVersion is rejected by CAS', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'target.md')
  await writeFile(filename, '原始内容')
  const replaced = (await h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename,
    content: '模型直接覆盖' }, 'replace-without-version')).data as any
  expect(replaced).toMatchObject({ status: 'written', saved: true, beforeVersion: expect.stringMatching(/^sha256:/), afterVersion: expect.stringMatching(/^sha256:/) })
  expect(await readFile(filename, 'utf8')).toBe('模型直接覆盖')
  const second = (await h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename,
    content: '再次直接覆盖' }, 'replace-again')).data as any
  expect(second.afterVersion).not.toBe(replaced.afterVersion)
  expect(await readFile(filename, 'utf8')).toBe('再次直接覆盖')
  const fakeVersion = 'sha256:0000000000000000000000000000000000000000000000000000000000000000'
  await expect(h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename,
    expectedVersion: fakeVersion, content: '不应写入' }, 'fake-version')).rejects.toThrow('版本已改变')
  expect(await readFile(filename, 'utf8')).toBe('再次直接覆盖')
})

it.each(['writeFile', 'sync', 'close'] as const)('removes the unpublished temporary file when %s fails', async stage => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'existing.md')
  const open = fs.open, failure = new Error(stage + ' failed')
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const file = await open(...args)
    if (String(args[0]).endsWith('.tmp')) {
      const close = file.close.bind(file)
      if (stage === 'close') file.close = async () => { await close(); throw failure }
      else file[stage] = async () => { throw failure }
    }
    return file
  })
  try {
    await expect(h.files.execute(h.context, 'file.write', { mode: 'replace', path: filename,
      content: '新稿' }, 'failed-write')).rejects.toThrow(failure.message)
    expect(await readFile(filename, 'utf8')).toBe('正文')
    expect(await readdir(path.dirname(filename))).toEqual(['existing.md'])
  } finally { spy.mockRestore() }
})

it('M27 stop before final file replacement leaves original bytes and no temp file', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'plain.txt')
  await writeFile(filename, 'before')
  const version = ((await h.files.execute(h.context, 'file.read', { path: filename }, 'read')).data as any).version
  const stopped = { ...h.context, assertActive: () => { throw new Error('任务已停止') } }
  await expect(h.files.execute(stopped, 'file.write', { mode: 'replace', path: filename,
    expectedVersion: version, content: 'after' }, 'stopped-write')).rejects.toThrow('任务已停止')
  expect(await readFile(filename, 'utf8')).toBe('before')
  expect((await readdir(path.dirname(filename))).some(name => name.endsWith('.tmp'))).toBe(false)
})

it.each([
  ['file.rename', { path: 'lesson/existing.md', name: 'renamed.md' }, 'lesson/renamed.md'],
  ['file.mkdir', { path: 'lesson', name: 'new-directory' }, 'lesson/new-directory'],
  ['file.copy', { sources: ['lesson/existing.md'], destination: 'destination' }, 'destination/existing.md'],
  ['file.move', { sources: ['lesson/existing.md'], destination: 'destination' }, 'destination/existing.md'],
  ['file.trash', { paths: ['lesson/existing.md'] }, 'recycled.md'],
  ['file.write', { path: 'lesson/new.txt', mode: 'create', content: 'after stop' }, 'lesson/new.txt'],
] as const)('CA-101 %s queued before Stop does not commit after the queue is released', async (name, input, relativeTarget) => {
  const recycled = vi.fn(async () => { throw new Error('Stopped trash must not reach the physical callback') })
  const h = await fixture({ trashItem: recycled }); await mkdir(path.join(h.workspace, 'destination'))
  let entered!: () => void, release!: () => void, checked!: () => void, stopped = false
  const acquired = new Promise<void>(resolve => { entered = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const asserted = new Promise<void>(resolve => { checked = resolve })
  const blocker = h.host.fileCoordinator.withFileOperation(async () => { entered(); await held })
  await acquired
  const assertActive = vi.fn(() => { checked(); if (stopped) throw new Error('任务已停止') })
  const pending = h.files.execute({ ...h.context, assertActive }, name, input, `queued-stop-${name}`)
  try {
    await asserted; stopped = true; release()
    expect((await pending).data).toMatchObject({ operation: { status: 'failed' } })
    expect(assertActive.mock.calls.length).toBeGreaterThan(1)
    expect(await readFile(path.join(h.workspace, 'lesson/existing.md'), 'utf8')).toBe('正文')
    await expect(stat(path.join(h.workspace, relativeTarget))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(recycled).not.toHaveBeenCalled()
    expect((await readdir(path.join(h.workspace, 'lesson'))).some(value => value.endsWith('.tmp'))).toBe(false)
    expect((await readdir(path.join(h.workspace, 'destination'))).some(value => value.endsWith('.tmp'))).toBe(false)
  } finally { release(); await blocker }
})

it('CA-101 rename checks Stop after asynchronous coordination and immediately before physical rename', async () => {
  const h = await fixture()
  await h.host.open(path.join(h.workspace, 'lesson/existing.md'))
  let entered!: () => void, release!: () => void, stopped = false
  const acquired = new Promise<void>(resolve => { entered = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const bindings = h.host.registry.withFileBindings.bind(h.host.registry)
  const waiting = vi.spyOn(h.host.registry, 'withFileBindings').mockImplementationOnce(async (...args) => { entered(); await held; return bindings(...args) })
  const assertActive = vi.fn(() => { if (stopped) throw new Error('任务已停止') })
  const pending = h.files.execute({ ...h.context, assertActive }, 'file.rename', { path: 'lesson/existing.md', name: 'late.md' }, 'late-stop-rename')
  try {
    await acquired; stopped = true; release()
    expect((await pending).data).toMatchObject({ operation: { status: 'failed' } })
    expect(assertActive.mock.calls.length).toBeGreaterThan(1)
    expect(await readFile(path.join(h.workspace, 'lesson/existing.md'), 'utf8')).toBe('正文')
    await expect(stat(path.join(h.workspace, 'lesson/late.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { release(); waiting.mockRestore() }
})

it.each([10, 12])('CA-103 adopts disk revision %s with truthful dirty/save facts and a cold reopen', async diskRevision => {
  const traceStarted = performance.now()
  const trace = (phase: string, state: 'begin' | 'end' | 'error') => {
    if (process.env.GUOLING_CA103_TRACE === '1') process.stdout.write(`${JSON.stringify({ probe: 'CA-103', diskRevision,
      phase, state, elapsedMs: Math.round((performance.now() - traceStarted) * 1000) / 1000 })}\n`)
  }
  const step = async <T>(phase: string, action: () => T | Promise<T>): Promise<T> => {
    trace(phase, 'begin')
    try { const value = await action(); trace(phase, 'end'); return value }
    catch (error) { trace(phase, 'error'); throw error }
  }
  const h = await step('fixture', () => fixture()), filename = path.join(h.workspace, 'lesson/course.glx')
  const key = await createGlxKey(), project = createGlxModel({ title: 'local title' })
  const archive = (title: string, revision: number) => serializeGlx(key, [
    { id: '.guoling/manifest.json', data: Buffer.from(project.source.replace('local title', title)) },
    ...Object.entries(project.resources.assets).map(([id, data]) => ({ id, data })),
  ], undefined, { revision, media: {} })
  await step('write-initial-archive', async () => writeFile(filename, await archive('local title', 10)))
  const opened = await step('initial-open', () => h.host.open(filename)), session = h.host.registry.get(opened.documentId)
  await step('write-external-archive', async () => {
    await writeFile(filename, await archive('external title', diskRevision))
  })
  await step('observe', () => h.files.execute(h.context, 'file.observe', { path: filename }, 'compare-course'))
  const adopted = (await step('reconcile', () => h.files.execute(h.context, 'file.reconcile', { path: filename, choice: 'disk' }, 'adopt-course'))).data
  const adoptedRevision = Math.max(11, diskRevision)
  expect(adopted).toMatchObject({ status: 'reconciled', revision: adoptedRevision, dirty: diskRevision < adoptedRevision, undoDepth: 1 })
  expect(session.read().revision).toBe(adoptedRevision)
  expect(modelToProjectData(session.read().model).manifest.title).toBe('external title')
  expect(session.committedChangesSince(10)).toMatchObject([{ result: { beforeRevision: 10, revision: adoptedRevision } }])
  const coldBeforeSave = new DocumentHostService(path.join(h.root, 'cold-before-save'))
  const beforeSave = await step('cold-open-before-save', () => coldBeforeSave.open(filename))
  expect(beforeSave).toMatchObject({ revision: diskRevision, dirty: false })
  expect(modelToProjectData(beforeSave.model).manifest.title).toBe('external title')
  await coldBeforeSave.operate({ type: 'close', documentId: beforeSave.documentId })
  const saved = await step('save', () => session.save())
  expect(saved).toMatchObject({ revision: adoptedRevision, dirty: false })
  const savedArchive = await step('read-and-decode-saved-archive', async () => openGlxBytes(await readFile(filename)))
  try {
    expect(savedArchive.meta?.revision).toBe(adoptedRevision)
    expect(modelToProjectData(await decodeGlxModel(savedArchive)).manifest.title).toBe('external title')
  } finally { await savedArchive.close() }
  const coldSaved = new DocumentHostService(path.join(h.root, 'cold-saved'))
  const afterSave = await step('cold-open-after-save', () => coldSaved.open(filename))
  expect(afterSave).toMatchObject({ revision: adoptedRevision, dirty: false })
  expect(modelToProjectData(afterSave.model).manifest.title).toBe('external title')
  await coldSaved.operate({ type: 'close', documentId: afterSave.documentId })
  const undo = await step('undo', () => session.execute({ documentId: session.documentId, epoch: saved.epoch, baseRevision: adoptedRevision,
    operationId: 'undo-adoption', actor: 'human', mutation: { type: 'undo' } }))
  expect(undo).toMatchObject({ status: 'applied', revision: adoptedRevision + 1 })
  expect(session.read().dirty).toBe(true)
  expect(modelToProjectData(session.read().model).manifest.title).toBe('local title')
  const redo = await step('redo', () => session.execute({ documentId: session.documentId, epoch: saved.epoch, baseRevision: adoptedRevision + 1,
    operationId: 'redo-adoption', actor: 'human', mutation: { type: 'redo' } }))
  expect(redo).toMatchObject({ status: 'applied', revision: adoptedRevision + 2 })
  expect(modelToProjectData(session.read().model).manifest.title).toBe('external title')

  const later = adoptedRevision + 5
  await writeFile(filename, await archive('external title', later))
  await h.files.execute(h.context, 'file.observe', { path: filename }, 'compare-metadata')
  const metadata = await h.files.execute(h.context, 'file.reconcile', { path: filename, choice: 'disk' }, 'adopt-metadata')
  expect(metadata.data).toMatchObject({ revision: later, saved: true, dirty: false, undoDepth: 1 })
  expect(session.committedChangesSince(adoptedRevision + 2)).toMatchObject([{ result: { revision: later } }])
})

it.each([
  { permission: 'workspace', readFirst: false }, { permission: 'workspace', readFirst: true },
  { permission: 'ask', readFirst: false }, { permission: 'ask', readFirst: true },
] as const)('commits one approved opened outside file in $permission mode (readFirst=$readFirst) without widening authority', async ({ permission, readFirst }) => {
  const h = await fixture(), filename = path.join(h.outside, 'external.md')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  const context = { ...h.context, permission, boundPaths: [filename] }
  await h.host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [] })
  if (readFirst) {
    expect((await h.files.execute(context, 'file.read', { path: filename }, 'outside-read')).data).toMatchObject({ text: '外部' })
    expect(await h.host.tools.attachRunDocument(context.runId, snapshot.documentId, false)).toBe(false)
  }
  await expect(h.files.execute(context, 'file.write', { mode: 'replace', path: filename, content: '未批准' }, 'outside-unapproved'))
    .rejects.toThrow('明确批准')
  const operationId = h.host.tools.operationIdentity(context.runId, 'approved-outside')
  const approved = { ...context, approvedOutsidePaths: [filename] }
  const outcome = (await h.files.execute(approved, readFirst ? 'file.patch' : 'file.write', readFirst
    ? { path: filename, oldText: '外部', newText: '已批准外部' }
    : { mode: 'replace', path: filename, content: '已批准外部' }, operationId)).data as any
  expect(outcome).toMatchObject({ path: filename, operationId, status: 'applied', saved: false, dirty: true,
    beforeVersion: `document:${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision}`,
    afterVersion: `document:${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision + 1}`,
    documentResult: { operationId, status: 'applied' } })
  const name = readFirst ? 'file.patch' : 'file.write'
  const receipt = { kind: 'read' as const, data: outcome }
  expect(serviceToolOutcome(name, receipt)?.status).toBe('draft-applied')
  expect(persistedToolWork(name, receipt)).toBe(true)
  expect(persistedToolWork(name, { ...receipt, data: { ...outcome, documentResult: undefined } })).toBe(false)
  expect(session.read()).toMatchObject({ model: { source: '已批准外部' }, undoDepth: 1, undoHead: { operationId, actor: 'agent' } })
  expect(await readFile(filename, 'utf8')).toBe('外部')
  await expect(h.files.execute(context, 'file.write', { mode: 'replace', path: filename, content: '后续未批准' }, 'outside-later'))
    .rejects.toThrow('明确批准')
  await expect(h.files.execute({ ...approved, permission: 'read-only' }, 'file.patch', { path: filename, oldText: '已批准', newText: '越权' }, 'outside-readonly'))
    .rejects.toThrow('只读')
  expect(await h.host.tools.attachRunDocument(context.runId, snapshot.documentId, false)).toBe(false)
  const target = await h.host.tools.issueTarget(context.runId, snapshot.documentId, { kind: 'markdown-range', from: 0, to: '已批准外部'.length })
  expect(await h.host.tools.execute(context.runId, 'outside-document-write', { name: 'text.replace', input: { target, content: '文档越权' } }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  const after = session.read()
  expect(await session.execute({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
    operationId: 'outside-undo', actor: 'human', mutation: { type: 'undo', expectedTopOperationId: operationId } }))
    .toMatchObject({ status: 'applied' })
  expect(session.read().model).toMatchObject({ source: '外部' })
})

it('rejects an approved outside document commit if a user edits after its snapshot was captured', async () => {
  const h = await fixture(), filename = path.join(h.outside, 'external.md')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [],
    fileAccess: { workspaceRoot: h.context.workspaceRoot, permission: h.context.permission } })
  const execute = session.execute.bind(session)
  const intercepted = vi.spyOn(session, 'execute').mockImplementationOnce(async operation => {
    const current = session.read()
    expect(await execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: 'outside-human-race', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '人工新稿' } } }))
      .toMatchObject({ status: 'applied' })
    return execute(operation)
  })
  try {
    await expect(h.files.execute({ ...h.context, approvedOutsidePaths: [filename] }, 'file.write',
      { mode: 'replace', path: filename, content: '不能覆盖人工新稿' }, 'outside-stale')).rejects.toThrow('文档在批准后又被修改')
    expect(session.read()).toMatchObject({ model: { source: '人工新稿' }, undoDepth: 1, undoHead: { operationId: 'outside-human-race', actor: 'human' } })
    expect(await readFile(filename, 'utf8')).toBe('外部')
  } finally { intercepted.mockRestore() }
})

it('stops an approved outside document mutation before the canonical commit', async () => {
  const h = await fixture(), filename = path.join(h.outside, 'external.md')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  const stopped = { ...h.context, approvedOutsidePaths: [filename], assertActive: () => { throw new Error('任务已停止') } }
  await expect(h.files.execute(stopped, 'file.patch', { path: filename, oldText: '外部', newText: '停止后修改' }, 'outside-stopped'))
    .rejects.toThrow('任务已停止')
  expect(session.read()).toMatchObject({ model: { source: '外部' }, revision: snapshot.revision, undoDepth: 0 })
  expect(session.lookupOperation('outside-stopped')).toBeNull()
  expect(await readFile(filename, 'utf8')).toBe('外部')
})

it('patches without expectedVersion using current unique content or range while an explicit stale version is rejected', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'patch.txt')
  await writeFile(filename, 'same\nsame\n')
  await expect(h.files.execute(h.context, 'file.patch', { path: filename, oldText: 'same', newText: 'other' }, 'ambiguous-without-version'))
    .rejects.toThrow('匹配多处')
  expect((await h.files.execute(h.context, 'file.patch', { path: filename, oldText: 'same', newText: 'other', range: { from: 5, to: 9 } }, 'range-without-version')).data)
    .toMatchObject({ status: 'written', saved: true })
  expect(await readFile(filename, 'utf8')).toBe('same\nother\n')
  const snapshot = await h.host.open(filename), session = h.host.registry.get(snapshot.documentId)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId, writable: [{ kind: 'document' }] }] })
  expect(await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'unrelated-human-change', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '标题\nsame\nother\n' } } }))
    .toMatchObject({ status: 'applied' })
  await expect(h.files.execute(h.context, 'file.patch', { path: filename,
    expectedVersion: `document:${snapshot.documentId}:${snapshot.epoch}:${snapshot.revision}`, oldText: 'other', newText: 'new' }, 'explicit-stale'))
    .rejects.toThrow('版本已改变')
  expect((await h.files.execute(h.context, 'file.patch', { path: filename, oldText: 'other', newText: 'new' }, 'unique-without-version')).data)
    .toMatchObject({ status: 'applied', saved: false, dirty: true })
  expect(session.read().model).toMatchObject({ source: '标题\nsame\nnew\n' })
  expect(await readFile(filename, 'utf8')).toBe('same\nother\n')
})

it('file.copy defaults to copying the disk version of a dirty draft and marks copied=disk-version', async () => {
  const h = await fixture()
  const filename = path.join(h.workspace, 'lesson', 'existing.md')
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: h.context.runId, actor: 'agent', documents: [{ documentId: snapshot.documentId,
    writable: [{ kind: 'document' }] }] })
  expect(await h.host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'draft-edit', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '未保存草稿' } } }))
    .toMatchObject({ status: 'applied' })
  await h.files.execute(h.context, 'file.mkdir', { path: 'lesson', name: 'copies' }, 'mkdir-copies')
  const copied = (await h.files.execute(h.context, 'file.copy', { sources: ['lesson/existing.md'],
    destination: 'lesson/copies' }, 'copy-dirty')).data as any
  expect(copied.operation.status).toBe('success')
  expect(copied.copied).toBe('disk-version')
  expect(copied.operation.items[0]?.copied).toBe('disk-version')
  // The copy carries the on-disk body, not the GUI draft.
  expect(await readFile(path.join(h.workspace, 'lesson', 'copies', 'existing.md'), 'utf8')).toBe('正文')
  expect(await readFile(filename, 'utf8')).toBe('正文')
  // flushFirst selects the current committed draft without saving the source.
  await h.files.execute(h.context, 'file.mkdir', { path: 'lesson', name: 'flush' }, 'mkdir-flush')
  const flushed = (await h.files.execute(h.context, 'file.copy', { sources: ['lesson/existing.md'],
    destination: 'lesson/flush', flushFirst: true }, 'copy-dirty-flush')).data as any
  expect(flushed.operation.status).toBe('success')
  expect(flushed.copied).toBe('current-draft')
  expect(flushed.operation.items[0]?.copied).toBe('current-draft')
  expect(await readFile(path.join(h.workspace, 'lesson', 'flush', 'existing.md'), 'utf8')).toBe('未保存草稿')
  expect(await readFile(filename, 'utf8')).toBe('正文')
  expect(await h.host.internalAPI.read(snapshot.documentId)).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '未保存草稿' } })
  // An explicit save keeps the same body for a later current-version copy.
  await h.host.saveToPath(snapshot.documentId)
  await h.files.execute(h.context, 'file.mkdir', { path: 'lesson', name: 'saved' }, 'mkdir-saved')
  const afterSave = (await h.files.execute(h.context, 'file.copy', { sources: ['lesson/existing.md'],
    destination: 'lesson/saved', sourceVersion: 'current' }, 'copy-saved')).data as any
  expect(afterSave.operation.status).toBe('success')
  expect(afterSave.copied).toBe('current-draft')
  expect(await h.host.internalAPI.read(snapshot.documentId)).toMatchObject({ dirty: false, undoDepth: 1 })
  expect(await readFile(path.join(h.workspace, 'lesson', 'saved', 'existing.md'), 'utf8')).toBe('未保存草稿')
})

it('M27 rename preserves an opened dirty document binding; trash uses the host recycle callback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'g20-files-organize-')); cleanup.push(root)
  const workspace = path.join(root, 'workspace'), trash = path.join(root, 'trash')
  await mkdir(workspace); await mkdir(trash)
  const oldPath = path.join(workspace, 'draft.md'), newPath = path.join(workspace, 'renamed.md')
  await writeFile(oldPath, 'disk')
  const host = new DocumentHostService(path.join(root, 'journal'), { trashItem: async source => rename(source, path.join(trash, path.basename(source))) })
  const files = new AgentFileService(host), context: AgentFileContext = { runId: 'organize', workspaceRoot: workspace, permission: 'workspace' }
  const snapshot = await host.open(oldPath)
  expect(await host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
    operationId: 'edit', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'dirty' } } }))
    .toMatchObject({ status: 'applied' })
  expect((await files.execute(context, 'file.rename', { path: oldPath, name: 'renamed.md' }, 'rename-dirty')).data)
    .toMatchObject({ operation: { status: 'success' } })
  expect((await host.internalAPI.read(snapshot.documentId))).toMatchObject({ binding: { kind: 'file', path: newPath }, dirty: true, model: { source: 'dirty' } })
  await host.saveToPath(snapshot.documentId)
  expect(await readFile(newPath, 'utf8')).toBe('dirty')
  expect((await files.execute(context, 'file.trash', { paths: [newPath] }, 'trash-dirty')).data)
    .toMatchObject({ operation: { status: 'success' } })
  expect(await readFile(path.join(trash, 'renamed.md'), 'utf8')).toBe('dirty')
  expect((await host.internalAPI.read(snapshot.documentId)).binding).toMatchObject({ kind: 'untitled' })
})

it('accepts a large read-page request without invalid-arguments failure and preserves a real continuation cursor', async () => {
  const h = await fixture(), filename = path.join(h.workspace, 'lesson', 'large.md')
  await writeFile(filename, 'x'.repeat(70_000))
  const snapshot = await h.host.open(filename)
  await h.host.tools.beginRun({ runId: 'paged', actor: 'agent', documents: [{ documentId: snapshot.documentId, writable: [] }] })
  const target = await h.host.tools.issueTarget('paged', snapshot.documentId, { kind: 'document' }, { readOnly: true })
  const first = await h.host.tools.execute('paged', 'large-read', { name: 'read', input: { target, limit: 5000 } })
  expect(first).toMatchObject({ kind: 'read', data: { text: 'x'.repeat(64_000), truncated: true } })
  if (first.kind !== 'read') throw new Error('read failed')
  expect(await h.host.tools.execute('paged', 'next', { name: 'read', input: { target, cursor: first.nextCursor, limit: 5000 } }))
    .toMatchObject({ kind: 'read', data: { text: 'x'.repeat(6000), truncated: false } })
  await h.host.tools.stop('paged')
})
