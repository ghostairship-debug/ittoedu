// @vitest-environment node
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { compileDelivery } from '../../src/core/delivery'
import { resolveGlxWorkflowSources } from '../../src/main/workbench/execution/creationWorkflow'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { block, page } from '../helpers/glxProgramSession'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { computeArtifactSource, delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { fileResourceMime } from '../../src/shared/document/fileResourceMime'

const encode = (text: string) => new TextEncoder().encode(text)
async function fixture(kind: 'delegation' | 'compute') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-artifact-route-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  const initial = await host.createGlx(createGlxModel({ title: 'Direct sealed group',
    files: { 'index.html': encode('<h1>保留人工标题</h1>') } }))
  const jobId = kind === 'delegation' ? 'delegate-sealed-fixture' : 'compute-sealed-fixture'
  const source = (name: string) => (kind === 'delegation' ? delegationArtifactSource : computeArtifactSource)(jobId, name)
  const imageBytes = await fs.readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const files = new Map<string, Uint8Array>([
    ['pages/experiment.html', encode('<!doctype html><html><head><link rel="stylesheet" href="../style.css"></head><body><h2>子任务实验</h2><img src="../moon.png" alt="月球"><button id="result">运行实验</button><script type="module" src="../main.js"></script></body></html>')],
    ['style.css', encode('body{margin:0;padding:20px;color:#194f68}button{padding:12px}')],
    ['main.js', encode('import {label} from "./helper.js";document.getElementById("result").onclick=()=>document.getElementById("result").textContent=label;')],
    ['helper.js', encode('export const label="sealed-helper-label-v1";')],
    ['moon.png', imageBytes],
  ])
  const artifacts = [...files].map(([name, bytes]) => ({ name, digest: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.byteLength, mimeType: fileResourceMime(name) }))
  let status = 'ready', stopped = false, readFailure: Error | undefined
  const authorized = (runId: string, requestedJob: string) => {
    if (runId !== 'owner' || requestedJob !== jobId) throw Object.assign(new Error('fixture job not authorized'), { code: 'job-not-authorized' })
  }
  const readArtifact = vi.fn(async (runId: string, requestedJob: string, name: string) => {
    authorized(runId, requestedJob)
    if (readFailure) throw readFailure
    if (status !== 'ready' || stopped) throw new Error('fixture artifact not ready')
    const artifact = artifacts.find(file => file.name === name)
    if (!artifact) throw new Error('fixture artifact not sealed')
    return { artifact, bytes: files.get(name)! }
  })
  const unused = async (): Promise<never> => { throw new Error('No generation or job mutation in this fixture') }
  const services: HostToolServices = {
    jobs: { status: async ref => {
      authorized(ref.runId, ref.jobId)
      if (ref.kind !== kind) throw new Error('fixture job kind mismatch')
      return { kind, jobId, status, terminal: true, snapshot: { jobId, status, stopped, artifacts } }
    }, wait: unused, logs: unused, cancel: unused },
    ...(kind === 'delegation'
      ? { delegation: { availability: () => ({ ready: false, reason: 'No model in fixture' }), startManaged: unused, readArtifact, cancel: unused, cancelRun: async () => undefined } }
      : { compute: { start: unused, readArtifact, cancel: unused, cancelRun: async () => undefined } }),
  }
  host.tools.configureHostServices(services)
  const current = () => host.registry.get(initial.documentId).read()
  const resolve = (name: string, runId = 'owner') => resolveGlxWorkflowSources(host.tools, runId)({ from: source(name) })
  const begin = async (runId: string) => {
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  }
  await begin('owner')
  return { root, host, initial, source, files, resolve, current, begin, readArtifact,
    setOutcome: (next: string, isStopped = false) => { status = next; stopped = isStopped },
    failRead: (error: Error | undefined) => { readFailure = error },
    close: async () => {
      await Promise.allSettled(['owner', 'stranger'].map(runId => host.tools.stop(runId)))
      await closeTestDocuments(host)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    },
  }
}

it.each(['delegation', 'compute'] as const)('inserts %s HTML directly with its sealed relative dependencies and still inserts its real image as an image', async kind => {
  const f = await fixture(kind)
  try {
    const entry = 'pages/experiment.html'
    const routed = await f.resolve(entry)
    expect(routed.pages).toMatchObject([{ path: entry }])
    expect(new Set(f.readArtifact.mock.calls.map(call => call[2]))).toEqual(new Set(f.files.keys()))
    const model = createGlxModel({ title: '实验', entry, files: routed.files })
    const input = { operationId: 'with-sealed-sources', expectedRevision: f.initial.revision,
      operations: [{ op: 'page.add', page: page('experiment', entry) },
        { op: 'block.place', block: block('moon', 'moon.png') }] }
    const applied = await f.host.tools.executeWorkflowSlides('owner', 'sealed', { name: 'project.edit', input },
      { documentId: f.initial.documentId, epoch: f.initial.epoch, revision: f.initial.revision }, modelToProjectData(model).files)
    expect(applied, JSON.stringify(applied)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    expect(f.current().undoDepth).toBe(1)
    const filename = path.join(f.root, 'delivered.glx')
    await f.host.saveGlx(f.initial.documentId, filename)
    const reopened = modelToProjectData(await readGlxModel(filename, f.host.glx(f.initial.documentId).key))
    expect(reopened.files['index.html']).toBe('<h1>保留人工标题</h1>')
    expect(reopened.files[entry]).toContain('子任务实验')
    expect(reopened.files['helper.js']).toContain('sealed-helper-label-v1')
    expect(reopened.files['style.css']).toContain('#194f68')
    expect(Buffer.from(reopened.files['moon.png'] as Uint8Array)).toEqual(f.files.get('moon.png'))
    expect(reopened.canvas.blocks).toMatchObject([{ id: 'moon', path: 'moon.png' }])
    await expect(fs.stat(path.join(f.root, entry))).rejects.toMatchObject({ code: 'ENOENT' })
    const browser = await launchTestChromium()
    try {
      const reader = await browser.newPage()
      await reader.setContent((await compileDelivery(reopened)).html)
      const target = reader.frameLocator('iframe').nth(1)
      const button = target.locator('#result')
      await button.waitFor({ state: 'attached', timeout: 3000 })
      expect(await target.locator('body').evaluate(el => getComputedStyle(el).color)).toBe('rgb(25, 79, 104)')
      expect(await target.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      await button.evaluate(el => (el as HTMLButtonElement).click())
      expect(await button.textContent()).toBe('sealed-helper-label-v1')
    } finally { await browser.close() }
  } finally { await f.close() }
}, 20000)

it.each(['delegation', 'compute'] as const)('keeps %s foreign, unknown, stopped and unreadable owners rejected without fallback writes', async kind => {
  const f = await fixture(kind)
  try {
    const before = f.current(), entry = 'pages/experiment.html'
    await f.begin('stranger')
    await expect(f.resolve(entry, 'stranger')).rejects.toThrow('not authorized')
    expect(f.readArtifact).not.toHaveBeenCalled()
    f.setOutcome('unknown')
    await expect(f.resolve(entry)).rejects.toThrow('尚未完成')
    expect(f.readArtifact).not.toHaveBeenCalled()
    f.setOutcome('ready', true)
    await expect(f.resolve(entry)).rejects.toThrow('已停止')
    expect(f.readArtifact).not.toHaveBeenCalled()
    f.setOutcome('ready')
    f.failRead(new Error('fixture media read outcome unknown'))
    await expect(f.host.tools.workflowSource('owner', f.source('moon.png'))).rejects.toThrow('fixture media read outcome unknown')
    expect(f.current()).toEqual(before)
  } finally { await f.close() }
})
