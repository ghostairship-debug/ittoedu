// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { parse, serialize } from 'parse5'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import { assembleMeasuredHtml, sourceProgramAssembly, type HtmlDesignCapture } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import { prepareMeasurementDocument, retainedMeasurementScopeHtml } from '../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument'
import type { ToolResult } from '../../src/shared/workbench/tools'

const original = JSON.parse(readFileSync(new URL('../fixtures/nativeDeclarationRetainedWeb20261111.json', import.meta.url), 'utf8')) as {
  provenance: { inputHtmlSha256: string; callId: string }
  pageNames: string[]
  input: { path: string; intent: string; content: string }
  originalResult: ToolResult
}
const errorCode = 'html-native-declaration-unfulfilled'
const native = (text: string) => '<guoling-native style="display:block;width:700px;height:60px" data-native=\'' + JSON.stringify({
  nativeType: 'text', inputs: { text, appearance: { fontSize: 32 } },
}) + '\'></guoling-native>'
const folder = join('output/ai-native-ultra/native-title-integration', new Date().toISOString().replace(/[:.]/g, '-'))
const facts: unknown[] = []
let browser: Browser, page: Page
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: "export {captureHtmlDesignViewport} from './src/main/workbench/contentApply/measurement/browserCapture'",
    resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife',
    globalName: 'NativeAdmissionCapture', target: 'es2022' })
  browser = await chromium.launch({ headless: true, ...(process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE } : {}) })
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
afterAll(async () => {
  await browser?.close()
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'facts.json'), JSON.stringify({ original: original.provenance, facts }, null, 2))
  console.log('Native admission facts: ' + folder)
})

async function measured(request: HtmlDesignMeasurementRequest) {
  const prepared = prepareMeasurementDocument(request)
  if (prepared.documentProgramReason) return sourceProgramAssembly(request.viewport, request, prepared.documentProgramReason)
  await page.setViewportSize(request.viewport)
  await page.setContent(prepared.html)
  const capture = await page.evaluate(() => (window as unknown as {
    NativeAdmissionCapture: { captureHtmlDesignViewport(wait: number): Promise<HtmlDesignCapture> }
  }).NativeAdmissionCapture.captureHtmlDesignViewport(200))
  for (const element of capture.elements) {
    const source = prepared.originalElements.get(element.sourcePath.join('/'))
    if (source) { element.attributes = source.attributes; element.sourceHtml = source.sourceHtml }
  }
  for (const scope of capture.sourceScopes ?? []) scope.html = retainedMeasurementScopeHtml(request, capture.elements[scope.index]!.sourcePath)
  return assembleMeasuredHtml(capture, request, request.framing)
}
function data(result: ToolResult): Record<string, any> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected original gateway receipt')
  return result.data as Record<string, any>
}
async function fixture(oldWeb = false) {
  const project = createBlankCourseProjectV10('Retained Web admission'), blank = structuredClone(project.instances[project.rootIds[0]]!)
  project.instances = {}
  project.rootIds = original.pageNames.map((name, index) => {
    const id = 'page-' + (index + 1)
    project.instances[id] = { ...structuredClone(blank), id, name, childIds: [] }
    return id
  })
  project.entry = { rootInstanceId: project.rootIds[0]! }
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.manual = { id: 'manual', definitionId: TEXT_DEFINITION.id, name: '人工正文',
    data: JSON.parse(JSON.stringify(createTextComponentData('人工原稿'))),
    frame: { width: 300, height: 80, transform: [1, 0, 0, 1, 40, 600] } }
  project.instances['page-1']!.childIds!.push('manual')
  if (oldWeb) {
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    project.instances.oldWeb = { id: 'oldWeb', definitionId: WEB_DEFINITION.id, name: '已有 Web',
      data: { html: original.input.content }, frame: { width: 1280, height: 720, transform: [1, 0, 0, 1, 0, 0] } }
    project.instances['page-1']!.childIds!.push('oldWeb')
  }
  const append = vi.fn(async () => {}), driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: value => value.path,
    persistence: { append, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'retained-native-fixture.glx')
  const initial = session.read()
  expect((await session.execute({ documentId: session.documentId, epoch: initial.epoch, baseRevision: initial.revision,
    operationId: 'human-before-admission', actor: 'human', mutation: { type: 'command',
      command: captureComponentOperation(project, [{ type: 'data.set', instanceId: 'manual', path: [],
        value: JSON.parse(JSON.stringify(createTextComponentData('未保存的人工修改，请保留'))) }]) } })).status).toBe('applied')
  const measure = vi.fn(measured), compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: {
    async source() { throw new Error('Inline source only') },
    async apply(input) {
      return new ContentApplyService({ compilation, measure, session: {
        project: () => input.baseline.model.project, resources: () => input.baseline.model.resources,
        async dispatch(command) {
          input.assertActive()
          return session.execute({ documentId: input.baseline.documentId, epoch: input.baseline.epoch,
            baseRevision: input.baseline.revision, operationId: input.operationId, requestDigest: input.requestDigest,
            actor: input.actor, runId: input.runId, runLeaseId: input.runLeaseId, mutation: { type: 'command', command } })
        },
      } }).apply(input.request)
    },
    async plan(input, options) { return new ContentApplyService({ compilation, measure,
      session: { project: () => input.baseline.model.project, resources: () => input.baseline.model.resources,
        async dispatch() { throw new Error('An item cannot commit itself') } } }).plan(input.request, undefined, options) },
  } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  for (const [index, name] of original.pageNames.entries()) data(await call('project.read', {
    path: 'pages/' + String(index + 1).padStart(2, '0') + '-' + name + '.json', full: true,
  }))
  const commits: unknown[] = [], off = session.subscribeCommits(commit => commits.push(commit))
  return { session, append, measure, call, commits, read: () => session.read() as ComponentProjectSnapshot,
    close: async () => { off(); await gateway.stop(runId) } }
}
function assertPreserved(h: Awaited<ReturnType<typeof fixture>>, before: ComponentProjectSnapshot, writes: number) {
  const after = h.read()
  expect(after).toEqual(before)
  expect(after.revision).toBe(1)
  expect(after.undoDepth).toBe(1)
  expect(after.dirty).toBe(true)
  expect(JSON.stringify(after.model.project.instances.manual.data)).toContain('未保存的人工修改，请保留')
  expect(h.commits).toEqual([])
  expect(h.append).toHaveBeenCalledTimes(writes)
}

it('renders the original retained Web title at its real location and preserves the unsaved human draft', async () => {
  expect(createHash('sha256').update(original.input.content).digest('hex')).toBe(original.provenance.inputHtmlSha256)
  expect(original.originalResult).toMatchObject({ kind: 'read', data: { commit: 'committed', usability: 'usable' } })
  const h = await fixture()
  try {
    const before = h.read(), writes = h.append.mock.calls.length
    const receipt = data(await h.call('project.apply', original.input))
    const assembly = await h.measure.mock.results[0]!.value
    facts.push({ case: 'exact-original-input', sourceSha256: original.provenance.inputHtmlSha256,
      assembly: { kind: assembly.root.kind, retainedReason: assembly.root.retainedSource?.reason },
      receipt, before: { revision: before.revision, undoDepth: before.undoDepth }, after: h.read() })
    expect(assembly.root).toMatchObject({ kind: 'web', retainedSource: { reason: 'positioned-paint-order' } })
    expect(receipt).toMatchObject({ commit: 'committed', usability: 'partial' })
    expect(receipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'html-professional-declaration-retained', level: 'warning' }))
    const after = h.read(), root = after.model.project.instances[receipt.insertedIds[0]]!
    expect(after.model.project.instances.manual).toEqual(before.model.project.instances.manual)
    expect(after.undoDepth).toBe(before.undoDepth + 1)
    expect(h.append).toHaveBeenCalledTimes(writes + 1)
    const html = (root.data as { html: string }).html
    expect(html).not.toContain('data-native')
    await page.setContent(html)
    const title = page.getByText('一场雨之后', { exact: true })
    expect(await title.isVisible()).toBe(true)
    expect(await title.evaluate(node => getComputedStyle(node).fontSize)).toBe('42px')
    const box = await title.boundingBox(), next = await page.locator('.subtitle').boundingBox()
    expect(box!.y + box!.height).toBeLessThanOrEqual(next!.y)
    await page.screenshot({ path: join(folder, 'retained-title.png') })
  } finally { await h.close() }
})

it('discards a prepared sibling when a required table cannot leave its interleaved Web layout', async () => {
  const h = await fixture()
  try {
    const before = h.read(), writes = h.append.mock.calls.length
    const receipt = data(await h.call('project.apply', { operations: [
      { path: 'pages/03-我的建议.json', intent: 'insert', content: native('先准备但不可单独提交') },
      { ...original.input, content: original.input.content.replace('</guoling-native>',
        '</guoling-native><guoling-native>{"nativeType":"table","inputs":{"table":{"rows":[["a","b"]]}}}</guoling-native>') },
    ] }))
    facts.push({ case: 'atomic-batch', receipt, before: { revision: before.revision, undoDepth: before.undoDepth },
      after: { revision: h.read().revision, undoDepth: h.read().undoDepth } })
    expect(receipt).toMatchObject({ commit: 'not_committed', insertedIds: [] })
    expect(receipt.operations).toHaveLength(2)
    expect(receipt.operations.every((item: any) => item.data.commit === 'not_committed' && item.data.insertedIds.length === 0)).toBe(true)
    expect(receipt.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: errorCode, operationIndex: 1 })]))
    assertPreserved(h, before, writes)
  } finally { await h.close() }
})

it('keeps old retained Web source locally editable through its existing content file', async () => {
  const h = await fixture(true)
  try {
    const before = h.read()
    const file = componentProjectFiles(before.model.project, before.model.resources).find(file =>
      file.path.endsWith('.content.html') && file.target?.kind === 'instance' && file.target.instanceId === 'oldWeb')!
    expect(file).toBeDefined()
    data(await h.call('project.read', { path: file.path, full: true }))
    const revised = original.input.content.replace('先看这场雨', '先看这场雨 · 本地修订')
    expect(revised).not.toBe(original.input.content)
    const receipt = data(await h.call('project.apply', { path: file.path, intent: 'content', content: revised }))
    facts.push({ case: 'old-web-local-edit', receipt, measurements: h.measure.mock.calls.length })
    expect(receipt.commit).toBe('committed')
    expect(h.measure).not.toHaveBeenCalled()
    const storedData = h.read().model.project.instances.oldWeb.data
    if (!storedData || typeof storedData !== 'object' || Array.isArray(storedData)) throw new Error('Expected retained Web data')
    const stored = storedData.html
    expect(typeof stored).toBe('string')
    // The existing source owner may normalize HTML quote/entity spelling.
    expect(serialize(parse(String(stored)))).toBe(serialize(parse(revised)))
    expect(h.read().model.project.instances.oldWeb.definitionId).toBe(WEB_DEFINITION.id)
    expect(h.read().model.project.instances.manual).toEqual(before.model.project.instances.manual)
    expect(receipt.diagnostics.some((item: any) => item.code === errorCode)).toBe(false)
  } finally { await h.close() }
})

it('still adopts an independent data-native title at its real measured frame', async () => {
  const h = await fixture()
  try {
    const before = h.read(), title = '真正独立的原生标题'
    const receipt = data(await h.call('project.apply', { path: original.input.path, intent: 'insert', content: native(title) }))
    const current = h.read(), adopted = Object.values(current.model.project.instances).find(instance =>
      instance.id !== 'manual' && instance.definitionId === TEXT_DEFINITION.id && JSON.stringify(instance.data).includes(title))
    facts.push({ case: 'native-conversion', receipt, adopted })
    expect(receipt.commit).toBe('committed')
    expect(adopted).toBeDefined()
    expect(adopted!.frame).toMatchObject({ width: 700, height: 60 })
    expect(current.model.project.instances.manual).toEqual(before.model.project.instances.manual)
    expect(current.undoDepth).toBe(before.undoDepth + 1)
  } finally { await h.close() }
})

