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
  path: string; sheet: string; name: string; occurrence: number
  publicCells: NonNullable<Bindings['publicCells']>; trial?: Trial
}

// Keep sheet lookup order identical in the author's source picker and the
// reader. Scripts address duplicate sheet names by occurrence. A generated
// chart identifies its publication even when another book changes that order.
export function publicReadings({ bindings }: Pick<ProjectData, 'bindings'>, page?: string): Selection[] {
  return selectionsFor(bindings, pages => !pages || !!page && pages.includes(page), page)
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

function selectionsFor(bindings: Bindings, include: (pages?: string[]) => boolean, page?: string): Selection[] {
  const books = new Map<string, Map<string, Selection>>()
  const rows = [...bindings.publicCells ?? [], ...bindings.trials ?? []].filter(row => include(row.pages))
  if (rows.some(row => row.transferOrder))
    rows.sort((a, b) => readingOrder(b.transferOrder, page) - readingOrder(a.transferOrder, page))
  for (const row of rows) {
    const { path, sheet } = row
    const book = books.get(path) ?? new Map<string, Selection>()
    books.set(path, book)
    const view: Selection = book.get(sheet) ?? { path, sheet, name: row.sheetAlias ?? sheet, occurrence: 0, publicCells: [] }
    book.set(sheet, view)
    if ('cells' in row) view.publicCells.push(row)
    else view.trial = row
  }
  const occurrences = new Map<string, number>()
  const selections = [...books.values()].flatMap(book => [...book.values()])
  for (const view of selections) {
    view.occurrence = occurrences.get(view.name) ?? 0
    occurrences.set(view.name, view.occurrence + 1)
  }
  return selections
}

type Series = {
  input: string; minimum: number; maximum: number; initial?: number
  columns: Record<string, XlsxScalar[]>
}
type SheetValues = { name: string; cells: Record<string, XlsxScalar> }
type Readings = SheetValues & { series?: Series; placement: SheetValues; addresses?: Record<string, string>; figureIds?: string[] }
type Books = Map<string, Readings[]>
export type PublicSheets = Books & { pages?: Map<string, Books> }
export const hasScopedReadings = (sheets: PublicSheets) => !!sheets.pages?.size
// Unlike scripts, placed ranges follow the physical coordinates after a
// structural edit. A frozen trial doesn't publish a new view of an original.
export const placedReadings = (sheets: PublicSheets, path: string) => sheets.get(path)?.map(sheet => sheet.placement)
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

function publish(view: Selection, result?: Awaited<ReturnType<typeof calculateSheet>>): Readings {
  const { name, trial } = view
  const cells: Readings['cells'] = {}
  const placement: SheetValues = { name: view.sheet, cells: {} }
  const declared = new Map<string, string>()
  for (const row of view.publicCells) for (const cell of row.cells) {
    const key = row.aliases?.[cell] ?? cell
    if (declared.has(key) && declared.get(key) !== cell) throw new Error('重复的公开单元格别名 ' + key)
    declared.set(key, cell)
    if (row.frozen) {
      if (!Object.hasOwn(row.frozen, cell)) throw new Error(name + '!' + cell + ' 缺少固定读数，请重新选择来源。')
      // A global cell that was already shown on the canvas must still be
      // present there after detaching. Page-scoped rows stay page-scoped.
      cells[key] = placement.cells[cell] = row.frozen[cell]
    } else cells[key] = placement.cells[cell] = result!.cells[cell]
  }
  // Script keys follow records through a sort. Show current addresses only
  // for the moved cells already published to this reader.
  const addresses = view.publicCells.some(row => row.aliases)
    ? Object.fromEntries([...declared].filter(([key, cell]) => key !== cell)) : undefined
  const figureIds = view.publicCells.flatMap(row => row.figureId ? [row.figureId] : [])
  const readings = { name, cells, placement, addresses, ...(figureIds.length && { figureIds }) }
  if (!trial) return readings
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
  // A frozen trial retains only the readings that were explicitly open at
  // detachment. A separate live publication still owns its current value.
  if (frozen) for (const key of [input, ...Object.keys(columns)]) {
    if (!Object.hasOwn(cells, key) && Object.hasOwn(frozen.cells, key)) cells[key] = frozen.cells[key]
  }
  return { ...readings, series: { input, minimum, maximum, initial, columns } }
}

export async function precomputeWorkbook(project: ProjectData, adapter?: WorkbookAdapter, page?: string): Promise<PublicSheets> {
  const { publicCells = [], trials = [] } = project.bindings
  const pages = new Set([...publicCells, ...trials].flatMap(row => row.pages ?? Object.keys(row.transferOrder ?? {}))
    .filter(path => !page || path === page))
  const requested = selectionsFor(project.bindings, scope => !scope || scope.some(path => pages.has(path)))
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
    for (const view of publicReadings(project, page)) {
      const group = books.get(view.path) ?? []
      group.push(publish(view, results.get(keyOf(view.path, view.sheet))))
      books.set(view.path, group)
    }
    return books
  }
  const output: PublicSheets = selection()
  if (pages.size) output.pages = new Map([...pages].map(page => [page, selection(page)]))
  return output
}

/** Detach only the requested trial. A page-specific reading can't become a
 * global reading just because the same worksheet offers a global trial. */
export async function freezeTrial(project: ProjectData, path: string, id: string, adapter: WorkbookAdapter) {
  const trial = project.bindings.trials?.find(row => row.id === id && row.path === path)
  if (!trial) throw new Error('找不到要保留的工作表试算。')
  if (trial.frozen) return trial.frozen
  const selected = new Set([trial.input, ...trial.outputs])
  const publicCells = (project.bindings.publicCells ?? []).filter(row => row.path === path && row.sheet === trial.sheet
    && (!row.pages || trial.pages?.length && trial.pages.every(page => row.pages!.includes(page))))
    .map(row => ({ ...row, pages: undefined, cells: row.cells.filter(cell => selected.has(cell)) }))
  const bindings = { links: [], publicCells, trials: [{ ...trial, pages: undefined }] }
  const data = await precomputeWorkbook({ ...project, bindings }, adapter)
  const [{ cells, series }] = data.get(path)!
  return { cells, columns: series!.columns }
}

/** The reader only receives authorized scalars and the selected series.
 * Trying a value never mutates the actual readings returned by cell(). */
export function workbookScript(sheets: PublicSheets, page?: string) {
  const books = page ? sheets.pages?.get(page) ?? sheets : sheets
  const data = [...books.values()].flat().map(({ name, cells, series, addresses, figureIds }) => ({ name, cells, series, addresses, figureIds }))
  if (!data.length) return ''
  const trial = data.some(sheet => sheet.series) ? `
    if (sheet.series) {
      const {input, minimum, maximum, initial, columns} = sheet.series
      const original = sheet.cells[input]
      Object.assign(reader, {input, minimum, maximum, original, initial: initial ??
        (Number.isInteger(original) && original >= minimum && original <= maximum ? original : minimum),
        restore() {
          return Object.fromEntries([input, ...Object.keys(columns)].filter(key => Object.hasOwn(sheet.cells, key))
            .map(key => [key, sheet.cells[key]]))
        },
        trial(values) {
          const value = values[input]
          if (!Number.isInteger(value) || value < minimum || value > maximum ||
              !Object.hasOwn(values, input) || Object.keys(values).length !== 1) throw new RangeError(input)
          return Object.fromEntries(Object.entries(columns).map(([cell, results]) => [cell,results[value-minimum]]))
        }
      })
    }` : ''
  return `window.workbook = ((sheets) => ({sheet(name, occurrence = 0, figureId) {
    const sheet = figureId ? sheets.find(item => item.figureIds?.includes(figureId))
      : Number.isSafeInteger(occurrence) && sheets.filter(item => item.name === name)[occurrence]
    if (!sheet) throw new Error('未开放工作表 ' + name)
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
