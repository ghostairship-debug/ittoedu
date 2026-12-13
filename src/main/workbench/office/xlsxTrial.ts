import type { OfficeCalculation, OfficeContentInspection, OfficeDiagnostic } from '../../../shared/workbench/officeFiles'
import { cellName, position } from '../../../shared/workbench/xlsxCoordinates'
import { applyOfficeContentOffThread, inspectOfficeContentOffThread } from './officeContentWorker'

type Scalar = string | number | boolean
export interface XlsxTrial { sheet: string; inputs: Record<string, Scalar>; read: string[] }
export interface XlsxTrialResult extends Pick<OfficeCalculation, 'engine' | 'status'> {
  sheet: string
  inputs: Array<{ cell: string; before: Scalar | null; after: Scalar; beforeFormula?: string }>
  read: Array<{ cell: string; before: Scalar | null; after: Scalar | null; formula?: string; error?: boolean }>
  diagnostics: OfficeDiagnostic[]
}

function address(input: string) {
  const point = position(input)
  if (!point) throw new Error(`试算单元格地址无效：${input}。请使用单个 A1 地址。`)
  return cellName(point)
}

/** Only the worker's scratch workbook changes. Its bytes never enter the file,
 * draft or history services. 'before' reflects the observed file's own caches. */
export async function trialXlsx(bytes: Uint8Array, trial: XlsxTrial, inspection?: OfficeContentInspection, signal?: AbortSignal): Promise<XlsxTrialResult> {
  const { sheet } = trial
  try {
    const edits = Object.entries(trial.inputs).map(([key, value]) => ({ sheet, cell: address(key), value }))
    const requested = trial.read.map(address)
    if (!edits.length || !requested.length) throw new Error('请在 inputs 指定试算输入，在 read 指定要核对的单元格。')
    const overrides = new Map(edits.map(edit => [edit.cell, edit.value]))
    if (overrides.size !== edits.length) throw new Error('试算输入重复，请为同一个单元格指定一个值。')
    const source = inspection ?? await inspectOfficeContentOffThread(bytes, 'xlsx', signal)
    const original = source.format === 'xlsx' && source.sheets.find(item => item.name === sheet)
    if (!original) throw new Error(`试算工作表不存在：${sheet}`)
    const cells = new Map(original.cells.map(item => [item.cell.toUpperCase(), item]))
    const result = await applyOfficeContentOffThread(bytes, { format: 'xlsx', operation: 'edit', edits }, signal)
    const { calculation } = result
    const values = new Map(calculation?.values.filter(item => item.sheet === sheet).map(item => [item.cell.toUpperCase(), item]))
    // A failed or skipped recalculation must not pass an old cache off as a new value.
    const diagnostics = result.diagnostics.filter(item => item.code !== 'formula-caches-cleared')
    if (!calculation) diagnostics.push({ code: 'trial-unchanged', message: '输入没有改变，未触发重算。请换一个值试算。' })
    const errors = calculation?.values.filter(item => item.error)
    if (errors?.length) diagnostics.push({ code: 'trial-formula-errors',
      message: `试算中有 ${errors.length} 个公式错误（${errors.slice(0, 3).map(item => `${item.sheet}!${item.cell} ${item.value}`).join('、')}）。` })
    return {
      sheet, engine: 'univer', status: calculation?.status ?? 'partial', diagnostics,
      inputs: edits.map(({ cell, value }) => {
        const prior = cells.get(cell)
        return { cell, before: prior?.value ?? null, after: value, ...(prior?.formula !== undefined ? { beforeFormula: prior.formula } : {}) }
      }),
      read: requested.map(cell => {
        const prior = cells.get(cell), before = prior?.value ?? null
        if (overrides.has(cell) || prior?.formula === undefined) return { cell, before, after: overrides.get(cell) ?? before }
        const computed = values.get(cell)
        return { cell, before, after: computed?.value ?? null, formula: prior.formula, ...(computed?.error ? { error: true } : {}) }
      }),
    }
  } catch (error) {
    signal?.throwIfAborted()
    return { sheet, engine: 'univer', status: 'partial', inputs: [], read: [],
      diagnostics: [{ code: 'trial-failed', message: error instanceof Error ? error.message : String(error) }] }
  }
}
