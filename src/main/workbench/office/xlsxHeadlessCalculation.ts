import { randomUUID } from 'node:crypto'
import type {} from '@univerjs/engine-formula/facade'
import type { BaseFunction, BaseValueObject, IFunctionService } from '@univerjs/engine-formula'
import type {} from '@univerjs/sheets/facade'
import type {} from '@univerjs/sheets-formula/facade'

import type { XlsxCalculator, XlsxCalculatedCell, XlsxCalculationIssue, XlsxScalar } from '../../../core/office/xlsxCalculation'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import { parseA1Range, rewriteXlsxReferences } from '../../../shared/workbench/xlsxReferenceSyntax'

const excelErrors = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#SPILL!', '#CALC!', '#GETTING_DATA'])
// This adapter intentionally projects calculation data, not file-system identity,
// full styling or pivot definitions. A registered executor alone cannot supply it.
const requiresUnprojectedContext = new Set(['CELL', 'INFO', 'GETPIVOTDATA'])
const timeOrRandomFunctions = new Set(['NOW', 'TODAY', 'RAND', 'RANDARRAY', 'RANDBETWEEN'])

/** Ignore function-looking text, but keep external and 3-D sheet markers
 * even in quoted qualifiers like '[1]Other sheet'!B3 or 'Jan:Mar'!A1. */
export function formulaCode(formula: string): string {
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, text =>
    text.startsWith('"') ? ' ' : text.includes('[') ? '[]' : text.includes(':') ? "'' : ''" : "''")
}

const sheetKey = (name: string) => (name.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name).toLowerCase()

// The engine cannot read repeated qualifiers on whole axes. Give preflight
// and calculation the same single-qualifier form, only for proven peers.
function normalizeSheetRanges(formula: string, sheets: ReadonlyMap<string, string>, owner?: string) {
  if (!formula.includes(':') || !formula.includes('!')) return formula
  const ranges = /"(?:[^"]|"")*"|(?<![#\]!\p{L}\p{N}_.$])(?:('(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?([A-Za-z0-9$]+)\s*:\s*('(?:[^']|'')*'|[\p{L}\p{N}_.]+)!([A-Za-z0-9$]+)(?![!\p{L}\p{N}_.$(])|'(?:[^']|'')*'/gu
  return formula.replace(ranges, (token, left: string | undefined, from: string, right: string, to: string) => {
    if (!right || !parseA1Range(from + ':' + to)) return token
    // A bare first token might itself be the start sheet of a 3-D range.
    if (!left && sheets.has(from.toLowerCase())) return token
    const sheet = sheetKey(right)
    if (!sheets.has(sheet) || sheet !== (left ? sheetKey(left) : owner?.toLowerCase())) return token
    return (left ?? right) + '!' + from + ':' + to
  })
}

// A cross-sheet Totals!Amount can otherwise bind to the workbook's Amount.
// Resolve local names before registration, keeping each sheet's scope private
// to this calculation. Quoted text, function calls and cell ranges stay intact.
const scopedKey = (sheet: string, name: string) => sheet.toLowerCase() + '\0' + name.toLowerCase()
const nameToken = /"(?:[^"]|"")*"|(?<![#\]!\p{L}\p{N}_.$\\])(?:('(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?(?:\$?[A-Za-z]{1,3}\s*:\s*\$?[A-Za-z]{1,3}(?![\p{L}\p{N}_.$\\!])|([\p{L}_\\][\p{L}\p{N}_.\\]*)(?![\p{L}\p{N}_.$\\!]|\s*\())|'(?:[^']|'')*'/gu

/** Excel requires a future-function name immediately followed by "(". Leave
 * unmatched tokens intact, including spaces that denote range intersection. */
export function mapXlsxFunctionNames(formula: string, rewrite: (name: string) => string | undefined): string {
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[(?:'[^\r\n]|[^\]'])*\]|(?<![\p{L}\p{N}_.!$\\\]])([A-Za-z_][A-Za-z_0-9.]*)\s*(?=\()/gu,
    (match, name: string | undefined) => name ? rewrite(name) ?? match : match)
}
export function xlsxFutureFunctionName(name: string): string | undefined {
  return /^_xlfn\.(?:_xlws\.)?(.+)$/i.exec(name)?.[1]
}
function calculationFormula(formula: string, sheetNames: ReadonlyMap<string, string>, localNames: ReadonlyMap<string, string>, owner?: string): string {
  const ranges = normalizeSheetRanges(formula.replace(/^=/, ''), sheetNames, owner)
  let source = mapXlsxFunctionNames(ranges, xlsxFutureFunctionName)
  if (localNames.size) source = source.replace(nameToken, (token, label: string | undefined, name: string | undefined) => {
    const sheet = label ? sheetKey(label) : owner
    return name && sheet ? localNames.get(scopedKey(sheet, name)) ?? token : token
  })
  if (!source.includes('!')) return source
  // Excel ignores sheet name case, while Univer looks up the exact label.
  // Only adapt qualifiers in this projection, leaving string literals intact.
  return source.replace(/"(?:[^"]|"")*"|('(?:[^']|'')*'|(?<![#\]\p{L}\p{N}_.])[\p{L}\p{N}_.]+)(?=!)/gu,
    (token, sheet: string | undefined) => sheet ? sheetNames.get(sheet.toLowerCase()) ?? token : token)
}

const key = (sheet: string, row: number, column: number) => `${sheet}:${row}:${column}`

// These functions consume or expose names as text. Keep the translation local
// to this workbook's executors, after the formula has evaluated its arguments.
function adaptSheetNames(functions: IFunctionService, names: ReadonlyMap<string, string>,
  localNames: ReadonlyMap<string, string>, sheetById: ReadonlyMap<string, string>,
  originals?: ReadonlyMap<string, string>) {
  const { StringValueObject, ArrayValueObject, BaseReferenceObject, NumberValueObject, ErrorValueObject, ErrorType } =
    require('@univerjs/engine-formula') as typeof import('@univerjs/engine-formula')
  const native = (name: string) => functions.getExecutor(name)!.constructor as typeof BaseFunction
  // A single computed value (e.g. A2&"") can arrive as a 1x1 array.
  // Keep references intact: SHEET(A2) names A2's owner, not A2's contents.
  const scalar = (value: BaseValueObject) => value instanceof ArrayValueObject &&
    value.getRowCount() === 1 && value.getColumnCount() === 1 ? value.getFirstCell() : value
  class Indirect extends native('INDIRECT') {
    override calculate(address: BaseValueObject, ...rest: BaseValueObject[]) {
      const cell = scalar(address)
      if (cell instanceof StringValueObject) {
        const value = cell.getValue()
        const sheet = /^(?:'(?:[^']|'')*'|[^'!]+)(?=!)/.exec(value)?.[0]
        // The name may come from a cell, not a string literal in the formula.
        const owner = sheet ? sheetKey(sheet) : this.subUnitId && sheetById.get(this.subUnitId)
        const local = owner && localNames.get(scopedKey(owner, sheet ? value.slice(sheet.length + 1) : value))
        if (local) address = StringValueObject.create(local)
        else if (sheet) {
          // An unresolved sheet can otherwise read this sheet's same cell.
          const label = names.get(sheet.toLowerCase())
          if (!label) return ErrorValueObject.create(ErrorType.REF)
          if (label !== sheet) address = StringValueObject.create(label + value.slice(sheet.length))
        }
      }
      return super.calculate(address, ...rest)
    }
  }
  class Sheet extends native('SHEET') {
    override calculate(...args: BaseValueObject[]) {
      if (args.length) args[0] = scalar(args[0])
      if (args[0] instanceof StringValueObject) {
        const label = names.get(args[0].getValue().toLowerCase())
        if (label) args[0] = StringValueObject.create(label)
      }
      return super.calculate(...args)
    }
  }
  class Sheets extends native('SHEETS') {
    override maxParams = 1
    override needsReferenceObject = true
    override calculate(...args: BaseValueObject[]) {
      const ref: unknown = args[0]
      if (!ref) return super.calculate()
      if (args[0].isError()) return args[0]
      // The reference must actually resolve. Three-dimensional ranges
      // are excluded before calculation rather than counted as one sheet.
      if (!(ref instanceof BaseReferenceObject)) return ErrorValueObject.create(ErrorType.VALUE)
      if (ref.getForcedSheetName() && !ref.getForcedSheetId()) return ErrorValueObject.create(ErrorType.REF)
      return NumberValueObject.create(1)
    }
  }
  functions.registerExecutors(new Indirect('INDIRECT'), new Sheet('SHEET'), new Sheets('SHEETS'))
  if (!originals) return
  class FormulaText extends native('FORMULATEXT') {
    override calculate(...args: BaseValueObject[]) {
      const value = super.calculate(...args)
      const ref: unknown = args[0]
      if (!(ref instanceof BaseReferenceObject)) return value
      const { startRow, startColumn } = ref.getRangePosition()
      const original = (cell: BaseValueObject, row: number, column: number) => {
        const source = originals?.get(key(ref.getSheetId(), startRow + row, startColumn + column))
        return source && cell instanceof StringValueObject ? StringValueObject.create(source) : cell
      }
      return value instanceof ArrayValueObject ? value.mapValue(original) : value instanceof StringValueObject ? original(value, 0, 0) : value
    }
  }
  functions.registerExecutors(new FormulaText('FORMULATEXT'))
}

/** Only an in-memory calculation projection crosses this boundary. The result is
 * returned after its own instance finishes; no callback owns an OfficePackage. */
export const calculateXlsxHeadless: XlsxCalculator = async (input, options) => {
  // Keep the CommonJS boundary used by the verified Node-only runtime. No render,
  // browser, network workbook loader, or commercial import/export plugin is loaded.
  const { Univer, LocaleType, DateSystem, CellValueType } = require('@univerjs/core') as typeof import('@univerjs/core')
  const { FUniver } = require('@univerjs/core/facade') as typeof import('@univerjs/core/facade')
  const { UniverFormulaEnginePlugin, IFunctionService, IDefinedNamesService, ISheetRowFilteredService, ICalculateFormulaService } = require('@univerjs/engine-formula') as typeof import('@univerjs/engine-formula')
  const { UniverDocsPlugin } = require('@univerjs/docs') as typeof import('@univerjs/docs')
  const { UniverSheetsPlugin } = require('@univerjs/sheets') as typeof import('@univerjs/sheets')
  const { UniverSheetsFormulaPlugin } = require('@univerjs/sheets-formula') as typeof import('@univerjs/sheets-formula')
  require('@univerjs/engine-formula/facade')
  require('@univerjs/sheets/facade')
  require('@univerjs/sheets-formula/facade')
  const univer = new Univer({ locale: LocaleType.EN_US, locales: {} })
  const issues: XlsxCalculationIssue[] = []
  let stop: (() => void) | undefined, calculationEnd: { unsubscribe(): void } | undefined
  try {
    univer.registerPlugin(UniverFormulaEnginePlugin)
    univer.registerPlugin(UniverDocsPlugin)
    univer.registerPlugin(UniverSheetsPlugin)
    univer.registerPlugin(UniverSheetsFormulaPlugin)
    const api = FUniver.newAPI(univer)
    const unitId = `office-calc-${randomUUID()}`
    const data: Record<string, Partial<import('@univerjs/core').IWorksheetData>> = {}
    const sheetNames = new Map<string, string>()
    const quote = (name: string) => "'" + name.replaceAll("'", "''") + "'"
    const originals = new Map<string, string>()
    const sheetById = new Map(input.sheets.map(sheet => [sheet.id, sheet.name]))
    const localNames = new Map<string, string>()
    for (const [i, item] of input.names.entries()) {
      const owner = item.sheetId && sheetById.get(item.sheetId)
      if (owner && !/^_xlnm\./i.test(item.name))
        localNames.set(scopedKey(owner, item.name), '_local_' + unitId.slice(-12) + '_' + i)
    }
    for (const [i, { name }] of input.sheets.entries()) {
      // Univer splits even quoted labels at '!'. A backslash is illegal in
      // Excel sheet names, so this private label cannot shadow another sheet.
      const label = name.includes('!') ? '\\' + unitId.slice(-12) + i : name
      sheetNames.set(name.toLowerCase(), label)
      sheetNames.set(quote(name).toLowerCase(), quote(label))
    }
    for (const sheet of input.sheets) {
      const cellData: Record<number, Record<number, import('@univerjs/core').ICellData>> = {}
      for (const cell of sheet.cells) {
        const row = cellData[cell.row - 1] ??= {}
        if (cell.formula !== undefined) {
          const f = '=' + calculationFormula(cell.formula, sheetNames, localNames, sheet.name)
          const original = '=' + cell.formula.replace(/^=/, '')
          if (f !== original) originals.set(key(sheet.id, cell.row - 1, cell.column - 1), original)
          row[cell.column - 1] = { f }
        } else row[cell.column - 1] = { v: cell.value, ...(typeof cell.value === 'number' ? { t: CellValueType.NUMBER }
            : typeof cell.value === 'boolean' ? { t: CellValueType.BOOLEAN } : { t: typeof cell.value === 'string' && excelErrors.has(cell.value) && !cell.error ? CellValueType.FORCE_STRING : CellValueType.STRING }) }
      }
      data[sheet.id] = { id: sheet.id, name: sheetNames.get(sheet.name.toLowerCase())!, rowCount: 1048576, columnCount: 16384, cellData,
        rowData: Object.fromEntries((sheet.hiddenRows ?? []).map(row => [row - 1, { hd: 1 as const }])) }
    }
    const workbook = api.createWorkbook({ id: unitId, name: 'Office calculation', sheetOrder: input.sheets.map(sheet => sheet.id),
      dateSystem: input.date1904 ? DateSystem.Date1904 : DateSystem.Date1900, sheets: data })
    const injector = univer.__getInjector()
    const filteredRows = new Map(input.sheets.map(sheet => [sheet.id, new Set((sheet.filteredRows ?? []).map(row => row - 1))]))
    injector.get(ISheetRowFilteredService).register((unit, sheet, row) => unit === unitId && (filteredRows.get(sheet)?.has(row) ?? false))
    const functions = injector.get(IFunctionService)
    adaptSheetNames(functions, sheetNames, localNames, sheetById, originals.size ? originals : undefined)
    function preflight(formula: string, location: string, owner?: string) {
      const code = formulaCode(normalizeSheetRanges(formula, sheetNames, owner))
      if (/:\s*(?:''|[^\s\\/*+\-^&=<>%:,;()\[\]{}"'!]+)!/.test(code))
        issues.push({ location, code: 'formula-reference-not-supported', message: '保留原公式：当前计算路径不能可靠计算三维或跨表双端点引用。' })
      if (/[\[\]{}]/.test(code)) issues.push({ location, code: 'formula-reference-not-supported', message: '保留原公式：当前计算路径不支持外部、结构化或数组引用。' })
      for (const match of code.matchAll(/(?<![\w.])([A-Za-z_][A-Za-z_0-9.]*)\s*\(/g)) {
        const token = (xlsxFutureFunctionName(match[1]) ?? match[1]).toUpperCase()
        if (!functions.hasExecutor(token)) issues.push({ location, code: 'formula-function-not-supported', message: `保留原公式：计算引擎不支持函数 ${match[1]}。` })
        else if (requiresUnprojectedContext.has(token)) issues.push({ location, code: 'formula-context-not-supported', message: `保留原公式：函数 ${match[1]} 依赖尚未完整投影的文件、样式或透视表上下文。` })
        else if (options?.offlineTrial && timeOrRandomFunctions.has(token)) issues.push({ location, code: 'formula-volatile', message: `函数 ${match[1]} 依赖时间或随机数，无法用于离线试算。` })
        if (['SUBTOTAL', 'AGGREGATE'].includes(token) && input.sheets.some(sheet => sheet.visibilityUnsupported)) issues.push({ location, code: 'formula-filter-not-supported', message: '保留原公式：当前筛选规则不能可靠投影到隐藏行敏感的计算。' })
      }
    }
    const unavailable = new Set<string>()
    for (const sheet of input.sheets) for (const cell of sheet.cells) if (cell.formula !== undefined) {
      const before = issues.length
      preflight(cell.formula, `${sheet.name}!R${cell.row}C${cell.column}`, sheet.name)
      if (issues.length !== before) unavailable.add(key(sheet.id, cell.row - 1, cell.column - 1))
    }
    const localIssues = issues.length
    const names = injector.get(IDefinedNamesService)
    for (let index = 0; index < input.names.length; index++) {
      const item = input.names[index]
      // Excel's print/filter names are metadata, not user formula definitions.
      if (/^_xlnm\./i.test(item.name)) continue
      const owner = item.sheetId && sheetById.get(item.sheetId)
      preflight(item.formula, `名称 ${item.name}`, owner)
      if (issues.length !== localIssues) continue
      let formulaOrRefString = calculationFormula(item.formula, sheetNames, localNames, owner)
      if (owner) {
        // A local definition can combine bare references and explicit ranges.
        // Qualify only its own cells before exposing the private alias.
        const prefix = quote(sheetNames.get(owner.toLowerCase())!) + '!'
        formulaOrRefString = rewriteXlsxReferences(formulaOrRefString, 'copy',
          ({ source }, sheet) => sheet ? source : prefix + source)
      }
      const name = owner ? localNames.get(scopedKey(owner, item.name))! : item.name
      names.registerDefinedName(unitId, { id: `name-${index}`, name, formulaOrRefString })
    }
    // A name can affect every worksheet. For a cell-local issue only, let
    // Univer calculate the independent branches. Mask the formula in this
    // disposable projection, never in the original package.
    if (issues.length !== localIssues) return { cells: [], issues }
    if (localIssues) {
      const dynamic = (source: string) => /\b(?:INDIRECT|OFFSET)\s*\(/i.test(formulaCode(source))
      if (input.names.some(name => dynamic(name.formula))) return { cells: [], issues }
      for (const sheet of input.sheets) for (const cell of sheet.cells) {
        if (cell.formula === undefined) continue
        const id = key(sheet.id, cell.row - 1, cell.column - 1)
        // Dynamic references need not appear in the dependency tree.
        if (!unavailable.has(id) && !dynamic(cell.formula)) continue
        unavailable.add(id)
        workbook.getSheetBySheetId(sheet.id)!.getRange(cell.row - 1, cell.column - 1).setFormula('=NA()')
      }
    }
    const formula = api.getFormula()
    stop = () => formula.stopCalculation()
    // The engine clears its runtime snapshot immediately after this event. Keep
    // only this run's semantic diagnostics before waiting for cache application.
    calculationEnd = injector.get(ICalculateFormulaService).executionCompleteListener$.subscribe(runtime => {
      if (runtime.circularReferences?.some(cell => cell.unitId === unitId)) issues.push({ code: 'formula-circular-not-supported', message: '保留原公式：检测到循环依赖，当前计算路径不支持工作簿迭代计算设置。' })
      for (const [sheetId, ranges] of Object.entries(runtime.arrayFormulaRange[unitId] ?? {})) {
        const matrix = ranges as Record<string, Record<string, import('@univerjs/core').IRange | null | undefined>>
        for (const columns of Object.values(matrix)) for (const range of Object.values(columns ?? {})) if (range && (range.startRow !== range.endRow || range.startColumn !== range.endColumn))
          issues.push({ location: input.sheets.find(sheet => sheet.id === sheetId)?.name, code: 'formula-spill-not-supported', message: '保留原公式：当前保存路径不能安全维护动态数组的完整溢出区域。' })
      }
    })
    const applied = formula.onCalculationResultApplied(15000)
    formula.executeCalculation()
    await applied
    calculationEnd.unsubscribe(); calculationEnd = undefined
    // A numeric result alone cannot prove independence (IFERROR, COUNT,
    // nested conditions). Exclude all dependents, including through names.
    const independent = new Set<string>()
    const trees = localIssues || options?.formulaInputs ? await formula.getAllDependencyTrees() : []
    if (options?.formulaInputs) {
      const names = new Map(input.sheets.map(sheet => [sheet.id, sheet.name]))
      const addresses = new Map(trees.map(tree => [tree.treeId,
        names.get(tree.subUnitId) + '!' + cellName({ row: tree.row + 1, column: tree.column + 1 })]))
      for (const tree of trees) if (tree.children.length)
        options.formulaInputs.set(addresses.get(tree.treeId)!, tree.children.map(id => addresses.get(id)!))
    }
    if (localIssues) {
      const affected = new Set<number>()
      const byId = new Map(trees.map(tree => [tree.treeId, tree]))
      for (const tree of trees) if (unavailable.has(key(tree.subUnitId, tree.row, tree.column))) affected.add(tree.treeId)
      if (affected.size !== unavailable.size) return { cells: [], issues }
      for (const id of affected) for (const parent of byId.get(id)!.parents) affected.add(parent)
      for (const tree of trees) if (!affected.has(tree.treeId)) independent.add(key(tree.subUnitId, tree.row, tree.column))
    }
    const result = workbook.save()
    const cells: XlsxCalculatedCell[] = []
    for (const sheet of input.sheets) {
      const originals = new Map(sheet.cells.map(cell => [`${cell.row - 1}:${cell.column - 1}`, cell]))
      const output = (result.sheets[sheet.id]?.cellData ?? {}) as Record<string, Record<string, import('@univerjs/core').ICellData | null | undefined>>
      for (const [row, columns] of Object.entries(output)) for (const [column, value] of Object.entries(columns ?? {})) {
        const original = originals.get(`${row}:${column}`)
        const normalized = value?.t === CellValueType.BOOLEAN && value.v !== null && value.v !== undefined ? Boolean(value.v) : value?.v
        if ((!original || original.formula === undefined) && normalized !== undefined && normalized !== null && normalized !== original?.value)
          issues.push({ location: `${sheet.name}!R${Number(row) + 1}C${Number(column) + 1}`, code: 'formula-spill-not-supported', message: '保留原公式：该计算产生动态数组结果，当前保存路径不能安全维护溢出区域。' })
      }
      for (const cell of sheet.cells) {
        if (cell.formula === undefined) continue
        if (localIssues && !independent.has(key(sheet.id, cell.row - 1, cell.column - 1))) continue
        const calculated = output[cell.row - 1]?.[cell.column - 1]
        const value = calculated?.t === CellValueType.BOOLEAN && calculated.v !== null && calculated.v !== undefined ? Boolean(calculated.v) : calculated?.v
        if (!['number', 'string', 'boolean'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value))
          issues.push({ location: `${sheet.name}!R${cell.row}C${cell.column}`, code: 'formula-result-incomplete', message: '公式未返回可保存的标量结果。' })
        else cells.push({ sheetId: sheet.id, row: cell.row, column: cell.column, value: value as Exclude<XlsxScalar, null>, error: typeof value === 'string' && excelErrors.has(value) && calculated?.t !== CellValueType.FORCE_STRING })
      }
    }
    return { cells: issues.length !== localIssues ? [] : cells, issues }
  } finally { calculationEnd?.unsubscribe(); try { stop?.() } finally { univer.dispose() } }
}
