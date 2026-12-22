// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { executionContextToolProfile } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ordinaryPage } from '../../src/main/workbench/execution/ordinaryReply'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { captureDocumentReference, captureSelection, selectionReference, workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { glxPageSelections } from '../../src/shared/workbench/executionDesktop'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createNamedSelectionFixture, sceneTarget } from '../helpers/g20NamedSelectionFixture'

const documentId = 'focus-context-document'
const directories: string[] = []
const snapshot = (revision: number, source = 'before focused after'): DocumentSnapshot => ({
  documentId, epoch: 'focus-context-epoch', revision, model: new MarkdownDriver().load(new TextEncoder().encode(source)),
  binding: { kind: 'untitled', suggestedName: 'focused.md' }, dirty: true, saving: false, recoverable: true, undoDepth: 1, redoDepth: 0,
})

afterEach(async () => {
  workbenchSelection.closeDocument(documentId)
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

it.each([false, true])('retains the captured focus revision when draining input advances the document (writable=%s)', async writable => {
  const before = { ...snapshot(7), model: createNamedSelectionFixture() }
  const captured = captureSelection(before, [sceneTarget('first')], '选中原件')
  workbenchSelection.setManual(documentId, captured)
  const current = structuredClone(before)
  current.revision = 8
  current.model.resources.assets['first.html'] = Buffer.from('<p>人工输入正文</p>')
  const reference = captureDocumentReference(current, writable)
  expect(reference).toEqual({ documentId, epoch: before.epoch, revision: 7,
    selection: captured.targets, writable: writable ? [{ kind: 'document' }] : [] })
  expect(reference.selection).not.toBe(captured.targets)
})

it('keeps the original focus while preparation drains input and the user selects elsewhere', async () => {
  const before = snapshot(7)
  const captured = captureSelection(before, [{ kind: 'markdown-range', from: 7, to: 14 }], 'focused')
  workbenchSelection.setManual(documentId, captured)
  let complete!: (value: DocumentSnapshot) => void
  const preparing = new Promise<DocumentSnapshot>(resolve => { complete = resolve })
  const original = workbenchSelection.getManual(documentId)
  const pending = preparing.then(value => captureDocumentReference(value, true, original))
  const after = snapshot(8, 'human prefix before focused after')
  const later = captureSelection(after, [{ kind: 'markdown-range', from: 0, to: 5 }], 'human')
  workbenchSelection.setManual(documentId, later)
  complete(after)

  expect(await pending).toMatchObject({ revision: before.revision, selection: captured.targets, writable: [{ kind: 'document' }] })
  expect(workbenchSelection.getManual(documentId)).toEqual(later)
})

it('keeps the same minimal focus independently of an explicit write restriction or read-only authority', () => {
  const captured = captureSelection(snapshot(7), [{ kind: 'markdown-range', from: 7, to: 14 }], 'focused')
  const ordinary = selectionReference(captured, true)
  const restricted = selectionReference(captured, true, true)
  const readOnly = selectionReference(captured, false, true)

  expect(ordinary.selection).toEqual(captured.targets)
  expect(restricted.selection).toEqual(ordinary.selection)
  expect(readOnly.selection).toEqual(ordinary.selection)
  expect(ordinary.writable).toEqual([{ kind: 'document' }])
  expect(restricted.writable).toEqual(captured.targets)
  expect(readOnly.writable).toEqual([])
})

it('chooses disclosure from the actual GLX context without changing the write grant', () => {
  const target = sceneTarget('first')
  for (const writable of [[], [{ kind: 'document' as const }], [target]]) {
    const input = { documents: [{ documentId, writable, selection: [target], glxSelection: { pageId: 'start', blockIds: ['first'] } }] }
    const before = structuredClone(input)
    expect(executionContextToolProfile(input)).toBe('glx')
    expect(input).toEqual(before)
  }
  expect(executionContextToolProfile({ documents: [{ documentId, writable: [], selection: [{ kind: 'markdown-range', from: 1, to: 4 }] }] })).toBe('text')
})

it('classifies real text and image fields equally for selection and bound output', () => {
  const cases: { target: NonNullable<ExecutionStart['contentOutput']>['target']; profile: 'text' | 'content-edit' }[] = [
    { target: { kind: 'html-author-field', authorKey: 'title', field: 'text', record: { kind: 'text',
      binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], baseline: '标题' }, overrides: {} } }, profile: 'text' },
    { target: { kind: 'html-author-field', authorKey: 'image', field: 'src', record: { kind: 'image',
      binding: { kind: 'dom', path: [{ tag: 'img', index: 0 }], baseline: 'image.png' }, overrides: {} } }, profile: 'content-edit' },
    { target: { kind: 'markdown-range', from: 1, to: 4 }, profile: 'text' },
    { target: { kind: 'text-selection', fragments: [{ target: { kind: 'markdown-range', from: 1, to: 4 } }] }, profile: 'text' },
  ]
  for (const { target, profile } of cases) for (const writable of [[], [{ kind: 'document' as const }], [target]]) {
    const selection: Pick<ExecutionStart, 'documents' | 'contentOutput'> = { documents: [{ documentId, writable, selection: [target] }] }
    const output: Pick<ExecutionStart, 'documents' | 'contentOutput'> = {
      documents: [{ documentId, writable, selection: [{ kind: 'document' }] }], contentOutput: { kind: 'content', documentId, target } }
    for (const input of [selection, output]) {
      const before = structuredClone(input)
      expect(executionContextToolProfile(input)).toBe(profile)
      expect(input).toEqual(before)
    }
  }
})

it('keeps untyped documents general and explicit pages, blocks and multiple references in GLX', () => {
  const object = sceneTarget('first'), page = { kind: 'course-surface' as const, surfaceId: 'start' }
  for (const selection of [undefined, [{ kind: 'document' as const }]]) {
    expect(executionContextToolProfile({ documents: [{ documentId, writable: [{ kind: 'document' }], selection }] })).toBe('general')
  }
  for (const selection of [[page], [object, sceneTarget('common')]]) {
    expect(executionContextToolProfile({ documents: [{ documentId, writable: [{ kind: 'document' }], selection }] }, ['glx-v2'])).toBe('glx')
  }
  expect(executionContextToolProfile({ documents: [
    { documentId, writable: [], selection: [object] }, { documentId: 'reference-document', writable: [] },
  ] }, ['glx-v2', 'text'])).toBe('glx')
})

it('groups a focus with its own page without merging independent pages or broadening a state scope', () => {
  const object = sceneTarget('first', 'a')
  const page = { kind: 'course-surface' as const, surfaceId: 'start', stateId: 'a' }
  for (const selection of [[page, object], [object, page]]) {
    expect(glxPageSelections({ selection })).toEqual([{ pageId: 'start', blockIds: ['first'] }])
  }
  expect(glxPageSelections({ selection: [object, { ...page, surfaceId: 'other' }] })).toEqual([
    { pageId: 'start', blockIds: ['first'] }, { pageId: 'other', blockIds: [] },
  ])
  for (const [focus, profile] of [[page, 'glx-page'], [{ ...page, stateId: 'b' }, 'glx']] as const) {
    const input = { documents: [{ documentId, writable: [page], selection: [focus] }] }
    const before = structuredClone(input)
    expect(executionContextToolProfile(input)).toBe(profile)
    expect(input).toEqual(before)
  }
})

it.each(['object', 'object-with-page', 'read-only', 'code-edit', 'unplaced', 'whole'] as const)('passes a %s focus to the model with explicit workspace and project reads', async focus => {
  const directory = await mkdtemp(path.join(tmpdir(), 'canvas-focus-context-'))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const oldText = "root.style.setProperty('--caption-motion', '0px')"
  const newText = "root.style.setProperty('--caption-motion', '12px')"
  const source = '<p id="caption">Editable kinetic caption</p><script>const root=document.querySelector("#caption");' + oldText + '</script>'
  const unplaced = focus === 'unplaced', readOnly = focus === 'read-only' || unplaced
  const selectedPath = unplaced ? '原件/C.html' : 'selected.html'
  const initial = await host.createGlx(createGlxModel({ title: '选中对象', entry: 'page.html', files: {
    'page.html': Buffer.from('<h1>页面</h1>'), 'selected.html': Buffer.from(source),
    ...(unplaced && { [selectedPath]: Buffer.from('<p>未放置</p>') }),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ states: [], cameras: [],
      blocks: [{ id: 'focused', path: 'selected.html', pageId: 'start', frame: { x: 10, y: 20, w: 400, h: 150, z: 1 } }] })),
  } }))
  await writeFile(path.join(directory, 'reference.txt'), 'Explicit related file context')
  const captured = captureSelection(initial, [unplaced ? { kind: 'source-asset', path: selectedPath } : sceneTarget('focused')], '所选对象')
  const reference = selectionReference(captured, !readOnly)
  if (focus === 'whole') delete reference.selection
  if (focus === 'object') reference.canvasPoint = { surfaceId: 'start', stateId: null, epoch: initial.epoch, revision: initial.revision,
    x: 27, y: 31, rendered: '选中词段' }
  if (focus === 'object-with-page') reference.selection!.unshift({ kind: 'course-surface', surfaceId: 'start' })
  const [glxSelection] = glxPageSelections(reference)
  const documents = [{ ...reference, ...(glxSelection && { glxSelection }) }]
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length
    requests.push(structuredClone(request))
    const call = index === 0 ? { name: 'file.read', input: { source: 'project', path: selectedPath } }
      : index === 1 ? { name: 'file.read', input: { path: 'reference.txt' } }
        : index === 2 && focus === 'code-edit' ? { name: 'file.patch', input: { source: 'project', path: 'selected.html', oldText, newText } } : undefined
    const toolCalls = call ? [{ id: `focus-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    const completed: Extract<ModelEvent, { type: 'response.completed' }> = { type: 'response.completed', requestId: request.requestId,
      sequence: 1, actualModel: 'fixture', responseId: `focus-${index}`, nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: call ? '' : '已核对所选对象及显式读取的关联资料。', ...(call ? { tool_calls: toolCalls.map(value => ({
        id: value.id, type: 'function' as const, function: { name: value.name, arguments: value.argumentsText } })) } : {}) } }
    yield completed
  } }
  const model: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  try {
    const instruction = focus === 'code-edit' ? '仅调整所选网页块的代码动效，保留正文' : '核对所选网页块和 reference.txt，保留当前稿'
    const started = await engine.start({ conversationId: 'focused', taskId: 'focused', instruction,
      selection: model, documents, workspaceRoot: directory, permission: readOnly ? 'read-only' : 'workspace' })
    const run = await engine.wait(started.runId)
    expect(run.status, JSON.stringify(run.failure)).toBe('completed')
    expect(requests).toHaveLength(focus === 'code-edit' ? 4 : 3)
    const first = requests[0].messages.map(message => String(message.content)).join('\n')
    if (unplaced) {
      expect(first).toContain('"originals":["原件/C.html"]')
      expect(first).not.toContain('"pageId":"start"')
      const inline = await ordinaryPage({ conversationId: 'focused', taskId: 'focused', instruction, documents, permission: 'read-only',
        selection: model, selectionSource: { role: 'conversation', reason: 'test' },
        inputContext: { id: 's', capturedAt: 0, instruction, context: [], attachments: [] } }, initial, 'test', { registry: host.registry })
      expect(inline?.files.map(file => file.path)).toEqual([selectedPath])
      expect(inline?.material).toContain('<p>未放置</p>')
    } else if (focus === 'whole') {
      expect(first).toContain('"pages":[{"id":"start"')
      expect(first).not.toContain('"pageId":"start"')
      expect(first).not.toContain(selectedPath)
    } else expect(first).toContain('"selection":["focused"]')
    if (focus === 'object') expect(first).toContain('"rendered":"选中词段"')
    if (focus !== 'whole') expect(first).toContain(selectedPath)
    for (const request of requests) {
      const names = request.tools!.map(tool => tool.name)
      expect(names).toContain('file.read')
      expect(names.includes('project.edit')).toBe(!readOnly)
    }
    expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { content: unplaced ? '<p>未放置</p>' : source } })
    expect(JSON.stringify(run.tools[1].result)).toContain('Explicit related file context')
    expect(run.input.documents).toMatchObject(documents)
    expect(run.input.contentOutput).toBeUndefined()
    const after = await host.internalAPI.read(initial.documentId)
    if (focus === 'code-edit') {
      expect(run.tools[2].result).toMatchObject({ kind: 'read', data: { path: 'selected.html', status: 'applied' } })
      expect(after.revision).toBe(initial.revision + 1)
      expect(after.undoDepth).toBe(initial.undoDepth + 1)
      const project = modelToProjectData(after.model)
      expect(project.canvas).toEqual(modelToProjectData(initial.model).canvas)
      expect(project.files['selected.html']).toBe(source.replace(oldText, newText))
      expect(project.files['page.html']).toBe('<h1>页面</h1>')
    } else {
      for (const key of ['documentId', 'epoch', 'revision', 'model', 'binding', 'dirty', 'undoDepth', 'redoDepth'] as const)
        expect(after[key], key).toEqual(initial[key])
    }
  } finally { await closeTestDocuments(host) }
})
