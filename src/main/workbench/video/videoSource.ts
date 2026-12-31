import type { BrowserWindow } from 'electron'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { UserFacingError } from '../../../shared/errors'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import type { DocumentHostService } from '../DocumentHostService'
import { withIsolatedReaderWindow } from '../delivery/GlxReaderCheck'
import { htmlCaptureStatus } from '../delivery/htmlDocumentDelivery'
import { htmlSourcePaths } from '../htmlImport/exportHtmlDocument'
import { htmlNavigationPaths } from '../selectedExport'
import { prepareGlxVideo } from '../glx/GlxDelivery'
import { preparePortableHtml } from '../htmlImport/preparePortableHtml'
import { runFrameScript } from './videoClock'

type VideoSourceOptions = { signal: AbortSignal; pageId?: string }

async function projectVideo(host: DocumentHostService, snapshot: DocumentSnapshot, { signal, pageId }: VideoSourceOptions) {
  const { documentId } = snapshot
  signal.throwIfAborted()
  if (isGlxV2Model(snapshot.model)) {
    return prepareGlxVideo(host.registry.get(documentId), snapshot, host.renderGlxOffice.bind(host), signal, pageId)
  }
  return captureVideoHtml(host, snapshot, signal)
}

export async function captureVideoHtml(host: DocumentHostService, snapshot: DocumentSnapshot, signal: AbortSignal, offline = false) {
  if (!isHtmlDocument(snapshot)) throw new Error('请打开 HTML 文档。')
  const { documentId, epoch, revision, binding } = snapshot
  const captured = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
    bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
  if (!captured.text.trim()) throw new Error('当前 HTML 没有内容，无法生成视频。')
  const warnings: string[] = []
  const bytes = await preparePortableHtml(captured, warnings, { signal, readerProfile: 'uncompressed', video: !offline })
  const files = captured.closure.siblingFiles
  const entry = captured.sourcePath
  const navigationPaths = entry ? htmlNavigationPaths(entry, captured.text, files) : []
  const sourcePaths = () => htmlSourcePaths(host, captured)
  const captureStatus = () => htmlCaptureStatus(host, snapshot, files)
  return { html: new TextDecoder().decode(bytes), warnings, source: undefined, captured, captureStatus,
    sourcePaths, navigationPaths }
}

// A simulated clock may still be stopped here. The visible reader page and
// its initial srcdoc must be mounted without advancing an authored animation.
const glxMounted = `(() => {
  const page = document.querySelector('body > section[data-page]:not([hidden])')
  return !!(window.reader && page?.getBoundingClientRect().width && !page.querySelector('template[data-frame]'))
})()`

/** Capture the live draft, never the editor window. The recorder configures
 * its physical viewport and injects the clock before calling load(). */
type LoadOptions = { encoding: boolean }
type UseSource<T> = (win: BrowserWindow, load: (options?: LoadOptions) => Promise<void>, warnings: string[]) => Promise<T>
export async function withVideoSource<T>(host: DocumentHostService, snapshot: DocumentSnapshot, options: VideoSourceOptions,
  use: UseSource<T>): Promise<T> {
  return withCapturedVideo(await projectVideo(host, snapshot, options), options.signal, use)
}

export async function withCapturedVideo<T>(page: Awaited<ReturnType<typeof projectVideo>>,
  signal: AbortSignal, use: UseSource<T>): Promise<T> {
  const { html, warnings, source } = page
  return withIsolatedReaderWindow(html, { source, signal, video: true }, async (win, navigate, issues) => {
    // Electron needs a live renderer before the debugger can register a
    // startup script. Keep the authored entry unloaded until use calls load.
    await win.loadURL('about:blank')
    signal.throwIfAborted()
    issues.push(...warnings)
    async function load(options?: LoadOptions) {
      // The static parser also sees inert scripts. Require a real startup
      // exception in the entry document before stopping a movie export.
      const syntax = options?.encoding && !page.source && page.captured.closure.diagnostics.find(d => d.code === 'script-parse')
      if (syntax) await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
        source: `if (window === top) window.addEventListener('error', event => {
          if (event.isTrusted && event.error instanceof SyntaxError && event.filename === location.href)
            window[Symbol.for('guoling.export.syntaxLine')] ??= event.lineno
        })`,
      })
      const mounted = await navigate(source ? glxMounted : syntax
        ? "window[Symbol.for('guoling.export.syntaxLine')] || !!document.body" : '!!document.body')
      if (syntax && typeof mounted === 'number')
        throw new UserFacingError('视频导出失败', `网页第 ${mounted} 行脚本语法错误，未开始编码。${syntax.message}`, '请修正原稿后重新导出。')
      if (!mounted) throw new Error(issues[0] ?? '视频入口页未显示，请检查网页脚本和入口页。')
    }
    // Sampling, encoding and collecting a replacement soundtrack all wait
    // on the same renderer. A pending decode must not hold up cancellation.
    const destroy = () => { if (!win.isDestroyed()) win.destroy() }
    signal.addEventListener('abort', destroy, { once: true })
    try {
      const result = await use(win, load, issues)
      signal.throwIfAborted()
      if (source && !await runFrameScript(win.webContents, glxMounted, signal))
        throw new Error('视频结束时未显示工程页面，请检查跨页导航。')
      return result
    } catch (error) {
      signal.throwIfAborted()
      throw error
    } finally {
      signal.removeEventListener('abort', destroy)
    }
  })
}
