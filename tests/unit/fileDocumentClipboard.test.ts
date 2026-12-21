// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import { DocumentFileSession } from '../../src/renderer/documentFiles/documentFileSession'
import { fileClipboardResourcePort, readFileClipboardContext, selectedFileClipboardContext } from '../../src/renderer/documentFiles/fileDocumentClipboard'
import { prepareDocumentClipboard } from '../../src/renderer/document/documentClipboard'
import { parseDocumentMarkdown, serializeDocumentMarkdown } from '../../src/shared/document/markdown'

function fileHost(directory: string) {
  const { host, documents } = createMarkdownTestHost(path.join(directory, 'journal'))
  const files = createLessonDocumentFiles({ recoveryDirectory: path.join(directory, 'recovery'), documents, validateTarget: async () => {} })
  return { host, files: { ...files, documents } }
}

describe('file clipboard resource transaction', () => {
  it('copies only referenced image bytes, saves markdown and attachment, and reopens the real file', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'file-clipboard-'))
    const { host, files } = fileHost(directory), cold = fileHost(path.join(directory, 'cold'))
    try {
      const lesson = path.join(directory, 'lesson'); await fs.mkdir(path.join(lesson, 'assets'), { recursive: true })
      const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nkXcAAAAASUVORK5CYII=', 'base64'))
      await fs.writeFile(path.join(lesson, 'assets/original.png'), image)
      const ref = { kind: 'lesson' as const, lessonId: 'a', lessonDirectory: lesson, relativePath: 'copy.md' }
      const resources = { assets: [{ assetId: 'original', source: { kind: 'relative' as const, path: 'assets/original.png' } }], components: [] }
      const context = await readFileClipboardContext(resources, relativePath => files.readResource(ref, relativePath))
      const subset = selectedFileClipboardContext(context, resources)
      const prepared = await prepareDocumentClipboard({ content: { blocks: [{ id: 'photo', type: 'media', assetId: 'original', mediaKind: 'image', altText: '实验图', caption: { inlines: [] }, layout: 'wide', wrap: 'none' }] }, resources }, { assets: [], components: [] }, fileClipboardResourcePort(JSON.parse(JSON.stringify(subset))))
      const source = serializeDocumentMarkdown(prepared.document, 'file')
      await expect(fs.access(path.join(lesson, prepared.prepared.attachments[0]!.relativePath))).rejects.toThrow()
      const result = await files.saveDocument({ ref, source, expectedVersion: null, operationId: 'clipboard', attachments: prepared.prepared.attachments })
      expect(result.status).toBe('saved')
      await closeTestDocuments(host)
      const reopened = await cold.files.openDocument(ref)
      expect(reopened.version.attachments).toHaveLength(1)
      expect((await cold.files.readResource(ref, reopened.version.attachments[0]!.relativePath)).bytes).toEqual(image)
      expect(parseDocumentMarkdown(reopened.source, { target: 'file', createId: () => crypto.randomUUID() }).status).toBe('valid')
    } finally {
      await closeTestDocuments(host)
      await closeTestDocuments(cold.host)
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  it('CA330 carries Ogg and M4A MIME through disk, current input, saved bytes and cold reopen', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'file-clipboard-audio-'))
    const { host, files } = fileHost(directory), cold = fileHost(path.join(directory, 'cold'))
    const filename = path.join(directory, 'sound.md')
    const session = new DocumentFileSession({ kind: 'file', path: filename }, files)
    try {
      const blocks = ['ogg', 'm4a'].map(id => ({ id, type: 'media' as const, assetId: id,
        mediaKind: 'audio' as const, layout: 'content-width' as const }))
      const resources = { assets: blocks.map(({ id }) => ({ assetId: id,
        source: { kind: 'relative' as const, path: 'sound.' + id } })), components: [] }
      const source = serializeDocumentMarkdown({ content: { blocks }, resources }, 'file')
      await fs.writeFile(filename, source)
      await fs.writeFile(path.join(directory, 'sound.ogg'), Uint8Array.of(1))
      await fs.writeFile(path.join(directory, 'sound.m4a'), Uint8Array.of(2))
      await session.open()
      expect((await session.readResource('sound.ogg')).mime).toBe('audio/ogg')
      expect((await files.readResource(session.ref, 'sound.m4a')).mime).toBe('audio/mp4')
      const context = await readFileClipboardContext(resources, relativePath => session.readResource(relativePath), { blocks })
      expect(Object.values(context.assets).map(asset => asset.meta.kind)).toEqual(['audio', 'audio'])
      session.edit(source + '\n\n已保存音频')
      expect(await session.flush()).toBe(true)
      session.dispose()
      await closeTestDocuments(host)
      const opened = await cold.files.documents.open(filename)
      expect(opened.model.resources.assets['sound.ogg']).toEqual(Uint8Array.of(1))
      expect(opened.model.resources.assets['sound.m4a']).toEqual(Uint8Array.of(2))
    } finally {
      session.dispose()
      await closeTestDocuments(host)
      await closeTestDocuments(cold.host)
      await fs.rm(directory, { recursive: true, force: true })
    }
  })
})
