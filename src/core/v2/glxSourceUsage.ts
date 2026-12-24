import { blocksForPage, type ProjectData } from './guolingProject'
import { deliveryFiles } from './glxDeliveryFiles'

export function pagePlacements({ deck }: ProjectData, paths: string | Set<string>, currentPageId?: string) {
  // Several page cards can address the same running placement. Preserve
  // the selected card as its representative when validating an inline edit.
  const placements = new Map<string, typeof deck.pages[number]>()
  for (const page of deck.pages) {
    if (typeof paths === 'string' ? page.path !== paths : !paths.has(page.path)) continue
    const key = page.view ? JSON.stringify([page.path, page.view.group]) : JSON.stringify([page.id])
    if (!placements.has(key) || page.id === currentPageId) placements.set(key, page)
  }
  return Array.from(placements.values())
}

export function directPlacementCount(project: ProjectData, path: string) {
  return pagePlacements(project, path).length + project.canvas.blocks.filter(b => b.path === path).length
}

/** Each editable placement counts once. Follow loaded scripts and embedded
 * pages through the same package edges used to deliver the project. */
export function sourceUsages(project: ProjectData, path: string, currentPageId?: string) {
  const { deck, canvas } = project
  const affected = new Set([path])
  if (/\.[cm]?[jt]sx?$/i.test(path) || /\.html?$/i.test(path) &&
      Object.values(project.files).some(text => typeof text === 'string' && /<iframe\b/i.test(text))) {
    const parents = new Map<string, Set<string>>()
    deliveryFiles(project, new Set([...deck.pages, ...canvas.blocks].map(item => item.path)), undefined, (file, owner) => {
      if (!parents.has(file)) parents.set(file, new Set())
      parents.get(file)!.add(owner)
    })
    for (const name of affected) for (const parent of parents.get(name) ?? []) affected.add(parent)
  }
  return [
    ...pagePlacements(project, affected, currentPageId).map(page => ({
      pageId: page.id, blockId: undefined, path: page.path, label: page.title + ' · 页底稿', locked: false,
    })),
    ...canvas.blocks.filter(block => affected.has(block.path)).map(block => {
      const page = deck.pages.find(p => p.id === block.pageId)
      const n = blocksForPage(project, block.pageId).reverse().indexOf(block) + 1
      return { pageId: block.pageId, blockId: block.id, path: block.path, locked: !!block.locked,
        label: (block.global ? '全局' : page?.title) + ' · ' + (block.name || (n ? '图层 ' + n : block.path)) }
    }),
  ]
}
