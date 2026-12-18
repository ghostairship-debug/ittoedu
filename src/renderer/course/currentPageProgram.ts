import { componentDefinitionBuiltinKey, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import { isLinkableProgram } from '../../core/course/embeddedProgram'

/** Use the current editing scope for the directory, camera and page edits.
 * A program root can own other programs. An unopened subpage owns its own state. */
export function pagePrograms(project: CourseProjectV10, owner: string) {
  const result: string[] = []
  function visit(id: string) {
    const item = project.instances[id]
    if (!item || (id !== owner && item.container)) return
    if (isLinkableProgram(project, item)) result.push(id)
    item.childIds?.forEach(visit)
  }
  visit(owner)
  return result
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
