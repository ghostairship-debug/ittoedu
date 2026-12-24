import { parse, type DefaultTreeAdapterMap } from 'parse5'
import type { ProjectData } from '../v2/guolingProject'
import type { ImageRegion } from '../../shared/workbench/glxImageDisplay'

type Block = ProjectData['canvas']['blocks'][number]

// Keep the SVG in an inert <img>. Only the coordinates of named, connected
// layers enter the reader. The page destination belongs to the placement.
export function svgRegions(block?: Block, source?: string | Uint8Array, includeDisabled = false): ImageRegion[] {
  if (!block?.outlets?.length || !/\.svg$/i.test(block.path) || typeof source !== 'string' ||
    !source.includes('data-glx-hit')) return []
  const regions: ImageRegion[] = []
  const exits = new Map(block.outlets.filter(o => includeDisabled || !o.disabled).map(o => [o.id, o]))
  function visit(node: DefaultTreeAdapterMap['node']) {
    if ('attrs' in node && node.namespaceURI === 'http://www.w3.org/2000/svg') {
      const field = (key: string) => node.attrs.find(a => a.name === key)?.value
      const id = field('id'), hit = field('data-glx-hit')
      const outlet = id && exits.get('svg:' + id)
      if (outlet && hit) {
        const values = hit.trim().split(/\s+/).map(Number)
        const [ratio, left, top, width, height] = values
        if (values.length === 5 && values.every(Number.isFinite) && ratio > 0 && width > 0 && height > 0)
          regions.push({ ratio, left, top, width, height, outlet, label: field('aria-label') || id })
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(source))
  return regions
}

export const previewSvgLinks = `for(const button of document.querySelectorAll('[data-svg-outlet]'))
  button.addEventListener('click',event=>parent.postMessage({type:'glx.navigate',
    outlet:JSON.parse(button.dataset.svgOutlet).id, trigger:'click',
    input:event.pointerType || (event.detail ? 'mouse' : 'keyboard')},'*'))`
