import { unzipSync } from 'fflate'
import { z } from 'zod'
import { assertSafeArchivePath, isArchiveDirectory } from '../../core/drivers/codecs/archivePath'
import { unzipFlatArchive } from '../../core/drivers/codecs/flatArchive'
import { componentContentSha256 } from '../../shared/componentContentIntegrity'
import { assetMetaSchema } from '../../shared/contracts/media-v1/schema'
import type { AssetMeta } from '../../shared/contracts/media-v1/types'
import { documentResourcesSchema, type DocumentResources } from '../../shared/document/resources'
import { ownRecordSchema } from '../../shared/ownRecordSchema'

type AssetRef = DocumentResources['assets'][number]
type ComponentRef = DocumentResources['components'][number]
export const documentComponentKey = (ref: Pick<ComponentRef, 'packageId' | 'version'>) => JSON.stringify([ref.packageId, ref.version])

const bytesSchema = z.array(z.number().int().min(0).max(255))
const contextSchema = z.object({
  kind: z.literal('cw-document-resources'),
  assets: ownRecordSchema(z.string(), z.object({ meta: assetMetaSchema, bytes: bytesSchema }).strict()),
  components: ownRecordSchema(z.string(), z.object({
    path: z.string().optional(), bytes: bytesSchema, contentSha256: z.string(),
  }).strict()),
}).strict()
export type DocumentClipboardContext = z.infer<typeof contextSchema>

// A Markdown attachment travels as the original file. Its package identity and
// referenced files can be checked without importing the authoring runtime.
const packageManifest = z.object({
  schemaVersion: z.literal(4), runtimeApiVersion: z.literal(4), id: z.string().min(1), version: z.string().min(1),
  entry: z.string().min(1), thumbnail: z.string().optional(), assets: ownRecordSchema(z.string(), z.string()),
  content: z.object({ kind: z.string() }).optional(),
})
function attachmentDigest(bytes: Uint8Array, key: string) {
  // A streaming reader alone can return every file from a truncated archive.
  const sizes = new Map<string, number>()
  unzipSync(bytes, { filter: file => {
    assertSafeArchivePath(file.name, 'component', { allowDirectory: true })
    if (!isArchiveDirectory(file.name)) sizes.set(file.name, file.originalSize)
    return false
  } })
  const files = unzipFlatArchive(bytes, { filter: file => !isArchiveDirectory(file.name) })
  if (sizes.size !== Object.keys(files).length || [...sizes].some(([name, size]) => files[name]?.byteLength !== size))
    throw new Error('复制附件的目录与文件内容不符')
  const file = (name: string) => {
    if (!files[name]) throw new Error('复制附件缺少文件 ' + name)
    return files[name]
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const manifest = packageManifest.parse(JSON.parse(decoder.decode(file('manifest.json'))))
  if (documentComponentKey({ packageId: manifest.id, version: manifest.version }) !== key)
    throw new Error('复制附件的标识或版本不符')
  const entry = decoder.decode(file(manifest.entry))
  if (!entry.trim()) throw new Error('复制附件的入口为空')
  if (manifest.thumbnail) file(manifest.thumbnail)
  for (const name of Object.values(manifest.assets)) file(name)
  if (manifest.content?.kind === 'composition') {
    const dependencies = z.object({
      assets: ownRecordSchema(z.string(), z.object({ path: z.string(), meta: z.object({ byteLength: z.number() }) })),
      components: ownRecordSchema(z.string(), z.object({ root: z.string() })),
    }).parse(JSON.parse(entry))
    for (const { path, meta } of Object.values(dependencies.assets))
      if (file(path).byteLength !== meta.byteLength) throw new Error('复制附件的素材字节长度不符')
    for (const { root } of Object.values(dependencies.components)) file(root + '/manifest.json')
  }
  return componentContentSha256(files)
}

function checkAsset(id: string, meta: AssetMeta, bytes: ArrayLike<number>) {
  if (meta.id !== id || meta.byteLength !== bytes.length) throw new Error('复制素材身份或字节长度不符 ' + id)
}

export function createDocumentClipboardContext(resources: DocumentResources, source: {
  assets: Readonly<Record<string, AssetMeta>>
  assetFiles: Readonly<Record<string, Uint8Array>>
  componentPackages: Readonly<Record<string, Uint8Array>>
}): DocumentClipboardContext {
  documentResourcesSchema.parse(resources)
  const context: DocumentClipboardContext = { kind: 'cw-document-resources', assets: Object.create(null), components: Object.create(null) }
  for (const { assetId } of resources.assets) {
    const meta = assetMetaSchema.parse(source.assets[assetId])
    const bytes = source.assetFiles[assetId]
    if (!bytes) throw new Error('复制素材缺少真实文件 ' + assetId)
    checkAsset(assetId, meta, bytes)
    context.assets[assetId] = { meta, bytes: Array.from(bytes) }
  }
  for (const ref of resources.components) {
    const key = documentComponentKey(ref)
    const bytes = source.componentPackages[key]
    if (!bytes) throw new Error('复制附件缺少原件 ' + ref.packageId)
    context.components[key] = { ...(ref.source.kind === 'relative' && { path: ref.source.path }),
      bytes: Array.from(bytes), contentSha256: attachmentDigest(bytes, key) }
  }
  return context
}

export function selectDocumentClipboardContext(context: DocumentClipboardContext, resources: DocumentResources): DocumentClipboardContext {
  documentResourcesSchema.parse(resources)
  const selected: DocumentClipboardContext = { kind: 'cw-document-resources', assets: Object.create(null), components: Object.create(null) }
  for (const ref of resources.assets) {
    const asset = context.assets[ref.assetId]
    if (!Object.hasOwn(context.assets, ref.assetId) || ref.source.kind === 'relative' && asset.meta.path !== ref.source.path)
      throw new Error('复制素材尚未读取完成 ' + ref.assetId)
    selected.assets[ref.assetId] = asset
  }
  for (const ref of resources.components) {
    const key = documentComponentKey(ref)
    const attachment = context.components[key]
    if (!attachment || ref.source.kind === 'relative' && attachment.path !== ref.source.path)
      throw new Error('复制附件尚未读取完成 ' + ref.packageId)
    selected.components[key] = attachment
  }
  return selected
}

export function readDocumentClipboardContext(input: unknown) {
  const context = contextSchema.parse(input)
  for (const [id, { meta, bytes }] of Object.entries(context.assets)) checkAsset(id, meta, bytes)
  for (const [key, { bytes, contentSha256 }] of Object.entries(context.components))
    if (attachmentDigest(Uint8Array.from(bytes), key) !== contentSha256) throw new Error('复制附件内容与声明不符')
  return {
    async resolveAsset(ref: AssetRef) {
      const asset = context.assets[ref.assetId]
      if (!asset) throw new Error('复制素材缺少真实字节 ' + ref.assetId)
      return { meta: structuredClone(asset.meta), bytes: Uint8Array.from(asset.bytes) }
    },
    async resolveComponent(ref: ComponentRef) {
      const entry = context.components[documentComponentKey(ref)]
      if (!entry) throw new Error('复制附件缺少原件 ' + ref.packageId)
      return Uint8Array.from(entry.bytes)
    },
  }
}
