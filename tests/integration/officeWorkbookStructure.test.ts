// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { findOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { reverseWorkbookEdits } from '../../src/shared/workbench/workbookStructure'

async function fixture(name: string, bytes: Uint8Array) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-xlsx-structure-'))
  onTestFinished(async () => {
    if (path.dirname(path.resolve(home)) === path.resolve(os.tmpdir())) await fs.rm(home, { recursive: true, force: true })
  })
  const file = path.join(home, name), storage = path.join(home, 'cache')
  await fs.writeFile(file, bytes)
  const host = new DocumentHostService(storage)
  return { file, storage, host, office: new OfficeFileService(host) }
}

const original = '报名', renamed = '本期'
const workbook = () => applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
  sheets: [{ name: original, rows: [['甲班', 18], ['乙班', 23]] }, { name: '备注', rows: [[1]] }] })

it('keeps each saved workbook revision addressable when one AI undo group spans a direct edit and later draft save', async () => {
  const { bytes } = await workbook()
  const { file, storage, office } = await fixture('报名.xlsx', bytes)
  const ai = { actor: 'ai', historyGroup: '整理报名明细' } as const
  const rename = { type: 'sheetRename', sheet: original, name: renamed } as const
  const insert = { type: 'insertRows', sheet: renamed, index: 1, count: 1 } as const
  const column = { type: 'insertColumns', sheet: renamed, index: 1, count: 1 } as const
  const edit = { format: 'xlsx', operation: 'edit' } as const
  const start = resourceContentSha256(bytes)
  const direct = await office.edit(await office.bindWorking(file), { ...edit, edits: [rename] }, ai)
  expect(direct.status).toBe('saved')
  const middle = resourceContentSha256(await fs.readFile(file))
  const opened = await office.bindWorking(file, true)
  const rows = await office.edit(opened, { ...edit, edits: [insert] }, ai)
  const cols = await office.edit(rows.binding, { ...edit, edits: [column] }, ai)
  const value = await office.edit(cols.binding, { ...edit, edits: [{ sheet: renamed, cell: 'C3', value: 24 }] }, ai)
  expect((await office.history(value.binding)).undoDepth).toBe(1)
  await office.saveWorking(value.binding)
  const end = resourceContentSha256(await fs.readFile(file))
  const reopened = new DocumentHostService(storage)
  expect(await reopened.artifacts.workbookChanges(file, [start, middle], end)).toMatchObject({
    [start]: [rename, insert, column], [middle]: [insert, column],
  })
  const cold = new OfficeFileService(reopened)
  const undone = await cold.moveHistory(await cold.bindWorking(file), 'undo')
  expect(undone.inspection).toMatchObject({ sheets: [{ name: original }, { name: '备注' }] })
  expect(await reopened.artifacts.workbookChanges(file, [end], start)).toMatchObject({
    [end]: reverseWorkbookEdits([rename, insert, column]),
  })
}, 30_000)

it.each([true, false])('distinguishes a concurrent insertion from an ordinary edit when merging a row insertion (duplicate=%s)', async duplicate => {
  const { bytes } = await workbook()
  const { file, office, host } = await fixture('报名.xlsx', bytes)
  const opened = await office.bindWorking(file, true)
  const observedBytes = await office.readWorking(opened)
  const insert = { type: 'insertRows', sheet: original, index: 1, count: 1 } as const
  const note = { sheet: '备注', cell: 'A1', value: 2 }
  await office.edit(opened, { format: 'xlsx', operation: 'edit', edits: [duplicate ? insert : note] }, { actor: 'human' })
  const merged = await office.edit(opened, { format: 'xlsx', operation: 'edit',
    edits: duplicate ? [insert, note] : [insert] }, { actor: 'ai', observedBytes })
  expect(merged.inspection).toMatchObject({ sheets: [
    { cells: expect.arrayContaining([expect.objectContaining({ cell: 'B3', value: 23 })]) },
    { cells: expect.arrayContaining([expect.objectContaining({ cell: 'A1', value: 2 })]) },
  ] })
  expect(findOfficeDraft(host.artifacts, file)?.past.map(step => step.workbookEdits)).toEqual(duplicate ? [[insert], null] : [[], [insert]])
}, 30_000)

it('replays live readings with their most recent addresses while protecting a concurrently typed Word override', async () => {
  const text = '甲 23 乙 24'
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text }] })
  const paragraphId = inspectOfficeFields(doc.bytes).paragraphs[0].id
  const source = { path: '报名.xlsx', sheet: original, cell: 'A1', mode: 'live' } as const
  const first = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId, start: 2, text: '23', value: '23', source, adoptedVersion: 'old' })
  const both = applyOfficeFields(first.bytes, { type: 'bind', paragraphId, start: 7, text: '24', value: '24',
    source: { ...source, cell: 'B1' }, adoptedVersion: 'old' })
  const [a, b] = both.inspection.fields.map(field => field.id)
  const { file, office } = await fixture('通知.docx', both.bytes)
  const opened = await office.bindWorking(file, true)
  const moved = await office.editWorkspaceFields(opened, { type: 'refresh',
    values: { [a]: '23', [b]: '24' }, adoptedVersions: { [a]: 'renamed', [b]: 'renamed' },
    cells: { [a]: { sheet: renamed, cell: 'A1' }, [b]: { sheet: renamed, cell: 'B1' } },
  }, true)
  const last = { sheet: renamed, cell: 'B2' }
  await office.editWorkspaceFields(moved.binding, { type: 'refresh',
    values: { [b]: '27' }, adoptedVersions: { [b]: 'inserted' }, cells: { [b]: last },
  }, true)
  const typed = await office.edit(opened, { format: 'docx', operation: 'edit', edits: [{ type: 'replaceRange',
    start: { paragraph: 0, offset: 2 }, end: { paragraph: 0, offset: 4 }, paragraphs: [{ runs: [{ text: '29' }] }],
  }] }, { actor: 'human', expectedVersion: opened.fileVersion })
  await office.saveWorking(typed.binding)
  expect(inspectOfficeFields(await fs.readFile(file)).fields).toMatchObject([
    { id: a, source, conflict: true, value: '29', adoptedVersion: 'old' },
    { id: b, source: last, conflict: false, value: '27', adoptedVersion: 'inserted' },
  ])
}, 30_000)
