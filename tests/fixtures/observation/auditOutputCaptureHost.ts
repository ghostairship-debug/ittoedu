import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { waitForCaptureFramePaint } from '../../../src/main/workbench/observation/captureFramePaint'
import { configureRestrictedSession } from '../../../src/main/security'

/** Load only the generated reader bytes in a disposable, offline Chromium session. */
export function createAuditOutputCaptureHost(bytes: Uint8Array) {
  const isolatedSession = session.fromPartition(`output-capture-audit-${randomUUID()}`, { cache: false })
  const entry = 'https://glx-reader.invalid/host.html'
  const reader = new URL('index.html', entry).href
  // Native window dimensions can round at fractional DPI. A fixed CSS frame
  // owns the requested 640 x 360 region inside a slightly larger hidden window.
  const host = '<!doctype html><body style="margin:0"><iframe width="640" height="360" style="border:0" src="index.html"></iframe>'
  configureRestrictedSession(isolatedSession, url => url === entry || url === reader)
  isolatedSession.protocol.handle('https', request => {
    const headers = { 'Content-Type': 'text/html; charset=utf-8' }
    if (request.url === entry) return new Response(host, { headers })
    if (request.url === reader) return new Response(Buffer.from(bytes), { headers })
    return new Response(null, { status: 403 })
  })
  const window = new BrowserWindow({ width: 672, height: 392, useContentSize: true, show: false, frame: false, skipTaskbar: true,
    webPreferences: { session: isolatedSession, contextIsolation: true, sandbox: true,
      nodeIntegration: false, backgroundThrottling: false } })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => { if (url !== entry) event.preventDefault() })
  return {
    window,
    async load() {
      await window.loadURL(entry)
      const contents = window.webContents
      const geometry = await contents.executeJavaScript(`(() => {
        const frame = document.querySelector('iframe')
        frame.contentWindow.reader.go('program-root')
        const page = frame.contentDocument.querySelector('section[data-page="program-root"]:not([hidden])')
        if (!page?.querySelector('iframe')?.contentDocument?.querySelector('#advance')) throw new Error('Program output missing')
        const { x, y, width, height } = page.getBoundingClientRect()
        const bounds = frame.getBoundingClientRect()
        return { cssRect: { x:bounds.x + x, y:bounds.y + y, width, height }, devicePixelRatio }
      })()`) as { cssRect: Electron.Rectangle; devicePixelRatio: number }
      await waitForCaptureFramePaint(contents.mainFrame, randomUUID())
      return geometry
    },
    async close() {
      if (!window.isDestroyed()) window.destroy()
      isolatedSession.protocol.unhandle('https')
      await isolatedSession.clearStorageData()
    },
  }
}
