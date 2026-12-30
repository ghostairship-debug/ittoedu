import { nanoid } from 'nanoid'
import { publicReadings } from '../../core/delivery/workbook'
import { chartSettings } from './glxDataFigure'
import { workbookTarget } from './glxWorkbookTarget'
import { recordReadings, textTarget } from '../../core/v2/guolingLinkageTargets'
import type { ProjectData } from '../../core/v2/guolingProject'
import { externalTextField, listFieldsAt, observedField, programSourceAt, type EditorHit, type Field } from './glxSourceEditing'
import { overwrittenText } from '../../shared/html/v2/documentWrites'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { HtmlSourceAddress } from '../../shared/html/sourceEditCommands'

export type GlxTargetField = { key: string; value: string; numeric: boolean; element?: HtmlSourceAddress }

export function chartTableField(path: string, source: string, hit: EditorHit): (Field & { key: string }) | undefined {
  if (!hit.readingIds?.length) return
  const matches = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    .filter(node => /^(td|th)$/.test(node.name) && hit.readingIds!.includes(node.attributes.id))
  if (matches.length !== 1) return
  const key = matches[0].attributes.id
  try {
    const { start: from, end: to, current, encode } = textTarget(path, key, source)
    if (overwrittenText(source, from)) return
    return { key, from, to, value: String(current), replace: value => source.slice(0, from) + encode(value) + source.slice(to) }
  } catch { return }
}

/** Follow an existing target or an explicit relation to a reading. Never
 * treat equal text, a shared label or an element order as a data key. */
export function bindingAtPoint(project: ProjectData, path: string, hit: EditorHit): GlxBindingSeed | undefined {
  const leaf = hit.path.at(-1)
  const links = project.bindings.links.filter(link => link.to.path === path)
  const direct = links.find(link => link.to.field === leaf?.id)
  const related = links.filter(link => hit.readingIds?.includes(link.to.field))
  const target = direct ?? (related.length === 1 ? related[0] : undefined)
  if (target) return { targetPath: path, targetField: target.to.field }
  const html = project.files[path]
  if (typeof html === 'string' && project.bindings.publicCells?.length) {
    const figure = hit.readingIds?.length && chartSettings(html)?.value
    const ids = hit.readingIds?.filter(id => /^reading-[A-Z]+[0-9]+$/.test(id))
    const source = figure && figure.sheet && ids?.length === 1
      ? { sheet: figure.sheet, occurrence: figure.occurrence ?? 0, figureId: figure.figureId, cell: ids[0].slice(8) }
      : workbookTarget(html, hit)
    if (source) {
      const reading = source.cell
      const views = publicReadings(project, path)
      const figureId = 'figureId' in source && source.figureId
      const view = views.find(row => figureId ? row.publicCells.some(item => item.figureId === figureId)
        : row.name === source.sheet && row.occurrence === source.occurrence)
      const rows = figureId ? view?.publicCells.filter(row => row.figureId === figureId) : view?.publicCells
      const item = rows?.find(row => row.cells.some(cell => (row.aliases?.[cell] ?? cell) === reading))
      const cell = item?.cells.find(key => (item.aliases?.[key] ?? key) === reading)
      if (item && cell) return { mode: 'publicCells', sourcePath: item.path, sheet: item.sheet, range: cell,
        targetPath: path, index: project.bindings.publicCells!.indexOf(item) }
    }
  }
  if (typeof html === 'string' && hit.text && (hit.observedText || hit.list || hit.programWrite || hit.jsxSite)) {
    const local = hit.observedText ? observedField(html, hit) : !hit.programWrite && !hit.jsxSite && listFieldsAt(html, hit)?.text
    const actual = local ? undefined : externalTextField(path, html, project.files, hit)
    if (actual?.issue) return
    const point = actual?.field ? { path: actual.path, ...actual.field }
      : local ? { path, ...local } : programSourceAt(path, html, project.files, hit)
    const source = point && project.files[point.path]
    if (!point || typeof source !== 'string') return
    const fields = recordReadings(point.path, source).filter(item => item.start === point.from && item.end === point.to)
    if (fields.length === 1) return { targetPath: point.path, targetField: fields[0].key }
    return
  }
  if (hit.text && !hit.list && leaf?.id) return { targetPath: path, targetField: leaf.id }
}

/** Only redirect a normal text edit when its own source span is live. An
 * accessible description may help locate a chart, but never owns its label. */
export function connectedReading(project: ProjectData, path: string, hit: EditorHit) {
  if (!project.bindings.links?.length) return
  const seed = bindingAtPoint(project, path, hit)
  if (!seed) return
  const link = project.bindings.links.find(({ to }) => to.path === seed.targetPath && to.field === seed.targetField)
  const source = link && project.files[link.to.path]
  if (!link || typeof source !== 'string') return
  try {
    const actual = textTarget(link.to.path, link.to.field, source)
    const leaf = hit.path.at(-1)
    // A cross-file seed can only come from the exact span match above.
    const own = leaf?.id === link.to.field || link.to.path !== path ||
      !!(hit.observedText || hit.list || hit.programWrite || hit.jsxSite) && link.to.field.startsWith('记录 · ')
    return { seed, label: (link.from.sheet ?? link.from.path) + '!' + link.from.field,
      redirect: own && !!hit.text && String(actual.current).trim() === hit.text.trim() }
  } catch { return }
}

/** Both selection directions use the same ordinary HTML id. Nothing is committed before confirmation. */
export function stageReading(path: string, source: string, element: HtmlSourceAddress, existing?: string) {
  const targetField = existing || 'reading-' + nanoid(8)
  const prepared = !existing && applyHtmlSourceEdit(source, { type: 'attributes', target: element, patch: { id: targetField } })
  if (prepared && !prepared.ok) throw new Error(prepared.message)
  const staged = prepared ? { before: source, after: prepared.source } : undefined
  textTarget(path, targetField, staged?.after ?? source)
  return { targetPath: path, targetField, staged }
}

export function htmlReadingFields(source: string, svg = false): GlxTargetField[] {
  const nodes = inspectHtmlSource(source)
  const counts = new Map<string, number>()
  for (const { attributes: { id } } of flattenHtmlSourceNodes(nodes.roots)) if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  const fields: GlxTargetField[] = []
  function visit(node: HtmlSourceNode) {
    if (node.kind !== 'element' || /^(template|iframe|noscript|noembed|xmp|plaintext)$/i.test(node.name)) return
    if (svg && /^(defs|marker|symbol|mask|clipPath|pattern|foreignObject)$/i.test(node.name)) return
    const child = node.children[0], id = node.attributes.id
    if ((!svg || /^(text|tspan)$/.test(node.name)) && node.address && child?.kind === 'text' &&
        node.children.length === 1 && child.value && (!id || counts.get(id) === 1)) {
      fields.push({ key: id || ' ' + node.key, value: child.value, numeric: false, element: id ? undefined : node.address })
    } else node.children.forEach(visit)
  }
  nodes.roots.forEach(visit)
  return fields.sort((a, b) => Number(!!a.element) - Number(!!b.element))
}
