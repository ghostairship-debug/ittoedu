import type { BrowserWindow } from 'electron'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import { isHtmlDocument } from '../../../shared/workbench/htmlDocumentExport'
import type { DocumentHostService } from '../DocumentHostService'
import { withIsolatedReaderWindow } from '../delivery/GlxReaderCheck'
import { prepareGlxVideo } from '../glx/GlxDelivery'
import { preparePortableHtml } from '../htmlImport/preparePortableHtml'

type VideoSourceOptions = { signal: AbortSignal; pageId?: string }

async function projectVideo(host: DocumentHostService, snapshot: DocumentSnapshot, { signal, pageId }: VideoSourceOptions) {
  const { documentId, epoch, revision, binding } = snapshot
  signal.throwIfAborted()
  if (isGlxV2Model(snapshot.model)) {
    return prepareGlxVideo(host.registry.get(documentId), snapshot, host.renderGlxOffice.bind(host), signal, pageId)
  }
  if (!isHtmlDocument(snapshot)) throw new Error('请打开 HTML 或 GLX 工程后导出视频。')
  const captured = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision,
    bindingVersion: binding.kind === 'file' ? binding.bindingVersion : null })
  if (!captured.text.trim()) throw new Error('当前 HTML 没有内容，无法生成视频。')
  const warnings: string[] = []
  const bytes = await preparePortableHtml(captured, warnings, { signal, readerProfile: 'uncompressed', video: true })
  return { html: new TextDecoder().decode(bytes), warnings, source: undefined }
}

// A simulated clock may still be stopped here. The visible reader page and
// its initial srcdoc must be mounted without advancing an authored animation.
const glxMounted = `(() => {
  const page = document.querySelector('body > section[data-page]:not([hidden])')
  return !!(window.reader && page?.getBoundingClientRect().width && !page.querySelector('template[data-frame]'))
})()`

/** Capture the live draft, never the editor window. The recorder configures
 * its physical viewport and injects the clock before calling load(). */
export async function withVideoSource<T>(host: DocumentHostService, snapshot: DocumentSnapshot, options: VideoSourceOptions,
  use: (win: BrowserWindow, load: () => Promise<void>, warnings: string[]) => Promise<T>): Promise<T> {
  const { html, warnings, source } = await projectVideo(host, snapshot, options)
  const { signal } = options
  return withIsolatedReaderWindow(html, { source, signal, video: true }, async (win, navigate, issues) => {
    // Electron needs a live renderer before the debugger can register a
    // startup script. Keep the authored entry unloaded until use calls load.
    await win.loadURL('about:blank')
    signal.throwIfAborted()
    issues.push(...warnings)
    async function load() {
      const mounted = await navigate(source ? glxMounted : '!!document.body')
      if (!mounted) throw new Error(issues[0] ?? '视频入口页未显示，请检查网页脚本和入口页。')
    }
    const result = await use(win, load, issues)
    signal.throwIfAborted()
    if (source && !await win.webContents.executeJavaScript(glxMounted))
      throw new Error('视频结束时未显示工程页面，请检查跨页导航。')
    return result
  })
}
