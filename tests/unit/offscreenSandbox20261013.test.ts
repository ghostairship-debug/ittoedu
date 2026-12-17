// @vitest-environment node
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { build } from 'esbuild'
import { _electron as electron } from 'playwright'
import { expect, it } from 'vitest'

let bundled: Promise<string> | undefined
async function fixture() {
  bundled ??= build({ stdin: { contents: `
    export {preparePublishedNativeComponent} from './src/player/components/runtime/SandboxComponentRuntime';
    export {prepareSandboxComponent} from './src/renderer/components/SandboxComponentImplementation';
    export {requestComponentAuthorHit} from './src/renderer/components/componentAuthorHit';
    export {resolveWebResourceBindings} from './src/components/web/resources';
    export {webRuntimeResourceAddress} from './src/components/web/resourceUrlLease';
    export {webContentRealmSource} from './src/components/web/contentRealmImplementation';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'OffscreenSandbox', target: 'es2022',
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
    } }] }).then(result => result.outputFiles[0]!.text)
  const bundle = await bundled
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/probe.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8')
    response.end(request.url === '/probe.js' ? bundle : '<!doctype html><div id="source" style="width:640px;height:360px"></div><script src="/probe.js"></script>')
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Fixture address unavailable')
  const directory = await mkdtemp(join(tmpdir(), 'offscreen-sandbox-'))
  const entry = join(directory, 'main.cjs')
  await writeFile(entry, `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, 'profile'))});app.whenReady().then(()=>new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}}).loadURL(${JSON.stringify(`http://127.0.0.1:${address.port}/`)}));`)
  const app = await electron.launch({ cwd: process.cwd(), args: [entry], timeout: 8000,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined)), ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' } })
  const page = await app.firstWindow(), errors: string[] = []
  page.setDefaultTimeout(5000); page.on('pageerror', error => errors.push(error.message))
  await page.waitForFunction(() => Boolean((window as any).OffscreenSandbox))
  await page.evaluate(() => {
    const abort = new AbortController(), events = new Map<string, Set<(value: any) => void>>()
    const q: any = { abort, events, activity: { active: true, visible: true, playing: true }, teacherCalls: 0, diagnostics: [], disposals: 0 }
    q.activityChange = (value: any) => { q.activity = value; for (const listener of events.get('__runtime.activity') ?? []) listener(value) }
    q.scope = { instanceId: 'source', runScopeId: 'offscreen-test', generation: 1, signal: abort.signal, isActive: () => !abort.signal.aborted, cleanup() {}, target: () => null,
      state: { get: () => undefined, set() {}, subscribe: () => () => {} },
      events: { emit(name: string, value: any) { if (name === 'component.diagnostic') q.diagnostics.push(value); for (const listener of events.get(name) ?? []) listener(value) },
        subscribe(name: string, listener: (value: any) => void) { const set = events.get(name) ?? new Set(); events.set(name, set); set.add(listener); if (name === '__runtime.activity') listener(q.activity); return () => set.delete(listener) } } }
    q.teacher = { read: () => ({ scenes: [{ id: 'B', title: 'B' }], zoom: 1 }), canExecute: () => true,
      execute: async () => { q.teacherCalls++; return true }, subscribe: () => () => {},
      setCollapsed() { q.teacherCalls++ }, moveBy() { q.teacherCalls++ }, setZoom() { q.teacherCalls++ }, resetView() { q.teacherCalls++ } }
    window.addEventListener('message', event => { if (event.data === 'offscreen.probe.disposed') q.disposals++ })
    ;(window as any).__offscreenSandbox = q
  })
  const close = async () => {
    await app.close(); await new Promise<void>(done => server.close(() => done()))
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error('Fixture cleanup escaped temporary directory')
    await rm(directory, { recursive: true, force: true })
  }
  return { page, errors, close }
}
async function record(name: string, value: unknown) {
  const directory = resolve('output/repair-offscreen-20261013/sandbox')
  await mkdir(directory, { recursive: true }); await writeFile(join(directory, `${name}.json`), JSON.stringify(value, null, 2))
}

it('does not mistake a redrawn same-value placeholder for static source or update its sibling', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      q.instance = { id: 'source', definitionId: 'web', data: { html: '<!doctype html><html><body>'
        + '<h1>观察记录</h1><div id="first"><strong>未完成</strong></div><div id="second"><strong>未完成</strong></div>'
        + '<button onclick="document.querySelectorAll(\'strong\').forEach(n=>n.textContent=\'未完成\')">重新观察</button></body></html>' } }
      q.spots = new Map()
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope,
        authoring: { register(spot: any) {
          const id = spot.binding?.path.findLast((step: any) => step.attributes?.id)?.attributes?.id ?? spot.initialValue
          q.spots.set(id, spot)
          return () => { if (q.spots.get(id) === spot) q.spots.delete(id) }
        } } })
    })
    const frame = f.page.frameLocator('#source iframe')
    const spot = (id: string) => f.page.evaluate(id => (window as any).__offscreenSandbox.spots.get(id), id)
    await expect.poll(async () => (await spot('first'))?.sourceRegion?.encoding).toBe('html-text')
    await frame.getByRole('button').click()
    await expect.poll(async () => (await spot('first'))?.fieldScope).toBe('authoring')
    expect((await spot('观察记录')).sourceRegion.encoding).toBe('html-text')
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, first = q.spots.get('first')
      q.instance.authoring = { records: { [first.authorKey]: { kind: 'text', binding: first.binding, overrides: { text: '先看左侧' } } } }
      await q.mounted.update(q.instance)
    })
    await frame.getByRole('button').click()
    await expect.poll(() => frame.locator('strong').allTextContents()).toEqual(['先看左侧', '未完成'])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it.each([true, false])('keeps each parsed same-caption button at its own author span when the script moves the existing nodes before inspection: %s', async movedAtStart => {
  const f = await fixture()
  try {
    const html = '<!doctype html><html><body><main>'
      + '<button value="early"><span>预约</span></button><button value="late"><span>预约</span></button>'
      + '</main><button onclick="const m=document.querySelector(\'main\');m.prepend(m.lastChild)">换序</button>'
      + (movedAtStart ? '<script>document.querySelector("main").prepend(document.querySelector("main").lastChild)</script>' : '')
      + '</body></html>'
    await f.page.evaluate(async html => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      q.instance = { id: 'source', definitionId: 'web', data: { html } }
      q.spots = new Map()
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope,
        authoring: { register(spot: any) {
          const value = spot.binding?.path.find((step: any) => step.tag === 'button')?.attributes?.value
          q.spots.set(value, spot)
          return () => { if (q.spots.get(value) === spot) q.spots.delete(value) }
        } } })
    }, html)
    const read = () => f.page.evaluate(() => (window as any).__offscreenSandbox.spots.get('late'))
    const frame = f.page.frameLocator('#source iframe')
    await expect.poll(async () => (await read())?.sourceRegion?.start).toBeDefined()
    if (!movedAtStart) {
      expect((await read()).sourceRegion.start).toBe(html.lastIndexOf('预约'))
      await frame.getByText('换序').click()
      await expect.poll(async () => (await read())?.layerPath?.at(-2).index).toBe(0)
    }
    expect(await frame.locator('main button').first().getAttribute('value')).toBe('late')
    expect((await read()).sourceRegion?.start).toBe(html.lastIndexOf('预约'))
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('filters a marquee against foreground paint rather than including the old page behind it', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      q.instance = { id: 'source', definitionId: 'web', data: { html: '<!doctype html><body>'
        + '<span style="position:absolute;left:18px;top:20px">旧标</span>'
        + '<iframe id="old" style="position:absolute;top:80px" srcdoc="<p>旧页面</p>"></iframe>'
        + '<section style="position:absolute;inset:0;background:white"><button value="late"><span>夜读</span><time>20:45</time></button></section>'
        + '<iframe id="now" style="position:absolute;top:80px;left:320px;border:0;transform-origin:0 0;transform:scale(.8)"'
        + ' srcdoc="<p>当前页面</p><button style=\'position:absolute;top:60px;left:20px;border:0;padding:0;font:20px sans-serif\'>'
        + '<span>可见边缘</span><time>20:50</time></button><p style=\'position:absolute;top:100px;left:20px;margin:0\'>遮住的内容</p>'
        + '<span style=\'position:absolute;top:30px;left:160px;font:20px sans-serif\'>两侧遮挡</span>'
        + '<div style=\'position:absolute;top:24px;left:156px;width:46px;height:40px;background:white\'></div>"></iframe>'
        + '<div style="position:absolute;left:478px;top:98px;background:white;width:48px;height:42px"></div>'
        + '<div style="position:absolute;left:320px;top:120px;background:white;width:68px;height:32px;pointer-events:none"></div>'
        + '<div style="position:absolute;left:320px;top:154px;background:white;width:150px;height:38px"></div></body>' } }
      q.spots = new Map()
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope,
        authoring: { register(spot: any) {
          q.spots.set(spot.initialValue, spot.authorKey)
          return () => q.spots.delete(spot.initialValue)
        } } })
    })
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.spots.size)).toBe(9)
    const selected = await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const hit = await api.requestComponentAuthorHit(document.getElementById('source'), { x: 0, y: 0 }, [...q.spots.values()])
      return [...q.spots.entries()].filter(([, key]) => hit.paintedKeys.includes(key)).map(([name]) => name)
    })
    expect(selected).toEqual(['夜读', '20:45', '当前页面', '可见边缘', '20:50'])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('keeps user input in the live workbook program when only a static title changes', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      q.instance = { id: 'source', definitionId: 'web', data: { html: '<!doctype html><body><h1>报名人数</h1><input>'
        + '<button onclick="this.textContent=Number(this.textContent)+1">0</button><output></output>'
        + '<script>document.querySelector("output").textContent=workbook.sheet("活动").cell("B3")</script></body>' },
        authoring: { workbookSnapshot: JSON.stringify({ name: '活动', cells: { B3: 37 } }) } }
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope,
        authoring: { register(spot: any) {
          if (spot.sourceRegion && spot.initialValue === '报名人数') q.beforeTitle = spot.authorKey
          if (spot.sourceRegion && spot.initialValue === '活动报名') q.afterTitle = spot.authorKey
          return () => {}
        } } })
    })
    const frame = f.page.frameLocator('#source iframe')
    await frame.locator('input').fill('荷叶小队')
    await frame.locator('button').click()
    expect(await frame.locator('output').textContent()).toBe('37')
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.beforeTitle)).toBeTruthy()
    const applied = await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox
      q.activityChange({ active: true, visible: true, playing: false })
      const updated = { ...q.instance, data: { html: q.instance.data.html.replace('报名人数', '活动报名') } }
      return [
        await q.mounted.tryUpdateAuthorText({ ...updated, authoring: { workbookSnapshot: q.instance.authoring.workbookSnapshot.replace('37', '38') } }),
        await q.mounted.tryUpdateAuthorText(updated),
      ]
    })
    expect(applied).toEqual([false, true])
    expect(await frame.locator('h1').textContent()).toBe('活动报名')
    expect(await frame.locator('input').inputValue()).toBe('荷叶小队')
    expect(await frame.locator('button').textContent()).toBe('1')
    expect(await frame.locator('output').textContent()).toBe('37')
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.afterTitle)).toBeTruthy()
    expect(await f.page.evaluate(() => {
      const q = (window as any).__offscreenSandbox
      return q.beforeTitle === q.afterTitle
    })).toBe(true)
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('keeps the author position when an observation asset resolves between native parsing and mount', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const ref = 'cw-resource:scene', svg = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="70" height="30"></svg>')
      let resources = { cover: location.origin + '/pending-image' }
      q.instance = { id: 'source', definitionId: 'web', data: {
        html: '<!doctype html><body><header><img class="scene" src="cw-resource:scene"></header><img id="replacement" src="cw-resource:scene">'
          + '<script>document.getElementById("replacement").src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E"</script></body>',
        resourceBindings: { [ref]: 'cover' },
      }, authoring: { records: { moved: { kind: 'image', binding: { kind: 'dom', baseline: ref,
        path: [{ tag: 'body', index: 1 }, { tag: 'header', index: 0 }, { tag: 'img', index: 0, attributes: { class: 'scene' } }] },
        overrides: { geometry: { translateY: -12 } } } } } }
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [],
          resources: () => resources, instance: (value: any) => api.resolveWebResourceBindings(value, api.webRuntimeResourceAddress),
          bootstrap: { async createComponentBootstrap({ leaseId, html }: { leaseId: string; html: string }) {
            // The parser already holds the observation URL. The resource table
            // used for the first author binding now has bytes for the same ID.
            resources = { cover: svg }
            return { leaseId, url: URL.createObjectURL(new Blob([html], { type: 'text/html' })) }
          }, async releaseComponentBootstrap() {} } })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope })
    })
    const image = f.page.frameLocator('#source iframe').locator('img.scene')
    expect(await image.evaluate(node => getComputedStyle(node).translate)).toBe('0px -12px')
    expect(await f.page.frameLocator('#source iframe').locator('#replacement').getAttribute('src')).toMatch(/^data:image\/svg\+xml,%3Csvg/)
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(70)
    const warnings = () => f.page.evaluate(() => (window as any).__offscreenSandbox.diagnostics.filter((item: any) => item.message.includes('无法唯一重绑定')))
    expect(await warnings()).toEqual([])
    await image.evaluate(node => node.setAttribute('src', 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'))
    await expect.poll(warnings).toEqual([expect.objectContaining({ authorKey: 'moved' })])
    expect(await image.evaluate(node => getComputedStyle(node).translate)).toBe('none')
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it.each([true, false])('keeps a live image bound until undo removes its author record (binary transport: %s)', async binary => {
  const f = await fixture()
  try {
    await f.page.evaluate(async binary => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const svg = (width: number) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="30"/>`)
      const ref = 'cw-resource:scene', swap = 'cw-resource:spot-replacement'
      q.resources = { cover: svg(70), replacement: svg(90) }
      q.instance = { id: 'source', definitionId: 'web', data: {
        html: '<!doctype html><body><img src="cw-resource:scene"></body>', resourceBindings: { [ref]: 'cover' },
      } }
      q.prepared = await api.prepareSandboxComponent({ format: 'esm', diagnostics: [], css: '',
        code: 'export default {mount(c){window.replacement=()=>c.resources.url("replacement");return {update(){},dispose(){}}}}' }, q.abort.signal,
      { builtinKey: 'guoling.html-program', nativeDocument: true, htmlAuthoring: true, state: () => ({}), targets: () => [],
        resources: () => q.resources, resourceTransport: binary ? () => q.resources : undefined,
        instance: (value: any) => api.resolveWebResourceBindings(value, binary ? api.webRuntimeResourceAddress : (id: string) => q.resources[id]) })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope })
      await q.mounted.update({ ...q.instance, authoring: { resourceBindings: { [swap]: 'replacement' }, records: {
        photo: { kind: 'image', binding: { kind: 'dom', baseline: ref, path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 0 }] },
          overrides: { src: swap } },
      } } })
    }, binary)
    const image = f.page.frameLocator('#source iframe').locator('img')
    expect(await image.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      const changes = (window as any).changes = [] as string[]
      new MutationObserver(() => changes.push(img.src)).observe(img, { attributes: true, attributeFilter: ['src'] })
      return img.naturalWidth
    })).toBe(90)
    await f.page.evaluate(async binary => {
      const q = (window as any).__offscreenSandbox
      // The world publishes the new asset table before updating the instance.
      delete q.resources.replacement
      q.scope.events.emit(binary ? '__runtime.resources.changed' : '__runtime.resources', q.resources)
      await q.mounted.update(q.instance)
    }, binary)
    const restored = await image.evaluate(async (img: HTMLImageElement) => {
      await img.decode()
      return { width: img.naturalWidth, changes: (window as any).changes, replacement: (window as any).replacement() }
    })
    expect(restored.width).toBe(70)
    expect(restored.changes).not.toContain('cw-resource:spot-replacement')
    expect(restored.replacement).toBeUndefined()
    expect(await f.page.evaluate(() => (window as any).__offscreenSandbox.diagnostics)).toEqual([])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('runs local form validation and submit handlers without allowing form navigation', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const root = document.getElementById('source')!
      const html = '<!doctype html><form action="https://example.invalid/visitor"><input required><button>Save</button></form>' +
        '<output></output><script>document.querySelector("form").onsubmit=e=>{if(e.target.elements[0].value==="send")return;' +
        'e.preventDefault(); document.querySelector("output").textContent=e.submitter.textContent};' +
        'document.addEventListener("securitypolicyviolation",e=>document.querySelector("output").textContent=e.effectiveDirective)</script>'
      // The opaque frame exists before the module declares its document type.
      const code = 'export default {document:"web",mount(){return {update(){},dispose(){}}}}'
      q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', code, css: '', diagnostics: [] }, q.abort.signal,
        { state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root, scope: q.scope,
        instance: { id: 'source', definitionId: 'custom', data: { html } } })
    })
    const frame = f.page.frameLocator('#source iframe')
    await frame.locator('button').click()
    expect(await frame.locator('output').textContent()).toBe('')
    await frame.locator('input').fill('name')
    await frame.locator('input').press('Enter')
    expect(await frame.locator('output').textContent()).toBe('Save')
    await frame.locator('input').fill('send')
    await frame.locator('button').click()
    await frame.getByText('form-action', { exact: true }).waitFor({ timeout: 3000 })
  } finally { await f.close() }
}, 20000)

it('keeps hidden parking out of Flow size reports and still measures a visible empty document', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      q.sizes = []; q.layoutInput = { mode: 'flow-content', inlineSize: 640 }
      const root = document.getElementById('source')!
      q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.web', nativeDocument: true, state: () => ({}), targets: () => [] })
      q.mounted = await q.prepared.implementation.mount({ root, scope: q.scope,
        instance: { id: 'source', definitionId: 'guoling.web', data: { html: '<!doctype html><html><body style="margin:0"><div id="content" style="height:80px"><input id="human" value="original"></div></body></html>' } },
        layout: { read: () => q.layoutInput, subscribe(listener: (value: any) => void) { q.layoutChanged = listener; return () => { q.layoutChanged = undefined } },
          reportSize(size: any) { q.sizes.push(size); root.style.height = size.blockSize + 'px' } } })
      q.frame = root.querySelector('iframe'); q.frameUrl = q.frame.src
    })
    const frame = await (await f.page.locator('#source iframe').elementHandle())!.contentFrame()
    if (!frame) throw new Error('Expected retained content frame')
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.sizes.at(-1)?.blockSize)).toBe(80)
    await frame.locator('#human').fill('human retained')
    await f.page.evaluate(() => {
      const q = (window as any).__offscreenSandbox, parking = document.createElement('div')
      parking.id = 'parking'; parking.hidden = true; document.body.append(parking)
      ;(parking as HTMLElement & { moveBefore(element: Element, before: Node | null): void }).moveBefore(q.frame, null)
    })
    await expect.poll(() => frame.evaluate(() => document.body.getClientRects().length)).toBe(0)
    await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; q.hiddenStart = q.sizes.length; q.layoutChanged(q.layoutInput) })
    await frame.locator('#content').evaluate(el => { (el as HTMLElement).style.height = '140px' })
    await f.page.waitForTimeout(120)
    expect(await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; return q.sizes.slice(q.hiddenStart) })).toEqual([])
    await f.page.evaluate(() => {
      const q = (window as any).__offscreenSandbox
      ;(document.getElementById('source')! as HTMLElement & { moveBefore(element: Element, before: Node | null): void }).moveBefore(q.frame, null)
    })
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.sizes.at(-1)?.blockSize)).toBe(140)
    expect(await frame.locator('#human').inputValue()).toBe('human retained')
    expect(await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; return q.frame === document.querySelector('#source iframe') && q.frame.src === q.frameUrl })).toBe(true)
    await frame.evaluate(() => { document.getElementById('content')!.style.height = '0px'; document.getElementById('human')!.style.display = 'none' })
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.sizes.at(-1)?.blockSize)).toBe(0)
    expect(await frame.evaluate(() => document.body.getClientRects().length)).toBe(1)
    await record('flow-parking-layout-20261102', { hiddenReportsRejected: true, sameWidthRestored: true, realEmptyZeroAccepted: true, inputAndFrameRetained: true, errors: f.errors })
    await f.page.evaluate(async () => { const q = (window as any).__offscreenSandbox; await q.mounted.dispose(); q.prepared.release() })
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('prepares opaque parser resource URLs once, preserves parser scripts and exposes the formal navigation promise', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8
      const paint = canvas.getContext('2d')!; paint.fillStyle = '#e24432'; paint.fillRect(0, 0, 8, 8)
      q.resources = { picture: canvas.toDataURL('image/png') }
      q.instance = { id: 'source', definitionId: 'web', data: {
        html: '<!doctype html><html><head><script>window.navigationPromiseEarly=courseNavigationReady instanceof Promise;courseNavigationReady.then(port=>window.formalNavigation=port);window.scriptImage=new Image();scriptImage.src="cw-resource:picture";</script></head><body><img id="picture" src="cw-resource:picture"><button onclick="this.textContent=\'clicked\'">click</button></body></html>',
        css: 'body{background:#fff}', resourceBindings: { 'cw-resource:picture': 'picture' },
      } }
      const nested = '<!doctype html><html><head><script>window.scriptImage=new Image();scriptImage.src="cw-resource:picture";</script></head><body><img id="picture" src="cw-resource:picture"></body></html>'
      q.instance.data.html = q.instance.data.html.replace('</body>', `<iframe id="nested" srcdoc="${nested.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe></body>`)
      q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { state: () => ({}), targets: () => [], builtinKey: 'guoling.web', nativeDocument: true, teacherController: q.teacher,
          resources: () => q.resources, instance: (value: any) => api.resolveWebResourceBindings(value, api.webRuntimeResourceAddress) })
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope, teacherController: q.teacher })
    })
    const child = f.page.frameLocator('#source iframe')
    await expect.poll(() => child.locator('#picture').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(8)
    const first = await child.locator('#picture').evaluate(async (node: HTMLImageElement) => {
      const scope = window as any
      if (!scope.scriptImage.complete) await new Promise(done => scope.scriptImage.onload = done)
      return { url: node.src, scriptUrl: scope.scriptImage.src, scriptWidth: scope.scriptImage.naturalWidth,
        marker: node.getAttribute('data-component-resource-bindings'), early: scope.navigationPromiseEarly,
        navigation: await scope.formalNavigation.execute({ type: 'scene.go', sceneId: 'B' }) }
    })
    expect(first.url).toMatch(/^blob:/); expect(first.scriptUrl).toBe(first.url); expect(first.scriptWidth).toBe(8)
    expect(first.marker).not.toContain('data:image'); expect(first.early).toBe(true); expect(first.navigation).toBe(true)
    const nested = child.frameLocator('#nested')
    await expect.poll(() => nested.locator('#picture').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(8)
    const firstNested = await nested.locator('#picture').evaluate((node: HTMLImageElement) => ({ url: node.src, scriptUrl: (window as any).scriptImage.src }))
    expect(firstNested.url).toMatch(/^blob:/); expect(firstNested.scriptUrl, JSON.stringify({ first, firstNested })).toBe(firstNested.url); expect(firstNested.url).not.toBe(first.url)
    await child.getByRole('button', { name: 'click', exact: true }).click()
    expect(await child.getByRole('button').textContent()).toBe('clicked')
    await f.page.evaluate(() => {
      const q = (window as any).__offscreenSandbox, canvas = document.createElement('canvas'); canvas.width = canvas.height = 10
      const paint = canvas.getContext('2d')!; paint.fillStyle = '#2385c4'; paint.fillRect(0, 0, 10, 10)
      q.resources = { picture: canvas.toDataURL('image/png') }
      for (const listener of q.events.get('__runtime.resources') ?? []) listener(q.resources)
    })
    await expect.poll(() => child.locator('#picture').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(10)
    await expect.poll(() => nested.locator('#picture').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(10)
    const changedNested = await nested.locator('#picture').evaluate((node: HTMLImageElement) => node.src)
    const changedRoot = await child.locator('#picture').evaluate((node: HTMLImageElement) => node.src)
    expect(changedNested).not.toBe(firstNested.url)
    expect(changedNested).not.toBe(changedRoot)
    await f.page.evaluate(async () => { const q = (window as any).__offscreenSandbox; await q.mounted.update(q.instance) })
    expect(await child.locator('#picture').evaluate((node: HTMLImageElement) => node.src)).toBe(changedRoot)
    expect(await child.getByRole('button').textContent()).toBe('clicked')
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

it('restores a Source image edit after a fresh realm when resources.url used an asset ID without token bindings', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const canvas = document.createElement('canvas'), paint = canvas.getContext('2d')!
      canvas.width = canvas.height = 8; paint.fillStyle = '#c43'; paint.fillRect(0, 0, 8, 8)
      const first = canvas.toDataURL('image/png')
      canvas.width = canvas.height = 10; paint.fillStyle = '#38c'; paint.fillRect(0, 0, 10, 10)
      q.resources = { first, picture: first, replacement: canvas.toDataURL('image/png') }; q.spots = []
      q.authoring = { register(input: any) { q.spots.push(input); return () => {} } }
      q.instance = { id: 'source', definitionId: 'source', data: {} }
      q.artifact = { format: 'esm', css: '', diagnostics: [], code: 'export default {mount({root,resources}){const image=document.createElement("img");image.id="source-image";image.src=resources.url("picture");root.append(image);return{update(){},dispose(){}}}}' }
      q.prepare = () => api.preparePublishedNativeComponent(q.artifact, q.abort.signal, { state: () => ({}), targets: () => [], resources: () => q.resources, htmlAuthoring: true })
      q.prepared = await q.prepare()
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope, authoring: q.authoring })
    })
    const child = f.page.frameLocator('#source iframe')
    await expect.poll(() => child.locator('#source-image').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(8)
    await expect.poll(() => f.page.evaluate(() => (window as any).__offscreenSandbox.spots.some((spot: any) => spot.kind === 'image'))).toBe(true)
    const baseline = await f.page.evaluate(() => (window as any).__offscreenSandbox.spots.find((spot: any) => spot.kind === 'image').binding.baseline)
    expect(baseline).toBe('picture')
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, spot = q.spots.find((spot: any) => spot.kind === 'image')
      q.instance.authoring = JSON.parse(JSON.stringify({ records: { [spot.authorKey]: { kind: 'image', binding: spot.binding, overrides: { src: 'replacement' } } } }))
      await q.mounted.dispose(); await q.prepared.release(); q.spots = []
      q.prepared = await q.prepare()
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope, authoring: q.authoring })
    })
    await expect.poll(() => child.locator('#source-image').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(10)
    // Existing supported records saved before short runtime URLs used the
    // original data URL as both baseline and resource override.
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox
      const records = JSON.parse(JSON.stringify(q.instance.authoring.records))
      const record = records[Object.keys(records)[0]]
      record.binding.baseline = q.resources.picture; record.overrides.src = q.resources.replacement
      q.instance.authoring = { records }
      await q.mounted.dispose(); await q.prepared.release(); q.spots = []
      q.prepared = await q.prepare()
      q.mounted = await q.prepared.implementation.mount({ root: document.getElementById('source'), instance: q.instance, scope: q.scope, authoring: q.authoring })
    })
    await expect.poll(() => child.locator('#source-image').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(10)
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

it('retains the Source realm across cooperative suspend/resume, replays activity during async mount, and rejects sleeping teacher commands', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const source = `export default {async mount({root,scope,teacherController}){
        const probe=window.probe={counter:7,suspends:0,resumes:0,events:[],boot:Math.random()},input=document.createElement('input');input.value='original';root.append(input);
        window.scopeAlive=()=>scope.isActive()&&!scope.signal.aborted;
        let timer;const start=()=>{timer=setInterval(()=>probe.counter++,15)};start();
        window.navigate=()=>teacherController.execute({type:'scene.go',sceneId:'B'});
        window.views=()=>{teacherController.setCollapsed(true);teacherController.moveBy(1,2);teacherController.setZoom(2);teacherController.resetView()};
        await new Promise(done=>setTimeout(done,35));
        scope.events.subscribe('__runtime.activity',value=>probe.events.push(value));
        return {update(){},async suspend(){probe.suspends++;clearInterval(timer);await new Promise(done=>setTimeout(done,10))},resume(){probe.resumes++;start()},dispose(){clearInterval(timer);parent.postMessage('offscreen.probe.disposed','*')}}}}`
      q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', code: source, css: '', diagnostics: [] }, q.abort.signal,
        { state: () => ({}), targets: () => [], instance: async (value: any) => { await new Promise(done => setTimeout(done,35)); return value } })
      q.mount = q.prepared.implementation.mount({ root: document.getElementById('source'), instance: { id: 'source', definitionId: 'custom', data: {} }, scope: q.scope, teacherController: q.teacher })
      q.activityChange({ active: false, visible: false, playing: true })
      q.mounted = await q.mount; q.frame = document.querySelector('iframe'); q.src = q.frame.src
    })
    const child = f.page.frameLocator('#source iframe')
    const paused = await child.locator('input').evaluate(() => ({ ...((window as any).probe), alive: (window as any).scopeAlive() }))
    expect(paused.suspends).toBe(1); expect(paused.resumes).toBe(0)
    expect(paused.alive).toBe(true)
    expect(paused.events).toEqual([{ active: false, visible: false, playing: true }])
    await f.page.waitForTimeout(70)
    expect(await child.locator('input').evaluate(() => (window as any).probe.counter)).toBe(paused.counter)
    expect(await child.locator('input').evaluate(async () => (window as any).navigate())).toBe(false)
    await child.locator('input').evaluate(() => (window as any).views())
    await f.page.waitForTimeout(30)
    expect(await f.page.evaluate(() => (window as any).__offscreenSandbox.teacherCalls)).toBe(0)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: true, visible: false, playing: true }))
    expect(await child.locator('input').evaluate(async () => (window as any).navigate())).toBe(true)
    expect(await child.locator('input').evaluate(() => (window as any).probe.suspends)).toBe(1)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: true, visible: true, playing: false }))
    expect(await child.locator('input').evaluate(async () => (window as any).navigate())).toBe(false)
    await child.locator('input').evaluate(() => (window as any).views())
    await f.page.waitForTimeout(20)
    expect(await f.page.evaluate(() => (window as any).__offscreenSandbox.teacherCalls)).toBe(1)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: true, visible: true, playing: true }))
    await child.locator('input').fill('human value')
    await f.page.waitForTimeout(40)
    expect(await child.locator('input').evaluate(() => (window as any).probe.counter)).toBeGreaterThan(paused.counter)
    expect(await child.locator('input').evaluate(() => (window as any).probe.resumes)).toBe(1)
    await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; q.activityChange({ active: false, visible: false, playing: true }); document.getElementById('source')!.style.visibility = 'hidden' })
    await f.page.waitForTimeout(20)
    const sleeping = await child.locator('input').evaluate(() => (window as any).probe.counter)
    await f.page.waitForTimeout(50)
    expect(await child.locator('input').evaluate(() => (window as any).probe.counter)).toBe(sleeping)
    await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; document.getElementById('source')!.style.visibility = ''; q.activityChange({ active: true, visible: true, playing: true }) })
    expect(await child.locator('input').inputValue()).toBe('human value')
    const final = await child.locator('input').evaluate(() => (window as any).probe)
    expect(final.boot).toBe(paused.boot); expect(final.suspends).toBe(2); expect(final.resumes).toBe(2)
    expect(await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; return { frame: q.frame === document.querySelector('iframe'), src: q.frame.src === q.src, aborted: q.abort.signal.aborted, diagnostics: q.diagnostics } }))
      .toEqual({ frame: true, src: true, aborted: false, diagnostics: [] })
    await record('source-cooperation', { paused, final, retainedFrame: true, retainedSrc: true, scopeAlive: true, sleepingNavigation: false,
      playbackPausedNavigation: false, sleepingViewCommands: 0, invisibleGlobalNavigation: true, errors: f.errors })
    await f.page.evaluate(async () => { const q = (window as any).__offscreenSandbox; await q.mounted.dispose(); q.prepared.release() })
    await f.page.waitForFunction(() => (window as any).__offscreenSandbox.disposals === 1)
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)

it('keeps native HTML and owned srcdoc state while publishing cooperative activity snapshots; uncooperative timers remain live', async () => {
  const f = await fixture()
  try {
    await f.page.evaluate(async () => {
      const q = (window as any).__offscreenSandbox, api = (window as any).OffscreenSandbox
      const nested = `<input value="nested original"><script>window.probe={boot:Math.random(),initialEvents:[],events:[]};window.addEventListener('__runtime.activity',event=>probe.initialEvents.push(event.detail));window.subscribeLateActivity=()=>{probe.late=window.__guolingRuntimeActivity;window.addEventListener('__runtime.activity',event=>probe.events.push(event.detail))};<\/script>`
      const html = `<!doctype html><html><body><input id="human" value="original"><iframe id="owned" srcdoc="${nested.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe><script>
        window.probe={boot:Math.random(),initialEvents:[],events:[],ticks:0,blackbox:0};let timer=setInterval(()=>probe.ticks++,15);setInterval(()=>probe.blackbox++,15);
        window.addEventListener('__runtime.activity',event=>probe.initialEvents.push(event.detail));
        const activity=value=>{probe.events.push(value);if(!(value.active&&value.visible&&value.playing)){clearInterval(timer);timer=null}else if(!timer)timer=setInterval(()=>probe.ticks++,15)};
        window.subscribeLateActivity=()=>{probe.late=window.__guolingRuntimeActivity;activity(probe.late);window.addEventListener('__runtime.activity',event=>activity(event.detail))};
      <\/script></body></html>`
      q.prepared = await api.preparePublishedNativeComponent({ format: 'esm', code: api.webContentRealmSource(), css: '', diagnostics: [] }, q.abort.signal,
        { builtinKey: 'guoling.html-program', nativeDocument: true, state: () => ({}), targets: () => [], instance: async (value: any) => { await new Promise(done => setTimeout(done,30)); return value } })
      q.mount = q.prepared.implementation.mount({ root: document.getElementById('source'), instance: { id: 'source', definitionId: 'guoling.html-program', data: { html } }, scope: q.scope })
      q.activityChange({ active: false, visible: false, playing: true })
      q.mounted = await q.mount; q.frame = document.querySelector('iframe'); q.src = q.frame.src
    })
    const child = f.page.frameLocator('#source > iframe'), nested = child.frameLocator('#owned')
    // A late subscriber starts after the real snapshot is ready in each realm;
    // parser timers and a host sleep do not establish that ordering.
    const inactive = { active: false, visible: false, playing: true }
    await expect.poll(() => child.locator('#human').evaluate(() => (window as any).__guolingRuntimeActivity)).toEqual(inactive)
    await expect.poll(() => nested.locator('input').evaluate(() => (window as any).__guolingRuntimeActivity)).toEqual(inactive)
    await expect.poll(() => child.locator('#human').evaluate(() => (window as any).probe.initialEvents)).toContainEqual(inactive)
    await expect.poll(() => nested.locator('input').evaluate(() => (window as any).probe.initialEvents)).toContainEqual(inactive)
    await child.locator('#human').evaluate(() => (window as any).subscribeLateActivity())
    await nested.locator('input').evaluate(() => (window as any).subscribeLateActivity())
    const paused = await child.locator('#human').evaluate(() => ({ ...((window as any).probe), snapshot: (window as any).__guolingRuntimeActivity,
      readonly: !Object.getOwnPropertyDescriptor(window, '__guolingRuntimeActivity')!.set }))
    expect(paused.snapshot).toEqual({ active: false, visible: false, playing: true }); expect(paused.readonly).toBe(true)
    expect(paused.late).toEqual(paused.snapshot)
    const nestedBefore = await nested.locator('input').evaluate(() => ({ ...((window as any).probe), snapshot: (window as any).__guolingRuntimeActivity }))
    expect(nestedBefore.snapshot).toEqual(paused.snapshot); expect(nestedBefore.late).toEqual(paused.snapshot)
    await f.page.waitForTimeout(55)
    const after = await child.locator('#human').evaluate(() => (window as any).probe)
    expect(after.ticks).toBe(paused.ticks); expect(after.blackbox).toBeGreaterThan(paused.blackbox)
    await child.locator('#human').evaluate(() => { const copy = (window as any).__guolingRuntimeActivity; copy.active = true })
    expect(await child.locator('#human').evaluate(() => (window as any).__guolingRuntimeActivity.active)).toBe(false)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: true, visible: true, playing: true }))
    await child.locator('#human').fill('human retained')
    await nested.locator('input').fill('nested retained')
    await expect.poll(() => nested.locator('input').evaluate(() => (window as any).probe.events))
      .toContainEqual({ active: true, visible: true, playing: true })
    await f.page.waitForTimeout(35)
    expect(await child.locator('#human').evaluate(() => (window as any).probe.ticks)).toBeGreaterThan(paused.ticks)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: false, visible: false, playing: true }))
    await f.page.waitForTimeout(25)
    await f.page.evaluate(() => (window as any).__offscreenSandbox.activityChange({ active: true, visible: true, playing: true }))
    expect(await child.locator('#human').inputValue()).toBe('human retained'); expect(await nested.locator('input').inputValue()).toBe('nested retained')
    expect(await child.locator('#human').evaluate(() => (window as any).probe.boot)).toBe(paused.boot)
    expect(await nested.locator('input').evaluate(() => (window as any).probe.boot)).toBe(nestedBefore.boot)
    expect(await f.page.evaluate(() => { const q = (window as any).__offscreenSandbox; return { frame: q.frame === document.querySelector('iframe'), src: q.frame.src === q.src, aborted: q.abort.signal.aborted, diagnostics: q.diagnostics } }))
      .toEqual({ frame: true, src: true, aborted: false, diagnostics: [] })
    await record('html-cooperation', { paused, after, nestedBefore, readonlySnapshot: true, sourceAndNestedInputsRetained: true,
      retainedFrame: true, retainedSrc: true, scopeAlive: true, blackboxHardPaused: false, errors: f.errors })
    await f.page.evaluate(async () => { const q = (window as any).__offscreenSandbox; await q.mounted.dispose(); q.prepared.release() })
    expect(f.errors).toEqual([])
  } finally { await f.close() }
}, 20000)
