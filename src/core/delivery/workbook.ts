import type { XlsxCalculationInput, XlsxScalar, XlsxCalculator } from '../office/xlsxCalculation'
import { cellName } from '../../shared/workbench/xlsxCoordinates'
import type { ProjectData } from '../v2/guolingProject'

/** The host projects the current .xlsx with projectXlsxCalculation(new OfficePackage(bytes)).
 * Neither OfficePackage nor the calculation engine is a dependency of the reader. */
export interface WorkbookAdapter {
  project(bytes: Uint8Array): { input: XlsxCalculationInput; diagnostics: { message: string }[] }
  calculate: XlsxCalculator
}

type Bindings = ProjectData['bindings']
type Trial = NonNullable<Bindings['trials']>[number]
type Selection = {
  path: string; sheet: string; name: string; occurrence: number; priority: number
  publicCells: NonNullable<Bindings['publicCells']>; trial?: Trial
}

// Regrouping by file must not promote a lower-priority sheet just because
// its book also has an unrelated publication. Ties retain workbook order.
function byPriority(a: { priority?: number }, b: { priority?: number }) {
  return (b.priority ?? 0) - (a.priority ?? 0)
}

// Keep sheet lookup order identical in the author's source picker and the
// reader. Scripts address duplicate sheet names by occurrence. A generated
// chart identifies its publication even when another book changes that order.
export function publicReadings({ bindings }: Pick<ProjectData, 'bindings'>, page?: string): Selection[] {
  const selections = selectionsFor(bindings, pages => !pages || !!page && pages.includes(page), 'reader', page)
  const occurrences = new Map<string, number>()
  for (const view of selections) {
    // Reverse lookup and the reader both prefer the ordinary publication.
    // A chart resolves its own keys by figureId, regardless of insertion order.
    view.publicCells.sort((a, b) => Number(!!a.figureId) - Number(!!b.figureId))
    view.occurrence = occurrences.get(view.name) ?? 0
    occurrences.set(view.name, view.occurrence + 1)
  }
  return selections
}

// Both charts and trials select physical cells. Existing scripts keep the
// names of their records when a sort moves them to other addresses.
export function readingAliases(publicCells: NonNullable<Bindings['publicCells']>, cells: string[],
  series?: { aliases?: Record<string, string> }): Record<string, string> {
  const published = new Map<string, string>()
  for (const row of publicCells) {
    for (const cell of row.cells) published.set(cell, row.aliases?.[cell] ?? cell)
  }
  for (const [cell, key] of Object.entries(series?.aliases ?? {})) published.set(cell, key)
  const occupied = new Map([...published].map(([cell, key]) => [key, cell]))
  const aliases: Record<string, string> = {}
  for (const cell of cells) {
    let key = published.get(cell)
    if (!key) {
      // A newly selected B2 may already name the record now at B3. Follow
      // that chain to its unused key without changing any existing reader.
      key = cell
      while (occupied.has(key)) key = occupied.get(key)!
    }
    if (key !== cell) aliases[cell] = key
  }
  return aliases
}

// Copied pages retain their source order. A later grant on another page
// must come after that page's own readings, even a trial with no public cells.
export function readingOrder(order: Trial['transferOrder'], page?: string) {
  if (order === undefined) return 0
  return page && typeof order === 'object' ? order[page] ?? -1 : -1
}

// After a cross-sheet cut, one worksheet can supply several reader names,
// and a single reader name can get values from several physical worksheets.
function selectionsFor(bindings: Bindings, include: (pages?: string[]) => boolean, groupBy: 'physical' | 'reader', page?: string): Selection[] {
  const books = new Map<string, Map<string, Selection>>()
  const trials = new Map<Selection, Trial[]>()
  const rows = [...bindings.publicCells ?? [], ...bindings.trials ?? []].filter(row => include(row.pages))
  if (rows.some(row => row.transferOrder))
    rows.sort((a, b) => readingOrder(b.transferOrder, page) - readingOrder(a.transferOrder, page))
  for (const row of rows) {
    const { path, sheet } = row
    const book = books.get(path) ?? new Map<string, Selection>()
    books.set(path, book)
    const priority = readingOrder(row.transferOrder, page)
    const name = groupBy === 'reader' && !('cells' in row) ? trialReaderName(bindings, row) : row.sheetAlias ?? sheet
    const key = groupBy === 'reader' ? name : sheet
    const view: Selection = book.get(key) ?? {
      path, sheet, name, occurrence: 0, priority, publicCells: [],
    }
    // A locally added trial or range must not promote a transferred sheet
    // ahead of a namesake already used on this page.
    if (view.priority === 0 && priority !== 0) {
      view.priority = priority
      view.name = name
    }
    book.set(key, view)
    if ('cells' in row) view.publicCells.push(row)
    else if (groupBy === 'physical') view.trial = row
    else trials.set(view, [...trials.get(view) ?? [], row])
  }
  const views = [...books.values()].flatMap(book => [...book.values()])
  if (groupBy === 'physical') return views
  // Older occurrences, including other books of the same name, must stay
  // ahead of any extra readers needed after reusing a vacated cell.
  views.sort(byPriority)
  const extra = views.flatMap(view => separateReaders(view, trials.get(view) ?? []))
  return [...views, ...extra]
}

/** Keep disjoint script keys together after a cut. Reusing a key for a
 * different cell or granting a second trial requires another reader. */
function separateReaders(view: Selection, trials: Trial[]) {
  if (trials.length <= 1 && view.publicCells.length <= 1) {
    view.trial = trials[0]
    return []
  }
  const rows = view.publicCells
  const ranges = new Map(trials.map(trial => [trial.sheet, { trial, cells: new Set([trial.input, ...trial.outputs]) }]))
  view.publicCells = []
  const readers = [view]
  const sources = new Map<Selection, Map<string, { sheet: string; cell: string }>>()
  function add(sheet: string) {
    const next: Selection = { ...view, sheet, publicCells: [], trial: undefined }
    readers.push(next)
    return next
  }
  for (const row of rows) {
    if (row.figureId) continue
    const range = ranges.get(row.sheet)
    const trial = range && row.cells.some(cell => range.cells.has(cell)) ? range.trial : undefined
    const owner = readers.find(reader => {
      if (trial && reader.trial && reader.trial !== trial) return false
      const keys = sources.get(reader)
      return !keys || row.cells.every(cell => {
        const previous = keys.get(row.aliases?.[cell] ?? cell)
        return !previous || previous.sheet === row.sheet && previous.cell === cell
      })
    }) ?? add(row.sheet)
    const keys = sources.get(owner) ?? new Map()
    for (const cell of row.cells) keys.set(row.aliases?.[cell] ?? cell, { sheet: row.sheet, cell })
    sources.set(owner, keys)
    owner.publicCells.push(row)
    if (trial) owner.trial = trial
  }
  // An unaccompanied trial on the original sheet owns its ordinary name.
  // A chart always follows the trial on its own physical source.
  trials.sort((a, b) => Number(b.sheet === view.name) - Number(a.sheet === view.name) || a.sheet.localeCompare(b.sheet))
  for (const trial of trials) {
    if (readers.some(reader => reader.trial === trial)) continue
    const owner = readers.find(reader => !reader.trial) ?? add(trial.sheet)
    owner.trial = trial
  }
  for (const row of rows) if (row.figureId) {
    const owner = readers.find(reader => reader.trial?.sheet === row.sheet) ?? view
    owner.publicCells.push(row)
  }
  for (const reader of readers) reader.sheet = reader.trial?.sheet ?? reader.publicCells[0].sheet
  return readers.slice(1)
}

type Series = {
  input: string; minimum: number; maximum: number; initial?: number
  columns: Record<string, XlsxScalar[]>; reported: Record<string, XlsxScalar>
}
type SheetValues = { name: string; cells: Record<string, XlsxScalar> }
type FigureOverrides = { id: string; cells: SheetValues['cells']; addresses: Record<string, string> }
type Readings = SheetValues & {
  occurrence?: number; series?: Series; placement: SheetValues; addresses?: Record<string, string>
  figureIds?: string[]; overrides?: FigureOverrides[]
}
type Books = Map<string, Readings[]>
export type PublicSheets = Books & { pages?: Map<string, Books> }
export const hasScopedReadings = (sheets: PublicSheets) => !!sheets.pages?.size
// Unlike scripts, placed ranges follow the physical coordinates after a
// structural edit. A frozen trial doesn't publish a new view of an original.
export function placedReadings(sheets: PublicSheets, path: string) {
  const views = sheets.get(path)
  return views && [...new Set(views.map(sheet => sheet.placement))]
}
const keyOf = (path: string, sheet: string) => JSON.stringify([path, sheet])

// Calculate each physical worksheet once for all the pages that use it.
// Only scalar results cross the reader boundary, never the workbook or formulas.
async function calculateSheet(view: Selection, input: XlsxCalculationInput, calculate: XlsxCalculator) {
  const { sheet: name, trial } = view
  const sheet = input.sheets.find(row => row.name === name)
  if (!sheet) throw new Error('找不到工作表 ' + name)
  const source = new Map(sheet.cells.map(cell => [cellName(cell), cell]))

  async function read(model: XlsxCalculationInput, addresses: string[]) {
    const needsCalculation = addresses.some(key => source.get(key)?.formula !== undefined)
    const answer = needsCalculation ? await calculate(model, { offlineTrial: true }) : undefined
    const calculated = new Map(answer?.cells.filter(cell => cell.sheetId === sheet!.id).map(cell => [cellName(cell), cell]))
    const values: Record<string, XlsxScalar> = {}
    for (const key of addresses) {
      const current = source.get(key)
      const cell = current?.formula === undefined ? current : calculated.get(key)
      if (cell?.error || current && !cell)
        throw new Error(name + '!' + key + ' 计算失败' + (answer?.issues[0]?.message ? ' · ' + answer.issues[0].message : ''))
      values[key] = cell?.value ?? null
    }
    return values
  }

  const cells = await read(input, view.publicCells.flatMap(row => row.frozen ? [] : row.cells))
  const columns: Series['columns'] = {}
  if (trial && !trial.frozen) {
    const { input: key, minimum, maximum, outputs } = trial
    const parameter = source.get(key)
    if (!parameter || parameter.error || parameter.formula !== undefined || typeof parameter.value !== 'number')
      throw new Error(name + '!' + key + ' 试算输入应为工作表中的数字输入格')
    if (maximum - minimum >= 0xffffffff)
      throw new Error(name + '!' + key + ' 试算范围 ' + minimum + ' 至 ' + maximum + ' 超过离线序列容量，请缩小整数范围。')
    for (const address of outputs) columns[address] = []
    for (let value = minimum; value <= maximum; value++) {
      const variant = { ...sheet, cells: sheet.cells.map(cell => cell === parameter ? { ...cell, value } : cell) }
      const model = { ...input, sheets: input.sheets.map(item => item === sheet ? variant : item) }
      const readings = await read(model, outputs)
      for (const address of outputs) columns[address].push(address === key ? value : readings[address])
    }
  }
  return { cells, columns }
}

function publish(view: Selection, results: Map<string, Awaited<ReturnType<typeof calculateSheet>>>,
  placed: (sheet: string) => SheetValues): Readings {
  const { name, trial } = view
  const cells: Readings['cells'] = {}
  const placement = placed(trial?.sheet ?? view.sheet)
  const declared = new Map<string, { sheet: string; cell: string }>()
  // A chart can change its physical source without changing the keys in its
  // HTML. Ordinary readers retain their keys regardless of insertion order.
  const overrides = new Map<string, FigureOverrides>()
  for (const row of view.publicCells) {
    const native = placed(row.sheet)
    const values = row.frozen ?? results.get(keyOf(view.path, row.sheet))!.cells
    for (const cell of row.cells) {
      const key = row.aliases?.[cell] ?? cell
      if (row.frozen && !Object.hasOwn(row.frozen, cell)) throw new Error(name + '!' + cell + ' 缺少固定读数，请重新选择来源。')
      const value = native.cells[cell] = values[cell]
      const previous = declared.get(key)
      if (previous && (previous.sheet !== row.sheet || previous.cell !== cell)) {
        if (!row.figureId) throw new Error('重复的公开单元格别名 ' + key)
        const own: FigureOverrides = overrides.get(row.figureId) ?? { id: row.figureId, cells: {}, addresses: {} }
        own.cells[key] = value
        own.addresses[key] = cell
        overrides.set(row.figureId, own)
      } else {
        declared.set(key, { sheet: row.sheet, cell })
        cells[key] = value
      }
    }
  }
  // Script keys follow records through a sort. Show current addresses only
  // for the moved cells already published to this reader.
  const addresses = view.publicCells.some(row => row.aliases)
    ? Object.fromEntries([...declared].flatMap(([key, { cell }]) => key !== cell ? [[key, cell]] : [])) : undefined
  const figureIds = view.publicCells.flatMap(row => row.figureId ? [row.figureId] : [])
  const readings: Readings = { name, cells, placement, addresses, occurrence: view.occurrence, ...(figureIds.length && { figureIds }) }
  if (overrides.size) readings.overrides = [...overrides.values()]
  if (!trial) return readings
  const result = results.get(keyOf(view.path, trial.sheet))
  const { minimum, maximum, initial, frozen } = trial
  const alias = (cell: string) => trial.aliases?.[cell] ?? cell
  const input = alias(trial.input)
  const columns: Series['columns'] = {}
  for (const cell of trial.outputs) {
    const key = alias(cell)
    if (Object.hasOwn(columns, key)) throw new Error('重复的试算输出别名 ' + key)
    const values = frozen ? frozen.columns[key] : result!.columns[cell]
    if (values?.length !== maximum - minimum + 1) throw new Error(name + '!' + key + ' 试算序列与范围不符，请重新连接原表。')
    columns[key] = values
  }
  // A chart and an ordinary script can use the same key for different cells.
  // Restore from the trial's physical range, limited to this page's published
  // readings or the values explicitly retained at detachment.
  const reported: Series['reported'] = {}
  for (const cell of [trial.input, ...trial.outputs]) {
    const key = alias(cell)
    if (frozen && Object.hasOwn(frozen.cells, key)) {
      reported[key] = frozen.cells[key]
      if (!Object.hasOwn(cells, key)) cells[key] = frozen.cells[key]
    } else if (Object.hasOwn(placement.cells, cell)) reported[key] = placement.cells[cell]
  }
  return { ...readings, series: { input, minimum, maximum, initial, columns, reported } }
}

export async function precomputeWorkbook(project: ProjectData, adapter?: WorkbookAdapter, page?: string): Promise<PublicSheets> {
  const { publicCells = [], trials = [] } = project.bindings
  const pages = new Set([...publicCells, ...trials].flatMap(row => row.pages ?? Object.keys(row.transferOrder ?? {}))
    .filter(path => !page || path === page))
  const requested = selectionsFor(project.bindings, scope => !scope || scope.some(path => pages.has(path)), 'physical')
  const results = new Map<string, Awaited<ReturnType<typeof calculateSheet>>>()
  let book: { path: string; input: XlsxCalculationInput } | undefined
  for (const view of requested) {
    if (view.publicCells.every(row => row.frozen) && (!view.trial || view.trial.frozen)) continue
    const { path, sheet } = view
    const bytes = project.files[path]
    if (!adapter || !(bytes instanceof Uint8Array)) throw new Error('缺少工作簿或计算接口 ' + path)
    if (book?.path !== path) {
      const { input, diagnostics } = adapter.project(bytes)
      if (diagnostics.length) throw new Error(diagnostics[0].message)
      book = { path, input }
    }
    results.set(keyOf(path, sheet), await calculateSheet(view, book.input, adapter.calculate))
  }
  function selection(page?: string): Books {
    const books: Books = new Map()
    // Only share a physical placement among grants visible to this page.
    const placements = new Map<string, SheetValues>()
    for (const view of publicReadings(project, page)) {
      const group = books.get(view.path) ?? []
      const parts = new Set<SheetValues>()
      const reading = publish(view, results, name => {
        const key = keyOf(view.path, name)
        const placement = placements.get(key) ?? { name, cells: {} }
        placements.set(key, placement)
        parts.add(placement)
        return placement
      })
      for (const placement of parts) group.push({ ...reading, placement })
      books.set(view.path, group)
    }
    return books
  }
  const output: PublicSheets = selection()
  if (pages.size) output.pages = new Map([...pages].map(page => [page, selection(page)]))
  return output
}

/** Only use script keys and reported values available on every page of this trial. */
export function trialReadings(bindings: Bindings, trial: Trial) {
  return (bindings.publicCells ?? []).filter(row => row.path === trial.path && row.sheet === trial.sheet
    && (!row.pages || trial.pages?.length && trial.pages.every(page => row.pages!.includes(page))))
}

/** A trial added after a cut can carry the original cell keys without the
 * sheet alias. Only the selected cells shared by all its pages can name it. */
export function trialReaderName(bindings: Bindings, trial: Trial) {
  if (trial.sheetAlias) return trial.sheetAlias
  const selected = new Set([trial.input, ...trial.outputs])
  const names = new Set<string>()
  for (const row of trialReadings(bindings, trial)) {
    if (row.cells.some(cell => selected.has(cell) &&
      (!trial.aliases?.[cell] || trial.aliases[cell] === (row.aliases?.[cell] ?? cell))))
      names.add(row.sheetAlias ?? row.sheet)
  }
  return names.size === 1 ? names.values().next().value! : trial.sheet
}

/** Detach only the requested trial. A page-specific reading can't become a
 * global reading just because the same worksheet offers a global trial. */
export async function freezeTrial(project: ProjectData, path: string, id: string, adapter: WorkbookAdapter) {
  const trial = project.bindings.trials?.find(row => row.id === id && row.path === path)
  if (!trial) throw new Error('找不到要保留的工作表试算。')
  if (trial.frozen) return trial.frozen
  const selected = new Set([trial.input, ...trial.outputs])
  const publicCells = trialReadings(project.bindings, trial)
    .map(row => ({ ...row, pages: undefined, sheetAlias: trial.sheetAlias, cells: row.cells.filter(cell => selected.has(cell)) }))
  const bindings = { links: [], publicCells, trials: [{ ...trial, pages: undefined }] }
  const data = await precomputeWorkbook({ ...project, bindings }, adapter)
  const [{ series }] = data.get(path)!
  return { cells: series!.reported, columns: series!.columns }
}

/** The reader only receives authorized scalars and the selected series.
 * Trying a value never mutates the actual readings returned by cell(). */
export function workbookScript(sheets: PublicSheets, page?: string) {
  const books = page ? sheets.pages?.get(page) ?? sheets : sheets
  // Physical placements of the same reader share its script lookup slot.
  const data = [...books.values()].flatMap(rows => [...new Map(rows.map(row => [row.cells, row])).values()])
    .sort((a, b) => (a.occurrence ?? 0) - (b.occurrence ?? 0))
    .map(({ name, cells, series, addresses, figureIds, overrides }) => ({ name, cells, series, addresses, figureIds, overrides }))
  if (!data.length) return ''
  const trial = data.some(sheet => sheet.series) ? `
    if (sheet.series) {
      const {input, minimum, maximum, initial, columns, reported} = sheet.series
      const original = reported[input]
      Object.assign(reader, {input, minimum, maximum, original, initial: initial ??
        (Number.isInteger(original) && original >= minimum && original <= maximum ? original : minimum),
        restore() { return { ...reported } },
        trial(values) {
          const value = values[input]
          if (!Number.isInteger(value) || value < minimum || value > maximum ||
              !Object.hasOwn(values, input) || Object.keys(values).length !== 1) throw new RangeError(input)
          return Object.fromEntries(Object.entries(columns).map(([cell, results]) => [cell,results[value-minimum]]))
        }
      })
    }` : ''
  return `window.workbook = ((sheets) => ({sheet(name, occurrence = 0, figureId) {
    const source = figureId ? sheets.find(item => item.figureIds?.includes(figureId))
      : Number.isSafeInteger(occurrence) && sheets.filter(item => item.name === name)[occurrence]
    if (!source) throw new Error('未开放工作表 ' + name)
    const own = figureId && source.overrides?.find(view => view.id === figureId)
    const sheet = own ? { ...source, cells: { ...source.cells, ...own.cells }, addresses: { ...source.addresses, ...own.addresses } } : source
    const reader = {cell(address) {
      const key = address.toUpperCase().replaceAll('$','')
      if (!Object.hasOwn(sheet.cells,key)) throw new Error('未开放单元格 ' + key)
      return sheet.cells[key]
    }}
    if (sheet.addresses) reader.addresses = Object.freeze(sheet.addresses)
    ${trial}
    return reader
  }}))(${JSON.stringify(data)});`
}
