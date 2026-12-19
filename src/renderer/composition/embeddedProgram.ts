import { nanoid } from 'nanoid'
import { HTML_PROGRAM_DEFINITION } from '../../components/web/data'
import { placeCourseRegion } from './insertCourseRegion'
import { boundAssets, planProgramAdoption, planProgramLink, type ProgramLinkChoice } from '../../core/course/embeddedProgram'
import { componentSurface, type ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import type { WorkspaceProgramSource } from '../../shared/workbench/workspaceLinks'
import { priorProgramFiles } from '../../shared/workbench/workspaceLinks'
import { checkLinkTarget } from './workspaceLinkTarget'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { captureFlowMenuPage } from '../document/flowWorkspaceRegistry'
import { resolveFlowMenuInsertionOptions } from '../ui/flow/flowInsertCommands'
import { commitCourseInsertion, courseInsertionViewPlacement, type CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'
import { selectEditingScope, useEditorStore } from '../store/editorStore'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { commitEmbeddedEdits } from './embeddedOffice'

export { isLinkableProgram, localProgramVersion } from '../../core/course/embeddedProgram'

export async function readProgram(files: WorkspaceFilesAPI, workspaceId: string, path: string,
  instance?: ComponentInstance, assets: Record<string, Uint8Array> = {},
  options: { current?: string; overwrite?: boolean; commit?: string; includeDrafts?: true } = {}) {
  return files({ type: 'workspace-links', workspaceId, request: { action: 'program', path, ...options,
    ...(instance && { instance, assetVersions: boundAssets(instance, assets), ...priorProgramFiles(instance, assets) }) } })
}

/** A menu adds a reading block below the selected paragraph. A direct drop
 * supplies its own placement on the paper, leaving the reading order alone. */
export function workspaceProgramPlacement(target: CapturedCourseTarget): CourseInsertionOptions {
  const state = useEditorStore.getState(), scope = selectEditingScope(state)
  const surface = target.surfaceId && componentSurface(target.project, target.surfaceId)
  if (scope !== 'global' && surface && surface.kind === 'flow') {
    const page = captureFlowMenuPage()
    if (page.ok && page.documentId === target.documentId && page.surfaceId === target.surfaceId && (!page.epoch || page.epoch === target.epoch))
      return resolveFlowMenuInsertionOptions({ ...target, flowMenuPage: page }, { destination: 'document', kind: 'component', label: '局部网页' })
    return { destination: 'document' }
  }
  const camera = scope !== 'global' && target.surfaceId && surface && surface.kind === 'spatial'
    ? state.readSpatialView(target.surfaceId, target.documentId).camera : null
  return courseInsertionViewPlacement(target, { scope, plane: target.editingPlane, camera })
}

export async function insertWorkspaceProgram(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  input: { workspaceId: string; directory: string; path: string; mode: 'live' | 'manual' | 'embed'; placement?: CourseInsertionOptions;
    includeDrafts?: boolean } | { documentId: string; name: string; mode: 'embed'; placement?: CourseInsertionOptions }) {
  if ((!target.surfaceId && !target.rootInstanceId) || target.activeStateId) throw new Error('请选择画布母版。')
  const placement = input.placement ?? workspaceProgramPlacement(target)
  const id = 'program_' + nanoid()
  const name = 'documentId' in input ? input.name : input.path.split('/').at(-1)
  const initial: ComponentInstance = { id, definitionId: HTML_PROGRAM_DEFINITION.id, name, data: { html: '' } }
  let source: WorkspaceProgramSource
  if ('documentId' in input) {
    const prepare = window.desktopAPI?.embeddedProgram
    if (!prepare) throw new Error('请在果铃桌面端插入当前稿。')
    source = await prepare({ documentId: input.documentId, instance: initial })
  } else {
    const files = window.desktopAPI?.workspaceFiles
    if (!files) throw new Error('请先打开工作空间。')
    const { directory, workspaceId, path } = input
    const root = await files({ type: 'root', directory })
    if (input.mode === 'embed') {
      if (root.workspaceId !== workspaceId) throw new Error('工作空间已切换，请重新选择。')
    } else await checkLinkTarget(kernel, target, files, root, workspaceId)
    source = await readProgram(files, workspaceId, path, initial, {},
      input.mode === 'embed' && input.includeDrafts ? { includeDrafts: true } : {})
  }
  const { instance, edits } = planProgramAdoption(target, initial, {
    input: input.mode === 'embed' ? undefined : { path: input.path, mode: input.mode }, source,
  })
  const additions = edits.filter(edit => edit.type === 'asset.add')
  const surface = target.surfaceId ? componentSurface(target.project, target.surfaceId) : undefined
  const size = surface?.designSize ?? { width: 1280, height: 720 }
  const width = Math.min(surface && surface.kind !== 'flow' ? 960 : 480, size.width * .85, size.height * .85 * 16 / 9)
  const { frame, notice } = placeCourseRegion(target, placement, width, width * 9 / 16)
  instance.frame = frame
  await commitCourseInsertion(kernel, target, HTML_PROGRAM_DEFINITION, [instance], placement, additions)
  const notices = notice ? [...source.notices, notice] : source.notices
  if (notices.length) kernel.setFeedback({ statusMessage: notices.join(' ') })
  return id
}

export async function changeProgramLink(kernel: EditorStoreKernel, target: CapturedCourseTarget, id: string,
  choice: ProgramLinkChoice, applicable: () => boolean, historyGroup?: string) {
  const edits = planProgramLink(target, id, choice)
  if (!edits.length) return false
  if (!applicable()) throw new Error('当前文档已改变，已保留本地内容。')
  await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits,
    [['instances', id, 'data'], ['instances', id, 'authoring'], ['instances', id, 'implementationOverride']], historyGroup)
  return true
}
