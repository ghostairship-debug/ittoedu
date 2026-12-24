import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import path from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { isGlxV2Model } from '../../core/drivers/GlxV2Driver'
import type { EmbeddedWorkbookOrigin } from '../../shared/workbench/workbookStructureSchema'
import { nativeProjectStem } from '../../shared/nativeProjectFile'
import type { DocumentBinding, DocumentModel } from '../../shared/workbench/document'
import { DocumentSaveFailure } from '../../shared/workbench/documentSave'
import type { IndependentCopyReceipt, PortableOfficePreview, PortableOfficeSelection } from '../../shared/workbench/portableOffice'
import { nativeProjectSaveSelection } from '../nativeProjectSaveSelection'
import { recordRecentProject } from '../projectPersistence'
import type { DocumentHostService } from './DocumentHostService'
import { publishNewFile } from './publishNewFile'
import { operateWorkspaceFiles } from './workspaceFilesDesktopService'

type Documents = Pick<DocumentHostService, 'registry' | 'fileCoordinator' | 'assertFileAvailable'>

export function officeSourceReader(binding: DocumentBinding, directory?: string) {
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
    if (embedded ? !/\.glx$/i.test(source) : !/\.(xlsx|docx)$/i.test(source)) throw new Error('只能收录已明确引用的 Excel 工作簿或 Word 文稿。')
    const workspaceId = await (scope ??= resolveRoot())
    return operateWorkspaceFiles({ type: 'workspace-links', workspaceId, request: { action: 'read', path: source, embedded } })
  }
}

export async function previewOfficeCopy(documents: Documents, documentId: string, epoch: string, directory?: string): Promise<PortableOfficePreview> {
  const snapshot = await documents.registry.get(documentId).drain()
  if (snapshot.epoch !== epoch || !isGlxV2Model(snapshot.model)) throw new Error('工程已关闭或重开，请重新选择。')
  const { portableOfficeCopy } = await import('./portableOfficeCopy.js')
  const { summary } = await portableOfficeCopy(snapshot.model, officeSourceReader(snapshot.binding, directory))
  return { groups: [...summary.groups, ...summary.updates ?? []],
    skipped: summary.skipped.filter(item => !item.refresh), revision: snapshot.revision }
}

async function externalFieldCount(model: DocumentModel) {
  let count = 0
  for (const [name, bytes] of Object.entries(model.resources.assets)) {
    if (!/\.(docx|pptx)$/i.test(name)) continue
    // A partially readable Office file can still be carried intact.
    const { inspectOfficeFieldsOffThread } = await import('./office/officeContentWorker.js')
    const result = await inspectOfficeFieldsOffThread(bytes).catch(() => null)
    if (result) count += result.fields.length
  }
  return count
}

export async function saveIndependentCourseCopy(window: BrowserWindow, documents: Documents,
  documentId: string, epoch: string, office?: PortableOfficeSelection): Promise<IndependentCopyReceipt | null> {
  const session = documents.registry.get(documentId)
  const { model: original, binding, revision, epoch: current } = await session.drain()
  const driver = session.glx
  if (!driver || current !== epoch || !isGlxV2Model(original)) throw new Error('工程已关闭或重开，请重新另存副本。')
  const key = driver.key
  if (office && office.revision !== revision) throw new Error('当前稿已变化，请重新核对要带走的关联。')
  const name = binding.kind === 'file' ? path.basename(binding.path) : binding.suggestedName
  const suggested = nativeProjectStem(name) + (office ? ' - 联动副本.glx' : ' - 独立副本.glx')
  const selection = await dialog.showSaveDialog(window, {
    title: '另存独立 GLX 副本', filters: [{ name: '果铃工程', extensions: ['glx'] }],
    defaultPath: binding.kind === 'file' ? path.join(path.dirname(binding.path), suggested) : suggested,
    properties: ['dontAddToRecent'],
  })
  if (selection.canceled || !selection.filePath) return null
  const target = nativeProjectSaveSelection(selection.filePath).path
  let model: Extract<DocumentModel, { kind: 'text' }> = original, converted = 0
  if (office?.selected.length) {
    const { portableOfficeCopy } = await import('./portableOfficeCopy.js')
    const result = await portableOfficeCopy(original, officeSourceReader(binding, office.directory), office.selected)
    model = result.model
    converted = result.converted
  }
  // V2 links and programs already name internal originals. Only the copy gets a
  // new identity and a separate save history, even with no Office conversions.
  model = { ...model, source: JSON.stringify({ ...JSON.parse(model.source), projectId: randomUUID() }) }
  const remaining = await externalFieldCount(model)
  await documents.fileCoordinator.withFileAccess(async () => {
    const check = () => {
      const live = documents.registry.get(documentId).readIdentity()
      if (live.epoch !== epoch || live.revision !== revision || session.glx !== driver || driver.key !== key)
        throw new Error('当前稿已变化，请重新另存副本。')
    }
    const exists = () => Object.assign(new Error('所选文件已存在，请为副本选择新文件名。'), { code: 'PROJECT_SAVE_TARGET_EXISTS' })
    if (documents.registry.findOpenFile(target)) throw exists()
    await documents.assertFileAvailable(target)
    check()
    const temporary = path.join(path.dirname(target), '.' + randomUUID() + '.glx.tmp')
    await driver.writeIndependentCopy(temporary, model)
    let uncertain = false
    try {
      check()
      await publishNewFile(temporary, target)
    } catch (error) {
      uncertain = error instanceof DocumentSaveFailure && error.publication === 'unknown'
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exists()
      throw error
    } finally {
      if (!uncertain) await unlink(temporary).catch(() => undefined)
    }
  })
  await recordRecentProject(target).catch(error => console.error('更新最近工程列表失败', error))
  return { path: target, detached: 0, ...(converted && { converted }), ...(remaining && { remaining }) }
}
