// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { workbookAnchorReader, workbookAnchorWriter } from '../../src/main/workbench/office/workbookAnchor'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { createXlsxClipboard, planXlsxClipboardPaste } from '../../src/renderer/documentFiles/office/xlsxClipboardModel'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

it('follows a cut record across worksheets after reopening, even when its old cells are reused', async () => {
  const home = await mkdtemp(join(tmpdir(), 'field-cut-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), storage = join(home, 'cache'), versions = join(home, 'versions')
  await mkdir(root)
  const path = 'scores.xlsx', file = join(root, path), letter = join(root, 'letter.docx')
  const sheet = 'Scores', target = 'Archive'
  const workbook = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] }, { name: target, rows: [['Archive']] },
  ] })
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: ['Tom 85', 'Old 85', 'Pin 85'].map(text => ({ type: 'paragraph', text })) })
  const source = { path, sheet, cell: 'B2' }
  const fixed = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId: inspectOfficeFields(doc.bytes).paragraphs[2].id,
    start: 4, text: '85', value: '85', source: { ...source, mode: 'pinned', commit: 'a'.repeat(40) } })
  await writeFile(file, workbook.bytes)
  await writeFile(letter, fixed.bytes)
  const host = new DocumentHostService(storage), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  let binding = await office.bindWorking(letter, true)
  for (const [index, mode] of (['live', 'manual'] as const).entries()) {
    const linked = await operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId, binding,
      request: { action: 'bind', paragraphId: fixed.inspection.paragraphs[index].id, start: 4, text: '85',
        source: { ...source, mode } } }, office, versions)
    binding = linked.binding
  }
  await office.saveWorking(binding)
  await office.closeWorking(letter, false)

  const original = await office.bindWorking(file, true)
  const clipboard = createXlsxClipboard({ binding: original, sheet, anchor: 'A2', mode: 'cut', cutToken: 'cut',
    cells: [[{ value: 'Tom', display: 'Tom' }, { value: 85, display: '85' }]] })
  const paste = planXlsxClipboardPaste(clipboard.payload, { binding: original, sheet: target, cell: 'C4' }, clipboard.pendingCut)
  if (paste.status !== 'transfer') throw new Error(paste.message)
  const cut = await office.edit(original, { format: 'xlsx', operation: 'edit', edits: [paste.intent] })
  const edited = await office.edit(cut.binding, { format: 'xlsx', operation: 'edit', edits: [
    { sheet, cell: 'A2', value: 'Sam' }, { sheet, cell: 'B2', value: 42 }, { sheet: target, cell: 'D4', value: 88 },
  ] })
  await office.saveWorking(edited.binding)
  await office.closeWorking(file, false)

  const next = new DocumentHostService(storage), reopened = new OfficeFileService(next)
  const registered = await next.files.registerRoot(root)
  const live = await operateWorkspaceOfficeLinks(next.files, { type: 'workspace-office-links', workspaceId: registered.workspaceId,
    binding: await reopened.bindWorking(letter, true), request: { action: 'refresh', liveOnly: true } }, reopened, versions)
  expect(live.inspection.paragraphs.map(p => p.text)).toEqual(['Tom 88', 'Old 85', 'Pin 85'])
  const refreshed = await operateWorkspaceOfficeLinks(next.files, { type: 'workspace-office-links', workspaceId: registered.workspaceId,
    binding: live.binding, request: { action: 'refresh' } }, reopened, versions)
  await reopened.saveWorking(refreshed.binding)
  await reopened.closeWorking(letter, false)
  const saved = inspectOfficeFields(await readFile(letter))
  expect(saved.paragraphs.map(p => p.text)).toEqual(['Tom 88', 'Old 88', 'Pin 85'])
  expect(saved.fields.map(field => field.source)).toMatchObject([
    { sheet: target, cell: 'D4', mode: 'live' }, { sheet: target, cell: 'D4', mode: 'manual' },
    { sheet, cell: 'B2', mode: 'pinned' },
  ])
}, 30000)

it('distinguishes an embedded field moved by a cut from a new field at the vacated address', async () => {
  const path = 'scores.xlsx', letter = 'letter.docx', sheet = 'Scores', target = 'Archive'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] }, { name: target, rows: [['Archive']] },
  ] })
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: 'Tom 85' }] })
  const scope = await glxOfficeSession({ [path]: bytes, [letter]: doc.bytes })
  const original = { sheet, cell: 'B2' }, archived = { sheet: target, cell: 'D4' }
  await scope.bind(letter, '85', { ...original, path, mode: 'live' })
  await scope.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'A2:B2', targetSheet: target,
    targetCell: 'C4', sourceVersion: resourceContentSha256(scope.bytes(path)) }])
  await scope.edit(path, [{ sheet, cell: 'A2', value: 'Sam' }, { sheet, cell: 'B2', value: 42 },
    { sheet: target, cell: 'D4', value: 88 }])
  const project = await scope.save()
  const moves = project.bindings.workbookMoves?.[0].edits
  const source = { path: 'project.glx', mode: 'live' as const, embedded: { projectId: 'project', assetId: path, name: path } }
  const resolve = workbookAnchorReader(moves), anchor = workbookAnchorWriter(moves)
  expect.soft(resolve({ ...source, ...original, anchor: workbookAnchorWriter()(original) })).toEqual(archived)
  expect.soft(resolve({ ...source, ...original, anchor: anchor(original) })).toEqual(original)
  expect.soft(workbookAnchorReader()({ ...source, ...archived, anchor: anchor(archived) })).toEqual(original)
  expect.soft(project.bindings.links[0].from).toMatchObject({ sheet: target, field: 'D4' })
  expect((await scope.links(letter)).paragraphs[0].text).toBe('Tom 88')
}, 30000)

it('restores two distinct Word readings after undoing a cut onto an already linked destination', async () => {
  const home = await mkdtemp(join(tmpdir(), 'field-cut-undo-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'workspace'), storage = join(home, 'cache'), versions = join(home, 'versions')
  await mkdir(root)
  const path = 'scores.xlsx', file = join(root, path), letter = join(root, 'letter.docx')
  const sheet = 'Scores', targetSheet = 'Archive'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [[85]] }, { name: targetSheet, rows: [[70]] }] })
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: '85 70' }] })
  const paragraphId = inspectOfficeFields(doc.bytes).paragraphs[0].id
  const initial = { type: 'bind' as const, paragraphId, adoptedVersion: resourceContentSha256(bytes) }
  const source = { path, sheet, cell: 'A1', mode: 'live' as const }
  const first = applyOfficeFields(doc.bytes, { ...initial, start: 0, text: '85', value: '85', source })
  const both = applyOfficeFields(first.bytes, { ...initial, start: 3, text: '70', value: '70', source: { ...source, sheet: targetSheet } })
  await writeFile(file, bytes)
  await writeFile(letter, both.bytes)
  const host = new DocumentHostService(storage), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  async function refresh() {
    const result = await operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId,
      binding: await office.bindWorking(letter, true), request: { action: 'refresh', liveOnly: true } }, office, versions)
    await office.saveWorking(result.binding)
    await office.closeWorking(letter, false)
    return inspectOfficeFields(await readFile(letter))
  }
  const original = await office.bindWorking(file, true)
  const cut = await office.edit(original, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'rangeTransfer', mode: 'cut', sheet, range: 'A1', targetSheet, targetCell: 'A1', sourceVersion: original.fileVersion },
  ] })
  const saved = await office.saveWorking(cut.binding)
  expect((await refresh()).paragraphs[0].text).toBe('85 85')
  const undone = await office.moveHistory(saved, 'undo')
  await office.saveWorking(undone.binding)
  const restored = await refresh()
  expect(restored.paragraphs[0].text).toBe('85 70')
  expect(restored.fields.map(field => field.source)).toMatchObject([source, { ...source, sheet: targetSheet }])
}, 30000)
