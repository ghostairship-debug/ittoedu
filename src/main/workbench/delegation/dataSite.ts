import { z } from 'zod'
import type { WorkflowFields } from '../../../shared/workbench/workflowDiscovery'
import { escapeHtmlAttribute, escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { validateWorkspaceEntryName } from '../WorkspaceFiles'
import { dataSiteStyle, siteFilters } from './dataSiteStyle'

const text = z.string()
const palette = text.regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i)
const fields = z.record(text, text)
// Some authors return the exact values as an option map. They are already
// present in the pinned table, so use the column name as the control label.
const options = fields.refine(values => Object.entries(values).every(([key, label]) => key === label))
export const siteDesign = z.object({
  name: text.min(1), tag: text.optional(), intro: text.optional(),
  paper: palette, ink: palette, accent: palette, serif: z.boolean().optional(), grid: z.boolean().optional(),
  mark: text.optional(), list: fields, detail: fields, back: text.optional(), previous: text.optional(), next: text.optional(),
  search: z.array(text).optional(), filters: z.record(text, z.union([text, options])).optional(),
})
const html = escapeHtmlText
const attr = (value: string) => escapeHtmlAttribute(value, '"')
const value = (row: WorkflowFields, key: string) => String(row[key] ?? '')
const address = (file: string) => attr(encodeURIComponent(file))

/** One author chooses the presentation. Text, filenames, links and behavior are derived
 * from the pinned table. The same recipe can produce any one page after approval. */
export function dataSite(rows: WorkflowFields[], titleField: string, slugField?: string) {
  function column(key: string) {
    if (!rows.length || !Object.hasOwn(rows[0], key)) throw new Error('目录没有字段「' + key + '」。')
    return key
  }
  column(titleField)
  if (slugField) column(slugField)
  const used = new Set(['index.html'])
  const positions = new Map<string, number>()
  const files = rows.map((row, i) => {
    if (!value(row, titleField).trim()) throw new Error('第 ' + (i + 1) + ' 条没有可用的标题。')
    const stem = slugField ? value(row, slugField) : 'item-' + (i + 1)
    if (!stem.trim()) throw new Error('第 ' + (i + 1) + ' 条没有内页文件名。')
    const file = stem.replace(/\.html$/i, '') + '.html'
    validateWorkspaceEntryName(file)
    const key = file.toLowerCase()
    if (used.has(key)) throw new Error('站点文件重名「' + file + '」，请使用唯一文件名。')
    used.add(key)
    positions.set(file, i)
    return file
  })
  positions.set('index.html', files.length)
  files.push('index.html')
  const lengths = new Map<string, boolean>()
  function render(plan: z.infer<typeof siteDesign>, destination: string) {
    const at = positions.get(destination)
    if (at === undefined) throw new Error('未计划的站点文件。')
    const { name, tag, intro, mark, paper, ink, accent, previous, next } = plan
    const search = (plan.search ?? []).map(column)
    const filters = Object.entries(plan.filters ?? {}).map(([key, label]) =>
      [column(key), typeof label === 'string' ? label : key] as const)
    function columns(mapping: Record<string, string>) {
      return Object.entries(mapping).filter(([key]) => key !== titleField).map(([key, label]) => {
        column(key)
        if (!lengths.has(key)) lengths.set(key, rows.some(row => value(row, key).length > 24))
        return { key, label, long: lengths.get(key)! }
      })
    }
    // Check both layouts before the first file is written.
    const list = columns(plan.list), detail = columns(plan.detail)
    function metadata(row: WorkflowFields, columns: typeof list) {
      return '<div class="fields">' + columns.map(({ key, label, long }) =>
        '<p' + (long ? ' class="prose"' : '') + '>' + (label ? '<span>' + html(label) + '</span>' : '') +
        html(value(row, key)) + '</p>').join('\n') + '</div>'
    }
    const family = plan.serif ? '"Songti SC","STSong","SimSun",serif' : 'system-ui,sans-serif'
    const theme = ':root{--paper:' + paper + ';--ink:' + ink + ';--accent:' + accent + ';--face:' + family + '}'
    function page(title: string, body: string) {
      return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + html(title) + '</title><style>' + dataSiteStyle + theme + '</style></head>\n<body>' + body + '</body></html>\n'
    }
    if (at < rows.length) {
      const title = value(rows[at], titleField)
      const jump = (label: string | undefined, offset: number) => {
        if (!label) return ''
        const i = (at + rows.length + offset) % rows.length
        return '<a href="' + address(files[i]) + '">' + html(label) + ' · ' + html(value(rows[i], titleField)) + '</a>'
      }
      const top = '<div class="band"><a href="index.html">← ' + html(plan.back || '返回首页') + '</a><span>' + html(name) + '</span></div>'
      const links = jump(previous, -1) + jump(next, 1)
      return page(title + ' · ' + name, '<main class="reading">' + top + '<h1>' + html(title) + '</h1>' + metadata(rows[at], detail)
        + (links ? '<nav>' + links + '</nav>' : '') + '</main>')
    }
    // Keep the illustration in an image context. Its markup never enters the page DOM.
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 112" color="' + accent + '">' + mark + '</svg>'
    const image = mark ? '<img class="seal" alt="" src="data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + '">' : ''
    const total = search.length || filters.length ? '' : '<span>共 ' + rows.length + ' 条</span>'
    const head = '<div class="band"><span>' + html(tag || name) + '</span>' + total + '</div>' +
      '<header class="mast"><div><h1>' + html(name) + '</h1>' + (intro ? '<p class="intro">' + html(intro) + '</p>' : '') +
      '</div>' + image + '</header>'
    const controls = (search.length ? '<input type="search" aria-label="搜索" placeholder="搜索…">' : '') +
      filters.map(([key, label]) => {
        const opts = new Set(rows.map(row => value(row, key)).filter(Boolean))
        return '<select aria-label="' + attr(label || key) + '"><option value="">全部' + html(label || key) + '</option>' +
          [...opts].map(v => '<option value="' + attr(v) + '">' + html(v) + '</option>').join('') + '</select>'
      }).join('')
    const form = controls ? '<form aria-label="筛选">' + controls + '<button type="reset">重置</button><output aria-live="polite"></output></form>' +
      '<p hidden id="empty">没有匹配的结果</p>' : ''
    const entries = rows.map((row, i) => {
      const query = search.length ? ' data-query="' + attr(search.map(key => value(row, key)).join('\n')) + '"' : ''
      const data = filters.map(([key], k) => ' data-f' + k + '="' + attr(value(row, key)) + '"').join('')
      const link = '<a href="' + address(files[i]) + '">' + html(value(row, titleField)) + '</a>'
      return '<div class="entry"' + query + data + '><span class="num">' + String(i + 1).padStart(2, '0') +
        '</span><div><h2>' + link + '</h2>' + metadata(row, list) + '</div></div>'
    })
    return page(name, head + form + '<main' + (plan.grid ? ' class="grid"' : '') + '>' + entries.join('\n') + '</main>' + (form ? siteFilters : ''))
  }
  return { files, render }
}
