import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSelectedTarget } from './htmlPreviewController'
import type { HtmlSelectedObject } from '../../../shared/html/preview/contracts'

export function htmlObjectsFocus(objects: HtmlSelectedObject[]) {
  const names = objects.slice(0, 2).map(item => item.label.length > 18 ? item.label.slice(0, 17) + '…' : item.label).join('、')
  const label = `${objects.length} 个对象 · ${names}${objects.length > 2 ? '等' : ''}`
  const entries = objects.map(({ label, selector, rect: { x, y, width, height } }) =>
    JSON.stringify([label, selector, ...[x, y, width, height].map(Math.round)]))
  // Keep complete rows in a bounded page quote, including when the page has many objects.
  let location = `所选网页对象共 ${objects.length} 个，仅作定位。每行依次为名称、选择器、左、上、宽、高。`
  for (const entry of entries) {
    if (location.length + entry.length > 8170) { location += '\n其余对象位置已省略。'; break }
    location += '\n' + entry
  }
  return { label, location }
}

/** Only a caption is displayed. In particular, a picture source, DOM path
 * or an author key is never a user-facing fallback. */
export function htmlElementLabel({ target, probe }: { target?: HtmlSelectedTarget; probe?: HtmlElementProbe }) {
  const report = target?.report ?? probe?.textTarget
  const tag = probe?.path.at(-1)?.name ?? report?.domPath.at(-1)?.name ?? ''
  const kind = probe?.renderedLocation ? '画面对象' : /^h[1-6]$/.test(tag) ? '标题' : tag === 'button' ? '按钮' : tag === 'a' ? '链接'
    : tag === 'svg' || tag === 'canvas' ? '图形' : tag === 'img' || tag === 'picture' || report?.kind === 'image' ? '图片'
    : report?.kind === 'text' || probe?.directText ? '文字' : '元素'
  const text = probe?.renderedLocation?.label || probe?.directText || report?.displayText || (report?.kind === 'text' ? report.rawText : '')
  const label = text?.trim().replace(/\s+/g, ' ')
  return label ? kind + ' · ' + (label.length > 48 ? label.slice(0, 47) + '…' : label) : kind
}
