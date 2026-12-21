import { describe, expect, it } from 'vitest'
import { unzipFlatArchive, zipFlatArchive } from '../../src/core/drivers/codecs/flatArchive'
import { createDocumentClipboardContext, documentComponentKey, readDocumentClipboardContext,
  selectDocumentClipboardContext } from '../../src/renderer/document/documentClipboardContext'
import { fileClipboardResourcePort, readFileClipboardContext, selectedFileClipboardContext } from '../../src/renderer/documentFiles/fileDocumentClipboard'
import { documentResourceReferences, type DocumentResources } from '../../src/shared/document/resources'

const encode = (text: string) => new TextEncoder().encode(text)
const id = 'example.portable'
function archive(version = '1.0.0', entry = 'app.js', body = 'window.loaded=true') {
  const manifest = { id, version, name: '卡片', schemaVersion: 4, runtimeApiVersion: 4, entry,
    defaultSize: { width: 300, height: 200 }, minSize: { width: 50, height: 50 }, preserveAspectRatio: false,
    renderMode: 'dom', supportedScopes: ['scene'], defaultProps: {}, assets: { ['__proto__']: '__proto__' } }
  return zipFlatArchive({ 'manifest.json': encode(JSON.stringify(manifest)), 'app.js': encode(body), ['__proto__']: Uint8Array.of(7, 8) })
}
function sample(bytes = archive()) {
  const resources: DocumentResources = { assets: [{ assetId: 'image', source: { kind: 'project' } }],
    components: [{ packageId: id, version: '1.0.0', source: { kind: 'project' } }] }
  const image = Uint8Array.of(137, 80, 78, 71)
  const context = createDocumentClipboardContext(resources, {
    assets: { image: { id: 'image', filename: 'image.png', mimeType: 'image/png', path: 'assets/image.png', byteLength: image.length, kind: 'image' } },
    assetFiles: { image }, componentPackages: { [documentComponentKey(resources.components[0])]: bytes },
  })
  return { context, resources, bytes }
}

describe('portable document clipboard resource context', () => {
  it('round trips the original attachment and image and copies only selected resources', async () => {
    const { context, bytes, resources } = sample()
    const read = readDocumentClipboardContext(JSON.parse(JSON.stringify(context)))
    const asset = await read.resolveAsset(resources.assets[0])
    expect(Array.from(asset.bytes)).toEqual([137, 80, 78, 71])
    const copy = await read.resolveComponent(resources.components[0])
    expect(copy).toEqual(bytes)
    expect(new TextDecoder().decode(unzipFlatArchive(copy)['app.js'])).toBe('window.loaded=true')
    expect(selectDocumentClipboardContext(context, { assets: resources.assets, components: [] }).components).toEqual({})
    asset.bytes[0] = 0
    copy[0] = 0
    expect((await read.resolveAsset(resources.assets[0])).bytes[0]).toBe(137)
    expect(await read.resolveComponent(resources.components[0])).toEqual(bytes)
  })
  it('rejects non-byte values, mismatched asset lengths and altered contents', () => {
    const { context } = sample()
    const fractional = structuredClone(context); fractional.assets.image.bytes[0] = 1.5
    expect(() => readDocumentClipboardContext(fractional)).toThrow()
    const truncated = structuredClone(context); truncated.assets.image.bytes.pop()
    expect(() => readDocumentClipboardContext(truncated)).toThrow('字节长度')
    const altered = structuredClone(context)
    Object.values(altered.components)[0].bytes = Array.from(archive('1.0.0', 'app.js', 'window.loaded=false'))
    expect(() => readDocumentClipboardContext(altered)).toThrow('内容与声明')
  })
  it('fails on truncated archives, mismatched versions and missing entry files', () => {
    expect(() => sample(archive().slice(0, -3))).toThrow()
    expect(() => sample(archive('2.0.0'))).toThrow('版本不符')
    expect(() => sample(archive('1.0.0', 'missing.js'))).toThrow('missing.js')
  })
  it('CA362 preserves multiple original attachment versions through file paste and refreshes changed paths', async () => {
    const resources = { assets: [], components: ['1.0.0', '2.0.0'].map((version, index) => ({
      packageId: id, version, source: { kind: 'relative' as const, path: 'package' + index + '.h5component' },
    })) }
    const packages = [archive(), archive('2.0.0')]
    const context = await readFileClipboardContext(resources, async filename => ({
      filename, bytes: packages[filename === 'package0.h5component' ? 0 : 1], mime: 'application/octet-stream',
    }))
    expect(Object.keys(context.components).sort()).toEqual(resources.components.map(documentComponentKey))
    const staged = await fileClipboardResourcePort(context).prepareResources({
      resources, targetResources: { assets: [], components: [] }, content: { blocks: [] }, identities: {},
    })
    expect(staged.resources.components.map(resource => resource.version)).toEqual(['1.0.0', '2.0.0'])
    expect(staged.prepared.attachments.map(file => file.bytes)).toEqual(packages)
    expect(unzipFlatArchive(staged.prepared.attachments[0].bytes).__proto__).toEqual(Uint8Array.of(7, 8))
    const moved = structuredClone(resources)
    moved.components[0].source.path = 'replaced.h5component'
    expect(() => selectedFileClipboardContext(context, moved)).toThrow()
    const reads: string[] = []
    const replacement = archive('1.0.0', 'app.js', 'window.loaded=2')
    const refreshed = await readFileClipboardContext(moved, async filename => {
      reads.push(filename)
      return { filename, bytes: replacement, mime: 'application/octet-stream' }
    }, { previous: context, unchanged: () => true })
    expect(reads).toEqual(['replaced.h5component'])
    expect(await readDocumentClipboardContext(refreshed).resolveComponent(moved.components[0])).toEqual(replacement)
  })
  it('CA345/330/317 reads only selected resources and carries own-key audio with its declared kind', async () => {
    const blocks = [{ id: 'sound', type: 'media' as const, assetId: '__proto__', mediaKind: 'audio' as const, layout: 'content-width' as const }]
    const resources = { assets: [
      { assetId: '__proto__', source: { kind: 'relative' as const, path: 'sound.mp4' } },
      { assetId: 'unused', source: { kind: 'relative' as const, path: 'missing.png' } },
    ], components: [] }
    const reads: string[] = []
    const context = await readFileClipboardContext(resources, async filename => {
      reads.push(filename)
      return { filename, bytes: Uint8Array.of(1), mime: 'video/mp4' }
    }, { blocks })
    expect(reads).toEqual(['sound.mp4'])
    expect(context.assets.__proto__.meta).toMatchObject({ kind: 'audio', mimeType: 'audio/mp4' })
    const asset = await readDocumentClipboardContext(context).resolveAsset(resources.assets[0])
    expect(asset.bytes).toEqual(Uint8Array.of(1))
    const staged = await fileClipboardResourcePort(context).prepareResources({
      resources: { assets: [resources.assets[0]], components: [] },
      targetResources: { assets: [], components: [] }, content: { blocks }, identities: {},
    })
    expect(Object.hasOwn(staged.assetIds, '__proto__')).toBe(true)
    expect(staged.prepared.attachments).toHaveLength(1)
    expect(documentResourceReferences(blocks).assets).toEqual(['__proto__'])
  })
})
