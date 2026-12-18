import { imageSourceAssetId } from '../../core/course/embeddedImage'
import { decodeSvg, encodeSvg } from './svgSource'
import { imageDataSchema } from '../../components/image'
import { componentDefinitionBuiltinKey } from '../../shared/contracts/component-platform/project'
import { adoptSource, insertedSourceLink, planSourceLink, type SourceLinkInput } from '../../core/course/embeddedSourceLink'
import type { WorkspaceSourceLink } from '../../shared/contracts/component-platform/project'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { resourceContentSha256, resourceContentSha256Async } from '../../shared/resourceContent'
import { workspaceFormatMatches } from '../../shared/workbench/workspaceLinks'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { insertCourseMedia, replaceCourseImageAtTarget, type CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'
import { createImageAssetImport, readImageDimensions } from '../project/assetManager'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { commitEmbeddedEdits } from './embeddedOffice'

export { imageSourceAssetId }

export function openEmbeddedSvg(kernel: EditorStoreKernel, liveTarget: () => CapturedCourseTarget) {
  const target = liveTarget()
  const instance = target.instanceId && target.editingProject.instances[target.instanceId]
  if (!instance || componentDefinitionBuiltinKey(target.project.definitions[instance.definitionId]) !== 'guoling.image')
    throw new Error('请重新选择 SVG 图片。')
  const { assetId } = imageDataSchema.parse(instance.data)
  const asset = target.project.assets[assetId], bytes = target.resources.assets[assetId]
  if (!bytes || !asset || (asset.mimeType ?? fileResourceMime(asset.filename ?? asset.path)) !== 'image/svg+xml')
    throw new Error('当前图片没有可编辑的 SVG。')
  const source = decodeSvg(bytes)
  const version = localImageVersion(bytes)
  return { source, async onApply(next: string) {
    if (next === source) return
    const name = (asset.filename ?? asset.path).replace(/(?:-编辑稿)?\.svg$/i, '') + '-编辑稿.svg'
    const image = await prepareImage(name, encodeSvg(next))
    const current = liveTarget()
    const data = imageDataSchema.safeParse(current.editingProject.instances[instance.id]?.data)
    if (!data.success || data.data.assetId !== assetId || localImageVersion(current.resources.assets[assetId]) !== version)
      throw new Error('图片来源已改变，未覆盖新内容。请复制草稿后重新打开 SVG。')
    await commitEmbeddedEdits(kernel, current, [
      { type: 'asset.add', asset: image.meta, bytes: image.bytes },
      { type: 'data.set', instanceId: instance.id, path: [], value: { ...data.data, assetId: image.meta.id } },
    ], [['assets', assetId]])
  } }
}

// A project file edit can change the bytes behind an existing id. The immutable
// resource snapshot is stable across selection, placement and display edits.
const versions = new WeakMap<Uint8Array, string>()
export function localImageVersion(bytes?: Uint8Array): string | undefined {
  if (!bytes) return
  let version = versions.get(bytes)
  if (!version) {
    version = resourceContentSha256(bytes)
    versions.set(bytes, version)
  }
  return version
}

async function prepareImage(name: string, bytes: Uint8Array, workspaceLink?: WorkspaceSourceLink, id?: string) {
  const mimeType = fileResourceMime(name)
  const dimensions = await readImageDimensions(bytes, mimeType)
  const image = createImageAssetImport({ name, bytes, mimeType }, { id, dimensions })
  const source = { kind: 'user-material' as const, title: image.meta.filename }
  return { bytes: image.bytes, meta: { ...image.meta, source, ...(workspaceLink && { workspaceLink }) } }
}

export async function insertEmbeddedImage(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  { name, bytes, workspaceLink, ...placement }: CourseInsertionOptions & {
    name: string; bytes: Uint8Array; workspaceLink?: WorkspaceSourceLink
  }): Promise<string> {
  if (!target.surfaceId || target.activeStateId) throw new Error('请在画布母版中插入图片。')
  const link = workspaceLink && insertedSourceLink({ workspaceLink }, await resourceContentSha256Async(bytes), 'image').workspaceLink
  const image = await prepareImage(name, bytes, link)
  return (await insertCourseMedia(kernel, target, [image], placement)).instanceIds[0]
}

export async function changeImageLink(kernel: EditorStoreKernel, target: CapturedCourseTarget, instanceId: string,
  input: SourceLinkInput, applicable: () => boolean, historyGroup?: string): Promise<boolean> {
  const id = imageSourceAssetId(target.project, target.project.instances[instanceId])
  if (!id) throw new Error('图片已替换或经过像素编辑，请重新选择原图。')
  const asset = target.project.assets[id], bytes = target.resources.assets[id]
  if (!bytes) throw new Error('工程缺少原图，已保留当前内容。')
  if (input.action === 'relocate' && !workspaceFormatMatches(input.to, 'image')) throw new Error('请选择图片来源。')
  const change = planSourceLink(asset, bytes, input)
  const ensureCurrent = () => {
    if (!applicable()) throw new Error('图片或来源已切换，当前稿已保留。')
  }
  const commit = async (edits: Parameters<typeof commitEmbeddedEdits>[2]) => {
    ensureCurrent()
    if (!edits.length) return false
    await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits,
      [['instances', instanceId, 'data', 'assetId'], ['instances', instanceId, 'data', 'originalAssetId']], historyGroup)
    return true
  }
  if ('edits' in change) return commit(change.edits)
  const { path } = change.link
  if (!workspaceFormatMatches(path, 'image')) throw new Error('请选择图片来源。')
  const version = await resourceContentSha256Async(change.bytes)
  if (change.version !== undefined && change.version !== version) throw new Error('图片来源已改变，请重新读取。')
  const name = path.split('/').at(-1)!
  if (!asset.workspaceLink) {
    // Other placements may still use this unlinked asset, even as a background.
    // Only the chosen picture starts following the source.
    if (target.activeStateId) throw new Error('请回到母版关联图片。')
    const image = await prepareImage(name, change.bytes, { ...change.link, version })
    ensureCurrent()
    await replaceCourseImageAtTarget(kernel, { ...target, instanceId }, image)
    return true
  }
  const adopted = adoptSource(asset, bytes, change, version, localImageVersion(bytes))
  if ('edits' in adopted) return commit(adopted.edits)
  // Rebuild metadata for the new bytes. In particular, the old remote delivery
  // URL no longer identifies this image. All placements retain their own crop.
  const image = await prepareImage(name, change.bytes, adopted.link, id)
  return commit([{ type: 'asset.replace', asset: image.meta, bytes: image.bytes, expectedBytes: bytes }])
}
