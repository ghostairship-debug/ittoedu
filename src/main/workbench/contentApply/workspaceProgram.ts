import { randomUUID } from 'node:crypto'
import { equalComponentValue } from '../../../shared/componentValue'
import type { ComponentEdit, ComponentInstance, JsonObject, JsonValue } from '../../../shared/contracts/component-platform'
import { readHtmlAuthoringRecords, type HtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { decodeHtmlSource } from '../../../shared/html/sourceEncoding'
import { extractHtmlResources, type ImportDiagnostic } from '../htmlImport/extractHtmlResources'
import { dataBindings, includeLocalCssSources, mergeHtmlAuthoringRecords, prepareHtmlAuthoring,
  reconcileSourceAuthoring, resourceEdits } from './applyService'

function changedFields<T extends object>(current: T, inherited: T) {
  const result = { ...current }
  for (const key of Object.keys(current) as (keyof T)[]) {
    if (equalComponentValue(current[key], inherited[key])) delete result[key]
  }
  return result
}

/** The GLX records include values imported from the previous HTML. Carry only
 * later canvas edits forward, including individual style and geometry fields. */
function canvasRecords(current: HtmlAuthoringRecords, priorEntry?: Uint8Array) {
  const prior: HtmlAuthoringRecords = priorEntry && Object.keys(current).length
    ? readHtmlAuthoringRecords(decodeHtmlSource(priorEntry).text) : {}
  const local = { ...current }
  for (const [key, old] of Object.entries(prior)) {
    const record = current[key]
    if (!record || record.kind !== old.kind || !equalComponentValue(old.scope ?? {}, record.scope ?? {})) continue
    // Import resolves the image URL into a content token. Its DOM address is unchanged.
    const binding = old.kind === 'image' ? { ...old.binding, baseline: record.binding.baseline } : old.binding
    if (!equalComponentValue(binding, record.binding)) continue
    const inherited = old.overrides
    if (inherited.src?.startsWith('data:') && record.overrides.src?.startsWith('cw-resource:')) {
      const image = extractHtmlResources({ html: `<img src="${inherited.src.replaceAll('"', '&quot;')}">` }).resources[0]
      if (image) inherited.src = 'cw-resource:' + image.key
    }
    const overrides = changedFields(record.overrides, inherited)
    if (overrides.style && inherited.style) overrides.style = changedFields(overrides.style, inherited.style)
    if (overrides.geometry && inherited.geometry) overrides.geometry = changedFields(overrides.geometry, inherited.geometry)
    if (Object.keys(overrides).length) local[key] = { ...record, overrides }
    else delete local[key]
  }
  return { local, prior }
}

/** The caller supplies one captured revision. Never fill missing modules from a previous build. */
export async function prepareWorkspaceProgram({ html, siblingFiles, instance, assetVersions, priorEntry, overwrite }: {
  html: string
  siblingFiles: ReadonlyMap<string, Uint8Array>
  instance: ComponentInstance
  assetVersions: Record<string, string>
  priorEntry?: Uint8Array
  overwrite?: boolean
}): Promise<{ edits: ComponentEdit[]; notices: string[]; diagnostics: ImportDiagnostic[]; data: ComponentInstance['data'] }> {
  if (!instance.data || typeof instance.data !== 'object' || Array.isArray(instance.data)) throw new Error('当前对象没有可编辑的 HTML 数据。')
  const previous = instance.data, data: JsonObject = { ...previous }
  const { prepared, records: incoming } = await prepareHtmlAuthoring(html, siblingFiles, randomUUID, undefined, true)
  // Rebuilding the same portable entry must not reactivate a caption that
  // the project is still waiting for the author to place.
  for (const key of Object.keys(instance.authoring?.unplacedCaptions ?? {})) delete incoming[key]
  includeLocalCssSources(prepared, previous.css)
  const diagnostics = prepared.diagnostics.filter(issue => issue.level !== 'info')
  const notices = [...new Set(diagnostics.map(issue => issue.message))]
  if (instance.authoring?.workbookProgram && siblingFiles.has('workbook.json') &&
      prepared.resources.some(resource => resource.origins.some(origin => origin.kind === 'relative' &&
        origin.context === 'js-string' && (origin.reference === './workbook.json' || origin.reference === 'workbook.json')))) {
    notices.push('网页的 fetch 读取随源码采用的 workbook.json。改工程内的工作簿不会更新这份文件，采用网页也不会改写原表。')
  }
  const priorBindings = dataBindings(previous)
  const byContent = new Map(Object.entries(assetVersions).map(([id, version]) => [version, id]))
  for (const [token, id] of Object.entries(priorBindings)) {
    if (assetVersions[id] && token === 'cw-resource:' + assetVersions[id]) byContent.set(assetVersions[id], id)
  }
  const { edits, bindings } = resourceEdits(prepared, randomUUID, undefined, byContent)
  const identity = (reference: string) => {
    const id = instance.authoring?.resourceBindings?.[reference] ?? priorBindings[reference]
    return id && assetVersions[id] ? 'cw-resource:' + assetVersions[id] : reference
  }
  const conflicts = new Set<string>()
  const { local: canvas, prior } = canvasRecords(instance.authoring?.records ?? {}, priorEntry)
  let local = canvas
  if (typeof previous.html === 'string' && previous.html !== prepared.html && Object.keys(local).length) {
    const reconciled = reconcileSourceAuthoring(previous.html, prepared.html, local, identity, { overwrite, conflicts })
    local = reconciled.records
    if (reconciled.unresolved.length) notices.push(`${reconciled.unresolved.length} 处手改无法在新源码中唯一定位，已保留修改记录。`)
  }
  if (!overwrite) for (const [key, record] of Object.entries(incoming)) {
    const current = local[key]
    if (!current) continue
    const field = current.kind === 'text' ? 'text' : 'src'
    if (current.overrides[field] !== undefined && record.overrides[field] !== undefined &&
      current.overrides[field] !== record.overrides[field] && prior[key]?.overrides[field] !== record.overrides[field]) conflicts.add(key)
  }
  if (conflicts.size) notices.push(`${conflicts.size} 处文字或图片同时有改动，已保留工程内的手改。`)
  const records = overwrite ? mergeHtmlAuthoringRecords(local, incoming) : mergeHtmlAuthoringRecords(incoming, local)
  if (!equalComponentValue(instance.authoring?.records ?? {}, records)) {
    edits.push({ type: 'authoring.set', instanceId: instance.id, path: ['records'], value: records as unknown as JsonValue })
  }

  // Keep locally authored resource tokens, not every image from every earlier revision.
  const retained = [typeof previous.css === 'string' ? previous.css : '', JSON.stringify(records),
    JSON.stringify(instance.authoring?.unplacedCaptions ?? {})]
  for (const [token, id] of Object.entries(priorBindings)) {
    if (!Object.hasOwn(bindings, token) && retained.some(text => text.includes(token))) bindings[token] = id
  }
  const set = (name: string, value: JsonValue) => {
    if (equalComponentValue(previous[name], value)) return
    data[name] = value
    edits.push({ type: 'data.set', instanceId: instance.id, path: [name], value })
  }
  set('html', prepared.html)
  if (prepared.modules || previous.modules) set('modules', prepared.modules ?? {})
  if (Object.keys(bindings).length || previous.resourceBindings) set('resourceBindings', bindings)
  if (prepared.resourceSources.length || previous.resourceSources) set('resourceSources', prepared.resourceSources.map(({ url, usage }) => ({ url, usage })))
  return { edits, notices, diagnostics, data }
}
