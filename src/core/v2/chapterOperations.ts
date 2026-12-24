import { pageChapters, type ProjectData } from './guolingProject'
import type { ProjectEditInput } from './projectEdit'

type Operation = ProjectEditInput['operations'][number]
type Deck = ProjectData['deck']
type Chapter = Deck['toc'][number]

export function usesToc(deck: Deck) {
  return deck.showToc ?? (deck.toc.filter(node => node.chapter).length > 1 || deck.toc.some(node => node.children?.length))
}

export function chapterMembers(node: Chapter): string[] {
  return node.children ? node.children.flatMap(chapterMembers) : node.pageIds
}

export function chapterRuns(toc: Deck['toc'], depth = 1): { depth: number; pageIds: string[] }[] {
  return toc.flatMap(node => [
    ...(node.chapter ? [{ depth, pageIds: chapterMembers(node) }] : []),
    ...(node.children ? chapterRuns(node.children, depth + 1) : []),
  ])
}

// A page inserted into a chapter inherits that chapter. Splitting a chapter
// keeps its defaults on both surviving runs, and a rename keeps its members.
export function regroupBackgrounds(before: Deck, deck: Deck) {
  if (!deck.sections?.length) return
  const previous = new Map(before.pages.map(p => [p.id, pageChapters(p)]))
  const current = new Map(deck.pages.map(p => [p.id, pageChapters(p)]))
  const sections = deck.sections
  const next = chapterRuns(deck.toc).flatMap(run => {
    const { depth, pageIds } = run
    const path = current.get(pageIds[0])!.slice(0, depth)
    const retained = pageIds.filter(id => path.every((name, i) => previous.get(id)?.[i] === name))
    const match = sections.find(s => s.depth === depth && (retained.length
      ? retained.some(id => s.pageIds.includes(id))
      : s.pageIds.every(id => pageIds.includes(id))))
    return match ? [{ ...run, background: match.background }] : []
  })
  if (next.length) deck.sections = next
  else delete deck.sections
}

export type ChapterAction =
  | { type: 'add', path: string[], pageIds: string[] }
  | { type: 'rename', at: number[], name: string }
  | { type: 'remove', at: number[] }
  | { type: 'move', at: number[], parent: number[], index: number }

/** Expand a TOC gesture into one project.edit batch for the observed revision.
 * Index paths identify particular runs, even when chapter names repeat. New
 * chapters start at the first selected page. Removing a chapter lifts its
 * contents one level. No independent, writable chapter tree survives the edit. */
export function chapterOperations(deck: Deck, action: ChapterAction): ProjectEditInput['operations'] {
  const pages = new Map(deck.pages.map((p, index) => [p.id, { index, path: p.chapterPath ?? (p.chapter ? [p.chapter] : []) }]))
  function move(pageIds: string[], to: number, path: (pageId: string) => string[]): Operation[] {
    const moves = pageIds.map((pageId, i) => ({
      op: 'page.move' as const, pageId, index: to + i, chapterPath: path(pageId),
    }))
    // Moving a contiguous run later must place its tail first so subsequent
    // removals from the head leave the final indices intact.
    return to > pages.get(pageIds[0])!.index ? moves.reverse() : moves
  }
  if (action.type === 'add') {
    const { path, pageIds } = action
    if (!path.length || !pageIds.length || new Set(pageIds).size !== pageIds.length || pageIds.some(key => !pages.has(key))) {
      throw new Error('invalid-chapter-selection')
    }
    return move(pageIds, Math.min(...pageIds.map(key => pages.get(key)!.index)), () => path)
  }
  const root: Chapter = { pageIds: [], children: structuredClone(deck.toc) }
  function locate(indices: number[]) {
    let node = root
    const path: string[] = []
    for (const i of indices) {
      const child: Chapter | undefined = node.children?.[i]
      if (!child?.chapter) throw new Error('chapter-not-found')
      path.push(child.chapter)
      node = child
    }
    return { node, path }
  }
  const { at } = action
  if (!at.length) throw new Error('chapter-not-found')
  const { node } = locate(at)
  const ids = chapterMembers(node)
  const suffix = (key: string) => pages.get(key)!.path.slice(at.length)
  if (action.type !== 'move') {
    const parent = locate(at.slice(0, -1)).path
    if (action.type === 'rename') parent.push(action.name)
    return ids.map(pageId => ({ op: 'page.update', pageId, patch: { chapterPath: parent.concat(suffix(pageId)) } }))
  }
  if (at.every((i, depth) => action.parent[depth] === i)) throw new Error('chapter-cycle')
  const target = locate(action.parent)
  locate(at.slice(0, -1)).node.children!.splice(at.at(-1)!, 1)
  // A leaf becoming a parent keeps its own pages in an anonymous run.
  const siblings = target.node.children?.filter(child => chapterMembers(child).length) ?? [{ pageIds: target.node.pageIds }]
  if (!Number.isInteger(action.index) || action.index < 0 || action.index > siblings.length) throw new Error('invalid-chapter-index')
  siblings.splice(action.index, 0, node)
  target.node.children = siblings
  return move(ids, chapterMembers(root).indexOf(ids[0]), key => [...target.path, node.chapter!, ...suffix(key)])
}
