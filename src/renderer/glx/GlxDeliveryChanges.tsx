import { useMemo } from 'react'
import { backgroundForPage, blocksForPage, blockVisibleForReader, type ProjectData } from '../../core/v2/guolingProject'
import { HTML_AUTHORING_DATA_ID, readHtmlAuthoringRecords, refreshHtmlAuthoringConsumer } from '../../shared/html/htmlAuthoringRecords'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { cssImportReferences, cssUrlReferences } from '../../shared/composition/projectReferences'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { mapSrcsetUrls } from '../../shared/html/responsiveImage'
import { slideMediaExtensions } from '../../shared/workbench/glxDelivery'
import { fileResourceMime } from '../../shared/document/fileResourceMime'

type Format = 'reader' | 'pdf' | 'pptx' | 'docx'
type Difference = { pageId: string; blockId?: string; label: string; path: string; notes: string[] }

function mediaNote(format: Format, video: boolean, name: string, eligible: boolean) {
  const title = (video ? '视频' : '音频') + name
  if (format === 'pptx' && eligible) return title + '可完整嵌入时由演示软件控制播放，不保留网页混音、字幕和触发条件'
  return title + (format === 'docx' ? '不带入讲义' : video ? '只保留静态画面' : '无法播放')
}

// Inspect only the chosen originals. This is a notice, never an export gate.
function sourceChanges(path: string, html: string, files: ProjectData['files'], format: Format) {
  const messages = new Set<string>(), hosts = new Set<string>()
  if (html.includes(HTML_AUTHORING_DATA_ID)) {
    try {
      const count = Object.keys(readHtmlAuthoringRecords(refreshHtmlAuthoringConsumer(html))).length
      if (count) messages.add(count + ' 处旧手改仅保留在原稿中')
    } catch { messages.add('旧手改记录无法读取，请核对正文') }
  }
  const host = (value: string) => {
    if (!/^(?:https?:)?\/\//i.test(value)) return
    try { hosts.add(new URL(value, 'https://reader.invalid').host) } catch { /* Compilation diagnoses invalid references. */ }
  }
  const styles = new Set<string>()
  function sheet(owner: string, href: string) {
    host(href)
    const path = localReference(owner, href)
    if (!path || styles.has(path)) return
    styles.add(path)
    const value = files[path]
    if (typeof value === 'string') css(path, value)
  }
  function css(owner: string, value: string) {
    if (format === 'pdf' && /@media\s+(?:only\s+)?print\b/i.test(value)) messages.add('原件有打印样式，部分内容可能按打印规则隐藏或重新排版')
    if (value.includes('//')) for (const url of cssUrlReferences(value)) host(url.reference)
    if (/@import/i.test(value)) for (const ref of cssImportReferences(value)) sheet(owner, ref.reference)
  }
  if (format === 'reader' && !html.includes('//') && !/<link\b|@import/i.test(html)) return [...messages]
  const { tokens } = scanHtmlSource(html)
  const owner = htmlOwner(path, tokens)
  for (const token of tokens) {
    if (token.kind === 'raw-text' && token.rawKind === 'style') css(owner, html.slice(token.span.start, token.span.end))
    if (token.kind !== 'start-tag') continue
    const attrs = token.attributes ?? [], tag = token.name!
    const attr = (key: string) => attrs.find(item => item.name === key)?.decodedValue
    for (const item of attrs) {
      if (item.name === 'style') css(owner, item.decodedValue ?? '')
      if (item.name === 'srcset') mapSrcsetUrls(item.decodedValue ?? '', url => { host(url); return undefined })
      if (tag === 'link' && item.name === 'href' && attr('rel')?.toLowerCase() === 'stylesheet')
        sheet(owner, item.decodedValue ?? '')
      if (item.name === 'src' || item.name === 'poster' || item.name === 'href' && ['image', 'link', 'use'].includes(tag))
        host(item.decodedValue?.trim() ?? '')
    }
    if (format === 'reader') continue
    const label = (attr('aria-label') || attr('title') || attr('id') || attr('alt') || '').slice(0, 60)
    const name = label ? '「' + label + '」' : ''
    if (tag === 'script' && (!attr('type') || /module|javascript/i.test(attr('type')!)))
      messages.add(format === 'docx' ? '动态内容只提取打开时的正文和图片' : '脚本互动仅保留打开时的画面')
    if (tag === 'audio' || tag === 'video') {
      const src = attr('src')
      const mime = src && (/^data:([^;,]+);/i.exec(src)?.[1]?.toLowerCase() ?? fileResourceMime(src))
      messages.add(mediaNote(format, tag === 'video', name,
        !attrs.some(item => item.name === 'muted') && (!mime || !!slideMediaExtensions[mime])))
    }
    if (tag === 'canvas' || tag === 'svg') messages.add((tag === 'canvas' ? '画布' : '矢量图') + name +
      (format === 'docx' ? '不带入讲义' : format === 'pptx' ? '合入底图' : '只保留静态画面'))
    if (tag === 'button' || attrs.some(item => item.name === 'data-jump' || item.name === 'onclick'))
      messages.add('点击操作' + name + '不生效')
    if (tag === 'input' || tag === 'select' || tag === 'textarea')
      messages.add('表单' + name + (format === 'docx' ? '不带入讲义' : '不可操作'))
  }
  if (hosts.size) messages.add('离线可能缺少来自 ' + [...hosts].join('、') + ' 的资源')
  return [...messages]
}

export function glxDeliveryChanges(project: ProjectData, format: Format, cameraId?: string) {
  const changes: Difference[] = [], cache = new Map<string, string[]>()
  const camera = project.canvas.cameras.find(item => item.id === cameraId)
  for (const page of project.deck.pages) {
    if (camera && camera.pageId !== page.id) continue
    const initial = project.canvas.states.find(state => state.pageId === page.id && state.initial)
    for (const item of [page, ...blocksForPage(project, page.id)]) {
      const block = 'frame' in item ? item : undefined
      const path = item.path, html = project.files[path], notes: string[] = []
      if (format !== 'reader' && block && !blockVisibleForReader(block, initial)) notes.push('开场时隐藏，不会导出')
      else {
        if (typeof html === 'string' && /\.html?$/i.test(path)) {
          if (!cache.has(path)) cache.set(path, sourceChanges(path, html, project.files, format))
          notes.push(...cache.get(path)!)
        }
        if (format !== 'reader') {
          if (block?.onClick && !block.onClick.disabled) notes.push('点击操作不生效')
          if (/\.(mp3|wav|m4a|ogg|opus|aac|mp4|webm|mov|m4v)$/i.test(path)) {
            const eligible = !!slideMediaExtensions[fileResourceMime(path)] && !block?.clip && !block?.media?.muted &&
              block?.media?.volume !== 0 && !block?.rotation && !camera?.rotation
            notes.push(mediaNote(format, /\.(mp4|webm|mov|m4v)$/i.test(path), '', eligible))
          }
          if (/\.xlsx$/i.test(path)) notes.push('只保留公开单元格的当前值')
          if (/\.(pptx|docx)$/i.test(path)) notes.push('仅提取当前视图，原件中的动画和批注不随文稿交付')
          if (format === 'docx' && !block && backgroundForPage(project, page).image) notes.push('页面背景不带入讲义')
        }
      }
      if (notes.length) changes.push({ pageId: page.id, blockId: block?.id, path,
        label: page.title + (block ? ' / ' + (block.name || block.id) : ''), notes })
    }
  }
  return changes
}

export function GlxDeliveryChanges({ project, format, cameraId, onLocate }: {
  project: ProjectData; format: Format; cameraId?: string; onLocate?(page: string, block?: string): void
}) {
  const changes = useMemo(() => glxDeliveryChanges(project, format, cameraId), [project, format, cameraId])
  if (!changes.length) return null
  return <details className="glx-delivery__changes">
    <summary>交付差异 · {changes.length} 处页面或对象</summary>
    {changes.map(({ pageId, blockId, path, notes, label }) =>
      <div key={JSON.stringify([pageId, blockId])}>
        <strong>{label}</strong> · {path}
        <p>{notes.join('。')}</p>
        {onLocate && <button type="button" onClick={() => onLocate(pageId, blockId)}>定位并修改 · {label}</button>}
      </div>)}
  </details>
}
