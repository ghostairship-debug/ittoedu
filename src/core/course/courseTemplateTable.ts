import { marked, type Tokens } from 'marked'
import { componentSurfaces, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { inspectCourseTemplateFields, planCourseTemplateFieldEdits, type CourseTemplateField } from './courseProductivityEdits'

interface TemplateTable {
  columns: { page: string; original: string; replacement: string }
  lineBreak?: string
}

interface TemplateRow { row: number; page: string; original: string; replacement: string; issue?: string }
interface TemplateRowIssue { row: number; page: string; original: string; matches: number; reason: string }

// Marked pads short rows and discards surplus cells. Count the original separators
// before treating a padded blank as an instruction to erase a template field.
function sourceCellCount(line: string) {
  const row = line.trim().replace(/\\./g, '_')
  return row.split('|').length - Number(row.startsWith('|')) - Number(row.endsWith('|'))
}

function readTemplateRows(source: string, { columns, lineBreak }: TemplateTable): TemplateRow[] {
  const names = [columns.page, columns.original, columns.replacement]
  if (new Set(names).size !== names.length) throw new Error('页、原文和替换文字须指向不同的列。')
  const rows: TemplateRow[] = []
  let found = false
  const text = (cell: Tokens.TableCell) => lineBreak ? cell.text.split(lineBreak).join('\n') : cell.text
  for (const token of marked.lexer(source, { gfm: true })) {
    if (token.type !== 'table') continue
    const table = token as Tokens.Table
    const headers = table.header.map(cell => cell.text)
    if (!names.every(name => headers.includes(name))) continue
    const column = (name: string) => {
      const index = headers.indexOf(name)
      if (index !== headers.lastIndexOf(name)) throw new Error(`表格含有多个“${name}”列，请明确列名。`)
      return index
    }
    const page = column(columns.page), original = column(columns.original), replacement = column(columns.replacement)
    found = true
    const lines = table.raw.split('\n')
    for (const [index, cells] of table.rows.entries()) {
      const count = sourceCellCount(lines[index + 2]!)
      const missing = [page, original, replacement].find(position => position >= count)
      const row: TemplateRow = { row: rows.length + 1, page: cells[page]!.text,
        original: text(cells[original]!), replacement: text(cells[replacement]!) }
      if (missing !== undefined) row.issue = '本行缺少“' + headers[missing] + '”单元格，请补齐该列。'
      else if (count > headers.length) row.issue = '本行单元格多于表头，请检查分列，正文中的竖线请写作 \\|。'
      rows.push(row)
    }
  }
  if (!found) throw new Error(`未找到含指定列的 Markdown 表格（${names.join('、')}）。`)
  return rows
}

export function planCourseTemplateTableEdits(project: CourseProjectV10, sourceText: string, table: TemplateTable) {
  const rows = readTemplateRows(sourceText, table)
  const pages = componentSurfaces(project)
  const fields = inspectCourseTemplateFields(project)
  const visibleFields = new Map<string, CourseTemplateField[]>()
  for (const field of fields) {
    if (!field.surfaceId || field.property === 'name' && field.id.endsWith('/name')
      && project.instances[field.id.slice(0, -'/name'.length)]?.container) continue
    const key = JSON.stringify([field.surfaceId, field.original])
    const candidates = visibleFields.get(key)
    if (candidates) candidates.push(field)
    else visibleFields.set(key, [field])
  }
  const issues: TemplateRowIssue[] = []
  const pending = new Map<CourseTemplateField, TemplateRow[]>()
  const issue = ({ row, page, original }: TemplateRow, matches: number, reason: string) =>
    issues.push({ row, page, original, matches, reason })
  for (const row of rows) {
    if (row.issue) { issue(row, 0, row.issue); continue }
    const candidates = /^\d+$/.test(row.page)
      ? pages.filter((_, index) => index + 1 === Number(row.page))
      : pages.filter(page => page.title === row.page)
    if (candidates.length !== 1) {
      issue(row, candidates.length, candidates.length ? '有多个同名页面，请使用页码。' : '找不到该页码或页面全名。')
      continue
    }
    const matches = visibleFields.get(JSON.stringify([candidates[0]!.id, row.original])) ?? []
    if (matches.length !== 1) {
      issue(row, matches.length, matches.length ? '本页多个字段或命名状态含有相同原文，请指定具体字段。' : '本页没有完全匹配原文的可填写字段。')
      continue
    }
    const field = matches[0]!
    const previous = pending.get(field)
    if (previous) previous.push(row)
    else pending.set(field, [row])
  }

  let matched = 0
  const observed = new Map<string, CourseTemplateField>()
  const replacements: Record<string, string> = Object.create(null)
  for (const [field, group] of pending) {
    const text = group[0]!.replacement
    if (group.some(row => row.replacement !== text)) {
      for (const row of group) issue(row, 1, '同一字段有多种替换文字，请确认定稿。')
      continue
    }
    matched += group.length
    observed.set(field.id, field)
    replacements[field.id] = text
  }
  const edits = matched ? planCourseTemplateFieldEdits(project, observed, replacements) : []
  return { edits, receipt: { matched, total: rows.length, issues: issues.sort((a, b) => a.row - b.row) } }
}
