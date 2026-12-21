import { z } from 'zod'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { DocumentModel, DocumentSnapshot } from '../../shared/workbench/document'
import type { PreparedTaskSource } from '../../shared/workbench/toolPorts'
import { taskFrameSchema, type TaskFrame } from '../../shared/workbench/taskTargetContext'
import { modelToProjectData } from '../v2/glxDocumentModel'
import { taskPageSources } from './creationReviewScope'
import { ToolError } from './ToolError'

export type GlxWorkflowSnapshot = DocumentSnapshot & { model: Extract<DocumentModel, { kind: 'text' }> }

export const glxPageContext = z.object({
  path: z.string().min(1), documentId: z.string().min(1), epoch: z.string().min(1),
  region: taskFrameSchema.optional(), regionStatus: z.enum(['explicit', 'current-object', 'unresolved']).optional(),
  target: z.strictObject({ kind: z.literal('container'), container: z.strictObject({ kind: z.literal('page'), pageId: z.string().min(1) }) }),
})

/** A path identifies the requested file. Only its unique, stable deck page may receive the grant. */
export function glxWorkflowPage(snapshot: DocumentSnapshot, path: string, original?: z.infer<typeof glxPageContext>) {
  const pages = modelToProjectData(snapshot.model).deck.pages.filter(page => page.path === path)
  if (pages.length !== 1) throw new ToolError('invalid-target', path + ' 没有唯一对应的 GLX 正式页面，请用 file.read 的 source:"project", section:"deck" 核对页面原件路径。')
  const { id: pageId, width, height } = pages[0]
  const { documentId, epoch, revision } = snapshot
  if (original && (original.documentId !== documentId || original.epoch !== epoch
    || original.path !== path || original.target.container.pageId !== pageId))
    throw new ToolError('stale-epoch', '原生产页面或工程会话已经变化，未采用同名内容')
  return { scope: { kind: 'course-surface', surfaceId: pageId } as const,
    context: { storage: 'document', path, fileKind: 'html', documentId, epoch, revision, viewport: { width, height },
      target: { kind: 'container', container: { kind: 'page', pageId } } } as const }
}

export function freezeGlxPage(snapshot: DocumentSnapshot, context: ReturnType<typeof glxWorkflowPage>['context'],
  existing: readonly PreparedTaskSource[], region?: TaskFrame) {
  const { path, documentId, epoch, revision, fileKind } = context
  const bytes = snapshot.model.resources.assets[path]
  if (!bytes) throw new ToolError('invalid-target', 'GLX 正式页源码不可读')
  const { files: entries, media } = taskPageSources(snapshot.model, context.target.container.pageId, path)
  if (!entries.some(file => file.path === path && file.text))
    throw new ToolError('invalid-target', '页面入口已不是文本原件，请核对当前页面。')
  const version = 'document:' + documentId + ':' + epoch + ':' + revision
  const reference = (name: string) => 'project:' + documentId + '#project:' + name
  const occupied = new Set(existing.map(s => s.name.split(/[\\/]/, 1)[0].toLowerCase()))
  const prior = new Map(existing.map(s => [s.name, s]))
  // Reuse one whole frozen tree only. Mixing roots or revisions breaks relative references.
  const reusable = existing.find(s => s.source === reference(path) && s.name.endsWith('/' + path)
    && /^__task_target(?:-\d+)?$/.test(s.name.slice(0, -path.length - 1))
    && entries.every(file => {
      const found = prior.get(s.name.slice(0, -path.length) + file.path)
      return found?.source === reference(file.path) && found.version === version
        && Buffer.compare(found.bytes, snapshot.model.resources.assets[file.path]) === 0
    }))
  let prefix = reusable?.name.slice(0, -path.length - 1) ?? '__task_target'
  for (let i = 2; !reusable && occupied.has(prefix); i++) prefix = '__task_target-' + i
  const sources: PreparedTaskSource[] = []
  const files = entries.map(({ path: projectPath, text }) => {
    const name = prefix + '/' + projectPath
    const html = projectPath === path || /\.html?$/i.test(projectPath)
    const mime = fileResourceMime(projectPath)
    if (!reusable) sources.push({ source: reference(projectPath), name,
      mimeType: html ? 'text/html' : text && mime === 'application/octet-stream' ? 'text/plain' : mime,
      bytes: new Uint8Array(snapshot.model.resources.assets[projectPath]), version })
    return { projectPath, path: name, kind: html ? fileKind : text ? 'text' : 'binary' }
  })
  const entry = files.find(file => file.projectPath === path)!
  return { context: { ...context, ...(region && { region: structuredClone(region), regionStatus: 'explicit' as const }),
    inputs: { files, ...(media.length && { media }), access: 'frozen-input',
      entry: { ...entry, read: { tool: 'file.read', path: entry.path } } } }, sources }
}
