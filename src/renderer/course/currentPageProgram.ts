import { componentContainerForInstance, componentDefinitionBuiltinKey, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { isLinkableProgram } from '../../core/course/embeddedProgram'
import type { CourseV10DocumentBridge } from '../documents/CourseV10DocumentBridge'

/** The page includes programs in its regions. Expanding a region still narrows
 * the directory to that subtree without changing program identities. */
export function pagePrograms(project: CourseProjectV10, owner: string) {
  const result: string[] = []
  function visit(id: string) {
    const item = project.instances[id]
    if (!item) return
    if (isLinkableProgram(project, item)) result.push(id)
    item.childIds?.forEach(visit)
  }
  visit(owner)
  return result
}

export function programDirectoryEntry(project: CourseProjectV10, owner: string, id: string) {
  const name = project.instances[id].name || id
  const region = componentContainerForInstance(project, id)
  return { surfaceId: region?.id ?? null, name: region && region.id !== owner ? region.title + ' / ' + name : name }
}

/** A directory command must write to the same presentation state as editing
 * inside the program's region, without switching the canvas or selection. */
export function captureProgramTarget(bridge: CourseV10DocumentBridge, documentId: string, instanceId: string) {
  const target = bridge.captureOwnedTarget(documentId)
  const surfaceId = componentContainerForInstance(target.project, instanceId)?.id ?? null
  if (surfaceId === target.surfaceId) return target
  return { ...target, surfaceId, activeStateId: surfaceId ? bridge.read().presentationStates?.[surfaceId] ?? null : null }
}

export function pageLocationPrograms(project: CourseProjectV10, owner: string) {
  return pagePrograms(project, owner).filter(id =>
    componentDefinitionBuiltinKey(project.definitions[project.instances[id].definitionId]) === 'guoling.html-program')
}

/** Only commands without an explicit destination need a focused program. */
export function currentPageProgram(project: CourseProjectV10, owner: string, selectedId: string | null): string | undefined {
  const programs = pageLocationPrograms(project, owner)
  if (selectedId && programs.includes(selectedId)) return selectedId
  if (programs.length === 1 || programs[0] === owner) return programs[0]
}
