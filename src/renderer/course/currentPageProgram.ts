import { componentDefinitionBuiltinKey, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'

/** A program can be the whole work or a child brought in as an interactive
 * page. Multiple programs on one page always require an explicit selection. */
export function currentPageProgram(project: CourseProjectV10, rootInstanceId: string, selectedId: string | null): string | undefined {
  const page = project.instances[rootInstanceId]
  if (!page) return
  const ids = page.container ? page.childIds ?? [] : [page.id]
  const programs = ids.filter(id => componentDefinitionBuiltinKey(project.definitions[project.instances[id].definitionId]) === 'guoling.html-program')
  return programs.length === 1 ? programs[0] : programs.find(id => id === selectedId)
}
