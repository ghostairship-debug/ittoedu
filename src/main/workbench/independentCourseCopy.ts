import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { detachProgramLink } from '../../core/course/embeddedProgram'
import { CourseV10Driver } from '../../core/drivers/CourseV10Driver'
import type { EmbeddedWorkbookOrigin } from '../../shared/contracts/component-platform/project'
import { nativeProjectStem } from '../../shared/nativeProjectFile'
import type { DocumentHostAPI } from '../../shared/workbench/desktop'
import type { DocumentBinding, DocumentModel } from '../../shared/workbench/document'
import type { IndependentCopyReceipt, PortableOfficePreview, PortableOfficeSelection } from '../../shared/workbench/portableOffice'
import { operateWorkspaceFiles } from './workspaceFilesDesktopService'
import { saveProjectFile } from '../fileDialogs'

type AuthorModel = Extract<DocumentModel, { kind: 'course-v10' }>
type Documents = Pick<DocumentHostAPI, 'read'>

function workbookReader(binding: DocumentBinding, directory?: string) {
  async function resolveRoot() {
    if (!directory) throw new Error('请打开来源工作簿所在的工作空间。')
    const root = await operateWorkspaceFiles({ type: 'root', directory })
    if (binding.kind === 'file') {
      const relative = path.relative(root.resolvedPath, binding.path).split(path.sep).join('/')
      if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative))
        throw new Error('请将此工程所在的文件夹作为工作空间打开。')
      if (relative.includes('/') && await operateWorkspaceFiles({ type: 'workspace-links', workspaceId: root.workspaceId,
        request: { action: 'scope', path: relative } })) throw new Error('请先将历史副本所在目录作为工作空间打开。')
    }
    return root.workspaceId
  }
  let scope: Promise<string> | undefined
  return async (source: string, embedded?: EmbeddedWorkbookOrigin) => {
    if (embedded ? !/\.glx$/i.test(source) : !/\.xlsx$/i.test(source)) throw new Error('只能收录已明确引用的 Excel 工作簿。')
    const workspaceId = await (scope ??= resolveRoot())
    return operateWorkspaceFiles({ type: 'workspace-links', workspaceId, request: { action: 'read', path: source, embedded } })
  }
}

export async function previewOfficeCopy(documents: Documents, documentId: string, epoch: string, directory?: string): Promise<PortableOfficePreview> {
  const snapshot = await documents.read(documentId)
  if (snapshot.epoch !== epoch || snapshot.model.kind !== 'course-v10') throw new Error('工程已关闭或重开，请重新选择。')
  const { portableOfficeCopy } = await import('./portableOfficeCopy.js')
  const { summary } = await portableOfficeCopy(snapshot.model, workbookReader(snapshot.binding, directory))
  return { ...summary, revision: snapshot.revision }
}

async function externalFieldCount(model: AuthorModel) {
  let count = 0
  for (const asset of Object.values(model.project.assets)) {
    if (!asset.officeVersion) continue
    // A partially readable Office file can still be carried intact.
    const { inspectOfficeFieldsOffThread } = await import('./office/officeContentWorker.js')
    const result = await inspectOfficeFieldsOffThread(model.resources.assets[asset.id]).catch(() => null)
    if (result) count += result.fields.length
  }
  return count
}

/** Use the originals already adopted by this revision, even when a workspace
 * source has moved or changed. The original session and its binding stay live. */
export async function saveIndependentCourseCopy(window: BrowserWindow, documents: Documents,
  documentId: string, epoch: string, office?: PortableOfficeSelection): Promise<IndependentCopyReceipt | null> {
  const { model: original, binding, revision, epoch: current } = await documents.read(documentId)
  if (current !== epoch || original.kind !== 'course-v10') throw new Error('工程已关闭或重开，请重新另存副本。')
  let model = original, converted = 0
  if (office) {
    if (office.revision !== revision) throw new Error('当前稿已变化，请重新核对要带走的关联。')
    const { portableOfficeCopy } = await import('./portableOfficeCopy.js')
    const result = await portableOfficeCopy(original, workbookReader(binding, office.directory), office.selected)
    model = result.model
    converted = result.converted
  }
  const assets = { ...model.project.assets }
  let detached = 0
  for (const [id, asset] of Object.entries(assets)) {
    if (!asset.workspaceLink) continue
    const { workspaceLink: _origin, ...independent } = asset
    assets[id] = independent
    detached++
  }
  const instances = { ...model.project.instances }
  for (const [id, instance] of Object.entries(instances)) {
    if (instance.authoring?.programLink) {
      instances[id] = { ...instance, authoring: detachProgramLink(instance.authoring) }
      detached++
    }
    const states = instance.container?.presentation?.states
    if (states?.some(state => Object.values(state.overrides).some(item => item.authoring?.programLink))) {
      const container = structuredClone(instance.container!)
      for (const state of container.presentation!.states)
        for (const item of Object.values(state.overrides))
          if (item.authoring?.programLink) item.authoring = detachProgramLink(item.authoring)
      instances[id] = { ...instances[id], container }
    }
  }
  const bytes = new CourseV10Driver().serialize({ ...model, project: { ...model.project, assets, instances } })
  const name = binding.kind === 'file' ? path.basename(binding.path) : binding.suggestedName
  const saved = await saveProjectFile(window, {
    suggestedName: nativeProjectStem(name) + (office ? ' - 联动副本.glx' : ' - 独立副本.glx'), bytes,
    suggestedDirectory: binding.kind === 'file' ? path.dirname(binding.path) : undefined,
  }, 'independent-copy')
  if (!saved) return null
  const remaining = await externalFieldCount(model)
  return { path: saved.path, detached, ...(converted && { converted }), ...(remaining && { remaining }) }
}
