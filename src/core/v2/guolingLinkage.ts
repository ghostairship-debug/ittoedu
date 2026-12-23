import {
  applyLinkagePlan, bindWorkbookText, LinkageConflictError, originalReads, planOfficeReadings, readShiftedCell,
  refreshWebTextFields, replaceOriginal, webWorkbookFields,
  type LinkagePlanOperation, type LinkageProjectSnapshot, type OfficeCellReference, type OfficeReadings,
  type OfficeRunner, type WorkbookRunner,
} from '../office/linkage'
import { resourceContentSha256 } from '../../shared/resourceContent'
import type { EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import { embeddedWorkbookCell, shiftEmbeddedWorkbookRef, type EmbeddedWorkbookResult, type WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { readLinkedCell } from '../../shared/workbench/officeCellValue'
import type { OfficeEditContent } from '../../shared/workbench/officeFiles'
import { structuralWorkbookEdits } from '../../shared/workbench/workbookStructure'
import type { ProjectData, ProjectSessionPort } from './guolingProject'
import { textTarget, trackWorkbookReferences } from './guolingLinkageTargets'
import { sourceIndex } from './projectPaths'
import { cacheIssues, locateScheduleRecord, planTableFields, scheduleValue, type ScheduleKey } from './tableDrivenUpdate'

/** Both runners operate on supplied bytes only. The host can inject its
 * existing embedded workbook/Office workers, without granting disk access. */
export interface GuolingLinkageAdapters {
  workbook: WorkbookRunner
  office: OfficeRunner
}

type Change = { path: string; expectedRevision: number } & (
  | { content: Extract<OfficeEditContent, { format: 'xlsx' }>; prepared?: never }
  | { content?: never; prepared: EmbeddedWorkbookResult })
type TextBinding = { path: string; key: string; ref: OfficeCellReference; prefix?: string; suffix?: string }
type GuardedText = Extract<LinkagePlanOperation, { kind: 'text' }> & { expectedConsumers: readonly string[] }

function original(project: ProjectData, path: string) {
  const bytes = project.files[path]
  if (!(bytes instanceof Uint8Array)) throw new Error('缺少 Office 原件 ' + path)
  return bytes
}

function addOffice(project: ProjectData, model: LinkageProjectSnapshot, path: string) {
  if (!model.assets[path]) {
    const bytes = model.bytes[path] = original(project, path)
    model.assets[path] = { id: path, path, filename: path.split('/').at(-1), officeVersion: resourceContentSha256(bytes),
      officeCells: Object.create(null) }
  }
  return model.assets[path].officeCells!
}

export function checkedOffice(run: OfficeRunner): OfficeRunner {
  return async request => {
    const result = await run(request)
    if (request.fieldEdit?.type === 'refresh') {
      for (const [id, value] of Object.entries(request.fieldEdit.values)) {
        const matches = result.fieldInfo?.fields.filter(field => field.id === id)
        const field = matches?.[0]
        if (!field || matches?.length !== 1 || field.source || field.duplicateId || field.conflict || field.value !== value)
          throw new LinkageConflictError('Office 字段缺失、已手改或未能刷新：' + request.id + ' · ' + id)
      }
    }
    return result
  }
}

type Link = ProjectData['bindings']['links'][number]
type TableTargets = Parameters<typeof planTableFields>[1]

/** Keep the candidate list even when the source cannot be adopted atomically. */
function checkedTablePlan(project: ProjectData, targets: TableTargets) {
  const plan = planTableFields(project.files, targets)
  if (!plan.adoptSource) {
    const names = plan.conflicts.map(item => item.path + ' · ' + item.field + ' (' +
      (item.issues?.map(issue => issue.message ?? issue.code).join('、') || item.status) + ')')
    const candidates = plan.safeUpdates.map(item => item.path + ' · ' + item.field + ' → ' + item.expected)
    const message = '换表未采用，请核对：' + names.join('；') +
      (candidates.length ? '。同源候选尚未写入：' + candidates.join('；') : '')
    throw Object.assign(new LinkageConflictError(message), plan)
  }
  Object.assign(project.files, plan.changes)
  return { ...plan, notices: plan.reviews.map(item => item.path + ' · ' + item.field + ' 的数量文案待主创复核') }
}

export type ScheduleBinding = { id: string; to: Link['to']; valueColumn: string }

/** First delivery verifies the actual values already placed by the author. Never adopt a hand edit as baseline. */
export function bindSchedule(project: ProjectData, path: string, book: EmbeddedWorkbookResult, key: ScheduleKey,
  targets: ScheduleBinding[]) {
  if (!targets.length || !/\.xlsx$/i.test(path) || Object.hasOwn(project.files, path))
    throw new LinkageConflictError('请指定首次装配的工作簿及目标字段，已有原件请换表。')
  const record = locateScheduleRecord(book, key)
  const fields = targets.map(({ id, to, valueColumn }) => {
    const result = scheduleValue(record, valueColumn)
    if (result?.cell) project.bindings.links.push({ id, to,
      from: { path, sheet: key.sheet, keyColumn: key.keyColumn, keyValue: key.keyValue, field: result.cell, valueColumn } })
    return { ...to, expected: result?.cell ? result.value : undefined, issues: record.issues }
  })
  const { notices } = checkedTablePlan(project, fields)
  project.files[path] = book.snapshot.bytes
  return notices
}

/** Known structure operations have already moved the sheet and any coordinate-only consumers.
 * Resolve keyed sources independently on both originals before staging text on this detached draft. */
function relocateSchedule(project: ProjectData, base: ProjectData, path: string,
  before: EmbeddedWorkbookResult, after: EmbeddedWorkbookResult, refs: Map<string, OfficeCellReference>) {
  const previous = new Map(base.bindings.links.map(link => [link.id, link.from]))
  const targets = project.bindings.links.flatMap<TableTargets[number]>(({ id, from, to }) => {
    if (from.path !== path) return []
    if (!from.keyColumn || !from.keyValue || !from.valueColumn) {
      // A direct replacement also has to check coordinate links before projecting the new book.
      const ref = refs.get(id)!
      const issues = cacheIssues(after, ref.sheet, ref.cell, ref.cell)
      return issues.length ? [{ ...to, issues }] : []
    }
    const old = previous.get(id)!
    const key = { keyColumn: from.keyColumn, keyValue: from.keyValue }
    const prior = locateScheduleRecord(before, { ...key, sheet: old.sheet! })
    const next = locateScheduleRecord(after, { ...key, sheet: from.sheet! })
    const baseline = scheduleValue(prior, from.valueColumn)
    const expected = scheduleValue(next, from.valueColumn)
    const linked = baseline?.cell && baseline.cell === refs.get(id)?.cell &&
      (old.lastValue === undefined || String(old.lastValue) === String(baseline.value))
    // The ordinary planner must not read the old coordinate on the new workbook.
    refs.delete(id)
    if (linked && expected?.cell) {
      from.field = expected.cell
      if (from.lastValue !== undefined) from.lastValue = expected.value
    }
    return [{ ...to, baseline: baseline?.value, expected: linked && expected?.cell ? expected.value : undefined,
      issues: [...prior.issues, ...next.issues] }]
  })
  return checkedTablePlan(project, targets)
}

export function wordReference(from: Link['from']) {
  return { assetId: from.path, target: from.wordTarget ?? { kind: 'field' as const, id: from.field } }
}

const noLegacyView = async () => { throw new Error('原件联动意外请求旧视图。') }

/** Commit the detached source plus any newly bound fields and dependent
 * presentation changes in one history entry. Never resolve a disk path. */
export async function commitGuolingOffice(session: ProjectSessionPort, project: ProjectData, expectedRevision: number,
  path: string, snapshot: EmbeddedOfficeSnapshot, run: OfficeRunner) {
  if (session.revision !== expectedRevision) throw new LinkageConflictError('工程版本已变化。')
  project.files[path] = snapshot.bytes
  const model: LinkageProjectSnapshot = { assets: Object.create(null), bytes: Object.create(null), placements: Object.create(null) }
  const markers = new Map(snapshot.fieldInfo?.fields.map(field => [field.id, field]))
  for (const { from, to } of project.bindings.links) {
    if (to.path === path) {
      const field = markers.get(to.field)
      if (!field || field.source || field.duplicateId)
        throw new LinkageConflictError('修改会移除或重复关联字段，请先断开关联：' + to.field)
    }
    if (from.path !== path || snapshot.inspection.format !== 'docx' || !/\.pptx$/i.test(to.path)) continue
    addOffice(project, model, path)
    addOffice(project, model, to.path)[to.field] = wordReference(from)
  }
  if (model.assets[path]) {
    const office = await planOfficeReadings(model, new Map(), checkedOffice(run), noLegacyView,
      { id: path, snapshot }, Object.values(model.assets))
    if (office.notices.length) throw new LinkageConflictError(office.notices.join('；'))
    Object.assign(project.files, applyLinkagePlan(model, office.edits).snapshot.bytes)
  }
  return session.commit(project, expectedRevision)
}

function numeric(result: EmbeddedWorkbookResult, { sheet, cell }: OfficeCellReference) {
  const value = embeddedWorkbookCell(result.snapshot, sheet, cell)?.value
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new LinkageConflictError(sheet + '!' + cell + ' 不是数值。')
  return value
}

/** The neutral text primitive returns a reference only. Capture its actual
 * read set and share the consumer guard with the workbook replacement. */
async function bindText(model: LinkageProjectSnapshot, project: ProjectData, bindings: TextBinding[],
  before: EmbeddedWorkbookResult, expectedConsumers: readonly string[]) {
  const ops: GuardedText[] = []
  const targets = new Map<TextBinding, ReturnType<typeof textTarget>>()
  for (const binding of bindings) {
    const { path, key, ref, prefix = '', suffix = '' } = binding
    const source = project.files[path]
    if (typeof source !== 'string') throw new Error('缺少看板源文 ' + path)
    const target = textTarget(path, key, source)
    targets.set(binding, target)
    const { assetId, sheet, cell } = ref
    const text = readLinkedCell(before.snapshot.inspection.sheets, ref)
    const caption = prefix + text + suffix
    if (typeof target.current === 'number' && (prefix || suffix))
      throw new LinkageConflictError('数字字段不能带前后缀：' + path + ' · ' + key)
    if (target.current !== (typeof target.current === 'number' ? numeric(before, ref) : caption))
      throw new LinkageConflictError('看板字段已手改，保留当前稿：' + path + ' · ' + key)
    const reference = text === '待填' && embeddedWorkbookCell(before.snapshot, sheet, cell)?.value == null
      ? { ...ref, text: { prefix, suffix, lastValue: text } }
      : await bindWorkbookText(model, caption, { type: 'bind', start: prefix.length, text, assetId, sheet, cell }, async () => before)
    ops.push({ kind: 'text', placement: model.placements[path], key, field: { reference, text: caption },
      reads: originalReads(model, assetId), expectedConsumers })
  }
  return { ops, targets }
}

function projectText(project: ProjectData, model: LinkageProjectSnapshot, result: EmbeddedWorkbookResult,
  targets: Map<TextBinding, ReturnType<typeof textTarget>>) {
  const patches = new Map<string, { start: number; end: number; value: string }[]>()
  for (const [{ path, key }, target] of targets) {
    const field = model.placements[path].fields![key]
    const value = typeof target.current === 'number' ? numeric(result, field.reference) : field.text!
    if (value === target.current) continue
    const list = patches.get(path) ?? []
    list.push({ start: target.start, end: target.end, value: target.encode(value) })
    patches.set(path, list)
  }
  for (const [path, list] of patches) {
    let source = project.files[path] as string
    for (const { start, end, value } of list.sort((a, b) => b.start - a.start))
      source = source.slice(0, start) + value + source.slice(end)
    project.files[path] = source
  }
}

/** Stage originals, shifted relationships and standard sources together on
 * the detached effective draft. Only the final CAS adds a history entry. */
export async function applyGuolingLinkage(session: ProjectSessionPort,
  { path: requested, expectedRevision, content, prepared }: Change, adapters: GuolingLinkageAdapters) {
  if (session.revision !== expectedRevision) throw new LinkageConflictError('工程版本已变化。')
  const base = session.snapshot()
  const project = { ...base, bindings: structuredClone(base.bindings), files: { ...base.files } }
  const path = sourceIndex(Object.keys(project.files))(requested)
  if (!/\.xlsx$/i.test(path) || content && content.format !== 'xlsx') throw new Error('请选择 Excel 工作簿。')
  const bytes = original(project, path)
  const workbookVersion = resourceContentSha256(bytes)
  const request = { id: path, name: path.split('/').at(-1), bytes, expectedVersion: workbookVersion }
  const result = prepared ?? await adapters.workbook({ ...request, content })
  const { snapshot } = result
  const edits = [...(content && structuralWorkbookEdits(content)) ?? [], ...result.rowMoves ?? []]
  const moves = { format: 'xlsx' as const, edits }
  const refs = trackWorkbookReferences(project.bindings, path, bytes, snapshot.bytes, moves)
  const keyed = project.bindings.links.some(link => link.from.path === path && link.from.keyColumn)
  const before = keyed ? await adapters.workbook(request) : undefined
  if (edits.length) {
    project.canvas = { ...base.canvas, blocks: base.canvas.blocks.map(block => {
      const view = block.officeView
      if (block.path !== path || view?.format !== 'xlsx') return block
      const next = shiftEmbeddedWorkbookRef(view, moves)
      if (!next) throw new LinkageConflictError('操作会删除在用的表区 ' + view.sheet + '!' + view.range + '，请先调整放置范围。')
      return { ...block, officeView: { ...view, sheet: next.sheet, range: next.range } }
    }) }
    const history = project.bindings.workbookMoves ??= []
    const entry = history.find(item => item.path === path)
    if (entry) entry.edits.push(...edits)
    else history.push({ path, edits })
  }
  const plan = before && relocateSchedule(project, base, path, before, result, refs)
  let notices: string[]
  try {
    notices = await projectConsumers(project, path, request, refs, moves, result, adapters, before)
  } catch (error) {
    if (!plan || !(error instanceof Error)) throw error
    throw Object.assign(error, { adoptSource: false, safeUpdates: plan.safeUpdates, reviews: plan.reviews,
      conflicts: [{ status: 'conflict', message: error.message }] })
  }
  const revision = await session.commit(project, expectedRevision)
  return { revision, snapshot, notices: [...new Set([...plan?.notices ?? [], ...notices])], diagnostics: snapshot.diagnostics ?? [] }
}

async function projectConsumers(project: ProjectData, path: string,
  request: { id: string; name?: string; bytes: Uint8Array; expectedVersion: string },
  refs: Map<string, OfficeCellReference>, moves: WorkbookReferenceChange,
  result: EmbeddedWorkbookResult, adapters: GuolingLinkageAdapters, before?: EmbeddedWorkbookResult) {
  const { snapshot } = result
  const asset = { id: path, path, filename: request.name, workbookVersion: request.expectedVersion }
  const model: LinkageProjectSnapshot = { assets: { [path]: asset }, bytes: { [path]: request.bytes }, placements: Object.create(null) }
  const text: TextBinding[] = [], notices: string[] = []
  const readings: OfficeReadings = new Map()
  for (const { id, to } of project.bindings.links) {
    const ref = refs.get(id)
    if (!ref) continue
    if (/\.(docx|pptx)$/i.test(to.path)) {
      const cells = addOffice(project, model, to.path)
      const { ref: next, value } = readShiftedCell(to.path, ref, snapshot, moves, notices)
      cells[to.field] = next
      if (!readings.has(to.path)) readings.set(to.path, { cells, values: Object.create(null) })
      readings.get(to.path)!.values[to.field] = value
    } else {
      const placement = model.placements[to.path] ??= { id: to.path, name: to.path, fields: Object.create(null) }
      placement.fields![to.field] = { reference: ref }
      text.push({ path: to.path, key: to.field, ref, prefix: to.prefix, suffix: to.suffix })
    }
  }
  // An unplaced Word original can still supply a paragraph to a slide.
  for (const { from, to } of project.bindings.links) {
    if (readings.has(from.path) && /\.docx$/i.test(from.path) && /\.pptx$/i.test(to.path))
      addOffice(project, model, to.path)[to.field] = wordReference(from)
  }
  const replacement = replaceOriginal(model, { ...asset, workbookVersion: snapshot.binding.fileVersion }, snapshot.bytes)
  if (replacement.kind !== 'replace' || !replacement.expectedConsumers) throw new Error('缺少工作簿引用快照。')
  const { ops, targets } = text.length
    ? await bindText(model, project, text, before ?? await adapters.workbook(request), replacement.expectedConsumers)
    : { ops: [], targets: new Map() }
  const bound = applyLinkagePlan(model, ops).snapshot

  // The neutral planner reads Word before refreshing dependent slides.
  // There are no legacy view placements to render into .guoling/.
  const office = await planOfficeReadings(bound, readings, checkedOffice(adapters.office), noLegacyView)
  const web = refreshWebTextFields(bound, webWorkbookFields(Object.values(bound.placements), path), snapshot, moves)
  if (office.notices.length) throw new LinkageConflictError(office.notices.join('；'))
  // applyLinkagePlan validates expectedConsumers on replace, reads on text.
  // One workbook owns all text ops in this transaction.
  const checked = { ...replacement, expectedConsumers: ops[0]?.expectedConsumers ?? replacement.expectedConsumers }
  const next = applyLinkagePlan(bound, [checked, ...office.edits, ...web.edits]).snapshot
  Object.assign(project.files, next.bytes)
  projectText(project, next, result, targets)
  return [...notices, ...web.notices]
}
