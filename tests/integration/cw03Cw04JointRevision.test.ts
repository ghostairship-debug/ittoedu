// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import sharp from 'sharp'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { assembleMaterialPage, evaluateMaterialShortPath } from '../../src/main/workbench/execution/materialHandoff'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyExternal, compareExternal, followSource } from '../../src/main/workbench/glx/GlxExternal'
import { originals } from '../../src/main/workbench/glx/glxExternalMerge'
import { installExternalSession } from '../../src/main/workbench/glx/glxExternalSession'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { locateScheduleRecord } from '../../src/core/v2/tableDrivenUpdate'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { commitHtmlSource, commitHtmlTableUpdate } from '../../src/renderer/documentFiles/html/commitHtmlSource'
import { readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { DocumentSession } from '../../src/core/documents/DocumentSession'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

async function stepHistory(owner: DocumentSession, type: 'undo' | 'redo') {
  const { documentId, epoch, revision } = owner.readIdentity()
  expect((await owner.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(),
    actor: 'human', mutation: { type } })).status).toBe('applied')
  return owner.read()
}

const dialog = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dialog.profile },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: dialog.path }) } }))

const path = 'schedule.xlsx', page = 'signup.html'
const source = { sheet: '排期', keyColumn: '场次', keyValue: 'A' }
const title = '校园艺术节 · 手改标题', date = '2026-05-16', changedDate = '2026-05-23'
const a = ['A', date, 20, 17, 3, '后台借用礼堂钥匙', '13800000001']
const b = ['B', '2026-05-17', 30, 12, 18, '需准备话筒', '13800000002']
const a2 = ['A', date, 20, 16, 4, ...a.slice(5)]
const privateTokens = ['后台借用礼堂钥匙', '13800000001', '需准备话筒', '13800000002', '内部备注', '联系人电话']

async function buildWorkbook(rows: (string | number)[][], change?: (sheet: ExcelJS.Worksheet) => void) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet(source.sheet)
  sheet.addRow(['场次', '日期', '容量', '已报', '余位', '内部备注', '联系人电话'])
  rows.forEach((values, i) => {
    const row = sheet.addRow(values)
    row.getCell(5).value = { formula: 'C' + (i + 2) + '-D' + (i + 2), result: Number(values[4]) }
  })
  change?.(sheet)
  return new Uint8Array(await book.xlsx.writeBuffer())
}

function assertCleanHtml(html: string) {
  for (const token of [path, 'keyColumn', 'keyValue', 'sourceVersion', 'schedule-v', '排期', '场次', '.guoling/', ...privateTokens])
    expect(html).not.toContain(token)
  expect(readHtmlAuthoringRecords(html)).toEqual({})
}

let v1: Uint8Array, v2: Uint8Array, variant: Uint8Array
let firstHtml: string, firstHandoff: Awaited<ReturnType<typeof assembleMaterialPage>>['cw04Handoff']
let redUrl: string, blueUrl: string

beforeAll(async () => {
  v1 = await buildWorkbook([a, b])
  v2 = await buildWorkbook([b, a2])
  variant = await buildWorkbook([b, a2], sheet => { sheet.getCell('B3').value = changedDate })
  const red = new Uint8Array(await sharp({ create: { width: 4, height: 2, channels: 4, background: { r: 220, g: 38, b: 38, alpha: 1 } } }).png().toBuffer())
  const blue = new Uint8Array(await sharp({ create: { width: 2, height: 4, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } } }).png().toBuffer())
  redUrl = 'data:image/png;base64,' + Buffer.from(red).toString('base64')
  blueUrl = 'data:image/png;base64,' + Buffer.from(blue).toString('base64')

  const sources: PreparedTaskSource[] = [
    { source: 'red.png', name: 'red.png', version: 'red-v1', mimeType: 'image/png', bytes: red },
    { source: 'blue.png', name: 'blue.png', version: 'blue-v1', mimeType: 'image/png', bytes: blue },
    { source: path, name: path, version: 'schedule-v1', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: v1 },
  ]
  const decision = await evaluateMaterialShortPath({
    images: [
      { id: 'background', role: 'background', selector: '#hero-bg', ref: 'cw-result:background', source: 'red.png', sourceVersion: 'red-v1' },
      { id: 'character', role: 'character', selector: '#mascot', ref: 'cw-result:character', source: 'blue.png', sourceVersion: 'blue-v1' },
    ],
    projection: {
      kind: 'workbook', source: path, sourceVersion: 'schedule-v1', ...source,
      fields: { date, capacity: 20, registered: 17, remaining: 3 },
    },
  }, sources)
  expect(decision.allowed).toBe(true)

  const shell = '<!doctype html><meta charset="utf-8"><h1>校园艺术节</h1>'
    + '<img id="hero-bg" src="cw-result:background" alt="背景">'
    + '<img id="mascot" src="cw-result:character" alt="角色">'
    + '<output id="remaining"></output><time id="event-date"></time><p id="note">仅余三席</p>'
  const assembled = await assembleMaterialPage(shell, decision, sources)
  firstHtml = assembled.content
  firstHandoff = assembled.cw04Handoff
  expect(firstHandoff.initialValues).toEqual({ date, remaining: 3 })
  expect(firstHtml).toContain(redUrl)
  expect(firstHtml).toContain(blueUrl)
  assertCleanHtml(firstHtml)
})

it('CW03+CW04 joint standalone HTML: explicit update, undo/redo, discard, save, cold reopen, conflict, offline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cw03-cw04-html-'))
  const workspace = join(root, 'pages'), file = join(workspace, page)
  await mkdir(workspace, { recursive: true })
  await writeFile(file, firstHtml, 'utf8')

  const { host, documents } = createMarkdownTestHost(join(root, 'journal'))
  const files = new WorkspaceFilesDesktopService(host.files)
  const preview = new HtmlPreviewService({ readDocument: documents.read, networkOwner: () => null, currentMainFrame: () => null })
  files.attachHtmlPreview(preview)
  onTestFinished(() => preview.dispose())
  onTestFinished(async () => { await closeTestDocuments(host); await rm(root, { recursive: true, force: true }) })
  const open = async () => {
    const { documentId } = await documents.open(file)
    onTestFinished(workbenchSelection.register(documentId, () => documents.read(documentId)))
    return host.registry.get(documentId)
  }
  const edited = firstHtml.replace('校园艺术节', title)
  const updated = edited.replace('<output id="remaining">3</output>', '<output id="remaining">4</output>')
  const targets = [
    { field: firstHandoff.targetLocators.remaining.slice(1), valueColumn: '余位', baseline: firstHandoff.initialValues.remaining },
    { field: firstHandoff.targetLocators.date.slice(1), valueColumn: '日期', baseline: firstHandoff.initialValues.date },
  ]
  const identity = ({ documentId, epoch, revision }: DocumentSnapshot) =>
    ({ type: 'html-preview.table-plan' as const, documentId, epoch, baseRevision: revision })
  const commit = async (snapshot: DocumentSnapshot, workbook: Uint8Array, observed?: string, mappings = targets) => {
    const plan = await files.operate({ ...identity(snapshot), workbook, original: observed, source, targets: mappings })
    await commitHtmlTableUpdate(plan, documents)
    return plan
  }

  let owner = await open()
  await commitHtmlSource(owner.read(), edited, documents)
  const before = owner.read()

  // Missing explicit original must return candidate instead of silently writing.
  expect((await files.operate({ ...identity(before), workbook: v2, source, targets })).status).toBe('candidate')
  expect(owner.read().revision).toBe(before.revision)

  const plan = await commit(before, v2, edited)
  expect(plan.status).toBe('update')
  expect(plan.reviews).toContainEqual(expect.objectContaining({ current: '仅余三席', status: 'needs-review' }))
  expect(owner.read().model.source).toBe(updated)
  expect(owner.read().model.source).toContain(redUrl)
  expect(owner.read().model.source).toContain(blueUrl)
  assertCleanHtml(owner.read().model.source)

  // Undo -> 3, redo -> 4 (title + images stay intact).
  expect((await stepHistory(owner, 'undo')).model.source).toBe(edited)
  expect((await stepHistory(owner, 'redo')).model.source).toBe(updated)

  // Discard dirty edits, cold reopen, re-apply, and authorize save.
  await documents.close(owner.documentId, true)
  owner = await open()
  expect(owner.read().model.source).toBe(firstHtml)
  await commitHtmlSource(owner.read(), edited, documents)
  await commit(owner.read(), v2, edited)
  expect(await documents.save(owner.documentId)).toMatchObject({ dirty: false })
  expect(await readFile(file, 'utf8')).toBe(updated)
  assertCleanHtml(await readFile(file, 'utf8'))

  // Cold reopen refuses silent update without explicit mapping.
  await documents.close(owner.documentId)
  owner = await open()
  expect((await commit(owner.read(), v1)).status).toBe('candidate')

  // Manual conflict on #remaining preserves human value 9.
  const hand = updated.replace('<output id="remaining">4</output>', '<output id="remaining">9</output>')
  await commitHtmlSource(owner.read(), hand, documents)
  expect((await commit(owner.read(), variant, hand)).status).toBe('conflict')
  expect(owner.read().model.source).toBe(hand)
  expect(await readdir(workspace)).toEqual([page])
}, 30000)

it('CW03+CW04 joint GLX: persistent keyed links, same-tx undo/redo, save, cold reopen auto-relink, conflict, independent export', async () => {
  const h = await glxOfficeSession({ [page]: firstHtml })
  const file = join(h.root, '艺术节-联合.glx')
  const { host } = h
  const links = [
    { id: 'remaining', to: { path: page, field: firstHandoff.targetLocators.remaining.slice(1) }, valueColumn: '余位' },
    { id: 'event-date', to: { path: page, field: firstHandoff.targetLocators.date.slice(1) }, valueColumn: '日期' },
  ]
  expect(await operateGlx(host, null!, {
    type: 'bind-schedule', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, path, bytes: v1, source, targets: links,
  })).toMatchObject({ revision: h.initial.revision + 1 })

  const edited = firstHtml.replace('校园艺术节', title)
  const updated = edited.replace('<output id="remaining">3</output>', '<output id="remaining">4</output>')
  const editor = createGlxProjectSession(h.owner, { actor: 'human' })
  const draft = editor.snapshot()
  draft.files[page] = edited
  await editor.commit(draft, editor.revision)

  const swap = async (owner: typeof h.owner, bytes: Uint8Array) => {
    const snap = owner.read()
    const state = installExternalSession(owner, { sourcePath: path, origin: path, linked: false, version: 'current' },
      originals(modelToProjectData(snap.model), path))
    const review = compareExternal(state, snap, { [path]: bytes })
    expect(review.items.length).toBeGreaterThan(0)
    await applyExternal(owner, state, snap, review.reviewId, [])
    return state.info
  }

  const before = h.owner.read()
  expect((await swap(h.owner, v2)).message).toContain('复核')
  expect(h.owner.read().revision).toBe(before.revision + 1)
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
  expect(h.snapshot().files[page]).toBe(updated)
  expect(h.snapshot().bindings.links.map(link => link.from.field)).toEqual(['E3', 'B3'])
  expect(h.snapshot().files[page]).toContain(redUrl)
  expect(h.snapshot().files[page]).toContain(blueUrl)

  // Undo reverts both page value and link relocation in one transaction; redo reapplies both.
  const undone = await h.history('undo')
  expect(undone.files[page]).toBe(edited)
  expect(undone.bindings.links[0].from.field).toBe('E2')
  expect((await locateScheduleRecord(await projectEmbeddedWorkbook({ id: path, bytes: h.bytes(path) }), source)).fields.remaining).toBe(3)
  const redone = await h.history('redo')
  expect(redone.files[page]).toBe(updated)
  expect(redone.bindings.links[0].from.field).toBe('E3')

  // Authorized save writes container & .guoling/bindings.json.
  const delivery = new DocumentDeliveryService({
    documents: { read: host.internalAPI.read, saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(h.root, 'journal', 'delivery')),
    authorize: async ({ runId }) => { if (runId !== 'approved') throw new Error('未授权保存') },
    resolveSaveDestination: async () => undefined, resolveExportDestination: async () => null,
    writer: workbenchExportWriter,
  })
  await host.saveGlx(h.documentId, file)
  const live = h.owner.read()
  expect(await delivery.save({ runId: 'approved', documentId: live.documentId, epoch: live.epoch,
    baseRevision: live.revision, operationId: randomUUID(), requestDigest: randomUUID() }))
    .toMatchObject({ status: 'saved', savedRevision: live.revision, dirty: false })

  // Cold reopen auto-relinks on v2DateVariant without any model.
  await host.operate({ type: 'close', documentId: h.documentId })
  const reopened = await host.open(file), next = host.registry.get(reopened.documentId)
  expect(JSON.parse(new TextDecoder().decode(reopened.model.resources.assets['.guoling/bindings.json'])).links[0].from)
    .toMatchObject({ ...source, field: 'E3', valueColumn: '余位' })
  const incoming = join(h.root, path)
  await writeFile(incoming, variant)
  const follow = installExternalSession(next, { sourcePath: path, origin: incoming, linked: true, version: 'current' },
    originals(modelToProjectData(reopened.model), path))
  await followSource(next, follow)
  expect(follow.info.pending).toBe(0)
  const afterDate = modelToProjectData(next.read().model).files[page] as string
  expect(afterDate).toBe(updated.replace(date, changedDate))

  // Independent HTML export carries zero binding metadata and reimport does not overwrite.
  assertCleanHtml(afterDate)
  const exported = join(h.root, 'exported-signup.html')
  await writeFile(exported, afterDate, 'utf8')
  const { host: htmlHost, documents } = createMarkdownTestHost(join(h.root, 'exported-journal'))
  onTestFinished(() => closeTestDocuments(htmlHost))
  const openedExport = await documents.open(exported)
  const standalone = htmlHost.registry.get(openedExport.documentId)
  expect(standalone.read().model.source).toBe(afterDate)
  assertCleanHtml(standalone.read().model.source)

  // Manual conflict on #remaining in GLX preserves human value 9.
  const hand = afterDate.replace('<output id="remaining">4</output>', '<output id="remaining">9</output>')
  const editor2 = createGlxProjectSession(next, { actor: 'human' })
  const draft2 = editor2.snapshot()
  draft2.files[page] = hand
  await editor2.commit(draft2, editor2.revision)
  const snap2 = next.read()
  const conflictState = installExternalSession(next, { sourcePath: path, origin: path, linked: false, version: 'current' },
    originals(modelToProjectData(snap2.model), path))
  const conflictReview = compareExternal(conflictState, snap2, { [path]: v1 })
  await expect(applyExternal(next, conflictState, snap2, conflictReview.reviewId, [])).rejects.toThrow()
  expect(modelToProjectData(next.read().model).files[page]).toBe(hand)
}, 30000)
