import { UserFacingError } from '../../../shared/errors'
import { cellName, position, XLSX_ROW_LIMIT } from '../../../shared/workbench/xlsxCoordinates'
import { rewriteXlsxReferences, spellA1 } from '../../../shared/workbench/xlsxReferenceSyntax'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { xlsxTrialDecision } from '../../../shared/workbench/xlsxTrialDecision'
import { xlsxTrialInputs, xlsxTrialOutputs, type XlsxTrialSelection, type XlsxTrialSeries } from '../../../shared/workbench/xlsxTrialSeries'
import type { OfficePackage } from './officePackage'
import { basicNumberDisplay, inspectXlsx, projectXlsxCalculation } from './xlsxContent'
import { calculateXlsxHeadless } from './xlsxHeadlessCalculation'
import type { XlsxCalculationCell, XlsxCalculationInput, XlsxCalculationIssue } from '../../../core/office/xlsxCalculation'

function fail(message: string): never {
  throw new UserFacingError('无法生成离线试算', message, '请检查工作簿的输入、公式和选区后重试。')
}

function describe(issue: XlsxCalculationIssue): string {
  return issue.location ? `${issue.location} ${issue.message}` : issue.message
}

/** Evaluate small, independent local scenarios together in one calculation. Each
 * scenario gets its own rows, including absolute references within that block.
 * Anything sensitive to the workbook layout uses the ordinary single runs. */
async function localScenarios(input: XlsxCalculationInput, source: XlsxCalculationCell, minimum: number, maximum: number) {
  const [model] = input.sheets, count = maximum - minimum + 1
  if (input.sheets.length !== 1 || input.names.length || count * model.cells.length > 20000) return
  const height = Math.max(...model.cells.map(cell => cell.row))
  if (height * count > XLSX_ROW_LIMIT) return
  for (const { formula } of model.cells) {
    if (!formula) continue
    const code = formula.replace(/"(?:[^"]|"")*"/g, '').replace(/\b(?:IF|SUM)(?=\s*\()/gi, '')
    if (/[^0-9\s.,<>=()+*/%-]/.test(code.replace(/\$?[A-Z]{1,3}\$?\d+/gi, '').replaceAll(':', ''))) return
  }
  const cells: XlsxCalculationCell[] = []
  for (let i = 0; i < count; i++) {
    const offset = height * i
    for (const original of model.cells) {
      const copy = { ...original, row: original.row + offset }
      if (original === source) copy.value = minimum + i
      if (copy.formula) {
        let local = true
        copy.formula = rewriteXlsxReferences(copy.formula, 'copy', ({ first, last, separator }) => {
          for (const ref of last ? [first, last] : [first]) {
            if (!ref.column || !ref.row || ref.row > height) local = false
            else ref.row += offset
          }
          return last ? spellA1(first) + separator + spellA1(last) : spellA1(first)
        })
        if (!local) return
      }
      cells.push(copy)
    }
  }
  const combined = await calculateXlsxHeadless({ ...input, sheets: [{ ...model, cells }] }, { offlineTrial: true })
  if (combined.issues.length) return // Locate the exact failing input with the normal path.
  const results = Array.from({ length: count }, () => ({ cells: [] as typeof combined.cells, issues: combined.issues }))
  for (const cell of combined.cells) {
    const index = Math.floor((cell.row - 1) / height)
    results[index].cells.push({ ...cell, row: cell.row - index * height })
  }
  return results
}

export async function calculateXlsxTrialSeries(pkg: OfficePackage, selection: XlsxTrialSelection): Promise<XlsxTrialSeries> {
  const area = parseXlsxSelectionRange(selection.range)
  const sheet = inspectXlsx(pkg).sheets.find(item => item.name === selection.sheet)
  if (!sheet || sheet.state) fail('选定的工作表不存在或已隐藏。')
  const option = xlsxTrialInputs(sheet).find(item => item.input === selection.input)
  if (!option) fail(`${selection.input} 不是具有可试算整数范围的输入格。`)
  const targets = xlsxTrialOutputs(sheet, option.input, selection.range)
  if (!targets.some(cell => cell.formula !== undefined)) fail('选区内没有可见的公式格。')
  const decision = xlsxTrialDecision(sheet, area, option)
  const achieved: boolean[] = []
  const readings = new Set<number>()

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
  const together = decision && await localScenarios(input, source, option.minimum, option.maximum)
  const batchSize = together?.length ?? 4
  let batch: Awaited<ReturnType<typeof calculate>>[] = together ?? []
  for (let value = option.minimum; value <= option.maximum; value++) {
    const offset = (value - option.minimum) % batchSize
    if (!offset && !together) {
      const count = Math.min(batchSize, option.maximum - value + 1)
      batch = await Promise.all(Array.from({ length: count }, (_, i) => calculate(value + i)))
    }
    const result = batch[offset]
    const point = `${option.input} = ${value}`
    const computed = new Map(result.cells.filter(cell => cell.sheetId === model.id).map(cell => [cellName(cell), cell]))
    if (decision) {
      const { facts, pass, fail } = decision
      const verdict = computed.get(facts.cell)?.value, reading = computed.get(facts.reading)?.value
      if (typeof reading === 'number' && (verdict === pass || verdict === fail)
        && (verdict === pass) === (facts.strict ? reading > facts.threshold.value : reading >= facts.threshold.value)) {
        achieved.push(verdict === pass)
        readings.add(reading)
      }
    }
    for (const [index, { cell, formula, numberFormat }] of targets.entries()) {
      let raw: number | string | boolean = value
      if (formula !== undefined) {
        const answer = computed.get(cell)
        if (!answer && result.issues.length) {
          const coordinate = position(cell)!
          const location = `${sheet.name}!R${coordinate.row}C${coordinate.column}`
          const issue = result.issues.length === 1 ? result.issues[0] : result.issues.find(item => item.location === location)
          fail(`${point} 时 ${cell} 重算失败，${issue ? describe(issue) : '请检查该格及其依赖的公式。'}`)
        }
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
  if (decision && readings.size > 1 && achieved.length === option.maximum - option.minimum + 1)
    return { ...option, cells, decision: { ...decision.facts, achieved } }
  return { ...option, cells }
}
