// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { compileDelivery } from '../../../src/core/delivery'
import { previewNavigation } from '../../../src/core/delivery/navigation'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { DocumentDeliveryService, DocumentDeliveryOutcomeUnknown } from '../../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { buildHtmlDocumentDelivery } from '../../../src/main/workbench/delivery/htmlDocumentDelivery'
import { exportGlxOriginal, exportGlxReader, prepareGlxReader } from '../../../src/main/workbench/glx/GlxDelivery'
import { DocumentSaveFailure } from '../../../src/shared/workbench/documentSave'
import { importGlxMedia } from '../../../src/main/workbench/media/glxMedia'
import { resolveExportDestination, workbenchExportWriter } from '../../../src/main/workbench/workbenchDeliveryAdapters'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'

async function fixture(html?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-delivery-'))
  const host = new DocumentHostService(path.join(root, 'host'))
  const runId = 'delivery'
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true })
  })
  const card = Buffer.from('\uFEFF<!doctype html><body>新放置的卡片</body>\r\n')
  const draft = html ? await host.internalAPI.create({ kind: 'text', source: html, resources: { assets: {}, components: {} } },
    'standalone.html') : await host.createGlx(createGlxModel({ title: '正式导出', files: {
    'index.html': Buffer.from('<body>正文</body>'), 'card.html': card, 'unused.txt': Buffer.from('无关作者原稿'),
  } }))
  const session = host.registry.get(draft.documentId)
  const writer = { ...workbenchExportWriter }
  const operations = new DocumentDeliveryOperationStore(path.join(root, 'operations'))
  const deliveries = new DocumentDeliveryService({
    documents: {
      read: id => host.registry.get(id).drain(),
      glxSession: id => host.registry.get(id),
      renderGlxOffice: (name, bytes) => host.renderGlxOffice(name, bytes),
      readRevision: (id, revision) => host.registry.get(id).readRevision(revision),
      saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations, writer,
    authorize: async ({ runId }) => {
      if (host.tools.runFileAccess(runId)?.permission !== 'workspace') throw new Error('未授权')
    },
    resolveSaveDestination: async () => undefined,
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, id => host.tools.runFileAccess(id)),
    buildHtml: (_runId, snapshot, options) => buildHtmlDocumentDelivery(host, snapshot, undefined, options),
  })
  host.tools.configureHostServices({ deliveries })
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: draft.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  return { root, host, draft, session, deliveries, writer, runId, card }
}

it('exports the live GLX project through document.export and extracts the exact original through the desktop path', async () => {
  const { root, host, draft, session, runId, card } = await fixture()
  const edit = await host.tools.execute(runId, 'edit', { name: 'project.edit', input: {
    expectedRevision: draft.revision, operationId: 'place',
    operations: [{ op: 'block.place', block: { id: 'card', pageId: 'start', path: 'card.html',
      frame: { x: 20, y: 120, w: 230, h: 120, z: 1 } } }],
  } })
  expect(edit, JSON.stringify(edit)).toMatchObject({ kind: 'read', data: { revision: draft.revision + 1 } })
  const current = session.read()
  const reader = path.join(root, 'reader.html')
  const result = await host.tools.execute(runId, 'export', { name: 'document.export', input: { format: 'html-offline', destination: 'reader.html' } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'written', path: reader, exportedRevision: current.revision } })
  const html = await fs.readFile(reader, 'utf8')
  expect(html).toContain('data-block="card"')
  expect(html).not.toMatch(/无关作者原稿|\.guoling|domTextOverrides|glx-media:/)
  expect(session.read().dirty).toBe(true)
  await fs.writeFile(reader, '手改')
  expect(await host.tools.execute(runId, 'retry', { name: 'document.export', input: { destination: 'reader.html' } }))
    .toMatchObject({ kind: 'error' })
  expect(await fs.readFile(reader, 'utf8')).toBe('手改')
  expect(await host.tools.execute(runId, 'escape', { name: 'document.export', input: { destination: '../other.html' } }))
    .toMatchObject({ kind: 'error' })
  const original = path.join(root, 'card.html')
  await expect(exportGlxOriginal(session, draft, 'card.html', original)).rejects.toThrow(/变化/)
  await expect(exportGlxOriginal(session, current, '.guoling/deck.json', original)).rejects.toThrow()
  await exportGlxOriginal(session, current, 'card.html', original)
  expect(await fs.readFile(original)).toEqual(card)
  await expect(exportGlxOriginal(session, current, 'index.html', original)).rejects.toThrow()
  expect(await fs.readFile(original)).toEqual(card)
})

it('honors explicit GLX page and program scopes through document.export without changing the draft', async () => {
  const { root, host, draft, session, runId } = await fixture()
  const edit = await host.tools.execute(runId, 'add', { name: 'project.edit', input: {
    expectedRevision: draft.revision, operationId: 'add', operations: [{ op: 'page.add', page: {
      id: 'other', path: 'card.html', title: '单独分享', width: 800, height: 600,
    } }],
  } })
  expect(edit).toMatchObject({ kind: 'read' })
  const current = session.read()
  for (const [index, scope] of [{ pageIds: ['other'] }, { programPath: 'card.html' }].entries()) {
    const destination = 'part-' + index + '.html'
    const result = await host.tools.execute(runId, 'publish-' + index, { name: 'document.export',
      input: { destination, format: 'html-offline', options: { scope } } })
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'written', exportedRevision: current.revision } })
    const html = await fs.readFile(path.join(root, destination), 'utf8')
    expect(html).toContain('新放置的卡片')
    expect(html).not.toMatch(/正文|无关作者原稿/)
  }
  expect(session.read()).toMatchObject({ revision: current.revision, dirty: true, undoDepth: current.undoDepth })
})

it('delivers a saved GLX revision despite newer edits and never substitutes it when the requested revision is missing', async () => {
  const { root, host, draft, session, runId, deliveries } = await fixture()
  await host.internalAPI.save(draft.documentId, path.join(root, 'preserved.glx'))
  const edit = await host.tools.execute(runId, 'newer', { name: 'project.edit', input: {
    expectedRevision: draft.revision, operationId: 'add-after-save',
    operations: [{ op: 'block.place', block: { id: 'later', pageId: 'start', path: 'card.html',
      frame: { x: 10, y: 10, w: 200, h: 180, z: 1 } } }],
  } })
  expect(edit).toMatchObject({ kind: 'read', data: { revision: draft.revision + 1 } })
  const input = { documentId: draft.documentId, epoch: draft.epoch, revision: session.read().revision,
    runId, format: 'html-offline' as const, expectedRevision: draft.revision, operationId: 'pinned', requestDigest: 'pinned' }
  const result = await deliveries.export({ ...input, destination: 'pinned.html' })
  expect(result).toMatchObject({ status: 'written', exportedRevision: draft.revision, currentRevision: draft.revision + 1 })
  const html = await fs.readFile(path.join(root, 'pinned.html'), 'utf8')
  expect(html).toContain('正文')
  expect(html).not.toContain('data-block="later"')
  expect(await deliveries.export({ ...input, operationId: 'missing', requestDigest: 'missing',
    expectedRevision: draft.revision + 2, destination: 'missing.html' })).toMatchObject({ status: 'rejected' })
  await expect(fs.stat(path.join(root, 'missing.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(session.read()).toMatchObject({ dirty: true, revision: draft.revision + 1 })
})

it('opens the requested state on the destination page in both editor preview and offline delivery', async () => {
  const link = `<button data-jump="copy" data-state="expanded" data-jump-when='["expanded"]'>展开详情</button>`
  const input = {
    manifest: { schemaVersion: 2 as const, projectId: 'jump', entry: 'a.html', title: '跳页', exportPolicy: 'safe' as const },
    deck: { pages: ['a', 'copy'].map(id => ({ id, path: id + '.html', title: id, width: 800, height: 600 })),
      toc: [{ pageIds: ['a', 'copy'] }] },
    canvas: { blocks: [], cameras: [], states: [
      { id: 'locked', pageId: 'a', name: '待选', initial: true },
      { id: 'expanded', pageId: 'a', name: '原始页状态' },
      { id: 'compact', pageId: 'copy', name: '初态', initial: true },
      { id: 'copy:expanded', sourceIds: ['expanded'], pageId: 'copy', name: '展开' },
    ] },
    bindings: { links: [] }, files: { 'a.html': link, 'copy.html': '<p>详情</p>' },
  }
  const { html } = await compileDelivery(input)
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3000)
    await page.setContent(html)
    await page.frameLocator('[data-page="a"] iframe').getByText('展开详情').click()
    expect(await page.locator('section:not([hidden])').getAttribute('data-state')).toBe('locked')
    await page.evaluate(() => Reflect.get(window, 'reader').state('expanded'))
    await page.frameLocator('[data-page="a"] iframe').getByText('展开详情').click()
    expect(await page.locator('section:not([hidden])').getAttribute('data-state')).toBe('copy:expanded')
    await page.setContent(link + '<script>window.onmessage = e => document.title = e.data.when.join() + "/" + e.data.stateId;' +
      previewNavigation(input, 'a') + '</script>')
    await page.getByText('展开详情').click()
    await page.waitForFunction(() => document.title === 'expanded/copy:expanded')
  } finally { await browser.close() }
})

it('renders text originals and warns about network resources without treating ordinary links as dependencies', async () => {
  const input = {
    manifest: { schemaVersion: 2 as const, projectId: 'text', entry: 'index.md', title: '文字原件' },
    deck: { pages: [{ id: 'p', path: 'index.md', title: '正文', width: 1280, height: 720 }], toc: [{ pageIds: ['p'] }] },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { 'index.md': '# 标题\n\n公式 $x^2$ 和 [资料](https://example.invalid/page)' },
  }
  const markdown = await compileDelivery(input)
  expect(markdown.html).toContain('<h1>标题</h1>')
  expect(markdown.html).toContain('<math')
  expect(markdown.diagnostics).toEqual([])
  const remote = await compileDelivery({ ...input, files: { ...input.files, 'data.txt': '<script>alert(1)</script>',
    'card.html': '<script src="https://example.invalid/click.js"></script>' },
    canvas: { ...input.canvas, blocks: ['data.txt', 'card.html'].map((path, z) => ({
      id: 'b' + z, pageId: 'p', path, frame: { x: z * 100, y: 0, w: 100, h: 100, z },
    })) } })
  expect(remote.diagnostics).toEqual([expect.stringContaining('example.invalid')])
  expect(remote.html).toContain('&lt;script&gt;')
})

it('honors document.export readerProfile for a standalone HTML without changing its source', async () => {
  const source = '<!--author-only--><body>独立网页<script>window.result = 17</script></body>'
  const { root, host, session, runId } = await fixture(source)
  const result = await host.tools.execute(runId, 'reader', { name: 'document.export', input: {
    destination: 'output.html', format: 'html-offline', options: { readerProfile: 'enhanced' },
  } })
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'written', warnings: [expect.stringContaining('已回退安全档')] } })
  const html = await fs.readFile(path.join(root, 'output.html'), 'utf8')
  expect(html).toContain('独立网页')
  expect(html).not.toContain('author-only')
  expect(session.read().model).toMatchObject({ source })
})

it('publishes only selected media, rolls back failed HTML and reconciles a streamed ZIP without rewriting it', async () => {
  const { root, draft, session, deliveries, writer, runId } = await fixture()
  const source = path.join(root, '测试.mp4'), bytes = Buffer.alloc(131073, 27)
  await fs.writeFile(source, bytes)
  const current = await importGlxMedia(session, source, { epoch: draft.epoch, baseRevision: draft.revision, pageId: 'start' })
  const filename = path.join(root, 'reader.html')
  const published = await exportGlxReader(session, current, filename, {})
  expect(published.mediaPaths).toHaveLength(1)
  expect(await fs.readFile(published.mediaPaths[0]!)).toEqual(bytes)
  expect(await fs.readFile(filename, 'utf8')).toContain(path.relative(root, published.mediaPaths[0]!).split(path.sep).join('/'))
  await expect(exportGlxReader(session, current, filename, {})).rejects.toThrow()
  const request = { runId, operationId: 'zip', requestDigest: 'zip', format: 'web-package' as const, destination: 'reader.zip',
    documentId: current.documentId, epoch: current.epoch, revision: current.revision }
  let publications = 0
  writer.writeStream = async (...args) => {
    publications++
    await workbenchExportWriter.writeStream(...args)
    throw new Error('已发布但丢失回执')
  }
  await expect(deliveries.export(request)).rejects.toBeInstanceOf(DocumentDeliveryOutcomeUnknown)
  expect(await deliveries.export(request)).toMatchObject({ status: 'written', path: path.join(root, 'reader.zip') })
  expect(publications).toBe(1)
  expect((await fs.readdir(root)).filter(name => name.startsWith('media-'))).toHaveLength(1)
  const entries = unzipSync(await fs.readFile(path.join(root, 'reader.zip')))
  const track = Object.keys(entries).find(name => name.endsWith('.mp4'))!
  expect(Object.keys(entries)).toEqual(['index.html', track])
  expect(Buffer.from(entries['index.html']!).toString()).toContain(track)
  expect(Buffer.from(entries[track]!)).toEqual(bytes)
})

it('keeps the HTML failure and removes remaining media when a sidecar is locked, without deleting other files', async () => {
  const { root, session } = await fixture()
  for (const name of ['one', 'two', 'three']) {
    const file = path.join(root, name + '.mp4')
    await fs.writeFile(file, name)
    const { epoch, revision } = session.readIdentity()
    await importGlxMedia(session, file, { epoch, baseRevision: revision, pageId: 'start' })
  }
  const reader = await prepareGlxReader(session, session.read(), {})
  const failure = new DocumentSaveFailure('not-published', Object.assign(new Error('HTML 已存在'), { code: 'EEXIST' }))
  const conflict = Object.assign(new Error('媒体被占用'), { code: 'EBUSY' })
  const remove = fs.rm
  const spy = vi.spyOn(fs, 'rm')
  let folder = '', locked = ''
  try {
    await expect(reader.withMedia(path.join(root, 'reader.html'), async () => {
      folder = path.join(root, (await fs.readdir(root)).find(f => f.startsWith('media-'))!)
      await fs.writeFile(path.join(folder, 'Thumbs.db'), 'external')
      await fs.rename(path.join(folder, '2.mp4'), path.join(root, 'moved.mp4'))
      await fs.writeFile(path.join(folder, '2.mp4'), 'replacement')
      spy.mockImplementation(async (file, options) => {
        if (!locked && typeof file === 'string' && path.dirname(file) === folder) {
          locked = path.basename(file)
          throw conflict
        }
        return remove(file, options)
      })
      throw failure
    })).rejects.toBe(failure)
  } finally { spy.mockRestore() }
  expect(failure).toMatchObject({ publication: 'not-published', code: 'EEXIST',
    mediaCleanupError: { errors: expect.arrayContaining([conflict]) } })
  expect(['1.mp4', '3.mp4']).toContain(locked)
  expect((await fs.readdir(folder)).sort()).toEqual([locked, '2.mp4', 'Thumbs.db'].sort())
  expect(await fs.readFile(path.join(folder, '2.mp4'), 'utf8')).toBe('replacement')
})

it('retains the complete media directory if the HTML publication result is unknown', async () => {
  const { root, session, draft } = await fixture()
  const source = path.join(root, 'movie.mp4')
  await fs.writeFile(source, 'media')
  const current = await importGlxMedia(session, source, { epoch: draft.epoch, baseRevision: draft.revision, pageId: 'start' })
  const reader = await prepareGlxReader(session, current, {})
  const filename = path.join(root, 'reader.html')
  const failure = new DocumentSaveFailure('unknown', new Error('回执丢失'))
  await expect(reader.withMedia(filename, async () => {
    await fs.writeFile(filename, reader.bytes)
    throw failure
  })).rejects.toBe(failure)
  const url = (await fs.readFile(filename, 'utf8')).match(/src="(media-[^"]+\/1\.mp4)"/)![1]
  expect(await fs.readFile(path.join(root, url), 'utf8')).toBe('media')
})
