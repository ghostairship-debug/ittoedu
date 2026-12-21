import type {
  XlsxCalculationInput, XlsxScalar, calculateXlsxHeadless,
} from '../../main/workbench/office/xlsxHeadlessCalculation'
import { cellName } from '../../shared/workbench/xlsxCoordinates'
import type { ProjectData } from '../v2/guolingProject'

/** The host projects the current .xlsx with projectXlsxCalculation(new OfficePackage(bytes)).
 * Neither OfficePackage nor the calculation engine is a dependency of the reader. */
export interface WorkbookAdapter {
  project(bytes: Uint8Array): { input: XlsxCalculationInput; diagnostics: { message: string }[] }
  calculate: typeof calculateXlsxHeadless
}

type Series = {
  input: string; minimum: number; maximum: number
  columns: Record<string, XlsxScalar[]>
}
type Readings = { name: string; cells: Record<string, XlsxScalar>; series?: Series }
export type PublicSheets = Map<string, Readings[]>

// Only select scalar results. In particular, never serialize a projected sheet,
// formula, an adapter's diagnostics, or stale cached values from the file.
export async function precomputeWorkbook(project: ProjectData, adapter?: WorkbookAdapter): Promise<PublicSheets> {
  const { publicCells = [], trials = [] } = project.bindings
  const result: PublicSheets = new Map()
  for (const path of new Set([...publicCells, ...trials].map(row => row.path))) {
    const bytes = project.files[path]
    if (!adapter || !(bytes instanceof Uint8Array)) throw new Error('缺少工作簿或计算接口 ' + path)
    const { input, diagnostics } = adapter.project(bytes)
    if (diagnostics.length) throw new Error(diagnostics[0].message)
    const published: Readings[] = []
    result.set(path, published)
    const sheets = [...publicCells, ...trials].filter(row => row.path === path).map(row => row.sheet)
    for (const name of new Set(sheets)) {
      const sheet = input.sheets.find(row => row.name === name)
      if (!sheet) throw new Error('找不到工作表 ' + name)
      const source = new Map(sheet.cells.map(cell => [cellName(cell), cell]))
      const visible = publicCells.filter(row => row.path === path && row.sheet === name)
      const parameters = trials.filter(row => row.path === path && row.sheet === name)
      const readings: Readings = { name: (visible[0] ?? parameters[0]).sheetAlias ?? name, cells: {} }
      published.push(readings)

      async function read(model: XlsxCalculationInput, addresses: string[]) {
        const values = new Map<string, XlsxScalar>()
        const needsCalculation = addresses.some(key => source.get(key)?.formula !== undefined)
        const answer = needsCalculation ? await adapter!.calculate(model, { offlineTrial: true }) : undefined
        const calculated = new Map(answer?.cells.filter(cell => cell.sheetId === sheet!.id).map(cell => [cellName(cell), cell]))
        for (const key of addresses) {
          const current = source.get(key)
          const cell = current?.formula === undefined ? current : calculated.get(key)
          if (cell?.error || current && !cell) throw new Error(name + '!' + key + ' 计算失败')
          values.set(key, cell?.value ?? null)
        }
        return Object.fromEntries(values)
      }

      const results = await read(input, visible.flatMap(row => row.cells))
      const declared = new Map<string, string>()
      for (const view of visible) for (const cell of view.cells) {
        const key = view.aliases?.[cell] ?? cell
        if (declared.has(key) && declared.get(key) !== cell) throw new Error('重复的公开单元格别名 ' + key)
        declared.set(key, cell)
        readings.cells[key] = results[cell]
      }
      for (const trial of parameters) {
        if (readings.series) throw new Error('同一工作表仅支持一个有限整数试算参数')
        const { input: key, minimum, maximum, outputs } = trial
        const parameter = source.get(key)
        if (!parameter || parameter.error || parameter.formula !== undefined || typeof parameter.value !== 'number') {
          throw new Error('试算输入应为工作表中的数字输入格 ' + key)
        }
        const alias = (cell: string) => trial.aliases?.[cell] ?? cell
        const columns: Series['columns'] = Object.fromEntries(outputs.map(cell => [alias(cell), []]))
        if (Object.keys(columns).length !== outputs.length) throw new Error('重复的试算输出别名')
        readings.series = { input: alias(key), minimum, maximum, columns }
        for (let value = minimum; value <= maximum; value++) {
          const variant = { ...sheet, cells: sheet.cells.map(cell => cell === parameter ? { ...cell, value } : cell) }
          const model = { ...input, sheets: input.sheets.map(item => item === sheet ? variant : item) }
          const cells = await read(model, outputs)
          for (const address of outputs) columns[alias(address)].push(address === key ? value : cells[address])
        }
      }
    }
  }
  return result
}

/** The same sheet/cell/trial API as workbookRuntime, without its authoring
 * dependencies or a trial implementation on read-only worksheets. */
export function workbookScript(sheets: PublicSheets) {
  const data = [...sheets.values()].flat()
  if (!data.length) return ''
  const trial = data.some(sheet => sheet.series) ? `
    if (sheet.series) {
      const {input, minimum, maximum, columns} = sheet.series
      Object.assign(reader, {input, minimum, maximum, original: sheet.cells[input], trial(values) {
        const value = values[input]
        if (!Number.isInteger(value) || value < minimum || value > maximum ||
            !Object.hasOwn(values, input) || Object.keys(values).length !== 1) throw new RangeError(input)
        return Object.fromEntries(Object.entries(columns).map(([cell, results]) => [cell,results[value-minimum]]))
      }})
    }` : ''
  // Preserve the first declared workbook for existing one-argument readers.
  // Independent copies can be addressed without disclosing author paths.
  return `window.workbook = ((sheets) => ({sheet(name, occurrence = 0) {
    const sheet = Number.isSafeInteger(occurrence) && sheets.filter(item => item.name === name)[occurrence]
    if (!sheet) throw new Error('未开放工作表 ' + name)
    const reader = {cell(address) {
      const key = address.toUpperCase().replaceAll('$','')
      if (!Object.hasOwn(sheet.cells,key)) throw new Error('未开放单元格 ' + key)
      return sheet.cells[key]
    }}
    ${trial}
    return reader
  }}))(${JSON.stringify(data)});`
}
