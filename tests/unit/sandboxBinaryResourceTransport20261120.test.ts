// @vitest-environment node
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Frame } from 'playwright'
import { expect, it } from 'vitest'

it('prepares binary resources before an opaque parser, preserves synchronous consumers and releases both source lifecycles', async () => {
  const bundle = await build({ stdin: { contents: [
    "export { preparePublishedNativeComponent } from './src/player/components/runtime/SandboxComponentRuntime';",
    "export { createWebResourceUrlLease } from './src/components/web/resourceUrlLease';",
  ].join('\n'), resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'BinaryResourceRuntime', target: 'es2022',
  plugins: [{ name: 'existing-raw-import', setup(plugin) {
    plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
    plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
  } }] })
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/runtime.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8')
    response.end(request.url === '/runtime.js' ? bundle.outputFiles[0]!.text
      : '<!doctype html><div id="source" style="width:320px;height:180px;position:relative"></div><script src="/runtime.js"></script>')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a local fixture address')
  const installed = process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1234/chrome-win64/chrome.exe')
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ?? (installed && existsSync(installed) ? installed : undefined) })
  const initialText = 'Initial resource 中文🌊 ' + '独立字节'.repeat(2048), changedText = 'Replaced resource 中文🌊'
  try {
    const context = await browser.newContext()
    await context.addInitScript(() => {
      if (window === parent || (window as any).__binaryLeaseTrace) return
      ;(window as any).__binaryLeaseTrace = true
      const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL)
      URL.createObjectURL = object => {
        const url = create(object)
        parent.postMessage({ type: 'binary-lease.url', action: 'create', url, mime: object instanceof Blob ? object.type : '', bytes: object instanceof Blob ? object.size : 0 }, '*')
        return url
      }
      URL.revokeObjectURL = url => { revoke(url); parent.postMessage({ type: 'binary-lease.url', action: 'revoke', url }, '*') }
    })
    const page = await context.newPage(), errors: string[] = []
    page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(8000)
    await page.goto('http://127.0.0.1:' + address.port + '/')
    await page.evaluate(async initialText => {
      const api = (window as any).BinaryResourceRuntime
      const dataUrl = (text: string) => {
        const bytes = new TextEncoder().encode(text)
        return 'data:text/plain;base64,' + btoa(String.fromCharCode(...bytes))
      }
      const q: any = { messages: [], urls: [], diagnostics: [], legacyReads: [], generation: 0, dataUrl, resources: {
        text: dataUrl(initialText),
        image: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="#ff0000" d="M0 0h8v8H0z"/></svg>'),
      } }
      window.addEventListener('message', event => { if (event.data?.type === 'binary-lease.url') q.urls.push(event.data) })
      const NativeChannel = MessageChannel
      ;(window as any).MessageChannel = class {
        port1: MessagePort; port2: MessagePort
        constructor() {
          const channel = new NativeChannel(); this.port1 = channel.port1; this.port2 = channel.port2
          const send = this.port1.postMessage.bind(this.port1)
          this.port1.postMessage = (message: any, ...rest: any[]) => {
            if (['initialize-document', 'prepare', 'document', 'mount', 'update', 'resources.snapshot'].includes(message.type)) q.messages.push({
              type: message.type, generation: q.generation, hasResources: Object.hasOwn(message, 'resources'),
              resourceCount: Object.keys(message.resources ?? {}).length,
              resourceCharacters: Object.values(message.resources ?? {}).reduce((sum: number, value: any) => sum + String(value).length, 0),
              binaryCount: Object.values(message.resourceBlobs ?? {}).filter(value => value instanceof Blob).length,
              binaryNames: Object.keys(message.resourceBlobs ?? {}),
              binaryBytes: Object.values(message.resourceBlobs ?? {}).reduce((sum: number, value: any) => sum + (value instanceof Blob ? value.size : 0), 0),
              htmlCarriesResourceText: typeof message.html === 'string' && message.html.includes(q.resources.text),
              htmlCharacters: message.html?.length ?? 0,
            })
            send(message, ...rest as [any])
          }
        }
      }
      const code = [
        'export default {document:"web",mount({resources}){',
        'const read=async()=>{const url=resources.url("text");return {url,text:await (await fetch(url)).text()}};',
        'const q=window.__binaryConsumer={syncUrl:resources.url("text"),read,updates:[]};',
        'return {async update(){q.updates.push(await read())},dispose(){q.disposed=true}};',
        '}}',
      ].join('\n')
      q.mount = async (mode: boolean | 'editor-document' | 'editor-source' | 'editor-nested') => {
        const published = mode === true, editor = typeof mode === 'string', builtin = published || mode === 'editor-document' || mode === 'editor-nested'
        q.generation++; q.abort = new AbortController(); q.hostLease = api.createWebResourceUrlLease()
        const listeners = new Map<string, Set<(value: any) => void>>()
        const scope = { instanceId: 'binary-source', runScopeId: 'binary-' + q.generation, generation: q.generation,
          signal: q.abort.signal, isActive: () => !q.abort.signal.aborted, cleanup() {}, target: () => null,
          state: { get: () => null, set() {}, subscribe: () => () => undefined }, events: {
            emit(name: string, value: any) {
              if (name === 'component.diagnostic') q.diagnostics.push(value)
              for (const listener of listeners.get(name) ?? []) listener(value)
            },
            subscribe(name: string, listener: (value: any) => void) {
              const set = listeners.get(name) ?? new Set(); listeners.set(name, set); set.add(listener)
              if (name === '__runtime.activity') listener({ active: true, visible: true, playing: false })
              return () => set.delete(listener)
            },
          } }
        q.signalResources = () => scope.events.emit('__runtime.resources.changed', null)
        const html = '<!doctype html><html><head><script>'
          + 'let parentBlocked=false;try{void parent.document.body}catch{parentBlocked=true};'
          + 'window.__binaryParser={phase:' + JSON.stringify(editor ? mode : published ? 'binary' : 'ordinary') + ',readyState:document.readyState,parentBlocked,textUrl:"guoling-resource:text"};'
          + 'window.__binaryParserFetch=fetch("guoling-resource:text").then(r=>r.text());'
          + '</script></head><body><img id="picture" src="guoling-resource:image" width="48" height="32">'
          + '<div id="theme-swatch" style="width:8px;height:8px"></div><script>'
          + 'window.__binaryParser.themeAtParse=getComputedStyle(document.getElementById("theme-swatch")).backgroundImage;'
          + '</script>' + (mode === 'editor-nested' ? '<iframe title="nested" srcdoc=\'<img id="nested-picture" src="guoling-resource:image">\'></iframe>' : '') + '</body></html>'
        q.instance = { id: 'binary-source', definitionId: builtin ? 'guoling.web' : 'ordinary-source',
          data: { html, phase: 0 }, frame: { width: 320, height: 180, transform: [1, 0, 0, 1, 0, 0] } }
        const theme = () => '#theme-swatch{background-image:url("guoling-resource:image")}'
        const transport = () => { q.hostLease.update(q.resources); return q.hostLease.transport() }
        q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', diagnostics: [], code, css: '' }, q.abort.signal, {
          state: () => ({}), targets: () => [], resources: () => { q.legacyReads.push(q.generation); return q.resources },
          themeCss: theme,
          ...(builtin ? { builtinKey: 'guoling.web' } : {}),
          ...(published ? { nativeDocument: true, resourceBlobs: transport } : {}),
          ...(editor ? { htmlAuthoring: true, resourceTransport: transport, resourceThemeCss: theme } : {}),
        })
        q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope })
      }
      q.update = async (phase: number) => {
        q.instance = { ...q.instance, data: { ...q.instance.data, phase } }
        await q.mounted.update(q.instance)
      }
      q.dispose = async () => { await q.mounted?.dispose(); q.prepared?.release(); q.abort?.abort(); q.hostLease?.release() }
      ;(window as any).__binaryResourceHarness = q
      await q.mount(true)
    }, initialText)
    const contentFrame = async (): Promise<Frame> => {
      const handle = await page.locator('#source iframe').elementHandle(), frame = await handle?.contentFrame()
      if (!frame) throw new Error('Expected the live opaque content iframe')
      return frame
    }
    const read = (frame: Frame) => frame.evaluate(async () => {
      const image = document.getElementById('picture') as HTMLImageElement
      await image.decode()
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0, 1, 1)
      return { parser: (window as any).__binaryParser, parserText: await (window as any).__binaryParserFetch,
        consumer: await (window as any).__binaryConsumer.read(), syncUrl: (window as any).__binaryConsumer.syncUrl,
        imageUrl: image.src, imageBytes: (await (await fetch(image.src)).arrayBuffer()).byteLength,
        rgba: [...context.getImageData(0, 0, 1, 1).data] }
    })
    const readTheme = (frame: Frame) => frame.evaluate(async () => {
      const css = getComputedStyle(document.getElementById('theme-swatch')!).backgroundImage
      const url = css.match(/url\(["']?([^"')]+)["']?\)/)?.[1]
      if (!url) throw new Error('Theme resource was not projected into CSS')
      const svg = await (await fetch(url)).text(), image = new Image()
      image.src = url; await image.decode()
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0, 1, 1)
      return { url, svg, rgba: [...context.getImageData(0, 0, 1, 1).data] }
    })
    const binary = await contentFrame(), before = await read(binary)
    const initialTheme = await readTheme(binary)
    expect(await page.locator('#source iframe').getAttribute('sandbox')).toBe('allow-scripts allow-forms')
    expect(before.parser).toMatchObject({ phase: 'binary', readyState: 'loading', parentBlocked: true })
    expect(before.parser.textUrl).toMatch(/^blob:null\//)
    expect(before.syncUrl).toBe(before.consumer.url)
    expect(before.parserText).toBe(initialText); expect(before.consumer.text).toBe(initialText)
    expect(before.rgba).toEqual([255, 0, 0, 255]); expect(before.imageBytes).toBeGreaterThan(0)
    expect(before.imageUrl).toMatch(/^blob:null\//)
    expect(initialTheme.url).toMatch(/^blob:null\//)
    expect(before.parser.themeAtParse).toContain(initialTheme.url)
    expect(initialTheme.svg).toContain('fill="#ff0000"')
    expect(initialTheme.rgba).toEqual([255, 0, 0, 255])
    const initialized = await page.evaluate(() => (window as any).__binaryResourceHarness.messages)
    expect(initialized.filter((value: any) => value.type === 'initialize-document')).toHaveLength(1)
    expect(initialized.find((value: any) => value.type === 'initialize-document')).toMatchObject({
      hasResources: false, binaryCount: 2, htmlCarriesResourceText: false,
    })
    expect(initialized.filter((value: any) => ['prepare', 'mount'].includes(value.type)).every((value: any) => !value.hasResources && value.binaryCount === 0)).toBe(true)

    await page.evaluate(() => (window as any).__binaryResourceHarness.update(1))
    expect(await binary.evaluate(() => (window as any).__binaryConsumer.updates)).toEqual([{ url: before.consumer.url, text: initialText }])
    expect(await page.evaluate(() => (window as any).__binaryResourceHarness.messages.at(-1))).toMatchObject({ type: 'update', hasResources: false, binaryCount: 0 })

    // Existing snapshot providers may reuse a mutable dictionary. Observe its
    // next content version without discarding old addresses already held by code.
    await page.evaluate(async changedText => {
      const q = (window as any).__binaryResourceHarness
      q.resources.text = q.dataUrl(changedText)
      q.resources.image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="#0000ff" d="M0 0h8v8H0z"/></svg>')
      await q.update(2)
    }, changedText)
    const changed = await binary.evaluate(async () => ({
      current: await (window as any).__binaryConsumer.read(),
      original: await (await fetch((window as any).__binaryParser.textUrl)).text(),
      update: (window as any).__binaryConsumer.updates.at(-1),
    }))
    expect(changed.current.text).toBe(changedText); expect(changed.update).toEqual(changed.current)
    expect(changed.current.url).not.toBe(before.consumer.url); expect(changed.original).toBe(initialText)
    const updatedTheme = await readTheme(binary)
    expect(updatedTheme.url).toMatch(/^blob:null\//)
    expect(updatedTheme.url).not.toBe(initialTheme.url)
    expect(updatedTheme.svg).toContain('fill="#0000ff"')
    expect(updatedTheme.rgba).toEqual([0, 0, 255, 255])
    expect(await binary.evaluate(async url => (await fetch(url)).text(), initialTheme.url)).toContain('fill="#ff0000"')
    expect(await page.evaluate(() => (window as any).__binaryResourceHarness.messages.at(-1))).toMatchObject({ type: 'update', hasResources: true, resourceCount: 2 })
    await page.evaluate(() => (window as any).__binaryResourceHarness.update(3))
    expect(await page.evaluate(() => (window as any).__binaryResourceHarness.messages.at(-1))).toMatchObject({ type: 'update', hasResources: false })
    await page.evaluate(() => (window as any).__binaryResourceHarness.dispose())
    await expect.poll(() => page.locator('#source iframe').count()).toBe(0)
    await expect.poll(() => page.evaluate(() => {
      const entries = (window as any).__binaryResourceHarness.urls
      return entries.filter((value: any) => value.action === 'create' && ['image/svg+xml', 'text/plain'].includes(value.mime))
        .every((value: any) => entries.filter((other: any) => other.action === 'revoke' && other.url === value.url).length === 1)
    })).toBe(true)

    // Switch to an ordinary Source which requests the established late parser.
    // It must retain the old string transport and the same resource capabilities.
    await page.evaluate(() => (window as any).__binaryResourceHarness.mount(false))
    const ordinaryFrame = await contentFrame(), ordinary = await read(ordinaryFrame)
    const ordinaryTheme = await readTheme(ordinaryFrame)
    expect(ordinary.parser).toMatchObject({ phase: 'ordinary', readyState: 'loading', parentBlocked: true })
    expect(ordinary.parserText).toBe(changedText); expect(ordinary.consumer.text).toBe(changedText)
    expect(ordinary.rgba).toEqual([0, 0, 255, 255]); expect(ordinary.imageUrl).not.toBe(before.imageUrl)
    expect(ordinaryTheme.url).toMatch(/^blob:null\//)
    expect(ordinary.parser.themeAtParse).toContain(ordinaryTheme.url)
    expect(ordinaryTheme.rgba).toEqual([0, 0, 255, 255])
    const ordinaryMessages = await page.evaluate(() => (window as any).__binaryResourceHarness.messages.filter((value: any) => value.generation === 2))
    expect(ordinaryMessages.some((value: any) => value.type === 'initialize-document')).toBe(false)
    expect(ordinaryMessages.filter((value: any) => value.type === 'document')).toHaveLength(1)
    expect(ordinaryMessages.find((value: any) => value.type === 'prepare')).toMatchObject({ hasResources: true, resourceCount: 2 })
    expect(ordinaryMessages.find((value: any) => value.type === 'mount')).toMatchObject({ hasResources: false })
    await page.evaluate(() => (window as any).__binaryResourceHarness.dispose())
    await expect.poll(() => page.locator('#source iframe').count()).toBe(0)
    await expect.poll(() => page.evaluate(() => {
      const entries = (window as any).__binaryResourceHarness.urls
      return entries.filter((value: any) => value.action === 'create')
        .every((value: any) => entries.filter((other: any) => other.action === 'revoke' && other.url === value.url).length === 1)
    })).toBe(true)
    for (const [mode, initialMessage] of [['editor-document', 'initialize-document'], ['editor-source', 'prepare']] as const) {
      const generation = await page.evaluate(async mode => {
        const q = (window as any).__binaryResourceHarness
        await q.mount(mode)
        return q.generation
      }, mode)
      const frame = await contentFrame(), first = await read(frame), firstTheme = await readTheme(frame)
      expect(first.parser).toMatchObject({ phase: mode, readyState: 'loading', parentBlocked: true })
      expect(first.parserText).toBe(first.consumer.text)
      expect(first.consumer.url).toBe(first.syncUrl)
      expect(first.rgba).toEqual([0, 0, 255, 255])
      const nextText = `Changed in ${mode}`
      await page.evaluate(async text => {
        const q = (window as any).__binaryResourceHarness
        q.resources.text = q.dataUrl(text)
        q.signalResources()
        await q.update(1)
      }, nextText)
      const next = await read(frame), nextTheme = await readTheme(frame)
      expect(next.consumer.text).toBe(nextText)
      expect(next.consumer.url).not.toBe(first.consumer.url)
      expect(next.imageUrl).toBe(first.imageUrl)
      expect(nextTheme.url).toBe(firstTheme.url)
      expect(await frame.evaluate(async url => (await fetch(url)).text(), first.consumer.url)).toBe(first.consumer.text)
      const { messages, legacyReads } = await page.evaluate(generation => {
        const q = (window as any).__binaryResourceHarness
        return { messages: q.messages.filter((value: any) => value.generation === generation), legacyReads: q.legacyReads }
      }, generation)
      expect(legacyReads).not.toContain(generation)
      expect(messages.every((value: any) => !value.hasResources && !value.htmlCarriesResourceText)).toBe(true)
      expect(messages.filter((value: any) => value.binaryCount > 0).map((value: any) => [value.type, value.binaryNames])).toEqual([
        [initialMessage, ['text', 'image']], ['resources.snapshot', ['text']],
      ])
      await page.evaluate(() => (window as any).__binaryResourceHarness.dispose())
    }
    const nestedGeneration = await page.evaluate(async () => {
      const q = (window as any).__binaryResourceHarness
      await q.mount('editor-nested')
      return { generation: q.generation, legacyReads: q.legacyReads, messages: q.messages.filter((value: any) => value.generation === q.generation) }
    })
    const nested = (await contentFrame()).frameLocator('iframe[title="nested"]')
    expect(await nested.locator('#nested-picture').evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.naturalWidth })).toBe(8)
    expect(nestedGeneration.legacyReads).toContain(nestedGeneration.generation)
    expect(nestedGeneration.messages.every((value: any) => value.binaryCount === 0)).toBe(true)
    await page.evaluate(() => (window as any).__binaryResourceHarness.dispose())
    const result = await page.evaluate(() => {
      const q = (window as any).__binaryResourceHarness
      return { messages: q.messages, urlCreates: q.urls.filter((value: any) => value.action === 'create').length,
        urlRevokes: q.urls.filter((value: any) => value.action === 'revoke').length, diagnostics: q.diagnostics, framesAfterDispose: document.querySelectorAll('iframe').length }
    })
    expect(result.diagnostics).toEqual([]); expect(errors).toEqual([])
    const output = resolve('output/media-delivery-performance-20261120/web-package')
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, 'binary-resource-theme-consumer.json'), JSON.stringify({ browser: browser.version(),
      parserSynchronous: true, opaqueIsolation: true, fetchAndCanvasPreserved: true,
      initialThemeUsesChildBlob: true, themeResourceUpdateUsesNewChildBlob: true, themeFetchAndCanvasPreserved: true,
      unchangedDirectoryNotRepeated: true, mutableDirectoryUpdateObserved: true, oldUrlRetainedUntilDispose: true,
      ordinarySourceRetained: true, editorBinaryTransportAndDelta: true, ownedNestedLegacyTransport: true, ...result, errors }, null, 2))
  } finally {
    await browser.close(); await new Promise<void>(done => server.close(() => done()))
  }
}, 30000)
