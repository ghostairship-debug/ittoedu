// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { usesViteTransforms } from '../../src/main/workbench/htmlImport/viteExport'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const init = 'function init(defaults) { import.meta.env ??= defaults; return import.meta.env.MODE }'
const delayed = 'async function load() { await Promise.resolve(); import.meta.env ??= { MODE: "offline" } }'
const twoTurns = 'async function load(env = { MODE: "offline" }) { await 0; await 0; import.meta.env ??= env }'
const timer = 'async function load() { await new Promise(done => setTimeout(done, 0)); import.meta.env = { MODE:"offline" } }'
const pageConfig = 'import.meta.env ??= window.APP_ENV; export default import.meta.env.MODE'
const lateRead = 'async function read() { await 0; return import.meta.env.MODE }'
const optional = 'function start(env = { MODE: "offline" }) { import.meta.env ??= env; return import.meta.env.MODE }'
async function run(code: string, stage: string, setup = '', module = false) {
  if (code.includes('window')) {
    const page = {}
    vi.stubGlobal('window', page)
    if (setup && module) await import(/* @vite-ignore */ 'data:text/javascript;charset=utf-8,' + encodeURIComponent(setup) + '#' + stage)
    else if (setup) runInNewContext(setup, Object.assign(page, { window: page }))
  }
  return import(/* @vite-ignore */ 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code) + '#' + stage + encodeURIComponent(setup))
}

afterEach(() => { vi.unstubAllGlobals() })

it('only shares APP_ENV writes completed before an earlier module suspends', () => {
  const required = (setup: string) => usesViteTransforms(extractHtmlResources({
    html: '<script type="module">' + setup + '</script><script type="module">' + pageConfig + '</script>',
    portableData: true,
  }), 'single-file')
  expect(required('window.APP_ENV = { MODE: await window.wait }')).toBe(true)
  expect(required('window.APP_ENV = { MODE:"offline" }; await window.wait')).toBe(false)
})

it.each([
  [false, pageConfig],
  [true, 'await new Promise(done => setTimeout(() => { import.meta.env = { MODE:"offline" }; done() }, 0)); export default import.meta.env.MODE'],
  [true, 'await new Promise(done => setTimeout(() => { window.APP_ENV = { MODE:"offline" }; done() }, 0)); ' + pageConfig],
  [true, pageConfig, 'Promise.resolve().then(() => { window.APP_ENV = { MODE:"offline" } })'],
  ['dynamic', 'async function load() { throw new Error("no config") } await load().then(() => { import.meta.env = {} }).catch(() => {}); export default import.meta.env.MODE'],
  [true, 'window.APP_ENV = { MODE:"offline" }; ' + pageConfig],
  [true, 'const window = { APP_ENV: { MODE:"offline" } }; ' + pageConfig],
  [true, 'import.meta.env ??= window.APP_ENV ?? { MODE:"offline" }; export default import.meta.env.MODE'],
  [true, pageConfig, 'window.APP_ENV = { MODE:"offline" };'],
  [false, pageConfig, 'globalThis.APP_ENV = null;'],
  [false, pageConfig, 'window.APP_ENV = { MODE:"demo" }; delete window.APP_ENV;'],
  [false, pageConfig, 'if (window.location?.search) window.APP_ENV = { MODE:"demo" };'],
  [false, pageConfig, 'var APP_ENV = { MODE:"demo" }; APP_ENV = undefined;'],
  [false, pageConfig, 'window.APP_ENV = { MODE:"demo" }; window.APP_ENV = null;', 'before'],
  [true, pageConfig, 'window.APP_ENV = null; window.APP_ENV = { MODE:"offline" };'],
  [true, pageConfig, 'if (!window.APP_ENV) window.APP_ENV = { MODE:"offline" };'],
  [true, pageConfig, 'Object.assign(window, { APP_ENV: { MODE:"offline" } });'],
  [true, pageConfig, '(() => { window.APP_ENV = { MODE:"offline" } })();'],
  [true, pageConfig, 'var APP_ENV = { MODE:"offline" };'],
  [true, pageConfig, 'var APP_ENV; var APP_ENV = { MODE:"offline" };'],
  [true, pageConfig, 'APP_ENV = { MODE:"offline" }; var APP_ENV;'],
  [false, pageConfig, 'let APP_ENV = { MODE:"offline" };'],
  [false, pageConfig, 'function later() { var APP_ENV = { MODE:"offline" } }'],
  [true, pageConfig, 'window.APP_ENV = { MODE:"offline" };', 'before'],
  [false, pageConfig, 'window.APP_ENV = { MODE:"offline" };', 'after'],
  [false, pageConfig, 'var APP_ENV = { MODE:"offline" };', 'before'],
  [true, timer + ' await load().catch(() => {}); export default import.meta.env.MODE'],
  [true, timer + ' await load().finally(() => {}); export default import.meta.env.MODE'],
  [true, twoTurns + ' await load().then(() => "ready"); export default import.meta.env.MODE'],
  ['dynamic', twoTurns + ' load().then(() => "ready"); await 0; export default import.meta.env.MODE'],
  [true, timer + ' await Promise.resolve().then(load); export default import.meta.env.MODE'],
  [true, timer + ' await Promise.resolve().finally(load); export default import.meta.env.MODE'],
  ['dynamic', timer + ' await Promise.resolve().catch(load); export default import.meta.env.MODE'],
  [true, timer + ' await Promise.reject().catch(load); export default import.meta.env.MODE'],
  [true, init + ' export default init({ MODE: "offline" })'],
  [true, init + ' const defaults = { MODE: "offline" }; export default init(defaults)'],
  [true, init + ' export default init(Object.freeze({ MODE: "offline" }))'],
  [true, optional + ' export default start()'],
  [true, optional + ' const option = undefined; export default start(option)'],
  [true, optional + ' export default start(void 0)'],
  [true, optional + ' async function config() {} export default start(await config())'],
  [true, optional + ' export default start(await Promise.resolve())'],
  [false, optional + ' const undefined = null; export default start(undefined)'],
  [false, 'const undefined = null; if (import.meta.env === undefined) import.meta.env = {MODE:"offline"}; export default import.meta.env.MODE'],
  [true, init + ' const defaults = {MODE:"offline"}, alias = defaults, run = init; export default run(alias)'],
  [true, init + ' const cfg = {}, alias = cfg; alias.env = {MODE:"offline"}; export default init(cfg.env)'],
  [false, init + ' const cfg = {env:{}}, alias = cfg; alias.env = undefined; export default init(cfg.env)'],
  [false, init + ' const cfg = {env:{}}, alias = cfg; delete alias.env; export default init(cfg.env)'],
  [true, init + ' const settings = {env:{MODE:"offline"}}; export default init({...settings}.env)'],
  [false, init + ' const settings = {env:undefined}; export default init({env:{MODE:"offline"}, ...settings}.env)'],
  [true, 'function init(env){ if (!env) return; import.meta.env ??= env } init({MODE:"offline"}); export default import.meta.env.MODE'],
  [false, 'function init(env){ if (!env) return; return import.meta.env.MODE } export default init({MODE:"offline"})'],
  [true, 'function init(env){ if (!env) { return "offline" } return import.meta.env.MODE } export default init()'],
  [false, 'function render() { return import.meta.env.MODE } const start = render; export default start()'],
  [true, 'function render() { return import.meta.env.MODE } function start(render) { return render() } export default start(() => "offline")'],
  [true, 'const defaults = {MODE:"offline"}; function start(env = defaults) { const defaults = null; import.meta.env ??= env; return import.meta.env.MODE } export default start()'],
  [false, init + ' init({ MODE: "offline" }); delete import.meta.env; export default init()'],
  [false, 'function start(env) { env = undefined; import.meta.env ??= env; return import.meta.env.MODE } export default start({})'],
  [false, 'function start(env) { ({env} = env); import.meta.env ??= env; return import.meta.env.MODE } export default start({ title: "lesson" })'],
  [true, 'function start(env) { ({env} = env); import.meta.env ??= env; return import.meta.env.MODE } export default start({ env: {MODE:"offline"} })'],
  [false, 'function start(env) { [env] = []; import.meta.env ??= env; return import.meta.env.MODE } export default start({})'],
  [false, delayed + ' load(); export default import.meta.env.MODE'],
  [false, delayed + ' Promise.all([load()]); export default import.meta.env.MODE'],
  [false, delayed + ' load(); export default await import.meta.env.MODE'],
  [false, delayed + ' await Promise.resolve(); export default import.meta.env.MODE'],
  [true, delayed + ' await load(); export default import.meta.env.MODE'],
  [true, delayed + ' const ready = load(); await ready; export default import.meta.env.MODE'],
  [true, delayed + ' await Promise.all([load()]); export default import.meta.env.MODE'],
  [true, delayed + ' const ready = Promise.all([load()]); await ready; export default import.meta.env.MODE'],
  [true, delayed + ' const tasks = [load()]; await Promise.all(tasks); export default import.meta.env.MODE'],
  [true, delayed + ' await Promise.allSettled([load()]); export default import.meta.env.MODE'],
  [true, delayed + ' const p = load(); const ready = p; await ready; export default import.meta.env.MODE'],
  [true, delayed + ' load(); await Promise.resolve(); export default import.meta.env.MODE'],
  [true, delayed + ' const run = load; await run(); export default import.meta.env.MODE'],
  ['dynamic', twoTurns + ' load({ MODE: "offline" }); await 0; export default import.meta.env.MODE'],
  ['dynamic', twoTurns + ' load(); await 0; export default import.meta.env.MODE'],
  [true, twoTurns + ' load(); await 0; await 0; export default import.meta.env.MODE'],
  [true, twoTurns + ' const pending = load(); await pending; export default import.meta.env.MODE'],
  [true, twoTurns + ' const tasks = [load()]; await Promise.all(tasks); export default import.meta.env.MODE'],
  [true, twoTurns + ' load(); await Promise.all([0]); export default import.meta.env.MODE'],
  [true, twoTurns + ' async function ready() { await 0 } load(); await ready(); export default import.meta.env.MODE'],
  [true, twoTurns + ' async function ready() { return load() } await ready(); export default import.meta.env.MODE'],
  [true, 'async function load(env) { await new Promise(done => done()); import.meta.env ??= env } load({MODE:"offline"}); await Promise.resolve(); export default import.meta.env.MODE'],
  ['dynamic', 'async function load(env) { await new Promise(done => setTimeout(done, 0)); import.meta.env ??= env } load({MODE:"offline"}); await Promise.resolve(); export default import.meta.env.MODE'],
  [true, lateRead + ' const result = read(); import.meta.env = { MODE:"offline" }; export default await result'],
  [false, lateRead + ' export default await read()'],
  [true, 'async function load() { import.meta.env ??= { MODE: "offline" }; await Promise.resolve() } load(); export default import.meta.env.MODE'],
] as const)('matches native module startup on single-file export (portable=%s): %s', async (portable, code, setup: string = '', order?: string) => {
  const source = run(code, 'source' + (order ?? ''), order === 'after' ? '' : setup, !!order)
  if (portable === true) expect((await source).default).toBe('offline')
  else await expect(source).rejects.toThrow(/undefined|null/)

  const root = await mkdtemp(join(tmpdir(), 'vite-bindings-'))
  const file = join(root, 'index.html'), workspaceRoot = join(root, 'workspace')
  const host = new DocumentHostService(join(root, 'journal'))
  try {
    await mkdir(workspaceRoot)
    const prelude = setup ? (order ? '<script type="module">' : '<script>') + setup + '</script>' : ''
    const entry = '<script type="module">' + code + '</script>'
    await writeFile(file, order === 'after' ? entry + prelude : prelude + entry)
    const delivery = buildHtmlDocumentDelivery(host, await host.open(file), {
      runId: 'single-file', permission: 'workspace', workspaceRoot, boundPaths: [file],
    })
    if (portable === false) {
      await expect(delivery).rejects.toThrow(/Vite.*导出离线网页/)
      return
    }
    const { bytes, warnings } = await delivery
    const html = new TextDecoder().decode(bytes)
    const blocks = [...html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
    const injected = setup ? blocks[0][1] : ''
    const offline = run(blocks.at(-1)![1], 'delivery' + (order ?? ''), injected, !!order)
    if (portable === 'dynamic') {
      // The file must not be presented as verified when startup depends on the scheduler.
      await expect(offline).rejects.toThrow(/undefined|null/)
      expect(warnings).toContainEqual(expect.stringMatching(/import\.meta\.env.*Vite/))
    } else expect((await offline).default).toBe('offline')
  } finally {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  }
})
