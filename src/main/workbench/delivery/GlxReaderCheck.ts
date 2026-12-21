import { randomUUID } from 'node:crypto'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { GlxMediaRangeProtocol } from '../media/GlxMediaRangeProtocol'

// Exercise the generated reader API. Do not click arbitrary actions in authored content.
const checkInteraction = `(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  if (!document.body || document.readyState !== 'complete') return false
  const pages = [...document.querySelectorAll('body > section[data-page]')]
  const frames = [...document.querySelectorAll('section[data-page] iframe[data-view]')]
  if (!frames.length && !window.reader) return true
  if (!pages.length || typeof window.reader?.go !== 'function') return false
  if (frames.some(frame => !frame.srcdoc || frame.contentDocument?.readyState !== 'complete')) return false
  const current = pages.find(page => !page.hidden)
  if (!current || !current.getBoundingClientRect().width) return false
  const other = pages.find(page => page !== current)
  if (other) {
    reader.go(other.dataset.page)
    if (other.hidden || !current.hidden) return false
    reader.go(current.dataset.page)
    if (current.hidden || !other.hidden) return false
  }
  return !document.querySelector('#nextCamera') || typeof reader.camera === 'function'
})()`

/** Load the actual enhanced bytes in a short-lived sandbox. No live workbench
 * protocol, preload, cookies, filesystem or network access is granted. */
export async function checkGlxReader(html: string, { source, signal }: {
  source?: { document: DocumentSession; media: Map<string, string> }
  signal?: AbortSignal
} = {}) {
  const electron = await import('electron')
  if (!electron.app?.isReady()) throw new Error('尚未连接桌面浏览器，无法进行加载自检。')
  const { BrowserWindow, session } = electron
  signal?.throwIfAborted()
  const partition = session.fromPartition('glx-reader-' + randomUUID(), { cache: false })
  const entry = 'https://glx-reader.invalid/index.html'
  const ranges = new GlxMediaRangeProtocol()
  const granted = new Map<string, string>()
  const errors: string[] = []
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
  partition.on('will-download', event => event.preventDefault())
  partition.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: url !== entry && !granted.has(url) && !/^(?:data|blob|about):/.test(url) })
  })
  partition.protocol.handle('https', request => {
    if (request.url === entry) return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    const url = granted.get(request.url)
    if (!url) return new Response(null, { status: 403 })
    return ranges.handle(new Request(url, { headers: request.headers, method: request.method, signal: request.signal }))
  })
  let win: Electron.BrowserWindow | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    if (source) for (const [url, id] of source.media) granted.set(new URL(url, entry).href, ranges.authorize(source.document, id).url)
    win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1280, height: 720,
      webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, disableDialogs: true, webSecurity: true } })
    const contents = win.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('console-message', event => {
      if (event.level === 'error' && errors.length < 5) errors.push(event.message.slice(0, 240))
    })
    const interactionsReady = await Promise.race([
      (async () => {
        await contents.loadURL(entry)
        return await contents.executeJavaScript(checkInteraction) === true
      })(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('读者网页加载自检超时')), 15000)
        abort = () => reject(signal!.reason)
        signal?.addEventListener('abort', abort, { once: true })
      }),
    ])
    return { errors, interactionsReady }
  } finally {
    if (timeout) clearTimeout(timeout)
    if (abort) signal?.removeEventListener('abort', abort)
    if (win && !win.isDestroyed()) win.destroy()
    partition.protocol.unhandle('https')
    partition.webRequest.onBeforeRequest(null)
    ranges.close()
  }
}
