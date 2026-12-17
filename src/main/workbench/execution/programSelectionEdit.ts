import { cssLanguage } from '@codemirror/lang-css'
import { readTrialAuthorField } from '../../../core/course/trialAuthorField'
import { componentProjectFiles } from '../../../core/projectFiles/componentPlatform/projection'
import { escapeHtmlAttribute, escapeHtmlText } from '../../../shared/html/htmlSourceEscaping'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { parseHtmlSourceDocument } from '../../../shared/html/htmlSourceParser'
import { decodeHtmlEntities, parseHtmlStartTag, type HtmlSpan } from '../../../shared/html/htmlSourceScanner'
import type { DocumentModel } from '../../../shared/workbench/document'
import type { ToolTarget } from '../../../shared/workbench/tools'
import type { ProgramEditAnchor } from './programSelectionContext'
import { indexStyleTargets } from './relatedCssRules'

/** Host-only coordinates from the same source observed by the project writer. */
export interface ProgramEditBase {
  path: string
  source: string
  selector: string
  target: Extract<ToolTarget, { kind: 'course-instance' }>
  startTag: HtmlSpan
  overrides?: Record<string, string>
  text?: string
  valueSpan?: HtmlSpan
  style?: string
  styleSpan: HtmlSpan
}

const marker = 'data-guoling-local'

/** The selector and declaration block remain ordinary, independently editable CSS.
 * Only a single, still-identifiable rule belongs to the local style shortcut. */
function localStyle(source: string, selector: string) {
  const root = parseHtmlSourceDocument(source).childNodes.find(n => 'tagName' in n && n.tagName === 'html')
  if (!root || !('tagName' in root)) return
  const head = root.childNodes.find(n => 'tagName' in n && n.tagName === 'head')
  const body = root.childNodes.find(n => 'tagName' in n && n.tagName === 'body')
  if (!head || !('tagName' in head) || !body || !('tagName' in body)) return
  const matches = head.childNodes.filter(n => 'tagName' in n && n.tagName === 'style'
    && n.attrs.some(attr => attr.name === marker && attr.value === selector))
  if (!matches.length) {
    // parse5 also provides positions for fragments with implied head/body.
    const at = head.sourceCodeLocation?.endTag?.startOffset ?? head.childNodes.at(-1)?.sourceCodeLocation?.endOffset
      ?? body.sourceCodeLocation?.startOffset ?? body.childNodes[0]?.sourceCodeLocation?.startOffset
    return at === undefined ? undefined : { styleSpan: { start: at, end: at } }
  }
  const matched = matches[0]!
  if (matches.length !== 1 || !('tagName' in matched)) return
  const block = matched.sourceCodeLocation
  if (!block?.startTag || !block.endTag) return
  const css = source.slice(block.startTag.endOffset, block.endTag.startOffset)
  const rule = cssLanguage.parser.parse(css).topNode.firstChild, contents = rule?.getChild('Block')
  if (rule?.name !== 'RuleSet' || rule.nextSibling || !contents || css.slice(0, contents.from).trim() !== selector) return
  return { style: css.slice(contents.from + 1, contents.to - 1).trim(),
    styleSpan: { start: block.startOffset, end: block.endOffset } }
}

export function prepareProgramEdit(model: DocumentModel, target: ToolTarget, anchor: ProgramEditAnchor): ProgramEditBase | undefined {
  const { selector, path, valueSpan } = anchor
  if (!selector || model.kind !== 'course-v10' || target.kind !== 'course-instance'
    || target.instanceId !== model.project.entry?.rootInstanceId || target.stateId || target.from !== undefined || target.to !== undefined) return
  const field = target.authorField, instance = model.project.instances[target.instanceId]
  if (!instance || instance.authoring?.programLink || !field?.authorKey || !field.binding
    || field.bindingStatus && field.bindingStatus !== 'bound' || field.scope?.['document:path'] || field.scope?.['html:frame']) return
  const file = componentProjectFiles(model.project, model.resources, path).find(item => item.path === path)
  if (file?.target?.kind !== 'instance' || file.target.instanceId !== instance.id || !file.content) return
  const source = file.content, local = localStyle(source, selector), start = anchor.elementSpan.start
  const tag = parseHtmlStartTag(source, start)
  if (!local || !tag || local.styleSpan.end > start) return
  const overrides = instance.authoring?.records?.[field.authorKey]?.overrides
  const base = { path, source, target, selector, startTag: { start, end: tag.end }, overrides: overrides?.style, ...local }
  // A DOM identity can locate the owning element without authorizing a
  // dynamic value, live state or manual override to become literal HTML.
  if (field.kind !== 'text' || !valueSpan || field.binding.textSlot || field.binding.context?.length
    || overrides?.text !== undefined || readTrialAuthorField(source, field)) return base
  const text = decodeHtmlEntities(source.slice(valueSpan.start, valueSpan.end).replace(/\r\n?/g, '\n'))
  return text === field.binding.baseline && text === field.initialValue ? { ...base, text, valueSpan } : base
}

/** Re-locate after a commit, even if the selected text itself was rewritten.
 * Never substitute a same-looking label found elsewhere in the file. */
export function refreshProgramEdit(base: ProgramEditBase, model: DocumentModel): ProgramEditBase | undefined {
  const { target, path, selector } = base, field = target.authorField!
  if (model.kind !== 'course-v10' || target.instanceId !== model.project.entry?.rootInstanceId) return
  const source = componentProjectFiles(model.project, model.resources, path).find(item => item.path === path)?.content
  if (!source) return
  const overrides = model.project.instances[target.instanceId]?.authoring?.records?.[field.authorKey!]?.overrides ?? {}
  const found = createHtmlSourceLocator(source).locateAuthorRecord({ kind: field.kind, scope: field.scope,
    binding: field.binding!, overrides }, field.authorKey!, true)
  if (!found || indexStyleTargets(source).select(found.elementSpan.start)?.selector !== selector) return
  const authorField = { ...field, initialValue: found.value, binding: { ...field.binding!, path: found.path, baseline: found.value } }
  const refreshed = prepareProgramEdit(model, { ...target, authorField },
    { path, selector, elementSpan: found.elementSpan, valueSpan: found.valueSpan ?? undefined })
  // A new source baseline cannot prove the runtime caption became static.
  return refreshed && base.text === undefined ? { ...refreshed, text: undefined, valueSpan: undefined } : refreshed
}

function selectedRule(selector: string, style: string) {
  // Native CSS nesting keeps combinators, custom properties and media queries
  // under the selected element. Wider rules go through ordinary source edits.
  const css = selector + ' {\n' + style + '\n}'
  const tree = cssLanguage.parser.parse(css), rule = tree.topNode.firstChild
  const outside = () => { throw new Error('局部样式只改选中元素与后代。跨对象样式请用源码 edits。') }
  if (rule?.name !== 'RuleSet' || rule.nextSibling || rule.to !== css.length || /<\/style[\s/>]/i.test(css)) outside()
  tree.iterate({ enter(node) {
    if (node.type.isError) throw new Error('局部样式语法无法识别，请核对规则体或改用源码 edits。')
    if (node.name === 'KeyframesStatement' || node.name === 'ImportStatement'
      || node.name === 'AtKeyword' && /^@(?:font-face|property|page|namespace)$/i.test(css.slice(node.from, node.to))) outside()
    if (node.name === 'SiblingSelector' && node.node.firstChild?.name === 'SiblingOp' && node.node.parent?.name !== 'ArgList') outside()
    if (node.name === 'NestingSelector') {
      for (let child = node.node, parent = child.parent; parent && parent.name !== 'RuleSet'; child = parent, parent = parent.parent) {
        if (parent.name === 'ArgList') outside()
        if (parent.name === 'SiblingSelector' && child.from === parent.from) outside()
        if ((parent.name === 'DescendantSelector' || parent.name === 'ChildSelector') && child.from === parent.from) break
      }
    }
  } })
  return '<style ' + marker + '="' + escapeHtmlAttribute(selector, '"') + '">' + css + '</style>'
}

/** Widen a duplicate literal only as far as needed for project.apply's exact
 * source check. The coordinator still owns rebase, conflict and atomic commit. */
function uniqueEdit(source: string, span: HtmlSpan, replacement: string) {
  let start = span.start, end = span.end
  if (start === end) end = Math.min(source.length, end + 7)
  for (let margin = 16; ; margin *= 2) {
    const old = source.slice(start, end)
    if (old && source.indexOf(old) === start && source.indexOf(old, start + 1) < 0)
      return { old, new: source.slice(start, span.start) + replacement + source.slice(span.end, end) }
    start = Math.max(0, span.start - margin)
    end = Math.min(source.length, span.end + margin)
  }
}

export function compileProgramEdit(base: ProgramEditBase, input: { text?: string; style?: string }, latestModel?: DocumentModel) {
  if (input.text === undefined && input.style === undefined) throw new Error('请提交所选文案或局部样式。')
  if (latestModel) {
    const latest = refreshProgramEdit(base, latestModel)
    const conflict = (message: string) => Object.assign(new Error(message + '已保留当前稿。'), { code: 'target-conflict' })
    if (!latest) throw conflict('无法唯一确认当前选区，请核对最新来源。')
    if (input.text !== undefined && latest.text !== base.text)
      throw conflict('选区文字已由「' + base.text?.slice(0, 160) + '」改为「' + (latest.text?.slice(0, 160) ?? '动态或覆盖值')
        + '」，未采用建议「' + input.text.slice(0, 160) + '」。')
    if (input.style !== undefined && (latest.style !== base.style || JSON.stringify(latest.overrides) !== JSON.stringify(base.overrides)))
      throw conflict('选区样式已有改动，请核对最新样式。')
  }
  const edits: { old: string; new: string }[] = []
  let source = base.source
  const tag = base.startTag
  // Pin the element even when only the stylesheet changes. Keep the delimiters
  // as rebase neighbours so an independent caption change can still coexist.
  const guardTag = () => {
    const span = { start: tag.start + 1, end: tag.end - 1 }
    edits.push(uniqueEdit(source, span, source.slice(span.start, span.end)))
  }
  if (input.text !== undefined) {
    if (!base.valueSpan || base.text === undefined) throw new Error('当前选区不是可直接写回的静态文字，请使用可写文字句柄或实际数据源。')
    const value = base.valueSpan
    // Include the owning tag in the same exact match. If large SVG artwork or
    // embedded media precedes the caption, keep the two anchors separately.
    const start = value.start - tag.end > 512 ? value.start : tag.start
    if (start === value.start) guardTag()
    const encoded = input.text === base.text ? source.slice(value.start, value.end) : escapeHtmlText(input.text)
    const edit = uniqueEdit(source, { start, end: value.end }, source.slice(start, value.start) + encoded)
    edits.push(edit)
    source = source.replace(edit.old, () => edit.new)
  }
  if (input.style !== undefined) {
    const style = input.style.trim()
    if (input.text === undefined) guardTag()
    // The head precedes the selected body text, so that edit cannot shift
    // the style location. Match against the actual intermediate source.
    edits.push(uniqueEdit(source, base.styleSpan, style ? selectedRule(base.selector, style) : ''))
  }
  return { path: base.path, edits }
}
