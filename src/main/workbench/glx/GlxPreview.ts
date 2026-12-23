import { compileHtml, escapeHtml, inlineMedia, minify, ReaderSources, renderTextOriginal } from '../../../core/delivery/html'
import { clipPlayback, renderMedia } from '../../../core/delivery/media'
import { previewNavigation } from '../../../core/delivery/navigation'
import { officeChildClick, previewPlacement } from '../../../core/delivery/placement'
import { precomputeWorkbook, workbookScript } from '../../../core/delivery/workbook'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { blockOnPage, type ProjectData } from '../../../core/v2/guolingProject'
import { markPreviewTriggers } from '../../../core/v2/glxFlowHtml'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { markTextOrigins } from '../../../shared/html/htmlTextOrigin'
import { glxEditorBridgeScript } from '../../../shared/html/v2/glxEditorBridge'
import { observeTextWriters, textWriterSetup } from '../../../shared/html/v2/glxTextWriter'
import { prepareGesturePreview } from '../../../shared/html/v2/glxGesturePreview'
import { glxMediaControlScript } from '../../../shared/html/v2/glxMediaControl'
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
  renderOffice: (path: string, bytes: Uint8Array, view?: ProjectData['canvas']['blocks'][number]['officeView']) => Promise<string>
  mediaUrl: (path: string) => string
  mediaMime?: (path: string) => string | undefined
}

// The Office renderer records the index in the original, even for a single
// placed range or skipped hidden sheets. A visible tab ordinal is not enough.
const officeIndex = `;(() => {
  function notify() {
    const value = document.querySelector('input[data-office-index]:checked')?.dataset.officeIndex ??
      document.querySelector('meta[name="glx-office-index"]')?.content
    const index = Number(value)
    if (Number.isInteger(index) && index >= 0) parent.postMessage({type:'glx.office.active',index},'*')
  }
  addEventListener('DOMContentLoaded', notify, {once:true})
  addEventListener('glx.pageshow', notify)
  document.addEventListener('change', event => {
    if (event.target.matches?.('input[data-office-index]')) notify()
  })
  addEventListener('message', event => {
    if (Number.isInteger(event.data?.glxSlide)) requestAnimationFrame(notify)
    if (event.source !== parent) return
    const bar = document.getElementById('ppt-steps')
    const {type, step, restore} = event.data ?? {}
    if (type === 'glx.ppt.release') bar?.release?.()
    const port = event.ports[0]
    if (!port) return
    if (type === 'glx.ppt.describe') {
      const steps = (bar?.groups ?? []).map((group, i) => {
        const {id, show} = group[0]
        const text = document.querySelector('svg [data-el="' + id + '"]')?.textContent?.trim().slice(0,24)
        return {step:i+1, label:(text || '对象 ' + id) + (show ? ' · 进入' : ' · 退出') +
          (group.length > 1 ? ' 等 ' + group.length + ' 项' : '')}
      })
      port.postMessage({steps})
    }
    if (type === 'glx.ppt.step') {
      if (!bar?.pptStep) return port.postMessage(false)
      const group = !restore && bar.groups[step-1]
      if (group) port.postMessage({duration:Math.max(...group.map(({timing:t}) => t.delay + t.duration))})
      bar.pptStep(step,restore).then(ok=>port.postMessage(ok),()=>port.postMessage(false))
    }
  })
})();`

/** Preview the current in-memory original, using the reader's exact source
 * graph. No temp files, delivery sidecars or authoring package URLs. */
export async function renderGlxSource(project: ProjectData, path: string, options: SourceOptions): Promise<string> {
  const original = project.files[path]
  const observed = options.editing && /\.html?$/i.test(path) && typeof original === 'string'
    ? observeTextWriters(path, original, project.files) : undefined
  const mark = observed ? (source: string) => observed.inline(markTextOrigins(source)) : options.editing ? markTextOrigins : undefined
  const sources = new ReaderSources(observed ? { ...project, files: observed.files } : project, options.mediaUrl, mark)
  const block = options.blockId ? project.canvas.blocks.find(b => b.id === options.blockId && b.path === path) : undefined
  const clickable = !!block?.onClick && !block.onClick.disabled && !block.onClick.trigger
  const html = /\.html?$/i.test(path)
  if (html || /\.(?:docx|pptx|xlsx|txt|md|markdown)$/i.test(path)) {
    let content: string
    if (html) {
      content = markPreviewTriggers(sources.text(path), { path, pages: project.deck.pages })
      if (options.editing) content = prepareGesturePreview(content)
    }
    else if (/\.(?:txt|md|markdown)$/i.test(path)) content = await renderTextOriginal(sources.text(path), path)
    else {
      const bytes = project.files[path]
      if (!(bytes instanceof Uint8Array)) throw new Error('缺少 Office 原件 ' + path)
      content = await options.renderOffice(path, bytes, block?.officeView)
    }
    const pageId = options.pageId ?? project.deck.pages.find(p => p.path === path)?.id
    const workbook = html ? workbookScript(await precomputeWorkbook(project, {
      project: value => projectXlsxCalculation(new OfficePackage(value)), calculate: calculateXlsxHeadless,
    }, path), path) : ''
    const nested = clickable && content.includes('srcdoc=')
    const setup = await minify((observed ? textWriterSetup : '') + workbook + previewNavigation(project, pageId) + (options.editing ? glxEditorBridgeScript(content) : '') +
      (/\.(?:xlsx|pptx)$/i.test(path) ? officeIndex : '') +
      (clickable && !html ? previewPlacement(false, nested) : ''))
    return compileHtml(content, path, sources, '<script>' + setup + '</script>', undefined,
      nested ? '<script>' + await minify(officeChildClick) + '</script>' : '')
  }
  const mime = options.mediaMime?.(path) ?? fileResourceMime(path)
  const style = '<style>html,body{height:100%}body{margin:0}img,audio,video{display:block;width:100vw;height:100vh;object-fit:contain}</style>'
  const shell = '<!doctype html><meta charset="utf-8">' + style
  const trigger = clickable ? '<script>' + await minify(previewPlacement(true, false)) + '</script>' : ''
  if (mime.startsWith('image/') || /\.(?:ico|avif)$/i.test(path)) {
    return shell + renderGlxImage(escapeHtml(sources.asset(path)), block) + trigger
  }
  if (project.manifest.media?.includes(path) || /^(?:audio|video)\//.test(mime)) {
    const tag = mime.startsWith('audio/') ? 'audio' : 'video'
    const url = inlineMedia(project, path)?.url ?? options.mediaUrl(path)
    return shell + renderMedia(tag, url, block, file => sources.asset(file)) +
      '<script>' + (block?.clip || block?.media ? clipPlayback : '') + glxMediaControlScript() + '</script>' + trigger
  }
  return shell + '<pre>' + escapeHtml(sources.text(path)) + '</pre>'
}

type PreviewOptions = Pick<SourceOptions, 'renderOffice' | 'blockId' | 'editing'> & { pageId: string; path?: string; webContentsId: number }

export async function createGlxPreview(session: DocumentSession, snapshot: DocumentSnapshot, options: PreviewOptions): Promise<string> {
  const { pageId, blockId } = options
  const project = modelToProjectData(snapshot.model)
  const page = project.deck.pages.find(p => p.id === pageId)
  const target = blockId === undefined ? page : page && project.canvas.blocks.find(b => b.id === blockId && blockOnPage(b, pageId))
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
