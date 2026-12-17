// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import type { WorkbookChanges } from '../../src/shared/workbench/workbookStructure'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

it.each(['docx', 'pptx'] as const)('moves %s fields by their own saved revisions, without reading recycled cells', async format => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'field-shift-'))
  onTestFinished(async () => { await fs.rm(home, { recursive: true, force: true }) })
  const workspace = path.join(home, '工作空间')
  await fs.mkdir(workspace)
  const host = new DocumentHostService(path.join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(workspace)
  const run = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) => operateWorkspaceOfficeLinks(
    host.files, { type: 'workspace-office-links', workspaceId, binding, request }, office, path.join(home, 'versions'))
  const sheet = '报名', book = '报名.xlsx'
  const saved = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: sheet, rows: [['班级', '计划', '报名'], ['新增', 30, 12], ['甲', 30, 18], ['乙', 30, 23]] },
  ] })
  const version = resourceContentSha256(saved.bytes)
  await fs.writeFile(path.join(workspace, book), saved.bytes)
  // Provide only the known structural receipts, keeping the real file reader,
  // spreadsheet calculation, document worker and undo owner in the path.
  const changes: WorkbookChanges = {
    before: [{ type: 'insertRows', sheet, index: 2, count: 1 }],
    older: [{ type: 'sheetRename', sheet: '原表', name: sheet }, { type: 'insertColumns', sheet, index: 1, count: 1 },
      { type: 'insertRows', sheet, index: 2, count: 1 }],
    deleted: [{ type: 'deleteRows', sheet, index: 3, count: 1 }, { type: 'insertRows', sheet, index: 3, count: 1 }],
    broken: null,
  }
  vi.spyOn(host.files, 'workbookChanges').mockImplementation(async (_filename, from, to) => {
    expect(to).toBe(version)
    return Object.fromEntries(from.filter(id => Object.hasOwn(changes, id)).map(id => [id, changes[id]]))
  })
  const versions = ['before', 'older', 'before', 'before', 'before', 'deleted', 'broken', 'pinned', 'other']
  const title = versions.map(() => '23').join(' ')
  let { bytes } = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: title }] }
    : { format, operation: 'create', slides: [{ title }] })
  const paragraphId = inspectOfficeFields(bytes).paragraphs.find(p => p.text === title)!.id
  for (const [i, adoptedVersion] of versions.entries()) {
    bytes = applyOfficeFields(bytes, { type: 'bind', paragraphId, start: i * 3, text: '23', value: '23', adoptedVersion,
      source: { path: book, sheet: i === 1 ? '原表' : sheet, cell: i === 1 ? 'B3' : 'C3',
        mode: i === 7 ? 'pinned' : i === 3 || i === 4 ? 'manual' : 'live', ...(i === 7 && { commit: 'a'.repeat(40) }) } }).bytes
  }
  const text = title.slice(0, 6) + '99' + title.slice(8)
  const changed = await applyOfficeContent(bytes, format === 'docx'
    ? { format, operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] }
    : { format, operation: 'edit', edits: [{ type: 'text', slide: 0, shape: 'title', text }] })
  const filename = path.join(workspace, '通知.' + format)
  await fs.writeFile(filename, changed.bytes)
  const opened = await office.bindWorking(filename, true)
  const before = inspectOfficeFields(changed.bytes).fields
  const [first, old, manualText, manual, toggle, deleted, broken, pinned] = before
  expect(manualText).toMatchObject({ value: '99', lastValue: '23', conflict: true })
  const check = await run(opened, { action: 'refresh', liveOnly: true, checkOnly: true, fieldIds: [first.id] })
  expect(check).toMatchObject({ changed: false, review: [first.id] })
  expect(check.notices.join()).toContain('C3 → 报名!C4')
  const auto = await run(opened, { action: 'refresh', liveOnly: true })
  const moved = { source: { sheet, cell: 'C4' }, value: '23', lastValue: '23', adoptedVersion: version }
  expect(auto.inspection.fields).toMatchObject([{ ...moved, id: first.id }, { ...moved, id: old.id }, manualText, manual, toggle,
    deleted, broken, pinned, { source: { cell: 'C3' }, value: '18' }])
  expect(auto.conflicts).toEqual([manualText.id])
  expect(auto.review).toEqual([deleted.id, broken.id])
  expect(auto.notices.join()).toMatch(/已删除.*不完整/)
  const undone = await office.moveHistory(auto.binding, 'undo')
  expect(inspectOfficeFields(await office.readWorking(undone.binding)).fields).toEqual(before)
  const duplicate = await run(undone.binding, { action: 'refresh', liveOnly: true, observed: auto.observed })
  expect(duplicate.changed).toBe(false)
  const redone = await office.moveHistory(undone.binding, 'redo')
  const refreshed = await run(redone.binding, { action: 'refresh', id: manual.id })
  expect(refreshed.inspection.fields[3]).toMatchObject(moved)
  const live = await run(refreshed.binding, { action: 'mode', id: toggle.id, mode: 'live' })
  expect(live.inspection.fields[4]).toMatchObject({ ...moved, source: { sheet, cell: 'C4', mode: 'live' } })
  await office.saveWorking(live.binding)
  expect(inspectOfficeFields(await fs.readFile(filename)).fields).toEqual(live.inspection.fields)
}, 20_000)
