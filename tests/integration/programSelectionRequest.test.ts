// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { inspectProgramRoutes } from '../../src/shared/html/programRoutes'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { splitComposerReferences } from '../../src/renderer/workbench/composerReferences'
import { captureDocumentReference } from '../../src/renderer/workbench/SelectionContextController'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
const html = `<style>.caption{color:green}</style>
<h1>春日徒步</h1><button id="east" class="caption">出发</button><button id="west" class="caption">出发</button>
<script>document.getElementById("west").onclick=vote</script>
<footer>下一次集合安排</footer>`
const routed = html + `<script>
const pages=[{id:"a",title:"集合"},{id:"c",title:"归队"},{id:"b",title:"小溪"}]
let at=0, people=1
function go(i){ if(people<2) return; at=i }
const next=()=>go(at+1), fixed=()=>go(2), view=()=>pages[at]
</script>`
it.each(['dynamic', 'dynamic-conflict', 'text', 'style', 'named', 'resumed', 'routes', 'changed', 'removePage', 'embedded', 'review', 'readonly'] as const)('uses the current program for the first request (%s)', async mode => {
  const review = mode === 'review' || mode === 'readonly'
  const root = await mkdtemp(join(tmpdir(), 'program-focus-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const structural = mode === 'routes' || mode === 'changed' || mode === 'removePage' || mode === 'embedded'
  const dynamic = mode === 'dynamic' || mode === 'dynamic-conflict'
  const embedded = mode === 'embedded'
  const named = mode === 'named' || mode === 'resumed'
  const rendered = html.replace('class="caption">出发</button>\n', 'class="caption"></button>\n')
    .replace('.onclick=vote', '.textContent="出发"')
  const original = structural ? routed : dynamic ? rendered : html
  const path = embedded ? 'guide.html' : 'entry.html'
  const page = embedded ? routed.replace('people<2', 'people<8') : original
  const snapshot = await host.createGlx(createGlxModel({ title: '徒步', entry: 'entry.html', files: {
    'entry.html': Buffer.from(page),
    ...(embedded && {
      'guide.html': Buffer.from(original),
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [],
        blocks: [{ id: 'guide', pageId: 'start', path, frame: { x: 10, y: 10, w: 350, h: 300, z: 1 } }] })),
    }),
  } }))
  const focus = { pageId: 'start', blockIds: embedded ? ['guide'] : [] }
  const chips = splitComposerReferences([{ ...captureDocumentReference(snapshot, !review, null), glxSelection: focus }])
  expect(chips[0]?.selection).toEqual([{ kind: 'course-surface', surfaceId: 'start' }])
  const session = host.registry.get(snapshot.documentId)
  const refs = await Promise.all(chips.map(chip => continueDocumentTargets(session, chip, new Set())))
  const targets = refs.flatMap(chip => chip.selection ?? [])
  const currentSource = () => modelToProjectData(session.read().model).files[path]
  async function handEdit(source: string) {
    const { model, revision, epoch, documentId } = session.read()
    if (model.kind !== 'text' || !model.resources.glx) throw new Error('Expected GLX')
    const resources = { ...model.resources, assets: { ...model.resources.assets, [path]: Buffer.from(source) } }
    expect(await session.execute({ documentId, epoch, actor: 'human', operationId: crypto.randomUUID(), baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: model.source, resources } } })).toMatchObject({ status: 'applied' })
  }
  const west = '<button id="west" class="caption">出发</button>'
  const remove = [{ oldText: ',{id:"b",title:"小溪"}', newText: '' }, { oldText: 'go(2)', newText: 'go(0)' }]
  const patch = (oldText: string, newText: string) => ({ oldText, newText })
  const edits = mode === 'removePage' ? remove : structural ? [patch('people<2', 'people<3')]
    : dynamic ? [patch('.textContent="出发"', '.textContent="启程"')]
    : mode === 'text' ? [patch(west, west.replace('出发', '启程'))]
    : named ? [patch('春日徒步', '春日郊游')] : [patch('.caption{color:green}', '.caption{color:blue}')]
  let turn = 0
  let interrupted = mode === 'resumed'
  const provider: ModelProvider = { async *stream(request) {
    const names = request.tools?.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['file.read', 'file.patch']))
    expect(names?.includes('project.edit')).toBe(!review)
    expect(names).not.toContain('text.replace')
    expect(names).not.toContain('workflow')
    const text = request.messages.map(message => String(message.content)).join('\n')
    expect(text).toContain(path)
    if (!turn && mode !== 'review' && (mode !== 'resumed' || interrupted)) {
      expect(text).toContain('春日徒步')
      expect(text).toContain('.caption{color:green}')
      if (!dynamic) expect(text).toContain('onclick=vote')
      if (structural) {
        expect(text).toContain('people<2')
        if (embedded) expect(text).toContain('people<8')
        const routes = inspectProgramRoutes(String(currentSource()), 'html')
        expect(routes?.pages.map(item => item.id)).toEqual(['a', 'c', 'b'])
        expect(routes?.fixed[0].target).toBe('b')
        expect(routes?.conditions[0].value).toBe(2)
      }
    }
    if (interrupted) {
      interrupted = false
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture',
        responseId: request.requestId, nativeResponse: {}, finishReason: 'stop', toolCalls: [],
        assistant: { role: 'assistant', content: '标题还没改。' } }
      return
    }
    if (turn === 0 && mode === 'changed') await handEdit(original.replace('people<2', 'people<5'))
    let input: object = { source: 'project', path, edits }
    if (turn === 1 && dynamic) {
      expect(currentSource()).toContain('.textContent="启程"')
      const receipt = JSON.parse(String(request.messages.findLast(message => message.role === 'tool')!.content))
      expect(receipt.data).toMatchObject({ path, revision: session.read().revision, version: expect.any(String) })
      if (mode === 'dynamic-conflict') await handEdit(rendered.replace('.textContent="出发"', '.textContent="现场暂缓"'))
      input = { source: 'project', path, expectedVersion: receipt.data.version, ...patch('.textContent="启程"', '.textContent="启程！"') }
    }
    const calls = turn++ < (dynamic ? 2 : 1) ? [{ id: 'edit-' + turn, name: 'file.patch', argumentsText: JSON.stringify(input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : review || mode === 'changed' || mode === 'dynamic-conflict' ? '保留当前稿。' : '已修改',
        ...(calls.length ? { tool_calls: calls.map(call => ({
          id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } }, serializePayload: serializeModelPayload }) })
  try {
    const instruction = dynamic ? '先把这个按钮改成启程，再在刚改的文字后加叹号，分两次撤销。'
      : mode === 'removePage' ? '删除小溪，指向小溪的按钮改到集合' : structural ? '保持我调过的页序，改成至少三人才能出发'
      : named ? '把春日徒步改成春日郊游' : mode === 'style' ? '把这两个按钮的字换成蓝色'
      : mode === 'review' ? '把按钮改成蓝色，等我确认再改。' : mode === 'readonly' ? '只读，检查当前网页' : '把西侧按钮改成启程'
    let started = await engine.start({ conversationId: mode, taskId: mode, selection, permission: review ? 'read-only' : 'workspace', workspaceRoot: root,
      ...(mode === 'review' && { fileContext: { references: [{ path: join(root, '说明.docx'), scope: 'file' as const, pinned: true }], openFiles: [] } }),
      instruction, inputContext: { id: mode, instruction, capturedAt: Date.now(), context: [], attachments: [] },
      selectionSource: { role: 'conversation', reason: 'fixture' },
      documents: [{ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, selection: targets,
        glxSelection: focus, writable: mode === 'readonly' ? [] : [{ kind: 'document' }] }] })
    if (mode === 'resumed') {
      const previous = await engine.wait(started.runId)
      started = await engine.resume(previous.runId, previous.input)
      expect(started.taskContinuedFrom).toBe(previous.runId)
    }
    const ended = await engine.wait(started.runId)
    if (review) {
      expect(ended.input.permission).toBe('read-only')
      expect(ended.tools.find(tool => tool.call.name === 'file.patch')?.result,
        JSON.stringify(ended.failure)).toMatchObject({ kind: 'read', data: { status: 'not-started', applied: false } })
      expect(currentSource()).toBe(original)
      expect(session.read()).toMatchObject({ revision: snapshot.revision, undoDepth: snapshot.undoDepth })
      return
    }
    // The second dynamic step can conflict after the first edit was committed.
    expect(ended.status, JSON.stringify(ended.failure ?? ended.tools.map(tool => tool.result))).toBe(mode === 'changed' ? 'partial' : 'completed')
    expect(ended.tools).toHaveLength(dynamic ? 2 : 1)
    expect(ended.requests).toHaveLength(dynamic ? 3 : 2)
    const current = session.read()
    if (dynamic) {
      if (mode === 'dynamic-conflict') {
        expect(ended.tools[1]?.result).toMatchObject({ kind: 'error', code: 'version-conflict' })
        expect(ended.tools[1]?.result).not.toHaveProperty('currentText')
        expect(ended.tools[1]?.call.input).toMatchObject({ newText: '.textContent="启程！"' })
      }
      expect(current.undoDepth).toBe(2)
      expect(currentSource()).toBe(rendered.replace('.textContent="出发"', mode === 'dynamic-conflict' ? '.textContent="现场暂缓"' : '.textContent="启程！"'))
      return
    }
    expect(current.undoDepth).toBe(1)
    if (mode === 'changed') expect(ended.tools[0]?.result).toMatchObject({ kind: 'error', code: 'patch-conflict' })
    if (embedded) expect(modelToProjectData(current.model).files['entry.html']).toBe(page)
    if (mode === 'routes' || embedded) expect(ended.tools[0]?.result).toMatchObject({ data: {
      verification: { source: { routeChanges: [expect.stringContaining('people<3')] } },
    } })
    expect(currentSource()).toBe(mode === 'removePage' ? routed.replace(',{id:"b",title:"小溪"}', '').replace('go(2)', 'go(0)')
      : structural ? routed.replace('people<2', mode === 'changed' ? 'people<5' : 'people<3')
      : mode === 'text' ? html.replace(west, west.replace('出发', '启程'))
      : mode === 'style' ? html.replace('color:green', 'color:blue') : html.replace('春日徒步', '春日郊游'))
  } finally {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
