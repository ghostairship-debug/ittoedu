// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FileArtifactHistory } from '../../src/main/workbench/FileArtifactHistory'

let directory: string, filename: string, history: FileArtifactHistory
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'workbook-transitions-'))
  filename = path.join(directory, '报名.xlsx')
  history = new FileArtifactHistory(directory)
})
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }) })

// This owner only handles byte revisions. Workbook operations are supplied by
// OfficeFileService; probing the journal should never reopen the live file.
const [a, b, c, d, e] = ['base', 'rows', 'rename', 'value', 'merge'].map(text => Buffer.from(text))
const [A, B, C, D, E] = [a, b, c, d, e].map(bytes => createHash('sha256').update(bytes).digest('hex'))
const insert = { type: 'insertRows', sheet: '报名', index: 2, count: 3 } as const
const remove = { ...insert, type: 'deleteRows' }
const rename = { type: 'sheetRename', sheet: '报名', name: '名单' } as const
const restore = { type: 'sheetRename', sheet: '名单', name: '报名' }
const group = { actor: 'ai', historyGroup: 'task', label: '整理报名表' } as const

it('keeps the intermediate saved baseline of a grouped AI draft and handles cursor reversal and a new branch', async () => {
  await history.prepareWrite(filename, a, b, { ...group, workbookEdits: [insert] })
  await history.confirm(filename, b)
  const entry = (await history.snapshot(filename, b)).entries[0]
  await history.prepareWrite(filename, b, c, { ...group, sequence: {
    offset: -1, branchOffset: -1, future: [],
    past: [{ before: a, after: c, entry, historyGroup: group.historyGroup, extendsHead: true, workbookEdits: [rename] }],
  } })
  // A stale reader must not cancel a pending write. The notification issued
  // just before confirm already has the accepted version and can see both steps.
  expect(await history.workbookChanges(filename, [A], B)).toEqual({ [A]: [insert] })
  expect(await history.workbookChanges(filename, [A, B], C)).toEqual({ [A]: [insert, rename], [B]: [rename] })
  await history.confirm(filename, c)
  history = new FileArtifactHistory(directory)
  expect(await history.snapshot(filename, c)).toMatchObject({ undoDepth: 1 })
  const undo = await history.prepareMove(filename, c, 'undo')
  await history.confirm(filename, undo.bytes)
  expect(await history.workbookChanges(filename, [B, C], A)).toEqual({ [B]: [remove], [C]: [restore, remove] })
  const redo = await history.prepareMove(filename, a, 'redo')
  await history.confirm(filename, redo.bytes)
  expect(await history.workbookChanges(filename, [B], C)).toEqual({ [B]: [rename] })

  await history.prepareWrite(filename, c, d, { actor: 'human', label: '返回最初稿再修改', sequence: {
    offset: -1, branchOffset: -1, future: [],
    past: [{ before: a, after: d, entry: { ...entry, id: 'branch', actor: 'human' }, workbookEdits: [] }],
  } })
  await history.confirm(filename, d)
  expect(await history.workbookChanges(filename, [A, C], D)).toEqual({ [A]: [], [C]: [restore, remove] })
})

it('only blocks readers separated from a known structural step by a gap or an ambiguous merge', async () => {
  await history.prepareWrite(filename, a, b, { ...group, workbookEdits: [insert] })
  await history.confirm(filename, b)
  // C was written by a third party. Readers already at B have no known movement to replay.
  expect(await history.workbookChanges(filename, [A, B, E], C)).toEqual({ [A]: null })
  const revision = { actor: 'human' as const, label: '改值', workbookEdits: [] }
  const cancelled = await history.prepareWrite(filename, c, d, revision)
  await history.cancelPrepared(filename, cancelled)
  expect(await history.workbookChanges(filename, [A, B], C)).toEqual({ [A]: null })
  await history.prepareWrite(filename, c, d, revision)
  await history.confirm(filename, d)
  expect(await history.workbookChanges(filename, [A, B, C], D)).toEqual({ [A]: null, [C]: [] })
  await history.prepareWrite(filename, d, e, { ...revision, workbookEdits: null })
  await history.confirm(filename, e)
  expect(await history.workbookChanges(filename, [C, D], E)).toEqual({ [C]: null, [D]: null })
})
