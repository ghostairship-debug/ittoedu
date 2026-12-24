import { inspectHtmlSource, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import type { HtmlSourceToken } from '../../../shared/html/htmlSourceScanner'
import { HTML_AUTHORING_DATA_ID, analyzeHtmlAuthoringRecords, patchHtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { hasHtmlTextOverrides, hasLiveStyles, liveField, liveStyleAddress, liveStyles, readHtmlTextOverrides,
  removeHtmlTextOverride, writeLiveStyle } from '../../../shared/html/liveEdit'
import { splitCssAxes } from '../../../shared/html/preview/authoringDom'
import type { LiveTarget } from '../../../shared/html/liveTarget'
import { overwrittenText } from '../../../shared/html/v2/documentWrites'
import { prepareHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import type { HtmlSourceAddress, HtmlSourceEditLeafCommand } from '../../../shared/html/sourceEditCommands'
import { inlineDragProperties, visualTranslation } from '../../../shared/html/v2/dragHitSync'
import { patchCompositionInlineStyle } from '../../../shared/composition/inlineStyle'

/** Only inspect the recovery data after the user opens the dialog. The
 * existence of saved differences does not depend on this session's undo log. */
export function hasHtmlChanges(source: string, undoDepth: number, tokens?: readonly HtmlSourceToken[]) {
  if (undoDepth > 0) return true
  const marked = (html: string) => hasHtmlTextOverrides(html) || hasLiveStyles(html) || html.includes(HTML_AUTHORING_DATA_ID)
  // Preview already has the start tags. Embedded scripts and media are
  // neither new author records nor part of the toolbar's lookup.
  return tokens ? tokens.some(token => token.kind === 'start-tag' && (token.name === 'script' || token.name === 'style')
    && marked(source.slice(token.span.start, token.span.end))) : marked(source)
}

export type HtmlSavedChange = {
  kind: '旧手改' | '仅此处' | '局部样式'
  id: string
  label: string
  before: string
  after: string
  text?: string
  sourceKey?: string
  style?: { selector: string; guard?: LiveTarget['guard']; field: string; patch: Record<string, string | null> }
}

const styleNames: Record<string, string> = {
  color: '文字颜色', 'background-color': '背景颜色', 'font-size': '字号', 'font-weight': '字重', 'font-family': '字体',
  'font-style': '斜体', 'line-height': '行距', 'text-decoration': '文字修饰', 'text-align': '对齐',
  rotate: '旋转', scale: '缩放', width: '宽度', height: '高度', translate: '位移',
}

// Restore just one axis relative to the object's own position before the
// first gesture. Removing the last displacement returns control to CSS.
function savedStyles(source: string) {
  const changes: HtmlSavedChange[] = []
  for (const [key, properties] of liveStyles(source)) {
    const address = liveStyleAddress(key)
    const view = address.guard && 'view' in address.guard && address.guard.view
    const label = view ? address.selector + ' · ' + (view.text || view.selector) : address.selector
    const add = (name: string, field: string, after: string, before = '沿用网页样式', value: string | null = null) => {
      changes.push({ kind: '局部样式', id: key + ':' + field, label: label + ' · ' + field, before, after, sourceKey: key + '{',
        style: { ...address, field, patch: { [name]: value } } })
    }
    for (const [name, value] of Object.entries(properties)) {
      if (name.startsWith('--gl-') || name === 'display' && properties['--gl-auto-box']) continue
      if (name === 'translate') {
        const current = splitCssAxes(value), initial = splitCssAxes(properties['--gl-origin-translate'] ?? '')
        const axes = [current[0] ?? '0px', current[1] ?? '0px', ...current.slice(2)]
        const original = [initial[0] ?? '0px', initial[1] ?? '0px', ...initial.slice(2)]
        const modified = axes.flatMap((v, i) => v === original[i] ? [] : [i])
        if (modified.length) {
          for (const index of modified) {
            const next = [...axes]
            next[index] = original[index] ?? '0px'
            add(name, ['X', 'Y', 'Z'][index], axes[index], next[index], modified.length > 1 ? next.join(' ') : null)
          }
          continue
        }
      }
      add(name, styleNames[name] ?? name, value)
    }
  }
  return changes
}

export function htmlSavedChanges(source: string) {
  const changes: HtmlSavedChange[] = readHtmlTextOverrides(source).map(({ id, ...row }) => ({
    kind: '仅此处', id, label: row.selector + ' · 文字 ' + (row.index + 1),
    sourceKey: JSON.stringify(row).slice(1, -1).replaceAll('<', '\\u003c'),
    before: row.before, after: row.after, text: row.after,
  }))
  changes.push(...savedStyles(source))
  if (source.includes(HTML_AUTHORING_DATA_ID)) {
    const records = analyzeHtmlAuthoringRecords(source).authoringRecords
    for (const [id, { binding, kind, overrides }] of Object.entries(records)) {
      if (!binding.textRevision && !Object.keys(overrides).length) continue
      const text = binding.textRevision?.text ?? overrides.text
      const leaf = binding.path.at(-1)
      const extra = Object.entries(overrides).filter(([name]) => name !== 'text')
      const summary = [
        overrides.src && ('图片 ' + overrides.src.slice(0, 120)),
        overrides.inlineImage && ('段落图片 ' + overrides.inlineImage.alt),
        overrides.style && ('样式 ' + JSON.stringify(overrides.style).slice(0, 240)),
        overrides.geometry && ('位置和尺寸 ' + JSON.stringify(overrides.geometry)),
      ].filter(Boolean).join('，')
      changes.push({ kind: '旧手改', id, label: leaf?.attributes?.id ? '#' + leaf.attributes.id : id,
        before: kind === 'image' ? binding.baseline.slice(0, 120) : binding.textRevision?.baseline ?? binding.baseline,
        after: [text, summary].filter(Boolean).join(' · '),
        // Never discard a style, image or transform when moving just the text.
        text: extra.length ? undefined : text })
    }
  }
  return changes
}

/** The user picks a specific source run, including among identical captions.
 * The position comes from the current source, never a search for the old words. */
export type HtmlRecoveryAddress = HtmlSourceAddress | LiveTarget
export function htmlRecoveryTargets(source: string, live?: LiveTarget, replacement?: string) {
  const targets: { label: string; value: string; key: string; address: HtmlRecoveryAddress }[] = []
  const destination = liveField(source, live)
  if (live && destination && destination.value !== replacement)
    targets.push({ label: '当前画面选区 · ' + live.selector, key: 'selected', value: destination.value, address: live })
  function visit(nodes: HtmlSourceNode[], label: string) {
    for (const node of nodes) {
      if (node.kind === 'text' && node.address && node.value)
        targets.push({ label: label + ' · 字符 ' + (node.address.from + 1), key: String(node.address.from), value: node.value, address: node.address })
      if (node.kind !== 'element' || /^(head|template|noscript|iframe)$/.test(node.name)) continue
      const { id, class: classes } = node.attributes
      const item = id ? '#' + id : classes ? node.name + '.' + classes.split(/\s+/)[0] : node.name
      visit(node.children, [label.split(' › ').at(-1), item].filter(Boolean).join(' › '))
    }
  }
  visit(inspectHtmlSource(source).roots, '')
  return targets
}

export function clearHtmlSavedChange(source: string, change: HtmlSavedChange, destination?: HtmlRecoveryAddress) {
  if (change.style) return writeLiveStyle(source, change.style, change.style.patch)
  if (destination && 'selector' in destination) {
    const field = liveField(source, destination)
    if (!field || change.text === undefined || field.value === change.text) throw new Error('无法确认新位置，请重新选择文字。')
    const next = field.replace(change.text)
    if (next === source) throw new Error('新位置尚未写入，原记录已保留。')
    source = next
  } else if (destination) {
    if (change.text === undefined || destination.kind !== 'text') throw new Error('请选择要接收文字的正文位置。')
    if (overwrittenText(source, destination.from)) throw new Error('页面程序会重写这处文字，请另选正文位置。')
    const edit = prepareHtmlSourceEdit(source, { type: 'text', target: destination, text: change.text })
    if (!edit.ok) throw new Error(edit.message)
    source = edit.source
  }
  if (change.kind === '仅此处') return removeHtmlTextOverride(source, change.id)
  const analysis = analyzeHtmlAuthoringRecords(source)
  const remaining = new Set(Object.keys(analysis.authoringRecords))
  if (!remaining.delete(change.id)) throw new Error('旧手改已变化，请重新选择。')
  if (!remaining.size && !Object.keys(analysis.frameSources).length) return patchHtmlAuthoringRecords(source, {})
  const saved = analysis.legacyData(remaining)!
  return source.slice(0, saved.start) + saved.text + source.slice(saved.end)
}

export type HtmlOriginalChange = {
  field: '文字' | 'X' | 'Y'
  label: string
  before: string
  after: string
  command: HtmlSourceEditLeafCommand
}

function positionChanges(old: HtmlSourceNode, node: HtmlSourceNode, before: string, source: string, label: string) {
  const changes: HtmlOriginalChange[] = []
  if (!old.address || !node.address || old.attributes.style === node.attributes.style) return changes
  const a = inlineDragProperties(old.attributes.style), b = inlineDragProperties(node.attributes.style)
  const move = a.get('translate') !== b.get('translate')
  // The original translation may be in a matching CSS rule, not on the tag.
  const prior = move ? visualTranslation(before, old.address.from) : undefined
  const live = move ? visualTranslation(source, node.address.from) : undefined
  for (const axis of [0, 1] as const) {
    const patch: Record<string, string | null> = {}
    const from: string[] = [], to: string[] = []
    // Opposing pins keep the size of a stretched box. Restore the pair together.
    for (const side of axis ? ['top', 'bottom'] : ['left', 'right']) {
      if (a.get(side) === b.get(side)) continue
      patch[side] = a.get(side) ?? null
      from.push(side + ' ' + (a.get(side) ?? '沿用样式表'))
      to.push(side + ' ' + (b.get(side) ?? '沿用样式表'))
    }
    if (prior?.provable && live?.provable) {
      const original = prior.axes[axis] ?? '0px', current = live.axes[axis] ?? '0px'
      if (original !== current) {
        const axes = [live.axes[0] ?? '0px', live.axes[1] ?? '0px', ...live.axes.slice(2)]
        axes[axis] = original
        const remaining = axes[1 - axis] !== (prior.axes[1 - axis] ?? '0px') || axes[2] !== prior.axes[2]
        patch.translate = remaining ? axes.join(' ') + (live.important ? ' !important' : '') : a.get('translate') ?? null
        from.push('位移 ' + original)
        to.push('位移 ' + current)
      }
    }
    if (!from.length) continue
    const remove = old.attributes.style === undefined &&
      !patchCompositionInlineStyle(node.attributes.style ?? '', patch).trim()
    changes.push({ field: axis ? 'Y' : 'X', label, before: from.join('，'), after: to.join('，'),
      command: remove ? { type: 'attributes', target: node.address, patch: { style: null } }
        : { type: 'style', target: node.address, patch } })
  }
  return changes
}

function identity(node: HtmlSourceNode) {
  const { style: _, ...attributes } = node.attributes
  return JSON.stringify([node.name, Object.entries(attributes).sort()])
}

function group(nodes: HtmlSourceNode[]) {
  const matches = new Map<string, HtmlSourceNode[]>()
  for (const node of nodes) {
    const key = identity(node)
    const list = matches.get(key)
    if (list) list.push(node)
    else matches.set(key, [node])
  }
  return matches
}

// A page split can leave one of several otherwise identical sections. Only
// pair it by its own unchanged heading when that heading identifies exactly
// one section on both sides. The body text is never used as an identifier.
function sectionsByHeading(nodes: HtmlSourceNode[], source: string) {
  const index = new Map<string, HtmlSourceNode | undefined>()
  for (const section of nodes) {
    const heading = section.children.find(child => /^h[1-6]$/.test(child.name))
    if (!heading?.address || !heading.children.some(child => child.kind === 'text')) continue
    const key = source.slice(heading.address.from, heading.address.to)
    index.set(key, index.has(key) ? undefined : section)
  }
  return index
}

/** Pair children within the same parent. No search by displayed words, and
 * no transfer of a changed slot between indistinguishable siblings. */
export function htmlOriginalChanges(before: string, source: string) {
  const changes: HtmlOriginalChange[] = []
  if (before === source) return changes
  function compare(left: HtmlSourceNode[], right: HtmlSourceNode[], parent: string) {
    const a = group(left), b = group(right)
    const sameSlots = left.length === right.length && left.every((n, i) => identity(n) === identity(right[i]))
    for (const [key, current] of b) {
      const previous = a.get(key)
      if (!previous) continue
      if (previous.length !== current.length && /^(section|article)$/.test(current[0].name)) {
        const originals = sectionsByHeading(previous, before)
        for (const [title, section] of sectionsByHeading(current, source)) {
          const old = originals.get(title)
          if (section && old) compare([old], [section], parent)
        }
        continue
      }
      if (previous.length !== current.length) continue
      if (current[0].kind === 'text') {
        if (!sameSlots) continue
        current.forEach((node, i) => {
          const old = previous[i].value
          if (node.address && old !== undefined && node.value !== undefined && node.value !== old) {
            changes.push({ field: '文字', label: parent, before: old, after: node.value,
              command: { type: 'text', target: node.address, text: old } })
          }
        })
        continue
      }
      const changed = current.map((node, index) => ({ node, old: previous[index] })).filter(({ node, old }) =>
        !node.address || !old.address || source.slice(node.address.from, node.address.to) !== before.slice(old.address.from, old.address.to))
      if (changed.length !== 1 || current.length > 1 && !sameSlots) continue
      const [{ node, old }] = changed
      if (node.kind !== 'element' || /^(head|template|noscript|iframe)$/.test(node.name)) continue
      const attr = node.attributes
      const name = attr.id ? '#' + attr.id : attr['data-key'] || attr['aria-label'] || attr.class
      const label = node.name + (name ? ' ' + name : '') + (current.length > 1 ? ' ' + (current.indexOf(node) + 1) : '')
      const place = [parent.split(' › ').at(-1), label].filter(Boolean).join(' › ')
      changes.push(...positionChanges(old, node, before, source, place))
      compare(old.children, node.children, node.name === 'html' || node.name === 'body' ? '' : place)
    }
  }
  compare(inspectHtmlSource(before).roots, inspectHtmlSource(source).roots, '')
  return changes.sort((a, b) => a.command.target.from - b.command.target.from)
}

export function restoreHtmlOriginal(source: string, change: HtmlOriginalChange) {
  const edit = prepareHtmlSourceEdit(source, change.command)
  if (!edit.ok) throw new Error(edit.message)
  return edit.source
}
