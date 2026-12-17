import type { OfficeView } from '../../shared/contracts/component-platform/project'
import type { OfficeDocumentSnapshot } from '../../shared/workbench/officeDocument'
import { prepareLocalPreview } from '../documentFiles/office/pptxLocalPreview'

const head = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'

/** Only the requested view goes into the reader document. No editor, source
 * paths, speaker notes or workbook links are needed to open it offline. */
export async function buildEmbeddedOfficeHtml(snapshot: OfficeDocumentSnapshot, view: OfficeView, report?: (message: string) => void): Promise<string> {
  const { inspection, bytes } = snapshot
  if (view.format === 'docx' && inspection.format === 'docx') {
    const { wordBodyHtml } = await import('./officePreviewWord')
    return head + wordBodyHtml(inspection, view, report) + '</html>'
  }
  if (view.format !== 'pptx' || inspection.format !== 'pptx') throw new Error('显示范围与 Office 原件格式不一致。')
  const index = inspection.slides.findIndex(slide => slide.part === view.slidePart)
  if (index < 0) throw new Error('指定的幻灯片已不存在，请重新选择显示页。')
  const { parse, slideToSvgFile, staticHidden } = await import('@web-ppt/core')
  const deck = await parse(Uint8Array.from(bytes), { edit: true, embeddedFonts: 'source' })
  try {
    const notices = prepareLocalPreview(deck)
    const slide = deck.slides[index]
    if (slide?.editInfo?.origin.part !== view.slidePart) throw new Error('无法确定指定幻灯片在原件中的位置。')
    const notice = notices.get(index)!
    // The SVG remains the print view and the no-script fallback. Reuse its
    // shape ids for supported click builds without serializing the source deck.
    let svg = await slideToSvgFile(deck, slide, [...staticHidden(slide)])
    if (/(?:href=["']|url\(['"]?)blob:/i.test(svg)) throw new Error('幻灯片中有图片或字体无法带到离线网页，请核对本页资源。')
    // This projection has no deck navigator. Keep the shape (and its animation
    // id), but do not offer a focusable jump to a slide we did not include.
    if (svg.includes('data-slide=')) {
      const page = document.createElement('template')
      page.innerHTML = svg
      for (const link of page.content.querySelectorAll('a[data-slide]')) link.replaceWith(...link.childNodes)
      svg = page.innerHTML
    }
    const steps = slide.animations?.length && !notice.media
      ? (await import('./officeSlideSteps')).slideStepControls(slide.animations, svg)
      : ''
    const limitations = [
      notice.externalAssets && '外链图片未加载',
      notice.media && '音视频只显示封面',
      notice.unsupported.length && '部分对象请在原件中核对',
      slide.animations?.length && !steps && '仅显示动画终态',
      slide.transition && '单页不播放换页效果',
    ].filter(Boolean)
    if (limitations.length) report?.((steps ? '幻灯片可播放本页步骤，' : '幻灯片静态展示，') + limitations.join('、') + '。已保留完整原件。')
    return head + '<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}body>svg{display:block;width:100%;height:100%}</style>' +
      '</head><body data-office-view="pptx">' + svg + steps + '</body></html>'
  } finally { deck.dispose?.() }
}
