import { describeWorkbookCells } from '../../shared/workbench/workbookRuntime'
import { openCourseProjectV10Archive, type CourseProjectV10ArchiveData } from '../../core/drivers/codecs/courseProjectV10Archive'
import { imageSourceAssetId } from '../../core/course/embeddedImage'
import { equalComponentValue as equal } from '../../shared/componentValue'
import { componentDefinitionBuiltinKey, embeddedSourceIds, embeddedSourceVersion, hasEmbeddedDocumentView, programWorkbooks,
  type ComponentAsset, type ComponentInstance, type CourseProjectV10, type JsonObject, type OfficeInternalReference } from '../../shared/contracts/component-platform/project'
import { lightEditOverrideKey, lightEditTextOverridesSchema } from '../../shared/contracts/runtime/lightEdit'
import { documentTextContentSchema, plainDocumentText } from '../../shared/document/content'
import { sequenceSourceEditRanges } from '../../shared/document/sourceMerge'
import { decodeHtmlEntities, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { designChanges, designSource } from '../../shared/workbench/workspaceDesignDiff'
import { changeList, compact, compareOrder, excerpt, rowLimit, type RecordChange } from '../../shared/workbench/workspaceDiffRows'
import type { WorkspaceCourseDiff } from '../../shared/workbench/workspaceCourseDiff'
import type { EmbeddedOfficeFieldInfo } from '../../shared/workbench/embeddedOffice'
import { wordTargetKey } from '../../shared/workbench/workspaceOfficeLinks'
import { workbookCellChanges, workbookCellValues } from '../../shared/workbench/workspaceWorkbookDiff'
import { internalSourceLabel, savedWordLabels } from './workspaceEmbeddedReferences'
import { OfficePackage } from './office/officePackage'
import { projectEmbeddedFields } from './office/workspaceFields'
import { inspectXlsx } from './office/xlsxContent'

export { compareWorkspaceDesigns } from '../../shared/workbench/workspaceDesignDiff'

const ids = (a: object, b: object) => new Set([...Object.keys(a), ...Object.keys(b)])

// Git comparison reads only the saved XML and relationships, never images,
// linked files, or recalculated values from today's environment.
const officeXml = (bytes: Uint8Array) => new OfficePackage(bytes, { inspectOnly: name => /\.(xml|rels)$/i.test(name) })

function officeText(bytes: Uint8Array) {
  try { return projectEmbeddedFields(officeXml(bytes)) }
  catch { return undefined }
}

function paragraphChanges(a: EmbeddedOfficeFieldInfo, b: EmbeddedOfficeFieldInfo, label: string, record: RecordChange) {
  const left = a.paragraphs, right = b.paragraphs
  // Like the standalone Office comparison, anchor unchanged text, not paragraph
  // numbers: inserting a greeting must not change every subsequent paragraph.
  for (const range of sequenceSourceEditRanges(left.map(p => p.text), right.map(p => p.text))) {
    const old = left.slice(range.from, range.to), current = right.slice(range.nextFrom, range.nextTo)
    for (let i = 0; i < Math.max(old.length, current.length); i++) {
      const from = old[i], to = current[i]
      const location = from && to && from.label !== to.label ? from.label + ' → ' + to.label : (to ?? from).label
      const [before, after] = excerpt(from?.text ?? '', to?.text ?? '')
      record(label + ' · ' + location, !from ? '新增文字' : !to ? '删除文字' : '文字', before, after)
    }
  }
}

function workbookChanges(before: Uint8Array, after: Uint8Array, label: string, record: RecordChange) {
  const sheets = (bytes: Uint8Array) => inspectXlsx(officeXml(bytes)).sheets
  for (const { address, left, right } of workbookCellChanges(sheets(before), sheets(after))) {
    const resultOnly = !!left?.formula && left.formula === right?.formula
    const values = workbookCellValues(left, right, !resultOnly)
    const [old, current] = excerpt(values.before, values.after)
    record(label + ' · ' + address, resultOnly ? '公式结果' : left?.formula !== right?.formula ? '公式' : '单元格', old, current)
  }
}

function officeFieldLabels(bytes: Uint8Array, asset: ComponentAsset, text?: EmbeddedOfficeFieldInfo) {
  const labels = new Map<string, string>()
  try {
    if (asset.designVersion) return designSource(bytes).names
    if (!text) return labels
    const { fields, paragraphs } = text
    const locations = new Map(paragraphs.map(p => [p.id, p]))
    for (const field of fields) {
      const paragraph = locations.get(field.paragraphId)
      if (paragraph) labels.set(field.id, paragraph.label + ' · 第 ' + (Array.from(paragraph.text.slice(0, field.start)).length + 1) + ' 字起' +
        (field.value ? '「' + compact(field.value) + '」' : ''))
    }
  } catch {
    // The field mapping is in the GLX even when the Office marker can't be read.
  }
  return labels
}

// Only changed paragraph/field references need a source lookup. Multiple
// slides that quote one saved Word revision reuse its labels, never its text.
function fieldSourceReader() {
  const words = new Map<string, Map<string, string>>()
  return (archive: CourseProjectV10ArchiveData, ref?: OfficeInternalReference) => {
    if (!ref) return '未关联'
    const original = archive.project.assets[ref.assetId]
    const name = original ? assetName(original) : 'target' in ref ? '缺失的 Word 文档' : '缺失的工作簿'
    let labels: Map<string, string> | undefined
    if ('target' in ref && ref.target.kind !== 'title' && original?.officeVersion) {
      const key = JSON.stringify([original.id, original.officeVersion])
      labels = words.get(key)
      if (!labels) {
        try {
          const pkg = officeXml(archive.resources.assets[ref.assetId])
          labels = savedWordLabels(pkg, projectEmbeddedFields(pkg).fields)
        } catch { labels = new Map() }
        words.set(key, labels)
      }
    }
    return name + ' · ' + internalSourceLabel(ref, labels)
  }
}

function fieldChange(from?: OfficeInternalReference, to?: OfficeInternalReference) {
  if (!from) return to && 'target' in to ? '引用 Word' : '关联单元格'
  if (!to) return 'target' in from ? '解除 Word 引用' : '解除单元格关联'
  if ('target' in from && 'target' in to) return '更换 Word 来源'
  return 'sheet' in from && 'sheet' in to ? '更换单元格来源' : '更换字段来源'
}

function compareOfficeFields(before: CourseProjectV10ArchiveData, after: CourseProjectV10ArchiveData,
  id: string, label: string, record: RecordChange, source: ReturnType<typeof fieldSourceReader>,
  prior?: EmbeddedOfficeFieldInfo, next?: EmbeddedOfficeFieldInfo) {
  const old = before.project.assets[id], current = after.project.assets[id]
  const left = old?.officeCells ?? {}, right = current?.officeCells ?? {}
  const keys = [...ids(left, right)].filter(key => {
    const from = left[key], to = right[key]
    if (!from || !to || from.assetId !== to.assetId) return true
    if ('target' in from) return !('target' in to) || wordTargetKey(from.target) !== wordTargetKey(to.target)
    return !('sheet' in to) || from.sheet !== to.sheet || from.cell !== to.cell
  })
  if (!keys.length) return
  const first = old && officeFieldLabels(before.resources.assets[id], old, prior)
  const second = !current || embeddedSourceVersion(old) === embeddedSourceVersion(current)
    ? first : officeFieldLabels(after.resources.assets[id], current, next)
  for (const key of keys) {
    const from = left[key], to = right[key]
    const location = second?.get(key) ?? first?.get(key) ?? '字段 ' + key.slice(0, 8)
    const a = source(before, from), b = source(after, to)
    const suffix = a !== b ? '' : from.assetId === to.assetId ? '（另一处引用）'
      : 'target' in to ? '（另一份 Word 文档）' : '（另一份工作簿）'
    record(label + ' · ' + location, fieldChange(from, to), a, b + suffix)
  }
}

function assetName(asset: ComponentAsset) {
  return asset.filename || asset.workspaceLink?.path || asset.path.split('/').pop()!
}

function assetKind(asset: ComponentAsset) {
  if (asset.workbookVersion) return 'Excel'
  if (asset.designVersion) return '设计画板'
  if (asset.officeVersion) return /\.docx$/i.test(asset.path) ? 'Word' : 'PPT'
}

function linkDescription(link: ComponentAsset['workspaceLink']) {
  if (!link) return '独立内嵌'
  const mode = { live: '实时关联', manual: '手动关联', pinned: '固定版本' }[link.mode]
  const book = link.embedded ? ' · 工作簿「' + link.embedded.name + '」' : ''
  return mode + ' · ' + link.path + book + (link.commit ? ' · ' + link.commit.slice(0, 8) : '')
}

function compareSources(before: CourseProjectV10ArchiveData, after: CourseProjectV10ArchiveData, record: RecordChange, detail: RecordChange) {
  const a = before.project, b = after.project
  const source = fieldSourceReader()
  // All placements of one original share its version. Never compare their
  // rendered HTML, serialized trial rows, or other automatically rebuilt views.
  for (const id of ids(a.assets, b.assets)) {
    const left = a.assets[id], right = b.assets[id]
    const kind = assetKind(right ?? left)
    if (!kind) continue
    const label = kind + ' · ' + assetName(right ?? left)
    const oldLink = left && linkDescription(left.workspaceLink), newLink = right && linkDescription(right.workspaceLink)
    if (!left || !right) {
      record(label, left ? '移除原件' : '新增原件', oldLink ?? '—', newLink ?? '—')
      if ((right ?? left).officeCells) compareOfficeFields(before, after, id, label, record, source,
        left?.officeVersion ? officeText(before.resources.assets[id]) : undefined,
        right?.officeVersion ? officeText(after.resources.assets[id]) : undefined)
      continue
    }
    if (oldLink !== newLink) record(label, '文件关联', oldLink, newLink)
    else {
      const from = left.workspaceLink?.embedded, to = right.workspaceLink?.embedded
      if (from && to && (from.projectId !== to.projectId || from.assetId !== to.assetId))
        record(label, '文件关联', oldLink, '换用同名工作簿 · ' + newLink)
    }
    const changed = embeddedSourceVersion(left) !== embeddedSourceVersion(right)
    const linksChanged = !equal(left.officeCells, right.officeCells)
    if (!changed && !linksChanged) continue
    const prior = left.officeVersion ? officeText(before.resources.assets[id]) : undefined
    const next = !changed ? prior : right.officeVersion ? officeText(after.resources.assets[id]) : undefined
    if (linksChanged) compareOfficeFields(before, after, id, label, record, source, prior, next)
    if (changed) {
      if (left.designVersion && right.designVersion) {
        try {
          designChanges(before.resources.assets[id], after.resources.assets[id], label, record)
        } catch {
          record(label, '原件版本', '原稿', '已更新，无法逐层比较')
        }
        continue
      }
      const describe = (asset: ComponentAsset, side: string) => {
        const origin = !asset.workspaceLink ? '' : embeddedSourceVersion(asset) === asset.workspaceLink.version ? ' · 已采用来源' : ' · 含本地修改'
        return assetName(asset) + '（' + side + origin + '）'
      }
      let status = '已更新'
      if (left.workbookVersion && right.workbookVersion) {
        try { workbookChanges(before.resources.assets[id], after.resources.assets[id], label, detail) }
        catch { status += '，无法逐格比较' }
      } else if (left.officeVersion && right.officeVersion) {
        if (prior && next) paragraphChanges(prior, next, label, detail)
        else status += '，无法比较文字'
      }
      record(label, '原件版本', describe(left, '原稿'), describe(right, status))
    }
  }
}

function originalNames(project: CourseProjectV10, sources: string[]) {
  return sources.map(id => assetName(project.assets[id])).join('、')
}

function placement(project: CourseProjectV10) {
  const names = new Map<string, string>(), parents = new Map<string, string>()
  for (const item of Object.values(project.instances)) {
    names.set(item.id, item.name || originalNames(project, embeddedSourceIds(item.authoring)) || project.definitions[item.definitionId]?.title || '对象')
    for (const id of item.childIds ?? []) parents.set(id, item.id)
  }
  // Retain both objects when a page has several text boxes with the same name.
  const numberNames = (items: string[]) => {
    const counts = new Map<string, number>()
    for (const id of items) {
      const name = names.get(id)!
      const count = (counts.get(name) ?? 0) + 1
      counts.set(name, count)
      if (count > 1) names.set(id, name + '（' + count + '）')
    }
  }
  numberNames(project.rootIds)
  for (const item of Object.values(project.instances)) if (item.childIds) numberNames(item.childIds)
  const location = (id: string) => {
    const parent = parents.get(id)
    return parent ? names.get(parent)! : project.global.underlay.includes(id) ? '全局底层'
      : project.global.overlay.includes(id) ? '全局顶层' : '工程顶层'
  }
  const label = (id: string) => (parents.has(id) ? location(id) + ' · ' : '') + names.get(id)
  return { label, location, parents, names }
}

function frame({ frame }: ComponentInstance) {
  if (!frame) return '自动布局'
  const [a, b, c, d, x, y] = frame.transform
  const position = '（' + x + '，' + y + '）' + frame.width + ' × ' + frame.height
  if (a === 1 && !b && !c && d === 1) return position
  return position + ' · 变换 ' + [a,b,c,d].join(', ')
}

function range({ authoring }: ComponentInstance, project: CourseProjectV10) {
  const office = authoring?.officeView
  if (office?.format === 'docx') return !office.start && !office.end ? '全文' : '第 ' + (office.start ?? 1) + ' 至 ' + (office.end ?? '末') + ' 段'
  if (office?.format === 'pptx') return '幻灯片 · ' + office.slidePart.split('/').pop()
  const view = authoring?.workbook
  if (view) return view.sheet + '!' + view.range
  const bindings = programWorkbooks(authoring)
  if (!bindings.length) return authoring?.workbookSnapshot ? '保留断开时的表格读数' : ''
  return bindings.map(program => {
    const name = bindings.length > 1 ? assetName(project.assets[program.assetId]) + ' · ' : ''
    return name + (program.input
      ? program.sheet + '!' + program.range + ' · 输入 ' + program.input + ' · 读取 ' + program.read.join('、')
      : '读取 ' + describeWorkbookCells(program))
  }).join(' / ')
}

function htmlChange(a: string, b: string, label: string, record: RecordChange) {
  if (a === b) return
  let start = 0, suffix = 0
  while (start < a.length && a[start] === b[start]) start++
  while (suffix < Math.min(a.length, b.length) - start && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  // Only identify plain source copy when both sides are localized in text.
  // In particular, never display JavaScript, styles or embedded assets as copy.
  const copy = (source: string) => {
    const token = scanHtmlSource(source).tokens.find(item =>
      item.kind === 'text' && item.span.start <= start && item.span.end >= source.length - suffix)
    if (token) return decodeHtmlEntities(source.slice(token.span.start, token.span.end)).trim()
  }
  const left = copy(a), right = copy(b)
  if (left && right && left !== right) {
    const [before, after] = excerpt(left, right)
    record(label, '网页文字', before, after)
  } else {
    const line = a.slice(0, start).split('\n').length
    record(label, 'HTML 源码', '第 ' + line + ' 行起', '源码已修改')
  }
}

function dataOf(item: ComponentInstance): JsonObject {
  return item.data && typeof item.data === 'object' && !Array.isArray(item.data) ? item.data : {}
}

function compareContent(left: ComponentInstance, right: ComponentInstance, key: string | undefined, label: string, record: RecordChange) {
  if (hasEmbeddedDocumentView(left) || hasEmbeddedDocumentView(right)) return
  const a = dataOf(left), b = dataOf(right)
  if (key === 'guoling.web' || key === 'guoling.html-program') {
    if (typeof a.html === 'string' && typeof b.html === 'string') htmlChange(a.html, b.html, label, record)
    if ((a.css ?? '') !== (b.css ?? '')) record(label, '网页样式', '原样式', '已修改')
    if (!equal(a.modules ?? {}, b.modules ?? {})) record(label, '脚本模块', '原程序', '已修改')
    const rules = (data: JsonObject) => new Map((lightEditTextOverridesSchema.safeParse(data.textOverrides ?? []).data ?? [])
      .map(rule => [lightEditOverrideKey(rule), rule]))
    const from = rules(a), to = rules(b)
    for (const id of new Set([...from.keys(), ...to.keys()])) {
      const old = from.get(id), current = to.get(id)
      record(label, '替换文字', old?.text ?? current!.original, current?.text ?? old!.original)
    }
    const before = left.authoring?.records ?? {}, after = right.authoring?.records ?? {}
    for (const id of ids(before, after)) {
      const old = before[id], current = after[id]
      const binding = current ?? old
      if (binding.kind === 'text' && old?.overrides.text !== current?.overrides.text)
        record(label, '画布文字', old?.overrides.text ?? binding.binding.baseline, current?.overrides.text ?? binding.binding.baseline)
      if (old?.overrides.src !== current?.overrides.src) record(label, '画布图片', '原图', '图片已变更')
      if (!equal(old?.overrides.geometry, current?.overrides.geometry)) record(label, '网页内部布局', '原布局', '已调整')
      if (!equal(old?.overrides.style, current?.overrides.style)) record(label, '网页内部样式', '原样式', '已修改')
    }
    return
  }
  if (equal(left.data, right.data)) return
  if (key === 'guoling.text') {
    const first = documentTextContentSchema.safeParse(a.content), second = documentTextContentSchema.safeParse(b.content)
    if (first.success && second.success) {
      const from = plainDocumentText(first.data), to = plainDocumentText(second.data)
      if (from !== to) {
        const [old, current] = excerpt(from, to)
        record(label, '文字', old, current)
        return
      }
    }
  }
  if (typeof a.text === 'string' && typeof b.text === 'string' && a.text !== b.text) {
    const [old, current] = excerpt(a.text, b.text)
    record(label, '文字', old, current)
  } else record(label, '对象内容或格式', '原稿', '已修改')
}

export function compareWorkspaceCourses(before: Uint8Array, after: Uint8Array): WorkspaceCourseDiff {
  const previous = openCourseProjectV10Archive(before, { includeMigrationIds: true })
  const current = openCourseProjectV10Archive(after, { identities: previous.courseProjectMigrationIds })
  const a = previous.project, b = current.project
  const { result, record } = changeList()
  if (a.id !== b.id) {
    record('工程', '更换工程', a.title + '（原工程）', b.title + '（另一份工程）')
    return result
  }
  record('工程', '标题', a.title, b.title)
  // A large recalculation should not displace object, link or version changes
  // from the bounded table. Count the full diff but retain only visible rows.
  const details = changeList()
  compareSources(previous, current, record, details.record)
  const from = placement(a), to = placement(b)
  const comparedImages = new Set<string>()
  compareOrder(a.rootIds, b.rootIds, from.names, '工程顶层', '排列顺序', record)
  for (const id of ids(a.instances, b.instances)) {
    const left = a.instances[id], right = b.instances[id]
    const label = right ? to.label(id) : from.label(id)
    if (!left || !right) {
      record(label, left ? '移除对象' : '新增对象', left ? from.location(id) : '—', right ? to.location(id) : '—')
      continue
    }
    record(label, '名称', left.name ?? '', right.name ?? '')
    if (left.childIds && right.childIds) compareOrder(left.childIds, right.childIds, from.names, label, '排列顺序', record)
    if (from.parents.get(id) !== to.parents.get(id) || !from.parents.has(id)) record(label, '所属位置', from.location(id), to.location(id))
    if (!equal(left.frame, right.frame)) record(label, '位置或尺寸', frame(left), frame(right))
    record(label, '显示', left.visible === false ? '隐藏' : '显示', right.visible === false ? '隐藏' : '显示')
    record(label, '锁定', left.locked ? '锁定' : '可编辑', right.locked ? '锁定' : '可编辑')
    if (!equal(left.style ?? {}, right.style ?? {})) record(label, '对象样式', '原样式', '已调整')
    const old = embeddedSourceIds(left.authoring), next = embeddedSourceIds(right.authoring)
    if (!equal(old, next)) {
      const beforeName = originalNames(a, old) || '无', afterName = originalNames(b, next) || '无'
      record(label, '使用原件', beforeName, beforeName === afterName ? afterName + '（另一份）' : afterName)
    }
    record(label, '显示或取值范围', range(left, a), range(right, b))
    const oldImage = imageSourceAssetId(a, left), nextImage = imageSourceAssetId(b, right)
    if (oldImage || nextImage) {
      const prior = oldImage ? a.assets[oldImage] : undefined
      const currentImage = nextImage ? b.assets[nextImage] : undefined
      record(label, '图片来源', linkDescription(prior?.workspaceLink), linkDescription(currentImage?.workspaceLink))
      if (oldImage && oldImage === nextImage && !comparedImages.has(oldImage)) {
        comparedImages.add(oldImage)
        const first = previous.resources.assets[oldImage], second = current.resources.assets[oldImage]
        if (first && second && Buffer.compare(first, second) !== 0)
          record('图片 · ' + assetName(b.assets[oldImage]), '图片内容', '原图', '已更新')
      }
    }
    const priorWeb = left.authoring?.programLink, nextWeb = right.authoring?.programLink
    if (priorWeb || nextWeb) {
      record(label, '网页来源', linkDescription(priorWeb), linkDescription(nextWeb))
      if (priorWeb && nextWeb) {
        const added = nextWeb.paths.filter(path => !priorWeb.paths.includes(path))
        const removed = priorWeb.paths.filter(path => !nextWeb.paths.includes(path))
        if (added.length || removed.length) record(label, '网页依赖', removed.join('、') || '—', added.join('、') || '—')
        if (priorWeb.version !== nextWeb.version) record(label, '网页版本', '原稿', '已更新入口或依赖')
      }
    }
    const oldDef = a.definitions[left.definitionId], nextDef = b.definitions[right.definitionId]
    if (oldDef?.id !== nextDef?.id) record(label, '组件', oldDef?.title ?? '原组件', (nextDef?.title ?? '其他组件') + '（已切换）')
    compareContent(left, right, componentDefinitionBuiltinKey(nextDef), label, record)
  }
  for (const def of Object.values(b.definitions)) {
    const old = a.definitions[def.id]
    if (!old) continue
    const prior = old.implementation, next = def.implementation
    if (!equal(prior, next)) record(def.title ?? '组件', '程序实现', '原程序', '已修改')
    else if (prior.kind === 'source' && prior.workspace) {
      const source = prior.workspace.ownerId
      const fromFiles = previous.resources.components[source] ?? {}, toFiles = current.resources.components[source] ?? {}
      for (const filename of ids(fromFiles, toFiles)) {
        const left = fromFiles[filename], right = toFiles[filename]
        if (!left || !right || Buffer.compare(left, right) !== 0)
          record(def.title ?? '程序', '程序文件', left ? filename : '—', right ? filename + (left ? '（已修改）' : '') : '—')
      }
    }
  }
  result.total += details.result.total
  result.changes.push(...details.result.changes.slice(0, rowLimit - result.changes.length))
  return result
}
