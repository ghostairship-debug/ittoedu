import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { usesToc } from '../../core/v2/chapterOperations'
import type { ProjectData } from '../../core/v2/guolingProject'
import { pathKey } from '../../core/v2/projectPaths'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { imageMimeFromUrl, mapSrcsetUrls } from '../../shared/html/responsiveImage'
import type { FramePatch, FrameStep, FrameText } from '../../shared/html/v2/glxFrameControl'
import { bytesToDataUrl } from '../export/base64'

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
  const inputs = ({ deck, canvas, bindings, manifest }: ProjectData) => JSON.stringify([
    deck.pages.map(p => [p.id, p.path]), deck.pages.find(p => p.id === pageId)?.nextPageId, usesToc(deck),
    targets(canvas.cameras), targets(canvas.states), bindings.publicCells, bindings.trials, manifest.media,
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
    return old instanceof Uint8Array && next instanceof Uint8Array && old.length === next.length &&
      old.every((value, i) => value === next[i])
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

function textParts(nodes: Tree.ChildNode[]) {
  const parts: FrameText[] = []
  for (const node of nodes) {
    if ('value' in node) parts.push({ text: node.value })
    else if ('tagName' in node && node.tagName === 'span' && node.attrs.length === 1 &&
        node.attrs[0].name === 'style' && node.childNodes.length === 1 && 'value' in node.childNodes[0] &&
        !/url\s*\(/i.test(node.attrs[0].value)) {
      parts.push({ text: node.childNodes[0].value, style: node.attrs[0].value })
    } else return
  }
  return parts
}

/** Only authored leaves and a single text run split by inline formatting.
 * No program source or event handlers are sent into the sandbox. */
export function framePatches(before: string, after: string, project: ProjectData, owner: string): FramePatch[] | undefined {
  if (before === after) return []
  const changes: FramePatch[] = []
  const attrs = (node: Tree.Element) => new Map(node.attrs.map(a => [a.name, a.value]))
  const children = (node: Tree.ParentNode) => node.childNodes.filter(n => n.nodeName !== '#comment')
  function walk(a: Tree.ParentNode, b: Tree.ParentNode, path: FrameStep[]): boolean {
    const old = children(a), next = children(b)
    if (old.length !== next.length || old.some((n, i) => n.nodeName !== next[i].nodeName)) {
      if (!path.length || /^(script|style|textarea|title|noscript|template|iframe|option|select)$/.test(path.at(-1)!.name)) return false
      const raw = (node: Tree.ChildNode, source: string) => {
        const pos = node.sourceCodeLocation
        return pos ? source.slice(pos.startOffset, pos.endOffset) : node
      }
      let child = 0, end = old.length, right = next.length
      while (child < Math.min(end, right) && raw(old[child], before) === raw(next[child], after)) child++
      while (child < Math.min(end, right) && raw(old[end - 1], before) === raw(next[right - 1], after)) { end--; right-- }
      const from = textParts(old.slice(child, end)), to = textParts(next.slice(child, right))
      if (!from || !to || ![from, to].some(parts => parts.length === 1 && parts[0].style === undefined) ||
          [...from, ...to].filter(n => n.style !== undefined).length !== 1) return false
      changes.push({ kind: 'format', path, child, from, to })
      return true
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
  return walk(parseHtmlSourceDocument(before), parseHtmlSourceDocument(after), []) ? changes : undefined
}
