import { z } from 'zod'

const schema = z.object({
  title: z.string(), type: z.enum(['bar', 'line', 'value']), axes: z.boolean(), legend: z.boolean(),
  maximum: z.string(), header: z.boolean(), category: z.boolean(),
  columns: z.array(z.object({ color: z.string(), enabled: z.boolean() })),
  grid: z.array(z.array(z.string()).min(1)).min(1),
  sheet: z.string().optional(), occurrence: z.number().optional(), figureId: z.string().optional(),
  trial: z.boolean(), threshold: z.string(), below: z.string(), above: z.string(),
})
export type DataFigure = z.infer<typeof schema>
const marker = '<script type="application/json" class="chart-settings">'
const encode = (config: DataFigure) => JSON.stringify(config).replaceAll('<', '\\u003c')

export function chartSettingsTag(config: DataFigure) {
  return marker + encode(config) + '</script>'
}

export function chartSettings(source: string, start = source.indexOf(marker)) {
  if (start < 0) return
  const from = start + marker.length, to = source.indexOf('</script>', from)
  if (to < 0) return
  try {
    const value = schema.parse(JSON.parse(source.slice(from, to)))
    return { value, replace: (next: DataFigure) => source.slice(0, from) + encode(next) + source.slice(to) }
  } catch { return }
}

export function allChartSettings(source: string) {
  const editors = []
  for (let start = source.indexOf(marker); start >= 0; start = source.indexOf(marker, start + marker.length)) {
    const editor = chartSettings(source, start)
    if (editor) editors.push(editor)
  }
  return editors
}
