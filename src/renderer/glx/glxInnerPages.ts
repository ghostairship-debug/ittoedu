import { liveFrameSource } from './GlxLiveFrame'
import { revealSlides } from '../../shared/html/v2/glxRevealSlides'

type OutlineTarget = { index: number; heading: { id: string; name: string; title: string }; reveal?: boolean }
export type InnerPageTarget = { index: number } | OutlineTarget

// Use an inert fragment. No scripts or external resources from the original
// should run a second time just to build the outline.
export function readingHeadings(source: string): OutlineTarget[] {
  const presentation = /\bReveal\s*\.\s*initialize\s*\(|\breveal(?:\.min)?\.js\b/i.test(source)
  if (!presentation && !/<h[1-6]\b/i.test(source)) return []
  const fragment = document.createElement('template')
  fragment.innerHTML = source
  const slides = presentation ? revealSlides(fragment.content) : []
  if (slides.length > 1) return slides.map(({ page, title }, index) => ({
    index, heading: { id: page.id, name: page.localName, title }, reveal: true,
  })).filter(item => item.heading.title)
  const headings = fragment.content.querySelectorAll('h1,h2,h3,h4,h5,h6')
  return Array.from(headings, (node, index) => ({
    index, heading: { id: node.id, name: node.localName, title: node.textContent?.trim().replace(/\s+/g, ' ') ?? '' },
  })).filter(item => item.heading.title)
}

export function currentPageFrame(root: HTMLElement | null) {
  return root?.querySelector<HTMLIFrameElement>(
    '.glx-page-session:not([hidden]) .glx-surface-page > .glx-surface-original iframe.glx-frame')
}

export function locateInnerPage(root: HTMLElement | null, source: string, target: InnerPageTarget, report: (text: string) => void,
  located?: () => void) {
  const frame = currentPageFrame(root)
  if (!frame?.contentWindow || liveFrameSource(frame)?.source !== source) {
    return report('画面尚未同步到当前原稿，暂时无法定位。')
  }
  // A direct request only. Never retry a setter, simulate clicks, or replay
  // this command on render, reload, undo or a return from trial mode.
  const { port1, port2 } = new MessageChannel()
  const timer = window.setTimeout(() => port1.close(), 2000)
  port1.onmessage = event => {
    window.clearTimeout(timer)
    port1.close()
    if (event.data === true && liveFrameSource(frame)?.source === source) located?.()
    if (event.data === false && liveFrameSource(frame)?.source === source)
      report('heading' in target && !target.reveal ? '当前画面没有显示这个标题。' : '原程序没有切换到这页，请检查翻页条件。')
  }
  frame.contentWindow.postMessage({ type: 'glx.edit.page', ...target }, { targetOrigin: '*', transfer: [port2] })
}
