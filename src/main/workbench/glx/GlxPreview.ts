import { compileHtml, escapeHtml, minify, ReaderSources, renderTextOriginal } from '../../../core/delivery/html'
import { clipPlayback, renderMedia } from '../../../core/delivery/media'
import { previewNavigation } from '../../../core/delivery/navigation'
import { precomputeWorkbook, workbookScript } from '../../../core/delivery/workbook'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { markTextOrigins } from '../../../shared/html/htmlTextOrigin'
import { glxEditorBridgeScript } from '../../../shared/html/v2/glxEditorBridge'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { renderGlxImage } from '../../../shared/workbench/glxImageDisplay'
import { desktopGlxMedia } from '../media/GlxMediaRangeProtocol'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'
import { registerGlxPreview } from './GlxPreviewProtocol'
import { modelToProjectData } from './GlxV2ProjectAdapter'

interface SourceOptions {
  pageId?: string
  blockId?: string
  editing?: boolean
  renderOffice: (path: string, bytes: Uint8Array) => Promise<string>
  mediaUrl: (path: string) => string
  mediaMime?: (path: string) => string | undefined
}

/** Preview the current in-memory original, using the reader's exact source
 * graph. No temp files, delivery sidecars or authoring package URLs. */
export async function renderGlxSource(project: ProjectData, path: string, options: SourceOptions): Promise<string> {
  const sources = new ReaderSources(project, options.mediaUrl, options.editing ? markTextOrigins : undefined)
  const html = /\.html?$/i.test(path)
  if (html || /\.(?:docx|pptx|xlsx|txt|md|markdown)$/i.test(path)) {
    let content: string
    if (html) content = sources.text(path)
    else if (/\.(?:txt|md|markdown)$/i.test(path)) content = await renderTextOriginal(sources.text(path), path)
    else {
      const bytes = project.files[path]
      if (!(bytes instanceof Uint8Array)) throw new Error('缺少 Office 原件 ' + path)
      content = await options.renderOffice(path, bytes)
    }
    const pageId = options.pageId ?? project.deck.pages.find(p => p.path === path)?.id
    const workbook = html ? workbookScript(await precomputeWorkbook(project, {
      project: value => projectXlsxCalculation(new OfficePackage(value)), calculate: calculateXlsxHeadless,
    })) : ''
    const setup = await minify(workbook + previewNavigation(project, pageId) + (options.editing ? glxEditorBridgeScript(content) : ''))
    return compileHtml(content, path, sources, '<script>' + setup + '</script>')
  }
  const mime = options.mediaMime?.(path) ?? fileResourceMime(path)
  const style = '<style>html,body{height:100%}body{margin:0}img,audio,video{display:block;width:100vw;height:100vh;object-fit:contain}</style>'
  const shell = '<!doctype html><meta charset="utf-8">' + style
  if (mime.startsWith('image/') || /\.(?:ico|avif)$/i.test(path)) {
    const block = project.canvas.blocks.find(b => b.id === options.blockId && b.path === path)
    return shell + renderGlxImage(escapeHtml(sources.asset(path)), block)
  }
  if (project.manifest.media?.includes(path) || /^(?:audio|video)\//.test(mime)) {
    const tag = mime.startsWith('audio/') ? 'audio' : 'video'
    const block = project.canvas.blocks.find(b => b.id === options.blockId && b.path === path)
    return shell + renderMedia(tag, options.mediaUrl(path), block, file => sources.asset(file)) +
      (block?.clip ? '<script>' + clipPlayback + '</script>' : '')
  }
  return shell + '<pre>' + escapeHtml(sources.text(path)) + '</pre>'
}

type PreviewOptions = Pick<SourceOptions, 'renderOffice' | 'blockId' | 'editing'> & { pageId: string; path?: string; webContentsId: number }

export async function createGlxPreview(session: DocumentSession, snapshot: DocumentSnapshot, options: PreviewOptions): Promise<string> {
  const { pageId, blockId } = options
  const project = modelToProjectData(snapshot.model)
  const target = blockId === undefined ? project.deck.pages.find(p => p.id === pageId)
    : project.canvas.blocks.find(b => b.id === blockId && b.pageId === pageId)
  if (!target) throw new Error('预览目标不在当前页面')
  const path = options.path ?? target.path
  if (blockId !== undefined && path !== target.path) throw new Error('预览原件与当前放置不一致')
  if (!Object.hasOwn(project.files, path) && !project.manifest.media?.includes(path)) throw new Error('工程中没有该预览原件')
  // An original opened from the file tree must not inherit the background page's navigation or preview slot.
  const view = { ...options, path, pageId: path === target.path ? pageId : undefined }
  const html = await renderGlxSource(project, path, { ...view,
    mediaUrl: path => desktopGlxMedia.previewUrl(session, path),
    mediaMime: path => session.readMediaRef(path)?.mime,
  })
  const current = session.readIdentity()
  if (current.documentId !== snapshot.documentId || current.epoch !== snapshot.epoch || current.revision !== snapshot.revision)
    throw new Error('工程已改变，请刷新预览')
  return registerGlxPreview(session, view, html)
}
