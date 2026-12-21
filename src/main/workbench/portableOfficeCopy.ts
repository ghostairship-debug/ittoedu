import { createHash, randomUUID } from 'node:crypto'
import { embeddedOfficeAsset } from '../../core/course/embeddedOffice'
import type { ComponentAsset, EmbeddedWorkbookOrigin, OfficeInternalReference } from '../../shared/contracts/component-platform/project'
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

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
type Read = (path: string, embedded?: EmbeddedWorkbookOrigin) => Promise<WorkspaceOfficeSource>
type Candidate = { asset: ComponentAsset; name: string; location: string; field: OfficeField }
type Conversion = { id: string; value: string; ref: OfficeExcelCell | Pick<OfficeWordSource, 'target'> }
type Origin = {
  id?: string; version: string; include?: WorkspaceOfficeSource
  resolve(source: OfficeFieldSource): { value: string; label: string; ref: Conversion['ref'] }
}
function message(error: unknown) {
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return '找不到来源工作簿。'
  return error instanceof Error ? error.message : String(error)
}

/** Only an existing link identifies a workspace original. Equal filenames,
 * displayed readings or ZIP entries do not make two assets interchangeable. */
async function originFor(model: Course, docs: Map<string, EmbeddedOfficeSnapshot>, source: OfficeFieldSource, read: Read): Promise<Origin> {
  const key = officeWorkbookKey(source)
  const matches = Object.values(model.project.assets).filter(asset => asset.workspaceLink && officeWorkbookKey(asset.workspaceLink) === key)
  if (matches.length > 1) throw new Error('工程中有多份原件关联这个来源，请在属性中选择要使用的原件。')
  const asset = matches[0]
  if (asset?.workspaceLink?.mode === 'pinned') throw new Error('工程内的来源已固定版本。')
  if (isWordSource(source)) {
    const doc = asset && docs.get(asset.id)
    if (doc?.inspection.format !== 'docx') throw new Error('工程中没有关联此路径的 Word 原件。')
    const word = wordSources(doc.inspection, doc.fieldInfo?.fields)
    const labels = new Map(word.items.map(item => [wordTargetKey(item.target), item.label]))
    return { id: asset.id, version: doc.binding.fileVersion, resolve(ref) {
      if (!isWordSource(ref)) throw new Error('来源不是 Word 文档。')
      return { ref: { target: ref.target }, value: word.value(ref.target), label: labels.get(wordTargetKey(ref.target)) ?? officeSourceLabel(ref) }
    } }
  }
  const include = asset ? undefined : await read(source.path, source.embedded)
  if (include && officeWorkbookKey(include) !== key) throw new Error('所选工作簿与原关联来源不符。')
  const bytes = asset ? model.resources.assets[asset.id] : include?.bytes
  const expectedVersion = asset ? asset.workbookVersion : include?.version
  if (!bytes || !expectedVersion) throw new Error('工程中的来源不是可用的 Excel 工作簿。')
  const { snapshot } = await projectEmbeddedWorkbookOffThread({
    id: asset?.id ?? source.path, name: include?.name ?? asset?.filename, bytes, expectedVersion,
  })
  // The field is anchored in the source GLX. Replay that book's adopted
  // history, then only the local moves made since the last adoption.
  const base = asset?.workspaceLink?.workbookBase
  const resolveCell = workbookAnchorReader(base
    ? [...base.moves, ...(asset.workbookMoves?.slice(base.localCount) ?? [])]
    : asset?.workbookMoves ?? include?.workbookMoves)
  return { id: asset?.id, version: snapshot.binding.fileVersion, include, resolve(source) {
    if (isWordSource(source)) throw new Error('来源不是 Excel 工作簿。')
    const { sheet, cell } = resolveCell(source)
    const ref = { sheet, cell }
    const moved = sheet !== source.sheet || cell !== source.cell
    return { ref, value: readLinkedCell(snapshot.inspection.sheets, ref),
      label: officeSourceLabel(source) + (moved ? ' → ' + sheet + '!' + cell : '') }
  } }
}

/** The transaction changes only the reference markers, never the displayed
 * text. Reuse the existing view HTML and leave all placements untouched. */
async function convert(copy: Course, assetId: string, fields: Conversion[], sourceId: string) {
  const { version, ...original } = embeddedOfficeAsset(copy, assetId)
  const asset = copy.project.assets[assetId]
  const refs = new Map<string, OfficeInternalReference>()
  const values: Record<string, string> = Object.create(null)
  const edits: EmbeddedOfficeFieldEdit[] = []
  for (const { id, ref, value } of fields) {
    refs.set(id, { assetId: sourceId, ...ref })
    if ('target' in ref) edits.push({ type: 'convert', id, value })
    else values[id] = value
  }
  if (Object.keys(values).length) edits.push({ type: 'convertMany', values })
  let bytes = original.bytes, expectedVersion = version
  for (const fieldEdit of edits) {
    const updated = await projectEmbeddedOfficeOffThread({ ...original, bytes, expectedVersion, fieldEdit })
    bytes = updated.bytes
    expectedVersion = updated.binding.fileVersion
  }
  copy.resources.assets[assetId] = bytes
  copy.project.assets[assetId] = { ...asset, officeVersion: expectedVersion, byteLength: bytes.byteLength,
    officeCells: { ...asset.officeCells, ...Object.fromEntries(refs) } }
}

export async function portableOfficeCopy(model: Course, read: Read, selected?: string[]) {
  const summary: PortableOfficeSummary = { groups: [], skipped: [] }
  const docs = new Map<string, EmbeddedOfficeSnapshot>()
  const candidates = new Map<string, Candidate[]>()
  const skip = (document: string, source: string, reason: string) => {
    const previous = summary.skipped.find(item => item.document === document && item.source === source && item.reason === reason)
    if (previous) previous.count++
    else summary.skipped.push({ document, source, reason, count: 1 })
  }
  // Inspect each original once, including those shared by several views.
  for (const asset of Object.values(model.project.assets)) {
    if (!asset.officeVersion) continue
    const name = asset.workspaceLink?.path ?? asset.filename ?? asset.path
    try {
      const { version, ...input } = embeddedOfficeAsset(model, asset.id)
      const snapshot = await projectEmbeddedOfficeOffThread({ ...input, expectedVersion: version })
      if (snapshot.inspection.format === 'docx') docs.set(asset.id, snapshot)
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
        items.push({ asset, name, location, field: { ...field, source } })
        candidates.set(key, items)
      }
    } catch (error) { skip(name, '文档原件', message(error)) }
  }
  const plans = new Map<string, { origin: Origin; fields: Map<string, Conversion[]> }>()
  for (const [key, items] of candidates) {
    const source = items[0].field.source
    const embedded = !isWordSource(source) && source.embedded
    const label = embedded ? source.path + ' · ' + embedded.name : source.path
    let origin: Origin
    try { origin = await originFor(model, docs, source, read) }
    catch (error) {
      for (const item of items) skip(item.name, label, message(error))
      continue
    }
    const consumers = new Map<string, PortableOfficeGroup['consumers'][number]>()
    const fields = new Map<string, Conversion[]>()
    for (const { name, asset, field, location } of items) {
      try {
        const reading = origin.resolve(field.source)
        if (reading.value !== field.value) {
          skip(name, label, location + ' · ' + reading.label + ' 与当前文字不同。')
          continue
        }
        const row = consumers.get(asset.id) ?? { document: name, count: 0, locations: [] as string[] }
        row.locations.push(location + ' ← ' + reading.label)
        row.count++
        consumers.set(asset.id, row)
        const list = fields.get(asset.id) ?? []
        list.push({ id: field.id, value: field.value, ref: reading.ref })
        fields.set(asset.id, list)
      } catch (error) { skip(name, label, location + ' · ' + message(error)) }
    }
    if (!fields.size) continue
    // A selected disk workbook is taken in full. A change to an unreferenced
    // sheet must invalidate that consent even if all visible values match.
    const identity = [...fields].map(([id, list]) => [id, model.project.assets[id].officeVersion, list.map(f => [f.id, f.ref])])
    const id = createHash('sha256').update(JSON.stringify([key, origin.id, origin.version, identity])).digest('hex')
    summary.groups.push({ id, source: source.path, ...(embedded && { embedded: { ...embedded, name: origin.include?.name ?? embedded.name } }),
      kind: origin.include ? 'include' : 'embedded', consumers: [...consumers.values()] })
    plans.set(id, { origin, fields })
  }
  if (!selected?.length) return { model, summary, converted: 0 }
  if (selected.some(id => !plans.has(id))) throw new Error('来源文件或可转换的关联已变化，请重新预览后再另存。')
  const copy: Course = { ...model, project: { ...model.project, assets: { ...model.project.assets } },
    resources: { ...model.resources, assets: { ...model.resources.assets } } }
  let converted = 0
  for (const id of new Set(selected)) {
    const { origin, fields } = plans.get(id)!
    const sourceId = origin.id ?? 'xlsx_' + randomUUID()
    if (origin.include) {
      const { bytes, name } = origin.include
      copy.project.assets[sourceId] = { id: sourceId, filename: name, workbookVersion: origin.version,
        path: 'workbooks/' + sourceId + '.xlsx', byteLength: bytes.byteLength,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
      copy.resources.assets[sourceId] = bytes
    }
    for (const [consumer, list] of fields) {
      await convert(copy, consumer, list, sourceId)
      converted += list.length
    }
  }
  return { model: copy, summary, converted }
}
