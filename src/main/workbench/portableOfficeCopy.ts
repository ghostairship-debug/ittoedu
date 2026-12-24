import { createHash, randomUUID } from 'node:crypto'
import { modelToProjectData, projectDataToGlxModel } from '../../core/v2/glxDocumentModel'
import { parseProject, type ProjectData } from '../../core/v2/guolingProject'
import { isSourcePath, pathKey } from '../../core/v2/projectPaths'
import { resourceContentSha256 } from '../../shared/resourceContent'
import type { EmbeddedWorkbookOrigin } from '../../shared/workbench/workbookStructureSchema'
import type { DocumentModel } from '../../shared/workbench/document'
import type { EmbeddedOfficeFieldEdit, EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import { readLinkedCell } from '../../shared/workbench/officeCellValue'
import { isWordSource, officeSourceLabel, officeWorkbookKey, type OfficeExcelCell, type OfficeField,
  type OfficeFieldSource, type OfficeWordSource } from '../../shared/workbench/officeFields'
import type { PortableOfficeGroup, PortableOfficeSummary } from '../../shared/workbench/portableOffice'
import { wordSources } from '../../shared/workbench/wordSources'
import type { WorkspaceOfficeSource } from '../../shared/workbench/workspaceLinks'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import { projectEmbeddedOfficeOffThread, projectEmbeddedWorkbookOffThread } from './office/officeContentWorker'
import { workbookAnchorReader } from './office/workbookAnchor'
import { readGlxWorkbook } from './workspaceEmbeddedReferences'

type Course = Extract<DocumentModel, { kind: 'text' }>
type Read = (path: string, embedded?: EmbeddedWorkbookOrigin) => Promise<WorkspaceOfficeSource>
type Candidate = { name: string; location: string; field: OfficeField }
type Conversion = { id: string; value: string; ref: OfficeExcelCell | Pick<OfficeWordSource, 'target'> }
type Origin = {
  id?: string; version: string; include?: WorkspaceOfficeSource
  resolve(source: OfficeFieldSource): { value: string; label: string; ref: Conversion['ref'] }
}
function message(error: unknown) {
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return '找不到来源文件。'
  return error instanceof Error ? error.message : String(error)
}


/** V2 has no implicit disk aliases. Reuse an embedded original only after the
 * authorized workspace version and that exact original have been identified. */
async function originFor(project: ProjectData, docs: Map<string, EmbeddedOfficeSnapshot>, source: OfficeFieldSource, read: Read): Promise<Origin> {
  const embedded = isWordSource(source) ? undefined : source.embedded
  const input = embedded && embedded.projectId === project.manifest.projectId
    ? { path: source.path, embedded, ...readGlxWorkbook({ snapshot: () => project }, embedded) }
    : await read(source.path, embedded)
  if (officeWorkbookKey(input) !== officeWorkbookKey(source)) throw new Error('所选原件与原关联来源不符。')
  const names = new Set((embedded ? embedded.projectId === project.manifest.projectId ? [embedded.assetId] : []
    : [source.path, 'files/' + source.path]).map(pathKey))
  const matches = Object.entries(project.files).filter(([path, bytes]) =>
    names.has(pathKey(path)) && bytes instanceof Uint8Array && resourceContentSha256(bytes) === input.version)
  if (matches.length > 1) throw new Error('工程中有多份原件关联这个来源，请先确认要使用的原件。')
  const id = matches[0]?.[0]
  const include = id ? undefined : input
  if (isWordSource(source)) {
    const doc = id ? docs.get(id) : await projectEmbeddedOfficeOffThread({
      id: input.path, name: input.name, format: 'docx', bytes: input.bytes, expectedVersion: input.version,
    })
    if (doc?.inspection.format !== 'docx') throw new Error('无法读取引用的 Word 原件。')
    const word = wordSources(doc.inspection, doc.fieldInfo?.fields)
    const labels = new Map(word.items.map(item => [wordTargetKey(item.target), item.label]))
    return { id, include, version: doc.binding.fileVersion, resolve(ref) {
      if (!isWordSource(ref)) throw new Error('来源不是 Word 文档。')
      return { ref: { target: ref.target }, value: word.value(ref.target), label: labels.get(wordTargetKey(ref.target)) ?? officeSourceLabel(ref) }
    } }
  }

  const { snapshot } = await projectEmbeddedWorkbookOffThread({
    id: id ?? input.path, name: input.name, bytes: input.bytes, expectedVersion: input.version,
  })
  const resolveCell = workbookAnchorReader(input.workbookMoves)
  return { id, version: snapshot.binding.fileVersion, include, resolve(source) {
    if (isWordSource(source)) throw new Error('来源不是 Excel 工作簿。')
    const { sheet, cell } = resolveCell(source)
    const ref = { sheet, cell }
    const moved = sheet !== source.sheet || cell !== source.cell
    return { ref, value: readLinkedCell(snapshot.inspection.sheets, ref),
      label: officeSourceLabel(source) + (moved ? ' → ' + sheet + '!' + cell : '') }
  } }
}


/** Convert the chosen fields with the exact values offered in the preview. */
async function convert(copy: ProjectData, path: string, fields: Conversion[], sourceId: string) {
  const values: Record<string, string> = Object.create(null)
  const edits: EmbeddedOfficeFieldEdit[] = []
  for (const { id, ref, value } of fields) {
    const from = 'target' in ref ? { path: sourceId, wordTarget: ref.target,
      field: ref.target.kind === 'field' ? ref.target.id : ref.target.kind === 'paragraph' ? ref.target.paraId : 'title' }
      : { path: sourceId, sheet: ref.sheet, field: ref.cell }
    copy.bindings.links.push({ id: randomUUID(), from, to: { path, field: id } })
    if ('target' in ref) edits.push({ type: 'convert', id, value })
    else values[id] = value
  }
  if (Object.keys(values).length) edits.push({ type: 'convertMany', values })
  for (const fieldEdit of edits) {
    const bytes = copy.files[path]
    if (!(bytes instanceof Uint8Array)) throw new Error('工程内缺少 Office 原件。')
    const updated = await projectEmbeddedOfficeOffThread({ id: path, bytes, format: /\.docx$/i.test(path) ? 'docx' : 'pptx',
      expectedVersion: resourceContentSha256(bytes), fieldEdit })
    copy.files[path] = updated.bytes
  }
}

function addSource(copy: ProjectData, source: WorkspaceOfficeSource) {
  const names = [...Object.keys(copy.files), ...copy.manifest.media ?? []]
  const filename = source.name.split(/[\\/]/).at(-1)!
  const name = isSourcePath(filename) && /\.(docx|xlsx)$/i.test(filename)
    ? filename : /\.docx$/i.test(source.path) ? '来源.docx' : '来源.xlsx'
  // Keep the leaf filename and avoid collisions with files and folder aliases.
  let path = name
  if (names.some(item => pathKey(item.split('/')[0]) === pathKey(path))) path = randomUUID() + '/' + name
  copy.files[path] = source.bytes
  return path
}

export async function portableOfficeCopy(model: Course, read: Read, selected?: string[]) {
  const project = modelToProjectData(model)
  const result = await transferOfficeLinks(project, read, selected)
  return { ...result, model: result.converted ? projectDataToGlxModel(parseProject(project), model) : model }
}

/** Both destinations use the same verified sources. Stage every selected
 * conversion on a detached project before the caller publishes any of it. */
export async function transferOfficeLinks(project: ProjectData, read: Read, selected?: string[]) {
  const summary: PortableOfficeSummary = { groups: [], skipped: [] }
  const docs = new Map<string, EmbeddedOfficeSnapshot>()
  const candidates = new Map<string, Candidate[]>()
  const skip = (document: string, source: string, reason: string) => {
    const previous = summary.skipped.find(item => item.document === document && item.source === source && item.reason === reason)
    if (previous) previous.count++
    else summary.skipped.push({ document, source, reason, count: 1 })
  }

  const versions = new Map<string, string>()
  for (const [name, bytes] of Object.entries(project.files)) {
    if (!/\.(docx|pptx)$/i.test(name) || !(bytes instanceof Uint8Array)) continue
    try {
      const snapshot = await projectEmbeddedOfficeOffThread({ id: name, format: /\.docx$/i.test(name) ? 'docx' : 'pptx', bytes })
      versions.set(name, snapshot.binding.fileVersion)
      if (snapshot.inspection.format === 'docx') docs.set(name, snapshot)
      const info = snapshot.fieldInfo
      if (!info) continue
      const locations = new Map(info.paragraphs.map(p => [p.id, p.label]))
      for (const field of info.fields) {
        const source = field.source
        if (!source) continue
        const location = locations.get(field.paragraphId) ?? field.paragraphId
        const reason = field.conflict ? '已手动改写，保留当前文字。' : field.duplicateId ? '字段标识重复。'
          : source.mode === 'pinned' ? '固定版本。' : source.mode === 'manual' ? '手动刷新。' : ''
        if (reason) { skip(name, source.path, location + ' · ' + officeSourceLabel(source) + ' · ' + reason); continue }
        const key = officeWorkbookKey(source)
        const items = candidates.get(key) ?? []
        items.push({ name, location, field: { ...field, source } })
        candidates.set(key, items)
      }
    } catch (error) { skip(name, '文档原件', message(error)) }
  }
  const plans = new Map<string, { origin: Origin; fields: Map<string, Conversion[]> }>()
  for (const [key, items] of candidates) {
    const source = items[0].field.source
    const embedded = !isWordSource(source) && source.embedded
    const label = embedded ? source.path + ' · ' + embedded.assetId : source.path
    let origin: Origin
    try { origin = await originFor(project, docs, source, read) }
    catch (error) {
      for (const item of items) skip(item.name, label, message(error))
      continue
    }
    const bucket = () => ({ consumers: new Map<string, PortableOfficeGroup['consumers'][number]>(),
      fields: new Map<string, Conversion[]>() })
    const matching = bucket(), updates = bucket()
    for (const { name, field, location } of items) {
      try {
        const reading = origin.resolve(field.source)
        const changed = reading.value !== field.value
        if (changed) summary.skipped.push({ document: name, source: label, count: 1, refresh: true,
          reason: location + ' · ' + reading.label + ' 与当前文字不同。' })
        const { consumers, fields } = changed ? updates : matching
        const row = consumers.get(name) ?? { document: name, count: 0, locations: [] as string[] }
        row.locations.push(location + ' ← ' + reading.label + (changed ? ' 「' + field.value + '」 → 「' + reading.value + '」' : ''))
        row.count++
        consumers.set(name, row)
        const list = fields.get(name) ?? []
        list.push({ id: field.id, value: reading.value, ref: reading.ref })
        fields.set(name, list)
      } catch (error) { skip(name, label, location + ' · ' + message(error)) }
    }
    for (const group of [matching, updates]) {
      const { fields, consumers } = group
      if (!fields.size) continue
      // A disk workbook is taken in full. Keep consent scoped to the shown
      // version and values, including when the same source is chosen twice.
      const identity = [...fields].map(([id, list]) => [id, versions.get(id), list])
      const id = createHash('sha256').update(JSON.stringify([key, origin.id, origin.version, identity])).digest('hex')
      const refresh = group === updates
      const target = refresh ? (summary.updates ??= []) : summary.groups
      target.push({ id, source: source.path, ...(embedded && { embedded: { ...embedded, name: origin.include?.name ?? embedded.name } }),
        ...(refresh && { refresh }), kind: origin.include ? 'include' : 'embedded', consumers: [...consumers.values()] })
      plans.set(id, { origin, fields })
    }
  }
  if (!selected?.length) return { summary, converted: 0 }
  if (selected.some(id => !plans.has(id))) throw new Error('来源文件或可转换的关联已变化，请重新预览并核对所选引用。')

  let converted = 0
  for (const id of new Set(selected)) {
    const { origin, fields } = plans.get(id)!
    const sourceId = origin.id ??= addSource(project, origin.include!)
    for (const [consumer, list] of fields) {
      await convert(project, consumer, list, sourceId)
      converted += list.length
    }
  }
  return { summary, converted }
}
