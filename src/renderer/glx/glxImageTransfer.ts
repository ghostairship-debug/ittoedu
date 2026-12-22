import { fileResourceMime, originalImageExtension } from '../../shared/document/fileResourceMime'
import type { GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import type { WorkspaceImageChoice } from '../../shared/workbench/imageResultsDesktop'
import { readWorkspaceMediaDrag, WORKSPACE_IMAGE_DRAG_TYPE, WORKSPACE_MEDIA_DRAG_TYPE } from '../lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'

export type Picture = Extract<GlxImageChange, { kind: 'replace' }>
export type ImageInput = Picture | { sourcePath: string }
const RESULT = 'application/x-guoling-glx-result'
export const ORIGINAL = 'application/x-guoling-glx-original'

// Only the workbench's current drag can resolve a result handle. Never read a URL from a dropped <img>.
let dragging: { token: string; ref: WorkspaceImageChoice['ref'] } | undefined
export function dragImageChoice(transfer: DataTransfer, item: WorkspaceImageChoice) {
  dragging = { token: crypto.randomUUID(), ref: item.ref }
  transfer.setData(RESULT, dragging.token)
  transfer.effectAllowed = 'copy'
}

export function acceptsImages(transfer: DataTransfer) {
  if ([RESULT, ORIGINAL, WORKSPACE_IMAGE_DRAG_TYPE].some(type => transfer.types.includes(type))) return true
  return transfer.types.includes('Files') && (!transfer.items?.length || Array.from(transfer.items)
    .some(item => item.kind === 'file' && (!item.type || item.type.startsWith('image/'))))
}

export async function readImageChoice(ref: WorkspaceImageChoice['ref']): Promise<Picture> {
  const result = await window.desktopAPI.imageResults?.readChoice?.(ref, false)
  if (!result) throw new Error('图片成果已不可用，请重新选择。')
  return { kind: 'replace', filename: '图片成果', mimeType: result.mimeType, bytes: Uint8Array.from(result.bytes) }
}

export function imageFile(transfer: DataTransfer) {
  return Array.from(transfer.files).find(file => file.type.startsWith('image/') || !!originalImageExtension(file.name))
}

export async function readImageTransfer(transfer: DataTransfer, media: WorkspaceMediaSource): Promise<ImageInput> {
  if (transfer.types.includes(ORIGINAL)) return { sourcePath: transfer.getData(ORIGINAL) }
  if (transfer.types.includes(RESULT)) {
    if (!dragging || dragging.token !== transfer.getData(RESULT)) throw new Error('请重新拖动图片成果。')
    const { ref } = dragging
    dragging = undefined
    return readImageChoice(ref)
  }
  if (transfer.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) {
    if (!media.directory || !media.files) throw new Error('请先打开工作空间。')
    const items = await readWorkspaceMediaDrag(transfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), media.directory, media.files)
    if (!Array.isArray(items) || items.length !== 1 || items[0].mediaKind !== 'image') throw new Error('请从文件树拖入一张图片。')
    const item = items[0]
    return { kind: 'replace', filename: item.name, mimeType: item.mimeType, bytes: Uint8Array.from(item.bytes) }
  }
  const file = imageFile(transfer)
  if (!file || transfer.files.length !== 1) throw new Error('请一次放入一张图片。')
  return { kind: 'replace', filename: file.name || '截图', mimeType: file.type || fileResourceMime(file.name),
    bytes: new Uint8Array(await file.arrayBuffer()) }
}
