// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { makeGlb } from './fixtures/makeGlb'

function translation(bytes: Uint8Array) {
  const glb = Buffer.from(bytes)
  return JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))).nodes[1].translation
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'glb-page-'))
  const host = new DocumentHostService(path.join(root, 'journal'))
  const owner = { processId: 4, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: id => host.registry.get(id).drain(),
    readDocumentIdentity: id => host.registry.get(id).drainIdentity(),
    readOpenedSource: filename => host.readOpenedSource(filename),
    readCapturedHtmlPreviewSources: (id, html, directory) => host.readCapturedHtmlPreviewSources(id, html, directory),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 7 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(async () => { preview.dispose(); await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })
  return { root, host, preview }
}

it('uses a GLB saved in a second tab for reload, offline export and saving the already open page', async () => {
  const { root, host, preview } = await fixture()
  const entry = path.join(root, 'index.html'), file = path.join(root, 'part.glb')
  const html = '<h1>位置</h1><script>fetch("./part.glb").then(r => r.arrayBuffer())</script>'
  await Promise.all([fs.writeFile(entry, html), fs.writeFile(file, makeGlb())])
  const { documentId, epoch, revision, model, binding } = await host.open(entry)
  if (binding.kind !== 'file') throw new Error('Expected file')
  expect(translation(model.resources.assets['part.glb'])).toEqual([3, 1.25, 0])
  const reload = async () => {
    const lease = await preview.open({ type: 'html-preview.open', documentId, epoch, tabId: 'tab', expectedBindingVersion: binding.bindingVersion })
    expect(lease.localModels).toEqual([{ name: 'part.glb', path: file }])
    expect((await preview.handleProtocolRequest(new Request(lease.url))).status).toBe(200)
    const response = await preview.handleProtocolRequest(new Request(new URL('./part.glb', lease.url)))
    return translation(new Uint8Array(await response.arrayBuffer()))
  }
  expect(await reload()).toEqual([3, 1.25, 0])
  const edited = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: 'change-heading', actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: html.replace('位置', '新位置') } } })
  if (edited.status !== 'applied') throw new Error('Expected an unsaved edit to the page')
  const opened = await host.artifacts.media.open(await host.artifacts.bind(file))
  await host.artifacts.media.save(opened.binding, [{ type: 'glb.move', node: 1, translation: [1, 2, 3] }])
  expect(await reload()).toEqual([1, 2, 3])
  const current = await host.captureHtmlExport({ type: 'html-document', documentId, epoch, revision: edited.revision, bindingVersion: binding.bindingVersion })
  const offline = new TextDecoder().decode(await preparePortableHtml(current, host.compilation))
  const payload = /data:model\/gltf-binary;base64,([A-Za-z0-9+/=]+)/.exec(offline)?.[1]
  expect(payload).toBeTruthy()
  expect.soft(translation(Buffer.from(payload!, 'base64'))).toEqual([1, 2, 3])
  await expect.soft(host.saveWithFact(documentId)).resolves.toMatchObject({ snapshot: { dirty: false } })
  expect(translation(await fs.readFile(file))).toEqual([1, 2, 3])
  expect(await fs.readFile(entry, 'utf8')).toContain('新位置')
})

it('lists only existing local models from the current module graph, including an unsaved script change', async () => {
  const { root, host, preview } = await fixture()
  const file = (name: string) => path.join(root, name)
  const load = (asset: string) => `fetch(new URL("${asset}", import.meta.url).href)`
  await fs.mkdir(file('models'))
  await Promise.all([
    fs.writeFile(file('index.html'), '<script type="module" src="./models/view.js"></script>'),
    fs.writeFile(file('models/view.js'), load('./part.glb')),
    fs.writeFile(file('models/part.glb'), makeGlb()),
    fs.writeFile(file('models/other.glb'), makeGlb()),
    fs.writeFile(file('models/unused.glb'), makeGlb()),
  ])
  const { documentId, epoch, binding } = await host.open(file('index.html'))
  if (binding.kind !== 'file') throw new Error('Expected file')
  const reload = () => preview.open({ type: 'html-preview.open', documentId, epoch, tabId: 'view', expectedBindingVersion: binding.bindingVersion })
  expect((await reload()).localModels).toEqual([{ name: 'models/part.glb', path: file('models/part.glb') }])
  const script = await host.open(file('models/view.js'))
  const source = [load('./other.glb'), load('./other.glb'), load('./missing.glb'),
    'fetch("https://example.invalid/models/unused.glb")', 'const name="models/part.glb"'].join(';')
  const edited = await host.internalAPI.dispatch({ documentId: script.documentId, epoch: script.epoch, baseRevision: script.revision,
    operationId: 'swap-model', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  expect(edited.status).toBe('applied')
  expect((await reload()).localModels).toEqual([{ name: 'models/other.glb', path: file('models/other.glb') }])
  await fs.unlink(file('models/other.glb'))
  expect((await reload()).localModels).toBeUndefined()
})
