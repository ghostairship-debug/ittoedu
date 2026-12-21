import { programWorkbooks, type ComponentInstance } from '../contracts/component-platform/project'
import { programScriptEntries } from '../../components/web/moduleGraph'
import { hasWebContentData } from '../../components/web/sourcePreparation'
import { linkedProgramNumbers } from '../html/programDataRows'
import { scanHtmlSource } from '../html/htmlSourceScanner'
import { property, scripts, string, syntax } from '../html/programRouteSyntax'

type Sheet = { name: string; originalName?: string; cells: Record<string, unknown> }
type Trial = { input: string; minimum: number; maximum: number; original: number; columns: Record<string, string[]> }
type SheetReadings = Sheet & (Trial | { input?: undefined })
type Readings = SheetReadings & { additional?: SheetReadings[] }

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

function unpack({ additional = [], ...first }: Readings): SheetReadings[] {
  return [first, ...additional]
}

function pack([first, ...additional]: SheetReadings[]): string {
  return JSON.stringify(additional.length ? { ...first, additional } : first)
}

const sheetNames = (sheet: Sheet) => sheet.originalName ? [sheet.name, sheet.originalName] : [sheet.name]

export function workbookHasSheet(values: string, name: string) {
  return unpack(JSON.parse(values)).some(sheet => sheetNames(sheet).includes(name))
}

function remainingSheets(snapshot: string | undefined, names: Set<string>) {
  return snapshot ? unpack(JSON.parse(snapshot)).filter(sheet => !sheetNames(sheet).some(name => names.has(name))) : []
}

/** Remove replaced frozen sheets on rebind so a later rename cannot revive them. */
export function remainingWorkbookSnapshot(snapshot: string | undefined, values: string): string | undefined {
  if (!snapshot) return
  const kept = remainingSheets(snapshot, new Set(unpack(JSON.parse(values)).flatMap(sheetNames)))
  return kept.length ? pack(kept) : undefined
}

function withoutHistory(values: string) {
  if (!values.includes('"pending":')) return values
  const { pending, ...current } = JSON.parse(values)
  return pending && !current.error ? JSON.stringify(current) : values
}

export function freezeWorkbookReadings(snapshot: string | undefined, values: string): string {
  values = withoutHistory(values)
  if (!snapshot) return values
  const sheets = unpack(JSON.parse(values))
  return pack([...sheets, ...remainingSheets(snapshot, new Set(sheets.flatMap(sheetNames)))])
}

/** Merge only the published cells and trial outputs. A page addresses sheets by
 * name, so two different workbooks cannot claim the same name or alias. */
export function workbookReadings(authoring: ComponentInstance['authoring']): string | undefined {
  const snapshot = authoring?.workbookSnapshot
  if (!authoring?.workbookProgram) return snapshot
  if (!authoring.workbookProgram.others?.length && !snapshot) return withoutHistory(authoring.workbookProgram.values)
  const names = new Set<string>(), sheets: SheetReadings[] = []
  for (const link of programWorkbooks(authoring)) {
    const values = JSON.parse(withoutHistory(link.values))
    if (values.error) return link.values
    const group = unpack(values)
    for (const name of new Set(group.flatMap(sheetNames))) {
      if (names.has(name)) return JSON.stringify({ error: '多本工作簿共用工作表名「' + name + '」，请检查表名和原表名。' })
      names.add(name)
    }
    sheets.push(...group)
  }
  return pack([...sheets, ...remainingSheets(snapshot, names)])
}

/** Re-evaluate against today's program. A hand edit can replace the linked
 * number with code that handles null, without another workbook edit. */
export function programWorkbookReadings(instance: ComponentInstance) {
  const { data, authoring } = instance
  const readings = workbookReadings(authoring)
  if (!readings || !hasWebContentData(data)) return readings
  const values = JSON.parse(readings)
  if (values.error) return readings
  const sheets = unpack(values)
  const blank = (value: unknown) => value === null || value === ''
  if (!sheets.some(sheet => Object.values(sheet.cells).some(blank))) return readings
  const issues = new Set<string>()
  for (const { sheet, cell } of linkedProgramNumbers(data.html, programScriptEntries(data))) {
    const source = sheets.find(item => item.originalName === sheet) ?? sheets.find(item => item.name === sheet)
    const key = cell.toUpperCase().replaceAll('$', '')
    if (!source || !blank(source.cells[key])) continue
    const name = source.originalName ?? source.name
    let message = workbookAddress(name, key) + ' 数字待填'
    for (const link of programWorkbooks(authoring)) {
      const ref = workbookAddress(name, key, link.sheetAlias ?? link.sheet)
      const address = link.read.find(item => (link.aliases?.[item] ?? item) === ref)
      if (!address) continue
      const current = splitWorkbookAddress(address, link.sheet)
      const last = JSON.parse(link.values).pending?.[ref], at = link.calculatedAt?.[ref]
      message = workbookAddress(current.sheet, current.cell) + ' 数字待填'
      if (last != null) message += '（上次读数 ' + last + '，' + (at ? '上次更新 ' + at : '上次时间未记录') + '）'
      break
    }
    issues.add(message)
  }
  return issues.size ? JSON.stringify({ ...values, error: [...issues].join('。') }) : readings
}

/** Executed in the Web document itself. It receives only the declared, visible outputs. */
function openWorkbook(source: Readings) {
  return { sheet(name: string) {
    const sheets: SheetReadings[] = [source, ...(source.additional ?? [])]
    const current = sheets.find(item => item.originalName === name) ?? sheets.find(item => item.name === name)
    if (!current) throw new Error('没有关联工作表 ' + name)
    const reader = {
      cell(ref: string) {
        const key = ref.toUpperCase().replaceAll('$', '')
        if (!Object.hasOwn(current.cells, key)) throw new Error('当前作品没有开放单元格 ' + key)
        return current.cells[key]
      },
    }
    if (current.input === undefined) return reader
    const { minimum, maximum, original, input, columns } = current
    return { ...reader, minimum, maximum, original, input,
      trial(values: Record<string, number>) {
        const value = values[input]
        if (!Number.isInteger(value) || value < minimum || value > maximum || Object.keys(values).length !== 1)
          throw new RangeError(input + ' 需要 ' + minimum + ' 到 ' + maximum + ' 之间的整数')
        return Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, column[value - minimum]]))
      },
    }
  } }
}

const snapshotAttribute = 'data-guoling-workbook-snapshot'

/** A returned standalone source may already include our snapshot. A new
 * binding supersedes it, including cells no longer open to readers. */
function snapshotSpan(html: string) {
  if (!html.includes(snapshotAttribute)) return
  const { tokens } = scanHtmlSource(html)
  const previous = tokens.findIndex(token => token.kind === 'start-tag' && token.name === 'script' &&
    token.attributes?.some(attr => attr.name === snapshotAttribute))
  if (previous < 0) return
  const end = tokens[previous + (tokens[previous + 1]?.kind === 'raw-text' ? 2 : 1)]
  return end?.kind === 'end-tag' && end.name === 'script'
    ? { start: tokens[previous]!.span.start, end: end.span.end } : undefined
}

function withoutSnapshot(html: string) {
  const span = snapshotSpan(html)
  return span ? html.slice(0, span.start) + html.slice(span.end) : html
}

/** A generated script can share a line with the first authored tag.
 * Never splice its fragments into that tag when the local copy has no script. */
export function workbookMergeCopies(base: string, local: string, incoming: string) {
  const a = snapshotSpan(base)
  if (a && !snapshotSpan(local)) {
    const b = snapshotSpan(incoming)
    return {
      original: base.slice(0, a.start) + base.slice(a.end),
      revised: b ? incoming.slice(0, b.start) + incoming.slice(b.end) : incoming,
      changedSnapshot: !!b && base.slice(a.start, a.end) !== incoming.slice(b.start, b.end),
    }
  }
  return { original: base, revised: incoming, changedSnapshot: false }
}

/** Only an unclaimed sibling may stand for the projection. Imported data
 * files already belong to the source directory and its resource bindings. */
export function workbookProjectionPath(entry: string, files: readonly string[]) {
  const path = entry.slice(0, entry.lastIndexOf('/') + 1) + 'workbook.json'
  return files.some(file => file.toLowerCase() === path.toLowerCase()) ? undefined : path
}

export function workbookDataFile(html: string, modules: unknown, entry: string, files: string[]) {
  const path = workbookProjectionPath(entry, files)
  if (!path) return
  const sources = modules && typeof modules === 'object' ? Object.values(modules).filter((v): v is string => typeof v === 'string') : []
  if (![html, ...sources].some(code => code.includes('workbook.json'))) return
  const source = withoutSnapshot(html)
  const inputs = [...scripts(source).inputs, ...sources.flatMap(code => scripts(code, 'module').inputs)]
  const tree = syntax(inputs)
  let requested = false, legacy = false
  for (const node of tree.nodes) {
    if (node.type === 'Identifier' && node.name === 'workbook' && !tree.ref(node)) {
      const parent = tree.parent(node)
      if (!(parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
        !(parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)) legacy = true
    }
    if (node.type === 'MemberExpression' && property(node.property, node.computed) === 'workbook' &&
      node.object.type === 'Identifier' && ['window', 'self', 'globalThis'].includes(node.object.name) && !tree.ref(node.object)) legacy = true
    if (node.type !== 'CallExpression' || node.arguments.length !== 1) continue
    const arg = string(node.arguments[0])
    if (arg !== './workbook.json' && arg !== 'workbook.json') continue
    const callee = node.callee
    if (callee.type === 'Identifier' && callee.name === 'fetch' && !tree.ref(callee) ||
        callee.type === 'MemberExpression' && property(callee.property, callee.computed) === 'fetch' &&
        callee.object.type === 'Identifier' && ['window', 'self', 'globalThis'].includes(callee.object.name) && !tree.ref(callee.object))
      requested = true
  }
  if (requested) return { path, legacy, source }
}

/** In a single document leave authored literals intact for later source
 * merges. The API and the local response share one adopted snapshot. */
function serveWorkbook(values: Readings) {
  const fetch = window.fetch.bind(window)
  window.fetch = (input, init) => {
    if ((input === './workbook.json' || input === 'workbook.json') && init === undefined)
      return Promise.resolve(new Response(JSON.stringify(values), { headers: { 'Content-Type': 'application/json' } }))
    return fetch(input, init)
  }
}

function injectReadings(source: string, values: Readings, portable = false, dataFile = false) {
  const html = withoutSnapshot(source)
  const open = 'window.workbook=(' + openWorkbook.toString() + ')'
  const setup = dataFile ? '(function(values){' + open + '(values);(' + serveWorkbook.toString() + ')(values)})' : open
  const script = (portable ? '<script ' + snapshotAttribute + (dataFile ? '="workbook.json"' : '') + '>' : '<script>') +
    setup + '(' + JSON.stringify(values).replaceAll('<', '\\u003c') + ');</script>'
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

export function portableWorkbookHtml(html: string, readings: string, dataFile = false, standalone = false) {
  const values = JSON.parse(readings)
  // A standalone page would otherwise run its original fallback and report
  // a result computed from a different batch. Editable folders retain source.
  if (values.error && standalone) return { html: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    unavailableWorkbookHtml(values),
    notice: '当前网页仅显示待更新提示和可用读数，原程序保留在工程中。' + values.error }
  if (values.error) return { html: withoutSnapshot(html), notice: '工作表联动需要修复，已保留源码，无法带出当前读数。' + values.error }
  return { html: injectReadings(html, values, true, dataFile),
    notice: '源码附带当前已开放读数和试算结果的快照，不含工作簿原件。继续联动原表请使用 GLX。' }
}

/** An arbitrary script can coerce a missing number into a successful decision.
 * Do not pass history to it. Keep the current, explicitly shared readings
 * visible while this particular program needs repair. */
function unavailableWorkbookHtml(values: Readings & { error: string }) {
  const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const alert = '<p role="alert">工作表读数待更新。' + escape(String(values.error)) + '</p>'
  if (!values.cells) return alert
  const readings = unpack(values).flatMap(sheet => Object.entries(sheet.cells)
    .filter(([, value]) => value != null && value !== '')
    .map(([cell, value]) => escape(workbookAddress(sheet.originalName ?? sheet.name, cell)) + '　' + escape(String(value))))
  return alert + (readings.length ? '<p>网页当前可用读数</p><p>' + readings.join('<br>') + '</p>' : '')
}

/** Retain the original program as written. Inject the same data only on the way
 * to a running document or a delivery copy. No archive paths or Office bytes. */
export function projectWorkbookRuntime(instance: ComponentInstance): ComponentInstance {
  const readings = programWorkbookReadings(instance)
  const fields = Object.entries(instance.authoring?.records ?? {}).filter(([, record]) => record.workbookField)
  if (!fields.length && !readings && !instance.authoring?.workbook && !instance.authoring?.officeView &&
    !instance.authoring?.designView && !instance.authoring?.programLink && !instance.authoring?.programView && !instance.authoring?.programOriginal) return instance
  const { workbook: _view, workbookProgram: _program, workbookSnapshot: _snapshot, officeView: _office, designView: _design,
    programLink: _source, programView: _programView, programOriginal: _folder, ...authoring } = instance.authoring!
  if (fields.length) {
    authoring.records = { ...authoring.records }
    for (const [key, { workbookField: _field, ...record }] of fields) authoring.records[key] = record
  }
  const result = { ...instance, authoring }
  const data = instance.data
  if (!readings || !data || typeof data !== 'object' || Array.isArray(data) || typeof data.html !== 'string') return result
  const values = JSON.parse(readings)
  if (values.error) {
    result.data = { ...data, html: unavailableWorkbookHtml(values) }
    return result
  }
  const file = workbookDataFile(data.html, data.modules, _folder?.entry ?? 'index.html', _folder?.files.map(file => file.path) ?? [])
  result.data = { ...data, html: injectReadings(data.html, values, false, !!file) }
  return result
}
