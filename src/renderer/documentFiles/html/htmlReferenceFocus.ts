import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSelectedTarget } from './htmlPreviewController'

/** Only a caption is displayed. In particular, a picture source, DOM path
 * or an author key is never a user-facing fallback. */
export function htmlElementLabel({ target, probe }: { target?: HtmlSelectedTarget; probe?: HtmlElementProbe }) {
  const report = target?.report ?? probe?.textTarget
  const tag = probe?.path.at(-1)?.name ?? report?.domPath.at(-1)?.name ?? ''
  const kind = probe?.renderedLocation ? '画面对象' : /^h[1-6]$/.test(tag) ? '标题' : tag === 'button' ? '按钮' : tag === 'a' ? '链接'
    : tag === 'svg' || tag === 'canvas' ? '图形' : tag === 'img' || tag === 'picture' || report?.kind === 'image' ? '图片'
    : report?.kind === 'text' || probe?.directText ? '文字' : '元素'
  const text = probe?.renderedLocation?.label || probe?.directText || (report?.kind === 'text' ? report.displayText || report.rawText : '')
  const label = text?.trim().replace(/\s+/g, ' ')
  return label ? kind + ' · ' + (label.length > 48 ? label.slice(0, 47) + '…' : label) : kind
}
