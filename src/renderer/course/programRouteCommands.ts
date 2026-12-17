import { pagePrograms } from './currentPageProgram'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import { applyProgramRouteEdit, inspectProgramRoutes, type ProgramRouteEdit, type ProgramRoutes } from '../../shared/html/programRoutes'
import { applyProgramDataEdit, inspectProgramDataRows, type ProgramDataRows, type ProgramDataEdit } from '../../shared/html/programDataRows'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import { useEditorStore } from '../store/editorStore'

// The rail and the open directory share one read of the current author data.
// No route is stored in the projection, player or author records.
const inspected = new WeakMap<object, { html: string; routes?: ProgramRoutes; lists: ProgramDataRows[] }>()

export type ProgramStructureEdit = ProgramRouteEdit | ProgramDataEdit
export type ProgramRouteSource = {
  instanceId: string
  name?: string
  linked?: boolean
  locked: boolean
  html: string
} & ({ routes: ProgramRoutes; list?: undefined } | { list: ProgramDataRows; routes?: undefined })

/** A continuous program can be the work itself or a web object in the current
 * layout. Nested surfaces own their own presentation state when entered. */
export function programRouteSources(view: CourseV10ViewState): ProgramRouteSource[] {
  const project = view.editingProject, owner = view.surfaceId ?? view.rootInstanceId
  if (!project || !owner) return []
  const result: ProgramRouteSource[] = []
  for (const id of pagePrograms(project, owner)) {
    const item = project.instances[id]
    const data = item.data
    if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.html === 'string') {
      const html = data.html
      let read = inspected.get(data)
      if (read?.html !== html) {
        const routes = inspectProgramRoutes(html)
        read = { html, routes, lists: inspectProgramDataRows(html, routes?.name) }
        inspected.set(data, read)
      }
      const source = { instanceId: id, name: item.name, html,
        linked: !!item.authoring?.programLink, locked: componentIsLocked(project, id) }
      if (read.routes) result.push({ ...source, routes: read.routes })
      for (const list of read.lists) result.push({ ...source, list })
    }
  }
  return result
}

/** Select the actual owner without triggering a business action or entering another page. */
export function focusProgramSource(view: CourseV10ViewState, source: ProgramRouteSource) {
  return useEditorStore.getState().navigateCourseView(documentId => {
    const state = useEditorStore.getState(), live = state.courseBridge.read()
    if (documentId !== view.activeDocumentId || live.snapshot?.epoch !== view.snapshot?.epoch ||
      live.rootInstanceId !== view.rootInstanceId || live.surfaceId !== view.surfaceId || live.activeStateId !== view.activeStateId ||
      state.canvasMode !== 'edit' || state.editingScope === 'global' ||
      !programRouteSources(live).some(item => item.instanceId === source.instanceId))
      throw new Error('程序或编辑位置已变化，请按当前页面重新选择。')
    state.courseBridge.selectInstances(documentId, [source.instanceId], live.surfaceId)
  })
}

/** Address keys are scoped to the exact script that produced the controls.
 * Drain canvas editing first. The bridge then captures a normal data edit,
 * including the active slide override and the existing History checks. */
export function changeProgramRoute(view: CourseV10ViewState, source: ProgramRouteSource, edit: ProgramStructureEdit) {
  return useEditorStore.getState().navigateCourseView(async documentId => {
    const state = useEditorStore.getState(), live = state.courseBridge.read()
    const current = programRouteSources(live).find(item => item.instanceId === source.instanceId && item.list?.key === source.list?.key)
    if (documentId !== view.activeDocumentId || live.snapshot?.epoch !== view.snapshot?.epoch ||
      live.rootInstanceId !== view.rootInstanceId || live.surfaceId !== view.surfaceId || live.activeStateId !== view.activeStateId ||
      state.canvasMode !== 'edit' || state.editingScope === 'global' || live.snapshot?.humanEditingBlocked ||
      !current || current.locked || current.html !== source.html)
      throw new Error('程序或编辑位置已变化，请按当前页面重新选择。')
    const value = 'group' in edit ? edit.group === current.list?.key ? applyProgramDataEdit(current.html, edit) : undefined
      : current.routes ? applyProgramRouteEdit(current.html, edit) : undefined
    if (value === undefined) throw new Error('无法确认这处修改的范围，已保留原程序。请在源码中核对。')
    if (value !== current.html) await state.courseBridge.edit([
      { type: 'data.set', instanceId: current.instanceId, path: ['html'], value },
    ], undefined, documentId)
  })
}
