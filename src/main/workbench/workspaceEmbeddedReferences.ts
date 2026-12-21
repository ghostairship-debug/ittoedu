import { strFromU8, unzipSync } from 'fflate'
import { imageSourceAssetId } from '../../core/course/embeddedImage'
import { usedOriginalIds } from '../../core/course/embeddedSourceLink'
import type { ProjectData } from '../../core/v2/guolingProject'
import { componentDefinitionBuiltinKey, programWorkbooks, type ComponentAsset, type ComponentInstance,
  type CourseProjectV10, type EmbeddedWorkbookOrigin, type OfficeInternalReference, type WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import { courseProjectV10Schema } from '../../shared/contracts/component-platform/schema'
import { resourceContentSha256 } from '../../shared/resourceContent'
import { readDesignArchive } from '../../shared/workbench/designArchive'
import type { DocumentModel, DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedOfficeField } from '../../shared/workbench/embeddedOffice'
import { describeWorkbookCells, workbookAddress } from '../../shared/workbench/workbookRuntime'
import { workbookAreas, workspaceSourceType, type WorkspaceEmbeddedSource, type WorkspaceOfficeSource,
  type WorkspaceSourceFormat } from '../../shared/workbench/workspaceLinks'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import { wordSources } from '../../shared/workbench/wordSources'
import { inspectDocx } from './office/docxContent'
import { OfficePackage } from './office/officePackage'
import { slideParts } from './office/pptxContent'
import { projectEmbeddedFields } from './office/workspaceFields'

type Source = WorkspaceEmbeddedSource
type ReadOriginals = (wanted: readonly ComponentAsset[]) => DocumentResources['assets']
type Field = { label: string; paragraph?: number; slidePart?: string }
type Labels = { slides: string[]; fields: Map<string, Field>; word?: Map<string, string> }

/** Both the relationship view and the Git comparison use the saved Word
 * revision's own target identities. Never send the paragraphs to the UI. */
export function savedWordLabels(pkg: OfficePackage, fields: readonly EmbeddedOfficeField[]) {
  return new Map(wordSources(inspectDocx(pkg), fields).items.map(item => [wordTargetKey(item.target), item.label]))
}

export function internalSourceLabel(ref: OfficeInternalReference, labels?: Map<string, string>) {
  if ('sheet' in ref) return ref.sheet + '!' + ref.cell
  if (ref.target.kind === 'title') return '文档主标题'
  return labels?.get(wordTargetKey(ref.target)) ??
    (ref.target.kind === 'field' ? '关联字段所在段（位置待核对）' : '段落位置待核对')
}

function formatOf(asset: ComponentAsset): WorkspaceSourceFormat | undefined {
  if (asset.workbookVersion) return 'xlsx'
  if (asset.designVersion) return 'design.json'
  if (asset.officeVersion) return /\.pptx$/i.test(asset.path) || asset.mimeType?.includes('presentationml') ? 'pptx' : 'docx'
}

function originalName(asset: ComponentAsset) {
  return asset.filename || asset.path.split('/').at(-1)!
}

function source(id: string, name: string, format: WorkspaceSourceFormat, link?: WorkspaceSourceLink): Source {
  return { id, name, format, views: [], readers: [],
    ...(link && { origin: { path: link.path, mode: link.mode, ...(link.commit && { commit: link.commit }),
      ...(link.embedded && { embedded: link.embedded }) } }) }
}

/** Only visible slide numbers and field locations require original content.
 * The project already has the name and source of every other asset. */
function readLabels(project: CourseProjectV10, read: ReadOriginals) {
  const targets = new Set<string>(), slides = new Set<string>()
  for (const { authoring } of Object.values(project.instances)) {
    if (authoring?.officeView?.format === 'pptx') slides.add(authoring.officeView.assetId)
  }
  for (const asset of Object.values(project.assets)) {
    for (const ref of Object.values(asset.officeCells ?? {}))
      if ('target' in ref && ref.target.kind !== 'title') targets.add(ref.assetId)
  }
  const wanted = Object.values(project.assets).filter(asset =>
    targets.has(asset.id) || slides.has(asset.id) || asset.officeCells && Object.keys(asset.officeCells).length)
  const result = new Map<string, Labels>()
  if (!wanted.length) return result
  const originals = read(wanted)
  for (const asset of wanted) {
    const original = originals[asset.id]
    if (!original) continue
    const labels: Labels = { slides: [], fields: new Map() }
    result.set(asset.id, labels)
    try {
      if (asset.designVersion) {
        const { board } = readDesignArchive(strFromU8(original))
        for (const layer of board.layers) if (asset.officeCells?.[layer.id]) {
          labels.fields.set(layer.id, { label: '图层「' + layer.name + '」' + (layer.hidden ? '（已隐藏）' : '') })
        }
        continue
      }
      const word = targets.has(asset.id)
      const pkg = new OfficePackage(original, { inspectOnly: part =>
        part === '_rels/.rels' || part === 'ppt/presentation.xml' || part === 'ppt/_rels/presentation.xml.rels' ||
        word && ['word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels'].includes(part) ||
        !!asset.officeCells && (part === 'word/document.xml' || /^ppt\/slides\/[^/]+\.xml$/i.test(part)) })
      if (formatOf(asset) === 'pptx') labels.slides = slideParts(pkg)
      if (!asset.officeCells && !word) continue
      const { fields, paragraphs } = projectEmbeddedFields(pkg)
      const positions = new Map(paragraphs.map(value => [value.id, value]))
      for (const field of fields) {
        const position = positions.get(field.paragraphId)
        if (!position || field.source) continue
        labels.fields.set(field.id, { label: position.label + (field.conflict ? '（已手改）' : ''),
          paragraph: position.paragraph + 1, slidePart: position.slide === undefined ? undefined : labels.slides[position.slide] })
      }
      if (word) labels.word = savedWordLabels(pkg, fields)
    } catch {
      // Keep the manifest's references even when one original cannot be inspected.
      // Missing field labels and slide positions are reported at their point of use.
    }
  }
  return result
}

function placements(project: CourseProjectV10) {
  const locations = new Map<string, string>()
  const visit = (id: string, location: string) => {
    const instance = project.instances[id]
    if (!instance || locations.has(id)) return
    locations.set(id, location)
    const nested = instance.name && !project.rootIds.includes(id) ? location + ' / ' + instance.name : location
    for (const child of instance.childIds ?? []) visit(child, nested)
  }
  project.rootIds.forEach((id, index) => {
    const title = project.instances[id]?.name
    const page = '第 ' + (index + 1) + ' 页'
    visit(id, title && title !== page ? page + ' · ' + title : page)
  })
  for (const id of [...project.global.underlay, ...project.global.overlay]) visit(id, '全局图层')
  return locations
}

function viewDetail(instance: ComponentInstance, labels?: Labels) {
  const { workbook, officeView } = instance.authoring!
  if (workbook) return workbook.sheet + '!' + workbook.range
  if (!officeView) return '分层画板'
  if (officeView.format === 'pptx') {
    const index = labels?.slides.indexOf(officeView.slidePart) ?? -1
    return index < 0 ? '幻灯片位置待核对' : '幻灯片第 ' + (index + 1) + ' 页'
  }
  const { start = 1, end } = officeView
  return !end && start === 1 ? '全文' : start === end ? '第 ' + start + ' 段' : '第 ' + start + ' 至 ' + (end ?? '末') + ' 段'
}

function fieldLocation(project: CourseProjectV10, item: Source, field?: Field) {
  if (!field) return item.format === 'design.json' ? '图层位置待核对' : '字段位置待核对'
  const visible = item.views.filter(({ instanceId }) => {
    const view = project.instances[instanceId].authoring?.officeView
    if (!view) return true
    if (view.format === 'pptx') return view.slidePart === field.slidePart
    return field.paragraph! >= (view.start ?? 1) && field.paragraph! <= (view.end ?? Infinity)
  })
  if (visible.length === item.views.length) return field.label
  const pages = [...new Set(visible.map(view => view.location))]
  return field.label + '（' + (pages.join('、') || '仅原件中') + '）'
}

/** Supplied by the authorized host, never deserialized from a caller's IPC
 * request. A session or a parsed .guoling/ snapshot can be used before save. */
export interface AuthorizedProjectRead { snapshot(): ProjectData }
type ProjectRead = Uint8Array | AuthorizedProjectRead

function projectSources({ deck, canvas, bindings }: ProjectData): Source[] {
  const originals = new Map<string, Source>()
  const pageTitles = new Map(deck.pages.map((page, index) => [page.id, '第 ' + (index + 1) + ' 页 · ' + page.title]))
  function original(path: string) {
    const format = workspaceSourceType(path)
    if (!format) return
    if (!originals.has(path)) originals.set(path, source(path, path.split('/').at(-1)!, format))
    return originals.get(path)
  }
  for (const page of deck.pages) original(page.path)?.views.push({
    instanceId: page.id, location: pageTitles.get(page.id)!, detail: '页面',
  })
  for (const block of canvas.blocks) original(block.path)?.views.push({
    instanceId: block.id, location: pageTitles.get(block.pageId)!, detail: block.shared ? '共享原件' : '独立副本',
  })
  for (const { from, to } of bindings.links) {
    const target = original(to.path)
    const locations = new Set(target?.views.map(view => view.location))
    original(from.path)?.readers.push({
      id: to.path, name: target?.name ?? to.path, format: target?.format ?? 'html',
      location: [...locations].join('、') || '仅原件，暂无展示',
      fields: [(from.sheet ? from.sheet + '!' : '') + from.field + ' → ' + to.field],
      ...(from.sheet && { areas: { sheet: from.sheet, ranges: [from.field] } }),
    })
  }
  for (const { path } of [...bindings.trials ?? [], ...bindings.publicCells ?? []]) original(path)
  return [...originals.values()]
}

export function workspaceEmbeddedSources(bytes: ProjectRead): Source[] {
  return workspaceEmbeddedInventory(bytes).internal
}

function savedProject(bytes: Uint8Array, includeIndex = true) {
  const files = unzipSync(bytes, { filter: file => file.name === 'project.json' || includeIndex && file.name === 'resource-index.json' })
  if (!files['project.json']) throw new Error('缺少工程说明。')
  const raw = JSON.parse(strFromU8(files['project.json']))
  if (raw?.schemaVersion === 10) return
  const project = courseProjectV10Schema.parse(raw)
  const read: ReadOriginals = wanted => {
    const index = files['resource-index.json']
    const paths = index && resourcePaths(index, project)
    const entries = wanted.map(asset => {
      if (!paths) return { id: asset.id, path: asset.path }
      const digest = paths[asset.path]
      if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('工程资源索引缺少原件 ' + originalName(asset))
      if (asset.workbookVersion && asset.workbookVersion !== digest) throw new Error('工作簿原件与工程资源索引不符，请重新保存来源工程。')
      return { id: asset.id, path: 'resources/sha256/' + digest }
    })
    const selected = new Set(entries.map(entry => entry.path))
    const originals = unzipSync(bytes, { filter: file => selected.has(file.name) })
    return Object.fromEntries(entries.map(({ id, path }) => [id, originals[path]]))
  }
  return { project, read }
}

function resourcePaths(index: Uint8Array, project: CourseProjectV10): Record<string, string> | undefined {
  // In a path-based archive this filename can itself be a resource.
  const namedAsset = Object.values(project.assets).some(asset => asset.path === 'resource-index.json')
  let data
  try { data = JSON.parse(strFromU8(index)) } catch (error) { if (namedAsset) return; throw error }
  if (data?.format !== 'guoling-resource-index' && namedAsset) return
  if (data?.format !== 'guoling-resource-index' || data.version !== 1 || !data.paths ||
    typeof data.paths !== 'object' || Array.isArray(data.paths)) throw new Error('工程资源索引无效。')
  return data.paths
}

/** The picker needs only the manifest. Include a workbook read indirectly
 * through Word, PowerPoint or a design even without a table on the canvas. */
export function workspaceEmbeddedWorkbooks(bytes: ProjectRead): EmbeddedWorkbookOrigin[] {
  return projectWorkbookChoices(bytes).map(item => item.embedded)
}

function projectChoices(project: ProjectData) {
  return projectSources(project).filter(item => item.format === 'xlsx').map(item => ({
    embedded: { projectId: project.manifest.projectId, assetId: item.id, name: item.name },
    hint: item.views[0]?.location ?? item.readers[0]?.name,
  }))
}

export function projectWorkbookChoices(bytes: ProjectRead) {
  if ('snapshot' in bytes) return projectChoices(bytes.snapshot())
  const project = savedProject(bytes, false)?.project
  if (!project) return []
  const active = usedOriginalIds(project)
  const hints = new Map<string, string>(), readers = new Map<string, string>()
  for (const [id, location] of placements(project)) {
    const item = project.instances[id], view = item.authoring?.workbook
    for (const book of programWorkbooks(item.authoring)) {
      if (!readers.has(book.assetId)) readers.set(book.assetId, (item.name || location) + ' · ' + book.sheet)
    }
    if (!view || hints.has(view.assetId)) continue
    const title = item.name && item.name !== project.assets[view.assetId]?.filename ? item.name : location
    hints.set(view.assetId, title + ' · ' + viewDetail(item))
  }
  return Object.values(project.assets).flatMap(asset => asset.workbookVersion && active.has(asset.id)
    ? [{ embedded: { projectId: project.id, assetId: asset.id, name: originalName(asset) }, hint: hints.get(asset.id) ?? readers.get(asset.id) }] : [])
}

/** A workspace file and a Git revision use the same exact saved workbook.
 * Names are labels only. Never substitute a similarly named original. */
export function readGlxWorkbook(bytes: ProjectRead, embedded: EmbeddedWorkbookOrigin):
  Pick<WorkspaceOfficeSource, 'name' | 'version' | 'bytes' | 'workbookMoves'> {
  if ('snapshot' in bytes) {
    const project = bytes.snapshot()
    const book = projectChoices(project).find(({ embedded: item }) =>
      item.projectId === embedded.projectId && item.assetId === embedded.assetId)
    const original = book && project.files[book.embedded.assetId]
    if (!book || !(original instanceof Uint8Array)) throw new Error('来源工程或工作簿已变化，请重新选择工作簿。')
    const moves = project.bindings.workbookMoves?.find(item => item.path === embedded.assetId)
    return { bytes: new Uint8Array(original), name: book.embedded.name, version: resourceContentSha256(original),
      ...(moves && { workbookMoves: structuredClone(moves.edits) }) }
  }
  const saved = savedProject(bytes)
  if (!saved || saved.project.id !== embedded.projectId) throw new Error('来源工程已变化，请重新选择工程中的工作簿。')
  const asset = saved.project.assets[embedded.assetId]
  if (!asset?.workbookVersion || !usedOriginalIds(saved.project).has(asset.id))
    throw new Error('来源工程已移除该工作簿或不再使用它，请重新选择工作簿。')
  const original = saved.read([asset])[asset.id]
  if (!original) throw new Error('来源工程缺少工作簿原件，请重新保存来源工程。')
  const version = resourceContentSha256(original)
  if (version !== asset.workbookVersion) throw new Error('工作簿原件与保存的版本不符，请重新保存来源工程。')
  return { bytes: original, name: originalName(asset), version, ...(asset.workbookMoves && { workbookMoves: asset.workbookMoves }) }
}

export function workspaceEmbeddedInventory(bytes: ProjectRead): { projectId?: string; internal: Source[] } {
  if ('snapshot' in bytes) {
    const project = bytes.snapshot()
    return { projectId: project.manifest.projectId, internal: projectSources(project) }
  }
  const saved = savedProject(bytes)
  return saved ? { projectId: saved.project.id, internal: embeddedSources(saved.project, saved.read) } : { internal: [] }
}

/** The active GLX may not have a saved path or an archive yet. Read its
 * current model and borrow just the originals needed for labels. */
export function currentEmbeddedSources(model: Extract<DocumentModel, { kind: 'course-v10' }> | AuthorizedProjectRead): WorkspaceEmbeddedSource[] {
  if ('snapshot' in model) return projectSources(model.snapshot())
  return embeddedSources(model.project, () => model.resources.assets)
}

function embeddedSources(project: CourseProjectV10, read: ReadOriginals): Source[] {
  const labels = readLabels(project, read)
  const assets = new Map<string, Source>(), programs: Source[] = [], shared = new Map<string, Source>()
  for (const asset of Object.values(project.assets)) {
    const format = formatOf(asset)
    if (format) assets.set(asset.id, source(asset.id, originalName(asset), format, asset.workspaceLink))
  }
  for (const [instanceId, location] of placements(project)) {
    const instance = project.instances[instanceId], authoring = instance.authoring
    const image = imageSourceAssetId(project, instance)
    if (image) {
      const asset = project.assets[image], link = asset?.workspaceLink
      const item = assets.get(image) ?? source(image, asset.filename || (link?.path ?? asset.path).split('/').at(-1)!, 'image', link)
      const detail = (instance.name || '图片') + (instance.visible === false ? '（已隐藏）' : '')
      item.views.push({ instanceId, location, detail })
      assets.set(image, item)
      continue
    }
    const view = authoring?.workbook ?? authoring?.officeView ?? authoring?.designView
    if (view) {
      const item = assets.get(view.assetId)
      if (item) {
        const title = instance.name && instance.name !== item.name ? instance.name + ' · ' : ''
        const detail = title + viewDetail(instance, labels.get(item.id)) + (instance.visible === false ? '（已隐藏）' : '')
        item.views.push({ instanceId, location, detail, ...(authoring?.workbook && { areas: workbookAreas(authoring.workbook) }) })
      }
      continue
    }
    const bindings = programWorkbooks(authoring), link = authoring?.programLink
    if (!bindings.length && !link && !authoring?.workbookSnapshot && !authoring?.programOriginal && !authoring?.programView &&
      componentDefinitionBuiltinKey(project.definitions[instance.definitionId]) !== 'guoling.html-program') continue
    const name = instance.name || link?.path.split('/').at(-1) || '网页程序'
    const page = source(instanceId, name, 'html', link)
    // One program has one canvas location. Search all its ranges there, but
    // retain only the corresponding cells on each workbook's reader.
    const names: string[] = []
    const areas = bindings.length ? { sheet: bindings[0].sheet, ranges: [] as string[] } : undefined
    for (const program of bindings) {
      const book = assets.get(program.assetId)
      if (!book) continue
      names.push(book.name)
      const cells = workbookAreas(program)
      for (const ref of cells.ranges) areas?.ranges.push(ref.includes('!') ? ref : workbookAddress(cells.sheet, ref, areas.sheet))
      const fields = program.input ? ['试算 ' + program.sheet + '!' + program.input + ' → ' + program.range] : []
      if (program.read.length) fields.unshift('已开放 ' + describeWorkbookCells(program))
      book.readers.push({ id: instanceId, name, format: 'html', location, fields, areas: cells })
    }
    page.views.push({ instanceId, location, ...(areas && { areas }), detail: names.length ? '可用读数来自 ' + names.join('、') :
      authoring?.workbookSnapshot ? '保留断开时的表格读数' : 'HTML 程序' })
    const directory = authoring?.programView?.assetId
    const existing = directory && shared.get(directory)
    if (directory) page.views[0].detail = '展示 ' + (existing ? existing.views.length + 1 : 1) + ' · ' + page.views[0].detail
    if (existing) existing.views.push(...page.views)
    else {
      if (directory) shared.set(directory, page)
      programs.push(page)
    }
  }
  for (const item of assets.values()) {
    const { id, name, format, views } = item
    const refs = project.assets[id].officeCells
    if (!refs) continue
    const groups = new Map<Source, string[]>()
    for (const [key, ref] of Object.entries(refs)) {
      const original = assets.get(ref.assetId)
      if (!original) continue
      const fields = groups.get(original) ?? []
      fields.push(internalSourceLabel(ref, labels.get(ref.assetId)?.word) + ' → ' + fieldLocation(project, item, labels.get(id)?.fields.get(key)))
      groups.set(original, fields)
    }
    const location = [...new Set(views.map(view => view.location))].join('、') || '仅原件，暂无展示'
    for (const [original, fields] of groups) original.readers.push({ id, name, format, location, fields })
  }
  return [...assets.values()].sort((a, b) => Number(b.format === 'xlsx') - Number(a.format === 'xlsx')).concat(programs)
}
