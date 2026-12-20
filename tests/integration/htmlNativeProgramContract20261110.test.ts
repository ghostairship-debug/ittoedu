// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parse, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import { expect, it, vi } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { sourceProgramAssembly, type HtmlAssembly, type HtmlAssemblyObject, type HtmlObjectContent } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { DocumentToolGateway, type DocumentToolGatewayOptions } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { assemblyContentDraft } from '../../src/main/workbench/contentApply/application/html'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import { prepareMeasurementDocument } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import type { ToolResult } from '../../src/shared/workbench/tools'

const original = JSON.parse(readFileSync(new URL('../fixtures/nativeDeclarationProgram20261110.json', import.meta.url), 'utf8')) as {
  pageNames: string[]; operations: Array<{ path: string; intent: string; content: string }>; plainProgram: string
}
const errorCode = 'html-native-declaration-unfulfilled'
const declared = (text: string) => `<guoling-native style="display:block;width:700px;height:60px" data-native='${JSON.stringify({ nativeType: 'text', inputs: { text } })}'></guoling-native>`
const projectNode = (node: DefaultTreeAdapterTypes.ChildNode): HtmlObjectContent => 'tagName' in node
  ? { kind: 'element', tagName: node.tagName, namespace: node.namespaceURI, attributes: Object.fromEntries(node.attrs.map(a => [a.name, a.value])),
    style: {}, pseudoElements: {}, children: node.childNodes.map(projectNode) }
  : { kind: node.nodeName === '#comment' ? 'comment' : 'text', text: node.nodeName === '#text' ? (node as DefaultTreeAdapterTypes.TextNode).value : '' }

// The actual parser/program classifier and assembler run without Electron or author JS.
// Static boxes are an injected measurement fixture; these tests make no visual claims.
async function measure(request: HtmlDesignMeasurementRequest): Promise<HtmlAssembly> {
  const prepared = prepareMeasurementDocument(request), source = { html: request.html }
  if (prepared.documentProgramReason) {
    const assembly = sourceProgramAssembly(request.viewport, source, prepared.documentProgramReason)
    assembly.root.program!.nativeSlots = prepared.nativeElements.filter(({ node }) =>
      node.attrs.some(attr => attr.name === 'style')).map(({ sourcePath }, index) => ({
      sourcePath, frame: { width: 700, height: 60, transform: [1, 0, 0, 1, 20, index * 70] },
      style: {}, placeholder: '<div aria-hidden="true" style="height:60px"></div>',
    }))
    return assembly
  }
  const children: HtmlAssemblyObject[] = []
  const visit = (node: DefaultTreeAdapterTypes.Node): void => {
    if ('tagName' in node && ['guoling-native', 'iframe'].includes(node.tagName)) {
      const frame = { width: 700, height: 60, transform: [1, 0, 0, 1, 20, children.length * 70] as [number, number, number, number, number, number] }
      children.push({ kind: node.tagName === 'iframe' ? 'program' : 'web', label: node.tagName, sourcePath: [children.length], frame,
        style: {}, pseudoElements: {}, children: [], decorations: [], sourceRegions: [],
        ...(node.tagName === 'iframe' ? { program: { html: serializeOuter(node), reason: 'iframe' } } : { content: projectNode(node) }) })
      return
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(request.html))
  return { source, viewport: request.viewport, diagnostics: [], root: { kind: 'group', label: 'Measured static siblings', sourcePath: [],
    frame: { ...request.viewport, transform: [1, 0, 0, 1, 0, 0] }, style: {}, pseudoElements: {}, children, decorations: [], sourceRegions: [] } }
}
function data(result: ToolResult): Record<string, any> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected the original content receipt')
  return result.data as Record<string, any>
}
async function fixture(existingProgram = false) {
  const project = createBlankCourseProjectV10('Native declaration admission'), first = structuredClone(project.instances[project.rootIds[0]])
  project.instances = {}; project.rootIds = original.pageNames.map((name, index) => {
    const id = `page-${index + 1}`; project.instances[id] = { ...structuredClone(first), id, name, childIds: [] }; return id
  })
  project.entry = { rootInstanceId: project.rootIds[0] }
  if (existingProgram) {
    project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
    project.instances.existing = { id: 'existing', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: original.operations[0].content },
      frame: { width: 1200, height: 650, transform: [1, 0, 0, 1, 0, 0] } }
    project.instances['page-22'].childIds = ['existing']
  }
  const append = vi.fn(async () => {}), driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: value => value.path, persistence: { append, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'native-declaration-test.glx')
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const plan = vi.fn<NonNullable<NonNullable<DocumentToolGatewayOptions['componentContent']>['plan']>>(async (input, options) =>
    new ContentApplyService({ compilation, measure, session: { project: () => input.baseline.model.project,
      resources: () => input.baseline.model.resources, async dispatch() { throw new Error('Batch items cannot dispatch') } } }).plan(input.request, undefined, options))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: { plan,
    async apply() { throw new Error('Use the real Gateway batch writer') }, async source() { throw new Error('No external source requested') } } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  for (const operation of original.operations) data(await call('project.read', { path: operation.path, full: true }))
  const commits: unknown[] = [], off = session.subscribeCommits(commit => commits.push(commit))
  return { project, session, gateway, runId, append, plan, commits, call, read: () => session.read() as ComponentProjectSnapshot,
    close: async () => { off(); await gateway.stop(runId) } }
}

it('adopts the original three pages together, keeping both native labels and one live form, with one undo', async () => {
  const h = await fixture()
  try {
    const before = h.read(), writes = h.append.mock.calls.length
    const result = data(await h.call('project.apply', { operations: original.operations }))
    expect(result.commit, JSON.stringify(result.diagnostics)).toBe('committed')
    const after = h.read(), items = after.model.project.instances
    for (const id of ['page-22', 'page-23', 'page-24']) expect(items[id]!.childIds!.length).toBeGreaterThan(0)
    const program = items[items['page-22']!.childIds![0]!]!
    expect(program.definitionId).toBe(HTML_PROGRAM_DEFINITION.id)
    const titles = program.childIds!.map(id => items[id]!)
    expect(titles.map(title => title.definitionId)).toEqual(['guoling.text', 'guoling.text'])
    expect(titles.map(title => title.frame!.transform[5])).toEqual([0, 70])
    expect(JSON.stringify(titles[0]!.data)).toContain('设计一项校园改造建议')
    expect(JSON.stringify(titles[1]!.data)).toContain('从校园真实观察出发')
    const html = (program.data as { html: string }).html
    expect(html).not.toContain('data-native')
    expect(html.match(/<script>/g)).toHaveLength(1)
    expect(html.slice(html.indexOf('<script>'))).toBe(original.operations[0]!.content.slice(original.operations[0]!.content.indexOf('<script>')))
    expect(after.undoDepth).toBe(before.undoDepth + 1)
    expect(h.commits).toHaveLength(1); expect(h.append).toHaveBeenCalledTimes(writes + 1)
    expect(await h.session.execute({ documentId: after.documentId, epoch: after.epoch, baseRevision: after.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    const undone = h.read()
    expect(undone.undoDepth).toBe(before.undoDepth)
    expect(undone.revision).toBe(after.revision + 1)
    expect(undone.model).toEqual({ ...before.model, project: { ...before.model.project, revision: undone.revision } })
  } finally { await h.close() }
})

it('discards a prepared sibling when an unplaced table in the middle cannot be rendered', async () => {
  const h = await fixture()
  try {
    const before = h.read(), writes = h.append.mock.calls.length
    const unresolved = { ...original.operations[0], content: original.operations[0]!.content
      + '<guoling-native>{"nativeType":"table","inputs":{"table":{"rows":[["a","b"]]}}}</guoling-native>' }
    const result = data(await h.call('project.apply', { operations: [original.operations[1], unresolved, original.operations[2]] }))
    expect(result.commit).toBe('not_committed'); expect(result.insertedIds).toEqual([])
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: errorCode, operationIndex: 1 })]))
    expect(h.plan).toHaveBeenCalledTimes(2); expect(h.read()).toEqual(before)
    expect(h.commits).toEqual([]); expect(h.append).toHaveBeenCalledTimes(writes)
  } finally { await h.close() }
})

it('still admits an ordinary program and static native declarations with a local iframe island', async () => {
  const h = await fixture()
  try {
    const program = data(await h.call('project.apply', { operations: [{ ...original.operations[0], content: original.plainProgram }] }))
    expect(program.commit).toBe('committed')
    const root = h.read().model.project.instances[program.insertedIds[0]]
    expect(root.data).toMatchObject({ html: original.plainProgram })
    const html = declared('独立原生标题') + '<iframe title="局部程序" srcdoc="&lt;button&gt;运行&lt;/button&gt;&lt;script&gt;void 0&lt;/script&gt;"></iframe>'
    const adopted = data(await h.call('project.apply', { operations: [{ ...original.operations[1], content: html }] }))
    expect(adopted.commit).toBe('committed')
    const now = h.read().model.project
    expect(Object.values(now.instances).some(item => {
      const implementation = now.definitions[item.definitionId].implementation
      return implementation.kind === 'builtin' && implementation.key === 'guoling.text' && JSON.stringify(item.data).includes('独立原生标题')
    })).toBe(true)
  } finally { await h.close() }
})

it.each([
  '<script>const sample = "<guoling-native>{\\"nativeType\\":\\"text\\",\\"inputs\\":{\\"text\\":\\"example\\"}}</guoling-native>";</script>',
  `<template>${declared('模板数据')}</template><script>void 0</script>`,
  '<!-- <guoling-native>{"nativeType":"text","inputs":{"text":"comment"}}</guoling-native> --><script>void 0</script>',
  '<guoling-native>{"nativeType":"unknown","data":{"kept":true}}</guoling-native><script>void 0</script>',
])('does not interpret inert examples or unsupported custom data as a valid native request: %s', async content => {
  const h = await fixture()
  try { expect(data(await h.call('project.apply', { operations: [{ ...original.operations[0], content }] })).commit).toBe('committed') }
  finally { await h.close() }
})

it('keeps existing program HTML readable and locally editable without reinterpreting its old declarations', async () => {
  const h = await fixture(true)
  try {
    const file = componentProjectFiles(h.read().model.project, h.read().model.resources).find(file => file.path.endsWith('.content.html')
      && file.target?.kind === 'instance' && file.target.instanceId === 'existing')!
    expect(file).toBeDefined(); data(await h.call('project.read', { path: file.path, full: true }))
    const revised = original.operations[0].content.replace('课堂建议不是工程结论', '课堂建议仍不是工程结论')
    const result = data(await h.call('project.apply', { operations: [{ path: file.path, intent: 'content', content: revised }] }))
    expect(result.commit).toBe('committed'); expect(h.read().model.project.instances.existing.data).toMatchObject({ html: revised })
    expect(result.diagnostics.some((item: any) => item.code === errorCode)).toBe(false)
  } finally { await h.close() }
})

it.each([
  '<guoling-native>{"nativeType":"text","inputs":{"text":"JSON 正文声明"}}</guoling-native><script>void 0</script>',
  '<guoling-native><script type="application/json">{"nativeType":"text","inputs":{"text":"JSON 数据块声明"}}</script></guoling-native><button onclick="void 0">操作</button>',
])('keeps unplaced text visible in its live program and diagnoses it locally', async content => {
  const h = await fixture()
  try {
    const result = data(await h.call('project.apply', { operations: [{ ...original.operations[0], content }] }))
    expect(result.commit).toBe('committed')
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'html-professional-declaration-retained', level: 'warning', repairable: true, line: 1, column: 1 }))
    const root = h.read().model.project.instances[result.insertedIds[0]]!
    const html = (root.data as { html: string }).html
    expect(root.definitionId).toBe(HTML_PROGRAM_DEFINITION.id)
    expect(html).toContain('data-text-component')
    expect(html).toMatch(/JSON (正文|数据块)声明/)
    expect(html).not.toContain('nativeType')
    expect(html).toContain('void 0')
  } finally { await h.close() }
})

it.each(['data-gl-slot="body"', 'style="--gl-gap-min:8px"'])('renders the text in its retained stage: %s', attribute => {
  const html = `<section data-gl-layout="stage" ${attribute}>${declared('静态阶段声明')}</section>`
  const assembly = sourceProgramAssembly({ width: 1280, height: 720 }, { html }, 'fixture')
  delete assembly.root.program
  assembly.root.kind = 'web'; assembly.root.retainedSource = { html, reason: 'declared-stage-layout' }
  const result = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: randomUUID })
  expect(result.draft.data).toMatchObject({ html: expect.stringMatching(/data-text-component.*静态阶段声明/) })
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'html-professional-declaration-retained' }))
})

it.each(['source-region', 'source-scope', 'flow'] as const)('checks the actual opaque %s output after assembly', route => {
  const html = `<div>${declared('不能丢成空标签')}</div>`
  const assembly = sourceProgramAssembly({ width: 1280, height: 720 }, { html }, 'fixture')
  const root = assembly.root
  delete root.program
  root.kind = 'web'
  root.content = { kind: 'element', tagName: 'div', attributes: {}, style: {}, pseudoElements: {}, children: [] }
  if (route === 'source-region') root.sourceRegions = [{ sourcePath: [0, 0], html: declared('不能丢成空标签'), reason: 'not-laid-out' }]
  if (route === 'source-scope') {
    root.sourcePath = [0]; root.sourceStyle = {}
    root.content.children = [{ kind: 'text', text: '由原作用域提供实际内容' }]
  }
  if (route === 'flow') { root.kind = 'group'; assembly.flowCoupled = true }
  const result = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: randomUUID, flow: route === 'flow' })
  expect(result.draft.data).toMatchObject({ html: expect.stringMatching(/data-text-component.*不能丢成空标签/) })
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'html-professional-declaration-retained' }))
})

it.each([
  '<section><h1>普通 Web 内容</h1><table><tr><td>表格</td></tr></table></section>',
  '<script>const sample = "<guoling-native>{\\"nativeType\\":\\"text\\",\\"inputs\\":{\\"text\\":\\"example\\"}}</guoling-native>";</script>',
  `<template>${declared('模板数据')}</template>`,
  `<!-- ${declared('注释数据')} -->`,
  '<guoling-native>{"nativeType":"unknown","data":{"kept":true}}</guoling-native>',
  `<iframe srcdoc="${declared('子文档').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`,
])('preserves ordinary or inert retained Web source unchanged: %s', html => {
  const assembly = sourceProgramAssembly({ width: 1280, height: 720 }, { html }, 'fixture')
  delete assembly.root.program
  assembly.root.kind = 'web'; assembly.root.retainedSource = { html, reason: 'paint-order' }
  assembly.flowCoupled = true
  for (const flow of [false, true]) {
    const result = assemblyContentDraft(assembly, {}, { definitions: {}, createFormulaId: randomUUID, flow })
    expect(result.draft).toMatchObject({ definitionId: 'guoling.web', data: { html } })
  }
})
