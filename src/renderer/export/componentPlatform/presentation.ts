import { componentSurface, componentSurfaces, resolveComponentPresentation, type CourseProjectV10 } from '../../../shared/contracts/component-platform/project'
import type { ComponentExportDocument } from './document/reading'

/** Author and publication share the same container graph; these selectors read no revision or asset bytes. */
export const componentOutputSurface = (document: ComponentExportDocument, containerId: string) => componentSurface(document as CourseProjectV10, containerId)
export const componentOutputSurfaces = (document: ComponentExportDocument) => componentSurfaces(document as CourseProjectV10)

/** The settings dialog and the default static producer use the same list. */
export function nonPageRoots(document: ComponentExportDocument) {
  return document.rootIds.flatMap((id, index) => {
    const instance = document.instances[id]
    if (!instance || instance.container) return []
    const name = instance.name?.trim() || document.definitions[instance.definitionId]?.title?.trim() || id
    return [{ id, index, name }]
  })
}

export function componentStaticRootOmissions(document: ComponentExportDocument) {
  return nonPageRoots(document).map(({ id, index, name }) => ({
    severity: 'warning' as const, code: 'program-root-omitted', instanceId: id, path: ['rootIds', String(index)],
    message: `「${name}」没有对应的静态页面，本次不会导出。要保留完整运行内容，请用 HTML/Web 包。`,
  }))
}

/** Read-only initial author presentation. Published compiled code and asset URLs survive. */
export function componentOutputPresentation<T extends ComponentExportDocument>(document: T, surfaceId: string): T {
  const surface = componentOutputSurface(document, surfaceId)
  const author: CourseProjectV10 = { ...document, schemaVersion: 11, revision: 0, assets: {} }
  const effective = resolveComponentPresentation(author, surfaceId, surface?.presentation?.initialStateId ?? null)
  return { ...document, instances: effective.instances }
}
