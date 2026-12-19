// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankCourseProjectV10, createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
const html = `<!doctype html><html><head><style>.seat{color:navy}.seat:hover{color:blue}</style></head><body>
<h1>合奏厅</h1><button class="seat" id="left">试听</button><button class="seat" id="right">试听</button>
<button class="seat" id="back">试听</button>
<script>document.getElementById('right').onclick=e=>e.target.disabled=true</script></body></html>`
const selected = { text: '开始体验', style: 'color:teal; &:hover{color:olive} @media(max-width:600px){padding:1rem}' }

// Exercise the normal provider boundary, source writer, History and actual save path.
// The deterministic layout port checks integration. Browser measurements are tested separately.
it.each(['draft', 'deliver', 'conflict', 'moved', 'overlap', 'source', 'try', 'multi', 'multi-conflict', 'imported'] as const)('edits an existing program from its opening selection (%s)', async mode => {
  await loadBuiltinComponentSource('guoling.html-program')
  const dir = await mkdtemp(join(tmpdir(), 'program-takeover-')), workspaceRoot = join(dir, 'workspace')
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  await mkdir(workspaceRoot)
  const host = new DocumentHostService(join(dir, 'documents'))
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(dir, 'deliveries')), authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export requested') },
    build: { build: async () => { throw new Error('No export requested') } }, writer: workbenchExportWriter,
  })
  host.tools.configureHostServices({ deliveries, observations: {
    observe: async () => { throw new Error('Offering a preview must not run it') },
    readResource: async () => { throw new Error('Unexpected image') },
  } })
  const program = createBlankProgramProject(), instanceId = program.rootIds[0]!
  const project = mode === 'imported' ? createBlankCourseProjectV10() : program
  const surfaceId = project.rootIds[0]!
  if (mode === 'imported') {
    Object.assign(project.definitions, program.definitions)
    project.instances[surfaceId]!.childIds = [instanceId]
    project.instances[instanceId] = { ...program.instances[instanceId]!,
      frame: { width: 1280, height: 720, transform: [1, 0, 0, 1, 0, 0] } }
  }
  project.instances[instanceId]!.data = { html }
  const { documentId, epoch } = await host.internalAPI.create({ kind: 'course-v10', project, resources: { components: {}, assets: {} } }, '音乐厅.glx')
  const session = host.registry.get(documentId)
  const source = ({ model }: DocumentSnapshot = session.read()) => {
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    return (model.project.instances[instanceId]!.data as { html: string }).html
  }
  const human = async (value: string) => {
    const { model, revision } = session.read()
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    const command = captureComponentOperation(model.project, [{ type: 'data.set', instanceId, path: ['html'], value }])
    expect(await host.internalAPI.dispatch({ documentId, epoch, actor: 'human', operationId: randomUUID(),
      baseRevision: revision, mutation: { type: 'command', command } })).toMatchObject({ status: 'applied' })
  }
  const manual = html.replace('合奏厅', '露天音乐会')
  await human(manual)
  const before = session.read(), multi = mode === 'multi' || mode === 'multi-conflict' || mode === 'imported'
  const fields = (multi ? ['right', 'left'] : ['right']).map(id => {
    const start = manual.indexOf('试听', manual.indexOf('id="' + id + '"'))
    return courseAuthorFieldTarget(surfaceId, { instanceId, kind: 'text', initialValue: '试听', authorKey: id,
      sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' },
      bindingStatus: 'bound', binding: { kind: 'dom', baseline: '试听', textIndex: 0,
        path: [{ tag: 'body', index: 1 }, { tag: 'button', index: id === 'right' ? 2 : 1, attributes: { id, class: 'seat' } }] } })
  })
  const sourceEdit = mode === 'source' || mode === 'try'
  const handoff = mode !== 'draft' && !sourceEdit && mode !== 'multi'
  const independent = manual.replace('露天音乐会', '湖畔露天音乐会')
  const late = manual.replace('id="right">试听', 'id="right">现场体验')
  // Move the old, uniquely matching source into a comment. A stale literal patch
  // would succeed against the comment and style a button whose text it never changed.
  const oldButton = '<button class="seat" id="right">试听</button>'
  const move = { old: oldButton, new: '<!--' + oldButton + '-->' + oldButton.replace('试听', '现场体验') }
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    const calls = []
    if (!turn++) {
      const brief = String(request.messages.find(m => String(m.content).includes('"webEntry"'))?.content)
      const [ref] = JSON.parse(brief.slice(brief.indexOf('[')))
      const objects = ref.selection.filter((item: { kind: string }) => item.kind === 'course-instance')
      expect(JSON.stringify(request.tools?.find(t => t.name === 'project.apply')?.inputSchema), brief).toContain('"selected"')
      if (mode === 'conflict' || mode === 'multi-conflict') await human(late)
      if (mode === 'multi' || mode === 'imported') await human(independent)
      if (mode === 'moved') calls.push({ id: 'move', name: 'project.apply',
        argumentsText: JSON.stringify({ path: ref.selection[0].focus.element.path, edits: [move] }) })
      expect(request.tools?.filter(t => t.name.startsWith('view.'))).toEqual([])
      const edit = sourceEdit ? { path: ref.selection[0].focus.element.path, edits: [{ old: 'disabled=true', new: 'hidden=true' }] }
        // Handles, not selection order or duplicate labels, determine each destination.
        : multi ? { selected: [{ ...selected, text: '试听左声道', target: objects[1].writableTarget },
          { ...selected, text: '试听右声道', target: objects[0].writableTarget }] } : { selected }
      calls.push({ id: 'edit', name: 'project.apply', argumentsText: JSON.stringify({ ...edit, ...(!handoff && mode !== 'try' && { finish: true }) }) })
      if (handoff) calls.push({ id: 'deliver', name: 'workflow', argumentsText: JSON.stringify({
        action: 'start', delivery: { target: ref.target, saveAs: '公演.glx' } }) })
    } else if (mode === 'try') {
      const previews = request.tools?.filter(t => t.name.startsWith('view.'))
      expect(previews?.map(t => t.name)).toEqual(['view.observe'])
      expect(previews?.[0]?.inputSchema).toMatchObject({
        anyOf: [{ required: ['target'] }, { required: ['path'] }],
      })
    } else if (mode === 'moved') {
      const reply = request.messages.find(m => m.role === 'tool' && m.tool_call_id === 'edit')
      expect(JSON.parse(String(reply?.content))).toMatchObject({ kind: 'error', code: 'target-conflict' })
    }
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
      actualModel: selection.model, nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '以已返回的结果为准。', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const checked: [string | string[], number, number][] = []
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider,
    runs: new ExecutionRunStore(join(dir, 'runs')), events: new ExecutionEventStore({ directory: join(dir, 'events') }),
    checkProgramLayout: async request => {
      checked.push([request.selector, request.before.revision, request.after.revision])
      return { status: 'measured', viewports: [], issues: mode === 'overlap' ? ['窄屏文字遮挡'] : [] }
    },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }) })
  onTestFinished(() => engine.shutdown())
  const started = await engine.start({ conversationId: mode, taskId: mode, selection, permission: 'workspace', workspaceRoot,
    instruction: sourceEdit ? '点击时把按钮隐藏。' :
      (multi ? '仅选中的两个按钮分别写试听左声道和试听右声道，统一为青色。' : '只调整这个按钮的文字和样式，保留标题。') + (handoff ? '另存为公演.glx。' : ''),
    documents: [{ documentId, epoch, revision: before.revision,
      selection: mode === 'imported' ? [{ kind: 'course-surface', surfaceId }, ...fields] : fields,
      writable: multi ? [{ kind: 'document' }] : [{ kind: 'document' }, ...fields] }] })
  const ended = await engine.wait(started.runId)
  expect(ended.failure).toBeUndefined()
  if (mode === 'conflict' || mode === 'multi-conflict' || mode === 'moved' || mode === 'overlap') {
    expect(ended.tools.find(t => t.call.name === 'workflow')?.result).toMatchObject({ kind: 'error' })
    expect(ended.tools.some(t => t.call.name === 'file.save')).toBe(false)
    expect(await readdir(workspaceRoot)).toEqual([])
    if (mode !== 'overlap') {
      if (mode === 'moved') {
        expect(ended.requests).toHaveLength(2)
        expect(ended.tools[0]?.result).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
      }
      expect(ended.tools.find(t => t.providerCallId === 'edit')?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
      expect(source()).toBe(mode === 'moved' ? manual.replace(move.old, move.new) : late)
      expect(session.read().undoDepth).toBe(before.undoDepth + 1)
      expect(checked).toEqual([])
    } else {
      expect(ended.tools[0]?.result).toMatchObject({ kind: 'read', data: { commit: 'committed',
        verification: { layout: { issues: ['窄屏文字遮挡'] } } } })
      expect(source()).toContain('开始体验')
      expect(session.read().undoDepth).toBe(before.undoDepth + 1)
    }
    return
  }
  expect(ended.status, JSON.stringify(ended.tools)).toBe('completed')
  expect(ended.requests).toHaveLength(mode === 'try' ? 2 : 1)
  expect(ended.tools.map(t => t.call.name)).toEqual(handoff ? ['project.apply', 'workflow', 'file.save'] : ['project.apply'])
  expect(session.read().undoDepth).toBe(before.undoDepth + (multi ? 2 : 1))
  if (sourceEdit) {
    expect(source()).toBe(manual.replace('disabled=true', 'hidden=true'))
    expect(checked).toEqual([])
    return
  }
  const changed = source()
  if (multi) {
    expect(changed).toContain('<h1>湖畔露天音乐会</h1><button class="seat" id="left">试听左声道</button><button class="seat" id="right">试听右声道</button>')
    expect(changed).toContain('<button class="seat" id="back">试听</button>')
    expect(changed).toMatch(/#left\s*\{\s*color:\s*teal/)
    expect(changed.match(/data-guoling-local/g)).toHaveLength(2)
  } else expect(changed).toContain('<h1>露天音乐会</h1><button class="seat" id="left">试听</button><button class="seat" id="right">开始体验</button>')
  expect(changed).toContain("document.getElementById('right').onclick=e=>e.target.disabled=true")
  expect(changed).toMatch(/#right\s*\{\s*color:\s*teal/)
  expect(changed).toContain('olive')
  expect(changed).toContain('600px')
  const beforeRevision = before.revision + (multi ? 1 : 0)
  expect(checked).toEqual([[multi ? ['#right', '#left'] : '#right', beforeRevision, beforeRevision + 1]])
  expect(ended.tools[0]?.result).toMatchObject({ kind: 'read', data: { commit: 'committed', verification: {
    source: { beforeRevision, revision: beforeRevision + 1, selectedText: multi ? ['试听右声道', '试听左声道'] : [selected.text],
      unchanged: expect.arrayContaining(['标题源码', '脚本源码', '未选同标签元素源码']) }, layout: { status: 'measured' } } } })
  if (handoff) {
    const recipient = new DocumentHostService(join(dir, 'recipient'))
    expect(source(await recipient.open(join(workspaceRoot, '公演.glx')))).toBe(changed)
  } else {
    expect(await readdir(workspaceRoot)).toEqual([])
    for (const type of ['undo', 'redo'] as const) {
      expect(await host.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, actor: 'human',
        operationId: randomUUID(), mutation: { type } })).toMatchObject({ status: 'applied' })
      expect(source()).toBe(type === 'undo' ? multi ? independent : manual : changed)
    }
  }
}, 20_000)
