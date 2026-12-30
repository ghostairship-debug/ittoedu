// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import type { DocumentSession } from '../../src/core/documents/DocumentSession'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import { recordReadings } from '../../src/core/v2/guolingLinkageTargets'
import { locateScheduleRecord, planTableFields, reconcileFieldUpdate } from '../../src/core/v2/tableDrivenUpdate'
import { applyExternal, compareExternal, followSource } from '../../src/main/workbench/glx/GlxExternal'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { originals } from '../../src/main/workbench/glx/glxExternalMerge'
import { installExternalSession } from '../../src/main/workbench/glx/glxExternalSession'
import { bindScheduleToProject, createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { prepareHtmlTableUpdate } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { commitHtmlSource, commitHtmlTableUpdate } from '../../src/renderer/documentFiles/html/commitHtmlSource'
import { cellBindingEdit } from '../../src/renderer/glx/GlxBindingsDialog'
import { htmlPreviewBindingVersion } from '../../src/shared/workbench/htmlPreview'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { DocumentSaveFailure } from '../../src/shared/workbench/documentSave'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'

const dialog = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dialog.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: dialog.path }) } }))

// Frozen cw04-first-delivery-example/v1. Keep the fixture portable outside the acceptance drive.
const path = 'schedule.xlsx', page = 'signup.html'
const source = { sheet: '排期', keyColumn: '场次', keyValue: 'A' }
const title = '校园艺术节 · 手改标题', date = '2026-05-16', changedDate = '2026-05-23'
const a = ['A', date, 20, 17, 3, '后台借用礼堂钥匙', '13800000001']
const b = ['B', '2026-05-17', 30, 12, 18, '需准备话筒', '13800000002']
const a2 = ['A', date, 20, 16, 4, ...a.slice(5)]
const original = '<!doctype html><meta charset="utf-8"><h1>校园艺术节</h1>\r\n' +
  '<output id="remaining">3</output><time id="event-date">' + date + '</time><p id="note">仅余三席</p><i>3</i>'
const edited = original.replace('校园艺术节', title)
const updated = edited.replace('>3</output>', '>4</output>')
const targets = [{ field: 'remaining', valueColumn: '余位', baseline: 3 },
  { field: 'event-date', valueColumn: '日期', baseline: date }]
const links = targets.map(({ field, valueColumn }) => ({ id: field, to: { path: page, field }, valueColumn }))
const clean = (html: string) => {
  for (const token of [path, 'keyColumn', 'keyValue', 'sourceVersion', 'schedule-v', '排期', '场次', 'workbookField',
    '.guoling/', '内部备注', '联系人电话', ...a.slice(5), ...b.slice(5)]) expect(html).not.toContain(String(token))
  expect(readHtmlAuthoringRecords(html)).toEqual({})
}

async function xlsx(rows: (string | number)[][], change?: (sheet: ExcelJS.Worksheet) => void) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet(source.sheet)
  sheet.addRow(['场次', '日期', '容量', '已报', '余位', '内部备注', '联系人电话'])
  rows.forEach((values, i) => {
    const row = sheet.addRow(values)
    row.getCell(5).value = { formula: 'C' + (i + 2) + '-D' + (i + 2), result: Number(values[4]) }
  })
  change?.(sheet)
  return new Uint8Array(await book.xlsx.writeBuffer())
}
let v1: Uint8Array, v2: Uint8Array, variant: Uint8Array
beforeAll(async () => {
  v1 = await xlsx([a, b])
  v2 = await xlsx([b, a2])
  variant = await xlsx([b, a2], sheet => { sheet.getCell('B3').value = changedDate })
})
const locate = async (bytes: Uint8Array) => locateScheduleRecord(await projectEmbeddedWorkbook({ id: path, bytes }), source)

it('indexes formula keys once per projection and reuses the same schedule lookup across linked columns', async () => {
  const template = await projectEmbeddedWorkbook({ id: path, bytes: v1 })
  function inspect(count: number) {
    const book = structuredClone(template), sheet = book.snapshot.inspection.sheets[0]
    const header = sheet.cells.filter(c => /^[A-E]1$/.test(c.cell))
    const row = sheet.cells.filter(c => /^[A-E]2$/.test(c.cell))
    const rows = Array.from({ length: count }, (_, i) => row.map(entry => {
      const cell = entry.cell[0] + (i + 2)
      if (cell[0] !== 'A') return { ...entry, cell }
      const value = i ? 'K' + i : 'A'
      return { ...entry, cell, value, formula: JSON.stringify(value) }
    }))
    let reads = 0
    sheet.cells = [...header, ...rows.flat(), { cell: 'H2', value: 2, formula: '1+1' }]
      .map(entry => ({ ...entry, get cell() { reads++; return entry.cell } }))
    book.cacheMismatches = [{ sheet: source.sheet, cell: 'H2' }]
    expect(locateScheduleRecord(book, source)).toMatchObject({ row: 2, fields: { remaining: 3 }, issues: [] })
    const first = reads
    expect(locateScheduleRecord(book, { ...source }).fields.date).toBe(date)
    expect(reads).toBe(first)
    const stale = { ...book, cacheMismatches: [{ sheet: source.sheet, cell: 'A' + (count + 1) }] }
    expect(locateScheduleRecord(stale, source).issues).toMatchObject([{ code: 'invalid-key' }])
    return first
  }
  const small = inspect(64)
  expect(inspect(128)).toBeLessThanOrEqual(2 * small + 10)
})

it('relocates A by header and key, verifies the cache and limits raw derivation to this update', async () => {
  expect(await locate(v1)).toMatchObject({ row: 2, cells: { remaining: 'E2', date: 'B2' },
    fields: { capacity: 20, registered: 17, remaining: 3, date }, persistentDerivation: true, issues: [] })
  expect(await locate(v2)).toMatchObject({ row: 3, cells: { remaining: 'E3' }, fields: { registered: 16, remaining: 4 }, issues: [] })
  expect(await locate(variant)).toMatchObject({ fields: { date: changedDate } })
  const raw = await locate(await xlsx([b, a2], sheet => sheet.spliceColumns(5, 1)))
  expect(raw).toMatchObject({ fields: { remaining: 4 }, persistentDerivation: false })
  expect(raw.cells.remaining).toBeUndefined()
  expect(raw.issues).toContainEqual(expect.objectContaining({ code: 'non-persistent-derivation' }))
  const moved = await xlsx([b, a2], sheet => {
    sheet.spliceColumns(1, 0, ['序号', 1, 2])
    sheet.getCell('F3').value = { formula: 'D3-E3', result: 4 }
  })
  expect(await locate(moved)).toMatchObject({ row: 3, cells: { remaining: 'F3' }, fields: { remaining: 4 } })
}, 20000)

const invalid: [string, (sheet: ExcelJS.Worksheet) => void][] = [
  ['duplicate-key', sheet => { sheet.getCell('A2').value = 'A' }],
  ['missing-key', sheet => { sheet.getCell('A3').value = 'C' }],
  ['missing-value', sheet => { sheet.getCell('D3').value = null }],
  ['cache-mismatch', sheet => { sheet.getCell('E3').value = { formula: 'C3-D3', result: 3 } }],
  ['result-mismatch', sheet => { sheet.getCell('E3').value = 6 }],
  ['formula-error', sheet => { sheet.getCell('E3').value = { formula: '1/0', result: 4 } }],
  ['over-capacity', sheet => { sheet.getCell('D3').value = 21 }],
  ['unknown-unit', sheet => { sheet.getCell('D3').numFmt = '0%' }],
  ['unknown-unit', sheet => { sheet.getCell('C3').numFmt = '0,' }],
  ['ambiguous-column', sheet => { sheet.getCell('F1').value = '已报' }],
  ['missing-column', sheet => { sheet.getCell('D1').value = '人数' }],
]
it.each(invalid)('rejects %s without projecting invalid seats or private columns', async (code, change) => {
  const record = await locate(await xlsx([b, a2], change))
  expect(record.issues).toContainEqual(expect.objectContaining({ code }))
  expect(record.fields.remaining).toBeUndefined()
  expect(JSON.stringify(record)).not.toMatch(/1380000000|钥匙|话筒/)
})

it('checks the adopted value, live field and new value independently', () => {
  const diff = (current: string, freeform = false) => reconcileFieldUpdate({ baseline: '3', current, expected: '4', freeform })
  expect(diff('3')).toBe('update')
  expect(diff('4')).toBe('noop')
  expect(diff('9')).toBe('conflict')
  expect(diff('仅余三席')).toBe('needs-review')
  expect(diff('3', true)).toBe('needs-review')
  expect(reconcileFieldUpdate({ baseline: '3', current: '3', expected: undefined })).toBe('unlinked')
})

async function history(owner: DocumentSession, type: 'undo' | 'redo') {
  const { documentId, epoch, revision } = owner.readIdentity()
  expect((await owner.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation: { type } })).status).toBe('applied')
  return owner.read()
}

it('edits only an explicitly mapped live HTML field, discards, saves and requires fresh evidence after reopening', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'cw04-html-')), workspace = join(root, 'pages'), file = join(workspace, page)
  const { host, documents } = createMarkdownTestHost(join(root, 'journal'))
  const files = new WorkspaceFilesDesktopService(host.files)
  const preview = new HtmlPreviewService({ readDocument: documents.read, networkOwner: () => null, currentMainFrame: () => null })
  files.attachHtmlPreview(preview)
  onTestFinished(() => preview.dispose())
  onTestFinished(async () => { await closeTestDocuments(host); await rm(root, { recursive: true, force: true }) })
  await mkdir(workspace)
  await writeFile(file, original)
  const open = async () => {
    const { documentId } = await documents.open(file)
    onTestFinished(workbenchSelection.register(documentId, () => documents.read(documentId)))
    return host.registry.get(documentId)
  }
  let owner = await open()
  const identity = ({ documentId, epoch, revision }: DocumentSnapshot) => ({
    type: 'html-preview.table-plan' as const, documentId, epoch, baseRevision: revision,
  })
  const commit = async (snapshot: DocumentSnapshot, workbook: Uint8Array, observed?: string, mappings = targets) => {
    const plan = await files.operate({ ...identity(snapshot), workbook, source, original: observed, targets: mappings })
    await commitHtmlTableUpdate(plan, documents)
    return plan
  }
  await commitHtmlSource(owner.read(), edited, documents)
  const start = owner.read()
  const candidate = await files.operate({ ...identity(start), workbook: v2, original: edited, source,
    targets: [{ field: 'remaining', valueColumn: '余位' }] })
  expect(candidate).toMatchObject({ status: 'candidate', candidates: [{ field: 'remaining', expected: '4' }] })
  await commitHtmlTableUpdate(candidate, documents)
  expect(await files.operate({ ...identity(start), workbook: v2, original: edited, targets })).toMatchObject({ status: 'candidate' })
  expect((await commit(start, v2, original)).status).toBe('candidate')
  expect(owner.read().revision).toBe(start.revision)
  const result = await commit(start, v2, edited)
  expect(result.reviews).toContainEqual(expect.objectContaining({ current: '仅余三席', status: 'needs-review' }))
  expect(owner.read()).toMatchObject({ dirty: true, undoDepth: start.undoDepth + 1, model: { source: updated } })
  expect((await history(owner, 'undo')).model.source).toBe(edited)
  await expect(commitHtmlTableUpdate(result, documents)).rejects.toThrow('网页已经变化')
  expect((await history(owner, 'redo')).model.source).toBe(updated)
  expect(await readFile(file, 'utf8')).toBe(original)
  await documents.close(owner.documentId, true)
  owner = await open()
  expect(owner.read().model.source).toBe(original)
  await commitHtmlSource(owner.read(), edited, documents)
  await commit(owner.read(), v2, edited)
  const current = owner.read()
  expect((await commit(current, v2, updated)).status).toBe('noop')
  expect(owner.read().revision).toBe(current.revision)
  expect(await documents.save(owner.documentId)).toMatchObject({ dirty: false })
  expect(await readFile(file, 'utf8')).toBe(updated)
  clean(await readFile(file, 'utf8'))
  await documents.close(owner.documentId)
  owner = await open()
  expect((await commit(owner.read(), v1)).status).toBe('candidate')
  expect(owner.read()).toMatchObject({ dirty: false, model: { source: updated } })
  await commit(owner.read(), v1, updated, [{ ...targets[0], baseline: 4 }])
  expect(owner.read().model.source).toBe(edited)
  const hand = edited.replace('>3</output>', '>9</output>')
  await commitHtmlSource(owner.read(), hand, documents)
  expect((await commit(owner.read(), variant, hand)).status).toBe('conflict')
  expect(owner.read().model.source).toBe(hand)
  expect(await readdir(workspace)).toEqual([page])
}, 30000)

async function replace(owner: DocumentSession, bytes: Uint8Array) {
  const snapshot = owner.read()
  const state = installExternalSession(owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(modelToProjectData(snapshot.model), path))
  const review = compareExternal(state, snapshot, { [path]: bytes })
  expect(review.items.length).toBeGreaterThan(0)
  await applyExternal(owner, state, snapshot, review.reviewId, [])
  return state.info
}

async function firstDelivery() {
  const h = await glxOfficeSession({ [page]: original })
  const { documentId, epoch } = h
  expect(await operateGlx(h.host, null!, { type: 'bind-schedule', documentId, epoch, baseRevision: h.session.revision,
    path, bytes: v1, source, targets: links })).toMatchObject({ revision: h.initial.revision + 1 })
  expect(h.snapshot().bindings.links[0].from).toMatchObject({ ...source, path, field: 'E2', valueColumn: '余位' })
  return h
}

async function author(owner: DocumentSession, html: string) {
  const session = createGlxProjectSession(owner, { actor: 'human' }), data = session.snapshot()
  data.files[page] = html
  await session.commit(data, session.revision)
}

it('commits the GLX book, keyed links and unsaved page together and separates history, copy, save and cold reopen', async () => {
  const h = await firstDelivery(), file = join(h.root, '艺术节.glx')
  const { host } = h
  const delivery = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(h.root, 'journal', 'delivery')),
    authorize: async ({ runId }) => { if (runId !== 'approved') throw new Error('未授权保存手改') },
    resolveSaveDestination: async () => undefined, resolveExportDestination: async () => null,
    writer: workbenchExportWriter,
  })
  const save = ({ documentId, epoch, revision }: DocumentSnapshot, runId: string) =>
    delivery.save({ runId, documentId, epoch, baseRevision: revision, operationId: randomUUID(), requestDigest: randomUUID() })
  const disk = async () => modelToProjectData(await readGlxModel(file))
  const saved = await host.saveGlx(h.documentId, file)
  await author(h.owner, edited)
  const before = h.owner.read()
  expect((await replace(h.owner, v2)).message).toContain('复核')
  expect(h.owner.read()).toMatchObject({ dirty: true, revision: before.revision + 1, undoDepth: before.undoDepth + 1,
    binding: saved.binding })
  expect(h.owner.readSavedModel()).toEqual(saved.model)
  expect(h.snapshot().files[page]).toBe(updated)
  expect(h.snapshot().bindings.links.map(link => link.from.field)).toEqual(['E3', 'B3'])
  expect((await locate(h.bytes(path))).fields.remaining).toBe(4)
  const prior = await h.history('undo')
  expect(prior.files[page]).toBe(edited)
  expect(prior.bindings.links[0].from.field).toBe('E2')
  expect((await locate(h.bytes(path))).fields.remaining).toBe(3)
  expect((await h.history('redo')).files[page]).toBe(updated)
  expect((await disk()).files[page]).toBe(original)
  await host.operate({ type: 'close', documentId: h.documentId, discardDirty: true })
  const reopened = await host.open(file), owner = host.registry.get(reopened.documentId)
  expect(modelToProjectData(owner.read().model).files[page]).toBe(original)
  await author(owner, edited)
  await replace(owner, v2)
  const live = owner.read()
  expect(await save(live, 'update-only')).toMatchObject({ status: 'rejected', reason: '未授权保存手改', dirty: true })
  expect((await disk()).files[page]).toBe(original)
  const failure = vi.spyOn(host.glx(owner.documentId), 'saveContainer')
    .mockRejectedValueOnce(new DocumentSaveFailure('not-published', new Error('磁盘已满')))
  await expect(host.saveGlx(owner.documentId)).rejects.toThrow('磁盘已满')
  failure.mockRestore()
  expect(modelToProjectData(owner.read().model).files[page]).toBe(updated)
  expect((await disk()).files[page]).toBe(original)
  dialog.path = join(h.root, '独立.glx')
  dialog.profile = join(h.root, 'profile')
  const copy = await saveIndependentCourseCopy(null!, host, owner.documentId, reopened.epoch)
  const detached = modelToProjectData(await readGlxModel(copy!.path))
  expect(detached.files[page]).toBe(updated)
  expect(detached.bindings).toEqual(modelToProjectData(live.model).bindings)
  expect(detached.manifest.projectId).not.toBe(modelToProjectData(live.model).manifest.projectId)
  expect(owner.read()).toMatchObject({ revision: live.revision, dirty: true, binding: live.binding })
  expect(owner.readSavedModel()).toEqual(reopened.model)
  expect((await disk()).files[page]).toBe(original)
  expect(await save(live, 'approved')).toMatchObject({ status: 'saved', savedRevision: live.revision, dirty: false })
  await host.operate({ type: 'close', documentId: owner.documentId })
  const cold = await host.open(file), next = host.registry.get(cold.documentId)
  expect(JSON.parse(new TextDecoder().decode(cold.model.resources.assets['.guoling/bindings.json'])).links[0].from)
    .toMatchObject({ ...source, field: 'E3', valueColumn: '余位' })
  const incoming = join(h.root, path)
  await writeFile(incoming, variant)
  const follow = installExternalSession(next, { sourcePath: path, origin: incoming, linked: true, version: 'current' },
    originals(modelToProjectData(cold.model), path))
  await followSource(next, follow)
  expect(follow.info.pending).toBe(0)
  expect(modelToProjectData(next.read().model).files[page]).toBe(updated.replace(date, changedDate))
  await replace(next, v1)
  expect(modelToProjectData(next.read().model).files[page]).toBe(edited)
}, 40000)

it('does not install a durable result link for raw columns or adopt an unverified first delivery', async () => {
  const h = await glxOfficeSession({ [page]: original })
  const raw = await xlsx([a, b], sheet => sheet.spliceColumns(5, 1))
  const bind = (bytes: Uint8Array) => bindScheduleToProject(h.owner, { expectedRevision: h.session.revision,
    path, bytes, source, targets: links })
  await expect(bind(raw)).rejects.toMatchObject({ adoptSource: false, conflicts: [
    expect.objectContaining({ field: 'remaining', issues: [expect.objectContaining({ code: 'non-persistent-derivation' })] })] })
  await expect(bind(v2)).rejects.toMatchObject({ adoptSource: false })
  expect(h.session.revision).toBe(h.initial.revision)
  expect(h.snapshot().files[path]).toBeUndefined()
  expect(h.snapshot().bindings.links).toEqual([])
})

it('retains candidates and the old book on a same-source conflict, including unresolved targets and invalid caches', async () => {
  const h = await firstDelivery()
  for (const [html, status] of [[edited.replace('>3</output>', '>8</output>'), 'conflict'],
    [edited.replace('>3</output>', '>仅余三席</output>'), 'needs-review'],
    [edited + '<b id="remaining">3</b>', 'unlinked']] as const) {
    await author(h.owner, html)
    const before = h.session.revision
    await expect(replace(h.owner, variant)).rejects.toMatchObject({ adoptSource: false,
      safeUpdates: [expect.objectContaining({ field: 'event-date', expected: changedDate })],
      conflicts: [expect.objectContaining({ field: 'remaining', status })] })
    expect(h.session.revision).toBe(before)
    expect(h.snapshot().files[page]).toBe(html)
    expect(h.snapshot().bindings.links[0].from.field).toBe('E2')
  }
  await author(h.owner, edited)
  const stale = await xlsx([b, a2], invalid.find(([code]) => code === 'cache-mismatch')![1])
  await expect(replace(h.owner, stale)).rejects.toMatchObject({ adoptSource: false })
  expect((await locate(h.bytes(path))).fields.remaining).toBe(3)
  const wrong = h.snapshot()
  wrong.bindings.links[0].from.lastValue = 8
  wrong.files[page] = edited.replace('>3</output>', '>8</output>')
  await h.session.commit(wrong, h.session.revision)
  await expect(replace(h.owner, v2)).rejects.toMatchObject({ adoptSource: false })
  expect(h.snapshot().files[page]).toBe(wrong.files[page])
  await h.history('undo')
  await replace(h.owner, v2)
  expect(h.snapshot().files[page]).toBe(updated)
}, 20000)

it('updates a numeric record and leaves old coordinate links on E2; an independent export carries no relationship', async () => {
  const script = '<script>const rows=[{id:"east",n:3},{id:"west",n:3}];document.querySelector("i").textContent=rows[0].n</script>'
  const html = original + script
  const h = await glxOfficeSession({ [page]: html })
  const field = recordReadings(page, html).find(hit => hit.key.includes('east'))!.key
  await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes: v1, source,
    targets: [...links, { id: 'record', valueColumn: '余位', to: { path: page, field } }] })
  const data = h.snapshot()
  data.bindings.links.push({ id: 'legacy', from: { path, sheet: source.sheet, field: 'E2' }, to: { path: page, field: 'legacy' } })
  data.files[page] += '<b id="legacy">3</b>'
  await h.session.commit(data, h.session.revision)
  await author(h.owner, String(data.files[page]).replace('id="legacy">3', 'id="legacy">9'))
  await expect(replace(h.owner, v2)).rejects.toMatchObject({ adoptSource: false,
    safeUpdates: [expect.objectContaining({ field: 'remaining' }), expect.objectContaining({ field })] })
  await h.history('undo')
  await replace(h.owner, v2)
  expect(h.snapshot().files[page]).toContain('{id:"east",n:4},{id:"west",n:3}')
  expect(h.snapshot().files[page]).toContain('id="legacy">18<')
  const { html: exported } = await compileDelivery(projectDelivery(h.snapshot(), { programPath: page }))
  clean(exported)
  expect(exported).toContain('>4</output>')
  const imported = await glxOfficeSession({ [page]: exported, [path]: v2 })
  await replace(imported.owner, v1)
  expect(imported.snapshot().bindings.links).toEqual([])
  expect(imported.snapshot().files[page]).toBe(exported)
}, 20000)

it('B1 keeps unsaved A/容量=30 when B moves into C2 with the same value', async () => {
  const h = await firstDelivery()
  await h.save()
  const origin = join(h.root, path)
  await writeFile(origin, v2)
  const state = installExternalSession(h.owner, { sourcePath: path, origin, linked: true, version: 'current' },
    originals(h.snapshot(), path))
  await h.edit(path, [{ sheet: source.sheet, cell: 'C2', value: 30 }])
  const before = h.owner.read()
  expect(before.dirty).toBe(true)
  expect(h.snapshot().files[page]).toContain('>13</output>')
  await followSource(h.owner, state)
  expect(state.pending?.plan?.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer',
    reason: expect.stringContaining('业务键') }])
  expect(h.owner.read()).toMatchObject({ revision: before.revision, dirty: true, undoDepth: before.undoDepth })
  expect((await locate(h.bytes(path))).fields).toMatchObject({ capacity: 30, remaining: 13 })
  expect(h.snapshot().files[page]).toContain('>13</output>')
  expect(h.snapshot().bindings.links[0].from.field).toBe('E2')
}, 20000)

it('B1 defers a shared column edit and ambiguous keys, and merges disjoint cells at stable owners', async () => {
  const h = await firstDelivery()
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(h.snapshot(), path))
  await h.edit(path, [{ sheet: source.sheet, cell: 'C2', value: 25 }])
  const snapshot = h.owner.read()
  for (const rows of [
    [['A', date, 24, 17, 7, ...a.slice(5)], b], [a, a], [a], [a, b, ['C', ...b.slice(1)]],
  ]) {
    const review = compareExternal(state, snapshot, { [path]: await xlsx(rows) })
    expect(review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer', reason: expect.stringContaining('业务键') }])
  }
  const review = compareExternal(state, snapshot, { [path]: await xlsx([a2, b]) })
  expect(review.items[0].suggested).toBe('merged')
  await applyExternal(h.owner, state, snapshot, review.reviewId, [])
  expect((await locate(h.bytes(path))).fields).toMatchObject({ capacity: 25, registered: 16, remaining: 9 })
  expect(h.snapshot().files[page]).toContain('>9</output>')
}, 20000)

it('B2 saves the dialog operation without downgrading A to the coordinate now owned by B', async () => {
  const h = await firstDelivery()
  const data = h.snapshot()
  const link = data.bindings.links[0]
  link.from.lastValue = 3
  await h.session.commit(data, h.session.revision)
  const { binding, operation } = cellBindingEdit(link, { path, sheet: source.sheet, field: 'E2' }, link.to)
  expect(binding.from).toEqual(link.from)
  await operateGlx(h.host, null!, { type: 'project', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, operations: [operation] })
  expect(h.snapshot().bindings.links[0].from).toEqual(link.from)
  await operateGlx(h.host, null!, { type: 'project', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, operations: [{ op: 'binding.update', bindingId: link.id,
      patch: { from: { path, sheet: source.sheet, field: '$e$2' } } }] })
  expect(h.snapshot().bindings.links[0].from).toEqual(link.from)
  await replace(h.owner, v2)
  expect(h.snapshot().bindings.links[0].from).toEqual({ ...link.from, field: 'E3', lastValue: 4 })
  expect(h.snapshot().files[page]).toBe(original.replace('>3</output>', '>4</output>'))
  const other = { path, sheet: source.sheet, field: 'D2' }
  expect(cellBindingEdit(link, other, link.to).binding.from).toEqual(other)
})

it('B3 checks raw E3 before merging a separate sheet and ignores an unconsumed cache on B', async () => {
  const book = (rows: (string | number)[][], stale?: number) => xlsx(rows, sheet => {
    sheet.workbook.addWorksheet('工作笔记').getCell('A1').value = 1
    if (stale) sheet.getCell('E' + stale).value = { formula: 'C' + stale + '-D' + stale, result: 3 }
  })
  const h = await glxOfficeSession({ [page]: original })
  await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes: await book([a, b]),
    source, targets: links })
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(h.snapshot(), path))
  await h.edit(path, [{ sheet: '工作笔记', cell: 'A1', value: 2 }])
  const before = h.owner.read()
  const apply = async (stale: number) => {
    const review = compareExternal(state, before, { [path]: await book([b, a2], stale) })
    expect(review.items[0].suggested).toBe('merged')
    return applyExternal(h.owner, state, before, review.reviewId, [], true)
  }
  await expect(apply(3)).rejects.toMatchObject({ adoptSource: false, conflicts: [
    expect.objectContaining({ field: 'remaining', issues: [expect.objectContaining({ code: 'cache-mismatch', cell: 'E3' })] })] })
  expect(state.pending?.plan?.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer',
    reason: expect.stringMatching(/cache-mismatch.*E3/) }])
  expect(h.owner.read().revision).toBe(before.revision)
  expect(h.snapshot().files[page]).toBe(original)
  expect((await locate(h.bytes(path))).fields.remaining).toBe(3)
  await apply(2)
  const merged = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
  expect(merged.snapshot.inspection.sheets[1].cells[0].value).toBe(2)
  expect(h.snapshot().files[page]).toContain('>4</output>')
}, 20000)

async function standalone(html: string) {
  const root = await mkdtemp(join(tmpdir(), 'cw04-live-')), file = join(root, page)
  const { host, documents } = createMarkdownTestHost(join(root, 'journal'))
  await writeFile(file, html)
  const snapshot = await documents.open(file)
  const { documentId, epoch, revision } = snapshot
  const dispose = workbenchSelection.register(documentId, () => documents.read(documentId))
  const plan = (workbook: Uint8Array, mappings = targets) => prepareHtmlTableUpdate(snapshot, {
    type: 'html-preview.table-plan', documentId, epoch, baseRevision: revision,
    bindingVersion: htmlPreviewBindingVersion(snapshot.binding), workbook, source, original: html, targets: mappings,
  })
  return { documents, snapshot, root, plan, close: async () => {
    dispose()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  } }
}

it.each([
  [20, 21, -1, 'over-capacity'], [-1, 0, -1, 'negative-seats'], [20, -1, 21, 'negative-seats'],
  [20, 16, -1, 'negative-seats'], [20.5, 16, 4.5, 'non-integer-seats'], [20, 16.5, 3.5, 'non-integer-seats'],
  [20, 16, 4.5, 'non-integer-seats'],
] as const)('B4 rejects every seat field for %s capacity, %s registered and %s remaining', async (capacity, registered, remaining, code) => {
  const html = original + '<span id="registered">17</span><span id="capacity">20</span>'
  const h = await standalone(html)
  onTestFinished(h.close)
  const bytes = await xlsx([['A', date, capacity, registered, remaining], b], sheet => {
    if (capacity - registered !== remaining) sheet.getCell('E2').value = remaining
  })
  expect((await locate(bytes)).fields).toEqual({ date })
  for (const target of [{ field: 'registered', valueColumn: '已报', baseline: 17 },
    { field: 'capacity', valueColumn: '容量', baseline: 20 }, targets[0]]) {
    const plan = await h.plan(bytes, [target])
    expect(plan.issues).toContainEqual(expect.objectContaining({ code }))
    expect(plan).toMatchObject({ status: 'conflict', conflicts: [{ field: target.field, status: 'unlinked' }] })
    expect(plan.source).toBeUndefined()
    await commitHtmlTableUpdate(plan, h.documents)
  }
  expect(await h.documents.read(h.snapshot.documentId)).toMatchObject({ revision: h.snapshot.revision, model: { source: html } })
})

it('B5 preserves the hand-edited string type on east.n and rejects adoption', async () => {
  const html = original + '<script>const rows=[{id:"east",n:3},{id:"west",n:3}]</script>'
  const field = recordReadings(page, html).find(hit => hit.key.includes('east'))!.key
  const h = await glxOfficeSession({ [page]: html })
  await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes: v1, source,
    targets: [{ id: 'east', valueColumn: '余位', to: { path: page, field } }] })
  const hand = html.replace('n:3', 'n:"3"')
  await author(h.owner, hand)
  const before = h.session.revision
  await expect(replace(h.owner, v2)).rejects.toMatchObject({ adoptSource: false, conflicts: [
    expect.objectContaining({ field, baseline: 3, current: '3', expected: 4, status: 'conflict' })] })
  expect(h.session.revision).toBe(before)
  expect(h.snapshot().files[page]).toBe(hand)
  expect((await locate(h.bytes(path))).fields.remaining).toBe(3)
})

it('B5 distinguishes JSON numbers from strings independently of DOM text formatting', () => {
  const path = 'rows.json', text = '{"rows":[{"id":"east","n":3}]}'
  const field = recordReadings(path, text)[0].key
  const plan = (source: string) => planTableFields({ [path]: source }, [{ path, field, baseline: 3, expected: 4 }])
  expect(plan(text).changes[path]).toBe(text.replace(':3', ':4'))
  expect(plan(text.replace(':3', ':"3"'))).toMatchObject({ adoptSource: false, changes: {},
    conflicts: [{ status: 'conflict', baseline: 3, current: '3', expected: 4 }] })
})

it('B6 refuses a static patch when the page script controls #remaining', async ({ onTestFinished }) => {
  const html = original + "<script>document.getElementById('remaining').textContent='9'</script>"
  const issue = expect.objectContaining({ code: 'script-overwrite', message: expect.stringMatching(/脚本.*重新定位/) })
  const standalonePage = await standalone(html)
  onTestFinished(standalonePage.close)
  const plan = await standalonePage.plan(v2)
  expect(plan).toMatchObject({ status: 'conflict', issues: [issue] })
  expect(plan.source).toBeUndefined()
  const h = await firstDelivery()
  await author(h.owner, html)
  const before = h.session.revision
  await expect(replace(h.owner, v2)).rejects.toMatchObject({ adoptSource: false, conflicts: [
    expect.objectContaining({ field: 'remaining', status: 'conflict', issues: [issue] })] })
  expect(h.session.revision).toBe(before)
  expect(h.snapshot().files[page]).toBe(html)
  expect((await locate(h.bytes(path))).fields.remaining).toBe(3)
})

it('rejects an old HTML plan after Save As changes only bindingVersion in the same session', async ({ onTestFinished }) => {
  const h = await standalone(original)
  onTestFinished(h.close)
  const plan = await h.plan(v2)
  expect(plan).toMatchObject({ status: 'update', bindingVersion: htmlPreviewBindingVersion(h.snapshot.binding) })
  const file = join(h.root, '另存.html')
  const after = await h.documents.save(plan.documentId, file)
  expect(after).toMatchObject({ documentId: plan.documentId, epoch: plan.epoch, revision: plan.revision, model: { source: original } })
  expect(htmlPreviewBindingVersion(after.binding)).not.toBe(plan.bindingVersion)
  await expect(commitHtmlTableUpdate(plan, h.documents)).rejects.toThrow('网页已经变化')
  expect(await h.documents.read(plan.documentId)).toMatchObject({ revision: plan.revision, dirty: false, model: { source: original } })
  expect(await readFile(file, 'utf8')).toBe(original)
})

it('B1 defers swapped 日期 and 已报 columns even when the locally edited 容量 column stays put', async () => {
  const h = await firstDelivery()
  const incoming = await xlsx([a2, b], sheet => {
    sheet.getColumn('B').values = ['已报', a2[3], b[3]]
    sheet.getColumn('D').values = ['日期', date, b[1]]
    sheet.getCell('E2').value = { formula: 'C2-B2', result: 4 }
    sheet.getCell('E3').value = { formula: 'C3-B3', result: 18 }
  })
  expect(await locate(incoming)).toMatchObject({ cells: { date: 'D2', registered: 'B2' },
    fields: { date, registered: 16, remaining: 4 }, issues: [] })
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(h.snapshot(), path))
  await h.edit(path, [{ sheet: source.sheet, cell: 'C2', value: 30 }])
  const before = h.owner.read()
  const review = compareExternal(state, before, { [path]: incoming })
  expect(review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer',
    reason: expect.stringContaining('业务键') }])
  await applyExternal(h.owner, state, before, review.reviewId, [])
  expect(h.owner.read()).toMatchObject({ revision: before.revision, dirty: true, undoDepth: before.undoDepth })
  expect(await locate(h.bytes(path))).toMatchObject({ cells: { date: 'B2', registered: 'D2' },
    fields: { capacity: 30, registered: 17, remaining: 13 } })
  expect(h.snapshot().files[page]).toBe(original.replace('>3</output>', '>13</output>'))
}, 20000)

it.each([['F3', 'remaining'], ['E2', 'legacy']] as const)(
  'B3 blocks the automatic merge when raw %s is consumed by %s', async (cell, field) => {
    const notes = (sheet: ExcelJS.Worksheet) => { sheet.workbook.addWorksheet('工作笔记').getCell('A1').value = 1 }
    const html = field === 'legacy' ? original + '<b id="legacy">3</b>' : original
    const h = await glxOfficeSession({ [page]: html })
    await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes: await xlsx([a, b], notes),
      source, targets: links })
    if (field === 'legacy') {
      const data = h.snapshot()
      data.bindings.links.push({ id: field, from: { path, sheet: source.sheet, field: cell }, to: { path: page, field } })
      await h.session.commit(data, h.session.revision)
    }
    const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
      originals(h.snapshot(), path))
    await h.edit(path, [{ sheet: '工作笔记', cell: 'A1', value: 2 }])
    const before = h.owner.read()
    const incoming = await xlsx([b, a2], sheet => {
      notes(sheet)
      if (cell === 'F3') {
        sheet.getCell('F3').value = { formula: 'D3', result: 17 }
        sheet.getCell('E3').value = { formula: 'C3-F3', result: 4 }
      } else sheet.getCell('E2').value = { formula: 'C2-D2', result: 3 }
    })
    const raw = await projectEmbeddedWorkbook({ id: path, bytes: incoming })
    expect(raw.cacheMismatches).toMatchObject([{ sheet: source.sheet, cell }])
    const review = compareExternal(state, before, { [path]: incoming })
    expect(review.items[0].suggested).toBe('merged')
    const rejected = {
      adoptSource: false, conflicts: [{ field, issues: [expect.objectContaining({ code: 'cache-mismatch', cell })] }],
    }
    const returned = [{ id: review.items[0].id, choice: 'returned' as const }]
    await expect(applyExternal(h.owner, state, before, review.reviewId, returned)).rejects.toMatchObject(rejected)
    await expect(applyExternal(h.owner, state, before, review.reviewId, [], true)).rejects.toMatchObject(rejected)
    expect(state.pending?.plan?.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer',
      reason: expect.stringMatching(new RegExp('cache-mismatch.*' + cell)) }])
    expect(h.owner.read()).toMatchObject({ revision: before.revision, dirty: true, undoDepth: before.undoDepth })
    expect(h.snapshot().files[page]).toBe(html)
    const current = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
    expect(locateScheduleRecord(current, source)).toMatchObject({ row: 2, fields: { remaining: 3 } })
    expect(current.snapshot.inspection.sheets[1].cells[0].value).toBe(2)
  }, 20000)

it('B4 keeps 已报 at 17 when a stale 容量 cache masks overbooking without a 余位 column', async () => {
  const html = '<!doctype html><meta charset="utf-8"><output id="registered">17</output>'
  const h = await standalone(html)
  onTestFinished(h.close)
  const bytes = await xlsx([a, b], sheet => {
    sheet.spliceColumns(5, 1)
    sheet.getCell('C2').value = { formula: '10+10', result: 22 }
    sheet.getCell('D2').value = 21
  })
  expect((await locate(bytes)).fields).toEqual({ date })
  const plan = await h.plan(bytes, [{ field: 'registered', valueColumn: '已报', baseline: 17 }])
  expect(plan.issues).toContainEqual(expect.objectContaining({ code: 'cache-mismatch', cell: 'C2' }))
  expect(plan.issues).toContainEqual(expect.objectContaining({ code: 'over-capacity' }))
  expect(plan).toMatchObject({ status: 'conflict',
    conflicts: [{ field: 'registered', baseline: '17', current: '17', status: 'unlinked' }] })
  expect(plan.source).toBeUndefined()
  await commitHtmlTableUpdate(plan, h.documents)
  expect(await h.documents.read(h.snapshot.documentId)).toMatchObject({ revision: h.snapshot.revision, model: { source: html } })
})

function addSheetB(sheet: ExcelJS.Worksheet, stale = false) {
  const other = sheet.workbook.addWorksheet('B')
  other.getCell('A1').value = 1
  other.getCell('E2').value = { formula: '1+1', result: stale ? 3 : 2 }
}

async function checkCacheUpdate(base: Uint8Array, incoming: Uint8Array, stale: 'F3' | 'F2' | 'B!E2' | undefined,
  localFormula?: string) {
  const raw = await projectEmbeddedWorkbook({ id: path, bytes: incoming })
  expect(raw.cacheMismatches ?? []).toEqual(stale === 'B!E2' ? [{ sheet: 'B', cell: 'E2' }]
    : stale ? [{ sheet: source.sheet, cell: stale }] : [])
  const h = await glxOfficeSession({ [page]: original })
  await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes: base, source, targets: links })
  const state = installExternalSession(h.owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(h.snapshot(), path))
  await h.edit(path, [localFormula ? { sheet: source.sheet, cell: 'E2', value: { formula: localFormula } }
    : { sheet: 'B', cell: 'A1', value: 2 }])
  const before = h.owner.read()
  const review = compareExternal(state, before, { [path]: incoming })
  expect(review.items[0].suggested).toBe('merged')
  const blocked = stale === 'F3' || stale === 'F2'
  if (blocked) {
    const issue = expect.objectContaining({ code: 'cache-mismatch', sheet: source.sheet, cell: stale })
    const rejected = { adoptSource: false, conflicts: [{ field: 'remaining', issues: [issue] }] }
    const choice = localFormula ? 'merged' : 'returned'
    await expect(applyExternal(h.owner, state, before, review.reviewId, [{ id: review.items[0].id, choice }]))
      .rejects.toMatchObject(rejected)
    const automatic = compareExternal(state, before, { [path]: incoming })
    expect(automatic.items[0].suggested).toBe('merged')
    await expect(applyExternal(h.owner, state, before, automatic.reviewId, [], true)).rejects.toMatchObject(rejected)
    expect(state.pending?.plan?.review.items).toMatchObject([{ kind: 'conflict', suggested: 'defer',
      reason: expect.stringMatching(new RegExp('cache-mismatch.*' + stale)) }])
    expect(h.owner.read()).toMatchObject({ revision: before.revision, dirty: true, undoDepth: before.undoDepth })
  } else {
    await applyExternal(h.owner, state, before, review.reviewId, [], true)
    expect(state.info.pending).toBe(0)
  }
  expect(h.snapshot().files[page]).toBe(blocked ? original : original.replace('>3</output>', '>4</output>'))
  const current = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
  expect(locateScheduleRecord(current, source).fields.remaining).toBe(blocked ? 3 : 4)
  const [schedule, other] = current.snapshot.inspection.sheets
  if (localFormula) expect(schedule.cells.find(c => c.cell === 'E2')?.formula).toBe(localFormula)
  else expect(other.cells.find(c => c.cell === 'A1')?.value).toBe(2)
}

it.each([
  ['B3-1a', 'C3-INDIRECT("F3")', 'F3'],
  ['B3-1b', 'C3-INDIRECT("F"&ROW())', 'F3'],
  ['B3-1b', 'C3-INDIRECT("F"&ROW())', undefined],
  ['B3-1a', 'C3-INDIRECT("F3")', 'B!E2'],
] as const)('%s checks E3=%s with stale cache at %s', async (_, formula, stale) => {
  const base = await xlsx([a, b], addSheetB)
  const incoming = await xlsx([b, a2], sheet => {
    addSheetB(sheet, stale === 'B!E2')
    sheet.getCell('F3').value = { formula: 'D3', result: stale === 'F3' ? 17 : 16 }
    sheet.getCell('E3').value = { formula, result: 4 }
  })
  await checkCacheUpdate(base, incoming, stale)
}, 20000)

it.each([['C2-F2', 'F2'], ['C2-INDIRECT("F2")', 'F2'], ['C2-D2+0', 'B!E2']] as const)(
  'B3-2 checks the local E2=%s against the incoming stale cache at %s', async (formula, stale) => {
    const base = await xlsx([a, b], sheet => {
      addSheetB(sheet)
      sheet.getCell('F2').value = { formula: 'D2', result: 17 }
    })
    const incoming = await xlsx([a2, b], sheet => {
      addSheetB(sheet, stale === 'B!E2')
      sheet.getCell('F2').value = { formula: 'D2', result: stale === 'F2' ? 17 : 16 }
    })
    await checkCacheUpdate(base, incoming, stale, formula)
  }, 20000)

type CacheSession = Awaited<ReturnType<typeof glxOfficeSession>>

async function cacheSession(bytes: Uint8Array, html = original) {
  const h = await glxOfficeSession({ [page]: html })
  await bindScheduleToProject(h.owner, { expectedRevision: h.session.revision, path, bytes, source, targets: links })
  return h
}

function checkout(h: CacheSession, wholeProject = false) {
  const sourcePath = wholeProject ? undefined : path
  return installExternalSession(h.owner, { sourcePath, origin: sourcePath ?? '艺术节.glx', linked: false, version: 'current' },
    originals(h.snapshot(), sourcePath))
}

async function applyCacheCase(h: CacheSession, state: ReturnType<typeof checkout>, incoming: ReturnType<typeof originals>,
  mode: 'direct' | 'returned' | 'merged' | 'automatic', blocked?: { sheet: string; cell: string; field?: string }) {
  const before = h.owner.read(), html = h.snapshot().files[page]
  // A rejected merge changes the suggestion to defer. Always start a fresh review for the next path.
  const review = compareExternal(state, before, incoming)
  const item = review.items.find(row => row.path === path)!
  if (mode !== 'returned') expect(item.suggested).toBe(mode === 'direct' ? 'returned' : 'merged')
  const result = applyExternal(h.owner, state, before, review.reviewId,
    mode === 'returned' || mode === 'merged' ? [{ id: item.id, choice: mode }] : [], mode === 'automatic')
  if (!blocked) {
    await result
    expect(state.info.pending).toBe(0)
    expect(h.session.revision).toBe(before.revision + 1)
    return
  }
  const { sheet, cell, field = 'remaining' } = blocked
  const issue = expect.objectContaining({ code: 'cache-mismatch', sheet, cell })
  await expect(result).rejects.toMatchObject({ adoptSource: false, conflicts: [{ field, issues: [issue] }],
    ...(mode === 'direct' && { safeUpdates: [expect.objectContaining({ field: 'event-date', expected: changedDate })] }) })
  expect(h.owner.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth })
  expect(h.snapshot().files[page]).toBe(html)
}

it.each([
  ['INDIRECT("Data!F2")', 'Data!F2'],
  ['OFFSET(Data!$D$2,0,2)', 'Data!F2'],
  ['INDIRECT("Data!F2")', 'B!E2'],
])('B3-1a checks MyCount=%s with stale %s on direct, returned and automatic adoption', async (definition, stale) => {
  const base = await xlsx([a, b], sheet => {
    addSheetB(sheet)
    const data = sheet.workbook.addWorksheet('Data')
    data.getCell('D2').value = 17
    data.getCell('F2').value = { formula: 'D2', result: 17 }
  })
  const pkg = new OfficePackage(await xlsx([a2, b], sheet => {
    addSheetB(sheet, stale === 'B!E2')
    const data = sheet.workbook.addWorksheet('Data')
    data.getCell('D2').value = 16
    data.getCell('F2').value = { formula: 'D2', result: stale === 'Data!F2' ? 17 : 16 }
    if (stale === 'Data!F2') sheet.getCell('B2').value = changedDate
    sheet.getCell('E2').value = { formula: 'C2-MyCount', result: 4 }
    sheet.workbook.definedNames.add('Data!$F$2', 'MyCount')
  }))
  // ExcelJS writes named ranges only. Replace that one definition with a real formula.
  const main = pkg.main()
  descendants(pkg.xml(main), NS.sheet, 'definedName').find(node => node.getAttribute('name') === 'MyCount')!.textContent = definition
  pkg.write(main)
  const incoming = pkg.save(), raw = await projectEmbeddedWorkbook({ id: path, bytes: incoming })
  const blocked = stale === 'Data!F2' ? { sheet: 'Data', cell: 'F2' } : undefined
  expect(raw.cacheMismatches).toEqual([blocked ?? { sheet: 'B', cell: 'E2' }])
  expect(raw.snapshot.inspection.sheets[0].cells.find(c => c.cell === 'E2')?.value).toBe(4)
  for (const mode of ['direct', 'returned', 'automatic'] as const) {
    const h = await cacheSession(base), state = checkout(h)
    if (mode !== 'direct') await h.edit(path, [{ sheet: 'B', cell: 'A1', value: 2 }])
    await applyCacheCase(h, state, { [path]: incoming }, mode, blocked)
    expect(h.snapshot().files[page]).toBe(blocked ? original : original.replace('>3</output>', '>4</output>'))
  }
}, 20000)

it.each([
  ['B', 'Data'],
  ['Data', source.sheet],
  ['B', 'Other'],
  ['Data', 'Other'],
] as const)('B3-1a checks cross-sheet %s!MyCount with a stale cache on %s', async (scope, stale) => {
  const blocked = stale === 'Other' ? undefined : { sheet: stale, cell: 'F2' }
  const book = (incoming: boolean) => xlsx([incoming ? a2 : a, b], sheet => {
    const otherB = sheet.workbook.addWorksheet('B')
    otherB.getCell('A1').value = 1
    otherB.getCell('E2').value = { formula: '16+1', result: 17 }
    const data = sheet.workbook.addWorksheet('Data')
    const count = incoming && scope === 'B' ? 16 : 17
    data.getCell('D2').value = count
    data.getCell('F2').value = { formula: 'D2', result: stale === 'Data' ? 17 : count }
    sheet.getCell('F2').value = { formula: 'D2', result: incoming && stale !== source.sheet ? 16 : 17 }
    sheet.workbook.addWorksheet('Other').getCell('Z9').value = { formula: '1+1', result: incoming && !blocked ? 3 : 2 }
    if (!incoming) return
    if (blocked) sheet.getCell('B2').value = changedDate
    sheet.getCell('E2').value = { formula: 'C2-' + scope + '!MyCount', result: 4 }
    sheet.workbook.definedNames.add('Data!$F$2', 'MyCount')
  })
  const base = await book(false), pkg = new OfficePackage(await book(true))
  const main = pkg.main()
  const [name] = descendants(pkg.xml(main), NS.sheet, 'definedName')
  // Sheet order is 排期, B, Data, Other. Only B!MyCount shadows a workbook name.
  if (scope === 'B') {
    name.textContent = 'INDIRECT("Data!F2")'
    const local = name.parentNode!.appendChild(name.cloneNode(true)) as Element
    local.setAttribute('localSheetId', '1')
    local.textContent = 'INDIRECT("B!E2")'
  } else {
    name.setAttribute('localSheetId', '2')
    name.textContent = 'INDIRECT("F2")'
  }
  pkg.write(main)
  const incoming = pkg.save(), raw = await projectEmbeddedWorkbook({ id: path, bytes: incoming })
  expect(raw.cacheMismatches).toEqual([blocked ?? { sheet: 'Other', cell: 'Z9' }])
  expect(raw.snapshot.inspection.sheets[0].cells.find(c => c.cell === 'E2')?.value).toBe(4)
  for (const mode of ['direct', 'returned', 'automatic'] as const) {
    const h = await cacheSession(base), state = checkout(h)
    if (mode !== 'direct') await h.edit(path, [{ sheet: 'B', cell: 'A1', value: 2 }])
    await applyCacheCase(h, state, { [path]: incoming }, mode, blocked)
    expect(h.snapshot().files[page]).toBe(blocked ? original : original.replace('>3</output>', '>4</output>'))
  }
}, 20000)

it('uses the workbook’s actual sheet spelling for named readings across edits and cold reopen', async () => {
  async function book(value: number, row: number) {
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('Data').getCell('A' + row).value = value
    workbook.definedNames.add('data!$A$' + row, 'Count')
    return new Uint8Array(await workbook.xlsx.writeBuffer())
  }
  const second = 'other.xlsx', html = '<h1>手改标题</h1><b id="first">7</b><b id="second">8</b>'
  const h = await glxOfficeSession({ [page]: html, [path]: await book(7, 1), [second]: await book(8, 1) }, {
    links: [path, second].map((path, i) => ({ id: path, from: { path, field: 'Count' }, to: { path: page, field: i ? 'second' : 'first' } })),
  })
  await h.edit(path, [{ type: 'insertRows', sheet: 'Data', index: 1, count: 1 }, { sheet: 'Data', cell: 'A2', value: 12 }])
  expect(h.snapshot().files[page]).toBe(html.replace('>7<', '>12<'))
  const file = join(h.root, 'readings.glx')
  await h.host.saveGlx(h.documentId, file)
  await h.host.operate({ type: 'close', documentId: h.documentId })
  const opened = await h.host.open(file), owner = h.host.registry.get(opened.documentId)
  await replace(owner, await book(23, 2))
  expect(modelToProjectData(owner.read().model).files[page]).toBe(html.replace('>7<', '>23<'))
}, 20000)

it('B3-2a follows the original G2 through a named range extension from G2:H2 to E2:H2', async () => {
  const book = (incoming: boolean) => xlsx([incoming ? a2 : a, b], sheet => {
    sheet.getCell('F2').value = { formula: 'D2', result: 17 }
    sheet.getCell('G2').value = 17
    sheet.workbook.definedNames.add("'排期'!" + (incoming ? '$E$2' : '$G$2') + ':$H$2', 'Counts')
  })
  const html = original + '<b id="count">17</b>'
  const h = await cacheSession(await book(false), html), data = h.snapshot()
  data.bindings.links.push({ id: 'count', to: { path: page, field: 'count' },
    from: { path, field: 'Counts', offset: { row: 0, column: 0 } } })
  await h.session.commit(data, h.session.revision)
  const state = checkout(h), incoming = await book(true)
  await h.edit(path, [{ sheet: source.sheet, cell: 'G2', value: { formula: 'F2' } }])
  for (const mode of ['merged', 'automatic'] as const) {
    await applyCacheCase(h, state, { [path]: incoming }, mode, { sheet: source.sheet, cell: 'F2', field: 'count' })
    expect(h.snapshot().bindings.links.find(link => link.id === 'count')?.from.offset).toEqual({ row: 0, column: 0 })
    expect(h.snapshot().files[page]).toBe(html)
  }
}, 20000)

it.each(['merged', 'automatic'] as const)('B3-2b tracks incoming cache owners after local row moves (%s)', async mode => {
  function book(moved: boolean, stale?: 'A' | 'B') {
    const rows = moved ? [b, a] : [a, b]
    return xlsx(rows, sheet => {
      // Only the upstream sheet is edited in the return. D and F independently read the same count.
      sheet.workbook.created = sheet.workbook.modified = new Date(date)
      const counts = sheet.workbook.addWorksheet('Data')
      counts.getCell('A1').value = stale === 'A' ? 16 : 17
      counts.getCell('A2').value = stale === 'B' ? 11 : 12
      rows.forEach((row, index) => {
        const n = index + 2, cell = row[0] === 'A' ? 'A1' : 'A2'
        const formula = 'Data!' + cell, result = Number(counts.getCell(cell).value)
        sheet.getCell('D' + n).value = { formula, result }
        sheet.getCell('F' + n).value = { formula, result: Number(row[3]) }
        sheet.getCell('E' + n).value = { formula: moved && n === 3 ? 'C3-F3' : 'C' + n + '-D' + n,
          result: Number(row[2]) - result }
      })
    })
  }
  const h = await cacheSession(await book(false)), state = checkout(h)
  await replace(h.owner, await book(true))
  expect(h.snapshot().bindings.links[0].from.field).toBe('E3')
  const staleA = await book(false, 'A'), staleB = await book(false, 'B')
  for (const [bytes, cell] of [[staleA, 'F2'], [staleB, 'F3']] as const)
    expect((await projectEmbeddedWorkbook({ id: path, bytes })).cacheMismatches).toEqual([{ sheet: source.sheet, cell }])
  await applyCacheCase(h, state, { [path]: staleA }, mode, { sheet: source.sheet, cell: 'F3' })
  await applyCacheCase(h, state, { [path]: staleB }, mode)
  const result = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
  expect(result.snapshot.inspection.sheets[0].cells).toEqual(expect.arrayContaining([
    expect.objectContaining({ cell: 'F2', value: 11 }), expect.objectContaining({ cell: 'E3', formula: 'C3-F3', value: 3 }),
  ]))
  expect(h.snapshot().files[page]).toBe(original)
}, 20000)

it('B3-2c checks local E2 dependencies when a whole-project return replaces coordinate links with keys', async () => {
  const book = (incoming: boolean) => xlsx([incoming ? a2 : a, b], sheet => {
    sheet.getCell('F2').value = { formula: 'D2', result: 17 }
  })
  const h = await glxOfficeSession({ [page]: original, [path]: await book(false) }, {
    links: [{ id: 'remaining', from: { path, sheet: source.sheet, field: 'E2' }, to: links[0].to }],
  })
  const state = checkout(h, true), data = h.snapshot()
  data.bindings.links[0].from = { path, ...source, valueColumn: '余位', field: 'E2' }
  data.files[path] = await book(true)
  await h.edit(path, [{ sheet: source.sheet, cell: 'E2', value: { formula: 'C2-F2' } }])
  for (const mode of ['merged', 'automatic'] as const) {
    await applyCacheCase(h, state, originals(data), mode, { sheet: source.sheet, cell: 'F2' })
    expect(h.snapshot().bindings.links[0].from.keyColumn).toBeUndefined()
    expect(h.snapshot().files[page]).toBe(original)
  }
}, 20000)

it.each(['merged', 'automatic'] as const)('B3-2c ignores stale E2 after a date-only whole-project return (%s)', async mode => {
  const h = await cacheSession(await xlsx([a, b], addSheetB)), state = checkout(h, true), data = h.snapshot()
  data.bindings.links = data.bindings.links.filter(link => link.id === 'event-date')
  data.files[path] = await xlsx([a2, b], sheet => {
    addSheetB(sheet)
    sheet.getCell('B2').value = changedDate
    sheet.getCell('E2').value = { formula: 'C2-D2', result: 3 }
  })
  await h.edit(path, [{ sheet: 'B', cell: 'A1', value: 2 }])
  await applyCacheCase(h, state, originals(data), mode)
  expect(h.snapshot().bindings.links).toMatchObject([{ id: 'event-date' }])
  expect(h.snapshot().files[page]).toBe(original.replace(date, changedDate))
  const current = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
  expect(current.snapshot.inspection.sheets[1].cells.find(c => c.cell === 'A1')?.value).toBe(2)
}, 20000)

it.each(['B!E2', 'F2'])('adopts explicit returned despite an unconsumed stale %s and concurrent edits', async stale => {
  const base = await xlsx([a, b], sheet => {
    addSheetB(sheet)
    sheet.getCell('F2').value = { formula: 'D2', result: 17 }
  })
  const h = await cacheSession(base), state = checkout(h)
  await h.edit(path, stale === 'B!E2' ? [{ sheet: 'B', cell: 'A1', value: 2 }]
    : [{ sheet: source.sheet, cell: 'E2', value: { formula: 'C2-F2' } }])
  const incoming = await xlsx([a2, b], sheet => {
    addSheetB(sheet, stale === 'B!E2')
    sheet.workbook.getWorksheet('B')!.getCell('A1').value = 3
    sheet.getCell('F2').value = { formula: 'D2', result: stale === 'F2' ? 17 : 16 }
  })
  await applyCacheCase(h, state, { [path]: incoming }, 'returned')
  const current = await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) })
  expect(current.cacheMismatches).toEqual([stale === 'B!E2' ? { sheet: 'B', cell: 'E2' } : { sheet: source.sheet, cell: 'F2' }])
  const [schedule, other] = current.snapshot.inspection.sheets
  expect(other.cells.find(c => c.cell === 'A1')?.value).toBe(3)
  expect(schedule.cells.find(c => c.cell === 'E2')?.formula).toBe('C2-D2')
  expect(h.snapshot().files[page]).toBe(original.replace('>3</output>', '>4</output>'))
}, 20000)
