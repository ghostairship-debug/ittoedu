import { pathKey } from './projectPaths'
import { independentHtmlPages } from '../../shared/html/independentHtmlSlides'
import { localReference } from '../../shared/html/v2/glxLocalReference'

/** Work only with the already adopted closure. Each leaf stays beside the
 * original entry, so the pages share one set of relative dependencies. */
export function independentPages(entry: string, source: string, occupied: string[], read: (path: string) => string | undefined,
  bySection = false) {
  const pages = independentHtmlPages(source, href => {
    const path = localReference(entry, href)
    return path ? read(path) : undefined
  }, bySection, entry)
  if (!pages) return
  const dir = entry.slice(0, entry.lastIndexOf('/') + 1)
  const ext = entry.slice(entry.lastIndexOf('.'))
  const taken = new Set(occupied.filter(path => path.startsWith(dir)).map(path => pathKey(path.slice(dir.length).split('/')[0]!)))
  let index = 2
  return pages.map(({ title, html }, i) => {
    if (!i) return { path: entry, title, html }
    let name: string
    do { name = 'page-' + index++ + ext } while (taken.has(pathKey(name)))
    return { path: dir + name, title, html }
  })
}
