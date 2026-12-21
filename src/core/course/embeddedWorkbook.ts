import { confirmWorkbookReadings, workbookReadingCandidates } from './workbookRowIdentity'
import { nanoid } from 'nanoid'
import { WEB_DEFINITION } from '../../components/web/data'
import { hasWebContentData } from '../../components/web/sourcePreparation'
import type { ComponentEdit } from '../../shared/contracts/component-platform/operations'
import { hasEmbeddedDocumentView, programWorkbooks, workbookProgramLinks, type ComponentAsset, type ComponentInstance, type CourseProjectV10,
  type WorkbookProgram, type WorkbookProgramSelection, type WorkbookView } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import { readCellEntry } from '../../shared/workbench/officeCellValue'
import { shiftEmbeddedWorkbookRef, shiftEmbeddedWorkbookSelection, type WorkbookReferenceChange, type EmbeddedWorkbookRequest, type EmbeddedWorkbookResult } from '../../shared/workbench/embeddedWorkbook'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import { sameWorkbookMoves, structuralWorkbookEdits, workbookMovesBetween,
  type WorkbookChanges, type WorkbookStructureEdit } from '../../shared/workbench/workbookStructure'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { xlsxTrialInputs, xlsxTrialOutputs, type XlsxTrialSelection } from '../../shared/workbench/xlsxTrialSeries'
import { cellName, position } from '../../shared/workbench/xlsxCoordinates'
import { parseXlsxSelectionRange } from '../../shared/workbench/xlsxSelection'
import { freezeWorkbookReadings, normalizeWorkbookAddress, remainingWorkbookSnapshot, splitWorkbookAddress, workbookAddress,
  workbookHasSheet, workbookReadings } from '../../shared/workbench/workbookRuntime'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from './courseInsertionGeometry'
import { courseAuthorData, definitionInsertionEdits, resolveCourseInsertionPlacement, type CourseInsertionOptions } from './courseElementInsertion'
import { adoptSource, insertedSourceLink, planSourceLink, requireUsedOriginal, usedOriginalIds,
  type EmbeddedSourceAddress, type SourceLinkInput, type SourceRevision } from './embeddedSourceLink'
import { planWorkbookFields, type OfficeProjection } from './embeddedOfficeFields'
import { planDesignWorkbookFields } from './embeddedDesignFields'
import { refreshWebTextFields, webWorkbookFields } from './webWorkbookFields'
export { SourceLinkConflict as WorkbookLinkConflict } from './embeddedSourceLink'

type Model = { project: CourseProjectV10; resources: DocumentResources }
type WorkbookSnapshot = EmbeddedWorkbookResult['snapshot']
export type WorkbookRunner = (request: EmbeddedWorkbookRequest) => Promise<EmbeddedWorkbookResult>
export type WorkbookInsertOptions = Pick<CourseInsertionOptions, 'x' | 'y' | 'width' | 'height' | 'center' | 'container' | 'destination'> & {
  bytes?: Uint8Array; name?: string; sheet?: string; range?: string; assetId?: string
  workspaceLink?: NonNullable<ComponentAsset['workspaceLink']>
  workbookMoves?: WorkbookStructureEdit[]
}

export function embeddedSource(model: Model, address: EmbeddedSourceAddress) {
  const authoring = typeof address === 'string' ? model.project.instances[address]?.authoring : undefined
  const id = typeof address === 'string' ? (authoring?.workbook ?? authoring?.workbookProgram)?.assetId
    : requireUsedOriginal(model.project, address.assetId)
  if (!id) throw new Error('原位置的工作簿已移除。')
  const asset = model.project.assets[id], bytes = model.resources.assets[id]
  if (!asset || !bytes || typeof address !== 'string' && !asset.workbookVersion) throw new Error('工程缺少内嵌工作簿原件。')
  return { id, bytes, name: asset.filename ?? '工作簿.xlsx' }
}

function visibleSheet(snapshot: WorkbookSnapshot, name: string) {
  const sheet = snapshot.inspection.sheets.find(item => item.name === name && !item.state)
  if (!sheet) throw new Error('找不到可见工作表 ' + name)
  return sheet
}

const hidden = (sheet: Worksheet, column: number) => sheet.hiddenColumns?.some(col => column >= col.min && column <= col.max)
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const color = (value?: string) => value && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined

/** A placement contains a lightweight visible crop. The XLSX remains the only editable grid. */
export function workbookViewHtml(snapshot: WorkbookSnapshot, view: Pick<WorkbookView, 'sheet' | 'range'>) {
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

function defaultRange(sheet: Worksheet) {
  let row = 3, column = 3
  for (const cell of sheet.cells) {
    const at = position(cell.cell)
    if (at) { row = Math.max(row, at.row); column = Math.max(column, at.column) }
  }
  return 'A1:' + cellName({ row: Math.min(12, row), column: Math.min(8, column) })
}

async function prepareWorkbook({ project, resources }: Model, options: WorkbookInsertOptions, run: WorkbookRunner, selection?: XlsxTrialSelection) {
  const id = options.assetId ?? 'xlsx_' + nanoid()
  const existing = options.assetId && project.assets[id]
  if (options.assetId && (!existing || !existing.workbookVersion || !resources.assets[id])) throw new Error('要复用的工作簿已移除。')
  const name = (existing && existing.filename) || options.name || '工作簿.xlsx'
  const result = await run({ id, name, bytes: existing ? resources.assets[id] : options.bytes, selection })
  const { snapshot } = result
  const edits: ComponentEdit[] = []
  const origin = options.workspaceLink?.embedded && options.workbookMoves?.length
    ? { ...options, workspaceLink: { ...options.workspaceLink, workbookBase: { moves: options.workbookMoves, localCount: 0 } } }
    : options
  if (!existing) edits.push({ type: 'asset.add', bytes: snapshot.bytes, asset: { id, filename: name,
    ...insertedSourceLink(origin, snapshot.binding.fileVersion, 'xlsx'),
    workbookVersion: snapshot.binding.fileVersion, path: 'workbooks/' + id + '.xlsx', byteLength: snapshot.bytes.byteLength,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } })
  return { id, name, result, edits }
}

export async function planWorkbookInsertion(model: Model, surfaceId: string, options: WorkbookInsertOptions, run: WorkbookRunner) {
  const { project } = model
  if (project.instances[surfaceId]?.container?.kind === 'flow') throw new Error('请在演示页或空间画布插入可双击编辑的工作簿。正文仍可插入 Excel 选区表格。')
  const { id, name, result: { snapshot }, edits: originals } = await prepareWorkbook(model, options, run)
  const sheet = options.sheet ? visibleSheet(snapshot, options.sheet) : snapshot.inspection.sheets.find(tab => !tab.state)
  if (!sheet) throw new Error('工作簿没有可显示的工作表。')
  const workbook = { assetId: id, sheet: sheet.name, range: options.range || defaultRange(sheet) }
  const target = { project, surfaceId }, instanceId = 'instance_' + nanoid()
  const instance: ComponentInstance = { id: instanceId, name, definitionId: WEB_DEFINITION.id,
    data: { html: workbookViewHtml(snapshot, workbook) }, authoring: { workbook },
    frame: courseInsertionFrame(target, 620, 310, options) }
  const edits: ComponentEdit[] = definitionInsertionEdits(target, WEB_DEFINITION)
  edits.push(...originals)
  const placement = resolveCourseInsertionPlacement(target, options, [instanceId])
  instance.frame = placeCourseInsertionFrames(project, placement.container, [
    { frame: instance.frame, automatic: !hasExplicitCourseInsertionPosition(options) },
  ]).frames[0]
  edits.push({ type: 'instance.insert', instances: [instance], rootIds: [instanceId], container: placement.container, index: placement.index }, ...placement.edits)
  return { instanceId, edits }
}

function viewEdits(instanceId: string, workbook: WorkbookView, html: string): ComponentEdit[] {
  return [{ type: 'authoring.set', instanceId, path: ['workbook'], value: workbook },
    { type: 'data.set', instanceId, path: ['html'], value: html }]
}

export async function planWorkbookView(model: Model, instanceId: string, view: Pick<WorkbookView, 'sheet' | 'range'>, run: WorkbookRunner) {
  const source = embeddedSource(model, instanceId)
  const { snapshot } = await run(source)
  return viewEdits(instanceId, { assetId: source.id, sheet: view.sheet, range: view.range }, workbookViewHtml(snapshot, view))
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

function programEdit(instanceId: string, links: WorkbookProgram[]): ComponentEdit {
  return { type: 'authoring.set', instanceId, path: ['workbookProgram'], value: courseAuthorData(workbookProgramLinks(links)) }
}

function trialSelection(link: WorkbookProgramSelection): XlsxTrialSelection | undefined {
  if (link.input === undefined) return
  return { sheet: link.sheet, input: link.input.toUpperCase(), range: link.range.toUpperCase() }
}

export async function planWorkbookBinding(model: Model, address: EmbeddedSourceAddress, programId: string, selection: WorkbookProgramSelection,
  read: string[], run: WorkbookRunner, append = false): Promise<ComponentEdit[]> {
  return planProgramWorkbook(model, { assetId: embeddedSource(model, address).id }, programId, selection, read, run, append)
}

/** A program can be the only consumer. Keep the editable XLSX and its
 * selected readings together without putting a grid on the reader page. */
type ProgramSource = { assetId: string } | { name: string; bytes: Uint8Array; workspaceLink?: WorkbookInsertOptions['workspaceLink'] }
export async function planProgramWorkbook(model: Model, source: ProgramSource, programId: string,
  selection: WorkbookProgramSelection, read: string[], run: WorkbookRunner, append = false): Promise<ComponentEdit[]> {
  return (await prepareProgramWorkbook(model, source, programId, selection, read, run, append)).edits
}

/** Add exactly the requested cell without replacing other published readings
 * or a trial. The source expression addresses the same alias as the player. */
export async function planProgramCell(model: Model, programId: string, cell: { assetId: string; sheet: string; cell: string },
  version: string, run: WorkbookRunner) {
  const { assetId, sheet } = cell
  const authoring = model.project.instances[programId]?.authoring
  if (authoring?.workbookSnapshot && workbookHasSheet(authoring.workbookSnapshot, sheet))
    throw new Error('网页正在使用「' + sheet + '」的读数快照。单格关联会替换这张表的旧读数，请在“向网页提供 Excel 数据”中核对并重新关联。')
  const old = programWorkbooks(authoring).find(item => item.assetId === assetId)
  const ref = workbookAddress(sheet, cell.cell, old?.sheet ?? sheet)
  const { edits, link, snapshot } = await prepareProgramWorkbook(model, { assetId }, programId, old ?? { sheet },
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

async function prepareProgramWorkbook(model: Model, source: ProgramSource, programId: string,
  selection: WorkbookProgramSelection, read: string[], run: WorkbookRunner, append: boolean) {
  const program = model.project.instances[programId]
  if (!program || hasEmbeddedDocumentView(program) || !hasWebContentData(program.data)) throw new Error('请选择要联动的 HTML 程序。')
  const current = programWorkbooks(program.authoring)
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
  const workbookProgram = workbookProgramLinks(links)
  if (links.length > 1) {
    const { error } = JSON.parse(workbookReadings({ workbookProgram })!)
    if (error) throw new Error(error)
  }
  if (program.authoring?.workbookSnapshot) {
    const { workbookSnapshot: old, ...rest } = program.authoring
    const workbookSnapshot = previous || append ? remainingWorkbookSnapshot(old, link.values) : undefined
    edits.push({ type: 'authoring.set', instanceId: programId, path: [], value: courseAuthorData({ ...rest, workbookProgram, workbookSnapshot }) })
  } else edits.push(programEdit(programId, links))
  return { edits, link, snapshot: result.snapshot }
}

/** Freeze only what the program could already read. Its HTML and source folder stay editable. */
export function planWorkbookUnbinding(model: Model, address: EmbeddedSourceAddress, programId: string): ComponentEdit[] {
  const source = embeddedSource(model, address)
  const authoring = model.project.instances[programId]?.authoring
  const links = programWorkbooks(authoring)
  const link = links.find(item => item.assetId === source.id)
  if (!link) throw new Error('这段网页已不再关联所选工作簿。')
  if (JSON.parse(link.values).error) throw new Error('当前读数不可用，请先修复工作簿联动再保留读数。')
  const workbookSnapshot = freezeWorkbookReadings(authoring?.workbookSnapshot, link.values)
  const workbookProgram = workbookProgramLinks(links.filter(item => item !== link))
  return [{ type: 'authoring.set', instanceId: programId, path: [], value: courseAuthorData({ ...authoring, workbookProgram, workbookSnapshot }) }]
}

function trialOutputRefs(link: WorkbookProgram) {
  const current = new Map(Object.entries(link.aliases ?? {}).map(([ref, name]) => [name, ref]))
  const prior = JSON.parse(link.values)
  return Object.keys(prior.columns ?? prior.lastTrial?.columns ?? {}).map(key => current.get(key) ?? key)
}

function shiftProgram(link: WorkbookProgram, content: WorkbookReferenceChange): WorkbookProgram {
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

/** The caller resolves the selected file or Git version in the active workspace.
 * Nothing in an opened GLX can grant itself disk access or write to its source. */
export async function planWorkbookLink(model: Model, address: EmbeddedSourceAddress, input: WorkbookLinkInput, run: WorkbookRunner,
  host?: OfficeProjection, report?: (message: string) => void): Promise<ComponentEdit[]> {
  const source = embeddedSource(model, address), asset = model.project.assets[source.id]
  const change = planSourceLink(asset, source.bytes, input)
  if ('edits' in change) return change.edits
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
  const { edits, notices } = await planWorkbookRevision(model, source, run, { ...change, structure, workbookMoves: input.workbookMoves }, host)
  if (notices?.length) report?.(notices.join(' '))
  return edits
}

export async function planEmbeddedWorkbookEdit(model: Model, address: EmbeddedSourceAddress, content: OfficeEditContent, run: WorkbookRunner,
  expectedVersion?: string, host?: OfficeProjection) {
  return planWorkbookRevision(model, embeddedSource(model, address), run, { content, version: expectedVersion }, host)
}

/** One formal command replaces the source and every dependent projection. No
 * event listener writes follow-up commands or derives facts from drawn text. */
async function planWorkbookRevision(model: Model, source: Source, run: WorkbookRunner,
  change: { content: OfficeEditContent; version?: string } |
    (SourceRevision & { structure?: WorkbookStructureEdit[]; workbookMoves?: WorkbookStructureEdit[] }), host?: OfficeProjection) {
  const asset = model.project.assets[source.id]
  const content = 'content' in change ? change.content : undefined
  let structure = 'link' in change ? change.structure : structuralWorkbookEdits(change.content)
  // The saved workbook already contains these edits. Only its readers move.
  let references: WorkbookReferenceChange | undefined = structure?.length ? { format: 'xlsx', edits: structure } : content
  const instances = Object.values(model.project.instances)
  const collectPrograms = () => instances.flatMap(instance => {
    const links = programWorkbooks(instance.authoring)
    const link = links.find(item => item.assetId === source.id)
    if (!link) return []
    const next = references ? shiftProgram(link, references) : { ...link }
    return [{ id: instance.id, link: next, links: links.map(item => item === link ? next : item) }]
  })
  let programs = collectPrograms()
  const firstTrial = programs.find(program => program.link.input !== undefined)
  const first = firstTrial && trialSelection(firstTrial.link)
  const result = await run({ ...source, bytes: 'bytes' in change ? change.bytes : source.bytes,
    content, expectedVersion: change.version, selection: first })
  const { snapshot } = result, bytes = snapshot.bytes
  const used = usedOriginalIds(model.project)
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
    for (const item of Object.values(model.project.assets)) if (used.has(item.id))
      for (const ref of Object.values(item.officeCells ?? {}))
        if (ref.assetId === source.id && 'sheet' in ref) record(ref.sheet, ref.cell)
    const candidates = workbookReadingCandidates(snapshot.inspection.sheets, readings)
    if (candidates.size) {
      const previous = await run(source)
      structure = confirmWorkbookReadings(previous.snapshot.inspection.sheets, candidates,
        [source.id, previous.snapshot.binding.fileVersion, change.link.path, snapshot.binding.fileVersion], change.confirmView)
    }
  } else if (content && result.rowMoves?.length) structure = result.rowMoves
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
    if ('edits' in adopted && sameWorkbookMoves(asset.workbookMoves, next.workbookMoves)) return { snapshot, edits: adopted.edits }
    next.workspaceLink = adopted.link
  }
  const edits: ComponentEdit[] = [{ type: 'asset.replace', asset: next, bytes, expectedBytes: source.bytes }]
  if (!references && next.workbookVersion === asset.workbookVersion) return { snapshot, edits }
  for (const current of instances) {
    const view = current.authoring?.workbook
    if (view?.assetId !== source.id) continue
    const target = references ? shiftEmbeddedWorkbookRef(view, references) : view
    if (!target) throw new Error('当前操作会删除“' + (current.name ?? view.sheet) + '”正在显示的区域。请先调整该视图。')
    edits.push(...viewEdits(current.id, { assetId: source.id, ...target }, workbookViewHtml(snapshot, target)))
  }
  const calculated = new Map([[JSON.stringify(first), result]])
  for (const { id, link, links } of programs) {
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
    edits.push(programEdit(id, links))
  }
  const assets = Object.fromEntries(Object.entries(model.project.assets).filter(([id]) => used.has(id)))
  const readers = { ...model, project: { ...model.project, assets } }
  const [office, designs] = await Promise.all([
    planWorkbookFields(readers, source.id, snapshot, references, host),
    planDesignWorkbookFields(readers, source.id, snapshot, references, host?.renderDesign),
  ])
  const web = refreshWebTextFields(model.project, webFields, snapshot, references)
  edits.push(...office.edits, ...designs.edits, ...web.edits)
  const notices = [...new Set([...office.notices, ...designs.notices, ...web.notices])]
  if (notices.length) snapshot.diagnostics = [...snapshot.diagnostics ?? [],
    ...notices.map(message => ({ code: 'office-field-local', message }))]
  return { edits, snapshot, notices }
}
