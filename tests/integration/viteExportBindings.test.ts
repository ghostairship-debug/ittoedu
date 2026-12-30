// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const init = 'function init(defaults) { import.meta.env ??= defaults; return import.meta.env.MODE }'
const delayed = 'async function load() { await Promise.resolve(); import.meta.env ??= { MODE: "offline" } }'
const twoTurns = 'async function load(env = { MODE: "offline" }) { await 0; await 0; import.meta.env ??= env }'
const lateRead = 'async function read() { await 0; return import.meta.env.MODE }'
const optional = 'function start(env = { MODE: "offline" }) { import.meta.env ??= env; return import.meta.env.MODE }'
const run = (code: string, stage: string) =>
  import(/* @vite-ignore */ 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code) + '#' + stage)

it.each([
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
  [false, twoTurns + ' load({ MODE: "offline" }); await 0; export default import.meta.env.MODE'],
  [false, twoTurns + ' load(); await 0; export default import.meta.env.MODE'],
  [true, twoTurns + ' load(); await 0; await 0; export default import.meta.env.MODE'],
  [true, twoTurns + ' const pending = load(); await pending; export default import.meta.env.MODE'],
  [true, twoTurns + ' const tasks = [load()]; await Promise.all(tasks); export default import.meta.env.MODE'],
  [true, twoTurns + ' load(); await Promise.all([0]); export default import.meta.env.MODE'],
  [true, twoTurns + ' async function ready() { await 0 } load(); await ready(); export default import.meta.env.MODE'],
  [true, twoTurns + ' async function ready() { return load() } await ready(); export default import.meta.env.MODE'],
  [true, 'async function load(env) { await new Promise(done => done()); import.meta.env ??= env } load({MODE:"offline"}); await Promise.resolve(); export default import.meta.env.MODE'],
  [false, 'async function load(env) { await new Promise(done => setTimeout(done, 0)); import.meta.env ??= env } load({MODE:"offline"}); await Promise.resolve(); export default import.meta.env.MODE'],
  [true, lateRead + ' const result = read(); import.meta.env = { MODE:"offline" }; export default await result'],
  [false, lateRead + ' export default await read()'],
  [true, 'async function load() { import.meta.env ??= { MODE: "offline" }; await Promise.resolve() } load(); export default import.meta.env.MODE'],
] as const)('matches native module startup on single-file export (portable=%s): %s', async (portable, code) => {
  if (portable) expect((await run(code, 'source')).default).toBe('offline')
  else await expect(run(code, 'source')).rejects.toThrow(/undefined|null/)

  const root = await mkdtemp(join(tmpdir(), 'vite-bindings-'))
  const file = join(root, 'index.html'), workspaceRoot = join(root, 'workspace')
  const host = new DocumentHostService(join(root, 'journal'))
  try {
    await mkdir(workspaceRoot)
    await writeFile(file, '<script type="module">' + code + '</script>')
    const delivery = buildHtmlDocumentDelivery(host, await host.open(file), {
      runId: 'single-file', permission: 'workspace', workspaceRoot, boundPaths: [file],
    })
    if (!portable) {
      await expect(delivery).rejects.toThrow(/Vite.*导出离线网页/)
      return
    }
    const html = new TextDecoder().decode((await delivery).bytes)
    const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)![1]!
    expect((await run(script, 'delivery')).default).toBe('offline')
  } finally {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true })
  }
})
