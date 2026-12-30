import { cssLanguage } from '@codemirror/lang-css'
import type { DefaultTreeAdapterTypes as Html } from 'parse5'
import { DocumentSession } from '../../../core/documents/DocumentSession'
import { createTextDriver } from '../../../core/drivers/TextDriver'
import { patchCompositionInlineStyle } from '../../composition/inlineStyle'
import {
  documentSourceEdits, mergedDocumentSource, sourceEditsFromChanges,
  type SourceEdit, type SourceRangeChange,
} from '../../document/sourceMerge'
import type { DocumentOperation, DocumentPersistence, DurableDocumentState } from '../../workbench/document'
import { escapeHtmlAttribute } from '../htmlSourceEscaping'
import { parseHtmlSourceDocument } from '../htmlSourceParser'

export interface CoeditInput {
  base: string
  human: string
  ai: string
  humanChanges?: readonly SourceRangeChange[]
}

type Reason = 'missing' | 'ambiguous' | 'unsupported'
interface HumanEdit {
  /** Offset in the original source, never used as an address in the AI document. */
  from: number
  field: 'text' | 'style' | 'source' | `style.${string}`
  base: string | null
  local: string | null
  /** The AI proposal already contains this hand edit. Its authorship is ambiguous. */
  alreadyInAi?: true
}

export interface CoeditReport {
  status: 'merged' | 'conflict' | 'unplaced'
  html: string
  conflicts: (HumanEdit & { remote: string | null; remoteField?: HumanEdit['field'] })[]
  unplaced: (HumanEdit & { reason: Reason })[]
  appliedHumanEdits: HumanEdit[]
  /** On failure html stays at the untouched AI proposal and the session keeps this draft. */
  retainedHuman?: string
}

function elements(root: Html.ParentNode): Html.Element[] {
  const result: Html.Element[] = []
  function visit(parent: Html.ParentNode) {
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue
      if (child.sourceCodeLocation?.startTag) result.push(child)
      visit(child)
    }
  }
  visit(root)
  return result
}

const attr = (node: Html.Element, name: string) => node.attrs.find(a => a.name === name)?.value
const start = (node: Html.Element) => node.sourceCodeLocation!.startTag!
const apply = (base: string, edits: SourceEdit[]) => mergedDocumentSource({ base, edits, conflicts: [] })

function directText(node: Html.Element) {
  if (['script', 'style', 'noscript', 'iframe'].includes(node.tagName)) return
  const { childNodes, sourceCodeLocation } = node
  // parse5 may absorb a leading LF before the first text node, even the
  // entire contents of a textarea. Include it in the source range.
  const skipsLF = /^(pre|textarea|listing)$/.test(node.tagName)
  if (skipsLF && !childNodes.length && sourceCodeLocation?.endTag) {
    return { value: '', from: start(node).endOffset, to: sourceCodeLocation.endTag.startOffset }
  }
  const texts = node.childNodes.filter((child): child is Html.TextNode =>
    'value' in child && (childNodes.length === 1 || /\S/.test(child.value) || preservesWhitespace(node)))
  if (texts.length !== 1 || !texts[0].sourceCodeLocation) return
  const { startOffset, endOffset } = texts[0].sourceCodeLocation
  const from = skipsLF && childNodes[0] === texts[0] ? start(node).endOffset : startOffset
  return { value: texts[0].value, from, to: endOffset }
}

function preservesWhitespace(node: Html.Element) {
  return [node, ...ancestors(node)].some(element => /^(pre|textarea|code|samp|kbd|listing|xmp)$/.test(element.tagName)
    || /(?:^|;)\s*white-space\s*:\s*(?:pre|break-spaces|preserve)\b/i.test(attr(element, 'style') ?? ''))
}

export function businessAttribute({ name, value }: { name: string; value: string }) {
  return /^data-(?:id|key|item|item-id|card-id|page-id|block-id|slug|code|uuid|row-id|entry-id)$/.test(name)
    && value.trim() !== '' && value !== 'true' && value !== 'false'
}

function ancestors(node: Html.Element, stop?: Html.Element) {
  const path: Html.Element[] = []
  for (let parent = node.parentNode; parent && parent !== stop && 'tagName' in parent; parent = parent.parentNode) {
    if (parent.sourceCodeLocation?.startTag) path.push(parent)
  }
  return path
}

function sameAncestorIds(node: Html.Element, target: Html.Element) {
  const ids = (element: Html.Element) => ancestors(element).map(parent => attr(parent, 'id')).filter(Boolean)
  const left = ids(node), right = ids(target)
  return left.length === right.length && left.every((id, index) => id === right[index])
}

const parentSemantics = ['id', 'role', 'aria-label', 'aria-labelledby', 'name']
const semanticAttribute = (a: Html.Element['attrs'][number]) =>
  ((a.name === 'class' || parentSemantics.includes(a.name)) && !!a.value) || businessAttribute(a)

const svgGroup = (node: Html.Element) => node.tagName === 'g' && node.namespaceURI === 'http://www.w3.org/2000/svg'
export const svgGroupLabels = ['aria-label', 'aria-labelledby'] as const

function groupTitle(node: Html.Element) {
  if (!svgGroup(node)) return
  const titles = node.childNodes.filter((child): child is Html.Element => 'tagName' in child && child.tagName === 'title')
  if (titles.length === 1) return directText(titles[0])?.value.trim() || undefined
}

function sameParentSemantics(parent: Html.Element, other: Html.Element) {
  return parent.tagName === other.tagName
    && parentSemantics.every(name => attr(parent, name) === attr(other, name))
    && (!!attr(parent, 'id') || groupTitle(parent) === groupTitle(other))
}

/** Between a proven owner and an unkeyed child, a deleted container cannot
 * transfer its children to a different one, even inside the same keyed card. */
function sameParentBoundary(node: Html.Element, target: Html.Element, scope?: { from: Html.Element; to: Html.Element }) {
  if (scope && !sameParentSemantics(scope.from, scope.to)) return false
  const left = ancestors(node, scope?.from), right = ancestors(target, scope?.to)
  // A standalone fragment may acquire plain layout wrappers.
  if (!scope && !left.length) return right.every(parent => parent.tagName === 'div'
    && !parent.attrs.some(a => parentSemantics.includes(a.name) || businessAttribute(a)))
  if (left.length !== right.length) return false
  return left.every((parent, index) => {
    const other = right[index]
    const keys = parent.attrs.filter(businessAttribute)
    const same = (candidate: Html.Element) => sameParentSemantics(parent, candidate)
      && attr(parent, 'class') === attr(candidate, 'class') && candidate.attrs.filter(businessAttribute).length === keys.length
      && keys.every(a => attr(candidate, a.name) === a.value)
    const unique = (element: Html.Element) => !element.parentNode?.childNodes.some(sibling =>
      sibling !== element && 'tagName' in sibling && same(sibling))
    return same(other) && unique(parent) && unique(other)
  })
}

function identity(node: Html.Element, group: Html.Element[]) {
  const id = attr(node, 'id')
  if (id) return [(other: Html.Element) => attr(other, 'id') === id]
  const keys = node.attrs.filter(businessAttribute).map(a => (other: Html.Element) => attr(other, a.name) === a.value)
  // A group's own accessible name can distinguish identical captions even
  // when both its drawing order and transform changed.
  if (svgGroup(node)) {
    for (const name of svgGroupLabels) {
      const label = attr(node, name)
      if (label?.trim()) keys.push(other => svgGroup(other) && attr(other, name) === label)
    }
    const title = groupTitle(node)
    if (title) keys.push(other => groupTitle(other) === title)
  }
  return keys.filter(match => group.filter(match).length === 1)
}

// An AI node can combine keys from two originals even if only one was edited.
function hasForeignKey(node: Html.Element, target: Html.Element, before: Html.Element[]) {
  return target.attrs.some(a => (a.name === 'id' || businessAttribute(a)) && a.value
    && attr(node, a.name) !== a.value && before.some(other => attr(other, a.name) === a.value))
}

function fingerprint(node: Html.Element): string {
  const parts: string[] = []
  for (const child of node.childNodes) {
    if ('value' in child && child.value.trim()) parts.push(child.value.trim())
    if ('tagName' in child && !['script', 'style'].includes(child.tagName)) {
      const nested = fingerprint(child)
      if (nested) parts.push(nested)
    }
  }
  return parts.join('\n')
}

/** A child without its own key can be scoped by a proven card, even after reparenting. */
function locate({ node, edit }: LocalChange, before: Html.Element[], after: Html.Element[]): Html.Element | Reason {
  let scope: { from: Html.Element; to: Html.Element } | undefined
  for (const owner of [node, ...ancestors(node)]) {
    const keys = identity(owner, before)
    if (!keys.length) continue
    let target: Html.Element | undefined
    for (const match of keys) {
      const matches = after.filter(match)
      if (before.filter(match).length !== 1 || matches.length > 1) return 'ambiguous'
      if (!matches.length || matches[0].tagName !== owner.tagName) return 'missing'
      if (target && target !== matches[0]) return 'ambiguous'
      target = matches[0]
    }
    if (!target || (!attr(owner, 'id') && !sameAncestorIds(owner, target))) return 'missing'
    if (owner === node) return target
    if (hasForeignKey(owner, target, before)) return 'ambiguous'
    before = elements(owner)
    after = elements(target)
    scope = { from: owner, to: target }
    break
  }
  const semantic = node.attrs.filter(semanticAttribute)
  const candidates = (group: Html.Element[]) => group.filter(other => other.tagName === node.tagName
    && semantic.every(a => attr(other, a.name) === a.value))
  let originals = candidates(before), matches = candidates(after)
  // A changed title in a uniquely identified card can be reported as a conflict.
  // For a move, a lone replacement child of the same tag is insufficient.
  if (!(scope && edit.field === 'text' && (semantic.length || /^h[1-6]$/.test(node.tagName))
    && originals.length === 1 && matches.length === 1)) {
    const text = fingerprint(node)
    if ((!scope && !semantic.length) || !text) return 'ambiguous'
    originals = originals.filter(other => fingerprint(other) === text)
    matches = matches.filter(other => fingerprint(other) === text)
  }
  if (originals.length !== 1 || matches.length > 1) return 'ambiguous'
  return matches[0] && sameParentBoundary(node, matches[0], scope) ? matches[0] : 'missing'
}

function styleRange(source: string, node: Html.Element) {
  const tag = start(node), style = node.sourceCodeLocation!.attrs?.style
  let from = style?.startOffset ?? tag.endOffset - (source[tag.endOffset - 2] === '/' ? 2 : 1)
  if (style) while (/\s/.test(source[from - 1])) from--
  const to = style?.endOffset ?? from
  return { from, to, raw: source.slice(from, to), rest: source.slice(tag.startOffset, from) + source.slice(to, tag.endOffset) }
}

const isCustom = (name: string) => name.startsWith('--')

// Read declaration boundaries with the editor's CSS parser. A semicolon in a URL or
// quoted string is data. Repeated declarations have cascade semantics we cannot infer.
function properties(css: string) {
  const source = `x{${css}}`
  const tree = cssLanguage.parser.parse(source)
  const block = tree.topNode.firstChild?.getChild('Block')
  if (!block || block.to !== source.length) return
  const result = new Map<string, string>()
  for (let child = block.firstChild; child; child = child.nextSibling) {
    if (['{', '}', ';', 'Comment'].includes(child.name)) continue
    const colon = child.getChild(':')
    if (child.name !== 'Declaration' || !colon || !child.firstChild) return
    const name = source.slice(child.firstChild.from, child.firstChild.to)
    const key = isCustom(name) ? name : name.toLowerCase()
    if (result.has(key)) return
    result.set(key, source.slice(colon.to, child.to).trim())
  }
  return result
}

interface LocalChange {
  node: Html.Element
  edit: HumanEdit
  raw: string
  baseRaw?: string
  styleInsertion?: { offset: number; tagWithoutStyle: string }
}

/** Only the local edit stream has a known source coordinate system. Account for
 * every changed byte before allowing any of its fields into the remote tree. */
function readLocal(input: CoeditInput, before: Html.Element[], changes: SourceEdit[]) {
  const { base, human } = input
  const local = new Map(elements(parseHtmlSourceDocument(human)).map(n => [start(n).startOffset, n]))
  const proof: SourceEdit[] = [], fields: LocalChange[] = []
  let delta = 0, index = 0
  for (const node of before) {
    const from = start(node).startOffset
    while (index < changes.length && changes[index].to <= from) {
      const change = changes[index++]
      delta += change.text.length - (change.to - change.from)
    }
    const next = local.get(from + delta)
    if (!next || next.tagName !== node.tagName) continue
    const a = styleRange(base, node), b = styleRange(human, next)
    if (a.raw !== b.raw && a.rest === b.rest) {
      // When the original tag has no style, the human's actual insertion can
      // precede any attribute. Both tags are identical after stripping it.
      const styleInsertion = !a.raw ? { offset: b.from - start(next).startOffset, tagWithoutStyle: a.rest } : undefined
      const at = styleInsertion ? from + styleInsertion.offset : a.from
      proof.push({ from: at, to: styleInsertion ? at : a.to, text: b.raw })
      fields.push({ node, raw: b.raw, styleInsertion, edit: { from, field: 'style', base: attr(node, 'style') ?? null, local: attr(next, 'style') ?? null } })
    }
    const oldText = directText(node), newText = directText(next)
    if (!oldText || !newText) continue
    const baseRaw = base.slice(oldText.from, oldText.to)
    const raw = human.slice(newText.from, newText.to)
    if (baseRaw === raw) continue
    proof.push({ from: oldText.from, to: oldText.to, text: raw })
    fields.push({ node, raw, baseRaw, edit: { from, field: 'text', base: oldText.value, local: newText.value } })
  }
  if (apply(base, proof) === human) return fields
}

function cssFamily(name: string) {
  // Custom properties have independent, case-sensitive names. Standard
  // shorthands and future longhands share their first hyphen-delimited part.
  if (isCustom(name)) return name
  const property = name.replace(/^-(?:webkit|moz|ms|o)-/, '')
  if (/^(?:grid-)?(?:row-|column-)?gap(?:-|$)/.test(property)) return 'gap'
  if (/^line-height(?:-|$)/.test(property)) return 'font'
  const root = property.split('-', 1)[0]
  if (/^(top|right|bottom|left)$/.test(root)) return 'inset'
  if (/^(translate|rotate|scale)$/.test(root)) return 'transform'
  if (/^(align|justify)$/.test(root)) return 'place'
  if (root === 'columns') return 'column'
  return root
}

const cssConflict = (a: string, b: string) => cssFamily(a) === cssFamily(b)
  || (a === 'all' && !isCustom(b)) || (b === 'all' && !isCustom(a))

type Declarations = Map<string, string>

function changedProperties(base: Declarations, branch: Declarations) {
  // Reordering a shorthand and its longhand can change the cascade without
  // changing either value. Compare only declarations present on both sides.
  function order(css: Declarations, other: Declarations) {
    const previous = new Map<string, string>()
    const result = new Map<string, { previous?: string, afterAll: boolean }>()
    for (const name of css.keys()) {
      if (!other.has(name)) continue
      const family = cssFamily(name)
      result.set(name, { previous: previous.get(family), afterAll: result.has('all') && !isCustom(name) })
      previous.set(family, name)
    }
    return result
  }
  const before = order(base, branch), after = order(branch, base)
  const changed = new Set<string>()
  for (const name of new Set([...base.keys(), ...branch.keys()])) {
    const a = before.get(name), b = after.get(name)
    if (base.get(name) !== branch.get(name) || a?.previous !== b?.previous) changed.add(name)
    if (a && b && a.afterAll !== b.afterAll) {
      changed.add('all')
      changed.add(name)
    }
  }
  return [...changed]
}

/** A partial merge can hide an inherited reorder even when the changed
 * values are disjoint. Check the actual patch result against both branches. */
function independentStyle(base: Declarations, local: Declarations, other: Declarations,
  merged: Declarations | undefined, expected: [string, string][]) {
  if (!merged) return false
  const actual = [...merged]
  if (actual.length !== expected.length || expected.some(([name, value], i) =>
    actual[i][0] !== name || actual[i][1] !== value)) return false

  // A reversal already in the AI draft has ambiguous authorship. Otherwise
  // only cascade-dependent pairs must retain their local order in the result.
  function precedes(css: Declarations) {
    const index = new Map([...css.keys()].map((name, i) => [name, i]))
    return (a: string, b: string) => index.has(a) && index.has(b) && index.get(a)! < index.get(b)!
  }
  const before = [...base.keys()].filter(name => local.has(name))
  const inLocal = precedes(local)
  if (before.every((name, i) => !i || inLocal(before[i - 1], name))) return true
  const inAi = precedes(other), inResult = precedes(merged)
  for (let i = 0; i < before.length; i++) {
    for (let j = i + 1; j < before.length; j++) {
      const a = before[i], b = before[j]
      if (inLocal(b, a) && (inAi(b, a) || (cssConflict(a, b) && !inResult(b, a)))) return false
    }
  }
  return true
}

function mergeStyle(change: LocalChange, target: Html.Element, ai: string, report: CoeditReport, partial = false) {
  const { edit, raw } = change
  const remote = attr(target, 'style') ?? null
  const range = styleRange(ai, target)
  const base = properties(edit.base ?? ''), local = properties(edit.local ?? ''), other = properties(remote ?? '')
  if (base && local && other) {
    const patch = new Map<string, string | null>()
    const touched = new Set<string>()
    const remoteChanges = changedProperties(base, other)
    for (const name of changedProperties(base, local)) {
      const field: HumanEdit = { from: edit.from, field: `style.${name}`, base: base.get(name) ?? null, local: local.get(name) ?? null }
      const related = remoteChanges.find(remoteName => cssConflict(name, remoteName))
      if (related) {
        report.conflicts.push({ ...field, remoteField: `style.${related}`, remote: other.get(related) ?? null })
      } else {
        report.appliedHumanEdits.push(field)
        touched.add(cssFamily(name))
        if (field.local === null) patch.set(name, null)
      }
    }
    const replaceStyle = (text: string): SourceEdit => ({ from: range.from, to: range.to, text })
    if (remote === edit.base) {
      if (change.styleInsertion?.tagWithoutStyle === range.rest) {
        const at = start(target).startOffset + change.styleInsertion.offset
        return { patch: { from: at, to: at, text: raw }, independent: true }
      }
      return { patch: replaceStyle(raw), independent: range.raw !== raw }
    }
    if (!touched.size || !partial && report.conflicts.length) return
    const edited = (name: string) => touched.has(cssFamily(name)) || (touched.has('all') && !isCustom(name))
    const kept = [...other].filter(([name]) => !edited(name))
    const added: [string, string][] = []
    for (const entry of local) {
      const [name] = entry
      if (edited(name)) added.push(entry)
      else if (name === 'all' && added.some(([key]) => !isCustom(key))) {
        // The patcher appends replacements. Carry an unchanged all and
        // the standard declarations it precedes so edits stay on their side.
        const reset = kept.findIndex(([key]) => key === 'all')
        if (reset >= 0) {
          for (const item of kept.splice(reset)) {
            if (isCustom(item[0])) kept.push(item)
            else added.push(item)
          }
        }
      }
    }
    for (const [name, value] of added) patch.set(name, value)
    try {
      const expected = kept.concat(added)
      const hasEmptyCustom = added.some(([name, value]) => isCustom(name) && !value.trim())
      const css = hasEmptyCustom
        ? (patchCompositionInlineStyle(remote ?? '', Object.fromEntries([...patch].filter(([name, value]) => value === null || !isCustom(name) || value.trim()))),
          expected.map(([name, value]) => `${name}: ${value};`).join(' '))
        : patchCompositionInlineStyle(remote ?? '', Object.fromEntries(patch))
      const reparsed = properties(css)
      if (!reparsed || reparsed.size !== expected.length || [...reparsed].some(([k, v], i) => k !== expected[i]![0] || v !== expected[i]![1]))
        throw new Error('css roundtrip mismatch')
      return {
        patch: replaceStyle(` style="${escapeHtmlAttribute(css, '"')}"`),
        independent: independentStyle(base, local, other, reparsed, expected),
      }
    } catch { /* retain the original CSS below */ }
  }
  report.unplaced.push({ ...edit, reason: 'unsupported' })
}

function mergeText(change: LocalChange, target: Html.Element, ai: string, report: CoeditReport): SourceEdit | undefined {
  const { edit, raw, baseRaw } = change
  const text = directText(target)
  if (!text) {
    report.unplaced.push({ ...edit, reason: 'ambiguous' })
    return
  }
  const { from, to } = text
  const original = ai.slice(from, to)
  // Only ordinary text freshly wrapped on its own line permits reindentation.
  const strict = edit.base === edit.local || preservesWhitespace(change.node) || preservesWhitespace(target)
  const indent = !strict && /^\S(?:[\s\S]*\S)?$/.test(edit.base!) && /^\S(?:[\s\S]*\S)?$/.test(edit.local!)
    && /^(\r?\n[ \t]*)\S(?:[\s\S]*\S)?(\r?\n[ \t]*)$/.exec(original)
  const remote = strict ? original : indent ? text.value.replace(/^\n[ \t]*|\n[ \t]*$/g, '') : text.value
  const base = strict ? baseRaw! : edit.base, local = strict ? raw : edit.local
  if (remote === local) {
    report.appliedHumanEdits.push({ ...edit, alreadyInAi: true })
  } else if (remote !== base) {
    report.conflicts.push({ ...edit, base, local, remote })
  } else {
    report.appliedHumanEdits.push(edit)
    return { from, to, text: indent ? indent[1] + raw + indent[2] : raw }
  }
}

export function mergeCoeditHtml(input: CoeditInput): CoeditReport {
  return planCoeditHtml(input).report
}

/** A selective undo applies the inverse of known fields onto the live draft.
 * The normal coedit transaction remains all-or-nothing on conflicts. */
export function restoreMatchedHtmlFields(before: string, after: string, current: string) {
  const { report, partial } = planCoeditHtml({ base: after, human: before, ai: current }, true)
  if (report.status === 'merged') return { html: report.html, skipped: [] }
  if (partial === undefined || partial === current) return
  return { html: partial, skipped: [...report.conflicts, ...report.unplaced].map(change => change.field) }
}

function planCoeditHtml(input: CoeditInput, allowPartial = false) {
  const { base, human, ai, humanChanges } = input
  const report: CoeditReport = { status: 'merged', html: ai, conflicts: [], unplaced: [], appliedHumanEdits: [] }
  if (base === human) return { report, independent: false }
  let independent = true
  const before = elements(parseHtmlSourceDocument(base)).sort((a, b) => start(a).startOffset - start(b).startOffset)
  const after = elements(parseHtmlSourceDocument(ai))
  const hints = humanChanges && sourceEditsFromChanges(base, human, humanChanges)
  const fields = (hints && readLocal(input, before, hints)) ?? readLocal(input, before, documentSourceEdits(base, human))
  if (!fields) report.unplaced.push({ from: 0, field: 'source', base, local: human, reason: 'unsupported' })
  const edits: SourceEdit[] = []
  const claims = new Map<number, Set<number>>()
  const placements = (fields ?? []).map(change => {
    let target = locate(change, before, after)
    if (allowPartial && target === 'ambiguous') {
      // An unkeyed element can still be located for undo when the sole
      // subsequent edit is its direct text. Prove both surrounding byte
      // ranges unchanged, including all tags, attributes and siblings.
      const sameOffset = after.find(node => start(node).startOffset === start(change.node).startOffset)
      const a = directText(change.node), b = sameOffset && directText(sameOffset)
      if (sameOffset && a && b && base.slice(0, a.from) === ai.slice(0, b.from)
        && base.slice(a.to) === ai.slice(b.to)) target = sameOffset
    }
    if (target === 'ambiguous') {
      // An unrelated insertion or a title edit can shift an unkeyed
      // paragraph. Match its entire unchanged markup under the same parent
      // only if it occurs once in each version.
      const raw = (source: string, node: Html.Element) => source.slice(start(node).startOffset, node.sourceCodeLocation!.endOffset)
      const original = raw(base, change.node)
      const matches = after.filter(node => raw(ai, node) === original)
      const [only] = matches
      const unkeyedText = fingerprint(change.node) && !identity(change.node, before).length
      if (only && matches.length === 1 && sameParentBoundary(change.node, only)
        && (unkeyedText || allowPartial && start(only).startOffset === start(change.node).startOffset)
        && before.filter(node => raw(base, node) === original).length === 1) target = only
    }
    if (typeof target !== 'string') {
      const at = start(target).startOffset
      const sources = claims.get(at) ?? new Set<number>()
      sources.add(change.edit.from)
      claims.set(at, sources)
    }
    return { change, target }
  })
  for (const { change, target } of placements) {
    const { edit } = change
    if (typeof target === 'string') {
      report.unplaced.push({ ...edit, reason: target })
    } else if (claims.get(start(target).startOffset)!.size > 1 || hasForeignKey(change.node, target, before)) {
      report.unplaced.push({ ...edit, reason: 'ambiguous' })
    } else if (edit.field === 'style') {
      const style = mergeStyle(change, target, ai, report, allowPartial)
      if (style) edits.push(style.patch)
      if (!style?.independent) independent = false
    } else {
      const patch = mergeText(change, target, ai, report)
      if (patch) edits.push(patch)
      else independent = false
    }
  }
  if (report.conflicts.length || report.unplaced.length) {
    report.status = report.conflicts.length ? 'conflict' : 'unplaced'
    report.retainedHuman = human
    report.appliedHumanEdits = []
    if (allowPartial) return { report, independent: false, partial: apply(ai, edits) }
  } else report.html = apply(ai, edits)
  return { report, independent: independent && report.status === 'merged' && ai !== human && ai !== report.html }
}

/** Two branches from the same saved base: base -> human and base -> ai.
 * DocumentSession records base -> human -> merged. Undoing the agent returns
 * to human. Undoing the human may restore the independent AI branch only if
 * none of its edited fields already contains the hand edit. Equal results and
 * AI work based on the draft cannot be attributed from these snapshots. */
export async function createCoeditSession({ base, human, ai, humanChanges }: CoeditInput) {
  let checkpoint: DurableDocumentState
  const persistence: DocumentPersistence = {
    async append(state) { checkpoint = state },
    async save({ revision, binding }) {
      return { kind: 'file', path: 'memory://coedit.html', version: String(revision),
        bindingVersion: binding.kind === 'file' ? binding.bindingVersion + 1 : 1 }
    },
  }
  const session = await DocumentSession.create({
    documentId: 'coedit', epoch: 'offline', saved: true,
    binding: { kind: 'file', path: 'memory://coedit.html', bindingVersion: 0, version: '0' },
    model: { kind: 'text', source: base, resources: { assets: {}, components: {} } },
  }, createTextDriver(), persistence)

  let sequence = 0
  const replace = (source: string) => ({ type: 'command', command: { type: 'markdown.replace', source } } as const)
  async function execute(actor: 'human' | 'agent', mutation: DocumentOperation['mutation'], hints?: readonly SourceRangeChange[]) {
    const { documentId, epoch, revision } = session.readIdentity()
    const receipt = await session.execute({ documentId, epoch, baseRevision: revision, actor,
      operationId: `coedit-${++sequence}`, mutation }, hints ? { sourceChangeHints: [...hints] } : undefined)
    if ('code' in receipt) throw new Error(receipt.message)
    return receipt
  }

  function historySource(revision: number) {
    const model = session.readRevision(revision)?.model
    if (model?.kind !== 'text') throw new Error('无法读取本次合并的文档历史')
    return model.source
  }

  const local = await execute('human', replace(human), humanChanges)
  const previous = historySource(local.beforeRevision), draft = historySource(local.revision)
  const { report, independent } = planCoeditHtml({ base: previous, human: draft, ai, humanChanges })
  const merged = report.status === 'merged' ? await execute('agent', replace(report.html)) : undefined
  async function undoActor(actor: 'agent' | 'human') {
    if (actor === 'human' && (!independent || local.status !== 'applied')) {
      throw new Error('无法独立撤销人稿，AI 分支与手改不能分离')
    }
    const head = session.readUndoHead().undoHead
    // Never apply a branch to a newer edit. Native Undo/Redo can restore this same head.
    if (!merged || head?.operationId !== (merged.status === 'applied' ? merged : local).operationId) {
      throw new Error('当前稿不是本次合并结果，未撤销')
    }
    if (actor === 'agent') {
      return merged.status === 'applied'
        ? execute('human', { type: 'undo', expectedTopOperationId: merged.operationId })
        : execute('human', replace(draft))
    }
    // When only local landed, its native inverse preserves the redo stack.
    if (merged.status === 'unchanged' && ai === previous) return execute('human', { type: 'undo' })
    // The pure AI branch is not a revision on the linear history. Restore it
    // in one undoable operation, preserving its original CSS order and markup.
    return execute('human', replace(ai))
  }
  return { session, report, undoActor, readCheckpoint: () => structuredClone(checkpoint) }
}
