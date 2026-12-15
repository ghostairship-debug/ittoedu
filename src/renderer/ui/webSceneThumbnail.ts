import { hasWebContentData } from '../../components/web/sourcePreparation'
import type { ComponentInstance } from '../../shared/contracts/component-platform/project'
import { createHtmlSourceLocator } from '../../shared/html/htmlSourceLocator'

/** Resolve against the unmodified source before removing nodes. An unbound
 * record or a control requiring live layout has no inferred thumbnail target. */
function paintAuthorRecords(source: Document, html: string, records: NonNullable<ComponentInstance['authoring']>['records']) {
  if (!records) return
  const locator = createHtmlSourceLocator(html)
  for (const [key, record] of Object.entries(records)) {
    if (record.scope?.['document:path'] || record.binding.context?.length) continue
    const match = locator.locateAuthorRecord(record, key)
    if (!match) continue
    const target = match.path.reduce<Element | undefined>((parent, step) => parent?.children[step.index], source.documentElement)
    if (!target || !('style' in target)) continue
    const { text, src, style, geometry } = record.overrides
    if (record.kind === 'text' && text !== undefined) {
      const node = [...target.childNodes].filter(child => child.nodeType === 3)[record.binding.textIndex ?? 0]
      if (node?.nodeValue === match.value) node.nodeValue = text
    }
    if (record.kind === 'image' && src !== undefined) target.setAttribute('src', src)
    const css = (target as HTMLElement | SVGElement).style
    for (const [name, value] of Object.entries(style ?? {})) css.setProperty(name, value)
    if (!geometry || geometry.control || geometry.textBlock) continue
    const { width, height, translateX, translateY, rotation, scaleX, scaleY } = geometry
    if (width !== undefined) css.width = width + 'px'
    if (height !== undefined) css.height = height + 'px'
    if (translateX !== undefined || translateY !== undefined) css.translate = `${translateX ?? 0}px ${translateY ?? 0}px`
    if (rotation !== undefined) css.rotate = rotation + 'deg'
    if (scaleX !== undefined || scaleY !== undefined) css.scale = `${scaleX ?? 1} ${scaleY ?? scaleX ?? 1}`
  }
}

/** Keep authored HTML in a detached document. Only an SVG in image mode reaches
 * the editor, so CSS stays local and no script, navigation or remote load runs. */
export function webSceneThumbnail(dom: Document, instance: ComponentInstance, width: number, height: number) {
  const data = instance.data
  if (!hasWebContentData(data)) return null
  const source = dom.implementation.createHTMLDocument('')
  source.documentElement.innerHTML = data.html
  paintAuthorRecords(source, data.html, instance.authoring?.records)
  source.querySelectorAll('script, iframe, object, embed, link, base, meta, template, animate, animateMotion, animateTransform, set')
    .forEach(node => node.remove())
  if (!source.body?.firstElementChild && !source.body?.textContent?.trim()) return null
  for (const node of source.querySelectorAll('*')) {
    for (const attr of Array.from(node.attributes)) if (/^on/i.test(attr.name)) node.removeAttributeNode(attr)
  }
  const sheet = source.createElement('style')
  if (data.css?.includes('--guoling-reveal-preview')) source.documentElement.style.setProperty('--guoling-reveal-preview', 'visible')
  for (const [name, value] of Object.entries(instance.style ?? {})) {
    if (name.startsWith('--') && (typeof value === 'string' || typeof value === 'number')) source.body.style.setProperty(name, String(value))
  }
  sheet.textContent = 'html,body{width:100%;height:100%;margin:0} *,*::before,*::after{animation-play-state:paused!important}\n' + (data.css ?? '')
  source.head.prepend(sheet)
  const html = new XMLSerializer().serializeToString(source.documentElement)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${html}</foreignObject></svg>`
  const image = dom.createElement('img')
  image.alt = ''
  image.draggable = false
  Object.assign(image.style, { display: 'block', width: '100%', height: '100%' })
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  return image
}
