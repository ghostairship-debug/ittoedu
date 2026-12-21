import { createElement as h, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ElementAiButton } from '../../../src/renderer/workbench/elementCards/ElementAiCard'
import { ElementTextCardLayer } from '../../../src/renderer/workbench/elementCards/ElementTextCards'
import { elementCards } from '../../../src/renderer/workbench/elementCards/elementCardController'
import { SelectionQuickBar } from '../../../src/renderer/editing/quickbar/SelectionQuickBar'
import { createAuthoringFrameGeometry } from '../../../src/shared/html/preview/authoringFrame'

let react: Root | null = null
function clear() {
  react?.unmount(); react = null
  elementCards.forgetDocument('fixture'); document.body.replaceChildren()
  document.body.style.cssText = 'margin:0;background:#edf1f5;font:14px Arial'
}
const box = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height })

async function frameDocument(host: HTMLElement, html: string) {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'width:100%;height:100%;border:0;display:block'
  const ready = new Promise<void>(resolve => { frame.onload = () => resolve() })
  frame.srcdoc = html
  host.append(frame)
  await ready
  await frame.contentDocument!.fonts.ready
  return frame
}

async function runtime(input: { live: boolean; scale: number; partial: boolean }) {
  clear()
  const canvas = { width: 1024, height: 768 }
  const frame = input.partial ? { mode: 'absolute' as const, x: 90, y: 110, width: 640, height: 360 }
    : { mode: 'absolute' as const, x: 0, y: 0, ...canvas }
  const stage = document.createElement('div')
  stage.style.cssText = `position:absolute;left:40px;top:30px;width:1024px;height:768px;background:white;transform-origin:0 0;transform:scale(${input.scale})`
  const host = document.createElement('div')
  host.style.cssText = `position:absolute;left:${frame.x}px;top:${frame.y}px;width:${frame.width}px;height:${frame.height}px;pointer-events:none`
  stage.append(host); document.body.append(stage)
  const image = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"><rect width="80" height="50" fill="#245b46"/></svg>')
  const html = `<!doctype html><html><body style="margin:0"><span id="text" style="position:absolute;left:240px;top:145px;font:22px Arial">Target text</span><img id="image" src="${image}" style="position:absolute;left:430px;top:250px;width:80px;height:50px"></body></html>`
  const iframe = await frameDocument(host, html), inner = iframe.contentDocument!
  if (input.live) inner.getElementById('text')!.textContent = 'Updated after load'
  const geometry = createAuthoringFrameGeometry()
  const transform = geometry.frameMatrix(iframe)
  if (!transform) throw new Error('Frame transform unavailable')
  const results = []
  for (const kind of ['text', 'asset']) {
    let local: DOMRect
    if (kind === 'text') { const range = inner.createRange(); range.selectNodeContents(inner.getElementById('text')!); local = range.getBoundingClientRect() }
    else local = inner.getElementById('image')!.getBoundingClientRect()
    const bounds = geometry.transformRect(local, transform)
    const hit = document.createElement('button'); hit.dataset.hit = kind
    hit.style.cssText = `position:fixed;padding:0;border:1px solid #2684ff;background:transparent;left:${bounds.x}px;top:${bounds.y}px;width:${bounds.width}px;height:${bounds.height}px`
    hit.onclick = () => { document.body.dataset.hit = kind }
    document.body.append(hit)
    const f = iframe.getBoundingClientRect(), sx = f.width / iframe.clientWidth, sy = f.height / iframe.clientHeight
    results.push({ kind, actual: { x: f.x + local.x * sx, y: f.y + local.y * sy, width: local.width * sx, height: local.height * sy }, hit: box(hit.getBoundingClientRect()) })
  }
  return results
}

function card(kind: 'element' | 'text') {
  clear()
  const target = kind === 'element' ? { kind: 'course-surface' as const, surfaceId: 'start' }
    : { kind: 'markdown-range' as const, from: 0, to: 4 }
  const key = kind === 'element' ? elementCards.ensure({ documentId: 'fixture', target, label: 'Card fixture' })
    : elementCards.openText({ documentId: 'fixture', target,
      capture: { documentId: 'fixture', epoch: 'fixture', revision: 0, targets: [target], label: 'Card fixture' },
      label: 'Card fixture', content: 'text', anchor: { left: 30, top: 120 } })
  // Only the view state is seeded. The production component and all layout rules render unchanged.
  const record = (elementCards as unknown as { cards: Map<string, { entries: unknown[]; error: string }> }).cards.get(key)!
  record.entries = Array.from({ length: 12 }, (_, index) => ({ submissionId: `s-${index}`, text: `Request ${index}`, state: 'completed',
    reply: 'Long response and preserved history. '.repeat(20) }))
  record.error = 'A diagnostic that must not move the composer. '.repeat(6)
  const anchor = document.createElement('div')
  anchor.dataset.elementCardAnchor = key; anchor.textContent = 'Card fixture'
  anchor.style.cssText = 'position:absolute;left:30px;top:120px'
  document.body.append(anchor)
  const mount = document.createElement('div'); document.body.append(mount); react = createRoot(mount)
  flushSync(() => react!.render(h(Fragment, null, h(ElementTextCardLayer), kind === 'element' && h(SelectionQuickBar, {
    anchor: { left: window.innerWidth - 70, top: window.innerHeight * .55, width: 60, height: 20 },
    bounds: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }, label: 'Fixture',
    children: h(ElementAiButton, { documentId: 'fixture', target, label: 'Card fixture', capture: async () => { throw new Error('Layout fixture never sends') } }),
  }))))
}

async function draftPage(html: string) {
  clear()
  const host = document.createElement('div'); host.style.cssText = 'width:1024px;height:768px;background:white'; document.body.append(host)
  const inner = (await frameDocument(host, html)).contentDocument!
  return { sections: inner.querySelectorAll('section').length, diagrams: inner.querySelectorAll('svg').length,
    height: inner.documentElement.scrollHeight, viewport: inner.defaultView!.innerHeight }
}
Reflect.set(window, 'repairFixture', { runtime, card, draftPage })
