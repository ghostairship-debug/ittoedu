import { UserFacingError } from '../../../shared/errors'
import { cellName, position, rangeContains } from '../../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { xlsxTrialInputs, type XlsxTrialSelection, type XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import type { OfficePackage } from './officePackage'
import { basicNumberDisplay, inspectXlsx, projectXlsxCalculation } from './xlsxContent'
import { calculateXlsxHeadless, type XlsxCalculationIssue } from './xlsxHeadlessCalculation'

function fail(message: string): never {
  throw new UserFacingError('无法生成离线试算', message, '请检查工作簿的输入、公式和选区后重试。')
}

function describe(issue: XlsxCalculationIssue): string {
  return issue.location ? `${issue.location} ${issue.message}` : issue.message
}

/** One workbook projection per worker. Only the input scalar changes between fresh engine runs. */
export async function calculateXlsxTrialSeries(pkg: OfficePackage, selection: XlsxTrialSelection): Promise<XlsxTrialSeries> {
  const area = parseXlsxSelectionRange(selection.range)
  const sheet = inspectXlsx(pkg).sheets.find(item => item.name === selection.sheet)
  if (!sheet || sheet.state) fail('选定的工作表不存在或已隐藏。')
  const option = xlsxTrialInputs(sheet).find(item => item.input === selection.input)
  if (!option) fail(`${selection.input} 不是具有可试算整数范围的输入格。`)
  const hidden = new Set(sheet.hiddenRows)
  const targets = sheet.cells.filter(({ cell, formula }) => {
    if (cell !== option.input && formula === undefined) return false
    const point = position(cell)
    return point && rangeContains(area, point) && !hidden.has(point.row)
      && !sheet.hiddenColumns?.some(col => point.column >= col.min && point.column <= col.max)
  })
  if (!targets.some(cell => cell.formula !== undefined)) fail('选区内没有可见的公式格。')

  const { input, diagnostics } = projectXlsxCalculation(pkg)
  if (diagnostics.length) fail(describe(diagnostics[0]))
  const model = input.sheets.find(item => item.name === sheet.name)!
  const source = model.cells.find(cell => cellName(cell) === option.input)!
  const cells: XlsxTrialSeries['cells'] = targets.map(({ cell }) => ({ cell, values: [] }))
  const initial = new Map<string, string | number | boolean>()
  let changed = false
  // Each engine waits asynchronously for its own result to be applied. Overlap a
  // small batch inside this worker, retaining input order for values and errors.
  function calculate(value: number) {
    const variant = { ...model, cells: model.cells.map(cell => cell === source ? { ...cell, value } : cell) }
    return calculateXlsxHeadless({ ...input, sheets: input.sheets.map(sheet => sheet === model ? variant : sheet) }, { offlineTrial: true })
  }
  const batchSize = 4
  let batch: Awaited<ReturnType<typeof calculate>>[] = []
  for (let value = option.minimum; value <= option.maximum; value++) {
    const offset = (value - option.minimum) % batchSize
    if (!offset) {
      const count = Math.min(batchSize, option.maximum - value + 1)
      batch = await Promise.all(Array.from({ length: count }, (_, i) => calculate(value + i)))
    }
    const result = batch[offset]
    const point = `${option.input} = ${value}`
    if (result.issues.length) fail(`${point} 时重算失败，${describe(result.issues[0])}`)
    const computed = new Map(result.cells.filter(cell => cell.sheetId === model.id).map(cell => [cellName(cell), cell]))
    for (const [index, { cell, formula, numberFormat }] of targets.entries()) {
      let raw: number | string | boolean = value
      if (formula !== undefined) {
        const answer = computed.get(cell)
        if (!answer || answer.error) fail(`${point} 时，${cell} 的公式${answer ? '返回 ' + answer.value : '未返回结果'}。`)
        raw = answer.value
        if (value === option.minimum) initial.set(cell, raw)
        else if (raw !== initial.get(cell)) changed = true
      }
      const display = typeof raw === 'number' && numberFormat
        ? basicNumberDisplay(raw, numberFormat, input.date1904, formula !== undefined) : undefined
      cells[index].values.push(display ?? String(raw))
    }
  }
  if (!changed) fail(`在给定整数范围内，选区中没有随 ${option.input} 变化的可见公式结果。`)
  return { ...option, cells }
}
