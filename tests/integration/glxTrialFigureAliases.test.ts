// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { freezeTrial, precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import { reconnectWorkbook } from '../../src/renderer/glx/GlxBindingsDialog'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { chartSettings, dataFigure, figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'
import { launchTestChromium } from '../helpers/launchTestChromium'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', sheet = 'Scores'
const trial = { id: 'test', path, sheet, input: 'B2', outputs: ['C2'], minimum: 20, maximum: 21 }

async function sortedScores(page?: string, cells = ['B2', 'C2', 'B3', 'C3']) {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Input', 'Output'], ['Tom', 12, 14], ['May', 21, 23]] }] })
  const h = await glxOfficeSession({ [path]: bytes, ...(page && { [page]: '<p>试算</p>' }) }, {
    links: [], publicCells: [{ path, sheet, cells, ...(page && { pages: [page] }) }],
  })
  await h.edit(path, [
    { type: 'sortRange', sheet, range: 'A1:C3', column: 2, direction: 'desc', header: true },
    { sheet, cell: 'C2', value: { formula: 'B2+2' } },
  ])
  return h
}

it('restores the selected sorted record when the readings and trial share only one page', async () => {
  const file = 'trial.html'
  const h = await sortedScores(file)
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [{ ...trial, pages: [file] }] } })
  const sheets = await precomputeWorkbook(await h.save(), workbook)
  expect(workbookScript(sheets)).toBe('')
  const reader = Function('window', workbookScript(sheets, file) + 'return window.workbook')({}).sheet(sheet)
  expect(reader.initial).toBe(21)
  expect(reader.original).toBe(21)
  expect(reader.trial({ [reader.input]: 20 })).toEqual({ C3: 22 })
  expect(reader.restore()).toEqual({ B3: 21, C3: 23 })
}, 20000)

const scoreTrial = { ...trial, outputs: ['B2'], minimum: 80, maximum: 100 }
const sortScores = { type: 'sortRange', sheet, range: 'A1:C3', column: 2, direction: 'desc', header: true }

async function scoreBook() {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score', 'Bonus'], ['Tom', 85, 2], ['May', 98, 1]] }] })
  return bytes
}

async function freezePageScores(h: Awaited<ReturnType<typeof glxOfficeSession>>) {
  const project = h.snapshot(), bindings = project.bindings
  const frozen = await freezeTrial(project, path, trial.id, workbook)
  expect(frozen.cells).toEqual({})
  bindings.trials![0].frozen = frozen
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings })
}

it.each([false, true])('restores a frozen trial after sorting page-scoped readings (both scores on chart page=%s)', async both => {
  const file = 'trial.html', other = 'other.html', figureId = 'chart'
  const html = dataFigure({ ...figureDefaults([['B2']], false), sheet, occurrence: 0, figureId, trial: true })
  const h = await glxOfficeSession({ [path]: await scoreBook(), [file]: html, [other]: '<p>May</p>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['B2'], figureId, pages: [file] },
      { path, sheet, cells: ['B3'], pages: both ? [file, other] : [other] },
    ], trials: [scoreTrial],
  })
  await freezePageScores(h)
  await h.edit(path, [sortScores])
  const saved = await h.save()
  const sheets = await precomputeWorkbook(saved, workbook)
  const api = (page?: string) => Function('window', workbookScript(sheets, page) + 'return window.workbook')({})

  // May now occupies B2, but her page must not acquire Tom's trial reading.
  const may = api(other).sheet(sheet)
  expect(may.cell('B3')).toBe(98)
  for (const view of [may, api().sheet(sheet)]) {
    expect(() => view.cell('B2')).toThrow()
    expect(view.original).toBeUndefined()
    expect(view.restore()).toEqual({})
  }
  const chart = api(file).sheet(sheet, 0, figureId)
  expect(chart.addresses.B2).toBe('B3')
  expect(chart.cell('B2')).toBe(85)
  expect(chart.trial({ B2: 90 })).toEqual({ B2: 90 })
  expect(chart.original).toBe(85)
  expect(chart.restore()).toEqual({ B2: 85 })

  const { window } = new JSDOM('<script>' + workbookScript(sheets, file) + '</script>' + saved.files[file],
    { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const doc = window.document, slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
  const display = () => [doc.querySelector('.chart-tools span')!.textContent, doc.getElementById('reading-B2')!.textContent]
  expect(display()).toEqual(['B3 = 85', 'B3 85'])
  slider.value = '90'
  slider.dispatchEvent(new window.Event('input'))
  expect(display()).toEqual(['B3 = 90', 'B3 90'])
  doc.querySelector<HTMLButtonElement>('.chart-tools button')!.click()
  expect(display()).toEqual(['B3 = 85', 'B3 85'])

  if (both) {
    await h.edit(path, [{ type: 'sheetRename', sheet, name: 'Final' }])
    const renamed = await precomputeWorkbook(await h.save('renamed.glx'), workbook)
    const after = Function('window', workbookScript(renamed, file) + 'return window.workbook')({}).sheet(sheet, 0, figureId)
    expect(after.addresses.B2).toBe('B3')
    expect(after.cell('B2')).toBe(85)
    expect(after.trial({ B2: 90 })).toEqual({ B2: 90 })
    expect(after.restore()).toEqual({ B2: 85 })
  }
}, 20000)

it('keeps the selected record when a global trial is created and frozen after the page readings were sorted', async () => {
  const file = 'trial.html', other = 'tom.html', later = 'may.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [file]: '<p>Scores</p>', [other]: '<p>Tom</p>', [later]: '<p>May</p>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['B2', 'C2'], pages: [file, other] },
      { path, sheet, cells: ['B3'], pages: [file] },
    ],
  })
  await h.edit(path, [sortScores])
  // A new page gets May at B2. Earlier pages still use B2 for Tom and B3 for May.
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['B2'], pages: [later] })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings })
  // Only Tom's bonus is published. May's bonus is a trial output, never a reported value.
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [{ ...scoreTrial, outputs: ['B2', 'C2'] }] } })
  async function check(project: ReturnType<typeof h.snapshot>) {
    const sheets = await precomputeWorkbook(project, workbook)
    const reader = (page?: string, occurrence = 0) =>
      Function('window', workbookScript(sheets, page) + 'return window.workbook')({}).sheet(sheet, occurrence)
    const both = reader(file)
    expect(both.cell('B2')).toBe(85)
    expect(both.cell('B3')).toBe(98)
    expect(both.cell('C2')).toBe(2)
    const may = reader(later)
    expect(may.cell('B2')).toBe(98)
    expect(() => may.cell('C2')).toThrow()
    for (const view of [both, may]) {
      expect(view.original).toBe(98)
      expect(view.restore()).toEqual({ B2: 98 })
    }
    const tom = reader(other)
    expect(tom.cell('B2')).toBe(85)
    expect(tom.cell('C2')).toBe(2)
    expect(() => reader().cell('B2')).toThrow()
    for (const view of [tom, reader()]) {
      expect(() => view.cell('B3')).toThrow()
      expect(view.original).toBeUndefined()
      expect(view.restore()).toEqual({})
    }
    return reader
  }
  await check(h.snapshot())
  await freezePageScores(h)
  await check(await h.save())

  // Older projects retained the trial coordinates and series, without per-reading placements.
  const legacy = h.snapshot().bindings
  delete legacy.trials![0].frozen!.placements
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: legacy })
  const reopened = await h.save('legacy.glx')
  expect(reopened.bindings.trials![0].frozen!.placements).toBeUndefined()
  await check(reopened)

  await h.edit(path, [{ type: 'sheetRename', sheet, name: 'Roster' }, { type: 'sheetAdd', name: sheet },
    { sheet, cell: 'B2', value: 19 }])
  const reused = h.snapshot().bindings, pages = [file, later, other]
  reused.publicCells!.push({ path, sheet, cells: ['B2'], pages })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: reused })
  const reader = await check(await h.save('reused.glx'))
  for (const page of pages) {
    const added = reader(page, 1)
    expect(added.cell('B2')).toBe(19)
    expect(() => added.cell('C2')).toThrow()
    expect(added.original).toBeUndefined()
  }
  expect(() => reader(undefined, 1)).toThrow()
}, 20000)

it('keeps a frozen record distinct from a later grant at its address, including reverse lookup and a second freeze', async () => {
  const fixed = 'fixed.html', live = 'live.html'
  const html = [0, 1].map(i => `<output id="n${i}"></output><script>document.getElementById("n${i}").textContent=workbook.sheet("Scores",${i}).cell("B2")</script>`).join('')
  const h = await glxOfficeSession({ [path]: await scoreBook(), [fixed]: html, [live]: '<p>Current</p>' }, {
    links: [], publicCells: [{ path, sheet, cells: ['A2', 'B2'], pages: [fixed] }],
    trials: [{ ...scoreTrial, pages: [fixed] }],
  })
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  async function freeze() {
    const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
    await bind({ ...h.snapshot().bindings, ...data.frozenWorkbook })
  }
  await freeze()
  await h.edit(path, [sortScores])
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['B2'] })
  await bind(bindings)
  async function check(file: string) {
    const saved = await h.save(file)
    const sheets = await precomputeWorkbook(saved, workbook)
    const reader = (page: string) => Function('window', workbookScript(sheets, page) + 'return window.workbook')({})
    const report = reader(fixed).sheet(sheet)
    expect([report.cell('A2'), report.cell('B2')]).toEqual(['Tom', 85])
    expect(report.restore()).toEqual({ B2: 85 })
    for (const current of [reader(fixed).sheet(sheet, 1), reader(live).sheet(sheet)]) {
      expect(current.cell('B2')).toBe(98)
      expect(() => current.cell('A2')).toThrow('未开放')
      expect(current.trial).toBeUndefined()
    }
    for (const index of [0, 1]) {
      const hit = { path: [{ name: 'output', id: 'n' + index }] } as unknown as EditorHit
      expect(bindingAtPoint(saved, fixed, hit)).toMatchObject({ sourcePath: path, sheet, range: 'B2', index })
    }
  }
  await check('sorted.glx')
  await freeze()
  await check('refrozen.glx')
}, 20000)

it('preserves existing same-name slots when overlapping grants are frozen together or in separate steps', async () => {
  const page = 'fixed.html', other = 'other.xlsx'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [other]: await scoreBook(), [page]: '<p>Scores</p>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['A2', 'B2'], pages: [page] }, { path, sheet, cells: ['B2'] },
      { path: other, sheet, cells: ['B2'] },
    ],
  })
  await h.edit(other, [{ sheet, cell: 'B2', value: 99 }])
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  async function freeze() {
    const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
    await bind({ ...h.snapshot().bindings, ...data.frozenWorkbook })
  }
  async function check(file: string, values: number[]) {
    const script = workbookScript(await precomputeWorkbook(await h.save(file), workbook), page)
    const api = Function('window', script + 'return window.workbook')({})
    expect(values.map((_, i) => api.sheet(sheet, i).cell('B2'))).toEqual(values)
    expect(() => api.sheet(sheet, values.length)).toThrow('未开放')
    if (values.length === 3) {
      expect(api.sheet(sheet).trial).toBeUndefined()
      expect(api.sheet(sheet, 2).restore()).toEqual({ B2: 85 })
    }
  }
  await freeze()
  await check('together.glx', [85, 99])
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['B2'], pages: [page] })
  bindings.trials = [{ ...scoreTrial, pages: [page] }]
  await bind(bindings)
  await check('live.glx', [85, 99, 85])
  const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeTrial: scoreTrial.id }, { nativeEditor: true })
  expect(data.frozenTrial?.cells).toEqual({ B2: 85 })
  const detached = h.snapshot().bindings
  detached.trials![0].frozen = data.frozenTrial
  await bind(detached)
  await check('trial.glx', [85, 99, 85])
  await freeze()
  await check('separate.glx', [85, 99, 85])
  const restored = h.snapshot().bindings
  delete restored.trials![0].frozen
  for (const row of restored.publicCells!) if (row.path === path) {
    delete row.frozen
    delete row.snapshot
  }
  await bind(restored)
  await h.edit(path, [{ sheet, cell: 'B2', value: 86 }])
  await check('restored.glx', [86, 99])
}, 20000)

it('restores the teacher’s frozen input even after publishing a new value to everyone', async () => {
  const teacher = 'teacher.html', student = 'student.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [teacher]: '<p>Teacher</p>', [student]: '<p>Student</p>' }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'], pages: [teacher] }], trials: [scoreTrial],
  })
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
  await bind({ ...h.snapshot().bindings, ...data.frozenWorkbook })
  await h.edit(path, [{ sheet, cell: 'B2', value: 96 }])
  const current = h.snapshot().bindings
  current.publicCells!.push({ path, sheet, cells: ['B2'] })
  await bind(current)
  const sheets = await precomputeWorkbook(await h.save(), workbook)
  for (const [page, value] of [[teacher, 85], [student, 96]] as const) {
    const view = Function('window', workbookScript(sheets, page) + 'return window.workbook')({}).sheet(sheet)
    expect([view.cell('B2'), view.original, view.restore().B2]).toEqual([value, value, value])
    expect(view.trial({ B2: 90 })).toEqual({ B2: 90 })
  }
})

it.each(['insert', 'sort one grant', 'sort both grants'])('keeps the same score in the script and placed table through freeze and reconnect (%s)', async scenario => {
  const both = scenario !== 'sort one grant', sorted = scenario !== 'insert'
  const h = await glxOfficeSession({ [path]: await scoreBook() }, {
    links: [], publicCells: [{ path, sheet, cells: both ? ['B2', 'B3'] : ['B2'] }],
    ...(sorted && { trials: [{ ...scoreTrial, outputs: ['B2', 'C2'] }] }),
  })
  const project = h.snapshot()
  project.canvas.blocks.push({ id: 'table', pageId: 'start', path, shared: true, frame: { x: 0, y: 0, w: 320, h: 200, z: 0 },
    officeView: { format: 'xlsx', sheet, range: 'B2' } })
  await h.session.commit(project, h.session.revision)
  const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings })
  await bind({ ...h.snapshot().bindings, ...data.frozenWorkbook })
  const check = async (address: string, file: string, score = 85) => {
    const saved = await h.save(file)
    const reader = Function('window', workbookScript(await precomputeWorkbook(saved, workbook)) + 'return window.workbook')({}).sheet(sheet)
    expect(reader.cell('B2')).toBe(score)
    if (both) expect(reader.cell('B3')).toBe(98)
    else expect(() => reader.cell('B3')).toThrow('未开放')
    if (sorted) {
      expect(reader.original).toBe(score)
      expect(reader.trial({ B2: 90 })).toEqual({ B2: 90, C2: 2 })
      expect(reader.restore()).toEqual({ B2: score })
      expect(() => reader.cell('C2')).toThrow('未开放')
    }
    const { window } = new JSDOM((await compileDelivery(saved, { workbook })).html)
    try {
      expect([...window.document.querySelectorAll<HTMLTableCellElement>('table.workbook td[title]')].map(c => [c.title, c.textContent]))
        .toEqual([[address, String(score)]])
    } finally { window.close() }
    return saved.bindings
  }
  await check('B2', 'fixed.glx')
  if (sorted) await h.edit(path, [sortScores])
  else await h.edit(path, [{ type: 'insertRows', sheet, index: 2, count: 1 }])
  await h.edit(path, [{ sheet, cell: 'B3', value: 96 }])
  const moved = await check('B3', 'moved.glx')
  await bind(reconnectWorkbook(moved, path))
  await check('B3', 'live.glx', 96)
}, 20000)

it('restores separate fixed and live page readings after freezing a whole workbook and sorting its source', async () => {
  const fixed = 'fixed.html', live = 'live.html', may = 'may.html', other = 'other.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [fixed]: '<p>Fixed</p>',
    [live]: '<p>Live</p>', [may]: '<p>May</p>', [other]: '<p>Trial</p>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['B2'], pages: [fixed] },
      { path, sheet, cells: ['B3'], pages: [may] },
    ],
    trials: [{ ...scoreTrial, outputs: ['B2', 'C2'] }],
  })
  async function freezeBook() {
    const { data } = await executeGlxOffice(h.session, 'office.inspect', { path, freezeWorkbook: true }, { nativeEditor: true })
    expect(data.frozenWorkbook?.publicCells?.[0].frozen).toEqual({ B2: 85 })
    expect(data.frozenWorkbook?.publicCells?.[1].frozen).toEqual({ B3: 98 })
    expect(data.frozenWorkbook?.trials?.[0].frozen?.cells).toEqual({})
    await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
      type: 'bindings', bindings: { ...h.snapshot().bindings, ...data.frozenWorkbook } })
  }
  await freezeBook()
  const bindings = h.snapshot().bindings
  bindings.publicCells!.push({ path, sheet, cells: ['B2'], pages: [live] })
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings })
  await h.edit(path, [{ sheet, cell: 'B2', value: 86 }])
  await h.edit(path, [sortScores])
  async function check(project: ReturnType<typeof h.snapshot>) {
    const sheets = await precomputeWorkbook(project, workbook)
    const reader = (page?: string) => Function('window', workbookScript(sheets, page) + 'return window.workbook')({}).sheet(sheet)
    const snapshot = reader(fixed), current = reader(live), neighbour = reader(may), unassigned = reader(other), global = reader()
    expect(current.addresses.B2).toBe('B3')
    for (const view of [snapshot, current, neighbour, unassigned, global]) {
      expect(view.trial({ B2: 90 })).toEqual({ B2: 90, C2: 2 })
      expect(() => view.cell('C2')).toThrow()
    }
    // The fixed B3 on May's page has the same address as Tom's score after the sort.
    expect(neighbour.cell('B3')).toBe(98)
    for (const view of [neighbour, unassigned, global]) {
      expect(() => view.cell('B2')).toThrow()
      expect(view.original).toBeUndefined()
      expect(view.restore()).toEqual({})
    }
    for (const [view, expected] of [[snapshot, 85], [current, 86]] as const) {
      expect(view.cell('B2')).toBe(expected)
      expect(view.original).toBe(expected)
      expect(view.restore()).toEqual({ B2: expected })
    }
  }
  await check(await h.save())
  await freezeBook()
  const refrozen = await h.save('fixed-again.glx')
  expect(refrozen.bindings.publicCells!.find(row => row.pages?.includes(live))?.frozen).toEqual({ B3: 86 })
  await check(refrozen)
}, 20000)

it('restores a frozen trial only on pages later granted the same live cell', async () => {
  const file = 'student.html', teacher = 'teacher.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [file]: '<p>Student</p>', [teacher]: '<p>Teacher</p>' }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'], pages: [teacher] }],
    trials: [{ ...scoreTrial, pages: [file] }],
  })
  await freezePageScores(h)
  const reader = async () => {
    const api = Function('window', workbookScript(await precomputeWorkbook(h.snapshot(), workbook), file) + 'return window.workbook')({})
    return api.sheet(sheet)
  }
  expect((await reader()).restore()).toEqual({})
  const bindings = h.snapshot().bindings
  delete bindings.publicCells![0].pages
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings })
  const opened = await reader()
  expect(opened.original).toBe(85)
  expect(opened.restore()).toEqual({ B2: 85 })
})

it('retains a trial-only reader when another tab takes its old name after the final grant is removed', async () => {
  const file = 'trial.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [file]: '<p>Trial</p>' }, {
    links: [], publicCells: [{ path, sheet, cells: ['B2'], pages: [file] }], trials: [scoreTrial],
  })
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  await freezePageScores(h)
  await bind({ ...h.snapshot().bindings, publicCells: [] })
  await h.edit(path, [{ type: 'sheetRename', sheet, name: 'Roster' }, { type: 'sheetAdd', name: sheet },
    { sheet, cell: 'B2', value: 19 }])
  await bind({ ...h.snapshot().bindings, publicCells: [{ path, sheet, cells: ['B2'], pages: [file] }] })
  const sheets = await precomputeWorkbook(await h.save(), workbook)
  const api = Function('window', workbookScript(sheets, file) + 'return window.workbook')({})
  expect(api.sheet(sheet).trial({ B2: 90 })).toEqual({ B2: 90 })
  expect(api.sheet(sheet).restore()).toEqual({})
  expect(() => api.sheet(sheet).cell('B2')).toThrow('未开放')
  expect(api.sheet(sheet, 1).cell('B2')).toBe(19)
})

it('keeps a revoked trial reading private when a new sheet reuses the old name and cell', async () => {
  const file = 'trial.html'
  const h = await glxOfficeSession({ [path]: await scoreBook(), [file]: '<p>Trial</p>' }, {
    links: [], publicCells: ['B2', 'B3'].map(cell => ({ path, sheet, cells: [cell], pages: [file] })),
  })
  await h.edit(path, [sortScores])
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  await bind({ ...h.snapshot().bindings, trials: [scoreTrial] })
  await freezePageScores(h)
  const revoked = h.snapshot().bindings
  expect(revoked.trials![0].frozen?.placements?.B2).toEqual({ sheet, cell: 'B2' })
  // Remove May at physical B2. Tom still has the script key B2, now pointing to B3.
  revoked.publicCells = revoked.publicCells!.filter(row => !row.cells.includes('B2'))
  await bind(revoked)
  await h.edit(path, [{ type: 'sheetRename', sheet, name: 'Roster' }, { type: 'sheetAdd', name: sheet },
    { sheet, cell: 'B2', value: 19 }])
  const reused = h.snapshot().bindings
  reused.publicCells!.push({ path, sheet, cells: ['B2'], pages: [file] })
  await bind(reused)
  const sheets = await precomputeWorkbook(await h.save(), workbook)
  const api = Function('window', workbookScript(sheets, file) + 'return window.workbook')({})
  const original = api.sheet(sheet)
  expect(original.cell('B2')).toBe(85)
  expect(original.addresses.B2).toBe('B3')
  expect(() => original.cell('B3')).toThrow()
  expect(api.sheet(sheet, 1).cell('B2')).toBe(19)
  expect(original.trial({ B2: 90 })).toEqual({ B2: 90 })
  expect(original.original).toBeUndefined()
  expect(original.restore()).toEqual({})
}, 20000)

it('keeps the global reading when a chart reuses its script key for another cell', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 12], ['May', 21]] }] })
  const h = await glxOfficeSession({ [path]: bytes }, { links: [], publicCells: [{ path, sheet, cells: ['B2'] }] })
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, figureDefaults([['B2']], false))
  const run = (args: object) => operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, ...args })
  await run({ type: 'sources', changes: placed.sources, operations: placed.operations })
  const bindings = h.snapshot().bindings, file = placed.sources[0].path
  const row = bindings.publicCells!.find(item => item.pages?.includes(file))!
  // The chart keeps its HTML key when the source is changed in the binding dialog.
  row.cells = ['B3']
  row.aliases = { B3: 'B2' }
  await run({ type: 'bindings', bindings })
  const saved = await h.save()
  const config = chartSettings(saved.files[file] as string)!.value
  const sheets = await precomputeWorkbook(saved, workbook)
  const reader = Function('window', workbookScript(sheets, file) + 'return window.workbook')({})
  const chart = reader.sheet(config.sheet, config.occurrence, config.figureId)
  expect(chart.cell('B2')).toBe(21)
  expect(chart.addresses.B2).toBe('B3')
  expect(reader.sheet(sheet).cell('B2')).toBe(12)
  expect(sheets.pages!.get(file)!.get(path)![0].placement.cells).toEqual({ B2: 12, B3: 21 })
  await compileDelivery(saved, { workbook })
}, 20000)

it('restores only the published cells of a trial when a chart shares keys with a global range', async () => {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score', 'Result'], ['Tom', 2, 4], ['May', 37, { formula: 'B3+5' }]] }] })
  const h = await glxOfficeSession({ [path]: bytes, 'chart.html': '<main>Chart</main>' }, {
    links: [], publicCells: [
      { path, sheet, cells: ['B2', 'C2'] },
      { path, sheet, cells: ['B3', 'C3'], figureId: 'chart', aliases: { B3: 'B2', C3: 'C2' } },
    ],
  })
  const config = { ...trial, input: 'B3', outputs: ['C3'], minimum: 36, maximum: 37 }
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [config] } })
  const saved = await h.save()
  const api = async () => Function('window', workbookScript(await precomputeWorkbook(saved, workbook)) + 'return window.workbook')({})
  const reader = await api()
  expect(reader.sheet(sheet).cell('B2')).toBe(2)
  expect(reader.sheet(sheet, 0, 'chart').cell('B2')).toBe(37)
  for (const figure of [undefined, 'chart']) {
    const view = reader.sheet(sheet, 0, figure)
    expect(view.original).toBe(37)
    expect(view.initial).toBe(37)
    expect(view.trial({ B2: 36 })).toEqual({ C2: 41 })
    expect(view.restore()).toEqual({ B2: 37, C2: 42 })
  }
  const frozen = await freezeTrial(saved, path, config.id, workbook)
  expect(frozen.cells).toEqual({ B2: 37, C2: 42 })
  saved.bindings.publicCells![1].pages = ['chart.html']
  const other = (await api()).sheet(sheet)
  expect(other.original).toBeUndefined()
  expect(other.restore()).toEqual({})
}, 20000)

async function insertTrial(h: Awaited<ReturnType<typeof sortedScores>>) {
  const project = h.snapshot()
  const placed = figurePlacement(project, 'start', undefined, path, sheet,
    { ...figureDefaults([['B2', 'C2']], false), trial: true }, project.bindings.trials![0])
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'sources', changes: placed.sources, operations: placed.operations })
  return { saved: await h.save(), file: placed.sources[0].path, id: placed.ids[0] }
}

it('keeps a manually configured trial and its later chart on the selected record after sorting', async () => {
  const h = await sortedScores()
  await operateGlx(h.host, undefined!, { documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const manual = h.snapshot()
  const { saved, file, id } = await insertTrial(h)
  const [input, output] = chartSettings(saved.files[file] as string)!.value.grid[0]
  const browser = await launchTestChromium()
  onTestFinished(async () => { await browser.close() })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(3000)
  await page.setContent((await compileDelivery(saved, { workbook })).html)
  const frame = page.frameLocator('[data-block="' + id + '"] iframe')
  const slider = frame.getByRole('slider')
  const display = () => Promise.all([frame.locator('.chart-tools span').textContent(),
    frame.locator('#reading-' + input).textContent(), frame.locator('#reading-' + output).textContent()])
  expect(await display()).toEqual(['B2 = 21', 'B2 21', 'C2 23'])
  await slider.press('Home')
  expect(await display()).toEqual(['B2 = 20', 'B2 20', 'C2 22'])
  await frame.getByRole('button', { name: '恢复实报' }).press('Enter')
  expect(await display()).toEqual(['B2 = 21', 'B2 21', 'C2 23'])
  expect(manual.bindings.trials).toEqual([{ ...trial, aliases: { B2: 'B3', C2: 'C3' } }])
}, 45000)

it.each(['B3', 'C3'])('reserves the unplotted trial output %s without publishing its actual value', async extra => {
  const h = await sortedScores('teacher.html', ['B3', 'C3'])
  const bind = (bindings: ReturnType<typeof h.snapshot>['bindings']) => operateGlx(h.host, undefined!, {
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, type: 'bindings', bindings,
  })
  await bind({ ...h.snapshot().bindings, trials: [{ ...trial, outputs: [extra, 'C2'] }] })
  const shared = h.snapshot().bindings
  delete shared.publicCells![0].pages
  await bind(shared)
  const { saved, file } = await insertTrial(h)
  await compileDelivery(saved, { workbook })
  const script = workbookScript(await precomputeWorkbook(saved, workbook, file), file)
  const { window } = new JSDOM('<script>' + script + '</script>' + saved.files[file], { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const doc = window.document, slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
  const display = () => ['B3', 'C3'].map(key => doc.getElementById('reading-' + key)!.textContent)
  expect(display()).toEqual(['B2 21', 'C2 23'])
  slider.value = '20'
  slider.dispatchEvent(new window.Event('input'))
  expect(display()).toEqual(['B2 20', 'C2 22'])
  doc.querySelector<HTMLButtonElement>('.chart-tools button')!.click()
  expect(display()).toEqual(['B2 21', 'C2 23'])
  const reader = window.workbook.sheet(sheet)
  expect(reader.restore()).toEqual({ B3: 21, C3: 23 })
  expect(() => reader.cell(extra === 'B3' ? 'B2' : 'C2')).toThrow('未开放')
}, 30000)

it('repairs a saved trial without script keys on insertion while keeping the original global readings', async () => {
  const h = await sortedScores()
  const legacy = await glxOfficeSession({ [path]: h.bytes(path) }, { ...h.snapshot().bindings, trials: [trial] })
  const { saved, file } = await insertTrial(legacy)
  const readings = await precomputeWorkbook(saved, workbook)
  const global = readings.get(path)![0]
  expect(global.cells).toEqual({ B2: 12, C2: 14, B3: 21, C3: 23 })
  expect(global.series?.input).toBe('B3')
  expect(global.series?.columns.C3[0]).toBe(22)
  expect(readings.pages!.get(file)!.get(path)![0].series).toEqual(global.series)
  expect(saved.bindings.trials).toEqual([{ ...trial, aliases: { B2: 'B3', C2: 'C3' } }])
}, 45000)
