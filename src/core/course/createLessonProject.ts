import { HTML_PROGRAM_DEFINITION } from '../../components/web/data'
import { createComponentContainerInstance } from '../../shared/contracts/component-platform/project'
import { createBlankCourseProjectV10 } from './createCourseProjectV10'
import { createCourseSurface } from './courseSurfaceStructure'

/** Explicit projection of an observed HTML lesson. Keep the source intact and
 * map only declared pages. The original program remains usable on ambiguity. */
export function createLessonProject(html: string, observed: {
  title: string
  items: readonly { id: string; name: string; visible: boolean }[]
  go: boolean; show: boolean; shared: boolean
}, createId: () => string = () => crypto.randomUUID()) {
  const { title, items } = observed
  const active = items.filter(item => item.visible)
  if (!observed.show || !observed.go || !observed.shared || active.length !== 1 ||
    items.some(item => !item.id) || new Set(items.map(item => item.id)).size !== items.length) return
  const project = createBlankCourseProjectV10(title || 'HTML', createId)
  const first = project.instances[project.rootIds[0]]
  first.name = items[0].name
  for (const item of items.slice(1)) {
    const surface = createCourseSurface(project, { kind: 'slide', title: item.name }, createId)
    project.instances[surface.id] = createComponentContainerInstance(surface, first.definitionId)
    project.rootIds.push(surface.id)
  }
  const entry = project.rootIds[items.indexOf(active[0])]
  project.entry = { rootInstanceId: entry }
  const pages = items.map((item, i) => ({ pageId: item.id, rootId: project.rootIds[i] }))
  const id = createId(), definitionId = HTML_PROGRAM_DEFINITION.id
  project.definitions[definitionId] = HTML_PROGRAM_DEFINITION
  project.instances[id] = { id, definitionId, name: project.title, data: { html, lessonPages: { pages, entry } },
    style: {}, frame: { ...first.container!.designSize!, transform: [1, 0, 0, 1, 0, 0] } }
  project.global.overlay.push(id)
  return project
}
