import { mediaFilesRequestSchema, type MediaFilesRequest, type MediaFileSnapshot } from '../../shared/workbench/mediaFiles'
import { documentHost } from './documentHost'
import { editImageFile } from './mediaFiles/imageFileEditing'
import { assertAuthorizedWorkspacePath, operateWorkspaceFiles } from './workspaceFilesDesktopService'

export async function operateMediaFiles(request: MediaFilesRequest): Promise<MediaFileSnapshot> {
  const input = mediaFilesRequestSchema.parse(request)
  // In-memory original only. Its GLX path is never a file-system binding.
  if (input.type === 'media-file.preview-image') return {
    binding: input.binding, content: await editImageFile(input.bytes, input.operations, undefined, 'allow-png'),
  }
  const host = documentHost()
  const service = host.artifacts.media
  if (input.type === 'media-file.open') {
    const entry = await operateWorkspaceFiles({ type: 'resolve', workspaceId: input.workspaceId, entryId: input.entryId })
    if (entry.kind !== 'file') throw new Error('只能打开普通媒体文件')
    return service.open(await host.artifacts.bind(entry.resolvedPath))
  }
  if (input.type === 'media-file.open-path') return service.open(await host.artifacts.bind(await assertAuthorizedWorkspacePath(input.path)))
  const held = input.type === 'media-file.preview' && service.hasImage(input.binding)
  const binding = held ? input.binding : host.artifacts.resolveBinding(input.binding)
  await assertAuthorizedWorkspacePath(binding.path, held ? 'held-draft' : undefined)
  if (input.type === 'media-file.reload') return service.open(await host.artifacts.bind(binding.path))
  if (input.type === 'media-file.preview') return service.preview(binding, input.operations)
  return service.save(binding, input.operations)
}
