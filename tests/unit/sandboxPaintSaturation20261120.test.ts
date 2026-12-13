// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser } from 'playwright'

let browser: Browser, server: Server, address: string
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: `
    export { preparePublishedNativeComponent } from './src/player/components/runtime/SandboxComponentRuntime';
    export { webContentRealmSource } from './src/components/web/contentRealmImplementation';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'PaintRuntime', target: 'es2022',
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
    } }] })
  server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/runtime.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8')
    response.end(request.url === '/runtime.js' ? bundle.outputFiles[0]!.text : '<!doctype html><style>html,body{margin:0}#host{position:absolute;inset:0;width:640px;height:360px;pointer-events:none}#host iframe{pointer-events:auto}</style><button id="under" style="position:absolute;left:500px;top:250px">Under</button><div id="host"></div><script src="/runtime.js"></script>')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const endpoint = server.address()
  if (!endpoint || typeof endpoint === 'string') throw new Error('Expected HTTP fixture address')
  address = `http://127.0.0.1:${endpoint.port}`
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
}, 30000)
afterAll(async () => {
  await browser?.close()
  await new Promise<void>(done => server?.close(() => done()) ?? done())
})

it('stops descendant paint reads after full viewport coverage and restores transparent hit geometry', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.addInitScript(() => {
      const metrics = { styles: 0, rects: 0, styleMs: 0 }
      ;(window as any).__paintMetrics = metrics
      const style = window.getComputedStyle, rects = Element.prototype.getClientRects
      window.getComputedStyle = function(element, pseudo) {
        if (!element.classList.contains('paint-probe')) return style.call(window, element, pseudo)
        const start = performance.now()
        const result = style.call(window, element, pseudo)
        metrics.styles++; metrics.styleMs += performance.now() - start
        return result
      }
      Element.prototype.getClientRects = function() {
        if (this.classList.contains('paint-probe')) metrics.rects++
        return rects.call(this)
      }
    })
    await page.goto(address)
    await page.waitForFunction(() => Boolean((window as any).PaintRuntime), undefined, { timeout: 5000 }).catch(error => {
      throw new Error(`${String(error)}; page errors: ${errors.join('; ')}`)
    })
    await page.evaluate(async () => {
      const api = (window as any).PaintRuntime, abort = new AbortController()
      const events = new Map<string, Set<(value: unknown) => void>>()
      const scope = { instanceId: 'paint', runScopeId: 'paint-saturation', generation: 1, signal: abort.signal,
        isActive: () => !abort.signal.aborted, cleanup() {}, target: () => null,
        state: { get() {}, set() {}, subscribe: () => () => {} },
        events: { emit() {}, subscribe(name: string, listener: (value: unknown) => void) {
          const set = events.get(name) ?? new Set(); events.set(name, set); set.add(listener)
          if (name === '__runtime.activity') listener({ active: true, visible: true, playing: true })
          return () => set.delete(listener)
        } } }
      const html = '<!doctype html><html><head><style>html,body{margin:0;width:100%;height:100%}body{background:#123}#control{position:absolute;left:20px;top:20px;width:80px;height:40px}#detail{position:absolute;left:10px;top:100px;width:160px;height:100px;overflow:hidden}.paint-probe{display:block;width:80px;height:12px}</style></head><body><button id="control">Control</button><div id="detail">'
        + Array.from({ length: 300 }, (_, index) => `<span class="paint-probe">Detail ${index}</span>`).join('') + '</div></body></html>'
      const prepared = await api.preparePublishedNativeComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, abort.signal,
        { builtinKey: 'guoling.web', nativeDocument: true, state: () => ({}), targets: () => [] })
      const mounted = await prepared.implementation.mount({ root: document.getElementById('host'), scope,
        instance: { id: 'paint', definitionId: 'web', data: { html }, frame: { width: 640, height: 360, transform: [1, 0, 0, 1, 0, 0] } } })
      ;(window as any).__paintRuntime = { prepared, mounted, abort }
    })
    const frame = await (await page.locator('#host iframe').elementHandle())!.contentFrame()
    if (!frame) throw new Error('Expected live content frame')
    await expect.poll(() => page.locator('#host iframe').evaluate(element => (element as HTMLElement).style.clipPath)).toMatch(/^polygon\(/)
    const saturated = await frame.evaluate(async () => {
      const metrics = (window as any).__paintMetrics
      metrics.styles = metrics.rects = metrics.styleMs = 0
      for (let index = 0; index < 12; index++) {
        document.body.dataset.probeRevision = String(index)
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      }
      return { ...metrics }
    })
    const fullHit = await page.evaluate(() => document.elementFromPoint(520, 265)?.localName)
    await frame.evaluate(() => {
      document.body.style.background = 'transparent'
      document.getElementById('detail')!.style.display = 'none'
    })
    await expect.poll(() => page.evaluate(() => document.elementFromPoint(520, 265)?.id)).toBe('under')
    await frame.locator('#control').click()
    await frame.evaluate(() => {
      ;(window as any).__paintAnimation = document.getElementById('control')!.animate([{ opacity: .5 }, { opacity: 1 }], { duration: 100000 })
    })
    await expect.poll(() => page.evaluate(() => document.elementFromPoint(520, 265)?.localName)).toBe('iframe')
    await frame.evaluate(() => (window as any).__paintAnimation.finish())
    await expect.poll(() => page.evaluate(() => document.elementFromPoint(520, 265)?.id)).toBe('under')
    const output = resolve('output/resource-performance-20261120')
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, `paint-saturation-${process.env.RESOURCE_PERFORMANCE_VARIANT ?? 'current'}.json`), JSON.stringify({
      browser: browser.version(), descendants: 300, mutations: 12, saturated,
      fullViewportHit: fullHit, transparentHitRestored: true, animationEndHitRestored: true, errors,
    }, null, 2))
    expect(fullHit).toBe('iframe')
    expect(saturated.styles).toBe(0)
    expect(saturated.rects).toBe(0)
    expect(errors).toEqual([])
    await page.evaluate(async () => { const value = (window as any).__paintRuntime; await value.mounted.dispose(); await value.prepared.release() })
  } finally { await page.close() }
}, 30000)
