// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { parse, serializeOuter } from 'parse5'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { textComponentHtml } from '../../src/components/text/render'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { createComponentContainerInstance, type ComponentEdit, type JsonValue } from '../../src/shared/contracts/component-platform'
import type { ToolResult } from '../../src/shared/workbench/tools'

vi.mock('parse5', async importOriginal => {
  const actual = await importOriginal<typeof import('parse5')>()
  return { ...actual, parse: vi.fn(actual.parse), serializeOuter: vi.fn(actual.serializeOuter) }
})
vi.mock('../../src/components/text/render', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/components/text/render')>()
  return { ...actual, textComponentHtml: vi.fn(actual.textComponentHtml) }
})
afterEach(() => vi.clearAllMocks())

type Entry = { path: string; type: string; name?: string; target?: string; content?: string; summary?: string }
type Listing = { files: Entry[]; nextOffset?: number }
const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value))
const frame = () => ({ width: 300, height: 120, transform: [1, 0, 0, 1, 20, 40] as [number, number, number, number, number, number] })
function data<T>(result: ToolResult): T {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected a public project file receipt')
  return result.data as T
}

async function fixture(projectable = false) {
  const project = createBlankCourseProjectV10('Object names'), rootId = project.rootIds[0]
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  const addText = (id: string, name?: string) => { project.instances[id] = { id, definitionId: TEXT_DEFINITION.id,
    ...(name === undefined ? {} : { name }), data: asJson(createTextComponentData(id + '正文')), frame: frame() } }
  addText('heading', '人工标题'); addText('other-text', '人工正文')
  if (projectable) project.instances[rootId].childIds = ['heading', 'other-text']
  else {
    project.definitions.group = { id: 'group', title: '编组', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
    project.definitions[HTML_PROGRAM_DEFINITION.id] = structuredClone(HTML_PROGRAM_DEFINITION)
    project.instances.group = { id: 'group', definitionId: 'group', name: '数据概览区', data: {}, childIds: ['heading'], frame: frame() }
    project.instances.unnamed = { id: 'unnamed', definitionId: 'group', data: {}, frame: frame() }
    project.instances.panel = createComponentContainerInstance({ id: 'panel', kind: 'slide', title: '嵌套观察区', childIds: ['other-text'],
      designSize: { width: 600, height: 400 } }, project.instances[rootId].definitionId)
    project.instances.program = { id: 'program', definitionId: HTML_PROGRAM_DEFINITION.id, name: '互动与反馈区', frame: frame(),
      data: { html: '<section><h2>可编辑程序正文</h2><p>本段不进入目录正文</p></section>' } }
    addText('global-note', '全局人工说明'); project.global.overlay = ['global-note']
    project.instances[rootId].childIds = ['group', 'unnamed', 'panel', 'program']
  }
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('No save requested by name observation') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'names.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async source() { throw new Error('No external source needed') }, async apply() { throw new Error('Name reads must not invoke content adoption') },
  } })
  const runId = 'object-names'
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const call = (name: string, input: Record<string, unknown> = {}) => gateway.execute(runId, randomUUID(), { name, input })
  const snapshot = () => {
    const current = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected formal GLX state')
    return { ...current, model: current.model }
  }
  const files = () => componentProjectFiles(snapshot().model.project, snapshot().model.resources)
  const primary = (id: string) => files().find(file => file.target?.kind === 'instance' && file.target.instanceId === id
    && !file.binding && (file.kind === 'html' || file.kind === 'data'))!
  const container = () => files().find(file => file.kind === 'structure' && file.target?.kind === 'container'
    && file.target.container.kind === 'instance' && file.target.container.instanceId === 'panel')!
  const page = () => files().find(file => file.kind === 'structure' && file.target?.kind === 'container'
    && file.target.container.kind === 'surface' && file.target.container.surfaceId === rootId)!
  const list = async () => {
    const files: Entry[] = []; let offset = 0
    for (;;) {
      const listing = data<Listing>(await call('file.list', { source: 'project', offset, limit: 1000 })); files.push(...listing.files)
      if (listing.nextOffset === undefined) return files
      offset = listing.nextOffset
    }
  }
  const read = async (path: string) => data<Entry>(await call('file.read', { source: 'project', path, full: true }))
  const human = async (edits: ComponentEdit[]) => {
    const current = snapshot()
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(current.model.project, edits) } }))
      .toMatchObject({ status: 'applied' })
  }
  return { rootId, gateway, runId, call, snapshot, files, primary, container, page, list, read, human }
}

it('delivers saved instance names in public list/read and page/global structures without renaming addresses or author data', async () => {
  const h = await fixture()
  try {
    const original = h.snapshot(), groupPath = h.primary('group').path, programPath = h.primary('program').path, panelPath = h.container().path
    expect(groupPath).toMatch(/\/01-编组\.data\.json$/)
    expect(programPath).toMatch(/\/04-HTML 程序\.content\.html$/)
    vi.clearAllMocks()
    const listed = await h.list()
    for (const [path, name] of [[groupPath, '数据概览区'], [programPath, '互动与反馈区'], [panelPath, '嵌套观察区']] as const) {
      expect(listed.find(file => file.path === path)).toMatchObject({ name, path })
      expect(await h.read(path)).toMatchObject({ name, path })
    }
    expect(listed.find(file => file.path === h.primary('unnamed').path)).not.toHaveProperty('name')
    const page = JSON.parse((await h.read(h.page().path)).content!)
    expect(page.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: groupPath, name: '数据概览区' }),
      expect.objectContaining({ path: programPath, name: '互动与反馈区' }),
    ]))
    const global = JSON.parse((await h.read('global/overlay.json')).content!)
    expect(global.objects).toContainEqual(expect.objectContaining({ path: h.primary('global-note').path, name: '全局人工说明' }))
    expect(h.snapshot()).toEqual(original)
    expect(h.snapshot().model.project.instances.unnamed.name).toBeUndefined()
  } finally { await h.gateway.stop(h.runId) }
})

it('shows current human names after rename/reorder while old issued targets retain their object identity', async () => {
  const h = await fixture()
  try {
    const groupPath = h.primary('group').path, programPath = h.primary('program').path, panelPath = h.container().path
    const initial = (await h.list()).find(file => file.path === groupPath)!; expect(initial.target).toEqual(expect.any(String))
    await h.human([
      { type: 'instance.patch', instanceId: 'group', patch: { name: '我的总览/保留🟢' } },
      { type: 'instance.patch', instanceId: 'program', patch: { name: '人工修订互动' } },
      { type: 'instance.patch', instanceId: 'panel', patch: { name: '人工容器名' } },
      { type: 'instance.patch', instanceId: 'global-note', patch: { name: '人工全局名' } },
    ])
    const renamed = h.snapshot(), afterRename = await h.list()
    expect(h.primary('group').path).toBe(groupPath); expect(h.primary('program').path).toBe(programPath); expect(h.container().path).toBe(panelPath)
    expect(afterRename.find(file => file.path === groupPath)).toMatchObject({ name: '我的总览/保留🟢' })
    expect(await h.read(programPath)).toMatchObject({ name: '人工修订互动' }); expect(await h.read(panelPath)).toMatchObject({ name: '人工容器名' })
    expect(h.snapshot()).toEqual(renamed)
    await h.human([{ type: 'instance.move', instanceId: 'unnamed', container: { kind: 'surface', surfaceId: h.rootId }, index: 0 }])
    const reordered = h.snapshot(), listed = await h.list(), currentGroupPath = h.primary('group').path
    expect(currentGroupPath).toMatch(/\/02-编组\.data\.json$/)
    expect(listed.find(file => file.path === currentGroupPath)).toMatchObject({ name: '我的总览/保留🟢' })
    expect(listed.find(file => file.path === groupPath)).not.toHaveProperty('name')
    expect(await h.read(currentGroupPath)).toMatchObject({ name: '我的总览/保留🟢' })
    // Stable handle behavior is covered in projectFileTargetBridge20261105;
    // here only link the new display name to that same real Gateway identity.
    const retained = data<{ text: string }>(await h.call('read', { target: initial.target, detail: 'object' }))
    expect(JSON.parse(retained.text)).toMatchObject({ id: 'group', name: '我的总览/保留🟢', data: {} })
    const page = JSON.parse((await h.read(h.page().path)).content!)
    expect(page.objects).toContainEqual(expect.objectContaining({ path: currentGroupPath, name: '我的总览/保留🟢' }))
    expect(JSON.parse((await h.read('global/overlay.json')).content!).objects)
      .toContainEqual(expect.objectContaining({ name: '人工全局名' }))
    expect(h.snapshot()).toEqual(reordered)
  } finally { await h.gateway.stop(h.runId) }
})

it('reads the added name fields without evaluating deferred content or adding HTML projection work', async () => {
  const h = await fixture(true)
  try {
    const original = h.snapshot(), files = h.files()
    const deferred = files.flatMap(file => (['content', 'projection'] as const).flatMap(field => {
      const getter = Object.getOwnPropertyDescriptor(file, field)?.get
      return getter ? [{ file, field, getter }] : []
    }))
    const calls = () => [vi.mocked(parse).mock.calls.length, vi.mocked(serializeOuter).mock.calls.length, vi.mocked(textComponentHtml).mock.calls.length]
    const before = calls()
    expect(files.filter(file => file.name).map(file => file.name)).toEqual(expect.arrayContaining(['人工标题', '人工正文']))
    expect(calls()).toEqual(before)
    for (const { file, field, getter } of deferred) expect(Object.getOwnPropertyDescriptor(file, field)?.get).toBe(getter)
    // Existing Web availability/notes may already project; only the new name
    // read is under test. The established lazy-page suite covers directory work.
    const pageHtml = files.find(file => file.kind === 'page')!
    expect(pageHtml.content).toContain('heading正文')
    expect(vi.mocked(textComponentHtml).mock.calls.length).toBeGreaterThan(before[2])
    expect(h.snapshot()).toEqual(original)
  } finally { await h.gateway.stop(h.runId) }
})
