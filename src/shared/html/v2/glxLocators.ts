import type { componentPaintStack } from '../preview/paintHit'

/** Sent only to the visible editor surface. Coordinates are CSS pixels in the
 * iframe. No marker, attribute, stylesheet or listener is added to author nodes. */
export type GlxLocator = [left: number, top: number, right: number, bottom: number]

/** Self-contained for serialization into the sandbox. Discovery has no source
 * lookup. The actual click still performs a fresh hit test and resolves fields. */
export function watchGlxLocators(port: MessagePort, control: string, paint: typeof componentPaintStack) {
  const objects = control + ',img,canvas,svg,video,audio[controls],input,textarea,select,iframe,object,embed,math,.katex'
  const excluded = 'script,style,noscript,title,template,option,source,track,link,meta,br,wbr'
  const visible = new Set<Element>()
  let frame = 0, moving = false
  const update = () => { if (!moving && !frame) frame = requestAnimationFrame(draw) }
  const intersection = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, boundingClientRect: rect } of entries) {
      // display:contents has no intersection box. Its text is still painted
      // and selectable, so measure the actual range against the viewport.
      if (target.isConnected && (isIntersecting ||
        !rect.width && !rect.height && getComputedStyle(target).display === 'contents')) visible.add(target)
      else visible.delete(target)
    }
    update()
  })
  function inspect(el: Element) {
    if (el.matches(excluded)) return
    if (el.matches(objects) || Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim()) ||
        (!el.childElementCount && el instanceof HTMLElement)) intersection.observe(el)
  }
  function scan(node: Node, visit: (el: Element) => void) {
    if (!(node instanceof Element)) return
    visit(node)
    for (const el of node.querySelectorAll('*')) visit(el)
  }
  function forget(el: Element) {
    visible.delete(el)
    intersection.unobserve(el)
  }
  const changes = new MutationObserver(records => {
    for (const change of records) {
      if (change.type !== 'childList') continue
      for (const node of change.removedNodes) scan(node, forget)
      for (const node of change.addedNodes) scan(node, inspect)
      if (change.target instanceof Element) inspect(change.target)
    }
    update()
  })
  const range = document.createRange()
  const viewport = () => [0, 0, innerWidth, innerHeight] as GlxLocator
  // Share clipping calculations between neighbours in the same scroller.
  function clip(node: Element | null, cache: Map<Element, GlxLocator>): GlxLocator {
    if (!node || node === document.documentElement) return viewport()
    const cached = cache.get(node)
    if (cached) return cached
    let [x, y, right, bottom] = clip(node.parentElement, cache)
    const style = getComputedStyle(node)
    // When HTML leaves overflow visible, the viewport consumes BODY's
    // overflow. The body box can have height zero over a full-page absolute
    // canvas. Its ordinary child scrollers still clip their own contents.
    const root = node === document.body && getComputedStyle(document.documentElement)
    const viewportOverflow = root && root.overflowX === 'visible' && root.overflowY === 'visible'
    if (!viewportOverflow && style.display !== 'contents' && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
      const r = node.getBoundingClientRect()
      if (style.overflowX !== 'visible') { x = Math.max(x, r.left); right = Math.min(right, r.right) }
      if (style.overflowY !== 'visible') { y = Math.max(y, r.top); bottom = Math.min(bottom, r.bottom) }
    }
    const bounds: GlxLocator = [x, y, right, bottom]
    cache.set(node, bounds)
    return bounds
  }
  function draw() {
    frame = 0
    if (moving) return
    const clips = new Map<Element, GlxLocator>()
    const boxes: GlxLocator[] = []
    const passive: { el: Element; box: GlxLocator }[] = []
    function mark(el: Element, r: DOMRect, text?: Node) {
      if (!text && (el === document.body || (el.matches('div,section,main,article') &&
        r.width >= innerWidth - 1 && r.height >= innerHeight - 1 && !el.closest('dialog[open],[role=dialog],[aria-modal=true]')))) return
      const [x, y, right, bottom] = clip(text ? el : el.parentElement, clips)
      const l = Math.max(x, r.left), t = Math.max(y, r.top)
      const w = Math.min(right, r.right) - l, h = Math.min(bottom, r.bottom) - t
      if (w < 1 || h < 1) return
      // A central probe alone loses a visible object behind a small label.
      let imageAbove = false
      function exposed(u: number, v: number) {
        const top = document.elementFromPoint(l + u * w, t + v * h)
        if (!top) return false
        if (top instanceof HTMLImageElement) imageAbove = true
        return top === el || (!text && el.contains(top)) || (text && top.contains(el))
      }
      const box: GlxLocator = [l, t, l + w, t + h]
      if (exposed(.5, .5) || exposed(.15, .15) || exposed(.85, .85)) boxes.push(box)
      else if (text && (imageAbove || getComputedStyle(el).pointerEvents === 'none')) passive.push({ el, box })
    }
    for (const el of visible) {
      if (!el.isConnected) continue
      let layout = el
      while (layout.parentElement && getComputedStyle(layout).display === 'contents') layout = layout.parentElement
      if (layout.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false ||
        layout !== el && getComputedStyle(el).visibility !== 'visible') continue
      if (el.closest('.katex,math') && !el.matches('.katex,math')) continue
      let hasText = false
      if (!el.matches('textarea,select,math,.katex')) for (const child of el.childNodes) {
        if (child.nodeType !== 3 || !child.textContent?.trim()) continue
        range.selectNodeContents(child)
        mark(el, range.getBoundingClientRect(), child)
        hasText = true
      }
      if (hasText) continue
      // Do not outline empty layout wrappers. A painted leaf can be an icon
      // or shape even without a semantic tag or editable field.
      if (!el.matches(objects)) {
        if (el.childElementCount) continue
        const style = getComputedStyle(el)
        if (style.backgroundImage === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          style.boxShadow === 'none' && !parseFloat(style.borderTopWidth) && !parseFloat(style.borderLeftWidth)) continue
      }
      if (getComputedStyle(el).pointerEvents !== 'none') mark(el, el.getBoundingClientRect())
    }
    // A label can pass input through, or be visible through a hole in an image.
    // Use the click resolver's paint order only for these exceptional runs,
    // batching the read without touching inline styles or re-triggering discovery.
    if (passive.length) {
      const scope = { readOnly: true, prepared: new Map(), paint: new Map(), shown: new Map(), restore: [] as (() => void)[] }
      try {
        for (const { el, box } of passive) {
          const [x, y, r, b] = box
          if (paint(document.body, (x + r) / 2, (y + b) / 2, '', undefined, scope)[0] === el) boxes.push(box)
        }
      } finally { for (const restore of scope.restore.reverse()) restore() }
    }
    port.postMessage(boxes)
  }
  const events = new AbortController()
  for (const name of ['resize', 'scroll', 'load', 'transitionend', 'animationend']) {
    addEventListener(name, update, { capture: true, signal: events.signal })
  }
  document.fonts?.addEventListener('loadingdone', update, { signal: events.signal })
  scan(document.body, inspect)
  changes.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  return {
    pause(value: boolean) {
      if (value === moving) return
      moving = value
      if (moving) port.postMessage([])
      else update()
    },
    stop() {
      intersection.disconnect()
      changes.disconnect()
      events.abort()
      cancelAnimationFrame(frame)
      port.close()
    },
  }
}
