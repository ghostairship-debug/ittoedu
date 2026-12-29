import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { GlxMediaRangeProtocol } from '../media/GlxMediaRangeProtocol'

// Exercise the generated reader API. Do not click arbitrary actions in authored content.
export const checkInteraction = `(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  if (!document.body || document.readyState !== 'complete') return false
  const pages = [...document.querySelectorAll('body > section[data-page]')]
  const frames = [...document.querySelectorAll('section[data-page] :is(iframe[data-view],template[data-frame])')]
  if (!frames.length && (!pages.length || !window.reader)) return true
  if (!pages.length || typeof window.reader?.go !== 'function' || typeof reader.ready !== 'function') return false
  const active = () => pages.find(page => !page.hidden)
  async function entered() {
    // A page can advance itself in its enter handler. Follow that visit,
    // without issuing the command a second time or accepting a blank shell.
    let visit, ok
    do {
      visit = reader.ready()
      ok = await visit
    } while (visit !== reader.ready())
    const page = active()
    return ok && page && !!page.getBoundingClientRect().width && !page.querySelector('template[data-frame]') &&
      [...page.querySelectorAll('iframe[data-view]')].every(frame => frame.srcdoc && frame.contentDocument?.readyState === 'complete')
  }
  if (!await entered()) return false
  const current = active()
  const other = pages.find(page => page !== current)
  if (other) {
    reader.go(other.dataset.page)
    if (other.hidden || !current.hidden || !await entered()) return false
    if (active() !== current) {
      reader.go(current.dataset.page)
      if (current.hidden || !other.hidden || !await entered()) return false
    }
  }
  return !document.querySelector('#nextCamera') || typeof reader.camera === 'function'
})()`

type ReaderWindowOptions = {
  source?: { document: DocumentSession; media: Map<string, string> }
  signal?: AbortSignal
  parent?: BrowserWindow
  prepareAllSheets?: boolean
}

export async function checkGlxReader(html: string, options: ReaderWindowOptions = {}) {
  return withGlxReaderWindow(html, options, checkInteraction, async (_contents, ready, errors) => ({
    errors, interactionsReady: ready === true,
  }))
}

export async function withGlxReaderWindow<T>(html: string, options: ReaderWindowOptions,
  prepare: string, use: (contents: WebContents, ready: unknown, errors: string[]) => Promise<T>): Promise<T> {
  return withIsolatedReaderWindow(html, options, async (win, load, errors) => use(win.webContents, await load(prepare), errors))
}

/** Print, reader checks and video use the same offline session boundary. Video
 * needs the hidden window before navigation to set the viewport and clock. */
export async function withIsolatedReaderWindow<T>(html: string, { source, signal, parent, prepareAllSheets, video }: ReaderWindowOptions & { video?: boolean },
  use: (win: BrowserWindow, load: (prepare: string) => Promise<unknown>, errors: string[]) => Promise<T>): Promise<T> {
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
    const cancel = url !== entry && !granted.has(url) && !/^(?:data|blob|about):/.test(url)
    if (video && cancel && errors.length < 5 && !url.endsWith('/favicon.ico'))
      errors.push('视频导出无法访问外部资源：' + url.split(/[?#]/, 1)[0].slice(0, 180))
    callback({ cancel })
  })
  partition.protocol.handle('https', request => {
    if (request.url === entry) return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    const url = granted.get(request.url)
    if (!url) return new Response(null, { status: 403 })
    return ranges.handle(new Request(url, { headers: request.headers, method: request.method, signal: request.signal }))
  })
  let win: Electron.BrowserWindow | undefined
  const activeLoads = new Set<() => void>()
  try {
    if (source) for (const [url, id] of source.media) granted.set(new URL(url, entry).href, ranges.authorize(source.document, id).url)
    win = new BrowserWindow({ parent, show: false, skipTaskbar: true, width: 1280, height: 720,
      webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
        ...(video && { autoplayPolicy: 'no-user-gesture-required' as const }),
        backgroundThrottling: false, disableDialogs: true, webSecurity: true } })
    const contents = win.webContents
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('console-message', event => {
      if (event.level === 'error' && errors.length < 5) errors.push(event.message.slice(0, 240))
    })
    async function load(prepare: string) {
      signal?.throwIfAborted()
      let loadTimeout: ReturnType<typeof setTimeout> | undefined
      let loadAbort: (() => void) | undefined
      const cleanup = () => {
        if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = undefined }
        if (loadAbort) { signal?.removeEventListener('abort', loadAbort); loadAbort = undefined }
        activeLoads.delete(cleanup)
      }
      activeLoads.add(cleanup)
      try {
        const ready = await Promise.race([
          (async () => {
            await contents.loadURL(entry)
            return contents.executeJavaScript(prepare)
          })(),
          new Promise<never>((_resolve, reject) => {
            const message = video ? '视频画面加载超时，请检查网页脚本和本地资源。' : prepareAllSheets
              ? '分页准备超时。请确认网页可以离线打开，或分批导出。' : '读者网页加载自检超时'
            loadTimeout = setTimeout(() => reject(new Error(message)), prepareAllSheets || video ? 60000 : 15000)
            loadAbort = () => reject(signal!.reason)
            signal?.addEventListener('abort', loadAbort, { once: true })
          }),
        ])
        signal?.throwIfAborted()
        return ready
      } finally { cleanup() }
    }
    return await use(win, load, errors)
  } finally {
    for (const cleanup of [...activeLoads]) cleanup()
    if (win && !win.isDestroyed()) win.destroy()
    partition.protocol.unhandle('https')
    partition.webRequest.onBeforeRequest(null)
    ranges.close()
  }
}
