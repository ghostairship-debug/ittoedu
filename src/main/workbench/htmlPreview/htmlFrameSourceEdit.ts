import { promises as fs } from 'node:fs'
import { patchHtmlChildSource, UnresolvedHtmlAuthoringEdit } from '../../../shared/html/htmlAuthoringRecords'
import { htmlFrameBase, inlineHtmlFrameSource, relativeHtmlFrameReference } from '../../../shared/html/htmlFrameAuthoring'
import { escapeHtmlAttribute, locateHtmlFrame } from './htmlSourceLocator'
import type { ComponentAuthorRecord, DragBasis } from '../../../shared/html/preview/contracts'
import type { DocumentResources } from '../../../shared/workbench/document'
import type { HtmlPreviewEditContext } from './HtmlPreviewService'
import { resolveHtmlPreviewResource } from './htmlPreviewResources'

// A child loaded from this untitled document has a source in its own resource
// map. Replace it in the same history entry, without editing a sibling file.
function draftFrameSource(resources: DocumentResources, base: string, observed: string) {
  const packages = Object.entries(resources.components).filter(([dir, files]) =>
    base.startsWith(dir + '/') && Object.hasOwn(files, base.slice(dir.length + 1)))
  const asset = Object.hasOwn(resources.assets, base)
  if (packages.length + Number(asset) !== 1) return
  const [dir, files] = packages[0] ?? ['', resources.assets]
  const path = dir ? base.slice(dir.length + 1) : base
  const bytes = files[path]!
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
  if (original.slice(bom.length) !== observed) return
  return (source: string) => {
    const edited = { ...files, [path]: new TextEncoder().encode(bom + source) }
    return dir ? { ...resources, components: { ...resources.components, [dir]: edited } } : { ...resources, assets: edited }
  }
}

async function stillCurrent(context: HtmlPreviewEditContext, base: string, observed: string) {
  const filename = await resolveHtmlPreviewResource(context.rootRealPath, base)
  if (!filename) return false
  try {
    const opened = await context.readOpenedSource?.(filename)
    if (opened?.dirty) return opened.model.kind === 'text' && opened.model.source === observed
    return new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(filename)) === observed
  } catch { return false }
}

type FrameEdit = { source: string; resources?: DocumentResources; change?: { from: number; to: number; inserted: number } }
const root = 'https://entry.invalid/project/'
function unresolved(): never { throw new UnresolvedHtmlAuthoringEdit('无法定位该子页的本地源码。') }

/** A saved file can be shared by multiple pages. Localize just the selected
 * instance to a native srcdoc. The parent text transaction then owns undo,
 * redo and save. Never publish edits to an external file as a side effect. */
export async function editHtmlFrameSource(source: string, key: string, record: ComponentAuthorRecord,
  context: HtmlPreviewEditContext, draft?: DocumentResources,
  basis?: DragBasis): Promise<FrameEdit | undefined> {
  let chain: string[]
  try {
    const refs: unknown = JSON.parse(record.scope?.['html:sources'] ?? '[]')
    if (!Array.isArray(refs) || refs.some(ref => typeof ref !== 'string')) return unresolved()
    chain = refs
  } catch { return unresolved() }
  let next = 0
  let entryBase: URL | undefined
  const visit = async (html: string, route: string, location: URL, entry: boolean): Promise<FrameEdit | undefined> => {
    const frame = locateHtmlFrame(html, route)
    if (!frame) return unresolved()
    const { token, tokens, single } = frame
    const attrs = (name: string) => token.attributes?.filter(a => a.name === name) ?? []
    const [inline, duplicate] = attrs('srcdoc')
    if (duplicate || inline && !inline.valueSpan) return unresolved()
    let parent: URL
    const href = htmlFrameBase(tokens)?.decodedValue?.trim() ?? ''
    if (/^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(href)) return unresolved()
    try { parent = new URL(href, location) } catch { return unresolved() }
    entryBase ??= parent
    let child = inline?.decodedValue
    let target = parent
    let remaining = frame.child
    let replace: ReturnType<typeof draftFrameSource>
    // A live frame keeps its old @src address until reload. If it has
    // already been localized, keep editing the current srcdoc, never the
    // old preview bytes or a sibling pointing at the same file.
    if (remaining.startsWith('@') || !route && chain.length) {
      const [src, extra] = attrs('src')
      const value = src?.decodedValue?.trim()
      if (!value || extra || /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(value)) return unresolved()
      try { target = new URL(value, parent) } catch { return unresolved() }
      if (!target.href.startsWith(root)) return unresolved()
      // The accessible adapter reports relative to the document base. An
      // opaque child's bridge may report relative to the entry URL instead.
      const local = target.href.slice(root.length)
      const reference = [local, relativeHtmlFrameReference(target, entryBase)].find(ref =>
        (!chain.length || chain[next] === ref) && (!route || remaining === '@' + ref || remaining.startsWith('@' + ref + '/')))
      if (!reference) return unresolved()
      if (chain.length) next++
      if (route) remaining = remaining.slice(1 + reference.length)
      if (!inline) {
        let name: string
        try { name = decodeURIComponent(local.split(/[?#]/, 1)[0]!) } catch { return unresolved() }
        const observed = context.frameSources?.[name]
        if (!observed || observed.base !== name) return unresolved()
        child = observed.html
        if (draft) {
          replace = draftFrameSource(draft, name, child)
          if (!replace) return
        } else if (!await stillCurrent(context, name, child)) return
      }
    }
    if (child === undefined) return unresolved()
    const base = inline ? parent : target
    if (!remaining && next !== chain.length) return unresolved()
    const updated = remaining ? (await visit(child, remaining, base, false))?.source
      : patchHtmlChildSource({ html: child, base: base.href.slice(root.length) }, key, record, basis)
    if (updated === undefined) return
    if (child === updated) return { source: html }
    // An unshared draft resource is already independently owned. Distinct
    // queries and fragments can still point at the same resource bytes.
    if (entry && replace) {
      const shared = !single && tokens.some(other => {
        if (other === token || other.kind !== 'start-tag' || other.name !== 'iframe') return false
        const src = other.attributes?.find(a => a.name === 'src')?.decodedValue
        if (!src) return false
        try {
          const peer = new URL(src, parent)
          return peer.origin === target.origin && decodeURIComponent(peer.pathname) === decodeURIComponent(target.pathname)
        } catch { return false }
      })
      if (!shared) return { source: html, resources: replace(updated) }
    }
    const at = token.span.end - (token.selfClosing ? 2 : 1)
    const { start, end } = inline?.valueSpan ?? { start: at, end: at }
    const content = inline ? updated : inlineHtmlFrameSource(updated, target, parent)
    const encoded = escapeHtmlAttribute(content, inline?.quote || '"')
    const inserted = !inline ? ' srcdoc="' + encoded + '"' : inline.quote ? encoded : '"' + encoded + '"'
    return { source: html.slice(0, start) + inserted + html.slice(end),
      change: { from: start, to: end, inserted: inserted.length } }
  }
  return visit(source, record.scope?.['html:frame'] ?? '', new URL(root), true)
}
