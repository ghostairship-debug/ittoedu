import { nativeFrameSource } from '../../shared/html/nativeFrameSource'
import { buildToc, id, type ProjectData } from './guolingProject'
import { sharedPageSource } from './sharedPageSource'

type Page = ProjectData['deck']['pages'][number]

export function sharedPageTitle(title: string, index: number) {
  return id.safeParse(title).data ?? '第 ' + (index + 1) + ' 页'
}

/** Place the program once and keep its source order separate from deck order.
 * The existing entry retains its identity, so links and selected layers survive. */
export function sharedPageImport(page: Page, source: string,
  newId: (index: number) => string = () => crypto.randomUUID()): Page[] | undefined {
  if (page.view || !/\.html?$/i.test(page.path)) return
  // Import unwraps eligible compiled documents before this step. A retained
  // player owns its nested frame, which the GLX navigator cannot address.
  if (nativeFrameSource(source)) return
  const group = sharedPageSource(source)
  if (!group || group.pages.length < 2) return
  const { path, width, height, chapter, chapterPath } = page
  return group.pages.map((item, index) => ({
    ...(index === 0 ? page : { id: newId(index), path, width, height, chapter, chapterPath }),
    title: sharedPageTitle(item.title, index),
    view: { group: page.id, kind: group.kind, index, ...(item.key && { key: item.key }) },
  }))
}

/** A single original may have been imported by an older release or newly
 * written by an agent. Never guess how to distribute a user's layers. */
export function expandedSingleHtmlDeck(deck: ProjectData['deck'], canvas: ProjectData['canvas'], source: string) {
  if (deck.pages.length !== 1 || deck.sections?.length || deck.teacher) return
  const page = deck.pages[0]
  if (page.outlets?.length || page.requires || page.demo || page.nextPageId ||
      canvas.blocks.length || canvas.states.length || canvas.cameras.length) return
  // Repeated reads of the same old project must resolve to the same IDs.
  const pages = sharedPageImport(page, source, index => page.id + '-view-' + (index + 1))
  if (pages) return { ...deck, pages, toc: buildToc(pages) }
}

/** Only the in-memory deck changes. The saved source, attachments and
 * on-disk archive are left untouched. */
export function expandSingleHtmlDeck(assets: Record<string, Uint8Array>) {
  const key = '.guoling/deck.json'
  const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  if (!assets[key]) return
  try {
    const deck: ProjectData['deck'] = JSON.parse(decode.decode(assets[key]))
    const page = deck.pages[0]
    if (deck.pages.length !== 1 || page.view || !/\.html?$/i.test(page.path) || !assets[page.path]) return
    const canvas: ProjectData['canvas'] = JSON.parse(decode.decode(assets['.guoling/canvas.json']))
    const expanded = expandedSingleHtmlDeck(deck, canvas, decode.decode(assets[page.path]))
    if (expanded) assets[key] = new TextEncoder().encode(JSON.stringify(expanded))
  } catch {
    // A projection is optional. The normal project reader owns diagnostics
    // for malformed packages and can still open an unrecognised program.
  }
}
