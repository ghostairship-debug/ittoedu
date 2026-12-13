import {installExistingLayoutSlots} from './measureExistingLayoutSlots'
import type {ExistingLayoutSlot} from '../../../../core/course/existingObjectLayout'
import { app, BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { configureRestrictedSession, hardenWebContents } from '../../../security'
import { HTML_PREVIEW_SCHEME } from '../../../protocols'
import { assembleMeasuredHtml, confirmProgramRootSize, measuredHtmlKind, sourceProgramAssembly, type HtmlAssembly, type HtmlAssemblyDiagnostic, type HtmlDesignCapture } from '../../../../core/contentApply/assembly/htmlAssembly'
import { captureHtmlDesignViewport } from './browserCapture'
import { measuredSlideTextDiagnostics } from './measuredSlideTextDiagnostics'
import { slideChoiceMeasurementScript } from './measureSlideChoices'
import { measurementImageSources, prepareMeasurementDocument, retainedMeasurementScopeHtml } from './prepareMeasurementDocument'
import { cssUsesViewport } from '../../../../components/web/measuredFragmentBox'
import type { HtmlResourceSource } from '../../htmlImport/types'
import { BundledFontRealmResources } from '../../htmlPreview/bundledFontRealmResources'

let bundledFonts: BundledFontRealmResources | undefined

export interface HtmlDesignMeasurementRequest {
  html: string
  layoutSlots?:readonly ExistingLayoutSlot[]
  viewport: { width: number; height: number }
  slidePage?: boolean
  /** Software operation context may preserve an explicit whole-page redo. */
  framing?: 'viewport' | 'content'
  themeCss?: string
  /** Live course layer for measurement only; never copied into the assembled source. */
  courseThemeCss?: string
  /** Prepared cw-resource references/keys -> browser URLs (normally data URLs), supplied by the resource owner. */
  resourceUrls?: Readonly<Record<string, string>>
  diagnostics?: readonly HtmlAssemblyDiagnostic[]
  allowedNetworkOrigins?: readonly string[]
  /** Same passive source declaration as application and runtime; author scripts remain disabled. */
  resourceSources?: readonly HtmlResourceSource[]
  signal?: AbortSignal
}

export interface HtmlDesignMeasurementOptions {
  /** Liveness bounds; resource failures become diagnostics and do not reject usable content. */
  resourceWaitMs?: number
  timeoutMs?: number
}

/** A disposable content browser at the requested design size. It has no workbench preload or login session. */
export async function measureHtmlAtDesignViewport(request: HtmlDesignMeasurementRequest, options: HtmlDesignMeasurementOptions = {}): Promise<HtmlAssembly> {
  const { width, height } = request.viewport
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw new RangeError('Design viewport must have positive integer CSS-pixel dimensions')
  request.signal?.throwIfAborted()
  const origin = `${HTML_PREVIEW_SCHEME}://measurement-${randomUUID()}`
  const stylesheet = `${origin}/bundled-fonts.css`
  const media = measurementImageSources(request.resourceUrls, origin)
  const prepared = prepareMeasurementDocument({ ...request, resourceUrls: media.urls }, stylesheet)
  const source: HtmlAssembly['source'] = { html: prepared.sourceHtml, ...(request.themeCss !== undefined ? { themeCss: request.themeCss } : {}) }
  const diagnostics: HtmlAssemblyDiagnostic[] = [...(request.diagnostics ?? []), ...prepared.diagnostics].map(item => ({ ...item }))
  const framing = request.framing ?? (prepared.documentKind === 'document' ? 'viewport' : 'content')
  if (prepared.documentProgramReason && framing === 'viewport') return sourceProgramAssembly(request.viewport, source, prepared.documentProgramReason, diagnostics)
  const resourceWaitMs = options.resourceWaitMs ?? 10_000, timeoutMs = options.timeoutMs ?? 30_000
  if (![resourceWaitMs, timeoutMs].every(value => Number.isFinite(value) && value > 0)) throw new RangeError('Measurement liveness intervals must be positive')
  await app.whenReady()
  request.signal?.throwIfAborted()
  const isolated = session.fromPartition(`html-design-measurement-${randomUUID()}`, { cache: false })
  const allowedOrigins = new Set(request.allowedNetworkOrigins ?? [])
  for (const source of request.resourceSources ?? []) {
    if (!['image', 'media', 'stylesheet', 'font'].includes(source.usage)) continue
    try {
      const url = new URL(source.url)
      if (url.protocol === 'https:' && !url.username && !url.password) allowedOrigins.add(url.origin)
    } catch { /* Failed resource declarations do not reject the usable document. */ }
  }
  configureRestrictedSession(isolated, allowedOrigins)
  isolated.webRequest.onErrorOccurred(details => {
    const font = details.resourceType === 'font'
    diagnostics.push({ level: font ? 'info' : 'warning', code: 'html-resource-load',
      message: font ? `字体资源加载失败：${details.error}。测量采用浏览器的实际字体回退。` : `局部资源加载失败：${details.error}`,
      reference: details.url })
  })
  // CSP blocks author scripts; Electron must still evaluate the host measurement function.
  const worker = new BrowserWindow({ show: false, skipTaskbar: true, frame: false, useContentSize: true, width, height,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, backgroundThrottling: false } })
  worker.webContents.setZoomFactor(1)
  // Match the editor/player font metrics. Chromium fetches only the slices used
  // by this author document; the stylesheet stays outside the assembled source.
  const application = app.getAppPath()
  const fonts = bundledFonts ??= new BundledFontRealmResources({ rendererDirectory: path.join(application, 'dist-renderer'),
    dependencyDirectory: path.join(application, 'node_modules'), developmentOrigin: process.env.VITE_DEV_SERVER_URL || undefined })
  const fontDocument = fonts.forDocument()
  const url = `${origin}/index.html`
  isolated.protocol.handle(HTML_PREVIEW_SCHEME, async request => {
    if (request.url === url) return new Response(prepared.html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    if (request.url === stylesheet) return new Response(fontDocument.css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })
    const image = media.image(request.url)
    if (image) return new Response(image.bytes, { headers: { 'Content-Type': image.type } })
    const file = request.url.startsWith(origin + '/') && fontDocument.files.get(request.url.slice(origin.length + 1))
    const bytes = file && await fonts.read(file)
    if (bytes) return new Response(Uint8Array.from(bytes), { headers: { 'Content-Type': 'font/woff2' } })
    return new Response('Not found', { status: 404 })
  })
  hardenWebContents(worker.webContents, value => value === url)
  let timer!: ReturnType<typeof setTimeout>
  let cancel!: () => void
  let gone!: () => void
  const stopped = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(request.signal?.reason instanceof Error ? request.signal.reason : new Error('HTML design measurement cancelled'))
    gone = () => reject(new Error('HTML design measurement process exited'))
    timer = setTimeout(() => reject(new Error('HTML design measurement did not respond')), timeoutMs)
    request.signal?.addEventListener('abort', cancel, { once: true })
    worker.once('closed', gone)
    worker.webContents.once('render-process-gone', gone)
  })
  try {
    const capture = await Promise.race([stopped, (async () => {
      await worker.loadURL(url)
      request.signal?.throwIfAborted()
      // The loaded renderer has a view. Emulating before the first load can dereference
      // a missing native view; logical CSS sizing must still be independent of window/DPI rounding.
      worker.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height },
        viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: { width, height }, scale: 1 })
      if(request.layoutSlots)await worker.webContents.executeJavaScript('('+installExistingLayoutSlots.toString()+')('+JSON.stringify(request.layoutSlots)+','+JSON.stringify(media.urls)+')')
      const slideText = request.slidePage ? measuredSlideTextDiagnostics.toString() : 'undefined'
      const slideChoices = request.slidePage && !request.layoutSlots ? slideChoiceMeasurementScript(prepared) : 'undefined'
      return await worker.webContents.executeJavaScript(`(${captureHtmlDesignViewport.toString()})(${JSON.stringify(resourceWaitMs)},(${cssUsesViewport.toString()}),(${measuredHtmlKind.toString()}),(${slideText}),(${slideChoices}))`) as HtmlDesignCapture
    })()])
    if (capture.viewport.width !== width || capture.viewport.height !== height) capture.diagnostics.push({
      level: 'warning', code: 'html-design-viewport',
      message: `测量视口实际为 ${capture.viewport.width}×${capture.viewport.height}，请求为 ${width}×${height}；已保留实测几何与原始源码。`,
    })
    if (prepared.documentProgramReason && capture.programRoot) {
      const root = capture.programRoot
      // Explicit documents retain their document canvas. A fragment's fixed
      // absolute root instead uses a local carrier with a software-owned origin.
      if (prepared.documentKind !== 'fragment') delete root.localPlacement
      const candidate = { width: Math.ceil(root.width + (root.localPlacement ? 0 : root.x)), height: Math.ceil(root.height + (root.localPlacement ? 0 : root.y)) }
      worker.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: candidate,
        viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 1, viewSize: candidate, scale: 1 })
      const checked = await Promise.race([stopped, worker.webContents.executeJavaScript(`(async function(path, media) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        let node = document.body;
        for (const index of path) node = node && node.childNodes[index];
        if (!(node instanceof Element)) return undefined;
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, mediaMatches: media.map(query => matchMedia(query).matches) };
      })(${JSON.stringify(root.sourcePath)},${JSON.stringify(root.media?.map(value => value.query) ?? [])})`) as Promise<{ x: number; y: number; width: number; height: number; mediaMatches: boolean[] } | undefined>])
      confirmProgramRootSize(capture, checked)
      request.signal?.throwIfAborted()
    }
    // Do not persist temporary browser URLs in an assembly style or resource diagnostic.
    const references = Object.entries(media.urls).map(([key, value]) => [value, key.startsWith('cw-resource:') ? key : /^[a-zA-Z0-9_.-]+$/.test(key) ? `cw-resource:${key}` : key] as const)
      .sort(([left], [right]) => right.length - left.length)
    const restoreReference = (value: string): string => references.reduce((text, [url, reference]) => text.split(url).join(reference), value)
    const restoreStyles = (style: Record<string, string>) => Object.entries(style).forEach(([name, value]) => { style[name] = restoreReference(value) })
    for (const element of capture.elements) {
      const original = prepared.originalElements.get(element.sourcePath.join('/'))
      if (original) { element.attributes = original.attributes; element.sourceHtml = original.sourceHtml }
      restoreStyles(element.style)
      if (element.paintStyle) restoreStyles(element.paintStyle)
      if(element.sourceStyle)restoreStyles(element.sourceStyle)
      if(element.inheritedStyle)restoreStyles(element.inheritedStyle)
      Object.values(element.pseudoElements).forEach(restoreStyles)
    }
    restoreStyles(capture.pageStyle)
    if(capture.sourceCss)capture.sourceCss=restoreReference(capture.sourceCss)
    if (capture.supportCss) capture.supportCss = restoreReference(capture.supportCss)
    if (capture.documentData) capture.documentData = capture.documentData.map(restoreReference)
    for (const scope of capture.sourceScopes ?? []) {
      scope.html = retainedMeasurementScopeHtml(source, capture.elements[scope.index]!.sourcePath)
    }
    capture.diagnostics.unshift(...diagnostics)
    capture.diagnostics.forEach(item => { if (item.reference) item.reference = restoreReference(item.reference) })
    if(request.layoutSlots){
      const layoutMeasurements=request.layoutSlots.map(slot=>{const item=capture.elements.find(element=>element.attributes['data-layout-ref']===slot.key)
        if(!item?.frame||item.geometryIssue)throw new Error('布局引用未产生稳定二维几何：'+slot.key)
        // The capture frame is in viewport space; assembly alone later changes parent coordinates.
        return {key:slot.key,order:capture.elements.indexOf(item),frame:item.frame}
      })
      return {...sourceProgramAssembly(capture.viewport,source,'layout-only',capture.diagnostics),layoutMeasurements}
    }
    return prepared.documentProgramReason
      ? sourceProgramAssembly(capture.viewport, source, prepared.documentProgramReason, capture.diagnostics, capture)
      : assembleMeasuredHtml(capture, source, framing)
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', cancel)
    worker.removeListener('closed', gone)
    worker.webContents.removeListener('render-process-gone', gone)
    isolated.webRequest.onErrorOccurred(null)
    if (!worker.isDestroyed()) worker.destroy()
    isolated.protocol.unhandle(HTML_PREVIEW_SCHEME)
  }
}
