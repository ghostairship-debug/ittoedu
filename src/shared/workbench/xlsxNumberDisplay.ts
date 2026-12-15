const numberPattern = /^([$¥€£]?)(0|#,##0)(?:\.(?=[0#])(0{0,20})(#{0,20}))?(%|\\%|"%")?$/
const signedPattern = '+0.00;-0.00;0.00'

/** Color directives and literal text in a custom pattern do not scale the value. */
export function xlsxChartNumberFormat(code?: string | null) {
  if (!code) return undefined
  if (numberPattern.test(code) || code === signedPattern) return code
  const active = code.replace(/"(?:[^"]|"")*"|\\.|_.|\*.|\[[^\]]*\]/g, '').split(';')[0]
  if (active.includes('%')) return (/(?:#,##0|0)(?:\.0*#*)?/.exec(active)?.[0] ?? '0') + '%'
}

/** Keep the same rounding for worksheet values, chart labels and tick marks. */
export function xlsxNumberDisplay(value: number, code: string, formula = false): string | undefined {
  const signed = code === signedPattern
  const match = numberPattern.exec(signed ? '0.00' : code)
  if (!match) return undefined
  const minimum = match[3]?.length ?? 0, decimals = minimum + (match[4]?.length ?? 0)
  if (decimals > 20) return undefined
  const percent = match[5] === '%'
  // A formula can land just below a decimal tie (e.g. 78.625%). Remove binary
  // noise only when the percent format leaves a guard digit within 15 significant digits.
  const displayed = formula && percent && Math.abs(value) * 10 ** (decimals + 2) < 1e14
    ? Number(value.toPrecision(15)) : value
  // Excel selects the positive, negative or zero section before rounding.
  const signDisplay = !signed ? 'auto' : value === 0 ? 'never' : 'always'
  return match[1] + displayed.toLocaleString('en-US', { style: percent ? 'percent' : 'decimal', signDisplay, useGrouping: match[2] === '#,##0', minimumFractionDigits: minimum, maximumFractionDigits: decimals })
    + (!percent && match[5] ? '%' : '')
}
