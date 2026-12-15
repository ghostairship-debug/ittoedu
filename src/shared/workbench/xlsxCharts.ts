import type { NativeChartContent } from '../contracts/native-v1/types'

/** Read-only projection of a chart in the current Office draft, never a chart writer. */
export interface XlsxChartDataSource {
  role: 'title' | 'seriesName' | 'categories' | 'values'
  seriesIndex?: number
  origin: 'worksheet' | 'literal'
  formula?: string
  sheet?: string
  range?: string
}

export interface XlsxChartInspection {
  /** Identity follows the original worksheet/drawing relationship, not the chart's values. */
  id: string
  name: string
  sheet: string
  sheetPart: string
  drawingPart?: string
  chartPart?: string
  relationshipId: string
  anchor?: { fromCell: string; toCell?: string }
  status: 'ready' | 'unsupported'
  message?: string
  warnings: string[]
  sources: XlsxChartDataSource[]
  content?: NativeChartContent
  /** Worksheet display projection. Point values and axis bounds remain in workbook units. */
  valueAxisFormat?: string
  pointLabels?: Record<string, string>
}
