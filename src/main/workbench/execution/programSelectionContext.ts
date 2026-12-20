import { componentProjectFiles, type projectEntryDirectory } from '../../../core/projectFiles/componentPlatform'
import { literalTextMatches } from '../../../core/tools/literalTextSearch'
import { webAuthorChanges, webAuthorText } from '../../../core/course/webAuthorContent'
import { singleProgramInstance } from '../../../core/course/embeddedProgram'
import { programJsxLabels } from '../../../core/course/programJsxText'
import { anchorOwnedDocumentAuthoring } from '../../../components/web/ownedDocumentIdentity'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { authorInlineGraphic } from '../../../shared/html/inlineGraphic'
import { scanHtmlSource } from '../../../shared/html/htmlSourceScanner'
import { inspectProgramRoutes } from '../../../shared/html/programRoutes'
import { sequenceSourceEditRanges } from '../../../shared/document/sourceMerge'
import { scanPageText, type PageTextScanInput } from '../../../shared/runtimeText/scanPageText'
import type { DocumentModel } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'
import { programWritingContext } from './programWritingContext'
import { programDataContext } from '../../../shared/html/programDataContext'
import { indexStyleTargets, relatedStyleBlocks } from './relatedCssRules'

type WebEntry = NonNullable<ReturnType<typeof projectEntryDirectory>>
interface SourceExcerpt { path: string; offset: number; text: string }
/** Current source coordinates for the executor only. The model receives the focus excerpt. */
export interface ProgramEditAnchor {
  path: string
  elementSpan: { start: number; end: number }
  valueSpan?: { start: number; end: number }
  selector?: string
}

// Show the current copy only. Old or deleted text does not belong in a new
// conversation. These are clues, never an observation grant for source writes.
function unsavedProgramText(saved: DocumentModel | undefined, id: string, inputs: PageTextScanInput[]) {
  if (saved?.kind !== 'course-v10' || !saved.project.instances[id]) return
  const files = componentProjectFiles(saved.project, saved.resources, inputs[0]!.path)
  const ordered = (file: PageTextScanInput) => scanPageText([file]).entries
    .flatMap(({ text, occurrences }) => occurrences.map(hit => ({ offset: hit.start, text })))
    .sort((a, b) => a.offset - b.offset)
  const excerpts: SourceExcerpt[] = []
  for (const file of inputs) {
    if (file.kind === 'css') continue
    const previous = files.find(item => item.path === file.path && item.target?.kind === 'instance' && item.target.instanceId === id)?.content
    if (previous === undefined || previous === file.text) continue
    const before = ordered({ ...file, text: previous }), after = ordered(file)
    const changes = sequenceSourceEditRanges(before.map(x => x.text), after.map(x => x.text))
    for (const { nextFrom, nextTo } of changes) for (let i = nextFrom; i < nextTo; i++) {
      if (excerpts.length >= 6) break
      excerpts.push({ path: file.path, ...after[i]! })
    }
  }
  if (excerpts.length) return { note: '发送前已有未保存的文字修改，以下是当前稿片段。沿用这些修改，委托要求改动的内容除外。', excerpts }
}

/** Send the author's current files, never an extracted player or the active tab.
 * Only a proven DOM binding supplies an element address. A mention in a request,
 * stylesheet or script remains a search result even if it occurs just once. */
export function programAuthorFiles(model: DocumentModel, entry: WebEntry, selection: readonly ToolTarget[]) {
  if (model.kind !== 'course-v10') return
  const { project, resources } = model
  const instance = singleProgramInstance(project, selection)
  if (!instance) return
  const id = instance.id
  const original = entry.original && 'directory' in entry.original ? entry.original : undefined
  const path = original ? original.directory + original.entry : entry.path
  const files = componentProjectFiles(project, resources, path)
  const source = files.find(file => file.path === path && file.target?.kind === 'instance' && file.target.instanceId === id)?.content
  if (!source) return
  const modules = files.flatMap<PageTextScanInput & { name: string }>(file => {
    if (file.target?.kind !== 'instance' || file.target.instanceId !== id || file.path === path
      || !(original ? file.programMember : file.webModule)) return []
    const kind = /\.css$/i.test(file.path) ? 'css' : /\.[cm]?js$/i.test(file.path) ? 'js' : undefined
    const name = file.programMember?.path ?? file.webModule?.path
    return kind && name && file.content !== undefined ? [{ name, path: file.path, kind, text: file.content }] : []
  })
  return { instance, id, path, name: original?.entry ?? path, source, modules, files }
}

export function programSelectionContext(model: DocumentModel, entry: WebEntry, selection: readonly ToolTarget[], instruction: string, saved?: DocumentModel) {
  const authored = programAuthorFiles(model, entry, selection)
  if (!authored) return
  const { instance, id, path, source, modules, files } = authored
  const html: PageTextScanInput = { path, kind: 'html', text: source }
  const locator = createHtmlSourceLocator(source)
  const anchors: (ProgramEditAnchor | undefined)[] = Array(selection.length).fill(undefined)
  let styleIndex: ReturnType<typeof indexStyleTargets> | undefined
  const observed = new Set<string>(), selectors = new Set<string>(), literals = new Set<string>(), attributes = new Set<string>()
  const captions = new Set<string>(), runtimeSelectors = new Set<string>()
  const jsxCaptions: { tag: string; text: string }[] = []
  const add = (file: { path: string }, offset: number, text: string): SourceExcerpt => {
    observed.add(file.path)
    return { path: file.path, offset, text }
  }
  const focus = selection.map((target, index) => {
    if (target.kind !== 'course-instance' || target.instanceId !== id || !target.authorField) return
    const field = target.authorField, { binding, scope, authorKey } = field
    const graphic = authorInlineGraphic(field)
    const overrides = authorKey ? instance.authoring?.records?.[authorKey]?.overrides : undefined
    const record = binding && { kind: field.kind, binding, scope, overrides: overrides ?? {} }
    if (scope?.['document:path'] || scope?.['html:frame']) {
      // srcdoc is encoded in another document. Decoded offsets and CSS matches
      // must never grant edits on a same-looking parent element.
      let preview: string | undefined
      if (scope['document:path'] && record && authorKey) try {
        anchorOwnedDocumentAuthoring(source, scope['document:path'], child => {
          const span = createHtmlSourceLocator(child).locateAuthorRecord(record, authorKey)?.elementSpan
          if (span) preview = child.slice(span.start, Math.min(span.end, span.start + 500))
          return child
        })
      } catch { /* The scoped handle remains the only observed field. */ }
      return { kind: field.kind, graphic, scope, overrides, preview, note: '内嵌页独立选区，解析片段不能直接替换外层源码。' }
    }
    const located = record && authorKey ? locator.locateAuthorRecord(record, authorKey) : null
    const styleTarget = located && (styleIndex ??= indexStyleTargets(source)).select(located.elementSpan.start)
    if (located) anchors[index] = { path, elementSpan: located.elementSpan,
      ...(located.valueSpan && { valueSpan: located.valueSpan }),
      ...(styleTarget?.selector && { selector: styleTarget.selector }) }
    const term = (selector: string) => {
      selectors.add(selector)
      if (!styleTarget) runtimeSelectors.add(selector)
    }
    const steps = (located?.path ?? binding?.path)?.slice(-3)
    for (const [depth, step] of [...(steps ?? [])].reverse().entries()) {
      const attrs = step.attributes
      if (attrs?.id) { term('#' + attrs.id); literals.add(attrs.id) }
      for (const cls of attrs?.class?.split(/\s+/) ?? []) if (cls) { term('.' + cls); literals.add(cls) }
      if (step.tag === 'button' && attrs?.value) {
        term('[value')
        literals.add(attrs.value)
        attributes.add('.value =')
        attributes.add('.value=')
      }
      for (const name of ['aria-controls', 'aria-labelledby', 'href']) if (attrs?.[name]) {
        term('[' + name)
        literals.add(attrs[name])
      }
      if (!depth || /^(button|a|label|li|article|figure|form|td|th)$/.test(step.tag)) term(step.tag)
    }
    for (const [key, value] of Object.entries(located?.scope ?? scope ?? {})) if (key.startsWith('dom:')) {
      const attribute = key.split(':').at(-1)!
      term('[' + attribute)
      if (attribute.startsWith('data-')) attributes.add('.dataset.' + attribute.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()))
      literals.add(value)
    }
    const span = located?.elementSpan ?? (field.sourceRegion?.kind === 'data' && field.sourceRegion.path?.join('.') === 'html'
      && source === (instance.data as { html?: string })?.html ? field.sourceRegion : undefined)
    if (!span && binding?.baseline.trim()) {
      captions.add(binding.baseline.trim())
      const tag = binding.path.at(-1)?.tag
      if (tag && field.kind === 'text') jsxCaptions.push({ tag, text: binding.baseline })
    }
    const start = span && span.end - span.start > 500 ? located?.valueSpan?.start ?? span.start : span?.start
    const element = span && start !== undefined ? add(html, start, source.slice(start, Math.min(span.end, start + 500))) : undefined
    // Recorded sibling indices are not the current order of a rebuilt list.
    const node = located ? steps : steps?.map(({ tag, attributes }) => ({ tag, attributes }))
    return { kind: field.kind, scope: located?.scope ?? scope, node, overrides, when: binding?.context?.map(c => c.value),
      textSlot: binding?.textSlot, graphic, ...styleTarget,
      ...(graphic && { editable: graphic === 'Canvas' ? '画布整图，内部区域由绘图程序生成。' : 'SVG 整图，内部对象按其元素源码区分。' }),
      ...(element ? { element, ...(element.text.length < span!.end - span!.start && { partial: true }) }
        : { note: '运行时字段。仅改此处显示可用选区句柄，联动修改应改实际数据来源。同值匹配只是线索。' }),
      business: programWritingContext(model, target) }
  })
  const related: (SourceExcerpt & { place?: string; status?: string })[] = [], styles: (SourceExcerpt & { conditions?: string[] })[] = []
  const nearby = (file: Pick<PageTextScanInput, 'path' | 'text'>, start: number, end: number) => {
    const offset = Math.max(start - 92, file.text.lastIndexOf('\n', start - 1) + 1)
    if (related.some(hit => hit.path === file.path && hit.offset <= start && hit.offset + hit.text.length >= end)) return
    const dataLink = attributes.has(file.text.slice(start, end))
    const nextLine = file.text.indexOf(dataLink ? '\n}' : '\n', end)
    related.push(add(file, offset, file.text.slice(offset, Math.min(end + (dataLink ? 220 : 132), nextLine < 0 ? file.text.length : nextLine))))
  }
  if (focus.some(Boolean)) {
    // These are source references, not a simulated CSS cascade or event graph.
    const blocks = scanHtmlSource(source).tokens.flatMap(token => token.kind === 'raw-text'
      && (token.rawKind === 'style' || token.rawKind === 'script')
      ? [{ file: html, start: token.span.start, text: source.slice(token.span.start, token.span.end), css: token.rawKind === 'style' }] : [])
    for (const file of modules) blocks.push({ file, start: 0, text: file.text, css: file.kind === 'css' })
    const data = programDataContext(blocks, selection.filter((_, i) => {
      const item = focus[i]
      return item && 'node' in item && !anchors[i] && !item.business
    }))
    for (const hit of data) related.push({ ...add(hit.file, hit.offset, hit.text), place: hit.place, status: hit.status })
    // The stored JSX literal can predate the local override. A match supplies
    // source context, never the identity of a rendered component instance.
    if (jsxCaptions.length) {
      const members = files.flatMap(file => file.target?.kind === 'instance' && file.target.instanceId === id && file.programMember
        ? [{ path: file.path, get source() { return file.content } }] : [])
      for (const label of programJsxLabels(members)) {
        if (related.length >= 7) break
        if (jsxCaptions.some(caption => caption.tag === label.tag && caption.text === label.text))
          nearby({ path: label.path, text: label.source }, label.node.start, label.node.end)
      }
    }
    // Keep independent terms such as keys and fixed control labels. A second
    // caption search mustn't fill a keyed row's context with its namesakes.
    for (const caption of captions) if (selection.length !== 1 || !data.some(hit => hit.text.includes(caption))) literals.add(caption)
    const css = blocks.filter(block => block.css)
    for (const { block, offset, text, conditions } of relatedStyleBlocks(css, [...runtimeSelectors], styleIndex?.targets)) {
      styles.push({ ...add(block.file, block.start + offset, text), conditions })
    }
    const terms = [...attributes, ...[...literals, ...selectors].flatMap(s => ['"' + s + '"', "'" + s + "'", '`' + s + '`'])]
    for (const block of blocks) {
      if (block.css) continue
      for (const query of terms) {
        if (related.length >= 7) break
        for (const hit of literalTextMatches(block.text, query, { limit: 2 }).matches)
          nearby(block.file, block.start + hit.offset, block.start + hit.offset + hit.matchLength)
      }
    }
  } else {
    // A prior local rewrite may exist only in authoring.records. Expose the
    // actual override, not a same-valued literal elsewhere in the program.
    const records = instance.authoring?.records
    const authorFile = records && files.find(file => file.binding?.kind === 'instance-authoring' && file.binding.instanceId === id)
    if (authorFile?.content && records) for (const field of webAuthorText(source, records)) {
      if (related.length >= 7) break
      if (!field.record.overrides.text || !instruction.includes(field.current)) continue
      const text = '"text": ' + JSON.stringify(field.current)
      const position = authorFile.content.indexOf(JSON.stringify(field.key) + ': {')
      if (position < 0) continue
      const offset = authorFile.content.indexOf(text, position)
      if (offset >= 0) related.push({ ...add(authorFile, offset, text), place: field.place, status: field.status })
    }
    const inputs = [html, ...modules.filter(file => file.kind === 'js')]
    const matches = scanPageText(inputs).entries.filter(item => instruction.includes(item.text))
    for (const entry of matches.sort((a, b) => b.text.length - a.text.length)) for (const hit of entry.occurrences) {
      if (related.length >= 7) break
      const file = inputs.find(input => input.path === hit.path)!
      nearby(file, hit.start, hit.end)
    }
  }
  const routes = inspectProgramRoutes(source)
  if (routes) observed.add(path)
  // A complete manuscript already carries canvas edits. For a directory-only
  // brief keep the other fields' edits alongside the source paths.
  const currentEdits = () => {
    const records = instance.authoring?.records
    if (!records) return
    const shown = new Set(selection.map(item => item.kind === 'course-instance' && item.authorField?.authorKey))
    const rest = Object.entries(records).filter(([key]) => !shown.has(key))
    if (rest.length) return webAuthorChanges({ data: instance.data, authoring: { records: Object.fromEntries(rest) } })
  }
  return { focus, anchors, unsavedText: unsavedProgramText(saved, id, [html, ...modules]), observed: [...observed], related: related.length ? related : undefined, styles: styles.length ? styles : undefined,
    currentEdits, routeBase: routes && { path, source, routes } }
}
