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
import { bindingsSchema, type ProjectData, type ProjectSessionPort } from './guolingProject'
import { textTarget } from './guolingLinkageTargets'
import { trackWorkbookReferences } from './guolingWorkbookReferences'
import { pathKey, sourceIndex } from './projectPaths'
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

type ScheduleGroup = NonNullable<ProjectData['bindings']['scheduleGroups']>[number]
type ScheduleMember = ScheduleGroup['members'][number]
type JointMember = { sourceId: string; badge?: string }

function groupFor(groups: ScheduleGroup[], path: string) {
  return groups.find(group => pathKey(group.path) === pathKey(path))
}

// Earlier joint deliveries encoded their roster in the link ID. Recover it on
// the detached draft only when no saved group owns this workbook. IDs stay opaque.
function scheduleGroups(bindings: ProjectData['bindings']) {
  const groups = bindings.scheduleGroups ?? []
  for (const { id, from } of bindings.links) {
    if (!from.keyColumn || !id.startsWith('schedule:') || groupFor(groups, from.path)) continue
    const scope = id.slice('schedule:'.length, id.lastIndexOf(':'))
    const { path, sheet, keyColumn, keyValue } = from
    try {
      groups.push(bindingsSchema.shape.scheduleGroups.unwrap().element.parse({
        ...JSON.parse(decodeURIComponent(scope)), path, sheet, keyColumn, keyValue,
      }))
    } catch { /* Unrelated binding ID. */ }
  }
  if (groups.length) bindings.scheduleGroups = groups
  return groups
}

function sameScheduleKey(from: Partial<ScheduleKey>, key: ScheduleKey) {
  return from.sheet === key.sheet && from.keyColumn === key.keyColumn && from.keyValue === key.keyValue
}

function existingPath(project: ProjectData, path: string) {
  return Object.hasOwn(project.files, path) ? path : Object.keys(project.files).find(name => pathKey(name) === pathKey(path))
}

function memberPath(project: ProjectData, member: ScheduleMember) {
  return 'pageId' in member ? project.deck.pages.find(page => page.id === member.pageId)?.path
    : existingPath(project, member.path) ?? member.path
}

/** An older returned bindings.json can omit the roster or some of its members.
 * Preserve them on the detached draft even if accepting the workbook is deferred. */
export function retainScheduleMembers(previous: ProjectData, next: ProjectData, moves?: ReadonlyMap<string, string>) {
  const renamed = moves?.size ? new Map([...moves].map(([from, to]) => [pathKey(from), to])) : undefined
  const mapPath = (path: string) => renamed?.get(pathKey(path)) ?? path
  for (const prior of previous.bindings.scheduleGroups ?? []) {
    const path = existingPath(next, mapPath(prior.path))
    if (!path) continue
    const groups = next.bindings.scheduleGroups ??= []
    const group = groupFor(groups, path)
    if (!group) {
      const cloned = structuredClone(prior)
      groups.push({ ...cloned, path, members: cloned.members.map(member =>
        'path' in member ? { ...member, path: mapPath(member.path) } : member) })
      continue
    }
    if (group.sourceId !== prior.sourceId || !sameScheduleKey(group, prior))
      throw new LinkageConflictError('回件与工程已采用的排期来源或业务键不一致：' + prior.path)
    const members = structuredClone(prior.members).map(member =>
      'path' in member ? { ...member, path: mapPath(member.path) } : member)
    for (const incoming of group.members) {
      const member = members.find(item => item.field === incoming.field && ('pageId' in incoming
        ? 'pageId' in item && item.pageId === incoming.pageId
        : 'path' in item && pathKey(item.path) === pathKey(incoming.path)))
      if (!member) members.push(incoming)
      else if (member.column !== incoming.column || member.badge !== incoming.badge)
        throw new LinkageConflictError('回件更改了联合交付成员的取值列或定位：' + incoming.field)
    }
    group.members = members
  }
}

function joinSchedule(project: ProjectData, path: string, key: ScheduleKey, targets: ScheduleBinding[],
  joint?: JointMember) {
  const groups = scheduleGroups(project.bindings)
  const adopted = groups.find(group => group.sourceId === joint?.sourceId)
  if (adopted && pathKey(adopted.path) !== pathKey(path))
    throw new LinkageConflictError('请复用工程已有排期原件：' + adopted.path)
  const group = groupFor(groups, path)
  const related = project.bindings.links.filter(({ from }) => from.path === path && from.keyColumn)
  if (group && (!sameScheduleKey(group, key) || joint && group.sourceId !== joint.sourceId) ||
      related.some(({ from }) => !sameScheduleKey(from, key)))
    throw new LinkageConflictError('与工程已采用的排期来源或业务键不一致。')
  if (!joint) return

  // An embedded original can own a binding without having a deck page ID.
  const members = group?.members ?? []
  const register = (to: Link['to'], column: string, assembling = false) => {
    const prior = members.find(item => item.field === to.field && memberPath(project, item) === to.path)
    if (prior) {
      if (assembling) Object.assign(prior, { column, badge: joint.badge })
      return
    }
    const page = project.deck.pages.find(item => item.path === to.path)
    members.push({ ...(page ? { pageId: page.id } : { path: to.path }), field: to.field, column,
      badge: assembling ? joint.badge : undefined })
  }
  for (const { from, to } of related) if (from.valueColumn) register(to, from.valueColumn)
  for (const { to, valueColumn } of targets) register(to, valueColumn, true)
  if (!group) (project.bindings.scheduleGroups ??= []).push({ sourceId: joint.sourceId, path, ...key, members })
}

/** First delivery verifies the actual values already placed by the author. Never adopt a hand edit as baseline. */
export function bindSchedule(project: ProjectData, requestedPath: string, book: EmbeddedWorkbookResult, key: ScheduleKey,
  targets: ScheduleBinding[], options?: { reuseOriginal: true; joint?: JointMember }) {
  const canonical = existingPath(project, requestedPath)
  const path = canonical ?? requestedPath
  const adopted = canonical ? project.files[canonical] : undefined
  if (!targets.length || !/\.xlsx$/i.test(path) || adopted !== undefined && !options?.reuseOriginal)
    throw new LinkageConflictError('请指定首次装配的工作簿及目标字段，已有原件请换表。')
  // A second original can join the same edition. Only the replacement transaction may change it.
  if (adopted !== undefined && (!(adopted instanceof Uint8Array) ||
      resourceContentSha256(adopted) !== book.snapshot.binding.fileVersion))
    throw new LinkageConflictError('工程排期与候选所用版本不同，请重新核对。')
  if (options?.reuseOriginal) joinSchedule(project, path, key, targets, options.joint)
  const record = locateScheduleRecord(book, key)
  const fields = targets.map(({ id, to, valueColumn }) => {
    const result = scheduleValue(record, valueColumn)
    if (result?.cell) project.bindings.links.push({ id, to,
      from: { path, sheet: key.sheet, keyColumn: key.keyColumn, keyValue: key.keyValue, field: result.cell, valueColumn } })
    return { ...to, badge: options?.joint?.badge, expected: result?.cell ? result.value : undefined, issues: record.issues }
  })
  const { notices } = checkedTablePlan(project, fields)
  project.files[path] ??= book.snapshot.bytes
  return notices
}

/** Known structure operations have already moved the sheet and any coordinate-only consumers.
 * Resolve keyed sources independently on both originals before staging text on this detached draft. */
function relocateSchedule(project: ProjectData, base: ProjectData, path: string, group: ScheduleGroup | undefined,
  before: EmbeddedWorkbookResult, after: EmbeddedWorkbookResult, refs: Map<string, OfficeCellReference>) {
  const previous = new Map(base.bindings.links.map(link => [link.id, link.from]))
  const members = (group?.members ?? []).map(member => ({ ...member, path: memberPath(project, member),
    label: 'pageId' in member ? member.pageId : member.path }))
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
    const member = members.find(item => item.path === to.path && item.field === to.field)
    return [{ ...to, badge: member?.badge, baseline: baseline?.value, expected: linked && expected?.cell ? expected.value : undefined,
      issues: [...prior.issues, ...next.issues] }]
  })
  for (const member of members) {
    if (project.bindings.links.some(({ from, to }) => from.path === path && group && sameScheduleKey(from, group) &&
        from.valueColumn === member.column &&
        to.path === member.path && to.field === member.field)) continue
    targets.push({ path: member.path ?? member.label, field: member.field,
      issues: [{ code: 'missing-binding', column: member.column, message: '联合交付成员联动缺失或已解绑，保留当前稿。' }] })
  }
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
    const target = textTarget(path, key, source, undefined, project.files)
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
  const group = groupFor(scheduleGroups(project.bindings), path)
  const refs = trackWorkbookReferences(project.bindings, path, bytes, snapshot.bytes, moves)
  const keyed = group || project.bindings.links.some(link => link.from.path === path && link.from.keyColumn)
  const before = keyed ? await adapters.workbook(request) : undefined
  if (edits.length) {
    if (group) {
      const next = shiftEmbeddedWorkbookRef({ sheet: group.sheet, range: '' }, moves)
      if (!next) throw new LinkageConflictError('操作会删除在用的排期工作表 ' + group.sheet)
      group.sheet = next.sheet
    }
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
  const plan = before && relocateSchedule(project, base, path, group, before, result, refs)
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
