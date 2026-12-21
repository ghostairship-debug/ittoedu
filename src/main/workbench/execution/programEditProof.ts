import { isDeepStrictEqual } from 'node:util'
import { modelToProjectData } from '../../../core/v2/glxDocumentModel'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { sourceExcerpt } from '../../../core/tools/literalTextSearch'
import { documentSourceReplacement } from '../../../shared/document/sourceMerge'
import { indexHtmlElements, scanHtmlSource, type HtmlSpan } from '../../../shared/html/htmlSourceScanner'
import { inspectProgramRoutes } from '../../../shared/html/programRoutes'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'

/** Source facts only. The renderer owns computed layout, live data and interactions. */
export interface ProgramEditProof {
  beforeRevision: number
  revision: number
  stylesChanged: boolean
  changed: string[]
  unchanged: string[]
  selectedPaths?: string[]
  routeChanges?: string[]
  members?: { changed: string[]; totalChanged: number; unchanged: number
    excerpts?: { path: string; excerptOffset: number; excerpt: string }[] }
}

function htmlParts(source: string) {
  const { tokens } = scanHtmlSource(source)
  const read = (span: HtmlSpan) => source.slice(span.start, span.end)
  const { elements } = indexHtmlElements(source, tokens)
  const markup = (match: RegExp) => elements.filter(el => match.test(el.name)).map(el => read(el.full))
  const handlers = tokens.flatMap(t => (t.attributes ?? []).filter(a => /^on[a-z]/.test(a.name))
    .map(a => [t.name, t.attributes?.find(attr => attr.name === 'id')?.decodedValue, a.name, a.decodedValue]))
  const styles = {
    blocks: markup(/^style$/),
    attributes: tokens.flatMap(t => {
      if (t.kind !== 'start-tag') return []
      if (t.name === 'link' && t.attributes?.some(a => a.name === 'rel' && /\bstylesheet\b/i.test(a.decodedValue ?? '')))
        return [read(t.span)]
      const values = t.attributes?.filter(a => a.name === 'style' || a.name === 'class' || a.name === 'id')
      return values?.length ? [JSON.stringify([t.name, ...values.map(a => [a.name, a.decodedValue])])] : []
    }),
  }
  return { headings: markup(/^(?:title|h[1-6])$/), scripts: markup(/^script$/), handlers, styles }
}

/** Report only differences grounded in the published source of these two
 * revisions. An address in a changed script is not a portable action ID. */
function describeRoutes(before: string, after: string, kind: 'html' | 'module') {
  const a = inspectProgramRoutes(before, kind), b = a && inspectProgramRoutes(after, kind)
  if (!a || !b || a.name !== b.name) return []
  const lines: string[] = []
  const ids = new Set(a.pages.map(p => p.id))
  if (ids.size === b.pages.length && b.pages.every(p => ids.has(p.id))
    && b.pages.some((p, i) => p.id !== a.pages[i]?.id))
    lines.push('当前页序为「' + b.pages.map(p => p.title).join(' → ') + '」。')
  for (const condition of b.conditions) {
    const prior = a.conditions.find(item => item.key === condition.key)
    if (prior && prior.value !== condition.value)
      lines.push('当前条件为「' + (condition.description ?? condition.label) + '」。')
  }
  for (const action of b.fixed) {
    const prior = a.fixed.find(item => item.key === action.key)
    const target = b.pages.find(p => p.id === action.target)
    if (prior && target && prior.target !== action.target)
      lines.push('「' + action.label + '」当前指向「' + target.title + '」。')
  }
  return lines
}

type Selection = ExecutionDocumentReference['glxSelection']

/** A page may have several blocks backed by the same file. Report only the
 * original's path, not an edit to one particular occurrence. */
function selectedPaths(data: ProjectData, selected: NonNullable<Selection>) {
  const page = data.deck.pages.find(p => p.id === selected.pageId)
  if (!page) return []
  if (!selected.blockIds.length) return [page.path]
  const blocks = data.canvas.blocks.filter(b => b.pageId === page.id && selected.blockIds.includes(b.id))
  if (blocks.length !== selected.blockIds.length) return []
  return blocks.map(b => b.path)
}

export function programEditProof(before: DocumentSnapshot, after: DocumentSnapshot,
  selected?: Selection, writtenPath?: string): ProgramEditProof | undefined {
  if (before.documentId !== after.documentId || before.epoch !== after.epoch || before.revision >= after.revision ||
    !before.model.resources.glx || !after.model.resources.glx) return
  const a = modelToProjectData(before.model), b = modelToProjectData(after.model)
  if (a.manifest.projectId !== b.manifest.projectId) return

  const changed: string[] = [], unchanged: string[] = []
  const names = new Set([...Object.keys(a.files), ...Object.keys(b.files)])
  const paths: string[] = []
  let unchangedFiles = 0
  for (const name of names) {
    const left = a.files[name], right = b.files[name]
    if (typeof left !== 'string' && typeof right !== 'string') continue
    if (left !== right) paths.push(name)
    else unchangedFiles++
  }
  // A single-file receipt does not prove other, concurrent changes.
  if (writtenPath !== undefined && (paths.length !== 1 || paths[0] !== writtenPath)) return
  if (!isDeepStrictEqual(a.deck, b.deck)) changed.push('页面目录')
  if (!isDeepStrictEqual(a.canvas, b.canvas)) changed.push('画布布局')
  if (!isDeepStrictEqual(a.bindings, b.bindings)) changed.push('数据绑定')
  if (!isDeepStrictEqual(a.manifest, b.manifest)) changed.push('工程信息')
  if (!changed.length && !paths.length) return

  const reported = paths.slice(0, 6)
  const excerpts = reported.flatMap(path => {
    const previous = a.files[path], next = b.files[path]
    if (typeof next !== 'string') return []
    const change = typeof previous === 'string' ? documentSourceReplacement(previous, next) : undefined
    return [{ path, ...sourceExcerpt(next, change?.from ?? 0) }]
  })
  let stylesChanged = paths.some(path => /\.(?:css|less|s[ac]ss)$/i.test(path))
  let routeChanges: string[] = []
  // A check of one file cannot prove another page or its modules unchanged.
  if (paths.length === 1) {
    const path = paths[0]!, left = a.files[path], right = b.files[path]
    if (typeof left === 'string' && typeof right === 'string') {
      if (/\.html?$/i.test(path)) {
        const old = htmlParts(left), current = htmlParts(right)
        const compare = (name: string, lhs: unknown[], rhs: unknown[]) => {
          if (lhs.length || rhs.length) (isDeepStrictEqual(lhs, rhs) ? unchanged : changed).push(name)
        }
        compare('标题源码', old.headings, current.headings)
        compare('脚本源码', old.scripts, current.scripts)
        compare('事件属性', old.handlers, current.handlers)
        stylesChanged = !isDeepStrictEqual(old.styles, current.styles)
        if (changed.includes('脚本源码') || changed.includes('事件属性'))
          routeChanges = describeRoutes(left, right, 'html')
      } else if (/\.[cm]?js$/i.test(path)) routeChanges = describeRoutes(left, right, 'module')
    }
  }
  if (stylesChanged) changed.push('样式或选择器属性')
  const focus = selected && selectedPaths(a, selected)
  const affected = selected && focus && isDeepStrictEqual(focus, selectedPaths(b, selected))
    ? reported.filter(path => focus.includes(path)) : []
  return { beforeRevision: before.revision, revision: after.revision, stylesChanged, changed, unchanged,
    ...(routeChanges.length && { routeChanges }), ...(affected.length && { selectedPaths: affected }),
    ...(paths.length && { members: { changed: reported, totalChanged: paths.length, unchanged: unchangedFiles,
      ...(excerpts.length && { excerpts }) } }) }
}
