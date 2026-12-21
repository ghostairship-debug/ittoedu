import { authorImageSources } from '../../../shared/html/authorImageSources'
import type { HtmlAuthoringRecords } from '../../../shared/html/htmlAuthoringRecords'
import { createHtmlSourceLocator } from '../../../shared/html/htmlSourceLocator'
import { resolveRelative } from '../../../core/htmlImport/extractHtmlResources'
import type { ExtractHtmlResourcesResult } from '../../../core/htmlImport/types'

/** Import and offline export consume the same captured revision. A static DOM
 * slot proves its own URL. For a clone only translate its source reference,
 * leaving the occurrence, scope and context to the existing DOM consumer. */
export function relocateAuthorImages(source: string, records: HtmlAuthoringRecords,
  closure: Pick<ExtractHtmlResourcesResult, 'html' | 'resources'>, warn: (message: string) => void) {
  const handled = new Set<string>()
  const images = Object.entries(records).filter(([, record]) =>
    record.kind === 'image' && record.binding.baseline && !record.scope?.['html:frame'])
  if (!images.length) return handled
  const before = createHtmlSourceLocator(source), after = createHtmlSourceLocator(closure.html)
  const sources = authorImageSources()
  for (const resource of closure.resources) if (resource.mediaType.startsWith('image/'))
    for (const origin of resource.origins) if (origin.path) sources.add(origin.path, resource.key)
  for (const [key, record] of images) {
    const { binding } = record
    const path = resolveRelative('', binding.baseline)
    const slot = before.locateAuthorRecord(record, key)
    const expected = binding.imageSource?.version
    let token = slot ? after.locateAuthorRecord(record, key, true)?.value : path && sources.token(path)
    if (!slot && binding.baseline.startsWith('data:image/')) {
      // A second import can be from the actual offline file. Accept a real
      // inline origin, not the inert data URL kept by older ambiguous packs.
      const inline = closure.resources.find(resource => (!expected || expected === resource.key)
        && binding.baseline.split('#', 1)[0] === 'data:' + resource.mediaType + ';base64,' + Buffer.from(resource.bytes).toString('base64'))
      if (inline && inline.origins.some(origin => origin.kind === 'data-uri') && !binding.imageSource?.unresolved)
        token = 'cw-resource:' + inline.key
      else if (!inline && !binding.imageSource) continue
    } else if (!token && !path && !binding.imageSource) continue
    if (token?.startsWith('cw-resource:') && (!expected || token.split('#', 1)[0] === 'cw-resource:' + expected)) {
      binding.baseline = slot ? token : token + (binding.baseline.match(/#[^?]*/)?.[0] ?? '')
      if (binding.imageSource?.unresolved) {
        if (expected) binding.imageSource = { version: expected }
        else delete binding.imageSource
      }
    } else {
      const name = path ? path + ' · ' + key : key
      const reason = expected && token ? '内容已更换' : '无法确认唯一原件'
      warn('图片「' + name + '」' + reason + '，已保留手改记录，未将其应用到当前图片。')
      binding.imageSource = { ...binding.imageSource, unresolved: true }
    }
    handled.add(key)
  }
  return handled
}
