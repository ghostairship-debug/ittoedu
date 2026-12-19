import type { WebData } from '../../components/web/data'
import { webModuleCompilationInput } from '../../components/web/moduleGraph'
import { planProgramMemberEdit, programCanvasEntry } from '../../core/course/embeddedProgramFiles'
import { commitEmbeddedEdits } from '../composition/embeddedOffice'
import { programCellReadings, selectedProgramCell } from './programCellReadings'
import { captureProgramTarget, pagePrograms, programDirectoryEntry } from './currentPageProgram'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import { applyProgramRouteEdit, inspectProgramRoutes, type ProgramRouteEdit, type ProgramRoutes } from '../../shared/html/programRoutes'
import { applyProgramDataEdit, inspectProgramDataRows, type ProgramDataRows, type ProgramDataEdit } from '../../shared/html/programDataRows'
import type { CourseV10ViewState } from '../documents/CourseV10DocumentBridge'
import { useEditorStore } from '../store/editorStore'

// The rail and the open directory share one read of the current author data.
// No route is stored in the projection, player or author records.
type RouteModule = { path: string; text: string; routes?: ProgramRoutes; lists: ProgramDataRows[] }
const inspected = new WeakMap<object, { html: string; routes?: ProgramRoutes; lists: ProgramDataRows[]; modules: RouteModule[] }>()

// Follow the same top-level entries as the player. Unused files, iframe entries
// and generated names for inline modules are not independent author targets.
function routeModules(data: WebData): RouteModule[] {
  if (!data.modules) return []
  let graph
  // Conflicting normalized file names fail compilation. Keep the rest of
  // the directory usable while the author resolves that source diagnostic.
  try { graph = webModuleCompilationInput(data) } catch { return [] }
  if (!graph) return []
  const modules: RouteModule[] = []
  const paths = new Set(Object.entries(graph.entries).filter(([key]) => !key.includes(':')).map(([, path]) => path))
  for (const path of paths) {
    const text = data.modules[path]
    if (typeof text !== 'string') continue
    const routes = inspectProgramRoutes(text, 'module')
    const lists = inspectProgramDataRows(text, routes?.name, 'module')
    if (routes || lists.length) modules.push({ path, text, routes, lists })
  }
  return modules
}

export type ProgramStructureEdit = ProgramRouteEdit | ProgramDataEdit
export type ProgramRouteSource = {
  instanceId: string
  surfaceId: string | null
  activeStateId: string | null
  name?: string
  linked?: boolean
  locked: boolean
  html: string
  module?: RouteModule
} & ({ routes: ProgramRoutes; list?: undefined } | { list: ProgramDataRows; routes?: undefined })

/** Read each program's actual projected source, including nested regions. */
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
        read = { html, routes, modules: routeModules(data as WebData), lists: inspectProgramDataRows(html, routes?.name) }
        inspected.set(data, read)
      }
      const { name, surfaceId } = programDirectoryEntry(project, owner, id)
      const activeStateId = surfaceId === view.surfaceId ? view.activeStateId : surfaceId ? view.presentationStates?.[surfaceId] ?? null : null
      const source = { instanceId: id, name, surfaceId, activeStateId, html,
        linked: !!item.authoring?.programLink, locked: componentIsLocked(project, id) }
      if (read.routes) result.push({ ...source, routes: read.routes })
      for (const module of read.modules) {
        if (module.routes) result.push({ ...source, module, routes: module.routes })
        for (const list of module.lists) result.push({ ...source, module, list })
      }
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
    const current = programRouteSources(live).find(item => item.instanceId === source.instanceId && item.list?.key === source.list?.key
      && item.module?.path === source.module?.path)
    if (documentId !== view.activeDocumentId || live.snapshot?.epoch !== view.snapshot?.epoch ||
      live.rootInstanceId !== view.rootInstanceId || live.surfaceId !== view.surfaceId || live.activeStateId !== view.activeStateId ||
      state.canvasMode !== 'edit' || state.editingScope === 'global' || live.snapshot?.humanEditingBlocked ||
      !current || current.locked || current.surfaceId !== source.surfaceId || current.activeStateId !== source.activeStateId ||
      current.html !== source.html || current.module?.text !== source.module?.text)
      throw new Error('程序或编辑位置已变化，请按当前页面重新选择。')
    const text = current.module?.text ?? current.html
    const kind = current.module ? 'module' : 'html'
    const target = captureProgramTarget(state.courseBridge, documentId, current.instanceId)
    const item = target.editingProject.instances[current.instanceId]
    if (edit.kind === 'cell') {
      const ref = edit.reading ?? current.list?.rows.find(row => row.id === edit.id)?.fields.find(field => field.key === edit.key)?.reading
      const before = view.editingProject && selectedProgramCell(programCellReadings(view.editingProject, view.editingProject.instances[current.instanceId]), ref)
      const cell = selectedProgramCell(programCellReadings(target.editingProject, item), ref)
      if (!cell || !before || before.assetId !== cell.assetId || before.address !== cell.address || cell.value !== edit.value ||
        edit.reading && !cell.assetId) throw new Error('单元格或读数已变化，请重新选择。')
    }
    const value = 'group' in edit ? edit.group === current.list?.key ? applyProgramDataEdit(text, edit, kind) : undefined
      : current.routes ? applyProgramRouteEdit(text, edit, kind) : undefined
    if (value === undefined) throw new Error('无法确认这处修改的范围，已保留原程序。请在源码中核对。')
    if (value === text) return
    if (edit.kind === 'cell' && item.authoring?.programOriginal && !current.linked && !target.activeStateId) {
      // Reverse the normal source projection so an inline script edit lands
      // in its actual member. Preserve the user's other pending canvas edits.
      const data = item.data as WebData
      const next = current.module ? { ...data, modules: { ...data.modules, [current.module.path]: value } } : { ...data, html: value }
      const entry = programCanvasEntry({ ...item, data: next }, target.resources.assets, 'materialize')
      if (!entry?.changed.size || !window.desktopAPI?.embeddedProgram)
        throw new Error('无法定位数据所在的网页原稿文件，已保留当前稿。')
      const plan = await planProgramMemberEdit(target, item.id, Object.fromEntries(entry.changed), window.desktopAPI.embeddedProgram)
      await commitEmbeddedEdits(state.courseKernel, target, plan.edits, plan.readPaths)
      return
    }
    await state.courseBridge.editCaptured(state.courseBridge.capture([
      { type: 'data.set', instanceId: current.instanceId, path: current.module ? ['modules', current.module.path] : ['html'], value },
    ], target))
  })
}
