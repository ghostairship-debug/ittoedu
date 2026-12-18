import { bytesToDataUrl } from '../../export/base64'
import { readWorkspaceMediaDrag, WORKSPACE_MEDIA_DRAG_TYPE } from '../../lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { readImageDimensions } from '../../project/assetManager'

export async function readDroppedImage(transfer: DataTransfer, { directory, files }: WorkspaceMediaSource) {
  if (!directory || !files) throw new Error('请先打开工作空间。')
  const items = await readWorkspaceMediaDrag(transfer.getData(WORKSPACE_MEDIA_DRAG_TYPE), directory, files)
  if (!Array.isArray(items) || items.length !== 1 || items[0].mediaKind !== 'image') {
    throw new Error('请从文件树拖入一张图片。')
  }
  const { name, bytes, mimeType } = items[0]
  const dimensions = await readImageDimensions(bytes, mimeType)
  return { src: bytesToDataUrl(bytes, mimeType), alt: name, ...dimensions }
}
