import { componentContainerForInstance, componentDefinitionBuiltinKey, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { isLinkableProgram } from '../../core/course/embeddedProgram'
import type { CourseV10DocumentBridge } from '../documents/CourseV10DocumentBridge'

/** The page includes programs in its regions. Expanding a region still narrows
 * the directory to that subtree without changing program identities. */
function pagePrograms(project: CourseProjectV10, owner: string) {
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

/** Use the same page order for routes and headings. Ordinals are display only. */
export function programDirectoryEntries(project: CourseProjectV10, owner: string) {
  const names = new Map<string, number>()
  const entries = pagePrograms(project, owner).map(id => {
    const title = project.instances[id].name || id
    const region = componentContainerForInstance(project, id)
    const name = region && region.id !== owner ? region.title + ' / ' + title : title
    names.set(name, (names.get(name) ?? 0) + 1)
    return { id, surfaceId: region?.id ?? null, name }
  })
  entries.forEach((entry, index) => {
    if (names.get(entry.name)! > 1) entry.name = '程序 ' + (index + 1) + ' · ' + entry.name
  })
  return entries
}

/** A directory command must write to the same presentation state as editing
 * inside the program's region, without switching the canvas or selection. */
export function captureProgramTarget(bridge: CourseV10DocumentBridge, documentId: string, instanceId: string) {
  const target = bridge.captureOwnedTarget(documentId)
  const surfaceId = componentContainerForInstance(target.project, instanceId)?.id ?? null
  if (surfaceId === target.surfaceId) return target
  return { ...target, surfaceId, activeStateId: surfaceId ? bridge.read().presentationStates?.[surfaceId] ?? null : null }
}

function hasLocations(project: CourseProjectV10, id: string) {
  return componentDefinitionBuiltinKey(project.definitions[project.instances[id].definitionId]) === 'guoling.html-program'
}

export function pageLocationEntries(project: CourseProjectV10, owner: string) {
  return programDirectoryEntries(project, owner).filter(entry => hasLocations(project, entry.id))
}

export function pageLocationPrograms(project: CourseProjectV10, owner: string) {
  return pagePrograms(project, owner).filter(id => hasLocations(project, id))
}

/** Only commands without an explicit destination need a focused program. */
export function currentPageProgram(project: CourseProjectV10, owner: string, selectedId: string | null): string | undefined {
  const programs = pageLocationPrograms(project, owner)
  if (selectedId && programs.includes(selectedId)) return selectedId
  if (programs.length === 1 || programs[0] === owner) return programs[0]
}
