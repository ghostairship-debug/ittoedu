// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium, type Browser, type Frame } from 'playwright'

let browser: Browser, server: Server, address: string
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: `
    export { preparePublishedNativeComponent } from './src/player/components/runtime/SandboxComponentRuntime';
    export { ComponentRuntimeWorld } from './src/player/components/ComponentRuntimeWorld';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'TargetTransportRuntime', target: 'es2022',
    plugins: [{ name: 'raw', setup(plugin) {
      plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      plugin.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text', resolveDir: dirname(args.path) }))
    } }] })
  server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/runtime.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8')
    response.end(request.url === '/runtime.js' ? bundle.outputFiles[0]!.text
      : '<!doctype html><style>.host{width:320px;height:180px;position:relative}</style><div id="host-a" class="host"></div><div id="host-b" class="host"></div><script src="/runtime.js"></script>')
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

it('restores complete targets before updates and sends each carrier once to each content realm', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } }), errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const encoded = Buffer.from(Uint8Array.from({ length: 16389 }, (_, index) => index * 23 % 251)).toString('base64')
  const read = (frame: Frame) => frame.evaluate(() => (window as any).__targetTransportProbe.read())
  try {
    await page.goto(address)
    await page.waitForFunction(() => Boolean((window as any).TargetTransportRuntime), undefined, { timeout: 5000 })
    const initial = await page.evaluate(async encoded => {
      const api = (window as any).TargetTransportRuntime, messages: any[] = [], profiles: string[] = [], diagnostics: string[] = []
      const NativeChannel = MessageChannel
      ;(window as any).MessageChannel = class {
        port1: MessagePort; port2: MessagePort
        constructor() {
          const channel = new NativeChannel(); this.port1 = channel.port1; this.port2 = channel.port2
          const send = this.port1.postMessage.bind(this.port1)
          this.port1.postMessage = (message: any, ...rest: any[]) => {
            if (['mount', 'update', 'targets.snapshot'].includes(message.type)) messages.push({ type: message.type,
              instanceId: message.instance?.id, hasTargets: Array.isArray(message.targets),
              pooled: message.targetResourcePool?.content.includes(encoded) === true,
              expandedInTargets: JSON.stringify(message.targets)?.includes(encoded) ?? false,
              poolCopies: message.targetResourcePool?.content.filter((content: string) => content === encoded).length ?? 0 })
            send(message, ...rest as [any])
          }
        }
      }
      const code = `export default { mount({ root, scope }) {
        const read = () => ({ project: scope.target({kind:'project'}).read(), instance: scope.target({kind:'instance',instanceId:'subject'}).read() });
        const probe = window.__targetTransportProbe = { read, updates: [], mutate() {
          const values = read(); values.instance.html = 'Changed in first realm'; values.project.instances.subject.data.label = 'First realm only';
        } };
        root.textContent = 'ready';
        return { update() { probe.updates.push(read()); }, dispose() { delete window.__targetTransportProbe; } };
      } }`
      const data = (phase: string) => ({ label: phase, html: '<!doctype html><html lang="zh"><body><script>const font=atob("'
        + encoded + '");</script><p>深蓝🌊 ' + phase + '</p></body></html>' })
      const observer = (id: string) => ({ id, definitionId: 'observer', data: { phase: 0 },
        frame: { width: 320, height: 180, transform: [1, 0, 0, 1, 0, 0] } })
      const project = { schemaVersion: 11, id: 'target-transport', revision: 0, title: '初稿 中文🌊',
        definitions: { observer: { id: 'observer', role: 'content', implementation: { kind: 'source', language: 'javascript', source: code } },
          web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } },
        instances: { 'observer-a': observer('observer-a'), 'observer-b': observer('observer-b'),
          subject: { id: 'subject', definitionId: 'web', data: data('初稿') } },
        rootIds: ['observer-a', 'observer-b', 'subject'], global: { underlay: [], overlay: [] }, assets: {} }
      const resources = { assets: {}, components: {} }
      let fallbackReads = 0, world: any
      world = new api.ComponentRuntimeWorld('target-transport', { mode: 'edit', progressPersistence: false,
        report: (message: string) => diagnostics.push(message),
        resolveSource: (implementation: any, signal: AbortSignal) => api.preparePublishedNativeComponent(
          { format: 'esm', code: implementation.source, css: '', diagnostics: [] }, signal,
          { state: () => world.stateSnapshot(), targets: (profile: string) => { fallbackReads++; return world.targetSnapshots(profile) },
            targetTransport: (profile: string) => { profiles.push(profile); return world.targetSnapshotTransport(profile) }, targetChanges: true }) })
      await world.sync(project, resources)
      world.bind('observer-a', document.getElementById('host-a'))
      world.bind('observer-b', document.getElementById('host-b'))
      await world.sync(project, resources)
      ;(window as any).__targetTransportHarness = { world, project, resources, data, messages, profiles, diagnostics,
        original: project, originalJson: JSON.stringify(project), originalCarrier: JSON.stringify(world.targetSnapshotTransport('full')),
        fallbackReads: () => fallbackReads }
      return project
    }, encoded)
    await page.locator('#host-a iframe').waitFor({ state: 'attached' })
    await page.locator('#host-b iframe').waitFor({ state: 'attached' })
    const first = await (await page.locator('#host-a iframe').elementHandle())!.contentFrame()
    const second = await (await page.locator('#host-b iframe').elementHandle())!.contentFrame()
    if (!first || !second) throw new Error('Expected two live content realms')
    for (const frame of [first, second]) {
      await frame.waitForFunction(() => Boolean((window as any).__targetTransportProbe), undefined, { timeout: 5000 })
      expect(await read(frame)).toEqual({ project: initial, instance: initial.instances.subject.data })
    }

    // Both realms receive the same cached carrier through separate real MessagePorts.
    await first.evaluate(() => (window as any).__targetTransportProbe.mutate())
    expect((await read(first)).instance.html).toBe('Changed in first realm')
    expect(await read(second)).toEqual({ project: initial, instance: initial.instances.subject.data })
    const isolation = await page.evaluate(() => {
      const q = (window as any).__targetTransportHarness
      const targets = q.world.targetSnapshots(), subject = targets.find((target: any) => target.reference.kind === 'instance' && target.instanceId === 'subject')
      return { sourceUnchanged: JSON.stringify(q.original) === q.originalJson,
        carrierUnchanged: JSON.stringify(q.world.targetSnapshotTransport('full')) === q.originalCarrier,
        source: subject.value }
    })
    expect(isolation).toEqual({ sourceUnchanged: true, carrierUnchanged: true, source: initial.instances.subject.data })

    // Unchanged observer identities force the small World invalidation path, not an update fallback.
    const invalidated = await page.evaluate(async () => {
      const q = (window as any).__targetTransportHarness, from = q.messages.length
      q.project = { ...q.project, title: '通知 中文🌊', revision: 1,
        instances: { ...q.project.instances, subject: { ...q.project.instances.subject, data: q.data('通知') } } }
      await q.world.sync(q.project, q.resources)
      return { project: q.project, messages: q.messages.slice(from) }
    })
    expect(invalidated.messages.filter((message: any) => message.type === 'targets.snapshot')).toHaveLength(2)
    expect(invalidated.messages.some((message: any) => message.type === 'update')).toBe(false)
    for (const frame of [first, second]) {
      await frame.waitForFunction(() => (window as any).__targetTransportProbe.read().instance.label === '通知')
      expect(await read(frame)).toEqual({ project: invalidated.project, instance: invalidated.project.instances.subject.data })
    }

    // A same-object sync still accepts changed formal inputs, but emits no project-identity invalidation.
    // This makes the update message independently responsible for restoring its new target payload.
    const updated = await page.evaluate(async () => {
      const q = (window as any).__targetTransportHarness, from = q.messages.length
      q.project.title = '更新 中文🌊'; q.project.revision = 2
      q.project.instances.subject = { ...q.project.instances.subject, data: q.data('更新') }
      for (const id of ['observer-a', 'observer-b']) q.project.instances[id] = { ...q.project.instances[id], data: { phase: 1 } }
      await q.world.sync(q.project, q.resources)
      return { project: q.project, messages: q.messages.slice(from) }
    })
    expect(updated.messages.filter((message: any) => message.type === 'update')).toHaveLength(2)
    expect(updated.messages.some((message: any) => message.type === 'targets.snapshot')).toBe(false)
    for (const frame of [first, second]) {
      expect(await read(frame)).toEqual({ project: updated.project, instance: updated.project.instances.subject.data })
      expect(await frame.evaluate(() => (window as any).__targetTransportProbe.updates)).toEqual([
        { project: updated.project, instance: updated.project.instances.subject.data },
      ])
    }

    // Both callbacks observe this revision, but the update must reuse the snapshot already sent by the World.
    const combined = await page.evaluate(async () => {
      const q = (window as any).__targetTransportHarness, from = q.messages.length
      const instances = { ...q.project.instances, subject: { ...q.project.instances.subject, data: q.data('合并') } }
      for (const id of ['observer-a', 'observer-b']) instances[id] = { ...instances[id], data: { phase: 2 } }
      q.project = { ...q.project, title: '合并 中文🌊', revision: 3, instances }
      await q.world.sync(q.project, q.resources)
      return { project: q.project, messages: q.messages.slice(from) }
    })
    expect(combined.messages.filter((message: any) => message.type === 'targets.snapshot').map((message: any) => message.hasTargets)).toEqual([true, true])
    expect(combined.messages.filter((message: any) => message.type === 'update').map((message: any) => message.hasTargets)).toEqual([false, false])
    for (const frame of [first, second]) {
      const expected = { project: combined.project, instance: combined.project.instances.subject.data }
      expect(await read(frame)).toEqual(expected)
      expect(await frame.evaluate(() => (window as any).__targetTransportProbe.updates.at(-1))).toEqual(expected)
    }
    const result = await page.evaluate(async () => {
      const q = (window as any).__targetTransportHarness
      const result = { messages: q.messages, profiles: q.profiles, fallbackReads: q.fallbackReads(), diagnostics: q.diagnostics,
        originalUnchanged: JSON.stringify(q.original) === q.originalJson }
      await q.world.dispose()
      return { ...result, framesAfterDispose: document.querySelectorAll('iframe').length }
    })
    expect(result.messages.map((message: any) => message.type).sort()).toEqual(['mount', 'mount',
      'targets.snapshot', 'targets.snapshot', 'targets.snapshot', 'targets.snapshot', 'update', 'update', 'update', 'update'].sort())
    expect(result.messages.filter((message: any) => message.hasTargets)).toHaveLength(8)
    expect(result.messages.filter((message: any) => message.hasTargets)
      .every((message: any) => message.pooled && !message.expandedInTargets && message.poolCopies === 1)).toBe(true)
    expect(result.profiles.every((profile: string) => profile === 'full')).toBe(true)
    expect(result.fallbackReads).toBe(0)
    expect(result.originalUnchanged).toBe(true)
    expect(result.framesAfterDispose).toBe(0)
    expect(result.diagnostics).toEqual([])
    expect(errors).toEqual([])
    const output = resolve('output/runtime-first-blue-descent-20261120')
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, 'sandbox-target-transport.json'), JSON.stringify({ browser: browser.version(),
      encodedBodyCharacters: encoded.length, mountExact: true, invalidationExact: true, updateExact: true, combinedUpdateExact: true,
      realmAndHostIsolation: true, ...result, errors }, null, 2))
  } finally {
    await page.evaluate(async () => { await (window as any).__targetTransportHarness?.world.dispose() }).catch(() => {})
    await page.close()
  }
}, 30000)
