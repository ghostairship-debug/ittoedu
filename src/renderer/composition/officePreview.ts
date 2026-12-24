import type { OfficeView } from '../../core/office/linkage/model'
import type { OfficeDocumentSnapshot } from '../../shared/workbench/officeDocument'
import { prepareLocalPreview } from '../documentFiles/office/pptxLocalPreview'
import { clickVisibility, mediaControls, portableSlide } from './officeSlideMedia'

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
  const { parse, renderSlideToSvg, slideToSvgFile, staticHidden, formatDrawingAutoNumber } = await import('@web-ppt/core')
  const deck = await parse(Uint8Array.from(bytes), { edit: true, keepPackage: true, embeddedFonts: 'source' })
  try {
    const notices = prepareLocalPreview(deck, formatDrawingAutoNumber)
    const slide = deck.slides[index]
    if (slide?.editInfo?.origin.part !== view.slidePart) throw new Error('无法确定指定幻灯片在原件中的位置。')
    const notice = notices.get(index)!
    const pkg = deck.package!
    const originals = notice.unsupported.length
      ? (await import('./officeSlideOriginals')).recoverSlideObjects(pkg, slide, view.slidePart, index)
      : undefined
    // The SVG remains the print view and the no-script fallback. Reuse its
    // shape ids for supported click builds without serializing the source deck.
    const hiddenElements = [...staticHidden(slide)]
    let svg = notice.media
      ? await portableSlide(renderSlideToSvg(deck, slide, { media: 'player', hiddenElements }), pkg)
      : await slideToSvgFile(deck, slide, hiddenElements)
    if (originals) svg = originals.render(svg)
    if (/(?:href=["']|src=["']|url\(['"]?)blob:/i.test(svg)) throw new Error('幻灯片中有资源无法带到离线网页，请核对本页资源。')
    // Standalone projections have no deck navigator. Multi-slide readers can
    // switch tabs in their immediate parent, even inside a sandboxed page.
    let jumps = ''
    const localLinks = !view.linkedDeck && svg.includes('data-slide=')
    if (view.linkedDeck && svg.includes('data-slide=')) {
      jumps = `<script>
        function jump(e){
          const a=e.target.closest?.('a[data-slide]');
          if(!a)return;
          e.preventDefault();e.stopImmediatePropagation();
          parent.postMessage({glxSlide:Number(a.dataset.slide)},'*')
        }
        addEventListener('click',jump,true);
        addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')jump(e)},true)
      </script>`
    } else if (localLinks) {
      const page = document.createElement('template')
      page.innerHTML = svg
      for (const link of page.content.querySelectorAll('a[data-slide]')) link.replaceWith(...link.childNodes)
      svg = page.innerHTML
    }
    const steps = slide.animations?.length
      ? (await import('./officeSlideSteps')).slideStepControls(slide.animations, svg)
      : clickVisibility(pkg.parts[view.slidePart], svg)
    const media = svg.match(/<(?:audio|video)\b/g)?.length ?? 0
    const limitations = [
      notice.externalAssets && '外链资源未加载',
      notice.media > media && '未嵌入的音视频仅保留封面',
      originals?.unsupported && '部分对象请在原件中核对',
      slide.animations?.length && !steps && '仅显示动画终态',
      slide.transition && '单页不播放换页效果',
      localLinks && '单页不执行跨幻灯片跳转',
    ].filter(Boolean)
    if (limitations.length) report?.((steps || media ? '幻灯片保留可用交互，' : '幻灯片静态展示，') + limitations.join('、') + '。已保留完整原件。')
    return head + '<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}body>svg{display:block;width:100%;height:100%}</style>' +
      '</head><body data-office-view="pptx">' + svg + jumps + steps + (media ? mediaControls : '') + '</body></html>'
  } finally { deck.dispose?.() }
}
