import { liveFrameSource } from './GlxLiveFrame'
import { revealSlides } from '../../shared/html/v2/glxRevealSlides'
import type { HtmlPanel } from '../../shared/html/v2/htmlPanelNavigation'

type OutlineTarget = { index: number; heading: { id: string; name: string; title: string; area?: boolean }; reveal?: boolean }
export type InnerPageTarget = { index: number } | OutlineTarget | { index: number; panel: HtmlPanel }
  | { index: number; disclosure: { name: 'details' | 'dialog'; id: string; text: string } }

// Use an inert fragment. No scripts or external resources from the original
// should run a second time just to build the outline.
export function readingHeadings(source: string): OutlineTarget[] {
  const presentation = /\bReveal\s*\.\s*initialize\s*\(|\breveal(?:\.min)?\.js\b/i.test(source)
  // A mounted program supplies its own visible outline. Parsing its raw HTML a
  // second time would also include templates, hidden views and large bundles.
  if (!presentation && (/<script\b/i.test(source) || !/(?:<h[1-6]\b|aria-label\s*=)/i.test(source))) return []
  const fragment = document.createElement('template')
  fragment.innerHTML = source
  const slides = presentation ? revealSlides(fragment.content) : []
  if (slides.length) return slides.map(({ page, title }, index) => ({
    index, heading: { id: page.id, name: page.localName, title }, reveal: true,
  })).filter(item => item.heading.title)
  const areas = 'section[aria-label],article[aria-label],[role=region][aria-label]'
  const headings = 'h1,h2,h3,h4,h5,h6'
  let headingIndex = 0, areaIndex = 0
  return Array.from(fragment.content.querySelectorAll(headings + ',' + areas)).flatMap(node => {
    const area = node.matches(areas)
    const index = area ? areaIndex++ : headingIndex++
    const title = (area ? node.getAttribute('aria-label') : node.textContent)?.trim().replace(/\s+/g, ' ')
    if (!title || node.closest('[hidden],[aria-hidden=true],[inert],dialog:not([open])')) return []
    if (area && title === node.querySelector(headings)?.textContent?.trim().replace(/\s+/g, ' ')) return []
    return [{ index, heading: { id: node.id, name: node.localName, title, ...(area && { area }) } }]
  })
}

export function currentPageFrame(root: HTMLElement | null) {
  return root?.querySelector<HTMLIFrameElement>(
    '.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
}

const pendingLocation = new WeakMap<HTMLElement, () => void>()

/** A search result may refer to another, not yet mounted page. Observe only
 * until its original is acknowledged. A newer request or page change cancels
 * the pending action, and a setter is never sent twice. */
export function locateRequestedPage(root: HTMLElement | null, pageId: string, path: string, source: string,
  target: InnerPageTarget, report: (text: string) => void, located?: () => void) {
  if (!root) return
  pendingLocation.get(root)?.()
  const host = root
  const current = () => host.querySelector<HTMLElement>('.glx-page-session:not([hidden]) .glx-surface-page')
  const previous = current()?.dataset.pageId
  let entered = previous === pageId
  const observer = new MutationObserver(check)
  const timer = window.setTimeout(() => {
    stop()
    if (host.isConnected) report('目标页尚未就绪，请在画面加载完成后重新定位。')
  }, 5000)
  function stop() {
    observer.disconnect()
    window.clearTimeout(timer)
    pendingLocation.delete(host)
  }
  function check() {
    const active = current()?.dataset
    if (!active) return
    if (active.pageId !== pageId) {
      if (entered || active.pageId !== previous) stop()
      return
    }
    entered = true
    const frame = currentPageFrame(host)
    if (!frame || !liveFrameSource(frame)) return
    stop()
    if (active.sourcePath !== path) return report('目标原件已更换，请重新检索。')
    locateInnerPage(host, source, target, report, located)
  }
  pendingLocation.set(host, stop)
  observer.observe(host, { subtree: true, childList: true, attributeFilter: ['data-edit-revision', 'data-page-id', 'hidden'] })
  check()
}

/** Ask only when this exact frame is editable. A patch, reload or return from
 * trial can replace the visible tabs without changing the document path. */
export function observeInnerOutline(root: HTMLElement, source: string, show: (items: HtmlPanel[]) => void,
  showCursor?: (index: number | undefined) => void) {
  const viewport = root.querySelector('.glx-page-session:not([hidden])')
  if (!viewport) return
  let frame: HTMLIFrameElement | null | undefined, port: MessagePort | undefined, tick = 0
  let revision: string | undefined
  function read() {
    port?.close()
    cancelAnimationFrame(tick)
    tick = requestAnimationFrame(() => {
      const target = frame
      if (!target?.contentWindow || liveFrameSource(target)?.source !== source) return
      const { port1, port2 } = new MessageChannel()
      port = port1
      port1.onmessage = ({ data }) => {
        port1.close()
        if (port !== port1 || liveFrameSource(target)?.source !== source) return
        if (showCursor) return showCursor(Number.isSafeInteger(data) ? data : undefined)
        if (Array.isArray(data)
          && data.every(item => item && typeof item.title === 'string' && ['tab', 'menu', 'slide', 'heading', 'segment'].includes(item.kind)))
          show(data)
      }
      target.contentWindow.postMessage({ type: showCursor ? 'glx.edit.page.current' : 'glx.edit.outline' },
        { targetOrigin: '*', transfer: [port2] })
    })
  }
  function check() {
    const current = currentPageFrame(root)
    if (current === frame && current?.dataset.editRevision === revision) return
    revision = current?.dataset.editRevision
    if (current !== frame) {
      frame?.removeEventListener('glx-outline-change', read)
      frame = current
      frame?.addEventListener('glx-outline-change', read)
    }
    if (revision !== undefined) read()
  }
  const observer = new MutationObserver(check)
  observer.observe(viewport, { subtree: true, childList: true, attributeFilter: ['data-edit-revision'] })
  check()
  return () => {
    observer.disconnect()
    frame?.removeEventListener('glx-outline-change', read)
    cancelAnimationFrame(tick)
    port?.close()
  }
}

export function locateInnerPage(root: HTMLElement | null, source: string, target: InnerPageTarget, report: (text: string) => void,
  located?: () => void, done?: (ok: boolean) => void) {
  const frame = currentPageFrame(root)
  if (!frame?.contentWindow || liveFrameSource(frame)?.source !== source) {
    done?.(false)
    return report('画面尚未同步到当前原稿，暂时无法定位。')
  }
  // A direct request only. Never retry or replay it on render, reload, undo
  // or a return from trial mode.
  const { port1, port2 } = new MessageChannel()
  const timer = window.setTimeout(() => {
    port1.close()
    done?.(false)
    if (liveFrameSource(frame)?.source === source) report('未收到原程序的定位结果，请核对当前画面。')
  }, 2000)
  port1.onmessage = event => {
    window.clearTimeout(timer)
    port1.close()
    done?.(event.data === true && liveFrameSource(frame)?.source === source)
    if (!('panel' in target) || ['tab','menu','slide'].includes(target.panel.kind)) frame.dispatchEvent(new Event('glx-outline-change'))
    if (event.data === true && liveFrameSource(frame)?.source === source) located?.()
    if (event.data === false && liveFrameSource(frame)?.source === source)
      report('disclosure' in target ? '弹窗或折叠内容已变化，请重新检索。' :
        'panel' in target && target.panel.kind === 'menu' ? '入口已变化或当前状态不允许进入，请核对画面。' :
        'panel' in target && target.panel.kind !== 'tab' ? '当前画面没有显示这段内容。' :
        'heading' in target && !target.reveal ? '当前画面没有显示这个标题。' : '原程序没有切换到这页，请检查翻页条件。')
  }
  frame.contentWindow.postMessage({ type: 'glx.edit.page', ...target }, { targetOrigin: '*', transfer: [port2] })
}
