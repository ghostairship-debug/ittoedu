import { buildToc, pageRequirements, type ProjectData } from './guolingProject'
import { regroupBackgrounds } from './chapterOperations'
import { sharedPageSource, type SharedPageSource } from './sharedPageSource'
import { expandedSingleHtmlDeck, sharedPageTitle } from './sharedPageImport'
import { scripts } from '../../shared/html/programRouteSyntax'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { entryStyleChanges } from '../../shared/html/developmentEntryStyles'
import { hasLiveStyles } from '../../shared/html/liveEdit'

type Page = ProjectData['deck']['pages'][number]
type Rows = SharedPageSource['pages']
type Previous = Pick<ProjectData, 'deck' | 'files'>

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// A tab title can also come from the original DOM navigation button.
// Menu collections use only scripts, tags and event attributes.
function sameCollectionInputs(before: string, after: string, tabs: boolean) {
  const inputs = (source: string) => scanHtmlSource(source).tokens.filter(t =>
    t.kind === 'start-tag' || t.kind === 'end-tag' || t.rawKind === 'script' || tabs && t.kind === 'text')
  const left = inputs(before), right = inputs(after)
  return left.length === right.length && left.every((token, i) => {
    const other = right[i]
    return token.kind === other.kind && before.slice(token.span.start, token.span.end) === after.slice(other.span.start, other.span.end)
  })
}

// A source editor doesn't own independent GLX layers or incoming navigation.
// Never silently discard them or attach them to an unrelated replacement.
function checkRemoval({ deck, canvas }: ProjectData, page: Page) {
  const target = (link: { pageId?: string }) => link.pageId === page.id
  if (canvas.blocks.some(b => target(b) || b.global?.pageIds?.includes(page.id) ||
        b.onClick?.pageId === page.id || b.outlets?.some(target)) ||
      canvas.cameras.some(target) || canvas.states.some(target) ||
      deck.pages.some(other => other.nextPageId === page.id || other.outlets?.some(target) ||
        pageRequirements(other.requires).some(group => group.from?.includes(page.id))) ||
      page.outlets?.length || page.requires || page.nextPageId || deck.teacher?.pages?.includes(page.id))
    throw new Error('原件中找不到「' + page.title + '」，此页仍有关联的图层或跳转。请先在页面栏处理该页。')
}

// Match concrete record/element keys before labels. Source offsets only live
// in one revision and must not determine which layer or link follows a page.
function pairRows(old: Page[], before: Rows, rows: Rows) {
  // A partial transfer carries a complete source file with fewer GLX
  // placements. Include unplaced rows in matching, never materialise them.
  const placed = new Map(old.map(page => [page.view!.index, page]))
  const available = new Set(before.length ? before.keys() : placed.keys())
  const result = new Map<number, Page>()
  const matched = new Set<number>()
  function take(index: number, slot: number) {
    const page = placed.get(slot)
    if (page) result.set(index, page)
    matched.add(index)
    available.delete(slot)
  }
  function pair(previous: (slot: number) => string | undefined, current: (r: Rows[number]) => string | undefined) {
    const byValue = new Map<string, number[]>()
    for (const slot of available) {
      const key = previous(slot)
      if (!key) continue
      if (!byValue.has(key)) byValue.set(key, [])
      byValue.get(key)!.push(slot)
    }
    rows.forEach((row, index) => {
      if (matched.has(index)) return
      const slot = byValue.get(current(row) ?? '')?.shift()
      if (slot !== undefined) take(index, slot)
    })
  }
  const key = (i: number) => placed.get(i)?.view?.key ?? before[i]?.key
  pair(key, r => r.key)
  // A different explicit key is a removal and an insertion, even if every
  // label and position stayed the same. Only label-based rows can fall back.
  const label = (key?: string, title?: string) => !key || key === title ? title : undefined
  const oldLabel = (i: number) => before[i] ? label(key(i), before[i].title) : key(i) ? undefined : placed.get(i)?.title
  const newLabel = (row: Rows[number]) => label(row.key, row.title)
  // Two anonymous pages may have the same title. Renaming the first
  // should not transfer its layers to the second, unchanged page.
  rows.forEach((row, i) => {
    const title = newLabel(row)
    if (title !== undefined && !matched.has(i) && available.has(i) && oldLabel(i) === title) take(i, i)
  })
  pair(oldLabel, newLabel)
  // Keep renamed anonymous or title-keyed pages in their relative positions.
  const remaining = rows.map((_, i) => i).filter(i => !matched.has(i))
  const unpaired = [...available]
  for (const [n, index] of remaining.entries()) {
    const slot = remaining.length === unpaired.length ? unpaired[n] : index
    if (available.has(slot) && oldLabel(slot) !== undefined && newLabel(rows[index]) !== undefined) take(index, slot)
  }
  return result
}

function projectGroup(draft: ProjectData, current: Page[], previous: SharedPageSource | undefined,
  next: SharedPageSource | undefined, used: Set<string>) {
  const { deck } = draft
  const old = current.slice().sort((a,b) => a.view!.index - b.view!.index)
  const first = old[0], { group } = first.view!
  const prior = previous?.pages ?? []
  const rows = next?.pages ?? []
  if (next && previous?.kind === next.kind && rows.length === prior.length &&
      rows.every((row,i) => row.key === prior[i].key && row.title === prior[i].title)) return false
  const paired = pairRows(old, prior, rows)
  // A selection stays partial even if the source temporarily shrinks to
  // exactly those rows. Older decks can also reveal it by count or gaps.
  const subset = prior.length > old.length || old.some((page, i) => page.view!.partial || page.view!.index !== i)
  const placements: Page[] = []
  rows.forEach((row, index) => {
    const page = paired.get(index)
    if (subset && !page) return
    const view = { group, kind:next!.kind, index, ...(row.key && {key:row.key}), ...(subset && { partial: true as const }) }
    const title = sharedPageTitle(row.title, index)
    if (page) {
      const oldRow = prior[page.view!.index]
      const manual = !oldRow || page.title !== sharedPageTitle(oldRow.title, page.view!.index)
      placements.push({ ...page, view, title: manual ? page.title : title })
      return
    }
    const { path, width, height, chapter, chapterPath } = paired.get(index-1) ?? paired.get(index+1) ?? first
    const base = group + '-view-' + (index+1)
    let id = base, suffix = 2
    while (used.has(id)) id = base + '-' + suffix++
    used.add(id)
    placements.push({ id, title, path, width, height, chapter, chapterPath, view })
  })
  if (!placements.length) {
    if (subset && next) throw new Error('原件中已没有工程选用的页面，请先在页面栏处理这些页面。')
    // A rewritten document may now have a single ordinary HTML surface.
    // Run that document once, keeping its entry placement and decorations.
    const main = old.find(p => p.id === deck.entryPageId) ?? first
    const { view: _, ...page } = main
    placements.push(page)
    paired.set(0, main)
  }
  const kept = new Set([...paired.values()].map(p => p.id))
  for (const page of old) if (!kept.has(page.id)) {
    checkRemoval(draft,page)
    if (deck.entryPageId === page.id) deck.entryPageId = placements[0].id
  }

  // Preserve other programs and ordinary pages between these placements.
  // A manually mixed GLX order can differ from a program with a fixed order.
  const followsSource = old.every((p,i) => p.id === current[i].id)
  const chunks = new Map<string, Page[]>()
  let last: Page[] | undefined
  const leading: Page[] = []
  for (const page of placements) {
    if (kept.has(page.id)) {
      last = [...leading.splice(0), page]
      chunks.set(page.id, last)
    } else (last ?? leading).push(page)
  }
  const sorted = [...chunks.values()]
  let i = 0
  deck.pages = deck.pages.flatMap(page => {
    if (page.view?.group !== group) return [page]
    if (!kept.size) return page.id === current[0].id ? placements : []
    if (!kept.has(page.id)) return []
    return followsSource ? sorted[i++] : chunks.get(page.id)!
  })
  return true
}

/** Reconcile an external source edit in its existing document transaction.
 * The draft owns its deck. Explicit placement operations already updated
 * their views, and never go through source discovery a second time. */
export function rebindSharedPages(before: Previous, draft: ProjectData) {
  // An agent can turn a blank or ordinary one-page project into an entire
  // presentation. Apply the same placement rule as a fresh import now.
  if (draft.deck.pages.length === 1 && before.deck.pages.length === 1) {
    const page = draft.deck.pages[0], old = before.deck.pages[0]
    if (!page.view && !old.view && old.id === page.id && old.path === page.path && /\.html?$/i.test(page.path)) {
      const value = before.files[old.path], html = draft.files[page.path]
      if (typeof html !== 'string' || value === undefined || html === value ||
          typeof value !== 'string' && html === decoder.decode(value)) return false
      const expanded = expandedSingleHtmlDeck(draft.deck, draft.canvas, html)
      if (!expanded) return false
      if (page.title !== draft.manifest.title) expanded.pages[0].title = page.title
      draft.deck = expanded
      return true
    }
  }
  const groups = new Map<string, Page[]>()
  for (const page of draft.deck.pages) if (page.view) {
    if (!groups.has(page.view.group)) groups.set(page.view.group, [])
    groups.get(page.view.group)!.push(page)
  }
  if (!groups.size) return false
  const used = new Set(draft.deck.pages.map(page => page.id))
  let changed = false, markedPartial = false
  for (const [group,current] of groups) {
    const old = before.deck.pages.filter(page => page.view?.group === group)
    if (old.length !== current.length || current.some((p,i) => p.id !== old[i].id ||
        p.view!.kind !== old[i].view!.kind || p.view!.key !== old[i].view!.key || p.view!.index !== old[i].view!.index)) continue
    // A local edit of one among several uses may have forked the file.
    const html = draft.files[current[0].path], value = before.files[old[0].path]
    if (typeof html !== 'string' || value === undefined || value === html) continue
    const prior = typeof value === 'string' ? value : decoder.decode(value)
    if (html === prior) continue
    // The first drag can introduce both a style element and its scoped
    // reader. Use the same comparison as the frame patch, including undo.
    if ((hasLiveStyles(prior) || hasLiveStyles(html)) && entryStyleChanges(prior, html)) continue
    const kind = old[0].view!.kind
    if ((kind === 'tab' || kind === 'menu') && sameCollectionInputs(prior, html, kind === 'tab')) continue
    const next = sharedPageSource(html)
    // For a complete, keyed program the deck can already identify every
    // fresh row. Only changed or ambiguous identities need the old parse.
    if (next?.kind === kind && current.length === next.pages.length &&
        current.slice().sort((a,b) => a.view!.index - b.view!.index).every((page, i) => {
          const row = next.pages[i]
          return page.view!.index === i && row.key && row.key === page.view!.key &&
            page.title === sharedPageTitle(row.title, i)
        })) continue
    const previous = sharedPageSource(prior)
    // A source editor can save an incomplete script between two edits.
    // Record partial selection before losing the last parseable revision,
    // and leave placements available for reconciliation on the next edit.
    if (!next && (!previous || scripts(html, 'html', undefined, 'interactive').opaque.length)) {
      if (previous && previous.pages.length > current.length && current.some(page => !page.view!.partial)) {
        // The model adapter owns the deck, but still shares the caller's pages.
        draft.deck.pages = draft.deck.pages.map(page => page.view?.group === group
          ? { ...page, view: { ...page.view, partial: true as const } } : page)
        markedPartial = true
      }
      continue
    }
    if (projectGroup(draft,current,previous,next,used)) changed = true
  }
  if (changed) {
    // A source reorder should not silently change the starting GLX page.
    const entry = draft.manifest.entry
    const oldStart = before.deck.pages.find(p => p.path === entry)
    if (!draft.deck.entryPageId && oldStart && draft.deck.pages.find(p => p.path === entry)?.id !== oldStart.id &&
        draft.deck.pages.some(p => p.path === entry && p.id === oldStart.id))
      draft.deck.entryPageId = oldStart.id
    draft.deck.toc = buildToc(draft.deck.pages)
    regroupBackgrounds(before.deck,draft.deck)
  }
  return changed || markedPartial
}
