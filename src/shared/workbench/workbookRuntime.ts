import type { ComponentInstance } from '../contracts/component-platform/project'
import { scanHtmlSource } from '../html/htmlSourceScanner'

type SheetReadings = { name: string; originalName?: string; cells: Record<string, unknown> }
type Readings = SheetReadings & { additional?: SheetReadings[] }
type Trial = { input: string; minimum: number; maximum: number; original: number; columns: Record<string, string[]> }

/** Only the A1 coordinate is case-insensitive. Keep the spelling of worksheet names. */
export function splitWorkbookAddress(ref: string, primary: string) {
  const boundary = ref.lastIndexOf('!')
  const name = boundary < 0 ? primary : ref.slice(0, boundary).trim()
  const sheet = boundary >= 0 && name.startsWith("'") && name.endsWith("'")
    ? name.slice(1, -1).replaceAll("''", "'") : name
  return { sheet, cell: ref.slice(boundary + 1).trim().replaceAll('$', '').toUpperCase() }
}

export function workbookAddress(sheet: string, cell: string, primary?: string) {
  if (sheet === primary) return cell
  const name = /[\s,，、!']/.test(sheet) ? "'" + sheet.replaceAll("'", "''") + "'" : sheet
  return name + '!' + cell
}

export function normalizeWorkbookAddress(ref: string, primary: string) {
  const { sheet, cell } = splitWorkbookAddress(ref, primary)
  return workbookAddress(sheet, cell, primary)
}

export function describeWorkbookCells({ sheet, read }: { sheet: string; read: string[] }) {
  const groups = new Map<string, string[]>()
  for (const ref of read) {
    const address = splitWorkbookAddress(ref, sheet)
    const cells = groups.get(address.sheet) ?? []
    cells.push(address.cell)
    groups.set(address.sheet, cells)
  }
  return [...groups].map(([name, cells]) => workbookAddress(name, cells.join('、'))).join('，')
}

/** Executed in the Web document itself. It receives only the declared, visible outputs. */
function openWorkbook(source: Readings | (Readings & Trial)) {
  return { sheet(name: string) {
    const sheets = [source, ...(source.additional ?? [])]
    const current = sheets.find(item => item.originalName === name) ?? sheets.find(item => item.name === name)
    if (!current) throw new Error('没有关联工作表 ' + name)
    const reader = {
      cell(ref: string) {
        const key = ref.toUpperCase().replaceAll('$', '')
        if (!Object.hasOwn(current.cells, key)) throw new Error('当前作品没有开放单元格 ' + key)
        return current.cells[key]
      },
    }
    if (current !== source || !('input' in source)) return reader
    const { minimum, maximum, original, input } = source
    return { ...reader, minimum, maximum, original, input,
      trial(values: Record<string, number>) {
        const value = values[input]
        if (!Number.isInteger(value) || value < minimum || value > maximum || Object.keys(values).length !== 1)
          throw new RangeError(input + ' 需要 ' + minimum + ' 到 ' + maximum + ' 之间的整数')
        return Object.fromEntries(Object.entries(source.columns).map(([key, column]) => [key, column[value - minimum]]))
      },
    }
  } }
}

const snapshotAttribute = 'data-guoling-workbook-snapshot'

/** A returned standalone source may already include our snapshot. A new
 * binding supersedes it, including cells no longer open to readers. */
function withoutSnapshot(html: string) {
  if (!html.includes(snapshotAttribute)) return html
  const { tokens } = scanHtmlSource(html)
  const previous = tokens.findIndex(token => token.kind === 'start-tag' && token.name === 'script' &&
    token.attributes?.some(attr => attr.name === snapshotAttribute))
  if (previous < 0) return html
  const end = tokens[previous + (tokens[previous + 1]?.kind === 'raw-text' ? 2 : 1)]
  return end?.kind === 'end-tag' && end.name === 'script'
    ? html.slice(0, tokens[previous]!.span.start) + html.slice(end.span.end) : html
}

function injectReadings(source: string, values: Readings, portable = false) {
  const html = withoutSnapshot(source)
  const script = (portable ? '<script ' + snapshotAttribute + '>' : '<script>') +
    'window.workbook=(' + openWorkbook.toString() + ')(' + JSON.stringify(values).replaceAll('<', '\\u003c') + ');</script>'
  const { tokens } = scanHtmlSource(html)
  // Keep the charset declaration within the browser's initial bytes. Insert
  // before any authored scripts, even when the HTML omits its head tags.
  let at = 0
  for (const token of tokens) {
    if (token.kind === 'comment' || token.kind === 'doctype' ||
      token.kind === 'text' && !html.slice(token.span.start, token.span.end).trim() ||
      token.kind === 'start-tag' && ['html', 'head', 'meta', 'base'].includes(token.name!)) at = token.span.end
    else break
  }
  return html.slice(0, at) + script + html.slice(at)
}

export function portableWorkbookHtml(html: string, readings: string) {
  const values = JSON.parse(readings)
  if (values.error) return { html: withoutSnapshot(html), notice: '工作表联动需要修复，已保留源码，无法带出当前读数。' }
  return { html: injectReadings(html, values, true),
    notice: '源码附带当前已开放读数和试算结果的快照，不含工作簿原件。继续联动原表请使用 GLX。' }
}

/** Retain the original program as written. Inject the same data only on the way
 * to a running document or a delivery copy. No archive paths or Office bytes. */
export function projectWorkbookRuntime(instance: ComponentInstance): ComponentInstance {
  const readings = instance.authoring?.workbookProgram?.values ?? instance.authoring?.workbookSnapshot
  if (!readings && !instance.authoring?.workbook && !instance.authoring?.officeView &&
    !instance.authoring?.designView && !instance.authoring?.programLink && !instance.authoring?.programOriginal) return instance
  const { workbook: _view, workbookProgram: _program, workbookSnapshot: _snapshot, officeView: _office, designView: _design,
    programLink: _source, programOriginal: _folder, ...authoring } = instance.authoring!
  const result = { ...instance, authoring }
  const data = instance.data
  if (!readings || !data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return result
  const values = JSON.parse(readings)
  if (values.error) {
    const message = String(values.error).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    result.data = { ...data, html: '<p role="alert">工作表联动需要修复。' + message + '</p>' }
    return result
  }
  result.data = { ...data, html: injectReadings(data.html, values) }
  return result
}
