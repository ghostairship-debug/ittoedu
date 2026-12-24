import { thumbnail, type ProjectData } from '../../core/v2/guolingProject'
import { parseHtmlStartTag } from '../../shared/html/htmlSourceScanner'
import { applyProgramRouteEdit, inspectProgramRoutes, type ProgramRoutes } from '../../shared/html/programRoutes'
import { pickListItem } from '../../shared/html/v2/listItemBinding'

export type Thumbnail = NonNullable<ProjectData['deck']['pages'][number]['thumbnail']>

function sectionId(source: string, step: string) {
  if (!/^@\d+$/.test(step)) return
  const tag = parseHtmlStartTag(source, Number(step.slice(1)))
  return tag?.attributes.find(a => a.name === 'id')?.decodedValue
}

/** Offset-based route handles only identify this revision. For an authored
 * section, keep its unique actual ID. Never persist the offset or its title. */
export function stepThumbnail(source: string, program: ProgramRoutes, index: number) {
  return stepThumbnails(source, program)[index]
}

export function stepThumbnails(source: string, program: ProgramRoutes) {
  const counts = new Map<string, number>()
  const ids = program.pages.map(s => program.orderIssue ? undefined : sectionId(source, s.id))
  for (const id of ids) if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  return program.pages.map((step, i) => {
    if (!step.id.startsWith('@')) return thumbnail.safeParse({ kind: 'step', id: step.id }).data
    const id = ids[i]
    if (id && counts.get(id) === 1) return thumbnail.safeParse({ kind: 'element', id }).data
  })
}

/** Static projection for the page rail and the flow map. A data-only route
 * displays a labelled summary rather than starting arbitrary program code. */
export function representative(source: string, target: Thumbnail) {
  if (target.kind === 'state') return
  if (target.kind === 'record') {
    const row = pickListItem(source, { ...target, key: target.id })
    const text = row?.fields.get('text')?.value
    if (text) return { summary: text, label: '记录 · ' + target.id }
    return
  }
  const routes = inspectProgramRoutes(source)
  if (!routes) return
  if (target.kind === 'step') {
    const step = routes.pages.find(s => s.id === target.id && !s.id.startsWith('@'))
    if (step) return { summary: step.title, label: '程序内页 · ' + step.id }
    return
  }
  const match = routes.pages.filter(s => sectionId(source, s.id) === target.id)
  if (match.length !== 1) return
  const ids = [match[0].id, ...routes.pages.filter(s => s !== match[0]).map(s => s.id)]
  const projection = applyProgramRouteEdit(source, { kind: 'order', ids })
  if (projection) return { projection }
}
