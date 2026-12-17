// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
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
it.each(['text', 'style', 'named'] as const)('prepares a writable first request for a standalone program (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'program-focus-'))
  await loadBuiltinComponentSource('guoling.html-program')
  const host = new DocumentHostService(join(root, 'documents'))
  const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
  project.instances[instanceId]!.data = { html }
  const snapshot = await host.internalAPI.create({ kind: 'course-v10', project, resources: { components: {}, assets: {} } }, '徒步.glx')
  const manual = mode === 'named' ? null : captureCourseAuthorFields(snapshot, instanceId,
    { instanceId, fields: mode === 'style' ? [field('east', 1), field('west', 2)] : [field('west', 2)] })
  const chips = splitComposerReferences([captureDocumentReference(snapshot, true, null, manual)])
  expect(chips[0]?.selection).toBeUndefined()
  const session = host.registry.get(snapshot.documentId)
  const refs = await Promise.all(chips.map(chip => continueDocumentTargets(session, chip, new Set())))
  const targets = refs.flatMap(chip => chip.selection ?? [])
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    const names = request.tools?.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['project.read', 'project.apply', 'workflow']))
    expect(names).not.toContain('project.list')
    const payload = request.messages.find(message => String(message.content).includes('"webEntry"'))
    const text = String(payload?.content)
    expect(text).not.toContain('下一次集合安排')
    const [ref] = JSON.parse(text.slice(text.indexOf('[')))
    let input
    if (mode === 'named') {
      expect(ref.related[0]).toMatchObject({ path: 'entry.html', text: expect.stringContaining('春日徒步') })
      input = { path: ref.related[0].path, edits: [{ old: '春日徒步', new: '春日郊游' }], finish: true }
    } else {
      const west = ref.selection.at(-1)
      expect(west).toMatchObject({ content: { text: '出发' }, focus: { element: { path: 'entry.html',
        text: '<button id="west" class="caption">出发</button>' } } })
      expect(names).toContain('text.replace')
      expect(text).toContain('.caption{color:green}')
      expect(text).toContain('onclick=vote')
      input = mode === 'text' ? { target: west.writableTarget, content: '启程', finish: true }
        : { path: west.focus.element.path, edits: [{ old: '.caption{color:green}', new: '.caption{color:blue}' }] }
    }
    const calls = !turn++ ? [{ id: 'edit', name: mode === 'text' ? 'text.replace' : 'project.apply', argumentsText: JSON.stringify(input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '已修改', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } }, serializePayload: serializeModelPayload }) })
  try {
    const started = await engine.start({ conversationId: mode, taskId: mode, selection, permission: 'workspace', workspaceRoot: root,
      instruction: mode === 'named' ? '把春日徒步改成春日郊游' : mode === 'style' ? '把这两个按钮的字换成蓝色' : '把这处改成启程',
      documents: [{ documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, selection: targets,
        writable: [{ kind: 'document' }, ...targets] }] })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify(ended.failure ?? ended.tools[0]?.result)).toBe('completed')
    expect(ended.tools).toHaveLength(1)
    expect(ended.requests, JSON.stringify(ended.tools[0]?.result)).toHaveLength(mode === 'style' ? 2 : 1)
    const current = session.read()
    expect(current.undoDepth, JSON.stringify(ended.tools[0]?.result)).toBe(1)
    if (current.model.kind !== 'course-v10') throw new Error('Expected GLX')
    expect(current.model.project.instances[instanceId]?.data).toMatchObject({ html: mode === 'text' ? html.replace('class="caption">出发</button>\n', 'class="caption">启程</button>\n')
      : mode === 'style' ? html.replace('color:green', 'color:blue') : html.replace('春日徒步', '春日郊游') })
  } finally {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})
