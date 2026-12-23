/** Plain cell values shared by the reader compiler and the host calculation adapter. */
export type XlsxScalar = string | number | boolean | null
export interface XlsxCalculationCell { row: number; column: number; value: XlsxScalar; formula?: string; error?: boolean }
export interface XlsxCalculationSheet { id: string; name: string; cells: XlsxCalculationCell[]; hiddenRows?: number[]; filteredRows?: number[]; visibilityUnsupported?: boolean }
export interface XlsxCalculationName { name: string; formula: string; sheetId?: string }
export interface XlsxCalculationInput { sheets: XlsxCalculationSheet[]; names: XlsxCalculationName[]; date1904: boolean }
export interface XlsxCalculationIssue { location?: string; code: string; message: string }
export interface XlsxCalculatedCell { sheetId: string; row: number; column: number; value: Exclude<XlsxScalar, null>; error: boolean }
export type XlsxCalculator = (input: XlsxCalculationInput, options?: {
  offlineTrial?: boolean
  /** Optional direct formula-to-formula references, indexed by Sheet!A1. */
  formulaInputs?: Map<string, string[]>
}) =>
  Promise<{ cells: XlsxCalculatedCell[]; issues: XlsxCalculationIssue[] }>
