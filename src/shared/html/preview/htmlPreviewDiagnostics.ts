const short = (value: string) => value.slice(0, 120).replace(/\s+/g, ' ').trim()

function resourceName(url: string, fallback: string): string {
  if (/^(?:data|blob):/i.test(url)) return fallback
  const name = url.split(/[?#]/, 1)[0]!.split('/').pop()
  return name ? short(name) : fallback
}

/** Check actual pointer access in the page. A scrollable viewport edge,
 * a modal covering the background or a missed centre point alone says little. */
function buttonIssue(doc: Document): string {
  const win = doc.defaultView!
  if (!doc.body || !doc.documentElement.clientWidth || !doc.body.checkVisibility || !doc.elementsFromPoint) return ''
  const root = doc.querySelector('dialog:modal, [aria-modal="true"]:not([hidden])') ?? doc.body
  const buttons = root.querySelectorAll<HTMLElement>('button, input[type="button"], input[type="submit"], [role="button"]')
  let measured = 0
  for (const button of buttons) {
    if (button.closest(':disabled, [inert], [aria-disabled="true"], [aria-hidden="true"]')
      || !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    if (++measured > 24) break
    const box = button.getBoundingClientRect()
    if (box.width < 2 || box.height < 2) continue
    const outside = box.right <= 0 || box.bottom <= 0 || box.left >= win.innerWidth || box.top >= win.innerHeight
    const stack = outside ? [] : doc.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    if (button.contains(stack[0]) || win.getComputedStyle(button).pointerEvents === 'none' || button.getAnimations().length) continue
    const label = short(button.getAttribute('aria-label') || button.textContent || button.getAttribute('value') || button.title || button.id)
    if (!label) continue
    if (outside && win.getComputedStyle(button).position === 'fixed' && !button.offsetParent) {
      return `“${label}”固定在预览范围外，无法点击`
    }
    let clipped = false, scrollable = false
    for (let parent = button.parentElement; parent; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent)
      const viewport = parent === doc.documentElement || parent === doc.body && win.getComputedStyle(doc.documentElement).overflow === 'visible'
      if (!viewport && (/auto|scroll/.test(style.overflowX) && parent.scrollWidth > parent.clientWidth
        || /auto|scroll/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight)) { scrollable = true; break }
      const x = /hidden|clip/.test(style.overflowX), y = /hidden|clip/.test(style.overflowY)
      if (!x && !y) continue
      const bounds = viewport ? { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight } : parent.getBoundingClientRect()
      if (x && (box.right <= bounds.left || box.left >= bounds.right)
        || y && (box.bottom <= bounds.top || box.top >= bounds.bottom)) clipped = true
    }
    if (scrollable || outside && !clipped) continue
    if (clipped && !stack.some(node => button.contains(node))) return `“${label}”被裁到可见范围外，无法点击`
    // The topmost element may just be a small child (e.g. a loading caption).
    // Require the same blocking box over the entire button and at every corner.
    const depth = stack.indexOf(button)
    for (let i = 0; i < depth; i++) {
      const cover = stack[i]!
      if (cover.contains(button)) continue
      const bounds = cover.getBoundingClientRect()
      if (bounds.left > box.left || bounds.top > box.top || bounds.right < box.right || bounds.bottom < box.bottom) continue
      const style = win.getComputedStyle(cover)
      if (style.clipPath !== 'none' || style.transform !== 'none' || cover.getAnimations().length) continue
      if ([box.left + .5, box.right - .5].every(x => [box.top + .5, box.bottom - .5].every(y =>
        cover.contains(doc.elementFromPoint(x, y))))) return `“${label}”被其他元素挡住，无法点击`
    }
  }
  return ''
}

/** Installed before authored scripts run. Keep only local observations until
 * the workbench has connected to this load, and never send image data or a stack. */
export function watchHtmlPreviewDiagnostics(doc: Document) {
  const win = doc.defaultView!
  const failedImages = new Set<HTMLImageElement>()
  let script = '', previous = '', timer = 0, active = true, pendingEvent = false
  let report: ((messages: string[]) => void) | undefined
  const check = () => {
    timer = 0
    let image = ''
    for (const node of failedImages) {
      const url = node.currentSrc || node.getAttribute('src')
      if (!node.isConnected || !url || !node.complete || node.naturalWidth) { failedImages.delete(node); continue }
      image ||= `图片加载失败 · ${short(node.alt) || resourceName(url, '内嵌图片')}`
    }
    const messages = [script, image, buttonIssue(doc)].filter(Boolean)
    const key = messages.join('\n')
    if (key !== previous) { previous = key; report?.(messages) }
  }
  // Collapse DOM/resize bursts until layout settles. A running animation
  // must neither force a scan per frame nor indefinitely defer real errors.
  const schedule = (event: boolean) => {
    if (!active || !report || timer && pendingEvent) return
    if (timer) win.clearTimeout(timer)
    pendingEvent = event
    timer = win.setTimeout(check, 180)
  }
  const onError = (event: Event) => {
    const node = event.target
    if (node instanceof win.HTMLImageElement) failedImages.add(node)
    else if (!script && node instanceof win.HTMLScriptElement && node.src) script = `脚本加载失败 · ${resourceName(node.src, '内嵌脚本')}`
    else if (!script && node === win && event instanceof win.ErrorEvent && event.message) script = `脚本出错 · ${short(event.message)}`
    else return
    schedule(true)
  }
  const onRejection = ({ reason }: PromiseRejectionEvent) => {
    if (script) return
    script = `脚本出错 · ${short(reason instanceof win.Error ? reason.message : typeof reason === 'string' ? reason : '异步任务未处理异常')}`
    schedule(true)
  }
  const onLoad = (event: Event) => {
    if (event.target === doc || event.target instanceof win.HTMLImageElement && failedImages.delete(event.target)) schedule(true)
  }
  const layoutChanged = () => schedule(false)
  win.addEventListener('error', onError, true)
  win.addEventListener('unhandledrejection', onRejection)
  win.addEventListener('load', onLoad, true)
  win.addEventListener('resize', layoutChanged)
  return {
    connect(send: (messages: string[]) => void) { report = send; schedule(true) },
    layoutChanged,
    setActive(value: boolean) {
      active = value
      if (active) schedule(true)
      else { win.clearTimeout(timer); timer = 0 }
    },
    dispose() {
      report = undefined
      win.clearTimeout(timer)
      win.removeEventListener('error', onError, true)
      win.removeEventListener('unhandledrejection', onRejection)
      win.removeEventListener('load', onLoad, true)
      win.removeEventListener('resize', layoutChanged)
      failedImages.clear()
    },
  }
}
