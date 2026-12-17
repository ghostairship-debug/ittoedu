import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { documentDigest } from '../../../../core/documents/documentDigest'
import type { ImageGenerationService } from '../../images/ImageGenerationService'
import { fileResourceMime } from '../../../../shared/document/fileResourceMime'
import { isInsideRoot } from '../../../../shared/workbench/executionPermission'

/** Only explicit Agent reply blocks are deliverables. Tool previews, prose and URLs aren't fetch instructions. */
export function acpImageResult(content: Record<string, unknown>) {
  if (content.type === 'image') return { data: content.data, mimeType: content.mimeType }
  if (content.type === 'resource' && content.resource && typeof content.resource === 'object') {
    const { mimeType, blob } = content.resource as Record<string, unknown>
    if (typeof mimeType === 'string' && mimeType.startsWith('image/')) return { data: blob, mimeType }
  }
  if (content.type === 'resource_link' && typeof content.uri === 'string') {
    const mimeType = typeof content.mimeType === 'string' ? content.mimeType : fileResourceMime(content.uri)
    if (mimeType.startsWith('image/')) return { uri: content.uri, mimeType }
  }
}

export type AcpImageResult = NonNullable<ReturnType<typeof acpImageResult>>

export async function receiveAcpImage(image: AcpImageResult, options: {
  root: string
  cwd: string
  assertActive(): void
  readFile(filename: string): Promise<{ bytes: Uint8Array; path: string }>
  images: Pick<ImageGenerationService, 'registerWorkspaceResource'>
}) {
  options.assertActive()
  const { mimeType } = image
  if (typeof mimeType !== 'string' || !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType))
    throw new Error('目前可接收 PNG、JPEG 和 WebP 图片。')
  let bytes: Uint8Array, filename: string
  if ('uri' in image && typeof image.uri === 'string') {
    const uri = new URL(image.uri)
    if (uri.protocol !== 'file:' || uri.host) throw new Error('仅接收工作空间中的本地图片。')
    filename = fileURLToPath(uri)
    if (!isInsideRoot(options.cwd, path.resolve(filename))) throw new Error('图片不在当前工作空间。')
    const file = await options.readFile(filename)
    if (!isInsideRoot(options.cwd, file.path)) throw new Error('图片不在当前工作空间。')
    bytes = file.bytes
    filename = path.basename(filename)
  } else {
    if (typeof image.data !== 'string') throw new Error('Agent 未交回图片内容。')
    bytes = Buffer.from(image.data, 'base64')
    filename = '原生 Agent 图片.' + (mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6))
  }
  // The existing image owner validates pixels and metadata before publishing the resource.
  options.assertActive()
  return options.images.registerWorkspaceResource(`workspace:${documentDigest({ root: options.root })}`,
    { bytes, filename, mimeType }, { kind: 'agent-result', title: filename }, options.assertActive)
}
