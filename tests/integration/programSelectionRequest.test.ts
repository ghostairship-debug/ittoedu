// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { splitComposerReferences } from '../../src/renderer/workbench/composerReferences'
import { captureCourseAuthorFields, captureDocumentReference } from '../../src/renderer/workbench/SelectionContextController'
import type { ComponentAuthorField } from '../../src/shared/contracts/component-platform/runtime'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
const html = `<style>.caption{color:green}</style>
<h1>春日徒步</h1><button id="east" class="caption">出发</button><button id="west" class="caption">出发</button>
<script>document.getElementById("west").onclick=vote</script>
<footer>下一次集合安排</footer>`
function field(id: string, index: number): ComponentAuthorField {
  const start = html.indexOf('出发', html.indexOf('id="' + id + '"'))
  return { kind: 'text', initialValue: '出发', authorKey: id, bindingStatus: 'bound',
    sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' },
    binding: { kind: 'dom', baseline: '出发', textIndex: 0, path: [{ tag: 'body', index: 1 },
      { tag: 'button', index, attributes: { id, class: 'caption' } }] } }
}
const routed = html + `<script>
const pages=[{id:"a",title:"集合"},{id:"c",title:"归队"},{id:"b",title:"小溪"}]
let at=0, people=1
function go(i){ if(people<2) return; at=i }
const next=()=>go(at+1), fixed=()=>go(2), view=()=>pages[at]
</script>`
it.each(['dynamic', 'dynamic-conflict', 'text', 'style', 'named', 'resumed', 'routes', 'changed', 'removePage', 'embedded', 'review', 'readonly'] as const)('uses the current program for the first request (%s)', async mode => {
  const review = mode === 'review' || mode === 'readonly'
  const root = await mkdtemp(join(tmpdir(), 'program-focus-'))
  await loadBuiltinComponentSource('guoling.html-program')
  const host = new DocumentHostService(join(root, 'documents'))
  const project = createBlankProgramProject(), rootId = project.rootIds[0]!
  const instanceId = mode === 'embedded' ? 'guide' : rootId
  if (mode === 'embedded') {
    const outer = project.instances[rootId]!
    outer.data = { html: routed.replace('people<2', 'people<8') }
    outer.childIds = [instanceId]
    project.instances[instanceId] = { id: instanceId, definitionId: outer.definitionId, data: {},
      frame: { transform: [1, 0, 0, 1, 10, 10], width: 350, height: 300 } }
  }
  const structural = mode === 'routes' || mode === 'changed' || mode === 'removePage' || mode === 'embedded'
  const dynamic = mode === 'dynamic' || mode === 'dynamic-conflict'
  const rendered = html.replace('class="caption">出发</button>\n', 'class="caption"></button>\n')
    .replace('.onclick=vote', '.textContent="出发"')
  project.instances[instanceId]!.data = { html: structural ? routed : dynamic ? rendered : html }
  const snapshot = await host.internalAPI.create({ kind: 'course-v10', project, resources: { components: {}, assets: {} } }, '徒步.glx')
  const named = mode === 'named' || mode === 'resumed'
  const manual = named || mode === 'routes' || mode === 'removePage' ? null : captureCourseAuthorFields(snapshot, rootId,
    { instanceId, fields: mode === 'style' ? [field('east', 1), field('west', 2)] : dynamic ? [{ ...field('west', 2), sourceRegion: undefined }] : [field('west', 2)] })
  const chips = splitComposerReferences([captureDocumentReference(snapshot, true, null, manual)])
  expect(chips[0]?.selection).toBeUndefined()
  const session = host.registry.get(snapshot.documentId)
  const refs = await Promise.all(chips.map(chip => continueDocumentTargets(session, chip, new Set())))
  const targets = refs.flatMap(chip => chip.selection ?? [])
  let turn = 0
  let interrupted = mode === 'resumed'
  const provider: ModelProvider = { async *stream(request) {
    if (interrupted) {
      interrupted = false
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture',
        responseId: request.requestId, nativeResponse: {}, finishReason: 'stop', toolCalls: [],
        assistant: { role: 'assistant', content: '标题还没改。' } }
      return
    }
    const names = request.tools?.map(tool => tool.name)
    if (review) {
      expect(names).toContain('project.read')
      expect(names).not.toContain('project.apply')
      expect(names).not.toContain('workflow')
    } else expect(names).toEqual(expect.arrayContaining(['project.read', 'project.apply', 'workflow']))
    expect(names).not.toContain('project.list')
    const payload = request.messages.find(message => String(message.content).includes('"webEntry"'))
    const text = String(payload?.content)
    expect(text).not.toContain('下一次集合安排')
    const [ref] = JSON.parse(text.slice(text.indexOf('[')))
    if (!turn) {
      expect(ref.dirty).toBe(session.read().dirty)
      expect(request.messages[0]?.content).not.toContain('当前稿含未保存的手改')
    }
    let input
    if (structural) {
      if (mode === 'embedded') {
        expect(ref.webEntry.path).toMatch(/\.content\.html$/)
        expect(ref.selection.at(-1).focus.element.path).toBe(ref.webEntry.path)
      }
      expect(ref.routes.pages.map((page: { id: string }) => page.id)).toEqual(['a', 'c', 'b'])
      expect(ref.routes.fixed[0].target).toBe('b')
      const { key, value } = ref.routes.conditions[0]
      expect(value).toBe(2)
      if (!turn && mode === 'changed') {
        const fresh = session.read()
        if (fresh.model.kind !== 'course-v10') throw new Error('Expected GLX')
        const command = captureComponentOperation(fresh.model.project, [
          { type: 'data.set', instanceId, path: ['html'], value: routed.replace('people<2', 'people<5') },
        ])
        expect(await host.internalAPI.dispatch({ documentId: fresh.documentId, epoch: fresh.epoch, actor: 'human',
          operationId: crypto.randomUUID(), baseRevision: fresh.revision, mutation: { type: 'command', command } })).toMatchObject({ status: 'applied' })
      }
      input = mode === 'removePage' ? { routes: [{ kind: 'delete', id: 'b', redirect: 'a' }], finish: true }
        : { routes: [{ kind: 'condition', key, value: 3 }], finish: true }
    } else if (named) {
      expect(ref.related[0]).toMatchObject({ path: 'entry.html', text: expect.stringContaining('春日徒步') })
      input = { path: ref.related[0].path, edits: [{ old: '春日徒步', new: '春日郊游' }], finish: true }
    } else if (dynamic) {
      const original = ref.selection.at(-1)
      if (!turn) {
        expect(original.content.text).toBe('出发')
        input = { target: original.writableTarget, content: '启程' }
      } else if (turn === 1) {
        const reply = JSON.parse(String(request.messages.find(message => message.role === 'tool')!.content))
        expect(reply.currentText, JSON.stringify(reply)).toEqual({ writableTarget: reply.affected[0], text: '启程' })
        expect(reply.currentText.writableTarget).not.toBe(original.writableTarget)
        if (mode === 'dynamic-conflict') {
          const latest = session.read()
          if (latest.model.kind !== 'course-v10') throw new Error('Expected GLX')
          const command = captureComponentOperation(latest.model.project, [{ type: 'authoring.set', instanceId,
            path: ['records', 'west', 'overrides', 'text'], value: '现场暂缓' }])
          await host.internalAPI.dispatch({ documentId: latest.documentId, epoch: latest.epoch, actor: 'human',
            operationId: crypto.randomUUID(), baseRevision: latest.revision, mutation: { type: 'command', command } })
        }
        input = { target: reply.currentText.writableTarget, content: reply.currentText.text + '！', finish: true }
      } else {
        const conflict = JSON.parse(String(request.messages.findLast(message => message.role === 'tool')!.content))
        expect(conflict).toEqual({ kind: 'error', code: 'target-conflict', message: expect.stringMatching(/现场暂缓.*启程！/) })
      }
    } else {
      const west = ref.selection.at(-1)
      expect(west).toMatchObject({ content: { text: '出发' }, focus: { element: { path: 'entry.html',
        text: '<button id="west" class="caption">出发</button>' } } })
      if (review) {
        expect(ref.writable).toEqual([])
        expect(ref.selection.some((item: { writableTarget?: string }) => item.writableTarget)).toBe(false)
        expect(names).not.toContain('text.replace')
      } else expect(names).toContain('text.replace')
      expect(text).toContain('.caption{color:green}')
      expect(text).toContain('onclick=vote')
      input = mode === 'text' ? { target: west.writableTarget, content: '启程', finish: true }
        : { path: west.focus.element.path, edits: [{ old: '.caption{color:green}', new: '.caption{color:blue}' }] }
    }
    const calls = turn++ < (dynamic ? 2 : 1) ? [{ id: 'edit-' + turn, name: dynamic || mode === 'text' ? 'text.replace' : 'project.apply', argumentsText: JSON.stringify(input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : mode === 'dynamic-conflict' ? '保留现场暂缓。' : '已修改', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } }, serializePayload: serializeModelPayload }) })
  try {
    let started = await engine.start({ conversationId: mode, taskId: mode, selection, permission: review ? 'read-only' : 'workspace', workspaceRoot: root,
      ...(mode === 'review' && { fileContext: { references: [{ path: join(root, '说明.docx'), scope: 'file' as const, pinned: true }], openFiles: [] } }),
      instruction: dynamic ? '先把这个按钮改成启程，再在刚改的文字后加叹号，分两次撤销。' : mode === 'removePage' ? '删除小溪，指向小溪的按钮改到集合' : structural ? '保持我调过的页序，改成至少三人才能出发' :
        named ? '把春日徒步改成春日郊游' : mode === 'style' ? '把这两个按钮的字换成蓝色'
          : mode === 'review' ? '把按钮改成蓝色，等我确认再改。' : mode === 'readonly' ? '只读，检查当前网页' : '把这处改成启程',
      documents: [{ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, selection: targets,
        writable: mode === 'readonly' ? [] : [{ kind: 'document' }, ...targets] }] })
    if (mode === 'resumed') {
      const previous = await engine.wait(started.runId)
      started = await engine.resume(previous.runId, previous.input)
      expect(started.taskContinuedFrom).toBe(previous.runId)
    }
    const ended = await engine.wait(started.runId)
    if (review) {
      expect(ended.input.permission).toBe('read-only')
      expect(ended.tools[0]?.result, JSON.stringify(ended.failure)).toMatchObject({ kind: 'error' })
      expect(session.read()).toMatchObject({ revision: snapshot.revision, undoDepth: snapshot.undoDepth })
      return
    }
    expect(ended.status, JSON.stringify(ended.failure ?? ended.tools[0]?.result)).toBe(mode === 'changed' ? 'partial' : 'completed')
    if (dynamic) {
      if (mode === 'dynamic-conflict') {
        expect(ended.requests).toHaveLength(3)
        expect(ended.tools[1]?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
        expect(ended.tools[1]?.result).not.toHaveProperty('currentText')
      } else expect(ended.requests).toHaveLength(2)
      expect(ended.tools).toHaveLength(2)
      const after = session.read()
      if (after.model.kind !== 'course-v10') throw new Error('Expected GLX')
      expect(after.undoDepth).toBe(2)
      expect(after.model.project.instances[instanceId]!.authoring?.records?.west?.overrides.text).toBe(mode === 'dynamic-conflict' ? '现场暂缓' : '启程！')
      expect(after.model.project.instances[instanceId]!.data).toEqual({ html: rendered })
      return
    }
    expect(ended.tools).toHaveLength(1)
    expect(ended.requests, JSON.stringify(ended.tools[0]?.result)).toHaveLength(mode === 'style' || mode === 'changed' ? 2 : 1)
    const current = session.read()
    expect(current.undoDepth, JSON.stringify(ended.tools[0]?.result)).toBe(1)
    if (current.model.kind !== 'course-v10') throw new Error('Expected GLX')
    if (mode === 'changed') expect(ended.tools[0]?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
    if (mode === 'embedded') expect(current.model.project.instances[rootId]?.data).toEqual({ html: routed.replace('people<2', 'people<8') })
    if (mode === 'routes' || mode === 'embedded') expect(ended.tools[0]?.result).toMatchObject({ data: {
      verification: { source: { routeChanges: [expect.stringContaining('people<3')] } },
    } })
    expect(current.model.project.instances[instanceId]?.data).toMatchObject({ html: mode === 'removePage' ? routed.replace(',{id:"b",title:"小溪"}', '').replace('go(2)', 'go(0)')
      : structural ? routed.replace('people<2', mode === 'changed' ? 'people<5' : 'people<3')
      : mode === 'text' ? html.replace('class="caption">出发</button>\n', 'class="caption">启程</button>\n')
      : mode === 'style' ? html.replace('color:green', 'color:blue') : html.replace('春日徒步', '春日郊游') })
  } finally {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
