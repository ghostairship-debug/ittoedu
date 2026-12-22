import type { BrowserWindow } from 'electron'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { blockVisibleForReader, visualFrame, type ProjectData } from '../../../core/v2/guolingProject'
import { UserFacingError } from '../../../shared/errors'
import type { GlxDeliveryReceipt, GlxPrintRequest } from '../../../shared/workbench/glxDelivery'
import { glxViewProjection } from '../../../shared/workbench/glxViewProjection'
import { withGlxReaderWindow } from '../delivery/GlxReaderCheck'

const paperMm = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] }

/** A printed sheet is a viewport onto the reader, not a rasterized screenshot. */
export function glxPrintPlan(project: ProjectData, request: GlxPrintRequest) {
  const [w, h] = paperMm[request.paper]
  const width = request.landscape ? h : w, height = request.landscape ? w : h
  const paperWidth = width * 96 / 25.4, paperHeight = height * 96 / 25.4
  const sheets = project.deck.pages.map(page => {
    const camera = request.cameraId ? project.canvas.cameras.find(c => c.id === request.cameraId && c.pageId === page.id) : undefined
    const block = camera?.blockId ? project.canvas.blocks.find(b => b.id === camera.blockId) : undefined
    if (request.cameraId && (!camera || block && !blockVisibleForReader(block, project.canvas.states.find(s => s.pageId === page.id && s.initial))))
      throw new UserFacingError('无法打印镜头', '镜头已移除或取景对象在开场时不可见。', '请选择可见的镜头或整个页面。')
    const target = camera?.viewport ?? (block ? visualFrame(block) : { x: 0, y: 0, w: page.width, h: page.height })
    const sx = paperWidth / target.w, sy = paperHeight / target.h
    const zoom = request.fit === 'actual' ? 1 : request.fit === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy)
    const size = { w: target.w * zoom, h: target.h * zoom }
    const { transform } = glxViewProjection(target, size, camera?.rotation, zoom)
    return { id: page.id, transform, ...size,
      cropped: size.w > paperWidth + 0.01 || size.h > paperHeight + 0.01 }
  })
  return { width, height, sheets }
}

/** Runs only in the short-lived offline reader. Preserve iframe viewports,
 * visibility of individual blocks and searchable text when Chromium paginates. */
async function layOutSheets(plan: ReturnType<typeof glxPrintPlan>) {
  const style = document.createElement('style')
  const size = plan.width + 'mm ' + plan.height + 'mm'
  style.textContent = '@page{size:' + size + ';margin:0}' +
    'html,body{margin:0!important;padding:0!important;overflow:visible!important;print-color-adjust:exact}' +
    'body>nav{display:none!important}body>article{position:relative;overflow:hidden;break-inside:avoid;' +
    'width:' + plan.width + 'mm;height:' + plan.height + 'mm}' +
    'body>article+article{break-before:page}body>article>div{position:absolute;top:50%;left:50%;overflow:hidden;transform:translate(-50%,-50%)}' +
    'body>article>div>section[data-page]{display:block!important;visibility:visible!important;inset:0 auto auto 0!important;' +
    'transform:var(--paper-transform)!important;transition:none!important;animation:none!important}' +
    'body>article>div>section[data-page] iframe{content-visibility:visible!important}'
  document.head.append(style)
  const pages = [...document.querySelectorAll<HTMLElement>('body>section[data-page]')]
  const scrolled: number[] = []
  const missingImages: number[] = []
  const decode = (image: HTMLImageElement, index: number) => {
    image.loading = 'eager'
    return image.decode().catch(() => { missingImages.push(index + 1) })
  }
  const pending: Promise<void>[] = []
  for (const [index, sheet] of plan.sheets.entries()) {
    const page = pages.find(item => item.dataset.page === sheet.id)
    if (!page) throw new Error('读者视图缺少第 ' + (index + 1) + ' 页。')
    const paper = document.createElement('article'), view = document.createElement('div')
    view.style.width = sheet.w + 'px'
    view.style.height = sheet.h + 'px'
    paper.append(view)
    document.body.append(paper)
    // Only promote the sheet visually. The reader still guards navigation
    // and native autoplay on pages other than its live entry.
    const entering = page.hidden
    page.style.setProperty('--paper-transform', sheet.transform)
    if (view.moveBefore) view.moveBefore(page, null)
    else view.append(page)
    for (const image of page.querySelectorAll('img')) pending.push(decode(image, index))
    for (const frame of page.querySelectorAll<HTMLIFrameElement>('iframe[data-view]')) {
      if (frame.closest('[data-block][hidden]')) continue
      pending.push((async () => {
        if (!view.moveBefore || frame.contentDocument?.readyState !== 'complete')
          await new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }))
        const doc = frame.contentDocument
        if (!doc) throw new Error('页面中的网页程序未就绪。')
        if (entering) doc.defaultView?.dispatchEvent(new Event('glx.pageshow'))
        await Promise.all([doc.fonts.ready, ...[...doc.images].filter(img => img.currentSrc || img.src).map(img => decode(img, index))])
        for (const media of doc.querySelectorAll('video,audio')) (media as HTMLMediaElement).pause()
        for (const animation of doc.getAnimations()) animation.pause()
        const root = doc.scrollingElement
        if (root && (root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1))
          scrolled.push(index + 1)
      })())
    }
  }
  for (const media of document.querySelectorAll('video,audio')) (media as HTMLMediaElement).pause()
  await Promise.all([document.fonts.ready, ...pending])
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const numbers = (sheets: number[]) => [...new Set(sheets)].sort((a, b) => a - b).join('、')
  return { scrolled: numbers(scrolled), missingImages: numbers(missingImages) }
}

export function glxPrintScript(plan: ReturnType<typeof glxPrintPlan>) {
  return '(' + layOutSheets.toString() + ')(' + JSON.stringify(plan) + ')'
}

export async function printGlxReader(parent: BrowserWindow, html: string, project: ProjectData, request: GlxPrintRequest,
  source: { document: DocumentSession; media: Map<string, string> }, assertCurrent: () => void):
  Promise<(GlxDeliveryReceipt & { warnings: string[] }) | null> {
  const plan = glxPrintPlan(project, request)
  const warnings = ['每页或取景打印一张。动画、试算和交互仅保留加载时的静态画面。']
  const cropped = plan.sheets.flatMap((sheet, index) => sheet.cropped ? [index + 1] : [])
  if (cropped.length) warnings.push('第 ' + cropped.join('、') + ' 张超出纸张，边缘会被裁切。可改用适应纸张。')
  return withGlxReaderWindow(html, { parent, source }, glxPrintScript(plan), async (contents, prepared, errors) => {
    const { scrolled, missingImages } = prepared as Awaited<ReturnType<typeof layOutSheets>>
    if (scrolled) warnings.push('第 ' + scrolled + ' 张含滚动内容，仅打印可见区域。')
    if (missingImages) warnings.push('第 ' + missingImages + ' 张有图片未能加载，请核对图片来源。')
    if (errors.length) warnings.push('部分程序或资源加载异常，请在分页预览中核对。')
    assertCurrent()
    if (request.output === 'print') {
      const printed = await new Promise<boolean>((resolve, reject) => {
        contents.print({ silent: false, printBackground: true, landscape: request.landscape, pageSize: request.paper,
          margins: { marginType: 'none' } }, (ok, reason) => {
          if (ok || /cancel|取消/i.test(reason)) resolve(ok)
          else reject(new UserFacingError('打印未完成', reason || '打印机未接受任务。', '请检查打印设置。'))
        })
      })
      return printed ? { printed, pageCount: plan.sheets.length, warnings } : null
    }
    const bytes = await contents.printToPDF({ printBackground: true, preferCSSPageSize: true,
      margins: { top: 0, right: 0, bottom: 0, left: 0 } })
    const { PDFDocument } = await import('pdf-lib')
    const pageCount = (await PDFDocument.load(bytes)).getPageCount()
    if (pageCount !== plan.sheets.length) warnings.push('浏览器将 ' + plan.sheets.length + ' 个画面排为 ' + pageCount + ' 张，请核对分页。')
    assertCurrent()
    return { pdf: new Uint8Array(bytes), pageCount, warnings }
  })
}
