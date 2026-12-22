// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { ordinaryTools } from '../../../src/core/tools/ordinaryTools'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../../src/main/workbench/execution/ExecutionRunStore'
import { insertGlxFile } from '../../../src/main/workbench/glx/GlxInsert'
import { ExecutionChangeReviewService } from '../../../src/main/workbench/review/ExecutionChangeReviewService'
import { blankOfficeContent } from '../../../src/main/workbench/office/blankOfficeContent'
import { applyOfficeContent, inspectOfficeContent } from '../../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../../src/main/workbench/office/OfficeFileService'
import type { ExecutionStart } from '../../../src/shared/workbench/execution'
import type { ModelRequest, ModelSelection } from '../../../src/shared/workbench/modelProvider'
import type { OfficeFormat } from '../../../src/shared/workbench/officeFiles'

const selection: ModelSelection = { model: 'fixture', connection: {
  id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
  baseURL: 'https://fixture.invalid/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' },
} }
const core = ordinaryTools.map(tool => tool.name)
const inspect = [...core, 'office.inspect']
const edit = [...inspect, 'office.edit']
const reference = (path: string) => ({ openFiles: [], references: [{ path, scope: 'file' as const, pinned: true }] })
type Action = { name: string; input: object; before?: () => Promise<void> }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'office-mount-'))
  await mkdir(join(root, 'workspace'))
  const workspaceRoot = await realpath(join(root, 'workspace'))
  const host = new DocumentHostService(join(root, 'documents'))
  onTestFinished(async () => {
    await host.settleSaveObservations()
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  // Supply all ordinary connection services. Only the real file and Office owners are invoked.
  const unused = async (): Promise<never> => { throw new Error('unexpected service call') }
  host.tools.configureHostServices({
    htmlActions: { execute: unused, readResource: unused },
    deliveries: { save: unused, export: unused, lookup: async () => null },
    compute: { start: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    delegation: { availability: () => ({ ready: true, reason: '' }), prepareLocal: unused, startManaged: unused,
      readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    office: { execute: async ({ grant, name, input, operationId, signal, approvedPaths, assertActive }) => {
      const access = grant.fileAccess!
      const result = await host.agentFiles.executeOffice({ runId: grant.runId, workspaceRoot: access.workspaceRoot!,
        boundPaths: Object.values(access.boundPaths ?? {}), permission: access.permission, approvedOutsidePaths: approvedPaths,
        assertActive, signal }, name, input, operationId)
      return { kind: 'read', data: result.data }
    } },
  })
  const review = new ExecutionChangeReviewService(host, join(root, 'review'))
  const prepare = vi.spyOn(review, 'prepareFileMutation'), complete = vi.spyOn(review, 'completeFileMutation')
  const requests: ModelRequest[] = []
  let actions: Action[] = [], task = 0
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, changeReview: review,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(request) {
      const action = actions[requests.length], id = 'call-' + requests.length
      requests.push(request)
      await action?.before?.()
      const calls = action ? [{ id, name: action.name, argumentsText: JSON.stringify(action.input) }] : []
      yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: id, actualModel: 'fixture',
        nativeResponse: {}, finishReason: action ? 'tool_calls' : 'stop', toolCalls: calls,
        assistant: { role: 'assistant', content: action ? '' : '已核对。', ...(action && { tool_calls: calls.map(call => ({
          id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) }) } }
    } } })
  async function run(steps: Action[], input: Partial<ExecutionStart> = {}, status = 'completed') {
    requests.length = 0
    actions = steps
    const instruction = input.instruction ?? '继续处理。'
    const { runId } = await engine.start({ conversationId: 'conversation', taskId: String(++task), selection,
      instruction, documents: [], permission: 'workspace', workspaceRoot,
      inputContext: { id: 'input-' + task, instruction, capturedAt: Date.now(), context: [], attachments: [] },
      selectionSource: { role: 'conversation', reason: 'fixture' }, ...input })
    const record = await engine.wait(runId)
    expect(record.status, JSON.stringify(record.failure ?? record.tools.map(tool => tool.result?.kind === 'error' && tool.result))).toBe(status)
    return { record, names: requests.map(request => request.tools!.map(tool => tool.name)) }
  }
  async function original(format: OfficeFormat, directory = workspaceRoot) {
    const path = join(directory, '原稿.' + format)
    await writeFile(path, (await applyOfficeContent(undefined, blankOfficeContent(format))).bytes)
    return path
  }
  return { run, engine, host, original, root, workspaceRoot, requests, prepare, complete, review }
}

it('keeps exactly the twelve core tools on blank and HTML workbenches regardless of chat text', async () => {
  const { run, host } = await fixture()
  expect(core).toHaveLength(12)
  expect(core.some(name => /^(office\.|tools\.load$)/.test(name))).toBe(false)
  const instruction = '请考虑 Excel、报告.docx 和 office.edit。'
  expect((await run([], { instruction })).names).toEqual([core])
  const { documentId } = await host.internalAPI.create({ kind: 'text', source: '<!doctype html><h1>页面</h1>',
    resources: { assets: {}, components: {} } }, 'page.html')
  expect((await run([], { instruction, documents: [{ documentId, writable: [{ kind: 'document' }] }] })).names).toEqual([core])
})

it.each(['docx', 'xlsx', 'pptx'] as const)('freezes the authorized %s subset and honors read-only permission', async format => {
  const { run, original } = await fixture()
  const path = await original(format)
  const fileContext = { references: [], openFiles: [{ path, format, active: true }] }
  expect((await run([{ name: 'file.read', input: { path } }], { fileContext, boundReadPaths: [path] })).names).toEqual([edit, edit])
  expect((await run([], { fileContext: reference(path), permission: 'read-only' })).names).toEqual([inspect])
  expect((await run([])).names).toEqual([core])
})

it('detects an embedded original on the granted GLX snapshot without a separate file reference', async () => {
  const { run, host } = await fixture()
  const { bytes } = await applyOfficeContent(undefined, blankOfficeContent('docx'))
  const { documentId } = await host.createGlx(createGlxModel({ title: '报告', files: { 'office/report.docx': bytes } }))
  const path = 'project:office/report.docx'
  const steps = [{ name: 'office.inspect', input: { path } }]
  const full = await run(steps, { documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  expect(full.names).toEqual([[...edit, 'project.edit'], [...edit, 'project.edit']])
  expect(full.record.tools[0].result).toMatchObject({ kind: 'read', data: { documentId, path, writable: true, inspection: { format: 'docx' } } })
  const page = await run(steps, { documents: [{ documentId, writable: [{ kind: 'course-surface', surfaceId: 'start' }] }] })
  expect(page.names).toEqual([inspect, inspect])
  expect(page.record.tools[0].result).toMatchObject({ kind: 'read', data: { documentId, path, writable: false, inspection: { format: 'docx' } } })
})

it('keeps Office originals read-only through a file symlink or a linked parent inside the workspace', async () => {
  const { host, original, workspaceRoot } = await fixture()
  const folder = join(workspaceRoot, '原件'), alias = join(workspaceRoot, '目录链接')
  await mkdir(folder)
  const path = await original('xlsx', folder), link = join(workspaceRoot, '链接.xlsx')
  await symlink(path, link, 'file')
  await symlink(folder, alias, 'junction')
  const context = { runId: 'links', workspaceRoot, permission: 'workspace' as const }
  for (const requested of [link, join(alias, '原稿.xlsx')]) {
    const result = await host.agentFiles.execute(context, 'file.read', { path: requested, detail: 'object' }, requested)
    expect(result).toMatchObject({ data: { path, writable: false }, openedOffice: { path, writable: false } })
    await expect(host.agentFiles.preflightOffice(context, 'office.edit', { path: requested,
      content: { format: 'xlsx', edits: [{ sheet: 'Sheet1', cell: 'A1', value: 1 }] } })).rejects.toThrow('符号链接')
  }
})

it('uses real path grants for Office reads and never promotes an unbound external reference', async () => {
  const { host, workspaceRoot, original, root, run } = await fixture()
  const local = await original('docx'), external = await original('docx', root)
  const context = { runId: 'read', workspaceRoot, permission: 'workspace' as const }
  const read = (path: string, grants = {}) => host.agentFiles.execute({ ...context, ...grants }, 'file.read', { path }, 'read')
  expect(await read(local)).toMatchObject({ data: { writable: true } })
  expect(await read(local, { permission: 'read-only' })).toMatchObject({ data: { writable: false } })
  expect(await read(external, { boundPaths: [external] })).toMatchObject({ data: { writable: false } })
  expect(await read(external, { boundPaths: [external], approvedOutsidePaths: [external] })).toMatchObject({ data: { writable: true } })
  expect((await run([], { fileContext: reference(external) })).names).toEqual([core])
  expect((await run([], { fileContext: reference(external), boundReadPaths: [external] })).names).toEqual([inspect])
})

it('reviews an ordinary office.edit around the actual file write and skips inspect', async () => {
  const { run, original, prepare, complete, review } = await fixture()
  const path = await original('docx')
  const { record, names } = await run([{ name: 'office.inspect', input: { path } },
    { name: 'office.edit', input: { path, content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '已修改' }] } } }],
  { fileContext: reference(path) })
  expect(names).toEqual([edit, edit, edit])
  expect(record.tools[1].result).toMatchObject({ kind: 'read', data: { saved: true } })
  const callId = record.tools[1].callId
  expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId, paths: [path], name: 'office.edit' }))
  expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId, result: record.tools[1].result }))
  expect(await review.inspect(record)).toMatchObject({ entries: [{ callId, status: 'applied', availability: 'ready' }] })
  expect(inspectOfficeContent(await readFile(path), 'docx')).toMatchObject({ paragraphs: [{ text: '已修改' }] })
})

it('binds ordinary file.save to the edited Office draft even when HTML is current, retaining undo and copy semantics', async () => {
  const { host, run, original, workspaceRoot } = await fixture()
  const path = await original('docx'), copy = join(workspaceRoot, '副本.docx')
  const office = new OfficeFileService(host)
  const before = await office.bindWorking(path, true)
  const { documentId } = await host.internalAPI.create({ kind: 'text', source: '<p>保留原稿</p>',
    resources: { assets: {}, components: {} } }, 'other.html')
  const { record, names } = await run([
    { name: 'office.inspect', input: { path } },
    { name: 'office.edit', input: { path, content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '改后' }] } } },
    { name: 'file.save', input: { target: path, destination: '副本.docx' } },
    { name: 'file.save', input: {} },
  ], { fileContext: reference(path), documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  expect(names.every(list => !list.includes('office.save'))).toBe(true)
  expect(record.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
  expect(record.tools[2].result).toMatchObject({ kind: 'read', data: { sourcePath: path, path: copy, action: 'copy', saved: true } })
  expect(record.tools[3].result).toMatchObject({ kind: 'read', data: { sourcePath: path, path, action: 'original', saved: true } })
  for (const target of [path, copy])
    expect(inspectOfficeContent(await readFile(target), 'docx')).toMatchObject({ paragraphs: [{ text: '改后' }] })
  expect(host.registry.get(documentId).read()).toMatchObject({ binding: { kind: 'untitled' }, model: { source: '<p>保留原稿</p>' } })
  expect(office.isDraftDirty(path)).toBe(false)
  const current = await office.bindWorking(path)
  expect(current.fileVersion).not.toBe(before.fileVersion)
  const undone = await office.moveHistory(current, 'undo')
  expect(inspectOfficeContent(await office.readWorking(undone.binding), 'docx')).toMatchObject({ paragraphs: [{ text: '' }] })
}, 15000)

it.each(['html', 'reference'])('attaches Office tools after creation alongside an existing %s', async source => {
  const { host, run, workspaceRoot } = await fixture()
  const input: Partial<ExecutionStart> = {}
  if (source === 'html') {
    const { documentId } = await host.internalAPI.create({ kind: 'text', source: '<p>报告</p>',
      resources: { assets: {}, components: {} } }, 'page.html')
    input.documents = [{ documentId, writable: [{ kind: 'document' }] }]
  } else {
    const notes = join(workspaceRoot, '材料.txt')
    await writeFile(notes, '原始数据')
    input.fileContext = reference(notes)
  }
  const path = join(workspaceRoot, '报告.xlsx')
  const { names } = await run([
    { name: 'file.write', input: { mode: 'create', path: '报告.xlsx' } },
    { name: 'office.edit', input: { path, content: { format: 'xlsx', edits: [{ sheet: 'Sheet1', cell: 'A1', value: 42 }] } } },
  ], input)
  expect(names).toEqual([core, edit, edit])
  expect(inspectOfficeContent(await readFile(path), 'xlsx')).toMatchObject({ sheets: [{ cells: [{ cell: 'A1', value: 42 }] }] })
})

it('switches once on a real blank create and carries the receipt into the immediately editable next round', async () => {
  const { run, workspaceRoot, requests } = await fixture()
  const path = join(workspaceRoot, '表格.xlsx')
  const { record, names } = await run([
    { name: 'file.write', input: { mode: 'create', path: '表格.xlsx' } },
    { name: 'office.edit', input: { path, content: { format: 'xlsx', edits: [{ sheet: 'Sheet1', cell: 'A1', value: 42 }] } } },
    { name: 'file.write', input: { mode: 'create', kind: 'docx', name: '报告', content: '' } },
    { name: 'file.write', input: { mode: 'create', name: '汇报.pptx' } },
  ])
  expect(record.tools.map(tool => tool.result)).toMatchObject([
    { kind: 'read', data: { saved: true, path, format: 'xlsx' } }, { kind: 'read', data: { saved: true } },
    { kind: 'read', data: { saved: true, format: 'docx' } }, { kind: 'read', data: { saved: true, format: 'pptx' } },
  ])
  expect(names).toEqual([core, edit, edit, edit, edit])
  expect(requests[1].messages.some(message => message.role === 'tool' && String(message.content).includes('表格.xlsx'))).toBe(true)
  for (const request of requests.slice(2)) expect(request.tools).toBe(requests[1].tools)
  expect(inspectOfficeContent(await readFile(path), 'xlsx')).toMatchObject({ sheets: [{ cells: [{ cell: 'A1', value: 42 }] }] })
  for (const [name, format] of [['报告.docx', 'docx'], ['汇报.pptx', 'pptx']] as const)
    expect(inspectOfficeContent(await readFile(join(workspaceRoot, name)), format).format).toBe(format)
}, 15000)

it('creates an untitled GLX draft without a workspace file and offers project.edit on the next request', async () => {
  const { run, host, workspaceRoot } = await fixture()
  const { record, names } = await run([{ name: 'file.write', input: { mode: 'create', kind: 'glx-v2' } }])
  expect(names).toEqual([core, [...core, 'project.edit']])
  const result = record.tools[0].result
  expect(result).toMatchObject({ kind: 'read', data: { kind: 'glx-v2', saved: false, dirty: true, revision: 0,
    project: { pages: [{ id: 'start' }] } } })
  if (result?.kind !== 'read') throw new Error('缺少新建回执')
  const { documentId } = result.data as { documentId: string }
  expect(host.registry.get(documentId).read()).toMatchObject({ binding: { kind: 'untitled' }, model: { resources: { glx: {} } } })
  expect(await readdir(workspaceRoot)).toEqual([])
})

it.each(['glx', 'xlsx'])('adds both sets of tools in one task starting with a blank %s', async first => {
  const { run, requests } = await fixture()
  const glx = { name: 'file.write', input: { mode: 'create', kind: 'glx-v2' } }
  const sheet = { name: 'file.write', input: { mode: 'create', path: 'sheet.xlsx' } }
  const { names, record } = await run([
    ...first === 'glx' ? [glx, sheet] : [sheet, glx],
    { name: 'office.inspect', input: { path: 'sheet.xlsx' } },
    { name: 'project.edit', input: { operationId: 'title', expectedRevision: 0,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title: '销售情况' } }] } },
  ])
  expect(names[1]).toEqual(first === 'glx' ? [...core, 'project.edit'] : edit)
  expect(names[2]).toEqual(first === 'glx' ? [...core, 'project.edit', 'office.inspect', 'office.edit'] : [...edit, 'project.edit'])
  expect(requests[4].tools).toBe(requests[2].tools)
  expect(record.tools[2].result).toMatchObject({ kind: 'read', data: { inspection: { format: 'xlsx' } } })
  expect(record.tools[3].result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
})

it('exposes the first Office original created inside a new GLX without reopening it', async () => {
  const { run, workspaceRoot } = await fixture()
  const { names, record } = await run([
    { name: 'file.write', input: { mode: 'create', kind: 'glx-v2' } },
    { name: 'file.write', input: { source: 'project', mode: 'create', path: 'files/sheet.xlsx' } },
    { name: 'office.inspect', input: { path: 'project:files/sheet.xlsx' } },
    { name: 'office.edit', input: { path: 'project:files/sheet.xlsx',
      content: { format: 'xlsx', edits: [{ sheet: 'Sheet1', cell: 'A1', value: 42 }] } } },
  ])
  expect(names[2]).toEqual([...core, 'project.edit', 'office.inspect', 'office.edit'])
  expect(record.tools[2].result).toMatchObject({ kind: 'read', data: { writable: true, inspection: { format: 'xlsx' } } })
  expect(record.tools[3].result).toMatchObject({ kind: 'read', data: { path: 'project:files/sheet.xlsx', saved: false } })
  expect(await readdir(workspaceRoot)).toEqual([])
})

it('discovers a workbook inserted by the user during a read-only task without granting edits', async () => {
  const { run, host, original } = await fixture()
  const { documentId, epoch, revision } = await host.createGlx(createGlxModel({ title: '报告' }))
  const filename = await original('xlsx')
  const { names, record } = await run([
    { name: 'file.list', input: { source: 'project' }, before: async () => {
      await insertGlxFile(host.registry.get(documentId), filename, { epoch, baseRevision: revision, pageId: 'start' }, host)
    } },
    { name: 'office.inspect', input: { path: 'project:files/原稿.xlsx' } },
  ], { permission: 'read-only', documents: [{ documentId, writable: [] }] })
  expect(names).toEqual([core, inspect, inspect])
  expect(record.tools[1].result).toMatchObject({ kind: 'read', data: { writable: false, inspection: { format: 'xlsx' } } })
})

it('does not transition or overwrite an existing file when create fails', async () => {
  const { run, workspaceRoot } = await fixture()
  const path = join(workspaceRoot, '报告.xlsx')
  await writeFile(path, '保留现有内容')
  const { record, names } = await run([{ name: 'file.write', input: { mode: 'create', path } }], {}, 'partial')
  expect(record.tools[0].result?.kind).toBe('error')
  expect(names).toEqual([core, core])
  expect(await readFile(path, 'utf8')).toBe('保留现有内容')
})

it('ignores unreferenced background tabs and switches once when a blank conversation creates a workbook', async () => {
  const { run, workspaceRoot, original, requests } = await fixture()
  const fileContext = { references: [], openFiles: [
    { path: join(workspaceRoot, '后台.html'), format: 'html', active: false },
    { path: await original('docx'), format: 'docx', active: false },
  ] }
  const { names } = await run([
    { name: 'file.write', input: { mode: 'create', name: '新建.xlsx' } },
    { name: 'file.write', input: { mode: 'create', name: '第二本.xlsx' } },
  ], { fileContext })
  expect(names).toEqual([core, edit, edit])
  expect(requests[2].tools).toBe(requests[1].tools)
})

it('binds the approved external workbook for the next inspect without retaining write approval', async () => {
  const { run, engine, root } = await fixture()
  const path = join(await realpath(root), '外部.xlsx')
  const approvals: string[] = []
  engine.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    approvals.push(event.itemId)
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: 'allow' })
  })
  const { names, record } = await run([
    { name: 'file.write', input: { mode: 'create', path } },
    { name: 'office.inspect', input: { path } },
  ])
  expect(names).toEqual([core, edit, edit])
  expect(approvals).toEqual([record.tools[0].callId])
  expect(record.tools.map(tool => tool.result)).toMatchObject([
    { kind: 'read', data: { path, saved: true, writable: true } },
    { kind: 'read', data: { path, writable: false, inspection: { format: 'xlsx', sheets: [{ name: 'Sheet1' }] } } },
  ])
})

it('opens an Office original explicitly without exposing a thirteenth core tool or transitioning on a plain read', async () => {
  const { run, host, workspaceRoot, original } = await fixture()
  const path = await original('xlsx')
  const opened = await host.agentFiles.execute({ workspaceRoot, runId: 'open', permission: 'read-only' }, 'file.open', { path }, 'open')
  expect(opened.data).toMatchObject({ path, format: 'xlsx', writable: false })
  const { names } = await run([{ name: 'file.read', input: { path } }, { name: 'file.read', input: { path, detail: 'object' } }],
    { permission: 'read-only' })
  expect(names).toEqual([core, core, inspect])
})

it('keeps the verified Office card bound to its own draft and out of disk review', async () => {
  const { run, host, original, prepare, complete } = await fixture()
  const path = await original('xlsx')
  const officeCard = await new OfficeFileService(host).bindWorking(path, true)
  const { record, names } = await run([{ name: 'office.inspect', input: { path } },
    { name: 'office.edit', input: { path, content: { format: 'xlsx', edits: [{ sheet: 'Sheet1', cell: 'B2', value: 8 }] } } }],
  { fileContext: { references: [], openFiles: [], officeCard } })
  const card = [...core, 'context.read', 'delegate.readonly', 'delegate.start', 'file.copy', 'file.mkdir', 'file.move',
    'file.rename', 'file.trash', 'html.navigate', 'image.preview', 'office.acceptCandidate', 'office.create',
    'office.deepEdit', 'office.edit', 'office.inspect', 'office.save', 'programmatic.execute', 'task.note',
    'task.setMode', 'tools.load', 'workflow'].sort()
  expect(names).toEqual([card, card, card])
  expect(record.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', saved: false } })
  expect(prepare).not.toHaveBeenCalled()
  expect(complete).not.toHaveBeenCalled()
})

it('routes native object edits through office.edit on the observed working draft', async () => {
  const { run, original, host } = await fixture()
  const path = await original('docx'), service = new OfficeFileService(host)
  await service.bindWorking(path, true)
  const object = { format: 'docx', target: { kind: 'paragraph', paragraph: 0 } }
  const native = { path: [], xml: '<w:p><w:r><w:t>原生修改</w:t></w:r></w:p>' }
  const { record, names } = await run([{ name: 'office.inspect', input: { path, object } },
    { name: 'office.edit', input: { path, content: { ...object, native } } }], { fileContext: reference(path) })
  expect(names).toEqual([edit, edit, edit])
  expect(record.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
  const bytes = await service.readWorking(await service.bindWorking(path))
  expect(inspectOfficeContent(bytes, 'docx')).toMatchObject({ paragraphs: [{ text: '原生修改' }] })
})
