import path from 'node:path'
import type { AgentFileContext } from '../../../core/tools/AgentFileTools'
import type { OfficeLinkRead } from '../../../core/tools/OfficeContentTools'
import { isInsideRoot } from '../../../shared/workbench/executionPermission'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import { officeExcelLocationSchema, officeWorkbookKey, type OfficeField } from '../../../shared/workbench/officeFields'
import { officeTableTargets, wordTableCells } from '../../../shared/workbench/officeTableTargets'
import { workspaceOfficeLinksRequestSchema, type WorkspaceOfficeLinksRequest } from '../../../shared/workbench/workspaceOfficeLinks'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import type { OfficeTargets } from '../office/resolveOfficeEdit'
import type { OfficeFileContext, OfficeFileService } from '../office/OfficeFileService'
import { operateWorkspaceOfficeLinks, type OfficeLinkResult } from '../office/workspaceOfficeLinks'
import { inspectOfficeContentOffThread, inspectOfficeFieldsOffThread } from '../office/officeContentWorker'
import type { WorkspaceFiles } from '../WorkspaceFiles'
import { readWorkspaceSource } from '../workspaceLinks'
import { validateOfficeCardPath } from './officeCardScope'

type Request = WorkspaceOfficeLinksRequest['request']
type SingleChange = Extract<Request, { action: 'bind' | 'relink' | 'unlink' | 'refresh' }>
type Change = SingleChange | Extract<Request, { action: 'bindRange' }>
export type FieldObservation = OfficeTargets & { binding: FileArtifactBinding; bytes?: Uint8Array; fields?: OfficeField[] }

async function fieldRoot(files: WorkspaceFiles, access: AgentFileContext, binding: FileArtifactBinding, source?: string) {
  const root = await files.registerRoot(access.workspaceRoot)
  const temporary = [access.assemblyRoot, ...access.readOnlyRoots ?? []]
  if (!isInsideRoot(root.resolvedPath, binding.path) || temporary.some(dir => dir && (isInsideRoot(dir, binding.path)
    || source && isInsideRoot(dir, path.join(root.resolvedPath, source)))))
    throw new Error('请使用当前工作空间中的正式文件，不能关联临时装配文件。')
  return root
}

/** Resolve an optional short label only inside the already authorized GLX.
 * The resulting identity, never the label, is used for observation and edits. */
async function projectBook(files: WorkspaceFiles, access: AgentFileContext, binding: FileArtifactBinding,
  filename: string, workbook?: unknown) {
  const source = officeExcelLocationSchema.shape.path.parse(filename)
  if (workbook !== undefined && typeof workbook !== 'string') throw new Error('workbook 请传工作簿名或 assetId。')
  const root = await fieldRoot(files, access, binding, source)
  access.assertActive?.()
  const book = await readWorkspaceSource(files, root.workspaceId, source, undefined, workbook ?? '')
  return book.embedded
}

export async function fieldRead(links: OfficeLinkRead, files: WorkspaceFiles, access: AgentFileContext, binding: FileArtifactBinding): Promise<Request> {
  if (links === true) return { action: 'inspect' }
  const project = /\.glx$/i.test(links.path)
  if (!project && links.workbook) throw new Error('仅 GLX 来源需要指定 workbook。')
  const location = project ? { path: links.path, embedded: await projectBook(files, access, binding, links.path, links.workbook) }
    : { path: links.path }
  const source = { ...location, sheet: links.sheet }
  return workspaceOfficeLinksRequestSchema.shape.request.parse('range' in links
    ? { action: 'previewRange', target: links.target, source: { ...source, range: links.range, mode: links.mode } }
    : /\.docx$/i.test(links.path) ? { action: 'word', ...location } : { action: 'sheet', ...source })
}

export function fieldSourceKey(request: Request) {
  if (request.action === 'sheet' || request.action === 'word') return officeWorkbookKey(request)
  if ('source' in request) return officeWorkbookKey(request.source)
}

export async function fieldChange(field: Record<string, unknown>, files: WorkspaceFiles, access: AgentFileContext,
  binding: FileArtifactBinding, observed?: Map<string, string>): Promise<{ request: Change; sourceVersion?: string }> {
  if ('sourceVersion' in field) throw new Error('来源版本由 office.inspect 的 links 读取回执提供。')
  const raw = field.source
  if (raw && typeof raw === 'object' && 'path' in raw && typeof raw.path === 'string' && /\.glx$/i.test(raw.path)) {
    const { workbook, anchor: _anchor, ...source } = raw as Record<string, unknown>
    if (workbook !== undefined && source.embedded) throw new Error('请只传 embedded 或 workbook 其中一项。')
    source.embedded ??= await projectBook(files, access, binding, raw.path, workbook)
    field = { ...field, source }
  }
  const request = workspaceOfficeLinksRequestSchema.shape.request.parse(field)
  if (request.action === 'bind' || request.action === 'relink' || request.action === 'bindRange') {
    if (request.source.mode === 'pinned') throw new Error('请选择已保存来源，mode 用 live 或 manual。')
    const sourceVersion = observed?.get(officeWorkbookKey(request.source))
    if (/\.glx$/i.test(request.source.path) && !sourceVersion)
      throw new Error('请先用 office.inspect 的 links 读取所选 GLX 工作簿，再使用该回执中的 embedded。')
    return { request, sourceVersion }
  }
  if (request.action === 'unlink') return { request }
  if (request.action === 'refresh' && request.id && Object.keys(request).length === 2) return { request }
  throw new Error('刷新与解除仅支持单处关联，请只传 action 和 id。整片区域请先预览再用 bindRange。')
}

/** Ids come from the document, not the proposed source. Honor both the
 * observed part identity and the frozen range before a selection-only edit. */
async function checkSelection(card: OfficeCardTarget, observed: FieldObservation, request: SingleChange,
  field: OfficeField | undefined, signal?: AbortSignal) {
  const { selection } = card
  if (!selection || !observed.bytes) throw new Error('请先用 office.inspect 核对文稿和选区。')
  const target = request.action === 'bind' ? request : field!
  const start = target.start, end = start + ('text' in target ? target.text : target.value).length
  const { paragraphs } = await inspectOfficeFieldsOffThread(observed.bytes, signal)
  const matches = paragraphs.filter(item => item.id === target.paragraphId)
  if (matches.length !== 1) throw new Error('无法唯一定位所选段落，请重新核对文稿。')
  const position = matches[0]
  if (position && selection.format === 'docx' && observed.binding.fileVersion === card.fileVersion) {
    const p = position.paragraph
    if ((p > selection.start.paragraph || p === selection.start.paragraph && start >= selection.start.offset)
      && (p < selection.end.paragraph || p === selection.end.paragraph && end <= selection.end.offset)) return
  }
  if (position && selection.format === 'pptx' && position.slide !== undefined && position.shapeId
    && observed.slides?.[position.slide]?.part === selection.part && selection.shapeIds.includes(position.shapeId)) {
    if (selection.tableCells) {
      const cell = position.tableCell
      if (!cell || cell.continuation) throw new Error('无法确认表格选区，合并单元格请使用左上角单元格的文字。')
      if (selection.tableCells.some(item => item.row === cell.row && item.column === cell.column)) return
      throw new Error('此单元格超出表格选区，请核对行列。')
    }
    if (!selection.text) return
    if (observed.binding.fileVersion === card.fileVersion) {
      const content = await inspectOfficeContentOffThread(observed.bytes, 'pptx', signal)
      const runs = content.format === 'pptx' && content.slides[position.slide]?.shapes
        .find(shape => shape.shapeId === position.shapeId)?.runs[position.paragraph]
      if (runs && runs.map(run => run.text).join('') === position.text) {
        let offset = 0
        const covered = runs.every(({ text }, run) => {
          const from = Math.max(0, start - offset), to = Math.min(text.length, end - offset)
          offset += text.length
          return from >= to || selection.text!.some(span => span.paragraph === position.paragraph && span.run === run
            && span.from <= from && span.to >= to && span.prefix === text.slice(0, span.from) && span.suffix === text.slice(span.to))
        })
        if (covered && start < end && end <= offset) return
      }
    }
  }
  throw new Error('关联位置超出此卡片的选区或选区已变化，请重新选择。')
}

async function checkRangeSelection(card: OfficeCardTarget, observed: FieldObservation,
  { target, source }: Extract<Change, { action: 'bindRange' }>, signal?: AbortSignal) {
  const { selection } = card
  if (!selection || !observed.bytes || observed.binding.fileVersion !== card.fileVersion)
    throw new Error('表格选区已变化，请重新选择。')
  let contains: ((row: number, column: number) => boolean) | undefined
  if (target.format === 'pptx' && selection.format === 'pptx' && !selection.text &&
    target.part === selection.part && selection.shapeIds.includes(target.shapeId)) {
    if (!selection.tableCells) return
    const selected = new Set(selection.tableCells.map(cell => cell.row + ',' + cell.column))
    contains = (row, column) => selected.has(row + ',' + column)
  }
  if (target.format === 'docx' && selection.format === 'docx' && selection.wholeParagraphs) {
    const content = await inspectOfficeContentOffThread(observed.bytes, 'docx', signal)
    const table = content.format === 'docx' && content.body?.find(item => item.type === 'table' && item.index === target.table)
    if (table && table.type === 'table' && table.simple) {
      const selected = new Set(selection.wholeParagraphs)
      const allowed = new Set<string>()
      for (const { row, column, colspan, paragraphs } of wordTableCells(table)) {
        if (paragraphs.length && paragraphs.every(index => selected.has(index)))
          for (let c = column; c < column + colspan; c++) allowed.add(row + ',' + c)
      }
      contains = (row, column) => allowed.has(row + ',' + column)
    }
  }
  const { first, last } = parseXlsxSelectionRange(source.range)
  for (let r = 0; r <= last.row - first.row; r++) for (let c = 0; c <= last.column - first.column; c++) {
    if (!contains?.(target.row + r, target.column + c)) throw new Error('关联区域超出表格选区，或无法确认整格都在选区内。')
  }
}

export async function runFieldTool(files: WorkspaceFiles, office: OfficeFileService, access: AgentFileContext,
  binding: FileArtifactBinding, request: Request, context: OfficeFileContext & { sourceVersion?: string },
  mutation?: { observed: FieldObservation; card?: OfficeCardTarget; onlySelection?: boolean }) {
  let source = 'source' in request ? request.source.path : 'path' in request ? request.path : undefined
  if (mutation && (request.action === 'bind' || request.action === 'bindRange' || request.action === 'relink' || request.action === 'refresh' || request.action === 'unlink')) {
    const { observed, card, onlySelection } = mutation
    if (card) validateOfficeCardPath(card, binding.path)
    const field = 'id' in request ? observed.fields?.find(item => item.id === request.id) : undefined
    if ('id' in request && !field) throw new Error('没有找到该关联，请用 office.inspect 的 links 重新读取。')
    if (request.action === 'refresh') {
      if (field!.source.mode === 'pinned') throw new Error('该关联已固定到历史版本。要改用已保存来源请明确指定 relink。')
      source = field!.source.path
    }
    if (card?.restrictToSelection || onlySelection) {
      if (!card) throw new Error('当前任务缺少选区。')
      if (request.action === 'bindRange') await checkRangeSelection(card, observed, request, access.signal)
      else await checkSelection(card, observed, request, field, access.signal)
    }
  }
  const root = await fieldRoot(files, access, binding, source)
  const result = await operateWorkspaceOfficeLinks(files, { type: 'workspace-office-links', workspaceId: root.workspaceId,
    binding, request }, office, undefined, { ...context, signal: access.signal, actor: 'ai', assertActive: access.assertActive })
  if (!result.officeResult) throw new Error('未收到 Office 关联操作回执。')
  return { ...result, officeResult: result.officeResult }
}

export function fieldSummary(result: OfficeLinkResult, request: Request) {
  const { inspection, word, workbook, notices, conflicts } = result
  const doc = result.officeResult?.inspection
  const tables = doc && officeTableTargets(doc)
  const embedded = request.action === 'sheet' ? request.embedded : request.action === 'previewRange' ? request.source.embedded : undefined
  return { format: inspection.format, fields: inspection.fields, notices, conflicts,
    paragraphs: inspection.paragraphs.map(({ id, paragraph, slide, shapeId, tableCell, text }) => ({ id, paragraph, slide, shapeId, tableCell, text })),
    ...(tables?.length && { tables }), ...(embedded && { embedded }),
    ...(request.action === 'previewRange' && result.range && { range: { ...result.range, target: request.target, source: request.source } }),
    ...('path' in request ? { sourcePath: request.path, word, workbook } : {}),
    usage: 'office.edit 的 content 传 {format,field}。field 用 {action:"bind",paragraphId,start,text,source}，start 为段内零基位置，text 为原文。换源用 {action:"relink",id,source}，刷新或解除用 {action:"refresh"或"unlink",id}。source 用工作空间已保存的 {path,sheet,cell,mode}'
      + (inspection.format === 'pptx' ? ' 或 {kind:"docx",path,target,mode}，target 取 word 中的值' : '') + '，mode 用 live 或 manual。'
      + (embedded ? 'GLX 来源另传本次回执的 embedded。' : '')
      + (tables?.length ? '整表先用 office.inspect 的 links 传 {path,workbook?,sheet,range,mode,target}，target 取 tables 中的目标并指定零基起始行列。核对后 field 用 {action:"bindRange",target,source,version}，后三项取 range 回执。' : '') }
}
