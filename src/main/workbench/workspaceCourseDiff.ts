import { isDeepStrictEqual } from 'node:util'
import { readGlxModel } from '../../core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import type { ProjectData } from '../../core/v2/guolingProject'
import { groupPath } from '../../core/v2/placementGroups'
import { sequenceSourceEditRanges } from '../../shared/document/sourceMerge'
import { decodeHtmlEntities, scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { designChanges } from '../../shared/workbench/workspaceDesignDiff'
import { changeList, compareOrder, excerpt, rowLimit, type RecordChange } from '../../shared/workbench/workspaceDiffRows'
import type { WorkspaceCourseDiff } from '../../shared/workbench/workspaceCourseDiff'
import type { EmbeddedOfficeFieldInfo } from '../../shared/workbench/embeddedOffice'
import { workbookCellChanges, workbookCellValues } from '../../shared/workbench/workspaceWorkbookDiff'
import { OfficePackage } from './office/officePackage'
import { projectEmbeddedFields } from './office/workspaceFields'
import { inspectXlsx } from './office/xlsxContent'

export { compareWorkspaceDesigns } from '../../shared/workbench/workspaceDesignDiff'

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

function byId<T extends { id: string }>(before: T[], after: T[], visit: (left?: T, right?: T) => void) {
  const a = new Map(before.map(item => [item.id, item]))
  const b = new Map(after.map(item => [item.id, item]))
  for (const key of new Set([...a.keys(), ...b.keys()])) visit(a.get(key), b.get(key))
}

function compareStructure(a: ProjectData, b: ProjectData, record: RecordChange) {
  record('工程', '标题', a.manifest.title, b.manifest.title)
  record('工程', '入口', a.manifest.entry, b.manifest.entry)
  record('工程', '交付方式', a.manifest.exportPolicy, b.manifest.exportPolicy)
  record('工程', '导航', a.deck.navigation ?? 'linear', b.deck.navigation ?? 'linear')
  record('工程', '目录显示', String(a.deck.showToc ?? '默认'), String(b.deck.showToc ?? '默认'))
  const pages = new Map([...a.deck.pages, ...b.deck.pages].map(page => [page.id, page.title]))
  const keys = (items: { id: string }[]) => items.map(item => item.id)
  compareOrder(keys(a.deck.pages), keys(b.deck.pages), pages, '工程', '排列顺序', record)
  byId(a.deck.pages, b.deck.pages, (old, page) => {
    const label = '页面 · ' + (page ?? old)!.title
    if (!old || !page) return record(label, old ? '移除页面' : '新增页面', old?.path ?? '—', page?.path ?? '—')
    record(label, '标题', old.title, page.title)
    record(label, '页面原件', old.path, page.path)
    record(label, '画布尺寸', old.width + ' × ' + old.height, page.width + ' × ' + page.height)
    record(label, '章节', old.chapterPath?.join(' / ') ?? old.chapter ?? '—', page.chapterPath?.join(' / ') ?? page.chapter ?? '—')
    record(label, '跳转', old.nextPageId ?? '默认', page.nextPageId ?? '默认')
  })
  type Block = ProjectData['canvas']['blocks'][number]
  const position = ({ frame: f }: Block) => f.x + ', ' + f.y + ' · ' + f.w + ' × ' + f.h + ' · 层级 ' + f.z
  byId(a.canvas.blocks, b.canvas.blocks, (old, block) => {
    const item = (block ?? old)!
    const label = pages.get(item.pageId) + ' · ' + item.path
    if (!old || !block) return record(label, old ? '移除对象' : '新增对象', old ? position(old) : '—', block ? position(block) : '—')
    record(label, '所属位置', pages.get(old.pageId)!, pages.get(block.pageId)!)
    record(label, '使用原件', old.path, block.path)
    record(label, '位置或尺寸', position(old), position(block))
    record(label, '共享方式', old.shared ? '共享' : '独立', block.shared ? '共享' : '独立')
    record(label, '分组', groupPath(old).join(' / ') || '—', groupPath(block).join(' / ') || '—')
    record(label, '字幕', old.captions ?? '—', block.captions ?? '—')
  })
  type From = ProjectData['bindings']['links'][number]['from']
  function origin(from?: From) {
    if (!from) return '未关联'
    const word = from.wordTarget
    const field = word?.kind === 'title' ? '文档主标题' : word?.kind === 'paragraph' ? '段落 ' + word.paraId.toUpperCase()
      : (from.sheet ? from.sheet + '!' : '') + from.field
    return from.path + ' · ' + field + (from.offset ? ' + ' + from.offset.row + ', ' + from.offset.column : '')
  }
  byId(a.bindings.links, b.bindings.links, (old, link) => {
    const target = (link ?? old)!.to
    const label = target.path + ' · ' + target.field
    record(label, old && link ? '更换字段来源' : link ? '关联字段' : '解除字段关联', origin(old?.from), origin(link?.from))
    if (old && link) record(label, '写入目标', origin(old.to), origin(link.to))
  })
  const summary = (label: string, what: string, before: unknown, after: unknown) => {
    if (!isDeepStrictEqual(before, after)) record(label, what, '原设置', '已修改')
  }
  summary('画布', '镜头', a.canvas.cameras, b.canvas.cameras)
  summary('画布', '状态', a.canvas.states, b.canvas.states)
  summary('表格', '公开区域', a.bindings.publicCells ?? [], b.bindings.publicCells ?? [])
  summary('表格', '试算', a.bindings.trials ?? [], b.bindings.trials ?? [])
  summary('表格', '结构调整', a.bindings.workbookMoves ?? [], b.bindings.workbookMoves ?? [])
}

/** Compare the two selected saved containers in isolation. Never resolve from
 * today's workspace or a live session. Each shared original is inspected once. */
export async function compareWorkspaceCourses(before: Uint8Array, after: Uint8Array): Promise<WorkspaceCourseDiff> {
  const previous = await readGlxModel(before), current = await readGlxModel(after)
  const a = modelToProjectData(previous), b = modelToProjectData(current)
  const { result, record } = changeList()
  if (a.manifest.projectId !== b.manifest.projectId) {
    record('工程', '更换工程', a.manifest.title + '（原工程）', b.manifest.title + '（另一份工程）')
    return result
  }
  compareStructure(a, b, record)
  const details = changeList()
  const media = previous.resources.glx!.media, nextMedia = current.resources.glx!.media
  for (const name of new Set([...Object.keys(media), ...Object.keys(nextMedia)])) {
    const left = media[name], right = nextMedia[name]
    if (!left || !right || left.digest !== right.digest || left.mime !== right.mime)
      record(name, '媒体原件', left ? '原媒体' : '—', right ? left ? '已更新' : '新增' : '—')
  }
  for (const path of new Set([...Object.keys(a.files), ...Object.keys(b.files)])) {
    const left = a.files[path], right = b.files[path]
    if (left === undefined || right === undefined) {
      record(path, left === undefined ? '新增原件' : '移除原件', left === undefined ? '—' : path, right === undefined ? '—' : path)
      continue
    }
    if (left === right) continue
    if (/\.html?$/i.test(path) && typeof left === 'string' && typeof right === 'string') {
      htmlChange(left, right, path, details.record)
      continue
    }
    const first = previous.resources.assets[path], second = current.resources.assets[path]
    if (!Buffer.compare(first, second)) continue
    const total = details.result.total
    try {
      if (/\.xlsx$/i.test(path)) workbookChanges(first, second, path, details.record)
      else if (/\.(docx|pptx)$/i.test(path)) {
        const from = officeText(first), to = officeText(second)
        if (!from || !to) throw new Error()
        paragraphChanges(from, to, path, details.record)
      } else if (/\.design\.json$/i.test(path)) designChanges(first, second, path, details.record)
    } catch {
      record(path, '原件版本', '原稿', '已更新，无法读取详细内容')
      continue
    }
    if (details.result.total === total) record(path, /\.(png|jpe?g|svg|webp|avif|gif)$/i.test(path) ? '图片内容' : '原件版本', '原稿', '已更新')
  }
  result.total += details.result.total
  result.changes.push(...details.result.changes.slice(0, rowLimit - result.changes.length))
  return result
}
