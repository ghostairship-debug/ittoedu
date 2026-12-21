// @vitest-environment node
import { randomFillSync, createHash, randomInt, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBlankGlxBytes, createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { compileDelivery } from '../../../src/core/delivery'
import { AttachmentService } from '../../../src/main/workbench/attachments/AttachmentService'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { JournalBindingIndex } from '../../../src/main/workbench/JournalBindingIndex'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { exportGlxOriginal } from '../../../src/main/workbench/glx/GlxDelivery'
import { desktopGlxMedia, GlxMediaRangeProtocol } from '../../../src/main/workbench/media/GlxMediaRangeProtocol'
import { createGlxMediaExport, glxMediaUrl, importGlxMedia } from '../../../src/main/workbench/media/glxMedia'
import type { DocumentSnapshot, MediaBlobRef } from '../../../src/shared/workbench/document'

vi.mock('electron', () => ({ app: {} }))

const block = 65536, size = 150 * 1024 * 1024

it('places a playable original in one edit and publishes only the media used by the cold-opened reader', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-view-'))
  const first = new DocumentHostService(path.join(root, 'first')), cold = new DocumentHostService(path.join(root, 'cold'))
  try {
    const original = path.resolve('tests/fixtures/r18CommonTasks/materials/motion.webm')
    const filename = path.join(root, '演示.glx')
    await fs.writeFile(filename, await createBlankGlxBytes('演示', { width: 960, height: 540 }))
    const opened = await first.open(filename)
    const session = first.registry.get(opened.documentId)
    const placed = await importGlxMedia(session, original, { epoch: opened.epoch, baseRevision: opened.revision, pageId: 'start' })
    expect(placed.undoDepth).toBe(1)
    const project = modelToProjectData(placed.model)
    const id = project.canvas.blocks[0].path
    expect(project.deck.pages[0]).toMatchObject({ width: 960, height: 540 })
    expect(project.manifest.media).toEqual([id])
    expect(project.files[id]).toBeUndefined()
    const url = glxMediaUrl(session, id)
    const navigate = (type: 'undo' | 'redo') => session.execute({ documentId: opened.documentId, epoch: opened.epoch,
      baseRevision: session.readIdentity().revision, actor: 'human', operationId: randomUUID(), mutation: { type } })
    await navigate('undo')
    expect(modelToProjectData(session.read().model).canvas.blocks).toHaveLength(0)
    expect((await desktopGlxMedia.handle(new Request(url))).status).toBe(403)
    await navigate('redo')
    const live = glxMediaUrl(session, id)
    await first.saveGlx(opened.documentId)
    expect(glxMediaUrl(session, id)).toBe(live)
    await first.registry.close(opened.documentId)
    expect((await desktopGlxMedia.handle(new Request(live))).status).toBe(403)
    const snapshot = await cold.open(filename)
    const reopened = cold.registry.get(snapshot.documentId)
    const seek = await desktopGlxMedia.handle(new Request(glxMediaUrl(reopened, id), { headers: { Range: 'bytes=10-99' } }))
    expect(seek.status).toBe(206)
    const bytes = await fs.readFile(original)
    expect(Buffer.from(await seek.arrayBuffer())).toEqual(bytes.subarray(10, 100))
    const exportMedia = createGlxMediaExport(reopened, snapshot)
    const { html } = await compileDelivery(modelToProjectData(snapshot.model), { media: exportMedia.media })
    const files = await exportMedia.write(root)
    expect(files).toHaveLength(1)
    expect(html).toContain(path.relative(root, files[0]).split(path.sep).join('/'))
    expect(html).not.toContain('glx-media:')
    await expect(exportGlxOriginal(reopened, snapshot, id, files[0])).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await fs.readFile(files[0])).toEqual(bytes)
    await exportMedia.rollback()
    await expect(fs.stat(files[0])).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    for (const host of [first, cold]) for (const { documentId } of host.registry.listIdentities())
      await host.registry.close(documentId, { discardDirty: true })
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('glx-view-'))
      throw new Error('Invalid fixture root')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

async function measure<T>(label: string, run: () => Promise<T>) {
  const start = performance.now(), rss = process.memoryUsage.rss()
  let peak = rss
  const sample = () => { peak = Math.max(peak, process.memoryUsage.rss()) }
  const timer = setInterval(sample, 5)
  try {
    const result = await run()
    sample()
    console.log(label, { ms: performance.now() - start, rssStart: rss, rssPeak: peak, rssPeakDelta: peak - rss,
      rssEndDelta: process.memoryUsage.rss() - rss, sampleMs: 5 })
    return result
  } finally { clearInterval(timer) }
}

async function generate(filename: string) {
  const file = await fs.open(filename, 'wx')
  const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(block)
  try {
    for (let index = 0; index < size / block; index++) {
      randomFillSync(chunk)
      hash.update(chunk)
      await file.writeFile(chunk)
    }
    await file.sync()
  } finally { await file.close() }
  return hash.digest('hex')
}

async function edit(host: DocumentHostService, snapshot: DocumentSnapshot, input: { title?: string; media?: MediaBlobRef }) {
  const { documentId, epoch, revision, model } = snapshot
  if (model.kind !== 'text') throw new Error('Expected a manifest')
  const source = input.title ? JSON.stringify({ ...JSON.parse(model.source), title: input.title }) : model.source
  const resources = input.media
    ? { ...model.resources, glx: { media: { [input.media.storageRef]: input.media } } }
    : model.resources
  const result = await host.registry.get(documentId).execute({ documentId, epoch, baseRevision: revision,
    actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source, resources } } })
  expect(result).toMatchObject({ status: 'applied', revision: revision + 1 })
}

// The container counts bytesWritten from its own writes. Also meter completed
// journal writeFile calls, including temporary files removed before save returns.
// These are logical bytes submitted to the OS, not physical NAND traffic.
async function meterJournal(directory: string, documentId: string, change: () => Promise<void>, save: () => Promise<unknown>) {
  const file = path.join(directory, `${createHash('sha256').update(documentId).digest('hex')}.journal`)
  // Index updates run after the durable ACK. Separate the preceding edit's
  // asynchronous write from the save's write; time only the save itself.
  // Polling the index itself can prevent its atomic replacement on Windows.
  // Only inspect it after an observed successful rename of the new index.
  const rename = fs.rename
  let publications = 0
  const publication = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
    await rename(source, target)
    if (target === file + '.binding.json') publications++
  })
  const settled = async () => {
    let seen = 0
    const deadline = performance.now() + 5000
    while (performance.now() <= deadline) {
      if (seen !== publications) {
        seen = publications
        if (await new JournalBindingIndex().read(file)) return
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('The journal index did not settle for disk metering')
  }
  const open = fs.open
  let bytes = 0
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (typeof args[0] === 'string' && path.resolve(args[0]).startsWith(directory + path.sep)) {
      const write = handle.writeFile.bind(handle)
      handle.writeFile = async (data, options) => {
        await write(data, options)
        if (typeof data === 'string') bytes += Buffer.byteLength(data)
        else if (ArrayBuffer.isView(data)) bytes += data.byteLength
        else throw new Error('Unexpected journal write')
      }
    }
    return handle
  })
  try {
    await change()
    await settled()
    publications = 0
    bytes = 0
    await measure('3 title-only save', save)
    await settled()
    return bytes
  } finally { spy.mockRestore(); publication.mockRestore() }
}

it('streams a real 150 MiB through encrypted intake, Session, cold open, title-only save, seeks and full export', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-stream-'))
  const original = path.join(root, 'video.mp4'), saved = path.join(root, 'author.glx'), exported = path.join(root, 'export.mp4')
  const directory = path.join(root, 'userData')
  const protocol = new GlxMediaRangeProtocol()
  const hosts: DocumentHostService[] = []
  try {
    const expected = await generate(original)
    expect((await fs.stat(original)).size).toBe(size)
    const attachments = new AttachmentService({ directory: path.join(root, 'attachments'), resolveAuthorizedPath: async id => {
      if (id !== 'selected-video') throw new Error('Unauthorized')
      return { path: original }
    } })
    const first = new DocumentHostService(directory)
    hosts.push(first)
    const draft = await first.createGlx(createGlxModel({ title: '首映' }))
    const intake = first.glx(draft.documentId)
    const imported = await measure('1a import', () => attachments.importMedia({ authorizationId: 'selected-video' },
      { directory: intake.mediaDirectory, key: intake.key }))
    const { ref } = imported
    intake.registerMedia(ref, imported.stream, imported.previous)
    expect(Object.isFrozen(ref)).toBe(true)
    expect(ref).toMatchObject({ digest: expected, mime: 'video/mp4', size, chunkSize: block })
    expect(await fs.readdir(root)).not.toContain('attachments')
    await edit(first, draft, { media: ref })
    await measure('1b first save', () => first.saveGlx(draft.documentId, saved))
    console.log('1 staging and container writes', { stagingBytes: imported.bytesWritten, firstSaveBytes: intake.lastWrite!.bytesWritten })
    await first.operate({ type: 'close', documentId: draft.documentId })
    expect(first.registry.has(draft.documentId)).toBe(false)

    const cold = new DocumentHostService(directory)
    hosts.push(cold)
    const opened = await measure('2 cold open', () => cold.open(saved))
    const driver = cold.glx(opened.documentId)
    expect(opened.model.resources.glx?.media[ref.storageRef]).toEqual(ref)
    expect(opened.model.resources.assets[ref.storageRef]).toBeUndefined()
    expect(Object.values(opened.model.resources.assets).every(file => file.byteLength < block)).toBe(true)
    const session = cold.registry.get(opened.documentId)
    expect(() => protocol.authorize(session, '../.guoling/manifest.json')).toThrow()
    const url = protocol.authorize(session, ref.storageRef).url
    const get = (range?: string, address = url) => protocol.handle(new Request(address, { headers: range ? { Range: range } : {} }))
    const journalBytes = await meterJournal(directory, opened.documentId,
      () => edit(cold, opened, { title: '首映 · 新标题' }), () => cold.saveGlx(opened.documentId))
    const stats = driver.lastWrite!
    const mediaChunksReused = stats.reusedByEntry[ref.storageRef]
    console.log('3 bytes written', { mediaChunksReused, containerBytes: stats.bytesWritten, journalBytes,
      totalBytes: stats.bytesWritten + journalBytes })
    expect(stats.bytesWritten).toBe((await fs.stat(saved)).size)
    expect(journalBytes).toBeGreaterThan(0)
    expect(mediaChunksReused).toBe(size / block)
    const container = driver.container!
    expect(JSON.parse((await container.readEntry('.guoling/manifest.json')).toString('utf8')).title).toBe('首映 · 新标题')

    const point = randomInt(1, size - 256), boundary = randomInt(1, size / block) * block
    const middle = randomInt(1, size - 2 * block), tail = randomInt(1, block), suffix = randomInt(block + 1, 2 * block)
    const ranges: [string, number, number][] = [
      [`bytes=${point}-${point + 255}`, point, point + 255],
      [`bytes=${boundary - 9}-${boundary + 7}`, boundary - 9, boundary + 7],
      [`bytes=${middle}-${middle + block * 2 - 1}`, middle, middle + block * 2 - 1],
      [`bytes=${size - tail}-`, size - tail, size - 1],
      [`bytes=-${suffix}`, size - suffix, size - 1],
    ]
    const source = await fs.open(original, 'r')
    const decrypt = vi.spyOn(container, 'readChunk')
    try {
      for (const [range, start, end] of ranges) {
        decrypt.mockClear()
        const begin = performance.now()
        const response = await get(range)
        const headersMs = performance.now() - begin
        const received = Buffer.from(await response.arrayBuffer())
        console.log('4 seek', { range, headersMs, ms: performance.now() - begin, decryptedBlocks: decrypt.mock.calls.length })
        expect(response.status).toBe(206)
        expect(response.headers.get('Accept-Ranges')).toBe('bytes')
        expect(response.headers.get('Content-Type')).toBe(ref.mime)
        expect(response.headers.get('Content-Range')).toBe(`bytes ${start}-${end}/${size}`)
        expect(response.headers.get('Content-Length')).toBe(String(end - start + 1))
        const firstBlock = Math.floor(start / block), count = Math.floor(end / block) - firstBlock + 1
        expect(decrypt.mock.calls).toEqual(Array.from({ length: count }, (_, i) => [ref.storageRef, firstBlock + i]))
        const wanted = Buffer.alloc(end - start + 1)
        expect((await source.read(wanted, 0, wanted.length, start)).bytesRead).toBe(wanted.length)
        expect(received.equals(wanted)).toBe(true)
      }
      decrypt.mockClear()
      for (const range of ['bytes=0-1,4-5', `bytes=${size}-`, 'bytes=20-3', 'bytes=-0', 'bytes=-']) {
        const invalid = await get(range)
        expect(invalid.status).toBe(416)
        expect(invalid.headers.get('Content-Range')).toBe(`bytes */${size}`)
      }
      expect((await get('bytes=0-1', `glx-media://stream/${randomUUID()}`)).status).toBe(403)
      expect((await get('bytes=0-1', url + '/..%2fsecret')).status).toBe(403)
      expect((await protocol.handle(new Request(url, { method: 'POST' }))).status).toBe(403)
      expect(decrypt).not.toHaveBeenCalled()
    } finally { decrypt.mockRestore(); await source.close() }

    await measure('5 full streaming export', () => exportGlxOriginal(session, session.read(), ref.storageRef, exported))
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(exported, { highWaterMark: block })) hash.update(chunk)
    const actual = hash.digest('hex')
    console.log('5 export SHA-256', { expected, actual })
    expect((await fs.stat(exported)).size).toBe(size)
    expect(actual).toBe(expected)

    const offset = container.entries.get(ref.storageRef)!.chunks[1].offset
    const tamper = await fs.open(saved, 'r+')
    try {
      const byte = Buffer.alloc(1)
      await tamper.read(byte, 0, 1, offset)
      byte[0] ^= 1
      await tamper.write(byte, 0, 1, offset)
    } finally { await tamper.close() }
    expect((await get(`bytes=${block}-${block + 1}`)).status).toBe(500)
    await expect((await get(`bytes=${block - 1}-${block}`)).arrayBuffer()).rejects.toThrow()
    await cold.operate({ type: 'close', documentId: opened.documentId })
    expect((await get('bytes=0-1')).status).toBe(403)
  } finally {
    protocol.close()
    for (const host of hosts) for (const { documentId } of host.registry.listIdentities())
      await host.registry.close(documentId, { discardDirty: true }).catch(() => undefined)
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('glx-stream-'))
      throw new Error('Invalid fixture root')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 120_000)
