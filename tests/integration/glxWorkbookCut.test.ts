// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { freezeTrial, placedReadings, precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import { figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { glxOfficeSession, openReadings, workbook } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', letter = 'letter.docx', sheet = 'Scores', archive = 'Archive'

async function scores(grid: string[][], trialChart = false) {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] }, { name: archive, rows: [['Archive']] },
  ] })
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: 'Tom 85' }] })
  const trial = { id: 'check', path, sheet, input: 'B2', outputs: ['B2'], minimum: 85, maximum: 90 }
  const h = await glxOfficeSession({ [path]: bytes, [letter]: doc.bytes }, { links: [],
    trials: trialChart ? [] : [trial] })
  await h.bind(letter, '85', { path, sheet, cell: 'B2', mode: 'live' })
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet,
    { ...figureDefaults(grid, false), trial: trialChart }, trialChart ? trial : undefined)
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'sources', changes: placed.sources, operations: placed.operations })
  const file = placed.sources[0].path
  const cut = (range: string, targetSheet: string, targetCell: string) => h.edit(path, [
    { type: 'rangeTransfer', mode: 'cut', sheet, range, targetSheet, targetCell, sourceVersion: resourceContentSha256(h.bytes(path)) },
  ])
  return { h, file, cut }
}

async function reading(project: ProjectData, file: string) {
  const script = workbookScript(await precomputeWorkbook(project, workbook), file)
  const { window } = new JSDOM('<script>' + script + '</script>' + project.files[file], { runScripts: 'dangerously' })
  try { return window.document.getElementById('reading-B2')?.textContent }
  finally { window.close() }
}

it('keeps a chart, trial and Word field on the same record through cut, undo, address reuse and reopen', async () => {
  const { h, file, cut } = await scores([['B2']])
  await cut('A2:B2', archive, 'C4')
  expect(await reading(h.snapshot(), file)).toBe('D4 85')
  expect(await reading(await h.history('undo'), file)).toBe('B2 85')
  await h.history('redo')
  await h.edit(path, [{ sheet, cell: 'A2', value: 'Sam' }, { sheet, cell: 'B2', value: 42 },
    { sheet: archive, cell: 'D4', value: 88 }])
  const saved = await h.save()
  expect((await h.links(letter)).paragraphs[0].text).toBe('Tom 88')
  expect(await reading(saved, file)).toBe('D4 88')
  const hit = { readingIds: ['reading-B2'], path: [] } as unknown as EditorHit
  expect(bindingAtPoint(saved, file, hit)).toMatchObject({ sourcePath: path, sheet: archive, range: 'D4' })
  expect(saved.bindings.trials?.[0]).toMatchObject({
    sheet: archive, sheetAlias: sheet, input: 'D4', outputs: ['D4'], aliases: { D4: 'B2' },
  })
}, 30000)

it('preserves the whole draft if a cut would split a single chart across sheets, but allows a partial move within it', async () => {
  const { h, cut, file } = await scores([['A2', 'B2']])
  const revision = h.session.revision
  await expect(cut('B2', archive, 'C4')).rejects.toThrow(/图表.*Scores.*B2.*跨.*工作表/)
  await expect(cut('B2', sheet, 'A2')).rejects.toThrow(/图表.*Scores.*B2.*同一单元格/)
  expect(h.session.revision).toBe(revision)
  expect(await reading(h.snapshot(), file)).toBe('B2 85')
  await cut('B2', sheet, 'D4')
  expect(await reading(h.snapshot(), file)).toBe('D4 85')
  expect(h.snapshot().bindings.publicCells?.[0].cells).toEqual(['A2', 'D4'])
}, 30000)

it('keeps both reader names, page scope and physical addresses when only one published cell changes sheets', async () => {
  const file = 'report.html'
  const html = '<output id="score"></output><script>document.getElementById("score").textContent=workbook.sheet("Scores").cell("B2")</script>'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] }, { name: archive, rows: [['Archive']] },
  ] })
  const h = await glxOfficeSession({ [path]: bytes, [file]: html }, { links: [], publicCells: [
    { path, sheet: archive, cells: ['A1'] }, { path, sheet, cells: ['A2', 'B2'], pages: [file] },
  ] })
  const original = h.snapshot().bindings.publicCells
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'B2', targetSheet: archive,
    targetCell: 'D4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  expect((await h.history('undo')).bindings.publicCells).toEqual(original)
  await h.history('redo')
  await h.edit(path, [{ sheet, cell: 'B2', value: 42 }, { sheet: archive, cell: 'D4', value: 88 }])
  const saved = await h.save()
  const sheets = await precomputeWorkbook(saved, workbook)
  const reader = (page?: string, source = sheets) => Function('window', workbookScript(source, page) + 'return window.workbook')({})
  expect(reader(file).sheet(sheet).cell('A2')).toBe('Tom')
  expect(reader(file).sheet(sheet).cell('B2')).toBe(88)
  expect(reader(file).sheet(archive).cell('A1')).toBe('Archive')
  expect(() => reader(file).sheet(archive).cell('D4')).toThrow('未开放')
  expect(() => reader().sheet(sheet)).toThrow('未开放')
  expect(placedReadings(sheets.pages!.get(file)!, path)).toEqual([
    { name: archive, cells: { A1: 'Archive', D4: 88 } }, { name: sheet, cells: { A2: 'Tom' } },
  ])
  const hit = { path: [{ name: 'output', id: 'score' }] } as unknown as EditorHit
  expect(bindingAtPoint(saved, file, hit)).toMatchObject({ sourcePath: path, sheet: archive, range: 'D4' })
  for (const [from, name] of [[sheet, 'Roster'], ['Roster', sheet]]) {
    await h.edit(path, [{ type: 'sheetRename', sheet: from, name }])
    const scores = reader(file, await precomputeWorkbook(h.snapshot(), workbook)).sheet(sheet)
    expect([scores.cell('A2'), scores.cell('B2')]).toEqual(['Tom', 88])
  }
}, 30000)

it('keeps both existing trials when a published cell is cut into a blank output of the other sheet', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Input', 'Output'], [37, 85, 89]] },
    { name: archive, rows: [['Student', 'Input', 'Output'], [22, 84, 41]] },
  ] })
  const trial = { path, input: 'B2', minimum: 84, maximum: 86 }
  const h = await glxOfficeSession({ [path]: bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['A2', 'B2', 'C2'] }],
    trials: [{ ...trial, id: 'live', sheet, outputs: ['C2'] },
      { ...trial, id: 'archived', sheet: archive, outputs: ['C2', 'D4'] }],
  })
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'A2', targetSheet: archive,
    targetCell: 'D4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  const reader = await openReadings(await h.save())
  expect(reader.sheet(sheet).trial({ B2: 85 })).toEqual({ C2: 89 })
  expect(reader.sheet(archive).trial({ B2: 85 })).toEqual({ C2: 41, D4: 37 })
  expect(reader.sheet(sheet).cell('A2')).toBe(37)
  expect(reader.sheet(sheet).cell('B2')).toBe(85)
  expect(() => reader.sheet(archive).cell('D4')).toThrow('未开放')
}, 30000)

it('keeps distinct trial outputs when two reader names use B2 on the same destination sheet', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] },
    { name: archive, rows: [['Student', 'Score'], ['May', 42]] },
  ] })
  const h = await glxOfficeSession({ [path]: bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'] }, { path, sheet: archive, cells: ['B2'] }],
  })
  await h.edit(path, [{ sheet: archive, cell: 'E4', value: 2 }])
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'B2', targetSheet: archive,
    targetCell: 'D4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  const trial = { id: 'compare', path, sheet: archive, input: 'E4', outputs: ['B2', 'D4'], minimum: 1, maximum: 3 }
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const saved = await h.save()
  const grants = saved.bindings.publicCells!
  for (const publicCells of [grants, [...grants].reverse()]) {
    const project = { ...saved, bindings: { ...saved.bindings, publicCells } }
    const script = workbookScript(await precomputeWorkbook(project, workbook))
    const reader = Function('window', script + 'return window.workbook')({})
    const reported = { B2: 42, D4: 85 }
    expect(reader.sheet(archive).trial({ E4: 2 })).toEqual(reported)
    expect(reader.sheet(archive).restore()).toEqual(reported)
    expect((await freezeTrial(project, path, trial.id, workbook)).cells).toEqual(reported)
    expect(reader.sheet(sheet).cell('B2')).toBe(85)
    expect(reader.sheet(archive).cell('B2')).toBe(42)
  }
}, 30000)

it('retains the reused range reader for its stationary cell through a second cut, undo and reopen', async () => {
  const file = 'report.html'
  const html = '<output id="new"></output><script>document.getElementById("new").textContent=workbook.sheet("Scores",1).cell("A2")</script>'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], [37, 85]] }, { name: archive, rows: [['Archive']] },
  ] })
  const h = await glxOfficeSession({ [path]: bytes, [file]: html }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'] }],
  })
  const cut = (targetCell: string) => h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'B2',
    targetSheet: archive, targetCell, sourceVersion: resourceContentSha256(h.bytes(path)) }])
  await cut('D4')
  await h.edit(path, [{ sheet, cell: 'B2', value: 42 }])
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['A2', 'B2'] })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings })
  const check = async (project: ProjectData) => {
    const reader = await openReadings(project)
    expect(reader.sheet(sheet).cell('B2')).toBe(85)
    expect(reader.sheet(sheet, 1).cell('A2')).toBe(37)
    expect(reader.sheet(sheet, 1).cell('B2')).toBe(42)
    const hit = { path: [{ name: 'output', id: 'new' }] } as unknown as EditorHit
    expect(bindingAtPoint(project, file, hit)).toMatchObject({ sourcePath: path, sheet, range: 'A2' })
  }
  await check(h.snapshot())
  await cut('D5')
  await check(await h.history('undo'))
  await h.history('redo')
  await check(await h.save())
}, 30000)

async function detachTrial(h: Awaited<ReturnType<typeof glxOfficeSession>>, id: string) {
  const project = h.snapshot()
  const trial = project.bindings.trials!.find(row => row.id === id)!
  trial.frozen = await freezeTrial(project, path, id, workbook)
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: project.bindings })
  return trial.frozen
}

it('keeps a detached trial without prior origin metadata with its live reader on rename', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 42]] },
  ] })
  const trial = { id: 'manual', path, sheet, input: 'B2', outputs: ['B2'], minimum: 41, maximum: 43 }
  const h = await glxOfficeSession({ [path]: bytes }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'] }], trials: [trial],
  })
  const frozen = await detachTrial(h, trial.id)
  expect(frozen.placements).toBeUndefined()
  expect(h.snapshot().bindings.trials![0].readingOrigin).toBeUndefined()
  await h.edit(path, [{ type: 'sheetRename', sheet, name: archive }, { sheet: archive, cell: 'B2', value: 43 }])
  const saved = await h.save()
  const reader = (await openReadings(saved)).sheet(sheet)
  expect(reader.cell('B2')).toBe(43)
  expect(reader.original).toBe(42)
  expect(reader.trial({ B2: 41 })).toEqual({ B2: 41 })
  expect(saved.bindings.trials![0].frozen).toEqual(frozen)
}, 30000)

it('keeps successive sheets reusing a renamed tab separate even for disjoint published cells', async () => {
  const file = 'report.html'
  const html = '<output id="new"></output><script>document.getElementById("new").textContent=workbook.sheet("Scores",1).cell("C2")</script>'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', 85]] },
  ] })
  const h = await glxOfficeSession({ [path]: bytes, [file]: html }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'] }],
  })
  for (const [name, cells] of [[archive, { C2: 42, C3: 44 }], ['Second', { D2: 19 }]] as const) {
    await h.edit(path, [{ type: 'sheetRename', sheet, name }, { type: 'sheetAdd', name: sheet },
      ...Object.entries(cells).map(([cell, value]) => ({ sheet, cell, value }))])
    const bindings = h.snapshot().bindings
    bindings.publicCells!.push({ path, sheet, cells: Object.keys(cells) })
    await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
      baseRevision: h.session.revision, type: 'bindings', bindings })
  }
  const check = async (project: ProjectData, source: string, range: string) => {
    const reader = await openReadings(project)
    expect(reader.sheet(sheet).cell('B2')).toBe(85)
    expect(reader.sheet(sheet, 1).cell('C2')).toBe(42)
    expect(reader.sheet(sheet, 1).cell('C3')).toBe(44)
    expect(reader.sheet(sheet, 2).cell('D2')).toBe(19)
    expect(() => reader.sheet(sheet).cell('C2')).toThrow('未开放')
    const hit = { path: [{ name: 'output', id: 'new' }] } as unknown as EditorHit
    expect(bindingAtPoint(project, file, hit)).toMatchObject({ sourcePath: path, sheet: source, range })
  }
  await check(h.snapshot(), 'Second', 'C2')
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet: 'Second', range: 'C2', targetSheet: archive,
    targetCell: 'E4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  await check(h.snapshot(), archive, 'E4')
  const trial = { id: 'manual', path, sheet: archive, input: 'E4', outputs: ['E4'], minimum: 41, maximum: 43 }
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const frozen = await detachTrial(h, trial.id)
  expect(frozen).toEqual({ cells: { C2: 42 }, columns: { C2: [41, 42, 43] } })
  expect((await openReadings(h.snapshot())).sheet(sheet, 1).trial({ C2: 43 })).toEqual({ C2: 43 })
  await h.edit(path, [{ type: 'sheetRename', sheet: 'Second', name: 'Roster' }])
  const saved = await h.save()
  await check(saved, archive, 'E4')
  const reader = await openReadings(saved)
  expect(reader.sheet(sheet, 1).trial({ C2: 43 })).toEqual({ C2: 43 })
  expect(reader.sheet(sheet, 1).original).toBe(42)
  expect(reader.sheet(sheet).trial).toBeUndefined()
  expect(reader.sheet(sheet, 2).trial).toBeUndefined()
  expect(saved.bindings.trials![0].frozen).toEqual(frozen)
}, 30000)

it.each([false, true])('uses the moved cells for a later trial, regardless of grant order (reverse=%s)', async reverse => {
  const page = 'trial.html', other = 'other.html'
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Input', 'Output'], ['Tom', 37, 42]] }, { name: archive, rows: [['Archive']] },
  ] })
  const grants = [{ path, sheet: archive, cells: ['A1'] }, { path, sheet, cells: ['B2', 'C2'], pages: [page] }]
  const h = await glxOfficeSession({ [path]: bytes, [page]: '<output></output>', [other]: '<output></output>' }, {
    links: [], publicCells: [...(reverse ? grants.reverse() : grants),
      { path, sheet: archive, cells: ['D4', 'E4'], pages: [other], sheetAlias: 'Other', aliases: { D4: 'B2', E4: 'C2' } }],
  })
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'B2:C2', targetSheet: archive,
    targetCell: 'D4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  const trial = { id: 'new', path, sheet: archive, input: 'D4', outputs: ['E4'], minimum: 36, maximum: 38, pages: [page] }
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const saved = await h.save()
  const readings = await precomputeWorkbook(saved, workbook)
  const reader = (file: string) => Function('window', workbookScript(readings, file) + 'return window.workbook')({})
  const scores = reader(page).sheet(sheet)
  expect(scores.original).toBe(37)
  expect(scores.restore()).toEqual({ B2: 37, C2: 42 })
  expect(scores.trial({ B2: 38 })).toEqual({ C2: 42 })
  expect(reader(page).sheet(archive).trial).toBeUndefined()
  expect(() => reader(other).sheet(sheet)).toThrow('未开放')
  expect(reader(other).sheet('Other').trial).toBeUndefined()
  expect((await freezeTrial(saved, path, trial.id, workbook)).cells).toEqual(scores.restore())
}, 30000)

it('keeps a moved chart trial independent of a new trial at its old address', async () => {
  const { h, file, cut } = await scores([['B2']], true)
  await cut('A2:B2', archive, 'C4')
  await h.edit(path, [{ sheet, cell: 'B2', value: 42 }, { sheet: archive, cell: 'D4', value: 88 }])
  const bindings = h.snapshot().bindings
  bindings.trials!.push({ id: 'manual', path, sheet, input: 'B2', outputs: ['B2'], minimum: 40, maximum: 45 })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings })
  const saved = await h.save()
  const figureId = saved.bindings.publicCells![0].figureId
  for (const reverse of [false, true]) for (const opened of [false, true]) {
    const project = structuredClone(saved)
    if (reverse) project.bindings.trials!.reverse()
    if (opened) project.bindings.publicCells!.push({ path, sheet, cells: ['B2'] })
    const sheets = await precomputeWorkbook(project, workbook)
    const reader = (page?: string) => Function('window', workbookScript(sheets, page) + 'return window.workbook')({})
    const chart = reader(file).sheet(sheet, 0, figureId)
    expect(chart).toMatchObject({ original: 88, initial: 88, minimum: 85, maximum: 90 })
    expect(chart.restore()).toEqual({ B2: 88 })
    expect(await reading(project, file)).toBe('D4 88')
    for (const ordinary of [reader().sheet(sheet), reader(file).sheet(sheet)]) {
      expect(ordinary).toMatchObject({ minimum: 40, maximum: 45 })
      expect(ordinary.original).toBe(opened ? 42 : undefined)
      expect(ordinary.restore()).toEqual(opened ? { B2: 42 } : {})
      expect(ordinary.trial({ B2: 41 })).toEqual({ B2: 41 })
    }
    expect(() => reader().sheet(sheet, 0, figureId)).toThrow('未开放')
  }
}, 30000)

it('appends a reused key after existing same-name workbook readers and locates each physical cell', async () => {
  const other = 'other.xlsx', file = 'report.html'
  const html = [0, 1, 2].map(i => `<output id="n${i}"></output><script>document.getElementById("n${i}").textContent=workbook.sheet("Scores",${i}).cell("B2")</script>`).join('')
  const book = async (value: number) => (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Student', 'Score'], ['Tom', value]] }, { name: archive, rows: [['Archive']] },
  ] })).bytes
  const h = await glxOfficeSession({ [path]: await book(85), [other]: await book(99), [file]: html }, {
    links: [], publicCells: [{ path, sheet, cells: ['A2', 'B2'] }, { path: other, sheet, cells: ['B2'] }],
  })
  await h.edit(path, [{ type: 'rangeTransfer', mode: 'cut', sheet, range: 'B2', targetSheet: archive,
    targetCell: 'D4', sourceVersion: resourceContentSha256(h.bytes(path)) }])
  await h.edit(path, [{ sheet, cell: 'B2', value: 42 }, { sheet: archive, cell: 'D4', value: 88 }])
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['B2'] })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings })
  const saved = await h.save()
  const script = workbookScript(await precomputeWorkbook(saved, workbook))
  const reader = Function('window', script + 'return window.workbook')({})
  expect(reader.sheet(sheet).cell('A2')).toBe('Tom')
  expect([0, 1, 2].map(i => reader.sheet(sheet, i).cell('B2'))).toEqual([88, 99, 42])
  const source = (i: number) => bindingAtPoint(saved, file, { path: [{ name: 'output', id: 'n' + i }] } as unknown as EditorHit)
  expect([0, 1, 2].map(source)).toMatchObject([
    { sourcePath: path, sheet: archive, range: 'D4' }, { sourcePath: other, sheet, range: 'B2' },
    { sourcePath: path, sheet, range: 'B2' },
  ])
  await h.edit(path, [{ type: 'sheetRename', sheet, name: 'Roster' }, { type: 'sheetAdd', name: sheet },
    { sheet, cell: 'B2', value: 19 }])
  const newer = h.snapshot().bindings
  newer.publicCells!.push({ path, sheet, cells: ['B2'] })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: newer })
  const reopened = await h.save('new-tab.glx')
  const api = await openReadings(reopened)
  expect([0, 1, 2, 3].map(i => api.sheet(sheet, i).cell('B2'))).toEqual([88, 99, 42, 19])
  const hit = { path: [{ name: 'output', id: 'n2' }] } as unknown as EditorHit
  expect(bindingAtPoint(reopened, file, hit)).toMatchObject({ sourcePath: path, sheet: 'Roster', range: 'B2' })
}, 30000)
