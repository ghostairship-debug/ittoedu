import { blocksForPage, type ProjectData } from './guolingProject'
import { deliveryFiles } from './glxDeliveryFiles'

/** Each editable placement counts once. Follow loaded scripts and embedded
 * pages through the same package edges used to deliver the project. */
export function sourceUsages(project: ProjectData, path: string) {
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
    ...deck.pages.filter(page => affected.has(page.path)).map(page => ({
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
