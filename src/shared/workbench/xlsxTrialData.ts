import { scanHtmlSource } from '../html/htmlSourceScanner'
import { position } from './xlsxCoordinates'
import type { XlsxTrialSeries } from './xlsxTrialSeries'

export function xlsxTrialDataName(htmlName: string) {
  return htmlName.replace(/\.html?$/i, '.js')
}

export const trialDataPrefix = 'window.trialData='
export interface TrialDataOrigin { id: string; range: string; cell: string; reading: string }

export function trialDataRows(data: XlsxTrialSeries, origin?: TrialDataOrigin) {
  const { input, original, minimum, maximum, cells, decision } = data
  const rows = cells[0].values.map((_, i) => ({
    value: minimum + i,
    ...Object.fromEntries(cells.map(({ cell, values }) => [cell, values[i]])),
    numerator: decision?.numerator?.[i], denominator: decision?.denominator, achieved: decision?.achieved?.[i],
  }))
  return { input, original, minimum, maximum, threshold: decision?.threshold?.value, strict: decision?.strict, rows, origin }
}

export const trialDataAssignment = (data: ReturnType<typeof trialDataRows>) =>
  trialDataPrefix + JSON.stringify(data).replaceAll('<', '\\u003c') + ';'

/** Derive the optional data file from the selected HTML itself. No second attachment,
 * page execution, workbook path or copy of the calculation rules is needed. */
export function xlsxTrialDataScript(html: string): string | undefined {
  const { tokens } = scanHtmlSource(html)
  const blocks = tokens.flatMap((tag, i) => tag.kind === 'start-tag' && tag.name === 'script'
    && tag.attributes?.some(a => a.name === 'data-trial-data')
    && tag.attributes.some(a => a.name === 'type' && a.decodedValue === 'application/json')
    && tokens[i + 1]?.rawKind === 'script' ? [tokens[i + 1].span] : [])
  if (blocks.length !== 1) return
  let data: XlsxTrialSeries
  try { data = JSON.parse(html.slice(blocks[0].start, blocks[0].end)) }
  catch { return }
  if (!data || typeof data.input !== 'string' || !position(data.input)) return
  const { input, original, minimum, maximum, cells, decision } = data
  const count = maximum - minimum + 1
  if (![original, minimum, maximum].every(Number.isSafeInteger) || original < minimum || original > maximum
    || !Array.isArray(cells) || !cells.length || !cells.every(item => typeof item?.cell === 'string'
      && position(item.cell) && Array.isArray(item.values) && item.values.length === count
      && item.values.every(value => typeof value === 'string'))) return
  // The opaque table ID resolves the existing *local* workbook link. Neither
  // a file path nor the workbook itself is part of the playable script.
  const figures = tokens.filter(tag => tag.kind === 'start-tag' && tag.name === 'figure'
    && tag.attributes?.some(a => a.name === 'data-trial-input' && a.decodedValue === input))
  const field = (name: string) => figures.length === 1 ? figures[0].attributes?.find(a => a.name === name)?.decodedValue : undefined
  const id = field('data-trial-table'), range = field('data-trial-range')
  const origin = id && /^[\w-]+$/.test(id) && range && /^[A-Z]+\d+:[A-Z]+\d+$/.test(range) && decision
    && typeof decision.cell === 'string' && position(decision.cell) && typeof decision.reading === 'string' && position(decision.reading)
    ? { id, range, cell: decision.cell, reading: decision.reading } : undefined
  return trialDataAssignment(trialDataRows(data, origin))
}
