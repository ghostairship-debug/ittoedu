// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ExcelJS from 'exceljs'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxKey, serializeGlx } from '../../src/core/glx/container'
import { documentSnapshotFacts } from '../../src/core/tools/DocumentToolGateway'
import { applyGuolingLinkage } from '../../src/core/v2/guolingLinkage'
import * as tableUpdates from '../../src/core/v2/tableDrivenUpdate'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { assemblePageAssets } from '../../src/main/workbench/execution/pageAssetAssembly'
import { resolveLibraryWorkflow } from '../../src/main/workbench/execution/studioExecution'
import { reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { workflowPendingTargets } from '../../src/main/workbench/execution/workflowPendingTargets'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { assemblePoster, confirmPosterSave, exportPosterStandalone, inspectPosterPage,
  openPosterOffline, posterExportCovers, preparePosterAssembly } from '../../src/main/workbench/glx/posterAssembly'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ImageProviderPort } from '../../src/main/workbench/images/ImageProviderPort'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { projectEmbeddedOfficeOffThread, projectEmbeddedWorkbookOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { PosterAssembly, PosterReceipt } from '../../src/shared/workbench/glxDesktop'
import type { ModelEvent, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { WorkflowNode } from '../../src/shared/workbench/workflow'
import { libraryDraft, type WorkflowComposition } from '../../src/shared/workbench/workflowComposition'
import type { WorkflowMaterialLookup } from '../../src/shared/workbench/workflowDiscovery'
import { hostTool, langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

// Use the same projectors in-process. Source worker bootstraps require spawning esbuild.
vi.mock('../../src/main/workbench/office/officeContentWorker', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/workbench/office/officeContentWorker')>(),
  projectEmbeddedWorkbookOffThread: (await import('../../src/main/workbench/office/embeddedWorkbookProjection')).projectEmbeddedWorkbook,
}))
vi.mock('../../src/main/workbench/htmlImport/htmlResourceAnalysis', async () => ({
  analyzeHtmlResources: (await import('../../src/core/htmlImport/extractHtmlResources')).extractHtmlResources,
}))

const web = 'index.html', poster = 'poster.html', book = 'schedule.xlsx'
const key = { sheet: '排期', keyColumn: '场次', keyValue: 'A' }
const date = '2026-05-16', later = '2026-05-23', rule = '满额转候补'
const title = '校园艺术节', edited = '初夏艺术节'
const blank = '<!doctype html><meta charset="utf-8">'
const artwork = { id: 'i1', path: 'art.png', bytes: new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWO4o6b2HxkzoAsAACNFETnwzX1mAAAAAElFTkSuQmCC', 'base64')) }
const illustration = { kind: 'image' as const, id: artwork.id, source: artwork.path,
  sourceVersion: resourceContentSha256(artwork.bytes), authorizationId: 'approved-art' }
const instruction = '用批准的排期和插图制作艺术节报名页和竖版海报，报名满额转候补。'
const request: WorkflowComposition = {
  goals: [{ goal: '报名页', kind: 'html' }, { goal: '竖版海报', kind: 'html' }], shared: title,
}
const supplement = { ...request, choices: [{ index: 1, use: 'poster@2' }] }
function method(id: string, label: string, fields: string[]) {
  return { ...libraryDraft({ name: label, brief: '', nodes: [{ id: 'n' + id, label, task: label, needs: [],
    kind: 'html', deliver: false, materials: [{ kind: 'fields', slot: '排期', fields }, { kind: 'image', slot: '插图' }] }] }),
    id, enabled: true, revision: 2, updatedAt: 1 }
}
const signup = method('signup', '报名页', ['日期', '余位', '候补规则'])
const graphic = method('poster', '内联 SVG 海报', ['日期', '场次'])

async function edition(registered: number, when = date) {
  const xlsx = new ExcelJS.Workbook(), sheet = xlsx.addWorksheet(key.sheet)
  sheet.addRow(['场次', '日期', '容量', '已报', '余位', '内部备注'])
  const a = ['A', when, 20, registered, 20 - registered, '后台钥匙']
  const b = ['B', '2026-05-17', 30, 12, 18, '内部电话']
  for (const values of registered === 17 ? [a, b] : [b, a]) {
    const row = sheet.addRow(values)
    row.getCell(5).value = { formula: 'C' + row.number + '-D' + row.number, result: Number(values[4]) }
  }
  const bytes = new Uint8Array(await xlsx.xlsx.writeBuffer())
  const prepared = await projectEmbeddedWorkbookOffThread({ id: book, bytes })
  const { fields, issues } = tableUpdates.locateScheduleRecord(prepared, key)
  expect(issues).toEqual([])
  const schedule = { id: 's1', path: book, ...key, bytes }
  // The brief supplies the approved rule. Only public, recalculated workbook values join it.
  const publicFields = { 日期: fields.date!, 场次: key.keyValue, 余位: fields.remaining!, 候补规则: rule }
  const lookup: WorkflowMaterialLookup = (_, slot) => slot === '插图' ? illustration : {
    id: schedule.id, authorizationId: 'approved-schedule', sourceVersion: prepared.snapshot.binding.fileVersion,
    kind: 'fields', fields: publicFields,
  }
  return { prepared, materials: { schedule, artwork }, publicFields, lookup }
}
type Edition = Awaited<ReturnType<typeof edition>>
let first: Edition, seats: Edition, moved: Edition
beforeAll(async () => {
  first = await edition(17)
  seats = await edition(16)
  moved = await edition(16, later)
}, 30000)

const initialAction = 'this.textContent="报名成功"'
const fullAction = (policy: string) => 'this.textContent=Number(document.querySelector("#remaining").value)>0?"报名成功":"' + policy + '"'
function render(path: string, fields: Record<string, string | number>, image: string) {
  if (path === web) return blank + '<h1>' + title + '</h1><img src="' + image + '" width="120" alt="插图">'
    + '<time id="date">' + fields.日期 + '</time><p>余位 <output id="remaining">' + fields.余位 + '</output></p>'
    + "<button onclick='" + initialAction + "'>报名</button>"
  return blank + '<body style="margin:0"><svg width="360" height="540" viewBox="0 0 360 540">'
    + '<image href="' + image + '" width="360" height="540" preserveAspectRatio="none"/>'
    + '<text x="24" y="160" font-size="32">' + title + '</text><text id="date" x="24" y="230">' + fields.日期 + '</text>'
    + '<g id="badge" transform="translate(24 24)"><rect width="64" height="40" fill="white"/>'
    + '<text x="16" y="28">' + fields.场次 + '</text></g></svg>'
}
function page(path: string, source: string): PosterAssembly['page'] {
  return path === web ? { targetPath: web, before: blank, source, title: '报名', width: 720, height: 540,
    locators: { date: '#date', remaining: '#remaining' } }
    : { targetPath: poster, source, title: '海报', width: 360, height: 540, locators: { date: '#date', badge: '#badge' } }
}

async function project(cleanup: (dispose: () => Promise<void>) => void = onTestFinished) {
  const root = await mkdtemp(join(tmpdir(), 'cw08-')), file = join(root, '艺术节.glx')
  const host = new DocumentHostService(join(root, 'journal'))
  cleanup(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const model = createGlxModel({ title })
  await writeFile(file, await serializeGlx(await createGlxKey(), [
    { id: '.guoling/manifest.json', data: Buffer.from(model.source) },
    ...Object.entries(model.resources.assets).map(([id, data]) => ({ id, data })),
  ], undefined, { revision: 7, media: {} }))
  let owner = host.registry.get((await host.open(file)).documentId)
  const read = () => owner.read(), data = () => modelToProjectData(read().model)
  const prepare = (path: string, source: string, version = first) => preparePosterAssembly(read(), page(path, source), version.materials)
  const save = () => host.saveWithFact(owner.documentId)
  async function deliver(candidate: PosterAssembly) {
    const { targetPath, expectedRevision } = candidate.candidate
    expect(candidate.candidate).toMatchObject({ stage: 'candidate', savedClaim: false, expectedRevision: 'r' + read().revision })
    const applied = await assemblePoster(owner, candidate)
    expect(applied).toMatchObject({ targetPath, appliedRevision: 'r' + (Number(expectedRevision.slice(1)) + 1),
      savedRevision: null, targetReadable: true, linksReadable: true, openedOffline: false })
    expect(data().files[targetPath]).toBe(candidate.page.source)
    const saved = await confirmPosterSave(applied, await save())
    expect(saved).toMatchObject({ savedRevision: applied.appliedRevision, savedPath: file, exportedRevision: null })
    return publish(saved)
  }
  async function publish(saved: PosterReceipt) {
    const filename = join(root, saved.savedRevision + '-' + saved.targetPath)
    const result = await exportPosterStandalone(owner, saved, filename)
    expect(result).toMatchObject({ exportedRevision: saved.savedRevision, exportedStandalonePath: filename, openedOffline: false })
    expect(posterExportCovers(result, read(), saved.targetPath)).toBe(true)
    const html = await readFile(filename, 'utf8')
    expect(html).toContain('data:image/png;base64,')
    expect(html).not.toMatch(/后台钥匙|内部电话|\.xlsx|\.guoling|art\.png/)
    if (saved.targetPath === poster) expect(html).not.toMatch(/余位|remaining|候补/)
    else expect(html).toContain(rule)
    return result
  }
  async function reopen() {
    const old = read()
    await host.operate({ type: 'close', documentId: old.documentId })
    owner = host.registry.get((await host.open(file)).documentId)
    expect(read().epoch).not.toBe(old.epoch)
    expect(read()).toMatchObject({ dirty: false, revision: old.revision })
  }
  function scope() {
    const { documentId, epoch, revision } = read()
    return { documentId, epoch, baseRevision: revision }
  }
  async function edit(path: string, source: string) {
    await operateGlx(host, null!, { ...scope(), type: 'source', path, source })
  }
  async function history(type: 'undo' | 'redo') {
    expect(await owner.execute({ ...scope(), actor: 'human', operationId: randomUUID(), mutation: { type } }))
      .toMatchObject({ status: 'applied' })
    return data().files
  }
  const replace = (version: Edition) => applyGuolingLinkage(createGlxProjectSession(owner),
    { path: book, expectedRevision: read().revision, prepared: version.prepared },
    { workbook: projectEmbeddedWorkbookOffThread, office: projectEmbeddedOfficeOffThread })
  return { host, root, read, data, prepare, deliver, publish, save, reopen, edit, history, replace, get owner() { return owner } }
}
type Project = Awaited<ReturnType<typeof project>>

function answer(request: ModelRequest, reply: string | { name: string; input: unknown } = '已提交候选。'): ModelEvent {
  const call = typeof reply === 'string' ? undefined : reply
  const toolCalls = call ? [{ id: randomUUID(), name: call.name, argumentsText: JSON.stringify(call.input) }] : []
  return { type: 'response.completed', sequence: 1, requestId: request.requestId, responseId: request.requestId,
    actualModel: 'fixture', nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
    assistant: { role: 'assistant', content: typeof reply === 'string' ? reply : '', ...(call && {
      tool_calls: toolCalls.map(c => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.argumentsText } })),
    }) } }
}

const ref = (node: string, key: string) => ({ $ref: { node, path: ['data', key] } })
const candidate = 'candidate.html'
function correction(policy: string): WorkflowNode[] {
  return [
    { id: 'fix', kind: 'tool', needs: ['draft'], continuesFrom: 'draft', call: { name: 'file.patch',
      input: { path: candidate, expectedVersion: ref('draft', 'version'), oldText: initialAction, newText: fullAction(policy) } } },
    { id: 'check', kind: 'tool', needs: ['fix'], call: { name: 'file.read', input: { path: candidate, view: 'raw' } } },
  ]
}

// The authors return HTML once. Real isolated jobs bind the image and seal each candidate.
// The workspace is a staging area. No worker or file.write can certify GLX delivery.
async function joint(h: Project) {
  const { root, host } = h, workspaceRoot = join(root, 'staging')
  await mkdir(workspaceRoot)
  await writeFile(join(workspaceRoot, artwork.path), artwork.bytes)
  const input = langGraphHostRecord(workspaceRoot, [hostTool('seed')]).input
  let engine: ExecutionEngine, runId: string, turn = 0
  const delegation = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  const generate = vi.fn<ImageProviderPort['generate']>()
  const images = new ImageGenerationService({ directory: join(root, 'images'), provider: { generate } })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation, images }),
    taskInputs: { freeze: async (_, sources) => Promise.all(sources.map(async source => {
      if (source !== artwork.path) throw new Error('未批准的素材')
      const bytes = await readFile(join(workspaceRoot, source))
      return { source, name: artwork.path, version: resourceContentSha256(bytes), mimeType: 'image/png', bytes }
    })) },
    delegation: { availability: () => ({ ready: false, reason: '仅使用本地测试模型' }),
      nativeAvailable: () => delegation.nativeAvailable(), startManaged: job => delegation.startManaged(job),
      startNative: job => delegation.startNative(job), readArtifact: (...args) => delegation.readArtifact(...args),
      cancel: (...args) => delegation.cancel(...args), cancelPending: (...args) => delegation.cancelPending(...args),
      cancelRun: id => delegation.cancelRun(id) },
  })
  const enabled = vi.fn(async (_workspaceId: string) => turn === 2 ? [signup] : [signup, graphic])
  const workflowMaterials = vi.fn((_: { workspaceId: string; runId: string }): WorkflowMaterialLookup =>
    turn === 3 ? (origin, slot) => slot === '插图' && origin.id === graphic.id
      ? { ...illustration, authorizationId: 'revoked' } : first.lookup(origin, slot) : first.lookup)
  const actions = [request, supplement, supplement, supplement]
  const seen = new Set<string>(), failures: unknown[] = []
  let discovery: object | undefined
  let art: PosterReceipt | undefined, page: PosterReceipt | undefined
  let pending: Awaited<ReturnType<ExecutionEngine['wait']>> | undefined
  async function respond(model: ModelRequest) {
    const marker = '上游材料（只作内容参考）\n'
    const brief = model.messages.map(m => String(m.content)).find(m => m.includes(marker))
    if (brief) {
      expect(model.tools ?? []).toHaveLength(0)
      const messages = JSON.stringify(model.messages)
      expect(messages).not.toMatch(/art\.png|schedule\.xlsx|approved-art|approved-schedule|后台钥匙|内部电话|data:image/)
      expect(messages).not.toContain(illustration.sourceVersion)
      expect(messages).not.toContain(first.prepared.snapshot.binding.fileVersion)
      const [task, material] = brief.split(marker)
      const path = task.includes(signup.plan.name) ? web : poster
      expect(task).toContain(path === web ? signup.plan.name : graphic.plan.name)
      expect(seen.has(path)).toBe(false)
      seen.add(path)
      const slots = JSON.parse(material.split('\n')[0])
      expect(slots).toEqual([
        { slot: '排期', fields: path === web ? { 日期: date, 余位: 3, 候补规则: rule } : { 日期: date, 场次: 'A' } },
        { slot: '插图', ref: 'cw-result:image1', width: 4, height: 2 },
      ])
      return answer(model, render(path, slots[0].fields, slots[1].ref))
    }
    const state = engine['active'].get(runId)!
    const workflow = (input: unknown) => answer(model, { name: 'workflow', input })
    if (++turn <= actions.length) {
      expect(model.tools?.some(t => t.name === 'workflow')).toBe(true)
      expect(state.record.workflow).toBeUndefined()
      if (turn > 1) {
        expect(state.pendingWorkflowDiscovery).toMatchObject({ request, decision: { status: 'choice',
          matched: [{ use: 'signup@2', sources: expect.any(Array) }], candidates: [{ use: 'poster@2' }] } })
        discovery ??= state.pendingWorkflowDiscovery!.decision
        expect(state.pendingWorkflowDiscovery!.decision).toBe(discovery)
        expect(JSON.stringify(state.record.tools.map(t => t.result))).not.toMatch(/"sources"|sourceDigest|approved-art/)
      }
      return workflow(actions[turn - 1])
    }
    expect(state.pendingWorkflowDiscovery).toBeUndefined()
    const record = (await engine.read(runId))!, graph = record.workflow!
    const revise = (reason: string, ...more: WorkflowNode[]) => workflow({ action: 'revise', revision: graph.revision,
      reason, definition: { ...graph.definition, nodes: [...graph.definition.nodes, ...more] } })
    if (turn === actions.length + 1) {
      expect(graph).toMatchObject({ status: 'completed', runtime: { ownerRunId: runId, threadId: runId },
        revision: 1, definition: { nodes: [{ kind: 'worker' }, { kind: 'worker' }] } })
      expect(JSON.stringify(graph.definition)).not.toMatch(/bindings|scheduleGroups|\.xlsx|image.generate|file.save/)
      const [pageNode, artNode] = graph.definition.nodes
      for (const node of [pageNode, artNode]) {
        expect(node).toMatchObject({
          singlePass: true, delegation: { delivery: 'text', sources: [artwork.path] },
          inputs: { materials: [
            { slot: '排期', id: first.materials.schedule.id, sourceVersion: first.prepared.snapshot.binding.fileVersion },
            { slot: '插图', id: artwork.id, sourceVersion: illustration.sourceVersion, imageIndex: 0 },
          ] },
        })
      }
      const read = (node: WorkflowNode, id: string): WorkflowNode => ({ id, kind: 'tool', needs: [node.id],
        call: { name: 'file.read', input: { source: 'artifact', sourceId: { $artifact: { node: node.id } } } } })
      return revise('取回原件，仅报名页需要核对候补规则', read(pageNode, 'signup'), read(artNode, 'poster'),
        { id: 'stage', kind: 'tool', needs: ['signup'], call: { name: 'file.write',
          input: { mode: 'create', path: candidate, content: ref('signup', 'text') } } },
        { id: 'draft', kind: 'tool', needs: ['stage'], reviewFor: web,
          call: { name: 'file.read', input: { path: candidate, view: 'raw' } } })
    }
    const result = (id: string) => record.tools.find(t => t.callId === graph.nodes[id].callId)!.result
    const source = (id: string) => {
      const read = result(id)
      if (read?.kind !== 'read') throw new Error(JSON.stringify(read))
      return (read.data as { text: string }).text
    }
    if (turn === actions.length + 2) {
      pending = record
      expect(workflowPendingTargets(record)).toMatchObject([{ nodeId: 'draft', target: web, canContinue: true }])
      expect(result('signup')).toMatchObject({ data: { verifiedBytes: true } })
      expect(result('poster')).toMatchObject({ data: { verifiedBytes: true } })
      expect(source('draft')).toBe(source('signup'))
      expect(source('draft')).not.toContain(rule)
      const stale = h.prepare(web, source('draft'))
      art = await h.deliver(h.prepare(poster, source('poster')))
      expect(h.data().files[web]).toBe(blank)
      await expect(assemblePoster(h.owner, stale)).rejects.toMatchObject({ code: 'stale-revision' })
      expect(workflowPendingTargets(record)).toHaveLength(1)
      return revise('补齐满额候补，再读修正稿', ...correction(first.publicFields.候补规则))
    }
    if (turn === actions.length + 3) {
      expect(workflowPendingTargets(record)).toMatchObject([{ nodeId: 'fix', target: web, canContinue: true }])
      const corrected = source('check')
      expect(corrected).toBe(source('signup').replace(initialAction, fullAction(rule)))
      page = await h.deliver(h.prepare(web, corrected))
      expect(page).toMatchObject({ savedRevision: 'r9', documentId: art!.documentId })
      // Release the checked source only after the native owner confirms the same page.
      return revise('工程已保存并导出，交付核对过的网页原件', {
        id: 'accept', kind: 'tool', needs: ['check'], call: { name: 'file.write',
          input: { mode: 'create', path: web, content: ref('check', 'text') } },
      })
    }
    return answer(model)
  }
  engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workflowLibrary: { hasEnabled: async id => id === 'local', enabled }, workflowMaterials,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    provider: { async *stream(model) {
      try { yield await respond(model) } catch (error) { failures.push(error); throw error }
    } } })
  try {
    const started = await engine.start({ ...input, workspaceId: 'local', instruction,
      selectionSource: { role: 'conversation', reason: 'fixture' },
      inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] } },
    undefined, async record => { runId = record.runId })
    const result = await engine.wait(started.runId)
    if (failures.length) throw failures[0]
    expect(result.tools.slice(0, 4).map(t => t.result)).toMatchObject([
      { data: { status: 'choice', matched: [{ use: 'signup@2' }], gaps: [{ choices: [{ use: 'poster@2' }] }] } },
      { data: { status: 'unavailable', gaps: [{ reason: expect.stringContaining('停用') }] } },
      { data: { status: 'unavailable', gaps: [{ reason: expect.stringContaining('授权') }] } },
      { data: { status: 'running' } },
    ])
    const discovery = result.tools[0].result
    expect(discovery?.kind === 'read' && discovery.data).toMatchObject({ hint: expect.stringContaining('choices') })
    expect(JSON.stringify(discovery)).not.toContain('其余目标由你直接处理')
    // The initial suggestions and each subsequent call use the current library.
    expect(enabled.mock.calls).toEqual([['local'], ...actions.map(() => ['local'])])
    expect(workflowMaterials.mock.calls).toEqual(actions.map(() => [{ workspaceId: 'local', runId: started.runId }]))
    expect(result.workflow, JSON.stringify(result.tools.filter(t => t.result?.kind === 'error'))).toMatchObject({
      revision: 4, status: 'completed', nodes: { accept: { status: 'succeeded' } } })
    expect(result.status, JSON.stringify(result.remainingGoal)).toBe('completed')
    expect(result.tools.filter(t => t.call.name === 'delegate.agent')).toHaveLength(2)
    expect(result.tools.some(t => t.call.name.startsWith('image.'))).toBe(false)
    expect(workflowPendingTargets(result)).toEqual([])
    expect(seen.size).toBe(2)
    expect(art).toMatchObject({ savedRevision: 'r8' })
    expect(await readFile(join(workspaceRoot, web), 'utf8')).toBe(h.data().files[web])
    return { art: art!, page: page!, pending: pending!, generate }
  } finally { await engine.shutdown() }
}

async function changeEdition(h: Project) {
  const initial = h.data().files
  const renamed = String(initial[web]).replace(title, edited)
  const shifted = String(initial[poster]).replace('translate(24 24)', 'translate(64 48)')
  await h.edit(web, renamed)
  await h.edit(poster, shifted)
  const manual = h.read()
  const updated = renamed.replace('>3</output>', '>4</output>')
  expect(updated).not.toBe(renamed)
  const plan = vi.spyOn(tableUpdates, 'planTableFields')
  try {
    await h.replace(seats)
    expect(plan).toHaveReturnedWith(expect.objectContaining({ changes: { [web]: updated } }))
  } finally { plan.mockRestore() }
  expect(h.read()).toMatchObject({ revision: manual.revision + 1, undoDepth: manual.undoDepth + 1, dirty: true })
  expect(h.data().files).toMatchObject({ [web]: updated, [poster]: shifted })
  expect(h.data().files[artwork.path]).toEqual(artwork.bytes)
  // Walk back through the human edits themselves, not just the replacement.
  expect(await h.history('undo')).toMatchObject({ [web]: renamed, [poster]: shifted })
  expect(await h.history('undo')).toMatchObject({ [web]: renamed, [poster]: initial[poster] })
  expect(await h.history('undo')).toMatchObject({ [web]: initial[web], [poster]: initial[poster] })
  await h.history('redo')
  await h.history('redo')
  expect(await h.history('redo')).toMatchObject({ [web]: updated, [poster]: shifted })
  const before = h.read()
  await h.replace(moved)
  const both = { [web]: updated.replace(date, later), [poster]: shifted.replace(date, later) }
  expect(h.read()).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1, dirty: true })
  expect(h.data().files).toMatchObject(both)
  expect(await h.history('undo')).toMatchObject({ [web]: updated, [poster]: shifted, [book]: seats.materials.schedule.bytes })
  expect(await h.history('redo')).toMatchObject({ ...both, [book]: moved.materials.schedule.bytes })
  const fact = await h.save()
  expect(fact.savedRevision).toBe(h.read().revision)
  await h.reopen()
  expect(h.data().files).toMatchObject(both)
  expect(h.data().bindings.links.map(({ from, to }) => [to.path, to.field, from.path, from.keyValue, from.field]))
    .toEqual([[poster, 'date', book, 'A', 'B3'], [web, 'date', book, 'A', 'B3'], [web, 'remaining', book, 'A', 'E3']])
}

async function openFiles(receipts: PosterReceipt[]) {
  const browser = await launchTestChromium()
  try {
    for (const receipt of receipts) {
      const verified = await openPosterOffline(receipt, async (filename, locators) => {
        const tab = await browser.newPage({ offline: true, viewport: { width: 420, height: 660 } })
        const errors: string[] = []
        tab.on('requestfailed', req => errors.push(req.url()))
        tab.on('pageerror', error => errors.push(error.message))
        await tab.goto(pathToFileURL(filename).href)
        expect(await tab.evaluate(() => navigator.onLine)).toBe(false)
        const intact = await tab.evaluate(inspectPosterPage, locators)
        const revised = receipt.expected!.date === later
        if (receipt.targetPath === web) {
          expect(await tab.locator('h1').textContent()).toBe(revised ? edited : title)
          const button = tab.getByRole('button')
          await button.click()
          expect(await button.textContent()).toBe('报名成功')
          await tab.locator('#remaining').evaluate(node => { (node as HTMLOutputElement).value = '0' })
          await button.click()
          expect(await button.textContent()).toBe(rule)
        } else {
          const badge = tab.locator('svg g#badge')
          expect(await badge.textContent()).toBe('A')
          expect(await badge.getAttribute('transform')).toBe(revised ? 'translate(64 48)' : 'translate(24 24)')
          expect(await tab.locator('#remaining').count()).toBe(0)
        }
        expect(errors).toEqual([])
        await tab.close()
        return intact
      })
      expect(verified).toMatchObject({ targetPath: receipt.targetPath, openedOffline: true, exportedRevision: receipt.savedRevision })
    }
  } finally { await browser.close() }
}

describe('CW06 discovery → CW07 review → CW05 joint originals → CW04 keyed revisions', () => {
  let h: Project, delivery: Awaited<ReturnType<typeof joint>>, revised: PosterReceipt[]
  beforeAll(async () => {
    let dispose!: () => Promise<void>
    h = await project(cleanup => { dispose = cleanup })
    try {
      delivery = await joint(h)
      await changeEdition(h)
      const reopened = await h.save()
      revised = []
      for (const old of [delivery.art, delivery.page]) {
        expect(posterExportCovers(old, h.read(), old.targetPath)).toBe(false)
        await expect(exportPosterStandalone(h.owner, old, join(h.root, 'obsolete.html'))).rejects.toThrow('保存')
        const current = await confirmPosterSave(old, reopened)
        expect(current).toMatchObject({ linksReadable: true, targetReadable: true, savedRevision: 'r' + reopened.savedRevision,
          exportedRevision: null, openedOffline: false })
        revised.push(await h.publish(current))
      }
    } catch (error) { await dispose(); throw error }
    return dispose
  }, 45000)

  it('keeps the poster ahead of the repaired page, then advances both dates in one saved project', () => {
    const { art, page, generate } = delivery
    expect(art).toMatchObject({ appliedRevision: 'r8', exportedRevision: 'r8', expected: { date } })
    expect(page).toMatchObject({ appliedRevision: 'r9', exportedRevision: 'r9', expected: { date, remaining: '3' } })
    expect(revised.map(r => r.expected)).toEqual([{ date: later }, { date: later, remaining: '4' }])
    expect(revised.every(r => posterExportCovers(r, h.read(), r.targetPath))).toBe(true)
    expect(generate).not.toHaveBeenCalled()
  })

  it('does not schedule a repair from the same successful draft once its graph is paused', () => {
    const record = structuredClone(delivery.pending)
    const graph = record.workflow!
    graph.status = 'paused'
    expect(workflowPendingTargets(record)).toMatchObject([{ target: web, canContinue: false }])
    const next = { ...graph.definition, nodes: [...graph.definition.nodes, ...correction(rule)] }
    const callId = randomUUID()
    record.tools.push({ callId, providerCallId: callId, requestId: 'paused', state: 'executing',
      call: { name: 'workflow', input: { action: 'revise', definition: next, revision: graph.revision, reason: '补齐规则' } } })
    expect(() => reviseWorkflow(graph, next, graph.revision, '补齐规则', { record, controlCallId: callId }))
      .toThrow('must continue the current candidate')
    expect(graph.status).toBe('paused')
    expect(graph.definition.nodes).not.toContainEqual(next.nodes.at(-1))
  })

  it('opens the first deliveries and both cold exports separately in offline Chromium', async () => {
    await openFiles([delivery.art, delivery.page, ...revised])
  }, 30000)
})

it('rejects orphan choices and model-supplied pins, even alongside explicit selections', async () => {
  const { root, host } = await project()
  const goals = [{ goal: '报名页', kind: 'html', use: 'signup@2' }]
  const calls = [
    { goals, choices: [] }, { goals, sources: [] }, { goals, sourceDigest: 'forged' },
    { goals: [{ ...goals[0], sources: [] }] }, { goals: [{ ...goals[0], sourceDigest: 'forged' }] },
    request, { ...supplement, shared: '另一场活动' }, { ...supplement, sourceDigest: 'forged' },
  ]
  const enabled = vi.fn(async () => [signup, graphic])
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    workflowLibrary: { hasEnabled: async () => true, enabled }, workflowMaterials: () => first.lookup,
    provider: { async *stream(model) {
      const input = calls.shift()
      yield answer(model, input && { name: 'workflow', input })
    } } })
  try {
    const input = langGraphHostRecord(root, [hostTool('seed')]).input
    const result = await engine.wait((await engine.start({ ...input, workspaceId: 'local', instruction })).runId)
    expect(result.tools.map(t => t.result)).toMatchObject([
      { kind: 'error', message: expect.stringContaining('先发现') },
      ...['sources', 'sourceDigest', 'sources', 'sourceDigest'].map(key => ({ kind: 'error', message: expect.stringContaining(key) })),
      { kind: 'read', data: { status: 'choice' } },
      { kind: 'error', message: expect.stringContaining('目标') },
      { kind: 'error', message: expect.stringContaining('sourceDigest') },
    ])
    expect(enabled).toHaveBeenCalledTimes(2) // suggestions, then the one valid discovery
    expect(result.workflow).toBeUndefined()
  } finally { await engine.shutdown() }
}, 15000)

const finalSource = (path: string) => render(path, first.publicFields, artwork.path).replace(initialAction, fullAction(rule))

it('records composition failure and uses the same original tools for separate delivery', async () => {
  const h = await project()
  const failed = await resolveLibraryWorkflow({ enabled: async () => [signup, graphic] }, 'local', {
    goals: [request.goals[0], { ...request.goals[1], use: 'poster@1' }],
  }, instruction, first.lookup)
  expect(failed).toMatchObject({ status: 'unavailable', matched: [{ use: 'signup@2' }],
    gaps: [{ index: 1, reason: expect.stringContaining('版本冲突') }] })
  expect(failed).not.toHaveProperty('definition')
  expect(h.read().revision).toBe(7)
  const receipts = []
  for (const path of [poster, web]) receipts.push(await h.deliver(h.prepare(path, finalSource(path))))
  expect(receipts.map(r => [r.targetPath, r.savedRevision])).toEqual([[poster, 'r8'], [web, 'r9']])
  expect(h.data().bindings.scheduleGroups).toHaveLength(1)
}, 15000)

it('rejects a late rule edit after the seats changed, reuses the unaffected artwork and retains the exact hand-edit conflict', async () => {
  const h = await project()
  await h.deliver(h.prepare(poster, finalSource(poster)))
  await h.deliver(h.prepare(web, finalSource(web)))
  const base = documentSnapshotFacts(h.read())
  if (!('path' in base)) throw new Error('需要已保存的工程')
  const call = { name: 'file.read', input: { path: base.path } }
  const record = langGraphHostRecord(h.root, [{ id: 'draft', kind: 'tool', reviewFor: base.documentId, call }])
  record.tools.push({ origin: 'host', callId: 'draft', providerCallId: 'draft', requestId: 'workflow:1',
    call, state: 'returned', result: { kind: 'read', data: base } })
  record.workflow!.nodes.draft = { status: 'succeeded', runId: record.runId, callId: 'draft' }
  record.workflow!.status = 'completed'
  const pending = () => workflowPendingTargets({ ...record, currentDocuments: { [base.documentId]: documentSnapshotFacts(h.read()) } })
  expect(pending()).toMatchObject([{ canContinue: true, version: '9' }])

  // A page merge may cross unrelated revisions, but never a change to its own source.
  const session = createGlxProjectSession(h.owner, { allowPageMerge: true })
  const proposed = session.snapshot(), original = String(proposed.files[web])
  proposed.files[web] = original.replace(rule, '按报名时间候补')
  const oldPage = { path: web, version: resourceContentSha256(new TextEncoder().encode(original)) }
  await h.replace(seats)
  const updated = original.replace('>3</output>', '>4</output>')
  await expect(session.commit(proposed, base.revision, oldPage)).rejects.toMatchObject({ code: 'stale-revision' })
  expect(h.data().files).toMatchObject({ [web]: updated, [poster]: finalSource(poster) })
  expect(h.read().revision).toBe(base.revision + 1)
  expect(pending()).toMatchObject([{ canContinue: false }])

  const manual = updated.replace('>4</output>', '>9</output>')
  await h.edit(web, manual)
  const before = h.read()
  await expect(h.replace(await edition(15))).rejects.toMatchObject({ adoptSource: false, changes: {},
    conflicts: [{ path: web, field: 'remaining', status: 'conflict', baseline: '4', current: '9', expected: '5' }] })
  expect(h.read()).toMatchObject({ revision: before.revision, dirty: true, undoDepth: before.undoDepth })
  expect(h.data().files).toMatchObject({ [web]: manual, [poster]: finalSource(poster), [book]: seats.materials.schedule.bytes })
  expect(pending()).toMatchObject([{ nodeId: 'draft', target: base.documentId, canContinue: false }])
}, 15000)

it.each([false, true])('queries the original image job without resending and blocks only consumers (shared=%s)', async shared => {
  const h = await project(), runId = randomUUID(), jobId = 'image-original'
  const generate = vi.fn<ImageProviderPort['generate']>(async req => ({
    status: 'failed', failure: { kind: 'transport', outcome: 'unknown', code: 'lost', message: '回执丢失' },
    provenance: imageProvenance(req),
  }))
  const options = { directory: join(h.root, 'images'), provider: { generate } }
  const { connection } = langGraphHostRecord(h.root, [hostTool('seed')]).input.selection
  const prompt = shared ? '共用插图' : '海报装饰'
  const original = await new ImageGenerationService(options).run({ jobId, runId, operation: 'generate', prompt,
    documentId: h.owner.documentId, selection: { imageModel: 'offline',
      connection: { ...connection, baseURL: 'https://fixture.invalid/v1', imageProtocol: 'openai-images' } } })
  expect(original).toMatchObject({ status: 'unknown', jobId })
  const jobs = new HostJobService({ images: new ImageGenerationService(options) })
  const calls: unknown[] = [], missing = [], delivered: PosterReceipt[] = []
  for (const path of [web, poster]) {
    const ref = 'cw-result:decoration'
    const raw = finalSource(path)
    const content = shared ? raw.replace(artwork.path, ref) : path === poster
      ? raw.replace('</svg>', '<image href="' + ref + '" width="32" height="32"/></svg>') : raw
    const result = await assemblePageAssets({ content, canGenerate: true,
      slots: [{ id: 'decoration', role: 'background', jobId: original.jobId, prompt }],
      runTool: async (_, call) => {
        calls.push(call)
        const found = await jobs.status({ kind: 'image', runId, jobId: (call.input as { job: string }).job })
        return { result: { kind: 'read', data: found.snapshot } }
      } })
    if (result.missing.length) {
      expect(result.assets).toMatchObject([{ jobId, status: 'unknown', applied: false }])
      missing.push([path, ...result.missing])
    } else delivered.push(await h.deliver(h.prepare(path, result.content)))
  }
  expect(missing).toEqual((shared ? [web, poster] : [poster]).map(path => [path, 'cw-result:decoration']))
  expect(calls).toEqual(missing.map(() => ({ name: 'image.status', input: { job: jobId } })))
  expect(generate).toHaveBeenCalledTimes(1)
  expect(delivered.map(r => r.targetPath)).toEqual(shared ? [] : [web])
  expect(h.read().revision).toBe(shared ? 7 : 8)
  expect(h.data().files[poster]).toBeUndefined()
  if (!shared) await openFiles(delivered)
}, 30000)
