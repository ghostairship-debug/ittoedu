import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { usesToc } from '../../core/v2/chapterOperations'
import type { ProjectData } from '../../core/v2/guolingProject'
import { parseHtmlSourceDocument } from '../../shared/html/htmlSourceParser'
import type { FramePatch, FrameStep } from '../../shared/html/v2/glxFrameControl'

// The preview protocol already recognizes identical compiled programs. Only
// compare inputs if it returned a new URL alongside an editable source change.
export function sameFrameInputs(a: ProjectData, b: ProjectData, path: string, pageId: string) {
  const targets = (items: { id: string; pageId: string; sourceIds?: string[] }[]) =>
    items.map(({ id, pageId, sourceIds }) => [id, pageId, sourceIds])
  const inputs = ({ deck, canvas, bindings, manifest }: ProjectData) => JSON.stringify([
    deck.pages.map(p => p.id), deck.pages.find(p => p.id === pageId)?.nextPageId, usesToc(deck),
    targets(canvas.cameras), targets(canvas.states), bindings.publicCells, bindings.trials, manifest.media,
  ])
  if (inputs(a) !== inputs(b) || Object.keys(a.files).length !== Object.keys(b.files).length) return false
  return Object.keys(a.files).every(key => {
    const old = a.files[key], next = b.files[key]
    if (key === path || old === next) return true
    return old instanceof Uint8Array && next instanceof Uint8Array && old.length === next.length &&
      old.every((value, i) => value === next[i])
  })
}

/** Derive edits only for leaves in the same parsed tree. No program source,
 * event handlers, source paths or project data are sent into the sandbox. */
export function framePatches(before: string, after: string): FramePatch[] | undefined {
  if (before === after) return []
  const changes: FramePatch[] = []
  const attrs = (node: Tree.Element) => new Map(node.attrs.map(a => [a.name, a.value]))
  const children = (node: Tree.ParentNode) => node.childNodes.filter(n => n.nodeName !== '#comment')
  function walk(a: Tree.ParentNode, b: Tree.ParentNode, path: FrameStep[]): boolean {
    const old = children(a), next = children(b)
    if (old.length !== next.length) return false
    let index = 0, sheet = 0
    for (let i = 0; i < old.length; i++) {
      const left = old[i], right = next[i]
      if (left.nodeName !== right.nodeName) return false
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
