import { isDeepStrictEqual } from 'node:util'
import { compileHtml, escapeHtml, inlineMedia, minify, ReaderSources, renderTextOriginal, type PreviewImageUrl } from '../../../core/delivery/html'
import { clipPlayback, renderMedia } from '../../../core/delivery/media'
import { previewNavigation } from '../../../core/delivery/navigation'
import { officeChildClick, previewPlacement } from '../../../core/delivery/placement'
import { precomputeWorkbook, workbookScript } from '../../../core/delivery/workbook'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { blockOnPage, type ProjectData } from '../../../core/v2/guolingProject'
import { markPreviewTriggers } from '../../../core/v2/glxFlowHtml'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { markTextOrigins } from '../../../shared/html/htmlTextOrigin'
import { observeInlineText, observedTextSetup } from '../../../shared/html/observedText'
import { glxEditorBridgeScript } from '../../../shared/html/v2/glxEditorBridge'
import { exercisePreviewScript } from '../../../shared/html/v2/glxExercise'
import { sharedPageBridge } from '../../../shared/html/v2/sharedPageBridge'
import { observeCanvasRows } from '../../../shared/html/v2/glxCanvasRows'
import { markGlxStaticText } from '../../../shared/html/v2/glxStaticText'
import { observeTextWriters, textWriterSetup } from '../../../shared/html/v2/glxTextWriter'
import { prepareGesturePreview } from '../../../shared/html/v2/glxGesturePreview'
import { glxMediaControlScript } from '../../../shared/html/v2/glxMediaControl'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { renderGlxImage } from '../../../shared/workbench/glxImageDisplay'
import { previewSvgLinks, svgRegions } from '../../../core/delivery/svgLayers'
import { desktopGlxMedia } from '../media/GlxMediaRangeProtocol'
import { OfficePackage } from '../office/officePackage'
import { projectXlsxCalculation } from '../office/xlsxContent'
import { calculateXlsxHeadless } from '../office/xlsxHeadlessCalculation'
import { GlxPreviewImages, previousGlxPreview, registerGlxPreview, type GlxPreviewInputs } from './GlxPreviewProtocol'
import { modelToProjectData } from './GlxV2ProjectAdapter'

interface SourceOptions {
  pageId?: string
  blockId?: string
  editing?: boolean
  renderOffice: (path: string, bytes: Uint8Array, view?: ProjectData['canvas']['blocks'][number]['officeView']) => Promise<string>
  mediaUrl: (path: string) => string
  imageUrl?: PreviewImageUrl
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

function placement(project: ProjectData, path: string, options: Pick<SourceOptions, 'blockId' | 'pageId'>) {
  const block = options.blockId ? project.canvas.blocks.find(b => b.id === options.blockId && b.path === path) : undefined
  const clickable = !!block?.onClick && !block.onClick.disabled && !block.onClick.trigger
  const pageId = options.pageId ?? project.deck.pages.find(p => p.path === path)?.id
  return { block, clickable, pageId }
}

/** Preview the current in-memory original, using the reader's exact source
 * graph. No temp files, delivery sidecars or authoring package URLs. */
export async function renderGlxSource(project: ProjectData, path: string, options: SourceOptions): Promise<string> {
  const original = project.files[path]
  const html = /\.html?$/i.test(path)
  const { block, clickable, pageId } = placement(project, path, options)
  const view = html && !block && project.deck.pages.find(p=>p.id === pageId && p.path === path)?.view
  const painted = options.editing && html ? observeCanvasRows(path, project.files) : undefined
  const observed = options.editing && html && typeof original === 'string'
    ? observeTextWriters(path, original, painted ?? project.files) : undefined
  // Only the outer document gets a bridge. Keep its author script ordinals
  // intact until after both inline and linked writers have been instrumented.
  let entry = html
  const mark = options.editing ? (source: string) => {
    if (!entry) return markTextOrigins(source)
    entry = false
    const inline = observeInlineText(view ? source : markTextOrigins(source))
    return markGlxStaticText(observed ? observed.inline(inline) : inline)
  } : undefined
  const files = observed?.files ?? painted
  const sources = new ReaderSources(files ? { ...project, files } : project, options.mediaUrl, mark, { imageUrl: options.imageUrl })
  if (html || /\.(?:docx|pptx|xlsx|txt|md|markdown)$/i.test(path)) {
    let content: string
    if (html) {
      // Generated text carries a source version and a writer site. Resolve
      // both before the shared-page bridge inserts navigation calls.
      const source = sources.text(path)
      content = markPreviewTriggers(view && options.editing ? markTextOrigins(source) : source,
        { path, pages: project.deck.pages })
      if (options.editing) content = prepareGesturePreview(content)
    }
    else if (/\.(?:txt|md|markdown)$/i.test(path)) content = await renderTextOriginal(sources.text(path), path)
    else {
      const bytes = project.files[path]
      if (!(bytes instanceof Uint8Array)) throw new Error('缺少 Office 原件 ' + path)
      content = await options.renderOffice(path, bytes, block?.officeView)
    }
    const workbook = html ? workbookScript(await precomputeWorkbook(project, {
      project: value => projectXlsxCalculation(new OfficePackage(value)), calculate: calculateXlsxHeadless,
    }, path), path) : ''
    const nested = clickable && content.includes('srcdoc=')
    const menuKeys = view && view.kind === 'menu' ? Object.fromEntries(project.deck.pages.flatMap(p=>
      p.view?.group === view.group && p.path === path && p.view.key ? [[p.view.index,p.view.key]] : [])) : undefined
    const shared = view ? sharedPageBridge(content,view.kind,menuKeys) : undefined
    if (shared) content = shared.source
    const script = (shared?.script ?? '') + (options.editing && html ? observedTextSetup : '') + (observed ? textWriterSetup : '') +
      workbook + previewNavigation(project, pageId) + (options.editing ? glxEditorBridgeScript(content, !!painted, src => {
        try { return sources.text(sources.path(path,src)) } catch { return undefined }
      }, preview => { content = preview }, shared?.routes) : '') +
      (html && typeof original === 'string' ? exercisePreviewScript(original) : '') +
      (/\.(?:xlsx|pptx)$/i.test(path) ? officeIndex : '') +
      (clickable && !html ? previewPlacement(false, nested) : '')
    // The host's own bridge is already executable by the embedded browser.
    // Let esbuild escape any HTML-sensitive content in interpolated data.
    const setup = /<\/script|<!--/i.test(script) ? await minify(script) : script
    return compileHtml(content, path, sources, '<script>' + setup + '</script>', undefined,
      nested ? '<script>' + await minify(officeChildClick) + '</script>' : '')
  }
  const mime = options.mediaMime?.(path) ?? fileResourceMime(path)
  const style = '<style>html,body{height:100%}body{margin:0}img,audio,video{display:block;width:100vw;height:100vh;object-fit:contain}</style>'
  const shell = '<!doctype html><meta charset="utf-8">' + style
  const trigger = clickable ? '<script>' + await minify(previewPlacement(true, false)) + '</script>' : ''
  if (mime.startsWith('image/') || /\.(?:ico|avif)$/i.test(path)) {
    const regions = svgRegions(block, original)
    return shell + renderGlxImage(escapeHtml(sources.asset(path)), block, regions) + trigger +
      (regions.length ? '<script>' + previewSvgLinks + '</script>' : '')
  }
  if (project.manifest.media?.includes(path) || /^(?:audio|video)\//.test(mime)) {
    const tag = mime.startsWith('audio/') ? 'audio' : 'video'
    const url = inlineMedia(project, path)?.url ?? options.mediaUrl(path)
    return shell + renderMedia(tag, url, block, file => sources.asset(file)) +
      '<script>' + (block?.clip || block?.media ? clipPlayback(!!block.media?.timeline) : '') + glxMediaControlScript() + '</script>' + trigger
  }
  return shell + '<pre>' + escapeHtml(sources.text(path)) + '</pre>'
}

type PreviewOptions = Pick<SourceOptions, 'renderOffice' | 'blockId' | 'editing'> & { pageId: string; path?: string; webContentsId: number }
type ResolvedPreview = Omit<PreviewOptions, 'pageId' | 'path'> & { path: string; pageId?: string; group?: string }

// The same slot already retains the previous HTML for URL revalidation.
// Record reads by the real renderer (CSS, child frames, imports, workbooks
// and assets), so layout changes don't compile the entire program again.
async function compilePreview(session: DocumentSession, project: ProjectData, view: ResolvedPreview) {
  const { path } = view
  const mediaUrl = (name: string) => desktopGlxMedia.previewUrl(session, name)
  if (!/\.html?$/i.test(path)) return { html: await renderGlxSource(project, path, { ...view, mediaUrl,
    mediaMime: name => session.readMediaRef(name)?.mime }) }
  const { clickable, pageId } = placement(project, path, view)
  // A new filename can affect extensionless module resolution even if the
  // previously resolved file didn't change. Page links resolve by path.
  const settings = JSON.stringify([path, clickable, previewNavigation(project, pageId),
    project.deck.pages.map(p => [p.id, p.path, view.group && p.view?.group === view.group ? p.view : undefined]),
    Object.keys(project.files), project.manifest.media,
    project.bindings.publicCells, project.bindings.trials])
  const previous = previousGlxPreview(session, view)
  const old = previous?.inputs
  if (previous && old?.settings === settings &&
      [...old.files].every(([name, value]) => isDeepStrictEqual(project.files[name], value)) &&
      [...old.media].every(([name, url]) => mediaUrl(name) === url)) return { html: previous.html, inputs: old }

  const inputs: GlxPreviewInputs = { settings, files: new Map(), media: new Map(), images: new GlxPreviewImages(old?.images.base) }
  const files = new Proxy(project.files, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (typeof key === 'string' && Object.hasOwn(target, key)) inputs.files.set(key, value)
      return value
    },
  })
  const html = await renderGlxSource({ ...project, files }, path, { ...view, imageUrl: inputs.images.resolve, mediaUrl(name) {
    const url = mediaUrl(name)
    inputs.media.set(name, url)
    return url
  } })
  return { html, inputs }
}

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
  const group = blockId === undefined && path === page?.path ? page.view?.group : undefined
  // One running program owns all views. The renderer supplies the current
  // owner on each visit. Keep the compiled bootstrap stable across visits.
  let anchor = path === target.path ? pageId : undefined
  if (group) {
    // A partial transfer may not include the program's first screen.
    let first = Infinity
    for (const p of project.deck.pages) if (p.path === path && p.view?.group === group && p.view.index < first) {
      anchor = p.id
      first = p.view.index
    }
  }
  const view = { ...options, path, group, pageId: anchor }
  const { html, inputs } = await compilePreview(session, project, view)
  const current = session.readIdentity()
  if (current.documentId !== snapshot.documentId || current.epoch !== snapshot.epoch || current.revision !== snapshot.revision)
    throw new Error('工程已改变，请刷新预览')
  return registerGlxPreview(session, view, html, inputs)
}
