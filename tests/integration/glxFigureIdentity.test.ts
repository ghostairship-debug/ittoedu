// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { transferGlx } from '../../src/main/workbench/glx/GlxTransfer'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import { chartSettings, figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const path = 'scores.xlsx', sheet = 'Scores'
type Session = Awaited<ReturnType<typeof glxOfficeSession>>
const scope = (h: Session) => ({ documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision })
const run = (h: Session, args: object) => operateGlx(h.host, undefined!, { ...scope(h), ...args })

async function scores(ordinary = false) {
  const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['Student', 'Score'], ['Tom', 20], ['May', 30]] }] })
  return glxOfficeSession({ [path]: bytes }, { links: [], publicCells: ordinary ? [{ path, sheet, cells: ['B2'] }] : [] })
}

async function place(h: Session, grid: string[][]) {
  const placed = figurePlacement(h.snapshot(), 'start', undefined, path, sheet, figureDefaults(grid, false))
  await run(h, { type: 'sources', changes: placed.sources, operations: placed.operations })
  return placed.sources[0].path
}

async function rebind(h: Session, file: string, book: string) {
  const bindings = h.snapshot().bindings
  const row = bindings.publicCells!.find(item => item.pages?.includes(file))!
  // The binding dialog keeps the program's B2 key when changing its source to B3 for all pages.
  Object.assign(row, { path: book, cells: ['B3'], aliases: { B3: 'B2' } })
  delete row.pages
  await run(h, { type: 'bindings', bindings })
}

async function inspect(project: ProjectData, file: string) {
  const figure = chartSettings(project.files[file] as string)!.value
  const js = workbookScript(await precomputeWorkbook(project, workbook, file), file)
  const reader = Function('window', js + 'return window.workbook')({}).sheet(figure.sheet, figure.occurrence, figure.figureId)
  return figure.grid.flat().map(key => {
    const nodes = [{ name: 'rect', index: 0, id: '', className: '' }]
    const source = bindingAtPoint(project, file, { type: 'glx.edit.hit', request: 1, path: nodes, box: nodes,
      display: 'block', translate: 'none', inverse: [1, 0, 0, 1], rect: { x: 0, y: 0, width: 1, height: 1 },
      readingIds: ['reading-' + key] })
    return [reader.cell(key), source?.sourcePath, source?.range]
  })
}

it('keeps both scores and reverse lookups distinct after another chart publishes its rebound key to all pages', async () => {
  const h = await scores(true)
  await rebind(h, await place(h, [['B2']]), path)
  const file = await place(h, [['B2'], ['B3']])
  expect(await inspect(await h.save(), file)).toEqual([[20, path, 'B2'], [30, path, 'B3']])
})

it('does not reuse a rebound chart key for both the input and the output of a new trial', async () => {
  const h = await scores(true)
  await rebind(h, await place(h, [['B2']]), path)
  const trial = { id: 'trial', path, sheet, input: 'B2', outputs: ['B3'], minimum: 20, maximum: 21 }
  await run(h, { type: 'bindings', bindings: { ...h.snapshot().bindings, trials: [trial] } })
  const js = workbookScript(await precomputeWorkbook(await h.save(), workbook))
  const reader = Function('window', js + 'return window.workbook')({}).sheet(sheet)
  expect(reader.original).toBe(20)
  expect(reader.restore()).toEqual({ B2: 20, B3: 30 })
  expect(reader.trial({ B2: 21 })).toEqual({ B3: 30 })
})

it('keeps the first copy on its own score after the second copy shares the same workbook and program', async () => {
  const source = await scores()
  await place(source, [['B2']])
  const h = await glxOfficeSession({ 'index.html': '<p>Class</p>' })
  for (let i = 0; i < 2; i++) await transferGlx(source.owner, h.owner, scope(h), {
    source: { ...scope(source), pageId: 'start', blockIds: [] }, pageId: 'start', pages: ['start'], includeBooks: true,
  })
  const [first, second] = h.snapshot().bindings.publicCells!
  const a = first.pages![0], b = second.pages![0]
  await rebind(h, b, first.path)
  const saved = await h.save()
  expect(await inspect(saved, a)).toEqual([[20, first.path, 'B2']])
  expect(await inspect(saved, b)).toEqual([[30, first.path, 'B3']])
})
