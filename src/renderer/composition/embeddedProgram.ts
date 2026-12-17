import { nanoid } from 'nanoid'
import { HTML_PROGRAM_DEFINITION } from '../../components/web/data'
import { courseInsertionFrame, hasExplicitCourseInsertionPosition, placeCourseInsertionFrames } from '../../core/course/courseInsertionGeometry'
import { insertionContainer } from '../../core/course/courseElementInsertion'
import { boundAssets, planProgramAdoption, planProgramLink, type ProgramLinkChoice } from '../../core/course/embeddedProgram'
import { componentSurface, type ComponentInstance } from '../../shared/contracts/component-platform/project'
import type { WorkspaceFilesAPI } from '../../shared/workbench/workspaceFiles'
import { priorProgramFiles } from '../../shared/workbench/workspaceLinks'
import { checkLinkTarget } from './workspaceLinkTarget'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'
import { commitCourseInsertion, courseInsertionViewPlacement, type CourseInsertionOptions } from '../media/commitCourseMediaAuthoring'
import { selectEditingScope, useEditorStore } from '../store/editorStore'
import type { EditorStoreKernel } from '../store/editorStoreKernel'
import { commitEmbeddedEdits } from './embeddedOffice'

export { isLinkableProgram, localProgramVersion } from '../../core/course/embeddedProgram'

export async function readProgram(files: WorkspaceFilesAPI, workspaceId: string, path: string,
  instance?: ComponentInstance, assets: Record<string, Uint8Array> = {}, options: { current?: string; overwrite?: boolean; commit?: string } = {}) {
  return files({ type: 'workspace-links', workspaceId, request: { action: 'program', path, ...options,
    ...(instance && { instance, assetVersions: boundAssets(instance, assets), ...priorProgramFiles(instance, assets) }) } })
}

export async function insertWorkspaceProgram(kernel: EditorStoreKernel, target: CapturedCourseTarget,
  input: { workspaceId: string; directory: string; path: string; mode: 'live' | 'manual' | 'embed'; placement?: CourseInsertionOptions }) {
  const files = window.desktopAPI?.workspaceFiles
  if (!files || !target.surfaceId || target.activeStateId) throw new Error('请打开工作空间并选择画布母版。')
  const { directory, workspaceId, path } = input
  const root = await files({ type: 'root', directory })
  if (input.mode === 'embed') {
    if (root.workspaceId !== workspaceId) throw new Error('工作空间已切换，请重新选择。')
  } else await checkLinkTarget(kernel, target, files, root, workspaceId)
  const id = 'program_' + nanoid()
  const initial: ComponentInstance = { id, definitionId: HTML_PROGRAM_DEFINITION.id, name: path.split('/').at(-1), data: { html: '' } }
  const source = await readProgram(files, workspaceId, path, initial)
  const { instance, edits } = planProgramAdoption(target, initial, {
    input: input.mode === 'embed' ? undefined : { path, mode: input.mode }, source,
  })
  const additions = edits.filter(edit => edit.type === 'asset.add')
  const state = useEditorStore.getState(), scope = selectEditingScope(state)
  const surface = componentSurface(target.project, target.surfaceId)
  const camera = scope !== 'global' && surface?.kind === 'spatial' ? state.readSpatialView(target.surfaceId, target.documentId).camera : null
  const placement = input.placement ?? courseInsertionViewPlacement(target, { scope, plane: target.editingPlane, camera })
  const size = surface?.designSize ?? { width: 1280, height: 720 }
  const width = Math.min(960, size.width * .85, size.height * .85 * 16 / 9)
  const frame = courseInsertionFrame(target, width, width * 9 / 16, placement)
  instance.frame = placeCourseInsertionFrames(target.project, insertionContainer(target, placement),
    [{ frame, automatic: !hasExplicitCourseInsertionPosition(placement) }]).frames[0]
  await commitCourseInsertion(kernel, target, HTML_PROGRAM_DEFINITION, [instance], placement, additions)
  if (source.notices.length) kernel.setFeedback({ statusMessage: source.notices.join(' ') })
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
