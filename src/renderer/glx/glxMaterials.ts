import { decodeHTML } from 'entities'
import { bytesToBase64 } from '../../shared/base64'
import { canImportGlx } from '../../shared/workbench/glxDesktop'
import type { OfficeContentInspection } from '../../shared/workbench/officeFiles'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import type { LessonMaterialRead, LessonMaterialRecord, MaterialFragment } from '../../shared/materialExtraction'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { glxMaterialUses, unusedGlxMaterials } from '../../core/v2/glxMaterialIndex'
import { pathKey } from '../../core/v2/projectPaths'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { flowImageDimensions } from '../../shared/imageDimensions'

export type MaterialItem = {
  path: string
  title: string
  kind: string
  body: string
  origin: string
  dimensions?: string
  unavailable?: string
  fragment?: { record: LessonMaterialRecord; part: MaterialFragment }
}
export function materialType(name: string) {
  if (isGlxImage(name)) return '图片'
  if (fileResourceMime(name).startsWith('video/')) return '视频'
  if (fileResourceMime(name).startsWith('audio/')) return '音频'
  if (/\.html?$/i.test(name)) return '网页'
  if (/\.(?:docx|pptx|xlsx)$/i.test(name)) return 'Office'
  if (/\.(?:txt|markdown|md)$/i.test(name)) return '文本'
  if (/\.vtt$/i.test(name)) return '字幕'
  return '其他'
}
export const playable = (item: MaterialItem) => item.kind === '视频' || item.kind === '音频'

function content(path: string, value: string) {
  if (!/\.(html?|svg)$/i.test(path)) return value
  const tokens = scanHtmlSource(value).tokens
  return tokens.flatMap(t => t.kind === 'text' || t.rawKind === 'rcdata'
    ? [decodeHTML(value.slice(t.span.start, t.span.end))] : t.attributes?.flatMap(a =>
      a.name === 'alt' || a.name === 'title' || a.name === 'aria-label' ? [a.decodedValue ?? ''] : []) ?? []).join(' ').replace(/\s+/g,' ').trim()
}

export function projectMaterials(project: ProjectData) {
  const uses = glxMaterialUses(project)
  const unused = new Set(unusedGlxMaterials(uses))
  const privateFiles = new Set(project.canvas.blocks.filter(b => !b.shared).map(b => b.path))
  const backups = new Set(Object.values(project.canvas.bitmapOriginals ?? {}).filter(path => path.endsWith('.pixels.bak')))
  const items: MaterialItem[] = Array.from(uses.keys()).filter(path => !backups.has(path)).map(path => {
    const asset = project.files[path]
    const kind = materialType(path)
    let dimensions: string | undefined
    if (kind === '图片') {
      try {
        const size = flowImageDimensions(typeof asset === 'string' ? new TextEncoder().encode(asset) : asset, fileResourceMime(path))
        if (size) dimensions = formatDimensions(size.width, size.height)
      } catch { /* Leave undecodable headers to the browser preview. */ }
    }
    return {
      path, title: path.split('/').at(-1)!, kind, dimensions,
      body: typeof asset === 'string' ? content(path, asset) : '', origin: path,
      unavailable: privateFiles.has(path) ? '独立副本可在原放置处复制。'
        : !canImportGlx(path) && !project.manifest.media?.includes(path) ? '依赖文件不能直接放置。' : undefined,
    }
  })
  return { items, uses, unused }
}

export function formatDimensions(width: number, height: number) {
  return Math.round(width) + ' × ' + Math.round(height) + ' px'
}

export function lessonItems(records: LessonMaterialRecord[]): MaterialItem[] {
  return records.flatMap(record => record.fragments.map(part => {
    const { page, paragraph, part: label } = part.locator
    const origin = [record.title, label, page && '第 ' + page + ' 页', paragraph && '第 ' + paragraph + ' 段'].filter(Boolean).join(' · ')
    return { path: JSON.stringify([record.id, record.extractionVersion, part.id]), origin,
      title: part.text?.slice(0, 58) || origin, kind: { image:'图片', table:'表格', text:'文本', formula:'公式' }[part.kind],
      body: part.text ?? '', fragment: { record, part } }
  }))
}

export function officeMaterialText(data: OfficeContentInspection) {
  if (data.format === 'docx') return data.paragraphs.map(p => p.text).join('\n')
  if (data.format === 'pptx') return data.slides.flatMap(slide => slide.shapes.map(shape => shape.text)).join('\n')
  return data.sheets.filter(sheet => !sheet.state).flatMap(sheet =>
    [sheet.name, ...sheet.cells.map(cell => cell.display ?? cell.value)]).join('\n')
}

export function materialMatches(item: MaterialItem, query: string, kind: string, range: string, seconds?: number, office?: string) {
  if (kind && item.kind !== kind) return false
  if (range && (seconds === undefined || (range === 'short' ? seconds > 30 :
    range === 'medium' ? seconds <= 30 || seconds > 180 : seconds <= 180))) return false
  if (!query.trim()) return true
  const size = item.dimensions ?? ''
  const text = [item.title, item.origin, office ?? item.body, item.kind, size, size.replace(' × ', 'x')].join(' ').toLocaleLowerCase()
  return query.toLocaleLowerCase().replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1x').split(/\s+/).every(word => text.includes(word))
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;')

/** The selected fragment and its citation are ordinary author-editable HTML.
 * Original material storage, including the original PDF, is never modified. */
export function fragmentSource(item: MaterialItem, read: LessonMaterialRead) {
  const { record, part } = item.fragment!
  const value = read.fragments.find(f => f.id === part.id)
  if (!value || read.materialId !== record.id || record.extractionVersion !== read.extractionVersion || record.sourceVersion !== read.sourceVersion)
    throw new Error('材料已更新，请刷新后重新选择。')
  const asset = value.assetId && read.assets.find(a => a.id === value.assetId)
  if (value.assetId && !asset) throw new Error('缺少所选图像，请刷新材料。')
  const image = asset ? '<img src="data:' + escape(asset.mime) + ';base64,' + bytesToBase64(asset.bytes) + '" alt="' + escape(item.origin) + '">' : ''
  const label = escape(item.origin)
  const text = value.text ?? ''
  if (!text && !image) throw new Error('这个片段没有可读取的正文或图像。')
  const body = value.kind === 'table' && text.includes('\t') ? '<table>' + text.split(/\r?\n/).map(row =>
    '<tr>' + row.split('\t').map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>').join('') + '</table>'
    : text ? '<p>' + escape(text) + '</p>' : ''
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + label +
    '</title><style>body,figure,p{margin:0}figure{font:18px/1.6 system-ui;color:#183a3c}p{white-space:pre-wrap}img{max-width:100%;max-height:78vh}figcaption{margin-top:8px;color:#527176;font-size:13px}table{border-collapse:collapse}td{border:1px solid #aac;padding:4px}</style>' +
    '</head><body><figure>' + image + body + '<figcaption>来源 · ' + label + '</figcaption></figure></body></html>'
}

export function materialPlacements(project: ProjectData, pageId: string, paths: string[],
  point?: { x: number; y: number }, stateId?: string) {
  const page = project.deck.pages.find(p => p.id === pageId)!
  const blocks = blocksForPage(project, pageId)
  const operations: ProjectEditInput['operations'] = []
  const ids: string[] = []
  const columns = Math.ceil(Math.sqrt(paths.length)), rows = Math.ceil(paths.length / columns)
  const width = Math.min(520, .8 * page.width / columns), height = Math.min(320, .8 * page.height / rows)
  const z = Math.max(0, ...blocks.map(b => b.frame.z)) + 1
  for (const [index, path] of paths.entries()) {
    const id = crypto.randomUUID()
    ids.push(id)
    const w = width, h = materialType(path) === '音频' ? 54 : height
    const x = (point?.x ?? page.width / 2) - w / 2 + (index % columns - (columns - 1) / 2) * (w + 12)
    const y = (point?.y ?? page.height / 2) - h / 2 + (Math.floor(index / columns) - (rows - 1) / 2) * (height + 12)
    operations.push({ op:'block.place', block:{ id, pageId, path, shared:true, frame:{ x, y, w, h, z:z + index } } })
  }
  const state = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
  if (state?.visibleBlockIds) operations.push({ op:'state.update', stateId:state.id,
    patch:{ visibleBlockIds:[...state.visibleBlockIds, ...ids] } })
  return { operations, ids }
}

export async function prepareFragments(project: ProjectData, items: MaterialItem[],
  read: (record: LessonMaterialRecord, fragmentIds: string[]) => Promise<LessonMaterialRead>) {
  const results = new Map<LessonMaterialRecord, LessonMaterialRead>()
  const names = new Set([...Object.keys(project.files), ...project.manifest.media ?? []].map(pathKey))
  const records = new Set(items.map(item => item.fragment!.record))
  for (const record of records) {
    const ids = items.flatMap(item => item.fragment?.record === record ? [item.fragment.part.id] : [])
    results.set(record, await read(record, ids))
  }
  return items.map(item => {
    const { record } = item.fragment!
    const stem = '摘录-' + record.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0,64)
    let i = 1
    while (names.has(pathKey(stem + '-' + i + '.html'))) i++
    const path = stem + '-' + i + '.html'
    names.add(pathKey(path))
    return { path, after: fragmentSource(item, results.get(record)!) }
  })
}
