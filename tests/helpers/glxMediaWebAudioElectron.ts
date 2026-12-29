import { app, BrowserWindow, session } from 'electron'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DocumentSession } from '../../src/core/documents/DocumentSession'
import { editorEntryUrl, installEditorProtocol, installHtmlPreviewProtocol, registerPrivilegedSchemes, setHtmlPreviewProtocolHandler } from '../../src/main/protocols'
import { GLX_MEDIA_SCHEME, GlxMediaRangeProtocol } from '../../src/main/workbench/media/GlxMediaRangeProtocol'
import { htmlPreviewFileUrl } from '../../src/main/workbench/htmlPreview/htmlPreviewProtocol'

// Runs in the isolated test renderer. The analyser precedes the zero-gain
// output so a silent source cannot pass and no sound reaches the speakers.
async function sample(url: string) {
  const video = document.body.appendChild(document.createElement('video'))
  video.crossOrigin = 'anonymous'
  const ctx = new AudioContext()
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error('media'))
      video.src = url
    })
    const analyser = ctx.createAnalyser(), gain = ctx.createGain()
    gain.gain.value = 0
    ctx.createMediaElementSource(video).connect(analyser).connect(gain).connect(ctx.destination)
    await ctx.resume()
    await video.play()
    const samples = new Float32Array(analyser.fftSize)
    for (let i = 0; i < 75; i++) {
      await new Promise(resolve => setTimeout(resolve, 30))
      analyser.getFloatTimeDomainData(samples)
      if (samples.some(v => Math.abs(v) > .001)) return 'audible'
    }
    return 'silent'
  } catch (error) {
    if (error instanceof Error && error.message === 'media') return 'denied'
    throw error
  } finally {
    video.pause()
    video.remove()
    await ctx.close()
  }
}

async function localPage() {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html></html>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  return 'http://127.0.0.1:' + address.port + '/'
}

registerPrivilegedSchemes()
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const dev = process.env.VITE_DEV_SERVER_URL = await localPage()
  const external = await localPage()
  const partition = session.defaultSession
  const html = () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })
  installEditorProtocol(partition, html)
  installHtmlPreviewProtocol(partition)
  setHtmlPreviewProtocolHandler(async () => html())
  const media = new GlxMediaRangeProtocol()
  partition.protocol.handle(GLX_MEDIA_SCHEME, media.handle)
  const movie = readFileSync(join(__dirname, 'test.webm'))
  const grant = media.authorize({
    readMediaRef: () => ({ mime: 'video/webm', size: movie.length, chunkSize: movie.length }),
    glx: { mediaSource: () => ({ readChunk: async () => movie }) },
    subscribeVersion: () => () => {},
  } as unknown as DocumentSession, 'test.webm')
  const win = new BrowserWindow({ show: false, webPreferences: {
    backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', sandbox: true,
  } })
  const page = win.webContents
  const preview = htmlPreviewFileUrl('a'.repeat(64), 'glx.html')
  const script = '(' + sample.toString() + ')(' + JSON.stringify(grant.url) + ')'
  const results: Record<string, unknown> = {}
  const file = pathToFileURL(join(__dirname, 'dist-renderer', 'index.html')).href
  for (const [key, url] of Object.entries({ editor: editorEntryUrl(), preview, dev, file, external })) {
    await win.loadURL(url)
    if (key === 'editor') {
      await page.executeJavaScript(`new Promise(resolve => {
        const f = document.createElement('iframe')
        f.sandbox = 'allow-scripts'
        f.allow = 'autoplay'
        f.src = '${preview}'
        f.onload = () => resolve(true)
        document.body.appendChild(f)
      })`)
      results.sandbox = await page.mainFrame.frames[0]!.executeJavaScript(script, true)
      results.fetch = await page.executeJavaScript(`fetch('${grant.url}').then(() => true, () => false)`)
    }
    results[key] = await page.executeJavaScript(script, true)
  }
  grant.revoke()
  await win.loadURL(editorEntryUrl())
  results.revoked = await page.executeJavaScript(script, true)
  writeFileSync(join(__dirname, 'result.json'), JSON.stringify(results))
  win.destroy()
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
