import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { readerMathFields } from '../../shared/document/readerMath'
import { documentSourceReplacement } from '../../shared/document/sourceMerge'
import { renderDocumentMath } from '../../shared/document/render'
import { escapeHtmlText } from '../../shared/html/htmlSourceEscaping'
import { usesToc } from '../../core/v2/chapterOperations'
import type { ProjectData } from '../../core/v2/guolingProject'
import { pathKey } from '../../core/v2/projectPaths'
import { readHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { observedTextPatch } from '../../shared/html/observedText'
import { entryStyleChanges } from '../../shared/html/developmentEntryStyles'
import { hasHtmlTextOverrides, hasLiveStyles, readHtmlTextOverrides, writeHtmlTextOverrides } from '../../shared/html/liveEdit'
import type { LiveTarget } from '../../shared/html/liveTarget'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { imageMimeFromUrl, mapSrcsetUrls } from '../../shared/html/responsiveImage'
import type { FramePatch, FrameProse, FrameStep, FrameText } from '../../shared/html/v2/glxFrameControl'
import { bytesToDataUrl } from '../export/base64'
import { allChartSettings } from './glxDataFigureSettings'

// Match compileHtml's sources of other HTML bodies. ES module imports do
// not accept HTML, but a classic script or a stylesheet may use any suffix.
function canEmbedPage(source: string | Uint8Array) {
  if (typeof source !== 'string') return true
  return scanHtmlSource(source).tokens.some(({ kind, name, attributes }) => kind === 'start-tag' &&
    (name === 'iframe' || attributes?.some(attr => {
      if (attr.name === 'srcdoc') return true
      if (!(name === 'script' && attr.name === 'src' || name === 'link' && attr.name === 'href')) return false
      try { return /\.html?$/i.test(decodeURIComponent(attr.decodedValue?.trim().split(/[?#]/)[0] ?? '')) }
      catch { return true }
    })))
}

// The preview protocol already recognizes identical compiled programs. Only
// compare inputs if it returned a new URL alongside an editable source change.
export function sameFrameInputs(a: ProjectData, b: ProjectData, path: string, pageId: string) {
  const targets = (items: { id: string; pageId: string; sourceIds?: string[] }[]) =>
    items.map(({ id, pageId, sourceIds }) => [id, pageId, sourceIds])
  function navigation(deck: ProjectData['deck']) {
    const owner = deck.pages.find(page => page.id === pageId)
    const group = owner?.view?.group
    if (!group) return [deck.pages.map(page => [page.id, page.path]), owner?.nextPageId]
    // The frame only looks up membership and fixed targets. Relative
    // turns are resolved against the live deck in the workspace.
    return [...deck.pages].sort((x,y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0)
      .map(p => p.view?.group === group ? [p.id, p.path, p.nextPageId, p.view] : [p.id, p.path])
  }
  const inputs = ({ deck, canvas, bindings, manifest }: ProjectData) => JSON.stringify([
    navigation(deck), usesToc(deck),
    targets(canvas.cameras), canvas.cameras.some(c => c.follow), targets(canvas.states), bindings.publicCells, bindings.trials, manifest.media,
  ])
  if (inputs(a) !== inputs(b) || Object.keys(a.files).length !== Object.keys(b.files).length) return false
  let embeds: boolean | undefined
  return Object.keys(a.files).every(key => {
    const old = a.files[key], next = b.files[key]
    if (key === path || old === next) return true
    // A retained page can skip several preview registrations. A deck link
    // depends on its destination ID/path, not the destination HTML body.
    if (/\.html?$/i.test(key) && typeof old === 'string' && typeof next === 'string' &&
        a.deck.pages.some(p => p.path === key)) return !(embeds ??= canEmbedPage(a.files[path]) || canEmbedPage(b.files[path]))
    if (!(old instanceof Uint8Array && next instanceof Uint8Array && old.length === next.length)) return false
    for (let i = 0; i < old.length; ++i) if (old[i] !== next[i]) return false
    return true
  })
}

// Compare with the data URL compiled for the preview, including the old
// picture variants on undo. Never ask the sandbox to resolve a project path.
function imageValue(value: string | undefined, name: string, project: ProjectData, path: string) {
  if (value === undefined) return null
  let valid = true
  const resolve = (ref: string) => {
    if (/^data:image\//i.test(ref)) return ref
    if (!/^(?:[a-z][\w+.-]*:|\/|#)/i.test(ref)) {
      const base = path.split('/').map(encodeURIComponent).join('/')
      const url = new URL(ref, 'https://glx.invalid/' + base)
      let target: string
      try { target = pathKey(decodeURIComponent(url.pathname.slice(1))) }
      catch { valid = false; return ref }
      const file = Object.keys(project.files).find(key => pathKey(key) === target)
      const mime = file && imageMimeFromUrl(file)
      if (file && mime) {
        const data = project.files[file]
        return bytesToDataUrl(typeof data === 'string' ? new TextEncoder().encode(data) : data, mime) + url.hash
      }
    }
    valid = false
    return ref
  }
  const result = name === 'srcset' ? mapSrcsetUrls(value.trim(), resolve) : resolve(value.trim())
  return valid ? result : undefined
}

function textParts(nodes: Tree.ChildNode[], span: 'span' | 'tspan') {
  const parts: FrameText[] = []
  for (const node of nodes) {
    if ('value' in node) parts.push({ text: node.value })
    else if ('tagName' in node && node.tagName === span && node.attrs.length === 1 &&
        node.attrs[0].name === 'style' && node.childNodes.length === 1 && 'value' in node.childNodes[0] &&
        !/url\s*\(/i.test(node.attrs[0].value)) {
      parts.push({ text: node.childNodes[0].value, style: node.attrs[0].value })
    } else return
  }
  return parts
}

const formulaSpan = (node: Tree.ChildNode) => 'tagName' in node && node.tagName === 'span' &&
  node.attrs.some(a => a.name === 'role' && a.value === 'math')
const paragraph = /^(p|h[1-6]|blockquote|li)$/
// Only the changed run crosses the frame boundary. A program or form next
// to it is untouched, and moving one inside the run still requires a reload.
function prose(nodes: Tree.ChildNode[], inline: boolean): FrameProse[] | undefined {
  const parts: FrameProse[] = []
  for (const node of nodes) {
    if ('value' in node) {
      if (!inline && node.value.trim()) return
      parts.push(node.value)
      continue
    }
    if (!('tagName' in node) || !node.sourceCodeLocation?.startTag) return
    const tag = node.tagName
    const columns = !inline && tag === 'div' && node.attrs.some(a => a.name === 'style' && /(?:^|;)\s*columns\s*:/.test(a.value))
    if (inline ? !/^(span|b|strong|em|i|u|s|small|mark|code|sub|sup|br)$/.test(tag) : !columns && !paragraph.test(tag)) return
    const math = formulaSpan(node)
    if (node.attrs.some(a => !/^(id|class|style|lang|dir|title)$/.test(a.name) &&
        !(math && (a.name === 'role' || a.name === 'aria-label')) ||
        a.name === 'style' && /url\s*\(|image-set\s*\(|\\/i.test(a.value))) return
    if (math) {
      const child = node.childNodes[0]
      if (node.childNodes.length !== 1 || !('value' in child)) return
      const input = escapeHtmlText(child.value)
      const [field] = readerMathFields(input)
      if (!field || field.start || field.end !== input.length) return
      // Only the same renderer's trusted output as the offline page. Never pass source HTML.
      try {
        parts.push({ tag, attrs: node.attrs.map(a => [a.name, a.value]), children: [],
          math: renderDocumentMath(field.latex, field.display) })
      } catch { return }
      continue
    }
    const children = prose(node.childNodes, !columns)
    if (!children) return
    parts.push({ tag, attrs: node.attrs.map(a => [a.name, a.value]), children })
  }
  return parts
}

// Use the exact local edit already resolved and checked by prepareInlineEdit.
// Never infer a visual update from a difference in arbitrary program code.
type Caption = Extract<FramePatch, { kind: 'caption' }>
type LocalSheet = Extract<FramePatch, { kind: 'local-sheet' }>
// Keep the current source and small changed ranges, not a copy of every
// multi-megabyte program. A history edge is used only if it reproduces the
// requested source exactly, in either direction.
type LiveChange = { offset: number; removed: string; added: string; patches: FramePatch[]; reverse: FramePatch[] }
type LiveHistory = { source: string; cursor: number; changes: LiveChange[] }
const liveHistory = new WeakMap<HTMLIFrameElement, LiveHistory>()

export function rememberLivePatches(frame: HTMLIFrameElement, from: string, to: string, patches: FramePatch[], reverse: FramePatch[]) {
  const existing = liveHistory.get(frame)
  const history: LiveHistory = existing?.source === from ? existing : { source: from, cursor: 0, changes: [] }
  const change = documentSourceReplacement(from, to)
  if (!change) return
  history.changes.length = history.cursor
  history.changes.push({ offset: change.from, removed: from.slice(change.from, change.to), added: change.text, patches, reverse })
  liveHistory.set(frame, history)
}
function knownPatches(frame: HTMLIFrameElement, before: string, after: string) {
  const history = liveHistory.get(frame)
  if (!history || history.source !== before && history.source !== after) return
  // A frame may ask for the same transition twice before its receipt.
  const repeat = history.source === after
  for (const undo of [false, true]) {
    const step = history.changes[history.cursor - Number(repeat ? !undo : undo)]
    if (!step) continue
    const { offset, removed, added } = step
    const from = undo ? added : removed, to = undo ? removed : added
    // Compare both untouched spans without constructing and flattening a
    // second copy of an entire standalone page (often mostly embedded media).
    if (before.length - from.length !== after.length - to.length ||
        !before.startsWith(from, offset) || !after.startsWith(to, offset) ||
        before.slice(0, offset) !== after.slice(0, offset) ||
        before.slice(offset + from.length) !== after.slice(offset + to.length)) continue
    history.source = after
    if (!repeat) history.cursor += undo ? -1 : 1
    return undo ? step.reverse : step.patches
  }
}

function localSheet(before: string, after: string): LocalSheet | undefined {
  const sheet = entryStyleChanges(before, after)?.[0]
  if (sheet?.live && !/url\s*\(|@import/i.test(sheet.css))
    return { kind: 'local-sheet', before: sheet.expected, after: sheet.css }
}

// Restoring a display edit from the source panel has no current canvas hit.
// Match the editor-owned records in both directions so unrelated script
// changes never get mistaken for a caption, including on undo and redo.
function overridePatches(before: string, after: string): Caption[] | undefined {
  if (!hasHtmlTextOverrides(before) && !hasHtmlTextOverrides(after)) return
  try {
    const old = readHtmlTextOverrides(before), next = readHtmlTextOverrides(after)
    const visible = (records: typeof old) => records.filter(row => !row.detached)
    const previousRows = visible(old), nextRows = visible(next)
    const from = new Map(previousRows.map(row => [row.id, row])), to = new Map(nextRows.map(row => [row.id, row]))
    if (from.size !== previousRows.length || to.size !== nextRows.length) return
    const patches: Caption[] = []
    for (const id of new Set([...from.keys(), ...to.keys()])) {
      const left = from.get(id), right = to.get(id)
      if (left && right && left.before !== right.before) return
      const row = (left ?? right)!
      const previous = left?.after ?? row.before, current = right?.after ?? row.before
      if (previous !== current) patches.push({ kind: 'caption', selector: row.selector, index: row.index,
        guard: row.guard, before: previous, after: current })
    }
    if (!patches.length && JSON.stringify(old) === JSON.stringify(next)) return
    if (writeHtmlTextOverrides(before, next) === after && writeHtmlTextOverrides(after, old) === before)
      return patches
  } catch { /* A hand-edited reader requires a normal source refresh. */ }
}

export function rememberLiveCaption(frame: HTMLIFrameElement, from: string, to: string, target: LiveTarget, after: string, textOnly: string) {
  if (target.index === undefined || !target.text || target.text === after) return
  const patches: (Caption | LocalSheet)[] = [{ kind: 'caption', selector: target.selector, index: target.index, guard: target.guard, before: target.text, after }]
  if (to !== textOnly) {
    const sheet = localSheet(textOnly, to)
    if (!sheet) return
    patches.push(sheet)
  }
  rememberLivePatches(frame, from, to, patches, patches.map(patch => ({ ...patch, before: patch.after, after: patch.before })))
}

function cellText(node: Tree.ChildNode): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(cellText).join('') : ''
}

/** Authored leaves, inline formatting and ordinary paragraph layout.
 * No program source or event handlers are sent into the sandbox. */
export function framePatches(before: string, after: string, project: ProjectData, owner: string, frame?: HTMLIFrameElement): FramePatch[] | undefined {
  if (before === after) return []
  const known = frame && knownPatches(frame, before, after)
  if (known) return known
  const captions = overridePatches(before, after)
  if (captions) {
    if (!frame) return captions
    rememberLivePatches(frame, before, after, captions, captions.map(patch => ({ ...patch, before: patch.after, after: patch.before })))
    return knownPatches(frame, before, after)
  }
  if (hasLiveStyles(before) || hasLiveStyles(after)) {
    const sheet = localSheet(before, after)
    if (sheet) {
      if (frame && liveHistory.has(frame)) {
        rememberLivePatches(frame, before, after, [sheet], [{ ...sheet, before: sheet.after, after: sheet.before }])
        return knownPatches(frame, before, after)
      }
      return [sheet]
    }
  }
  const changes: FramePatch[] = []
  // Table figures read their source cells once at startup. A text patch would
  // update the table but leave its plotted values at the previous revision.
  const plotted = new Set(allChartSettings(before).flatMap(({ value }) => value.sheet ? [] : value.grid.flat()))
  let readingChanged = false
  const attrs = (node: Tree.Element) => new Map(node.attrs.map(a => [a.name, a.value]))
  const children = (node: Tree.ParentNode) => node.childNodes.filter(n => n.nodeName !== '#comment')
  function walk(a: Tree.ParentNode, b: Tree.ParentNode, path: FrameStep[]): boolean {
    const old = children(a), next = children(b)
    const structural = old.length !== next.length || old.some((n, i) => n.nodeName !== next[i].nodeName)
    const parent = path.at(-1)?.name ?? ''
    const container = /^(body|main|article|div|section|ol|ul)$/.test(parent)
    const inlineMath = paragraph.test(parent) && old.some(formulaSpan)
    if (structural || inlineMath || container && old.some(n => paragraph.test(n.nodeName))) {
      if (!path.length || /^(script|style|textarea|title|noscript|template|iframe|option|select)$/.test(path.at(-1)!.name)) return false
      const raw = (node: Tree.ChildNode, source: string) => {
        const pos = node.sourceCodeLocation
        return pos ? source.slice(pos.startOffset, pos.endOffset) : node
      }
      let child = 0, end = old.length, right = next.length
      while (child < Math.min(end, right) && raw(old[child], before) === raw(next[child], after)) child++
      while (child < Math.min(end, right) && raw(old[end - 1], before) === raw(next[right - 1], after)) { end--; right-- }
      const removed = old.slice(child, end), added = next.slice(child, right)
      if (structural) {
        const span = 'namespaceURI' in a && a.namespaceURI === 'http://www.w3.org/2000/svg' ? 'tspan' : 'span'
        const from = textParts(removed, span), to = textParts(added, span)
        if (from && to && [from, to].some(parts => parts.length === 1 && parts[0].style === undefined) &&
            [...from, ...to].filter(n => n.style !== undefined).length === 1) {
          changes.push({ kind: 'format', path, child, from, to })
          return true
        }
      }
      // Two adjacent paragraphs can swap while every tag stays the same.
      // Move the nodes, rather than rewriting the text under each listener.
      const destinations = !structural && removed.length > 1 && new Set(added.map(n => raw(n, after)))
      const moved = destinations && removed.some((n, i) => paragraph.test(n.nodeName) &&
        raw(n, before) !== raw(added[i], after) && destinations.has(raw(n, before)))
      if (structural || moved || inlineMath && (removed.some(formulaSpan) || added.some(formulaSpan))) {
        if (!container && !paragraph.test(parent)) return false
        const from = prose(removed, !container), to = prose(added, !container)
        if (!from || !to) return false
        changes.push({ kind: 'prose', path, child, size: old.length, from, to })
        return true
      }
    }
    let index = 0, sheet = 0
    for (let i = 0; i < old.length; i++) {
      const left = old[i], right = next[i]
      if ('value' in left && 'value' in right) {
        if (left.value === right.value) continue
        const tag = path.at(-1)?.name
        if (!tag || /^(script|textarea|title|noscript|template|iframe)$/.test(tag)) return false
        changes.push({ kind: tag === 'style' ? 'sheet' : 'text', path, child: i, before: left.value, after: right.value })
        continue
      }
      if (!('tagName' in left) || !('tagName' in right)) continue
      const from = attrs(left), to = attrs(right)
      if (plotted.size && (left.tagName === 'td' || left.tagName === 'th') &&
          plotted.has(from.get('id') ?? '') && cellText(left).trim() !== cellText(right).trim()) {
        readingChanged = true
        return false
      }
      const record = Array.from(from).find(([name, value]) => value && /^data-(id|key|code|slug|uuid)$/.test(name))
      const target = [...path, { name: left.tagName, index: index++, id: from.get('id') ?? '',
        classes: from.get('class') ?? '', record, sheet: left.tagName === 'style' ? sheet++ : undefined }]
      for (const name of new Set([...from.keys(), ...to.keys()])) {
        if (from.get(name) === to.get(name)) continue
        if (left.tagName === 'img' && (name === 'src' || name === 'srcset') ||
            left.tagName === 'source' && name === 'srcset' && path.at(-1)?.name === 'picture') {
          const previous = imageValue(from.get(name), name, project, owner)
          const value = imageValue(to.get(name), name, project, owner)
          if (previous === undefined || value === undefined) return false
          changes.push({ kind: 'image', name, path: target, previous, value })
          continue
        }
        if (name === 'hidden') {
          changes.push({ kind: 'hidden', path: target, previous: from.get(name) ?? null, value: to.get(name) ?? null })
          continue
        }
        if (name !== 'style' && name !== 'data-jump') return false
        changes.push({ kind: name, path: target, before: from.get(name) ?? '', after: to.get(name) ?? '' })
      }
      if ('content' in left && 'content' in right) {
        const l = left.sourceCodeLocation!, r = right.sourceCodeLocation!
        if (before.slice(l.startOffset, l.endOffset) !== after.slice(r.startOffset, r.endOffset)) return false
      } else if (!walk(left, right, target)) return false
    }
    return true
  }
  if (walk(readHtmlSourceDocument(before), readHtmlSourceDocument(after), [])) return changes
  if (readingChanged) return
  // Only a single proven literal change can be synchronized into a running
  // record. The frame receives ordinals and text, never the program itself.
  const patch = observedTextPatch(before, after)
  if (patch) return [{ kind: 'record', ...patch }]
}
