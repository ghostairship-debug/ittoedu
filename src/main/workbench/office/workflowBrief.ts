import { z } from 'zod'
import { pptxCreate } from '../../../shared/workbench/pptxCreation'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { workflowFileName } from '../../../shared/workbench/studioPlan'
import { dataRange, dataRangeSchema, selectData } from './workflowData'

// Source names are literal keys, never paths, selectors or workflow expressions.
const names = ['table', 'column', 'bar', 'line'] as const
const ref = z.string().min(1).optional()
const slide = z.strictObject({
  title: z.string(), body: z.union([z.string(), z.array(z.string())]).optional(), notes: z.string().optional(),
  table: ref, column: ref, bar: ref, line: ref, embed: dataRange.optional(),
})
const slides = z.array(slide).min(1)
export const briefRequest = z.strictObject({
  targetFile: workflowFileName.regex(/\.pptx$/i).optional(), slides,
})

export const briefInstructions = '逐页给出判断、关键数字、口径和备注。每页最多一张图或表，填原表名，如 "line":"数据"。默认填入全表。限制范围时在该页用 embed.where 按摘要中的值筛行，embed.fields 按顺序选列，图的首列为分类。勿抄表。其他操作用 tools.load。'
export const briefTool: ModelToolDefinition = {
  name: 'workflow',
  description: '仅用于新建可编辑 PPTX。' + briefInstructions,
  inputSchema: { type: 'object', required: ['slides'], properties: {
    targetFile: { type: 'string' }, slides: { type: 'array', items: { type: 'object', required: ['title'],
      properties: { title: { type: 'string' }, body: { type: 'string' }, notes: { type: 'string' },
        table: { type: 'string', description: '原表' }, column: { type: 'string', description: '柱形图' },
        bar: { type: 'string', description: '条形图' }, line: { type: 'string', description: '折线图' },
        embed: z.toJSONSchema(dataRangeSchema) as ModelToolDefinition['inputSchema'] },
      additionalProperties: false } },
  }, additionalProperties: false },
}

type Cell = number | boolean | string | null
const scalar = (v: unknown): v is Cell => v === null || typeof v === 'string' || typeof v === 'boolean'
  || typeof v === 'number' && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v))
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const display = (v: Cell) => v === null ? '' : String(v)

function matrix(source: unknown): Cell[][] {
  if (!Array.isArray(source) || !source.length) throw new Error('需要带表头的原表。')
  if (source.every(record)) {
    const keys = [...new Set(source.flatMap(row => Object.keys(row)))]
    return matrix([keys, ...source.map(row => keys.map(key => Object.hasOwn(row, key) ? row[key] : null))])
  }
  if (!Array.isArray(source[0]) || !source[0].length || source.length < 2
    || !source.every(row => Array.isArray(row) && row.length === source[0].length && row.every(scalar)))
    throw new Error('表格需要等宽的数据行和表头。')
  return source
}

/** A small bundle of primary tables and background facts can be handed to one
 * author. Raw table cells are expanded locally and never retyped by the model. */
export function prepareWorkflowBrief(source: string, sheetNumbers?: ReadonlyMap<string, (number | undefined)[][]>) {
  const json: unknown = JSON.parse(source)
  const input = Array.isArray(json) ? { 数据: json } : json
  if (!record(input)) throw new Error('请提供含原表的资料。')
  const tables = new Map<string, Cell[][]>()
  const data = Object.fromEntries(Object.entries(input).map(([name, value]) => {
    if (scalar(value)) return [name, value]
    const rows = matrix(value)
    tables.set(name, rows)
    return [name, rows]
  }))
  if (!tables.size) throw new Error('资料中没有可用原表。')
  return {
    schema: JSON.stringify(data),
    create(text: string) {
      return pptxCreate.parse({ format: 'pptx', operation: 'create',
        slides: slides.parse(JSON.parse(text)).map(page => {
          const output = { title: page.title, notes: page.notes, body: typeof page.body === 'string' ? [page.body] : page.body }
          const visuals = names.filter(key => page[key] !== undefined)
          if (!visuals.length) return output
          if (visuals.length > 1) throw new Error('同页有多个图表，请拆页或使用通用工具。')
          const [kind] = visuals, name = page[kind]!
          const table = tables.get(name)
          if (!table) throw new Error('找不到原表「' + name + '」。')
          const [header, ...values] = table
          // Keep the original coordinates for chart data. The visible values
          // used for filtering can be formatted percentages or rounded amounts.
          const { rows, fields } = selectData(values.map((_, i) => i + 1), page.embed, key => {
            const index = header.indexOf(key)
            if (index < 0 || index !== header.lastIndexOf(key)) throw new Error('「' + name + '」列名缺失或重复「' + key + '」。')
            return index
          }, (i, j) => table[i][j])
          const columns = fields ?? header.map((_, j) => j)
          if (kind === 'table') return { ...output, table: {
            rows: [0, ...rows].map(i => columns.map(j => display(table[i][j]))),
          } }
          const [first, ...rest] = columns
          const numbers = sheetNumbers?.get(name)
          const series = rest.map(j => ({ name: display(header[j]), values: rows.map(i => {
            const number = numbers?.[i]?.[j] ?? table[i][j]
            if (typeof number !== 'number') throw new Error('「' + name + '」除第一列分类外需为数值，或改用原表。')
            return number
          }) }))
          return { ...output, chart: { type: kind, categoryHeader: display(header[first]),
            categories: rows.map(i => display(table[i][first])), series } }
        }) })
    },
  }
}
