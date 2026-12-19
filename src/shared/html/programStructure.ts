import { applyProgramDataEdit, inspectProgramDataRows, type ProgramDataEdit } from './programDataRows'
import { applyProgramRouteEdit, inspectProgramRoutes, type ProgramRouteEdit } from './programRoutes'

export type ProgramStructureEdit = ProgramRouteEdit | ProgramDataEdit

/** Routes own their underlying page array. Expose other editable lists once,
 * using the same script scope for a standalone page and an embedded program. */
export function inspectProgramStructure(text: string, kind: 'html' | 'module' = 'html', entryHtml?: string) {
  const routes = inspectProgramRoutes(text, kind, entryHtml)
  return { routes, lists: inspectProgramDataRows(text, routes?.name, kind) }
}

export function editProgramStructure(text: string, edit: ProgramStructureEdit, kind: 'html' | 'module' = 'html', entryHtml?: string) {
  return 'group' in edit ? applyProgramDataEdit(text, edit, kind) : applyProgramRouteEdit(text, edit, kind, entryHtml)
}
