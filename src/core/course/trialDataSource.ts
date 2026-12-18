import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { cellName, position } from '../../shared/workbench/xlsxCoordinates'
import { trialDataAssignment, trialDataPrefix, trialDataRows } from '../../shared/workbench/xlsxTrialData'
import type { XlsxTrialSeries } from '../../shared/workbench/xlsxTrialSeries'
import type { TrialSelection } from './trialPresentation'
import { trialReview } from './trialFigure'

type TrialData = ReturnType<typeof trialDataRows>

/** program.set inlines the local script. Recognise only our standalone data
 * assignment. Never evaluate or rewrite the adjacent author's drawing code. */
function dataBlock(html: string) {
  if (!html.includes(trialDataPrefix)) return
  const scripts = scanHtmlSource(html).tokens.filter(t => t.rawKind === 'script'
    && html.startsWith(trialDataPrefix, t.span.start))
  if (scripts.length !== 1) return
  const span = scripts[0].span, snapshot = html.slice(span.start, span.end)
  if (!snapshot.endsWith(';')) return
  let data: TrialData
  try { data = JSON.parse(snapshot.slice(trialDataPrefix.length, -1)) }
  catch { return }
  const origin = data?.origin
  if (!origin || typeof origin.id !== 'string' || !origin.id || typeof origin.range !== 'string'
    || typeof data.input !== 'string' || !position(data.input) || !Number.isFinite(data.threshold)
    || !Array.isArray(data.rows) || !data.rows.length || !data.rows.every(row => Number.isSafeInteger(row?.value))) return
  return { origin, data, span, snapshot }
}

export function readTrialDataSource(html: string) {
  const block = dataBlock(html)
  if (!block) return
  const { origin, data, snapshot } = block
  return { id: origin.id, source: 'Excel 选区 ' + origin.range, input: data.input, snapshot }
}

function facts(data: TrialData) {
  const actual = data.rows.find(row => row.value === data.original)?.numerator
  const total = data.rows[0]?.denominator
  const target = total === undefined ? undefined : Number((data.threshold! * total).toPrecision(12))
  const required = target === undefined ? undefined : data.strict ? Math.floor(target) + 1 : Math.ceil(target)
  return { reference: Number((data.threshold! * 100).toPrecision(12)), percent: true, required,
    difference: required !== undefined && actual !== undefined ? required - actual : undefined }
}

export function refreshTrialDataSource(html: string, id: string, incoming: TrialSelection, series: XlsxTrialSeries, snapshot?: string) {
  const block = dataBlock(html)
  if (!block || block.origin.id !== id || (snapshot !== undefined && snapshot !== block.snapshot))
    throw Error('试算数据已变化，请重新选中程序后刷新。')
  const { data, origin, span } = block
  const { rows, columns } = incoming.coordinates
  const address = (i: number) => cellName({ row: rows.at(i)!, column: columns.at(i)! })
  if (origin.range !== address(0) + ':' + address(-1) || data.input !== series.input || !series.decision
    || origin.cell !== series.decision.cell || origin.reading !== series.decision.reading)
    throw Error('原选区、输入或判定依据已变化，已保留自绘作品。')
  const next = trialDataRows(series, origin)
  // Don't drop a field the artist uses, or grow a new set of controls silently.
  const fields = new Set(Object.entries(next.rows[0]).filter(([, value]) => value !== undefined).map(([key]) => key))
  if (next.minimum !== data.minimum || next.maximum !== data.maximum
    || data.rows.some(row => Object.keys(row).some(key => !fields.has(key)))
    || Object.keys(data).some(key => !Object.hasOwn(next, key)))
    throw Error('试算范围或自绘使用的数据列已变化，请确认后再替换。当前数据未改。')
  const updated = html.slice(0, span.start) + trialDataAssignment(next) + html.slice(span.end)
  return { html: updated, review: trialReview(updated, facts(data), facts(next)) }
}
