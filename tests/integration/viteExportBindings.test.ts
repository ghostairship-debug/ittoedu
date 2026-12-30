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
const run = (code: string, stage: string) =>
  import(/* @vite-ignore */ 'data:text/javascript;charset=utf-8,' + encodeURIComponent(code) + '#' + stage)

it.each([
  [true, init + ' export default init({ MODE: "offline" })'],
  [true, init + ' const defaults = { MODE: "offline" }; export default init(defaults)'],
  [true, 'function start(env = { MODE: "offline" }) { import.meta.env ??= env; return import.meta.env.MODE } export default start()'],
  [false, init + ' init({ MODE: "offline" }); delete import.meta.env; export default init()'],
  [false, 'function start(env) { env = undefined; import.meta.env ??= env; return import.meta.env.MODE } export default start({})'],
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
  [true, 'async function load() { import.meta.env ??= { MODE: "offline" }; await Promise.resolve() } load(); export default import.meta.env.MODE'],
] as const)('matches native module startup on single-file export (portable=%s): %s', async (portable, code) => {
  if (portable) expect((await run(code, 'source')).default).toBe('offline')
  else await expect(run(code, 'source')).rejects.toThrow(/undefined/)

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
