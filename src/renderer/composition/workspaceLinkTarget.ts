import type { WorkspaceFilesAPI, RegisteredWorkspaceRoot } from '../../shared/workbench/workspaceFiles'
import { normalizeWorkspacePath } from '../../shared/workspaceIdentity'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import type { EditorStoreKernel } from '../store/editorStoreKernel'

export function workspaceRelativeName(root: RegisteredWorkspaceRoot, filename: string) {
  const prefix = root.resolvedPath.replaceAll('\\', '/').replace(/\/$/, '') + '/'
  if (!normalizeWorkspacePath(filename).startsWith(normalizeWorkspacePath(prefix).replace(/\/$/, '') + '/'))
    throw new Error('请在工程所在的工作空间中关联文件。')
  return filename.replaceAll('\\', '/').slice(prefix.length)
}

/** Following a path makes sense only in the workspace that owns this project. */
export async function checkLinkTarget(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  files: WorkspaceFilesAPI, root: RegisteredWorkspaceRoot, workspaceId: string) {
  const doc = kernel.readView().documents.find(item => item.documentId === target.documentId && item.epoch === target.epoch)
  if (!doc || workspaceId !== root.workspaceId) throw new Error('工作空间或当前稿已切换，请重新选择。')
  if (doc.binding.kind !== 'file') return
  const path = workspaceRelativeName(root, doc.binding.path)
  if (path.includes('/') && await files({ type: 'workspace-links', workspaceId, request: { action: 'scope', path } }))
    throw new Error('请单独打开历史副本所在文件夹。')
}
