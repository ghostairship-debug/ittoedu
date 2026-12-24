import { tokenizer, tokTypes } from 'acorn'
import { thumbnail, type ProjectData } from '../../core/v2/guolingProject'
import type { SharedPageSource } from '../../core/v2/sharedPageSource'
import { indexHtmlElements, parseHtmlStartTag } from '../../shared/html/htmlSourceScanner'
import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { applyProgramRouteEdit, inspectProgramRoutes, type ProgramRoutes } from '../../shared/html/programRoutes'
import { pickListItem } from '../../shared/html/v2/listItemBinding'
import { glxSharedPageSource } from './glxSharedPageSource'

export type Thumbnail = NonNullable<ProjectData['deck']['pages'][number]['thumbnail']>
type Page = ProjectData['deck']['pages'][number]
export type Representative = { projection?: string; summary?: string; label?: string; excerpt?: string; color?: string; labels?: string }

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
export function representative(source: string, target: Thumbnail): Representative | undefined {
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

// A group shares one decoded document, one DOM index and one analysis. Only
// materialize the requested section, not a serialized copy of every sibling.
type SharedIndex = Omit<SharedPageSource, 'update'>
const groupViews = new WeakMap<SharedIndex, ReturnType<typeof groupView>>()
function groupView(source: string, plan: SharedIndex) {
  const html = nativeFrameSource(source)?.html ?? source
  const dom = plan.pages.some(p => /^@\d+$/.test(p.id)) ? indexHtmlElements(html).elements : []
  const byStart = new Map(dom.map(node => [node.full.start, node]))
  const styles = dom.filter(node => node.name === 'style' || node.name === 'link')
    .map(node => html.slice(node.full.start, node.full.end)).join('')
  const pages = new Map<number, Representative>()
  return (index: number) => {
    const row = plan.pages[index]
    if (!row || pages.has(index)) return pages.get(index)
    const section = byStart.get(Number(row.id.slice(1)))
    if (section?.endTag && /^@\d+$/.test(row.id)) {
      let open = '', close = ''
      for (let parent = section.parent; parent !== null; parent = dom[parent].parent) {
        const node = dom[parent]
        if (node.name === 'body' || node.name === 'html') break
        open = html.slice(node.startTag.start, node.startTag.end) + open
        close += '</' + node.name + '>'
      }
      const projection = styles + open + html.slice(section.full.start, section.startTag.end - 1) +
        ' data-glx-thumbnail-page>' + html.slice(section.startTag.end, section.full.end) + close
      return { projection }
    }
    const words: string[] = []
    let color: string | undefined
    function add(value: unknown) {
      if (typeof value !== 'string' || value.length > 180) return
      if (/^#[\da-f]{6}$/i.test(value)) { color ??= value; return }
      const text = value.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/\s+/g, ' ').trim()
      if (text !== row.title && !words.includes(text) && !/[<>{}=]/.test(text) &&
          /(?:[\p{L}]{2,}[ ,，、。?!·:：][\p{L} ]+|[\p{Script=Han}]{3})/u.test(text)) words.push(text)
    }
    for (const field of row.fields ?? []) add(field.value)
    const statement = /^@(\d+):(\d+)$/.exec(row.id)
    const from = row.sourceRange?.from ?? (statement ? Number(statement[1]) + Number(statement[2]) : undefined)
    if (from !== undefined) {
      // Read only simple literals in the selected record or renderer. The
      // thumbnail never evaluates a page function, imports or event handlers.
      const code = html.slice(from, Math.min(from + 4096, row.sourceRange?.to ?? html.length))
      try {
        let depth = 0, count = 0
        for (const token of tokenizer(code, { ecmaVersion: 'latest' })) {
          if (token.type === tokTypes.string || token.type === tokTypes.template) add(Reflect.get(token, 'value'))
          if (['{', '(', '[', '${'].includes(token.type.label)) depth++
          if (['}', ')', ']'].includes(token.type.label)) depth--
          if (++count > 180 || words.length > 15 || depth === 0 && [';', ','].includes(token.type.label)) break
        }
      } catch { /* An incomplete final token does not invalidate the label. */ }
    }
    const display = { summary: row.title, excerpt: words.slice(0, 2).join('  '), color, labels: words.join('\n') }
    pages.set(index, display)
    return display
  }
}

export function viewRepresentative(files: ProjectData['files'], page: Page): Representative | undefined {
  const view = page.view, source = files[page.path]
  if (!view || typeof source !== 'string') return
  const plan = glxSharedPageSource(files, page.path)
  const entry = plan?.pages[view.index]
  if (!plan || !entry || plan.kind !== view.kind || view.key !== undefined && entry.key !== view.key)
    return { summary: page.title }
  let show = groupViews.get(plan)
  if (!show) groupViews.set(plan, show = groupView(source, plan))
  return show(view.index)
}
