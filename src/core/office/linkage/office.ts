import type { LinkageOriginalAsset, LinkagePlanOperation, LinkageProjectSnapshot as Model,
  OfficeView, OfficeViewRange, EmbeddedSourceAddress } from './model'
import { LinkageConflictError, originalReads, replaceOriginal } from './model'
import type { EmbeddedOfficeRequest, EmbeddedOfficeSnapshot } from '../../../shared/workbench/embeddedOffice'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'
import { officeSourceLabel } from '../../../shared/workbench/officeFields'
import { wordSources } from '../../../shared/workbench/wordSources'
import { adoptSource, planSourceLink, requireUsedOriginal, sourceEdits, usedOriginalIds, WorkspaceViewConflict, type SourceLinkInput } from './sourceLink'

export type OfficeRenderer = (snapshot: OfficeDocumentSnapshot, view: OfficeView) => Promise<string>
export type OfficeLinkInput = SourceLinkInput & { officeBase?: Uint8Array }
export type OfficeRunner = (request: EmbeddedOfficeRequest) => Promise<EmbeddedOfficeSnapshot>

export const defaultName = { docx: '文档.docx', pptx: '演示文稿.pptx' }

export function embeddedOfficeSource(model: Model, address: EmbeddedSourceAddress) {
  if (typeof address !== 'string') return embeddedOfficeAsset(model, requireUsedOriginal(model, address.assetId))
  const view = model.placements[address]?.officeView
  if (!view) throw new Error('当前位置的内嵌文档已移除。')
  return embeddedOfficeAsset(model, view.assetId, view.format)
}

/** A copied slide can depend on a Word original with no visible placement. */
export function embeddedOfficeAsset(model: Pick<Model, 'assets' | 'bytes'>, id: string, format?: OfficeView['format']) {
  const asset = model.assets[id], bytes = model.bytes[id]
  if (!asset?.officeVersion || !bytes) throw new Error('工程缺少内嵌文档原件。')
  format ??= /\.docx$/i.test(asset.path) ? 'docx' : 'pptx'
  return { id, bytes, format, version: asset.officeVersion, name: asset.filename ?? defaultName[format] }
}

export function officeView(assetId: string, { inspection }: EmbeddedOfficeSnapshot, range?: OfficeViewRange): OfficeView {
  if (inspection.format === 'pptx' && (!range || range.format === 'pptx')) {
    const slidePart = range?.slidePart ?? inspection.slides[0]?.part
    if (!slidePart || !inspection.slides.some(slide => slide.part === slidePart))
      throw new Error('当前展示的幻灯片不存在，请先选择其他展示页。')
    return { assetId, format: 'pptx', slidePart }
  }
  if (inspection.format === 'docx' && (!range || range.format === 'docx')) {
    const { start, end } = range ?? {}
    if (start !== undefined || end !== undefined) {
      const first = start ?? 1, last = end ?? inspection.paragraphs.length
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > inspection.paragraphs.length)
        throw new Error('请选择 Word 原件中实际存在的连续段落。')
    }
    return { assetId, format: 'docx', ...(start !== undefined && { start }), ...(end !== undefined && { end }) }
  }
  throw new Error('显示范围与 Office 原件格式不符。')
}

export async function planOfficeView(model: Model, instanceId: string, range: OfficeViewRange,
  snapshot: EmbeddedOfficeSnapshot, render: OfficeRenderer): Promise<LinkagePlanOperation[]> {
  const source = embeddedOfficeSource(model, instanceId)
  if (source.version !== snapshot.binding.fileVersion) throw new LinkageConflictError('原件已修改，请重新选择显示范围。')
  const view = officeView(source.id, snapshot, range)
  return [{ kind: 'office', placement: model.placements[instanceId], view, html: await render(snapshot, view),
    reads: originalReads(model, source.id) }]
}

// Editor operations use zero-based positions. Move both ends when a change
// precedes the crop and extend it when its first or last paragraph is split.
export function afterEdits(view: OfficeView, content?: OfficeEditContent, orders?: EmbeddedOfficeSnapshot['paragraphOrders']): OfficeViewRange {
  if (view.format !== 'docx' || content?.format !== 'docx' || !view.start && !view.end) return view
  let { start, end } = view
  for (const [step, edit] of content.edits.entries()) {
    if (edit.type === 'tableStructure' || edit.type === 'moveImage') {
      const order = orders?.[step]
      const inside = (origin: number) => origin >= (start ?? 1) && origin <= (end ?? Infinity)
      const left = order?.findIndex(inside) ?? -1
      let right = (order?.length ?? 0) - 1
      while (order && right > left && !inside(order[right])) right--
      // A disjoint range would include formerly private intervening paragraphs.
      if (!order || left < 0 || order.some((origin, i) => i > left && i < right && origin && !inside(origin)))
        throw new Error('操作会移除或拆散第 ' + (start ?? 1) + ' 至 ' + (end ?? '末') +
          ' 段的展示内容，原件已保留。请完成编辑，在相应视图的「属性 → 显示范围」中改选其他段落或全文，再重试。')
      if (start !== undefined || left > 0) start = left + 1
      if (end !== undefined || right < order.length - 1) end = right + 1
      continue
    }
    let first: number, removed: number, inserted: number
    if (edit.type === 'insertParagraph' || edit.type === 'insertTable' || edit.type === 'insertImage') {
      first = edit.after + 2; removed = 0; inserted = edit.type === 'insertTable' ? edit.rows * edit.columns : 1
    } else if (edit.type === 'deleteParagraph') {
      first = edit.index + 1; removed = 1; inserted = 0
    } else if (edit.type === 'replaceRange') {
      first = edit.start.paragraph + 1; removed = edit.end.paragraph - edit.start.paragraph + 1; inserted = edit.paragraphs.length
    } else if (edit.type === 'insertBreak') {
      first = edit.index + 1; removed = 1; inserted = 2
    } else continue
    const next = first + removed, delta = inserted - removed
    if (start !== undefined && start >= first) start = start >= next ? start + delta : first
    if (end !== undefined && end >= first) end = end >= next ? end + delta : first + inserted - 1
    if ((end ?? Infinity) < (start ?? 1)) throw new Error('操作会移除整个展示范围，请先调整该文档视图。')
  }
  return { format: 'docx', start, end }
}

type Inspection = EmbeddedOfficeSnapshot['inspection']
type WordParagraph = Extract<Inspection, {format: 'docx'}>['paragraphs'][number]
type Slide = Extract<Inspection, {format: 'pptx'}>['slides'][number]
const excerpt = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, 36) || '无文字'
const slideLabel = (slide: Slide) => '第 ' + (slide.index + 1) + ' 页「' + excerpt(slide.shapes.map(s => s.text).join(' ')) + '」'

/** A saved crop is one-based. Only an actual paragraph identity can move its
 * endpoints across a structural edit made in another application. */
function paragraphAt(before: WordParagraph[], after: WordParagraph[], position: number) {
  const id = before[position - 1]?.paraId
  if (!id || before.filter(p => p.paraId === id).length !== 1) return
  const hits = after.filter(p => p.paraId === id)
  if (hits.length === 1) return hits[0].index + 1
}

function externalRange(view: OfficeView, before: Inspection, after: Inspection, sameFile: boolean, review: Set<string>): OfficeViewRange {
  if (view.format === 'docx' && before.format === 'docx' && after.format === 'docx') {
    const a = before.paragraphs, b = after.paragraphs
    const { start, end } = view
    if (!start && !end) return view
    const first = start === undefined ? 1 : paragraphAt(a, b, start)
    const last = end === undefined ? b.length : paragraphAt(a, b, end)
    if (first && last && first <= last && sameFile)
      return { format: 'docx', ...(start && { start: first }), ...(end && { end: last }) }
    // A formatting-only save can legitimately omit Word's optional w14:paraId.
    if (a.length === b.length && a.every((p, i) => p.text === b[i].text)) return view
    const preview = (rows: WordParagraph[]) => excerpt(rows.slice((start ?? 1) - 1, end).map(p => p.text).join(' '))
    review.add('第 ' + (start ?? 1) + ' 至 ' + (end ?? '末') + ' 段「' + preview(a) + '」→「' + preview(b) + '」')
  }
  if (view.format === 'pptx' && before.format === 'pptx' && after.format === 'pptx') {
    const previous = before.slides.find(slide => slide.part === view.slidePart)
    // PowerPoint can renumber every slide part on save. Match the page in
    // this presentation before looking at whoever now owns the old path.
    if (sameFile && previous?.slideId && before.slides.filter(s => s.slideId === previous.slideId).length === 1) {
      const matches = after.slides.filter(s => s.slideId === previous.slideId)
      if (matches.length === 1) return { format: 'pptx', slidePart: matches[0].part }
    }
    const next = after.slides.find(slide => slide.part === view.slidePart)
    if (!previous || !next) throw new Error('来源缺少原来展示的幻灯片，请先调整展示页。')
    if (!sameFile && previous.partVersion === next.partVersion) return view
    review.add(slideLabel(previous) + ' → ' + slideLabel(next))
  }
  return view
}

export async function planOfficeLink(model: Model, address: EmbeddedSourceAddress, input: OfficeLinkInput, run: OfficeRunner,
  render: OfficeRenderer, notice?: (message: string) => void,
  retainBase?: (link: NonNullable<LinkageOriginalAsset['workspaceLink']>) => void): Promise<LinkagePlanOperation[]> {
  const { id, bytes, format, name, version } = embeddedOfficeSource(model, address)
  const asset = model.assets[id]
  const change = planSourceLink(asset, bytes, input)
  if ('edits' in change) return sourceEdits(model, change.edits)
  if (!change.link.path.toLowerCase().endsWith('.' + format)) throw new Error('请选择同格式的 ' + format.toUpperCase() + ' 原件。')
  let snapshot = await run({ id, format, name, bytes: change.bytes, expectedVersion: change.version })
  if (snapshot.inspection.format !== format) throw new Error('来源格式与内嵌原件不一致。')
  // The workspace follows the incoming revision even when local changes make
  // the rendered and saved copy different. Never merge an explicit replacement.
  const incoming = snapshot.binding.fileVersion, baseline = asset.workspaceLink?.version
  const incomingFields = snapshot.fieldInfo?.fields
  let merged = false
  if (input.action === 'refresh' && !change.overwrite && baseline && baseline !== version) {
    if (incoming === baseline) return []
    if (incoming !== version && input.officeBase) {
      snapshot = await run({ id, format, name, bytes, expectedVersion: version,
        mergeOffice: { base: input.officeBase, version: baseline, incoming: snapshot.bytes } })
      merged = true
    }
  }
  const adopted = adoptSource(asset, bytes, merged ? { ...change, overwrite: true } : change, incoming)
  if ('edits' in adopted) return sourceEdits(model, adopted.edits)
  const views = Object.values(model.placements).flatMap(item => {
    const view = item.officeView
    return view?.assetId === id ? [view] : []
  })
  const check = views.some(v => v.format === 'pptx' || v.start || v.end)
  const returned = format === 'docx' && asset.officeCells && snapshot.fieldInfo?.fields.some(f => f.source)
  const before = check || returned ? await run({ id, format, name, bytes, expectedVersion: version }) : undefined
  // Bundles externalize GLX markers as live Excel links. The workbook can
  // change elsewhere while the same marked readings are being edited in Word.
  // Keep the workspace baseline above on the untouched external document.
  const restored = new Set<string>()
  if (returned && asset.officeCells) {
    const previous = new Map(before?.fieldInfo?.fields.map(field => [field.id, field]))
    const groups = new Map<string, Record<string, string>>()
    for (const field of snapshot.fieldInfo?.fields ?? []) {
      const { source, id: key } = field
      if (!source || !Object.hasOwn(asset.officeCells, key)) continue
      const ref = asset.officeCells[key], book = model.assets[ref.assetId], old = previous.get(key)
      if (!old || old.source || old.conflict || old.duplicateId || old.value !== field.value ||
        'target' in ref || !('cell' in source) || source.mode !== 'live' || source.embedded ||
        source.sheet !== ref.sheet || source.cell !== ref.cell || !book?.workbookVersion ||
        source.path !== book.filename?.split(/[\\/]/).pop() ||
        field.conflict || field.duplicateId) {
        notice?.('「' + name + '」中的「' + field.value + '」未恢复工程内关联，请核对来源和文字。')
        continue
      }
      restored.add(ref.assetId)
      const values = groups.get(source.path) ?? Object.create(null)
      values[key] = field.value
      groups.set(source.path, values)
    }
    for (const values of groups.values()) {
      snapshot = await run({ id, format, name, bytes: snapshot.bytes, expectedVersion: snapshot.binding.fileVersion,
        fieldEdit: { type: 'convertMany', values } })
    }
  }
  const sameFile = asset.workspaceLink?.path === adopted.link.path
  // An external save can keep every caption but strip its source markers.
  // The linked revision remains the file we received, not the repaired copy.
  if (input.action === 'refresh' && sameFile && !change.overwrite && format === 'pptx' && before?.fieldInfo) {
    const retained = new Set(snapshot.fieldInfo?.fields.map(field => field.id))
    const lost = before.fieldInfo.fields.filter(field => field.source && !retained.has(field.id))
    if (lost.length) {
      snapshot = await run({ id, format, name, bytes: snapshot.bytes, expectedVersion: snapshot.binding.fileVersion,
        fieldEdit: { type: 'recover', baseline: bytes } })
      for (const field of lost) {
        if (snapshot.fieldInfo?.fields.some(current => current.id === field.id && current.source && !current.duplicateId)) continue
        const location = before.fieldInfo.paragraphs.find(p => p.id === field.paragraphId)?.label
        const source = field.source!
        notice?.(`「${name}」原${location ?? '文字'}「${field.value}」未恢复与 ${source.path} · ${officeSourceLabel(source)} 的关联，已保留回件文字。`)
      }
    }
  }
  const review = new Set<string>(), ranges = new Map<OfficeView, OfficeView>()
  for (const view of views) {
    const range = before ? externalRange(view, before.inspection, snapshot.inspection, sameFile, review) : view
    ranges.set(view, officeView(id, snapshot, range))
  }
  if (review.size) {
    // A range can change independently of the embedded document's bytes.
    const token = JSON.stringify([id, version, adopted.link, views])
    if (change.confirmView !== token)
      throw new WorkspaceViewConflict('来源变化后无法确认原展示位置，请核对后再采用。' + [...review].join('。'), token)
  }
  // The next merge needs the actual external revision, including after a
  // second return where the merge itself preserved the recovered markers.
  if (retainBase && format === 'pptx' && incoming !== snapshot.binding.fileVersion) {
    const delivered = new Set(incomingFields?.map(field => field.id))
    if (snapshot.fieldInfo?.fields.some(field => field.source && !delivered.has(field.id))) retainBase(adopted.link)
  }
  return planDirectRevision(model, { ...asset, workspaceLink: adopted.link }, snapshot, render, view => ranges.get(view)!, run, notice,
    originalReads(model, ...restored))
}

// An independent return belongs to the selected original. Reconcile its
// delivered bytes without adopting a workspace path or a new link version.
export async function planPresentationCopy(model: Model, id: string, base: Uint8Array, incoming: Uint8Array,
  run: OfficeRunner, render: OfficeRenderer) {
  const { format, name, version, bytes } = embeddedOfficeSource(model, { assetId: id })
  if (format !== 'pptx') throw new Error('请选择原来的演示文稿。')
  const asset = model.assets[id]
  const sent = await run({ id, format, name, bytes: base })
  const before = sent.binding.fileVersion === version ? sent : await run({ id, format, name, bytes, expectedVersion: version })
  const merged = await run({ id, format, name, bytes, expectedVersion: version,
    mergeOffice: { base, version: sent.binding.fileVersion, incoming } })
  if (merged.binding.fileVersion === version) return []
  const result = merged.inspection
  if (result.format !== 'pptx' || before.inspection.format !== 'pptx') throw new Error('需要 PPT 演示文稿。')
  // The three-way merge protects edited objects. Check the GLX references
  // that the external editor cannot see, including every placed slide below.
  for (const key of Object.keys(asset.officeCells ?? {})) {
    if (!merged.fieldInfo?.fields.some(field => field.id === key && !field.source && !field.duplicateId))
      throw new Error('回件无法保留原有数据关联，已保留工程稿。')
  }
  const review = new Set<string>()
  return planOfficeRevision(model, asset, merged, render, view => {
    const range = externalRange(view, before.inspection, result, true, review)
    if (review.size) throw new Error('无法确认原展示页，已保留工程稿。')
    return officeView(id, merged, range)
  })
}

export async function planEmbeddedOfficeEdit(model: Model, address: EmbeddedSourceAddress, snapshot: EmbeddedOfficeSnapshot,
  render: OfficeRenderer, expectedVersion: string, content?: OfficeEditContent,
  officeCells?: LinkageOriginalAsset['officeCells'], run?: OfficeRunner, notice?: (message: string) => void,
  reads?: LinkagePlanOperation['reads']): Promise<LinkagePlanOperation[]> {
  const source = embeddedOfficeSource(model, address)
  if (source.version !== expectedVersion || source.format !== snapshot.inspection.format)
    throw new LinkageConflictError('内嵌原件已改变，请重新读取后再修改。')
  const asset = model.assets[source.id]
  return planDirectRevision(model, officeCells ? { ...asset, officeCells } : asset, snapshot, render,
    view => officeView(source.id, snapshot, afterEdits(view, content, snapshot.paragraphOrders)), run, notice, reads)
}

async function planDirectRevision(model: Model, source: LinkageOriginalAsset, snapshot: EmbeddedOfficeSnapshot,
  render: OfficeRenderer, range: (prior: OfficeView) => OfficeView, run?: OfficeRunner, notice?: (message: string) => void,
  reads?: LinkagePlanOperation['reads']) {
  const edits = await planOfficeRevision(model, source, snapshot, render, range, reads)
  if (snapshot.inspection.format !== 'docx' || snapshot.binding.fileVersion === source.officeVersion) return edits
  const dependents = await planOfficeReadings(model, new Map(), run, render, { id: source.id, snapshot })
  for (const message of dependents.notices) {
    if (notice) notice(message)
    else (snapshot.diagnostics ??= []).push({ code: 'office-field-local', message })
  }
  return edits.concat(dependents.edits)
}

// Removing a paragraph or slide also removes the field it owned. Derive the
// surviving ids from the committed OOXML, independent of the active placement.
function withFields(asset: LinkageOriginalAsset, snapshot: EmbeddedOfficeSnapshot, cells = asset.officeCells): LinkageOriginalAsset {
  if (!cells) return asset
  const { officeCells: _old, ...rest } = asset
  const current = snapshot.fieldInfo?.fields
  const remaining = current ? Object.fromEntries(current.flatMap(field =>
    !field.source && Object.hasOwn(cells, field.id) ? [[field.id, cells[field.id]]] : [])) : cells
  return Object.keys(remaining).length ? { ...rest, officeCells: remaining } : rest
}

/** Redraw every placement from the adopted revision before the caller submits
 * one history entry. Local edits and external refresh use the same command. */
async function planOfficeRevision(model: Model, source: LinkageOriginalAsset, snapshot: EmbeddedOfficeSnapshot,
  render: OfficeRenderer, range: (prior: OfficeView) => OfficeView, reads?: LinkagePlanOperation['reads']): Promise<LinkagePlanOperation[]> {
  if (source.officeVersion === snapshot.binding.fileVersion) {
    // Changing a reference can leave the displayed text and file bytes intact.
    if (source.workspaceLink?.version === model.assets[source.id].workspaceLink?.version &&
      JSON.stringify(source.officeCells ?? {}) === JSON.stringify(model.assets[source.id].officeCells ?? {})) return []
    return [replaceOriginal(model, withFields(source, snapshot), model.bytes[source.id], reads)]
  }
  const asset = withFields({ ...source, officeVersion: snapshot.binding.fileVersion, byteLength: snapshot.bytes.byteLength }, snapshot)
  const edits = [replaceOriginal(model, asset, snapshot.bytes, reads)]
  const viewReads = originalReads(model, source.id)
  const renders = new Map<string, string>()
  for (const item of Object.values(model.placements)) {
    const prior = item.officeView
    if (prior?.assetId !== source.id) continue
    const view = range(prior)
    const key = JSON.stringify(view)
    if (!renders.has(key)) renders.set(key, await render(snapshot, view))
    edits.push({ kind: 'office', placement: item, view, html: renders.get(key)!, reads: viewReads })
  }
  return edits
}

type OfficeReading = { cells: NonNullable<LinkageOriginalAsset['officeCells']>; values: Record<string, string> }
export type OfficeReadings = Map<string, OfficeReading>

/** Resolve Word first, then combine direct workbook readings and whole Word
 * paragraphs in a single refresh of each presentation, regardless of view order. */
export async function planOfficeReadings(model: Model, readings: OfficeReadings,
  run?: OfficeRunner, render?: OfficeRenderer, changedWord?: { id: string; snapshot: EmbeddedOfficeSnapshot },
  readers?: LinkageOriginalAsset[]) {
  const edits: LinkagePlanOperation[] = [], notices: string[] = []
  if (!readings.size && !changedWord) return { edits, notices }
  const words = new Map<string, ReturnType<typeof wordSources>['value']>()
  function remember(id: string, { inspection, fieldInfo }: EmbeddedOfficeSnapshot) {
    if (inspection.format !== 'docx') return
    // Do not index an entire Word document on ordinary unlinked edits.
    let index: ReturnType<typeof wordSources> | undefined
    words.set(id, target => (index ??= wordSources(inspection, fieldInfo?.fields)).value(target))
  }
  if (changedWord) remember(changedWord.id, changedWord.snapshot)
  async function refresh(id: string, { cells, values }: OfficeReading) {
    if (!run || !render) throw new Error('请在果铃编辑器中更新关联文稿。')
    const { version, ...source } = embeddedOfficeAsset(model, id)
    const snapshot = await run({ ...source, expectedVersion: version, fieldEdit: { type: 'refresh', values } })
    const conflicts = snapshot.fieldInfo?.fields.filter(field => field.conflict && Object.hasOwn(values, field.id))
    if (conflicts?.length) notices.push(source.name + ' 有 ' + conflicts.length + ' 处已手改，保留了原文。')
    if (snapshot.binding.fileVersion !== version) remember(id, snapshot)
    const sources = new Set(Object.keys(values).flatMap(key => cells[key] ? [cells[key].assetId] : []))
    edits.push(...await planOfficeRevision(model, { ...model.assets[id], officeCells: cells }, snapshot, render,
      view => officeView(id, snapshot, view), originalReads(model, ...sources)))
  }
  for (const [id, input] of readings) {
    if (/\.docx$/i.test(model.assets[id].path)) await refresh(id, input)
  }
  // Explicit readers come from an already resolved dependency graph. GLX v2
  // originals can consume another original without a legacy view placement.
  const used = changedWord && !readers && usedOriginalIds(model)
  for (const asset of readers ?? Object.values(model.assets)) {
    if (used && !used.has(asset.id)) continue
    if (!asset.officeVersion || !asset.officeCells || !/\.pptx$/i.test(asset.path)) continue
    const input = readings.get(asset.id)
    const cells = input?.cells ?? asset.officeCells
    const values: Record<string, string> = Object.assign(Object.create(null), input?.values)
    for (const [fieldId, reference] of Object.entries(cells)) {
      if (!('target' in reference)) continue
      const read = words.get(reference.assetId)
      if (!read) continue
      try { values[fieldId] = read(reference.target) }
      catch (error) {
        notices.push((asset.filename ?? asset.path) + ' 引用的 Word 文字未更新，已保留原文。' +
          (error instanceof Error ? error.message : String(error)))
      }
    }
    if (Object.keys(values).length) await refresh(asset.id, { cells, values })
  }
  return { edits, notices }
}
