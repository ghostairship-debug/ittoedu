import { createHash } from 'node:crypto'
import path from 'node:path'
import { realpath } from 'node:fs/promises'
import type { EmbeddedWorkbookOrigin } from '../../../shared/workbench/workbookStructureSchema'
import { shiftEmbeddedWorkbookRef } from '../../../shared/workbench/embeddedWorkbook'
import { compareOfficeFields } from '../../../shared/workbench/officeFieldRecovery'
import { isWordSource, officeSourceLabel, officeWorkbookKey, type OfficeExcelCell, type OfficeField, type OfficeFieldEdit, type OfficeFieldSource } from '../../../shared/workbench/officeFields'
import type { WorkspaceOfficeSource } from '../../../shared/workbench/workspaceLinks'
import type { WorkspaceOfficeLinksRequest, WorkspaceOfficeLinksResponse } from '../../../shared/workbench/workspaceOfficeLinks'
import { wordSources } from '../../../shared/workbench/wordSources'
import { displayCell, readCell, readLinkedCell, rangeReadings } from '../../../shared/workbench/officeCellValue'
import type { WorkspaceFiles } from '../WorkspaceFiles'
import { readWorkspaceSource } from '../workspaceLinks'
import { operateWorkspaceVersions, restoredWorkspaceBoundary } from '../workspaceVersions'
import { OfficeFileService, type OfficeFileContext, type OfficeFileResult } from './OfficeFileService'
import { officeDraftSession } from './OfficeDrafts'
import { inspectOfficeContentOffThread, inspectOfficeFieldsOffThread, projectEmbeddedWorkbookOffThread } from './officeContentWorker'
import { workbookAnchorReader, workbookAnchorWriter } from './workbookAnchor'

type SourceFile = Pick<WorkspaceOfficeSource, 'path' | 'bytes'> & Partial<WorkspaceOfficeSource>

/** Only the watcher needs to distinguish two move histories producing identical
 * XLSX bytes. The persisted adoptedVersion is always the workbook revision. */
function observation(file: SourceFile) {
  return file.workbookMoves?.length
    ? file.version + ':' + createHash('sha256').update(JSON.stringify(file.workbookMoves)).digest('hex')
    : file.version
}

// Recalculate on the same worker as GLX so both consumers read the same
// values even if a saved workbook contains stale formula caches.
async function sourceSheets({ bytes, path: filename, name, embedded }: SourceFile, signal?: AbortSignal) {
  const { snapshot } = await projectEmbeddedWorkbookOffThread({ bytes, name: name ?? path.basename(filename),
    id: embedded?.assetId ?? filename }, signal)
  return snapshot.inspection.sheets.filter(sheet => !sheet.state)
}

function pathKey(filename: string) {
  return process.platform === 'win32' ? filename.toLowerCase() : filename
}

async function readWordSources(bytes: Uint8Array, signal?: AbortSignal) {
  const doc = await inspectOfficeContentOffThread(bytes, 'docx', signal)
  if (doc.format !== 'docx') throw new Error('请选择 Word 文档。')
  return wordSources(doc)
}

async function sourceReader(file: SourceFile, signal?: AbortSignal) {
  const word = /\.docx$/i.test(file.path) ? await readWordSources(file.bytes, signal) : undefined
  const sheets = word ? undefined : await sourceSheets(file, signal)
  return (source: OfficeFieldSource, cell = readCell) => {
    if (isWordSource(source) && word) return word.value(source.target)
    if (!isWordSource(source) && sheets) return cell(sheets, source)
    throw new Error('关联文件类型已变化，请重新选择来源。')
  }
}

/** Main-only receipts. The desktop request cannot supply a tool context. */
export type OfficeLinkResult = WorkspaceOfficeLinksResponse & { officeResult?: OfficeFileResult }

/** The caller authorizes the target and the workspace. A watcher cannot change
 * a closed file. Only a foreground tool call can carry a physical binding. */
export async function operateWorkspaceOfficeLinks(files: WorkspaceFiles, input: WorkspaceOfficeLinksRequest,
  service?: OfficeFileService, versionDirectory?: string, context: OfficeFileContext & { sourceVersion?: string } = {}): Promise<OfficeLinkResult> {
  const { workspaceId, binding, request } = input
  const office = service ?? new OfficeFileService((await import('../documentHost.js')).documentHost())
  const ai = context.actor === 'ai'
  if (ai && !(request.action === 'inspect' || request.action === 'unlink' ||
    (request.action === 'sheet' || request.action === 'word') && !request.commit ||
    (request.action === 'bind' || request.action === 'relink') && request.source.mode !== 'pinned' ||
    (request.action === 'previewRange' || request.action === 'bindRange') && request.source.mode !== 'pinned' ||
    request.action === 'refresh' && request.id && !request.liveOnly))
    throw new Error('请明确选择一处关联，使用当前保存的工作空间来源。')
  const edit = (change: OfficeFieldEdit, automatic = false) => office.editWorkspaceFields(binding, change, automatic, context)
  const root = files.registeredRoot(workspaceId)
  const target = await realpath(office.verifyFieldTarget(binding, context))
  const relative = path.relative(root.resolvedPath, target)
  if (path.isAbsolute(relative) || relative.startsWith('..' + path.sep) || !/\.(?:docx|pptx)$/i.test(relative))
    throw new Error('请打开当前工作空间内的 Word 或 PowerPoint 文档。')
  // Removing labels reads only the target document, even in a restored copy or
  // when a linked source or its pinned revision is no longer available.
  if (request.action === 'unlink' || request.action === 'unlinkMany') {
    const result = await edit(request.action === 'unlink'
      ? { type: 'unlink', id: request.id } : { type: 'unlinkMany', fieldIds: request.fieldIds })
    return { ...result, notices: [] }
  }
  if (request.action !== 'inspect' && await restoredWorkspaceBoundary(root, target, versionDirectory))
    throw new Error('请以取出的版本文件夹为工作空间打开，再更新这份文稿的关联。')
  const acceptsWord = /\.pptx$/i.test(target)
  const wordOnlyForPpt = '仅 PowerPoint 文稿可以关联 Word 内容。'
  if (!acceptsWord && (request.action === 'word' ||
    (request.action === 'bind' || request.action === 'relink') && isWordSource(request.source))) throw new Error(wordOnlyForPpt)

  const notices: string[] = [], review: string[] = []
  const observed: Record<string, string> = Object.create(null)
  // Use the same source selection for the chooser, binding, relocation and refresh.
  const readCurrent = (filename: string, embedded?: EmbeddedWorkbookOrigin, from?: string[]) =>
    readWorkspaceSource(files, workspaceId, filename, from, embedded, undefined, versionDirectory)
  const read = (filename: string, commit?: string, embedded?: EmbeddedWorkbookOrigin): Promise<SourceFile> =>
    commit && !embedded
      ? operateWorkspaceVersions(files, { type: 'workspace-versions', workspaceId, request: { action: 'read', path: filename, commit } }, versionDirectory)
      : commit ? readWorkspaceSource(files, workspaceId, filename, undefined, embedded, commit, versionDirectory)
        : readCurrent(filename, embedded)
  if (request.action === 'relocate') {
    const { from, to, fieldIds } = request
    const format = /\.docx$/i.test(from) ? 'docx' : /\.glx$/i.test(from) ? 'glx' : 'xlsx'
    if (path.extname(to).toLowerCase() !== '.' + format) throw new Error('重新连接的来源必须与原文件格式相同。')
    if (format === 'docx' && !acceptsWord) throw new Error(wordOnlyForPpt)
    const [oldRoot, newRoot] = await Promise.all([from, to].map(file =>
      restoredWorkspaceBoundary(root, path.join(root.resolvedPath, file), versionDirectory)))
    if (oldRoot || newRoot) throw new Error('请在版本副本自己的工作空间内重新连接。')
    // A move changes the path only. Keep the adopted revision and any manual
    // text intact. The normal first check compares the new file's reading.
    if (format === 'glx') {
      const snapshot = await inspectOfficeFieldsOffThread(await office.readWorking(binding), context.signal)
      const ids = new Set(fieldIds), books = new Map<string, EmbeddedWorkbookOrigin>()
      for (const { id, source } of snapshot.fields) if (ids.has(id)) {
        if (isWordSource(source) || !source.embedded || pathKey(source.path) !== pathKey(from))
          throw new Error('所选工程或工作簿已变化，请重新核对关联。')
        books.set(officeWorkbookKey(source), source.embedded)
      }
      for (const book of books.values()) await readCurrent(to, book)
    } else {
      const file = await readCurrent(to)
      const inspected = await inspectOfficeContentOffThread(file.bytes, format)
      if (inspected.format === 'xlsx' && !inspected.sheets.length) throw new Error('新位置的文件不是可读取的工作簿。')
    }
    return { ...await edit({ type: 'relocate', from, to, fieldIds }), notices }
  }
  if (request.action === 'previewRange' || request.action === 'bindRange') {
    if (request.target.format !== (acceptsWord ? 'pptx' : 'docx')) throw new Error('请重新选择文稿内表格的起始单元格。')
    const { range: _range, ...source } = request.source
    const file = await read(source.path, source.commit, source.embedded)
    if (context.sourceVersion !== undefined && context.sourceVersion !== file.version)
      throw new Error('来源已变化，请重新读取来源后再关联。')
    const rows = rangeReadings(await sourceSheets(file), request.source)
    const adoptedVersion = file.version ?? source.commit!
    const seen = observation(file)
    // The confirmation applies only to this exact draft, rectangle and displayed
    // readings. Recalculation can change a value even when the file is unchanged.
    const version = createHash('sha256').update(JSON.stringify([
      binding.path, binding.fileVersion, request.target, request.source, seen ?? adoptedVersion, rows,
    ])).digest('hex')
    if (request.action === 'bindRange' && request.version !== version)
      throw new Error('来源或目标已变化，请重新预览区域后再关联。')
    const preview = request.action === 'previewRange'
    const anchors: NonNullable<Extract<OfficeFieldEdit, { type: 'bindRange' }>['anchors']> = Object.create(null)
    if (source.embedded && !preview) {
      const anchor = workbookAnchorWriter(file.workbookMoves)
      for (const row of rows) for (const { cell, reason } of row)
        if (!reason) anchors[cell] = anchor({ sheet: source.sheet, cell })
    }
    const { rangeCells = [], ...result } = await edit({
      type: 'bindRange', target: request.target, source, rows, adoptedVersion, preview, ...(source.embedded && { anchors }),
    })
    for (const { fieldId } of rangeCells) if (fieldId && seen) observed[fieldId] = seen
    return { ...result, range: { version, cells: rangeCells }, sourceVersion: file.version, observed, notices }
  }
  if (request.action === 'compare' || request.action === 'recover') {
    if (!acceptsWord) throw new Error('请打开要找回关联的 PowerPoint 文稿。')
    const file = await read(request.path, request.commit)
    const version = file.version ?? request.commit!
    if (request.action === 'compare') {
      const [baseline, inspection] = await Promise.all([inspectOfficeFieldsOffThread(file.bytes),
        office.readWorking(binding).then(bytes => inspectOfficeFieldsOffThread(bytes))])
      office.verifyDraftTarget(binding)
      return { binding, inspection, changed: false, conflicts: [], notices,
        recovery: { ...compareOfficeFields(baseline, inspection), version } }
    }
    if (version !== request.version) throw new Error('旧稿已发生变化，请重新比对后选择要找回的关联。')
    const result = await edit({ type: 'recover', baseline: file.bytes, choices: request.choices })
    return { ...result, notices }
  }
  if (request.action === 'bind' || request.action === 'relink') {
    let { source } = request
    const file = await read(source.path, source.commit, isWordSource(source) ? undefined : source.embedded)
    const expected = context.sourceVersion ?? request.sourceVersion
    if (expected !== undefined && expected !== file.version)
      throw new Error('来源已变化，请重新读取来源后再关联。')
    if (!isWordSource(source)) {
      // The selected address is authoritative for a new binding. Never accept
      // an anchor supplied by a picker, a tool or a previously linked field.
      const { anchor: _anchor, ...selected } = source
      source = selected.embedded ? { ...selected, embedded: { ...selected.embedded, name: file.name ?? selected.embedded.name },
        anchor: workbookAnchorWriter(file.workbookMoves)(selected) } : selected
    }
    const value = (await sourceReader(file, context.signal))(source)
    const link = { source, value, adoptedVersion: file.version }
    const written = await edit(request.action === 'bind'
      ? { type: 'bind', paragraphId: request.paragraphId, start: request.start, text: request.text, ...link }
      : { type: 'relink', id: request.id, ...link })
    const id = request.action === 'relink' ? request.id : written.inspection.fields.find(field =>
      field.paragraphId === request.paragraphId && field.start === request.start)?.id
    const seen = observation(file)
    if (id && seen && !written.conflicts.length) observed[id] = seen
    return { ...written, notices, observed }
  }
  const [observedBytes, candidate] = await Promise.all([
    office.readWorking(binding, context),
    request.action === 'sheet' ? read(request.path, request.commit, request.embedded) :
      request.action === 'word' ? read(request.path, request.commit) : undefined,
  ])
  const [inspection, sheets, word] = await Promise.all([
    inspectOfficeFieldsOffThread(observedBytes, context.signal),
    candidate && request.action === 'sheet' ? sourceSheets(candidate, context.signal) : undefined,
    candidate && request.action === 'word' ? readWordSources(candidate.bytes, context.signal) : undefined,
  ])
  const result: OfficeLinkResult = { binding, inspection, changed: false, conflicts: [], notices, observed, review }
  async function unchanged() {
    if (candidate?.version) result.sourceVersion = candidate.version
    if (ai) {
      const content = await inspectOfficeContentOffThread(observedBytes, inspection.format, context.signal)
      result.officeResult = { binding, status: officeDraftSession(binding.fileVersion) ? 'draft' : 'saved',
        inspection: content, diagnostics: [], observedBytes, applied: false }
    }
    office.verifyFieldTarget(binding, context)
    return result
  }
  if (request.action === 'sheet' && sheets) {
    const sheet = request.sheet ? sheets.find(item => item.name === request.sheet) : sheets[0]
    if (!sheet) throw new Error('找不到可用工作表。')
    result.workbook = { sheets: sheets.map(item => item.name), sheet: sheet.name, cells: sheet.cells.flatMap(entry => {
      const value = displayCell(sheet, entry)
      return value && !/[\r\n\t]/.test(value) ? [{ cell: entry.cell, value }] : []
    }) }
  }
  if (word) {
    result.word = word.items
    if (!word.items.length) notices.push(word.issue ?? '请在 Word 中设置一个非空主标题，或选择含有段落标识或 Excel 关联的文稿。')
  }
  if (request.action === 'inspect' || request.action === 'sheet' || request.action === 'word') {
    return unchanged()
  }

  const paths = request.action === 'refresh' && request.changedPaths ? new Set(request.changedPaths.map(pathKey)) : undefined
  const selected = request.action === 'refresh' && request.fieldIds ? new Set(request.fieldIds) : undefined
  const groups = new Map<string, OfficeField[]>()
  const values: Record<string, string> = Object.create(null)
  const cells: Record<string, OfficeExcelCell> = Object.create(null)
  const adoptedVersions: Record<string, string> = Object.create(null)
  for (const field of inspection.fields) {
    const { id, source } = field
    if (request.id && id !== request.id || selected && !selected.has(id)) continue
    // A fixed field carries the exact adopted display in the document. Even a
    // manual refresh must not silently revert to disk when Git is unavailable.
    if (request.action === 'mode' ? request.mode !== 'live' && source.mode !== 'pinned'
      : source.mode === 'pinned' || request.liveOnly && source.mode !== 'live') continue
    if (paths && !paths.has(pathKey(source.path))) continue
    const key = officeWorkbookKey(source)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(field)
  }
  const checkOnly = (id: string) => request.action === 'refresh' && (request.checkOnly || request.review?.includes(id))
  function unavailable({ id, source }: OfficeField, error: unknown, broken = false) {
    const message = (error as NodeJS.ErrnoException).code === 'ENOENT' ? isWordSource(source) ? '找不到来源文档。' : '找不到来源工作簿。'
      : error instanceof Error ? error.message : '无法读取来源文件。'
    notices.push(`${source.path} · ${officeSourceLabel(source)} 保留原值。${message}`)
    if (broken || checkOnly(id)) review.push(id)
    delete observed[id]
  }
  // Read one revision per source. The live watcher remembers what it already
  // observed independently of undoable document history. A duplicate save or
  // notification must not apply an undone edit again and clear the redo stack.
  for (const fields of groups.values()) {
    const first = fields[0].source
    const embedded = isWordSource(first) ? undefined : first.embedded
    try {
      if (!acceptsWord && isWordSource(first)) throw new Error(wordOnlyForPpt)
      // A manual field may still use an earlier address than a live field from
      // the same workbook. Observing a save does not adopt it into either tag.
      const from = !embedded && !isWordSource(first) ? fields.flatMap(field => field.adoptedVersion ?? []) : undefined
      const file = await readCurrent(first.path, embedded, from)
      const seen = observation(file)!
      const pending = fields.filter(({ id }) => {
        observed[id] = seen
        return request.action !== 'refresh' || checkOnly(id) || request.observed?.[id] !== seen
      })
      if (!pending.length) continue
      const value = await sourceReader(file, context.signal)
      const anchored = embedded && workbookAnchorReader(file.workbookMoves)
      const unchangedFields: OfficeField[] = []
      let adopting = false
      for (const field of pending) {
        const { id, source, lastValue, conflict, adoptedVersion } = field
        let current = source
        if (anchored && !isWordSource(source)) {
          try {
            const point = anchored(source)
            if (point.sheet !== source.sheet || point.cell !== source.cell) current = { ...source, ...point }
          } catch (error) { unavailable(field, error, true); continue }
        }
        try {
          const changes = file.workbookChanges
          if (!embedded && !isWordSource(source) && adoptedVersion && changes && Object.hasOwn(changes, adoptedVersion)) {
            const edits = changes[adoptedVersion]
            const point = edits && shiftEmbeddedWorkbookRef({ sheet: source.sheet, range: source.cell }, { format: 'xlsx', edits })
            if (!point) {
              const reason = edits === null ? '工作簿结构变更记录不完整' : '原单元格或工作表已删除'
              unavailable(field, new Error(reason + '，请重新选择来源单元格。'), true)
              continue
            }
            if (point.sheet !== source.sheet || point.range !== source.cell)
              current = { ...source, sheet: point.sheet, cell: point.range }
          }
          const next = value(current, readLinkedCell)
          if (checkOnly(id)) {
            if (current !== source || next !== lastValue) {
              review.push(id)
              const moved = current !== source ? ' → ' + officeSourceLabel(current) : ''
              notices.push(`${source.path} · ${officeSourceLabel(source)}${moved} 当前为「${next}」，文稿采用「${lastValue}」。请核对后刷新。`)
            }
          } else if (current !== source || conflict || next !== lastValue) {
            if (!conflict) adopting = true
            values[id] = next
            adoptedVersions[id] = file.version
            // A concurrent edit can replay just the latest live read by id.
            // Include its final address even when only the reading changed.
            if (!isWordSource(current)) cells[id] = { sheet: current.sheet, cell: current.cell }
          } else if (adoptedVersion !== file.version) unchangedFields.push(field)
          if (request.action === 'mode') adoptedVersions[id] = file.version
        } catch (error) { unavailable(field, error) }
      }
      // A whole table can take one new revision even when only a single
      // reading changed. A save unrelated to any field must not dirty a draft.
      if (request.action === 'refresh' && (adopting || !request.liveOnly)) {
        for (const { id, source, lastValue } of unchangedFields) {
          values[id] = lastValue
          adoptedVersions[id] = file.version
          if (!isWordSource(source)) cells[id] = { sheet: source.sheet, cell: source.cell }
        }
      }
    } catch (error) { fields.forEach(field => unavailable(field, error, !!embedded)) }
  }
  if (request.action === 'mode') {
    const { id, mode } = request
    if (review.includes(id) || notices.length && inspection.fields.some(field => field.id === id && field.source.mode === 'pinned')) {
      office.verifyDraftTarget(binding)
      return result
    }
    const adoptedVersion = mode === 'live' && !notices.length ? adoptedVersions[id] : undefined
    return { ...await edit({ type: 'mode', id, mode, value: mode === 'live' ? values[id] : undefined, adoptedVersion, cell: cells[id] }), notices, observed }
  }
  if (!Object.keys(values).length) {
    return unchanged()
  }
  return { ...await edit({ type: 'refresh', values, adoptedVersions, cells }, request.liveOnly), notices, observed, review }
}
