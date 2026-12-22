// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { afterEach, describe, expect, it } from 'vitest'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import { ownRecordSchema, ownJsonValueSchema as jsonValueSchema } from '../../src/shared/ownRecordSchema'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { readFileClipboardContext, fileClipboardResourcePort } from '../../src/renderer/documentFiles/fileDocumentClipboard'
import { readDocumentClipboardContext } from '../../src/renderer/document/documentClipboardContext'
import { documentResourceReferences } from '../../src/shared/document/resources'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentFileSession } from '../../src/renderer/documentFiles/documentFileSession'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { serializeDocumentMarkdown } from '../../src/shared/document/markdown'

const hosts = testDocumentHosts()
const roots: string[] = []
afterEach(async () => {
  await hosts.close()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('unexpected fixture root')
    await fs.rm(root, { recursive: true, force: true })
  }
})

describe('Audit JSON and file attachment consumers', () => {
  it('CA330 carries Ogg and M4A MIME through disk, canonical read, saved bytes and cold reopen', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-all-audio-')); roots.push(root)
    const blocks = ['ogg', 'm4a'].map(extension => ({ id: extension, type: 'media' as const, assetId: extension, mediaKind: 'audio' as const, layout: 'content-width' as const }))
    const resources = { assets: ['ogg', 'm4a'].map(extension => ({ assetId: extension, source: { kind: 'relative' as const, path: `sound.${extension}` } })), components: [] }
    const source = serializeDocumentMarkdown({ content: { blocks }, resources }, 'file'), filename = path.join(root, 'sound.md')
    await fs.writeFile(filename, source); await fs.writeFile(path.join(root, 'sound.ogg'), new Uint8Array([1])); await fs.writeFile(path.join(root, 'sound.m4a'), new Uint8Array([2]))
    const { documents } = hosts.track(createMarkdownTestHost(path.join(root, 'journal'))), port = { ...createLessonDocumentFiles({ recoveryDirectory: path.join(root, 'recovery'), documents, validateTarget: async () => {} }), documents }
    const session = new DocumentFileSession({ kind: 'file', path: filename }, port)
    try {
      await session.open()
      expect((await session.readResource('sound.ogg')).mime).toBe('audio/ogg')
      expect((await port.readResource(session.ref, 'sound.m4a')).mime).toBe('audio/mp4')
      const context = await readFileClipboardContext(resources, relativePath => session.readResource(relativePath), { blocks })
      expect(Object.values(context.assets).map(asset => asset.meta.kind)).toEqual(['audio', 'audio'])
      session.edit(`${source}\n\n已保存音频`); expect(await session.flush()).toBe(true)
      const cold = hosts.track(createMarkdownTestHost(path.join(root, 'cold-journal'))), opened = await cold.documents.open(filename)
      expect(opened.model.resources.assets['sound.ogg']).toEqual(new Uint8Array([1])); expect(opened.model.resources.assets['sound.m4a']).toEqual(new Uint8Array([2]))
    } finally { session.dispose() }
  })
  it('CA317 preserves nested own JSON keys and rejects an invalid own value at its real path', () => {
    const raw = JSON.parse('{"__proto__":{"constructor":{"prototype":[1,"ok"]}},"constructor":2}')
    const parsed = jsonValueSchema.parse(raw)
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(raw))
    expect(Object.hasOwn(parsed as object, '__proto__')).toBe(true)
    const invalid = ownRecordSchema(z.string(), z.number()).safeParse(JSON.parse('{"__proto__":"bad"}'))
    expect(invalid.success).toBe(false)
    if (!invalid.success) expect(invalid.error.issues[0].path).toEqual(['__proto__'])
    const inherited = Object.create({ inherited: 1 }); inherited.own = 2
    expect(Object.keys(ownRecordSchema(z.string(), z.number()).parse(inherited))).toEqual(['own'])
    expect(({} as any).polluted).toBeUndefined()
    expect(z.toJSONSchema(z.object({ value: jsonValueSchema }), { io: 'input', reused: 'ref' })).toMatchObject({ type: 'object' })
    expect(z.toJSONSchema(jsonValueSchema)).toHaveProperty('anyOf')
  })

  it('CA189/285/317/326 saves and cold-opens original file keys, directories and module casing', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'audit-resource-')); roots.push(root)
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
    const files = { 'prototype/constructor/__proto__/data.json': Buffer.from('{"__proto__":{"constructor":"own"}}'),
      'code/Helper.js': Buffer.from('export const lesson = 42') }
    const snapshot = await host.createGlx(createGlxModel({ title: '原件', files }))
    const filename = path.join(root, 'files.glx')
    await host.saveToPath(snapshot.documentId, filename)
    const reopened = await readGlxModel(filename)
    for (const [key, bytes] of Object.entries(files))
      expect(new TextDecoder().decode(reopened.resources.assets[key])).toBe(bytes.toString())
  })

  it('CA345/330/317 reads only used resources and copies own-key audio with its formal kind', async () => {
    const blocks = [{ id: 'sound', type: 'media' as const, assetId: '__proto__', mediaKind: 'audio' as const, layout: 'content-width' as const }]
    const resources = { assets: [{ assetId: '__proto__', source: { kind: 'relative' as const, path: 'sound.mp4' } }, { assetId: 'unused', source: { kind: 'relative' as const, path: 'missing.png' } }], components: [] }
    const readPaths: string[] = []
    const context = await readFileClipboardContext(resources, async relativePath => { readPaths.push(relativePath); if (relativePath !== 'sound.mp4') throw new Error('missing'); return { bytes: new Uint8Array([1]), mime: 'video/mp4', filename: 'sound.mp4' } }, { blocks })
    expect(readPaths).toEqual(['sound.mp4']); expect(context.assets.__proto__.meta).toMatchObject({ kind: 'audio', mimeType: 'audio/mp4' })
    const actual = readDocumentClipboardContext(context), resolved = await actual.resolveAsset(resources.assets[0])
    expect(resolved.bytes).toEqual(new Uint8Array([1]))
    const prepared = await fileClipboardResourcePort(context).prepareResources({ resources: { assets: [resources.assets[0]], components: [] } } as any)
    expect(Object.hasOwn(prepared.assetIds, '__proto__')).toBe(true)
    expect(prepared.prepared.attachments).toHaveLength(1)
    expect(documentResourceReferences(blocks).assets).toEqual(['__proto__'])
  })
})
