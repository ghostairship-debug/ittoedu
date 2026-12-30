import { nanoid } from 'nanoid'
import type { LinkageProjectSnapshot as Model, LinkagePlanOperation, EmbeddedSourceAddress, WorkspaceSourceLink,
  WorkbookView, WorkbookProgram, WorkbookProgramSelection } from './model'
import { LinkageConflictError, originalReads, replaceOriginal } from './model'
import { displayCell, readCellEntry } from '../../../shared/workbench/officeCellValue'
import { shiftEmbeddedWorkbookRef, shiftEmbeddedWorkbookSelection, type WorkbookReferenceChange, type EmbeddedWorkbookRequest, type EmbeddedWorkbookResult } from '../../../shared/workbench/embeddedWorkbook'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { sameWorkbookMoves, structuralWorkbookEdits, workbookMovesBetween,
  type WorkbookChanges, type WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { xlsxTrialInputs, xlsxTrialOutputs, type XlsxTrialSelection } from '../../../shared/workbench/xlsxTrialSeries'
import { cellName, position } from '../../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { adoptSource, insertedSourceLink, planSourceLink, requireUsedOriginal, sourceEdits, usedOriginalIds,
  type SourceLinkInput, type SourceRevision } from './sourceLink'
import { planWorkbookFields, type OfficeProjection } from './officeFields'
import { planDesignWorkbookFields, type DesignProjection } from './designFields'
import { refreshWebTextFields, webWorkbookFields } from './textFields'

type WorkbookSnapshot = EmbeddedWorkbookResult['snapshot']
export type WorkbookRunner = (request: EmbeddedWorkbookRequest) => Promise<EmbeddedWorkbookResult>
export interface WorkbookSourceOptions {
  bytes?: Uint8Array; name?: string; assetId?: string
  workspaceLink?: WorkspaceSourceLink
  workbookMoves?: WorkbookStructureEdit[]
}

export function embeddedSource(model: Model, address: EmbeddedSourceAddress) {
  const placement = typeof address === 'string' ? model.placements[address] : undefined
  const id = typeof address === 'string' ? (placement?.workbook ?? placement?.programs?.[0])?.assetId
    : requireUsedOriginal(model, address.assetId)
  if (!id) throw new Error('原位置的工作簿已移除。')
  const asset = model.assets[id], bytes = model.bytes[id]
  if (!asset || !bytes || typeof address !== 'string' && !asset.workbookVersion) throw new Error('工程缺少内嵌工作簿原件。')
  return { id, bytes, name: asset.filename ?? '工作簿.xlsx' }
}

export function visibleSheet(snapshot: Pick<WorkbookSnapshot, 'inspection'>, name: string) {
  const sheet = snapshot.inspection.sheets.find(item => item.name === name && !item.state)
  if (!sheet) throw new Error('找不到可见工作表 ' + name)
  return sheet
}

const hidden = (sheet: Worksheet, column: number) => sheet.hiddenColumns?.some(col => column >= col.min && column <= col.max)
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const color = (value?: string) => value && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined

/** A placement contains a lightweight visible crop. The XLSX remains the only editable grid. */
export function workbookViewHtml(snapshot: Pick<WorkbookSnapshot, 'inspection'>, view: Pick<WorkbookView, 'sheet' | 'range'>) {
  const sheet = visibleSheet(snapshot, view.sheet), area = parseXlsxSelectionRange(view.range)
  const cells = new Map(sheet.cells.map(cell => [cell.cell, cell]))
  const rows: string[] = [], columns: number[] = []
  for (let column = area.first.column; column <= area.last.column; column++) if (!hidden(sheet, column)) columns.push(column)
  if (!columns.length || (area.last.row - area.first.row + 1) * columns.length > 100000)
    throw new Error('请选择可见的局部表格范围，完整工作簿可双击编辑。')
  const hiddenRows = new Set(sheet.hiddenRows)
  for (let row = area.first.row; row <= area.last.row; row++) {
    if (hiddenRows.has(row)) continue
    rows.push('<tr>' + columns.map(column => {
      const ref = cellName({ row, column }), cell = cells.get(ref)
      const style = cell?.style, conditional = cell?.conditionalStyle
      const css = [
        style?.bold && 'font-weight:700', style?.italic && 'font-style:italic',
        style?.horizontal && 'text-align:' + style.horizontal,
        color(conditional?.background ?? style?.background) && 'background:' + (conditional?.background ?? style?.background),
        color(conditional?.color ?? style?.color) && 'color:' + (conditional?.color ?? style?.color),
      ].filter(Boolean).join(';')
      return '<td data-cell="' + ref + '"' + (css ? ' style="' + css + '"' : '') + '>' +
        escape(cell?.formula && cell.value == null ? '待更新' : String(cell?.display ?? cell?.value ?? '')) + '</td>'
    }).join('') + '</tr>')
  }
  if (!rows.length) throw new Error('所选行均已隐藏，请调整显示范围。')
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>' +
    'html,body,table{width:100%;height:100%;margin:0}body{background:white;color:#203f39;font:clamp(12px,3.35vw,18px)/1.35 system-ui,sans-serif}' +
    'table{border-collapse:collapse;table-layout:fixed;text-align:center}td{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid #c7ded4;padding:3px}' +
    'tr:nth-child(even){background:#f2f8f3}tr:first-child{background:#dceee1;font-weight:600}</style></head>' +
    '<body><table data-embedded-workbook-view><tbody>' + rows.join('') + '</tbody></table></body></html>'
}

/** The canvas and its editor hit test must use the same cell geometry.
 * A sparse sheet may have only a handful of cells a million rows apart. */
export function workbookSheetHtml(snapshot: Pick<WorkbookSnapshot, 'inspection'>, sheet: Worksheet) {
  let row = 1, column = 1
  for (const entry of sheet.cells) {
    const p = position(entry.cell)
    if (p) { row = Math.max(row, p.row); column = Math.max(column, p.column) }
  }
  if (row * column <= 100000)
    return workbookViewHtml(snapshot, { sheet: sheet.name, range: 'A1:' + cellName({ row, column }) })
  return '<!doctype html><meta charset="utf-8"><table>' + sheet.cells.map(entry => {
    const value = displayCell(sheet, entry)
    const p = position(entry.cell)
    if (!p || !value) return ''
    const cell = cellName(p)
    return '<tr><th data-cell="' + cell + '">' + cell + '</th><td data-cell="' + cell + '">' + escape(value) + '</td></tr>'
  }).join('') + '</table>'
}

export function defaultRange(sheet: Worksheet) {
  let row = 3, column = 3
  for (const cell of sheet.cells) {
    const at = position(cell.cell)
    if (at) { row = Math.max(row, at.row); column = Math.max(column, at.column) }
  }
  return 'A1:' + cellName({ row: Math.min(12, row), column: Math.min(8, column) })
}

export async function prepareWorkbook({ assets, bytes }: Model, options: WorkbookSourceOptions, run: WorkbookRunner, selection?: XlsxTrialSelection) {
  const id = options.assetId ?? 'xlsx_' + nanoid()
  const existing = options.assetId && assets[id]
  if (options.assetId && (!existing || !existing.workbookVersion || !bytes[id])) throw new Error('要复用的工作簿已移除。')
  const name = (existing && existing.filename) || options.name || '工作簿.xlsx'
  const result = await run({ id, name, bytes: existing ? bytes[id] : options.bytes, selection })
  const { snapshot } = result
  const edits: LinkagePlanOperation[] = []
  const origin = options.workspaceLink?.embedded && options.workbookMoves?.length
    ? { ...options, workspaceLink: { ...options.workspaceLink, workbookBase: { moves: options.workbookMoves, localCount: 0 } } }
    : options
  if (!existing) edits.push({ kind: 'add', bytes: snapshot.bytes, asset: { id, filename: name,
    ...insertedSourceLink(origin, snapshot.binding.fileVersion, 'xlsx', path => /\.xlsx$/i.test(path)),
    workbookVersion: snapshot.binding.fileVersion, path: 'workbooks/' + id + '.xlsx', byteLength: snapshot.bytes.byteLength,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } })
  return { id, name, result, edits }
}

/** Only the A1 coordinate is case-insensitive. Keep the spelling of worksheet names. */
function splitWorkbookAddress(ref: string, primary: string) {
  const boundary = ref.lastIndexOf('!')
  const name = boundary < 0 ? primary : ref.slice(0, boundary).trim()
  const sheet = boundary >= 0 && name.startsWith("'") && name.endsWith("'")
    ? name.slice(1, -1).replaceAll("''", "'") : name
  return { sheet, cell: ref.slice(boundary + 1).trim().replaceAll('$', '').toUpperCase() }
}

function workbookAddress(sheet: string, cell: string, primary?: string) {
  if (sheet === primary) return cell
  const name = /[\s,，、!']/.test(sheet) ? "'" + sheet.replaceAll("'", "''") + "'" : sheet
  return name + '!' + cell
}

function normalizeWorkbookAddress(ref: string, primary: string) {
  const { sheet, cell } = splitWorkbookAddress(ref, primary)
  return workbookAddress(sheet, cell, primary)
}

export async function planWorkbookView(model: Model, instanceId: string, view: Pick<WorkbookView, 'sheet' | 'range'>,
  run: WorkbookRunner): Promise<LinkagePlanOperation[]> {
  const source = embeddedSource(model, instanceId)
  const { snapshot } = await run(source)
  return [{ kind: 'workbook', placement: model.placements[instanceId], reads: originalReads(model, source.id),
    view: { assetId: source.id, sheet: view.sheet, range: view.range }, html: workbookViewHtml(snapshot, view) }]
}

function programValues(link: WorkbookProgram, result: EmbeddedWorkbookResult, previous?: WorkbookProgram) {
  const { snapshot, series } = result
  const primary = visibleSheet(snapshot, link.sheet)
  const originalName = (address: string) => link.aliases?.[address] ?? address
  const prior = previous?.values ? JSON.parse(previous.values) : undefined
  const priorSheets: Array<{ name: string; originalName?: string; cells: Record<string, unknown> }> =
    prior?.cells ? [prior, ...prior.additional ?? []] : []
  const pending: Record<string, unknown> = {}
  const notices: string[] = []
  const calculatedAt: Record<string, string> = {}
  const now = new Date().toISOString()
  function mark(key: string, changed: boolean) {
    const at = changed ? now : previous?.calculatedAt?.[key]
    if (at) calculatedAt[key] = at
    return at ? '上次更新 ' + at : '上次时间未记录'
  }
  const refs = new Set(link.read)
  if (link.input !== undefined) refs.add(link.input)
  const cells: Record<string, unknown> = {}
  const additional = new Map<string, { name: string; originalName?: string; cells: Record<string, unknown> }>()
  for (const ref of refs) {
    const address = splitWorkbookAddress(ref, link.sheet)
    const sheet = address.sheet === link.sheet ? primary : visibleSheet(snapshot, address.sheet)
    const at = position(address.cell)
    if (!at || hidden(sheet, at.column) || sheet.hiddenRows?.includes(at.row))
      throw new Error('无法开放隐藏或无效的单元格 ' + ref)
    const key = originalName(ref)
    const original = splitWorkbookAddress(key, link.sheetAlias ?? link.sheet)
    let target = cells
    if (sheet !== primary) {
      let group = additional.get(sheet.name)
      if (!group) {
        group = { name: sheet.name, cells: {} }
        additional.set(sheet.name, group)
      }
      if (original.sheet !== sheet.name) group.originalName = original.sheet
      target = group.cells
    }
    if (Object.hasOwn(target, original.cell) || Object.hasOwn(pending, key)) throw new Error('插入或移动行列后，两格共用了网页原地址 ' + key + '，请只保留其中一格。')
    const entry = sheet.cells.find(item => item.cell === address.cell)
    const before = priorSheets.find(item => (item.originalName ?? item.name) === original.sheet)?.cells[original.cell]
    if (entry?.formula && entry.value == null) {
      const last = before ?? prior?.pending?.[key]
      pending[key] = last ?? null
      const at = mark(key, false)
      const alias = original.sheet === sheet.name && original.cell === address.cell ? '' :
        '（网页 ' + workbookAddress(original.sheet, original.cell) + '）'
      notices.push('原表 ' + workbookAddress(sheet.name, address.cell) + alias + ' 待更新' +
        (last == null ? '（暂无有效结果）' : '（上次结果 ' + last + '，' + at + '）'))
      continue
    }
    // A blank is a real API value. History belongs to the author, never to
    // the calculation. The current page decides whether it needs a number.
    const last = before ?? prior?.pending?.[key]
    const value = entry?.value ?? null
    if ((value == null || value === '') && typeof last === 'number') {
      pending[key] = last
      mark(key, false)
    }
    target[original.cell] = value
    if (entry?.formula || typeof value === 'number') mark(key, before !== value)
  }
  const readings = { name: link.sheet, originalName: link.sheetAlias, cells,
    ...(additional.size && { additional: [...additional.values()] }) }
  const names = new Set<string>()
  for (const item of [readings, ...additional.values()]) {
    const name = item.originalName ?? item.name
    if (names.has(name)) throw new Error('两张表共用了网页原表名 ' + name + '，请确认要读取的工作表。')
    names.add(name)
  }
  let trial
  if (link.input !== undefined) {
    if (series) {
      const columns = Object.fromEntries(series.cells.map(col => [originalName(col.cell), col.values]))
      trial = { columns, input: originalName(link.input), minimum: series.minimum, maximum: series.maximum, original: series.original }
      mark('trial', !prior?.columns || JSON.stringify(prior.columns) !== JSON.stringify(columns) ||
        prior.minimum !== series.minimum || prior.maximum !== series.maximum || prior.original !== series.original)
    } else {
      const message = result.trialError || '当前工作簿无法按此范围试算。'
      if (!previous || !prior?.columns && !prior?.lastTrial) throw new Error(message)
      const history = prior.lastTrial ?? prior
      const { input, minimum, maximum, original } = history
      if (input !== originalName(link.input) || !xlsxTrialInputs(primary).some(item => item.input === link.input))
        throw new Error(message)
      const visible = new Set(xlsxTrialOutputs(primary, link.input, link.range).map(item => originalName(item.cell)))
      const columns = Object.fromEntries(Object.entries(history.columns as Record<string, string[]>).filter(([ref]) => visible.has(ref)))
      const sources = new Map(Object.entries(link.aliases ?? {}).map(([source, alias]) => [alias, source]))
      const last = Object.entries(columns).filter(([ref]) => ref !== input)
        .map(([ref, values]) => (sources.get(ref) ?? ref) + ' = ' + values[original - minimum])
      if (!last.length) throw new Error(message)
      trial = { lastTrial: { columns, input, minimum, maximum, original } }
      notices.push('原表 ' + workbookAddress(link.sheet, link.range) + ' 试算待更新（' + mark('trial', false) + '）。' + message +
        ' 上次试算按原表地址显示，' + link.input + ' = ' + original + ' 时，' + last.join('、') + '。历史结果不代表当前判断。')
    }
  }
  return { values: JSON.stringify({ ...readings, ...trial, ...(Object.keys(pending).length && { pending }),
    ...(notices.length && { error: notices.join('。') }) }),
    calculatedAt: Object.keys(calculatedAt).length ? calculatedAt : undefined }
}

function trialSelection(link: WorkbookProgramSelection): XlsxTrialSelection | undefined {
  if (link.input === undefined) return
  return { sheet: link.sheet, input: link.input.toUpperCase(), range: link.range.toUpperCase() }
}

/** The program host owns its serialized readout and frozen-sheet format. */
export interface ProgramReadings {
  canBind: (id: string) => boolean
  validate: (links: WorkbookProgram[]) => void
  hasSheet: (values: string, sheet: string) => boolean
  remaining: (snapshot: string | undefined, values: string) => string | undefined
  freeze: (snapshot: string | undefined, values: string) => string
}

/** A program can be the only consumer. Keep the editable XLSX and its
 * selected readings together without putting a grid on the reader page. */
export type ProgramSource = { assetId: string } | { name: string; bytes: Uint8Array; workspaceLink?: WorkbookSourceOptions['workspaceLink'] }
export async function planProgramWorkbook(model: Model, runtime: ProgramReadings, source: ProgramSource, programId: string,
  selection: WorkbookProgramSelection, read: string[], run: WorkbookRunner, append = false): Promise<LinkagePlanOperation[]> {
  return (await prepareProgramWorkbook(model, runtime, source, programId, selection, read, run, append)).edits
}

/** Add exactly the requested cell without replacing other published readings
 * or a trial. The source expression addresses the same alias as the player. */
export async function planProgramCell(model: Model, runtime: ProgramReadings, programId: string, cell: { assetId: string; sheet: string; cell: string },
  version: string, run: WorkbookRunner) {
  const { assetId, sheet } = cell
  const placement = model.placements[programId]
  if (placement?.workbookSnapshot && runtime.hasSheet(placement.workbookSnapshot, sheet))
    throw new Error('网页正在使用「' + sheet + '」的读数快照。单格关联会替换这张表的旧读数，请在“向网页提供 Excel 数据”中核对并重新关联。')
  const old = (placement?.programs ?? []).find(item => item.assetId === assetId)
  const ref = workbookAddress(sheet, cell.cell, old?.sheet ?? sheet)
  const { edits, link, snapshot } = await prepareProgramWorkbook(model, runtime, { assetId }, programId, old ?? { sheet },
    [...old?.read ?? [], ref], run, true)
  if (snapshot.binding.fileVersion !== version) throw new Error('工作簿已改变，请重新选取单元格。')
  const tab = visibleSheet(snapshot, sheet)
  const entry = tab.cells.find(item => item.cell === cell.cell)
  readCellEntry(tab, entry)
  const value = entry?.value
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('请选择有数字或文字的单元格。')
  const reading = splitWorkbookAddress(link.aliases?.[ref] ?? ref, link.sheetAlias ?? link.sheet)
  return { edits, reading, value }
}

async function prepareProgramWorkbook(model: Model, runtime: ProgramReadings, source: ProgramSource, programId: string,
  selection: WorkbookProgramSelection, read: string[], run: WorkbookRunner, append: boolean) {
  const program = model.placements[programId]
  if (!program || !runtime.canBind(programId)) throw new Error('请选择要联动的 HTML 程序。')
  const current = program.programs ?? []
  const trial = trialSelection(selection)
  if (!trial && !read.length) throw new Error('请至少选择一个供网页读取的单元格。')
  const { id, edits, result } = await prepareWorkbook(model, source, run, trial)
  const previous = current.find(item => item.assetId === id)
  const same = previous && previous.sheet === selection.sheet
  const link: WorkbookProgram = { assetId: id, ...(trial ?? { sheet: selection.sheet }),
    read: [...new Set(read.map(ref => normalizeWorkbookAddress(ref, selection.sheet)))],
    ...(same && previous.aliases && { aliases: previous.aliases }),
    ...(same && previous.sheetAlias && { sheetAlias: previous.sheetAlias }), values: '' }
  const sameSelection = same && previous.input === link.input && previous.range === link.range
  Object.assign(link, programValues(link, result, sameSelection ? previous : undefined))
  const links = previous ? current.map(item => item === previous ? link : item) : append ? [...current, link] : [link]
  if (links.length > 1) runtime.validate(links)
  const reads = 'assetId' in source ? originalReads(model, id) : undefined
  if (program.workbookSnapshot) {
    const workbookSnapshot = previous || append ? runtime.remaining(program.workbookSnapshot, link.values) : undefined
    edits.push({ kind: 'program', placement: program, programs: links, workbookSnapshot, reads })
  } else edits.push({ kind: 'program', placement: program, programs: links, reads })
  return { edits, link, snapshot: result.snapshot }
}

/** Freeze only what the program could already read. Its HTML and source folder stay editable. */
export function planWorkbookUnbinding(model: Model, runtime: ProgramReadings, address: EmbeddedSourceAddress, programId: string): LinkagePlanOperation[] {
  const source = embeddedSource(model, address)
  const placement = model.placements[programId]
  const links = placement?.programs ?? []
  const link = links.find(item => item.assetId === source.id)
  if (!link) throw new Error('这段网页已不再关联所选工作簿。')
  if (JSON.parse(link.values).error) throw new Error('当前读数不可用，请先修复工作簿联动再保留读数。')
  const workbookSnapshot = runtime.freeze(placement?.workbookSnapshot, link.values)
  return [{ kind: 'program', placement, programs: links.filter(item => item !== link), workbookSnapshot,
    reads: originalReads(model, source.id) }]
}

function trialOutputRefs(link: WorkbookProgram) {
  const current = new Map(Object.entries(link.aliases ?? {}).map(([ref, name]) => [name, ref]))
  const prior = JSON.parse(link.values)
  return Object.keys(prior.columns ?? prior.lastTrial?.columns ?? {}).map(key => current.get(key) ?? key)
}

export function shiftProgram(link: WorkbookProgram, content: WorkbookReferenceChange): WorkbookProgram {
  const primary = shiftEmbeddedWorkbookRef({ sheet: link.sheet, range: '' }, content)
  if (!primary) {
    const first = link.input ?? link.read.find(key => splitWorkbookAddress(key, link.sheet).sheet === link.sheet)
    throw new Error('已删除程序联动的主工作表「' + link.sheet + '」。' + (first ? '请核对引用 ' + first + '。' : ''))
  }
  const { sheet } = primary
  const aliases: Record<string, string> = {}
  const shift = (range: string) => {
    const address = splitWorkbookAddress(range, link.sheet)
    const next = shiftEmbeddedWorkbookRef({ sheet: address.sheet, range: address.cell }, content)
    if (!next) throw new Error('程序引用的单元格 ' + range + ' 已删除。')
    const current = address.sheet === link.sheet ? next.range : workbookAddress(next.sheet, next.range)
    const original = link.aliases?.[range] ?? range
    if (original !== current) aliases[current] = original
    return current
  }
  const read = link.read.map(shift)
  const next = { ...link, read, aliases }
  if (next.input !== undefined) {
    const selection = shiftEmbeddedWorkbookSelection(next, content)
    if (!selection) throw new Error('已删除联动的工作表、试算输入或输出范围。')
    next.input = shift(next.input)
    next.range = selection.range
    for (const ref of trialOutputRefs(link)) shift(ref)
  }
  next.sheet = sheet
  if (sheet !== link.sheet) next.sheetAlias = link.sheetAlias ?? link.sheet
  return next
}

export type WorkbookLinkInput = SourceLinkInput & { workbookChanges?: WorkbookChanges; workbookMoves?: WorkbookStructureEdit[] }

type Source = ReturnType<typeof embeddedSource>

export type WorkbookProjection = OfficeProjection & { projectDesign?: DesignProjection }
export type ReviewWorkbookReadings = (after: WorkbookSnapshot, readings: Map<string, Set<string>>,
  previous: () => Promise<WorkbookSnapshot>, id: string, path: string, confirmation?: string) => Promise<WorkbookStructureEdit[] | undefined>

/** The caller resolves the selected file or Git version in the active workspace.
 * Nothing in an opened GLX can grant itself disk access or write to its source. */
export async function planWorkbookLink(model: Model, address: EmbeddedSourceAddress, input: WorkbookLinkInput, run: WorkbookRunner, review: ReviewWorkbookReadings,
  host?: WorkbookProjection, report?: (message: string) => void): Promise<LinkagePlanOperation[]> {
  const source = embeddedSource(model, address), asset = model.assets[source.id]
  const change = planSourceLink(asset, source.bytes, input)
  if ('edits' in change) return sourceEdits(model, change.edits)
  const previous = asset.workspaceLink
  const origin = change.link.embedded
  let structure: WorkbookStructureEdit[] | null | undefined
  if (previous && previous.path === change.link.path) {
    if (origin && previous.embedded?.projectId === origin.projectId && previous.embedded.assetId === origin.assetId) {
      // An explicit overwrite also needs to undo local moves before moving
      // readers to the selected saved version, including a pinned one.
      if (previous.version === asset.workbookVersion || change.overwrite || change.version === asset.workbookVersion) {
        const base = previous.workbookBase
        const local = asset.workbookMoves?.slice(base?.localCount ?? 0) ?? []
        structure = workbookMovesBetween([...(base?.moves ?? []), ...local], input.workbookMoves)
      }
    } else if (!origin && !previous.embedded && previous.mode !== 'pinned' && change.link.mode !== 'pinned'
      && previous.version === asset.workbookVersion && change.version && change.version !== previous.version)
      structure = input.workbookChanges?.[previous.version]
  }
  if (structure === null) throw new Error('来源工作簿的结构修改记录不完整，无法定位原引用。已保留当前稿，请核对工作表和单元格。')
  const { edits, notices } = await planWorkbookRevision(model, source, run, { ...change, structure, workbookMoves: input.workbookMoves, review }, host)
  if (notices?.length) report?.(notices.join(' '))
  return edits
}

export async function planEmbeddedWorkbookEdit(model: Model, address: EmbeddedSourceAddress, content: OfficeEditContent, run: WorkbookRunner,
  expectedVersion?: string, host?: WorkbookProjection) {
  return planWorkbookRevision(model, embeddedSource(model, address), run, { content, version: expectedVersion }, host)
}

/** One formal command replaces the source and every dependent projection. No
 * event listener writes follow-up commands or derives facts from drawn text. */
async function planWorkbookRevision(model: Model, source: Source, run: WorkbookRunner,
  change: { content: OfficeEditContent; version?: string } |
    (SourceRevision & { review: ReviewWorkbookReadings; structure?: WorkbookStructureEdit[]; workbookMoves?: WorkbookStructureEdit[] }), host?: WorkbookProjection) {
  const asset = model.assets[source.id]
  if ('content' in change && change.version !== undefined && asset.workbookVersion !== change.version)
    throw new LinkageConflictError('内嵌工作簿已改变，请重新读取后再修改。')
  const content = 'content' in change ? change.content : undefined
  // A sort may move the trial input out of a row that a later edit deletes.
  // Wait for the actual permutations before resolving these references.
  const sorted = content?.format === 'xlsx' && content.edits.some(edit => 'type' in edit && edit.type === 'sortRange')
  let structure = 'link' in change ? change.structure : sorted ? undefined : structuralWorkbookEdits(change.content)
  // The saved workbook already contains these edits. Only its readers move.
  let references: WorkbookReferenceChange | undefined = structure?.length ? { format: 'xlsx', edits: structure } : sorted ? undefined : content
  const instances = Object.values(model.placements)
  const collectPrograms = () => instances.flatMap(instance => {
    const links = instance.programs ?? []
    const link = links.find(item => item.assetId === source.id)
    if (!link) return []
    const next = references ? shiftProgram(link, references) : { ...link }
    return [{ placement: instance, link: next, links: links.map(item => item === link ? next : item) }]
  })
  let programs = collectPrograms()
  const firstTrial = sorted ? undefined : programs.find(program => program.link.input !== undefined)
  const first = firstTrial && trialSelection(firstTrial.link)
  const result = await run({ ...source, bytes: 'bytes' in change ? change.bytes : source.bytes,
    content, expectedVersion: change.version, selection: first })
  const { snapshot } = result, bytes = snapshot.bytes
  const used = usedOriginalIds(model)
  const webFields = webWorkbookFields(instances, source.id)
  if ('link' in change && !structure?.length && asset.workbookVersion !== snapshot.binding.fileVersion) {
    const readings = new Map<string, Set<string>>()
    function record(sheet: string, cell: string) {
      let refs = readings.get(sheet)
      if (!refs) readings.set(sheet, refs = new Set())
      refs.add(cell)
    }
    for (const { link } of programs) {
      if (link.input !== undefined) {
        record(link.sheet, link.input)
        for (const ref of trialOutputRefs(link)) record(link.sheet, ref)
      }
      for (const ref of link.read) {
        const { sheet, cell } = splitWorkbookAddress(ref, link.sheet)
        record(sheet, cell)
      }
    }
    for (const { field } of webFields) record(field.sheet, field.cell)
    for (const item of Object.values(model.assets)) if (used.has(item.id))
      for (const ref of Object.values(item.officeCells ?? {}))
        if (ref.assetId === source.id && 'sheet' in ref) record(ref.sheet, ref.cell)
    structure = await change.review(snapshot, readings, async () => (await run(source)).snapshot,
      source.id, change.link.path, change.confirmView)
  } else if (content && result.workbookMoves?.length) structure = result.workbookMoves
  if (structure?.length && references?.edits !== structure) {
    references = { format: 'xlsx', edits: structure }
    programs = collectPrograms()
  }
  const next = { ...asset, workbookVersion: snapshot.binding.fileVersion, byteLength: bytes.byteLength }
  // Downstream readers track this workbook. A source chosen today may
  // already contain years of insertions that must never move them again.
  if (structure?.length) next.workbookMoves = [...asset.workbookMoves ?? [], ...structure]
  if ('link' in change) {
    if (change.link.embedded) {
      const moves = change.workbookMoves ?? [], localCount = next.workbookMoves?.length ?? 0
      if (moves.length || localCount) change.link.workbookBase = { moves, localCount }
      else delete change.link.workbookBase
    }
    const adopted = adoptSource(asset, source.bytes, change, next.workbookVersion)
    if ('edits' in adopted && sameWorkbookMoves(asset.workbookMoves, next.workbookMoves))
      return { snapshot, edits: sourceEdits(model, adopted.edits) }
    next.workspaceLink = adopted.link
  }
  const edits: LinkagePlanOperation[] = [replaceOriginal(model, next, bytes)]
  if (!references && next.workbookVersion === asset.workbookVersion) return { snapshot, edits }
  const reads = originalReads(model, source.id)
  for (const current of instances) {
    const view = current.workbook
    if (view?.assetId !== source.id) continue
    const target = references ? shiftEmbeddedWorkbookRef(view, references) : view
    if (!target) throw new Error('当前操作会删除“' + (current.name ?? view.sheet) + '”正在显示的区域。请先调整该视图。')
    edits.push({ kind: 'workbook', placement: current, reads, view: { assetId: source.id, ...target }, html: workbookViewHtml(snapshot, target) })
  }
  const calculated = new Map([[JSON.stringify(first), result]])
  for (const { placement, link, links } of programs) {
    const request = trialSelection(link), key = JSON.stringify(request)
    let trial = request ? calculated.get(key) : result
    if (!trial) {
      trial = await run({ ...source, bytes, selection: request })
      calculated.set(key, trial)
    }
    try {
      const reading = programValues(link, trial, link)
      if (!content && request) {
        // A replacement may retain some formulas yet remove a column the HTML
        // program still reads. Keep the last usable revision in that case.
        const columns = JSON.parse(reading.values).columns
        if (!columns) throw new Error(trial.trialError || '来源工作簿缺少试算输出。')
        const prior = JSON.parse(link.values)
        const missing = Object.keys(prior.columns ?? prior.lastTrial?.columns ?? {}).filter(ref => !Object.hasOwn(columns, ref))
        if (missing.length) throw new Error('来源工作簿缺少试算输出 ' + missing.join('、'))
      }
      Object.assign(link, reading)
    } catch (error) {
      if (!content) throw error
      link.values = JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
    }
    edits.push({ kind: 'program', placement, programs: links, reads })
  }
  // Only refresh reachable readers, but capture consumers from the whole revision.
  const readers = Object.values(model.assets).filter(asset => used.has(asset.id))
  const [office, designs] = await Promise.all([
    planWorkbookFields(model, source.id, snapshot, references, host, readers),
    planDesignWorkbookFields(model, source.id, snapshot, references, host?.renderDesign, host?.projectDesign, readers),
  ])
  const web = refreshWebTextFields(model, webFields, snapshot, references)
  edits.push(...office.edits, ...designs.edits, ...web.edits)
  const notices = [...new Set([...office.notices, ...designs.notices, ...web.notices])]
  if (notices.length) snapshot.diagnostics = [...snapshot.diagnostics ?? [],
    ...notices.map(message => ({ code: 'office-field-local', message }))]
  return { edits, snapshot, notices }
}
