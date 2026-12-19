import { bytesToDataUrl } from '../../export/base64'
import { readWorkspaceMediaDrag, WORKSPACE_MEDIA_DRAG_TYPE } from '../../lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { readImageDimensions } from '../../project/assetManager'

async function droppedAsset(transfer: DataTransfer | File, { directory, files }: WorkspaceMediaSource) {
  if (transfer instanceof File) {
    // A structured-cloned native File retains its OS grant. A File assembled
    // by page script has no such backing. Never accept a path from the page.
    if (!transfer.type.startsWith('image/') || !window.desktopAPI?.getPathForFile?.(transfer)) {
      throw new Error('请从电脑或工作空间拖入一张图片。')
    }
    return { name: transfer.name, mimeType: transfer.type, bytes: new Uint8Array(await transfer.arrayBuffer()) }
  }
  if (!directory || !files) throw new Error('请先打开工作空间。')
  const items = await readWorkspaceMediaDrag(transfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), directory, files)
  if (!Array.isArray(items) || items.length !== 1 || items[0].mediaKind !== 'image') {
    throw new Error('请从文件树拖入一张图片。')
  }
  return items[0]
}

export async function readDroppedImage(transfer: DataTransfer | File, media: WorkspaceMediaSource) {
  const { name, bytes, mimeType } = await droppedAsset(transfer, media)
  const dimensions = await readImageDimensions(bytes, mimeType)
  return { src: bytesToDataUrl(bytes, mimeType), alt: name, ...dimensions }
}
