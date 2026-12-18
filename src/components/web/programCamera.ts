import type { ProgramCamera } from '../../shared/contracts/component-platform/project'

/** Runs in both the live program document and the compiled reader. The host
 * serializes this function into the iframe. Keep its dependencies explicit. */
export function mountProgramCamera(root: HTMLElement, read: () => readonly ProgramCamera[] | undefined,
  boundTarget: (key: string) => Node | undefined, playing: () => boolean = () => true) {
  const doc = root.ownerDocument, win = doc.defaultView!
  let host: HTMLElement | undefined, select: HTMLSelectElement, message: HTMLElement
  let previous: HTMLButtonElement, next: HTMLButtonElement
  let active = '', frames: readonly ProgramCamera[] = []
  let animation: Animation | undefined, crop: Animation | undefined, pending = 0
  let resize: ResizeObserver | undefined, changes: MutationObserver | undefined
  let placeControls: (() => void) | undefined
  const fullWindow = root === doc.body
  const viewport = fullWindow ? doc.documentElement : root.parentElement!
  const reset = () => {
    animation?.cancel()
    crop?.cancel()
    animation = undefined
    crop = undefined
  }
  const show = () => {
    reset()
    if (!host) return
    const index = frames.findIndex(frame => frame.id === active)
    const frame = frames[index]
    select.value = frame?.id ?? ''
    previous.disabled = index <= 0
    next.disabled = index === frames.length - 1
    message.textContent = ''
    if (!frame || frame.kind === 'overview') return
    const width = viewport.clientWidth, height = viewport.clientHeight
    if (!width || !height) return
    // Enlarging the document would otherwise add a second scrollbar, shift
    // the center of the image and allow scrolling into empty transformed space.
    // Keep the original gutter so responsive content stays at its old width.
    const clip = { overflow: 'hidden', ...(fullWindow && width < win.innerWidth && { scrollbarGutter: 'stable' }) }
    crop = viewport.animate([clip, clip], { duration: 0, fill: 'forwards' })
    const area = viewport.getBoundingClientRect()
    const left = fullWindow ? 0 : area.left, top = fullWindow ? 0 : area.top
    const sx = fullWindow ? 1 : area.width / width || 1, sy = fullWindow ? 1 : area.height / height || 1
    let x: number, y: number
    if (frame.kind === 'fixed') {
      x = frame.x * (fullWindow ? win.innerWidth : width)
      y = frame.y * (fullWindow ? win.innerHeight : height)
    } else {
      const node = boundTarget(frame.authorKey)
      const element = node?.nodeType === 1 ? node as Element : node?.parentElement
      const rect = node && element && root.contains(node) && win.getComputedStyle(element).visibility === 'visible'
        ? node.nodeType === 1 ? element.getBoundingClientRect() : (() => {
          const range = doc.createRange()
          range.selectNodeContents(node)
          return range.getBoundingClientRect()
        })() : undefined
      if (!rect?.width || !rect.height) {
        reset()
        message.textContent = '当前画面找不到唯一的跟随对象，已显示全景'
        return
      }
      x = (rect.left + rect.width / 2 - left) / sx
      y = (rect.top + rect.height / 2 - top) / sy
    }
    // A presentation effect leaves the authored transform, DOM, event targets
    // and inputs intact. Cancel it on exit, edit mode or a lost binding.
    const box = root.getBoundingClientRect()
    const origin = win.getComputedStyle(root).transformOrigin.split(' ').map(parseFloat)
    const tx = width / 2 - x * frame.zoom + ((box.left - left) / sx + origin[0]) * (frame.zoom - 1)
    const ty = height / 2 - y * frame.zoom + ((box.top - top) / sy + origin[1]) * (frame.zoom - 1)
    const pose = { translate: tx + 'px ' + ty + 'px', scale: String(frame.zoom) }
    animation = root.animate([pose, pose], { duration: 0, fill: 'forwards' })
  }
  const schedule = () => {
    if (!pending) pending = win.requestAnimationFrame(() => {
      pending = 0
      if (active) show()
      placeControls?.()
    })
  }
  const onScroll = () => { if (!animation) schedule() }
  const hide = () => {
    reset()
    if (pending) win.cancelAnimationFrame(pending)
    pending = 0
    resize?.disconnect()
    changes?.disconnect()
    doc.removeEventListener('scroll', onScroll, true)
    placeControls = undefined
    host?.remove()
    host = undefined
    frames = []
  }
  const dispose = () => {
    hide()
    active = ''
  }
  const mount = () => {
    host = doc.createElement('div')
    host.dataset.programCamera = ''
    host.style.cssText = 'all:initial;position:' + (fullWindow ? 'fixed' : 'absolute') +
      ';right:8px;top:50%;z-index:2147483646;max-width:calc(100% - 16px)'
    const shadow = host.attachShadow({ mode: 'open' })
    const style = doc.createElement('style')
    style.textContent = 'div{display:flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background:#17382fee;box-shadow:0 2px 8px #0003;font:13px system-ui;color:white}button,select{padding:5px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}select{min-width:0;max-width:12em}option{color:#18382f;background:white}button:disabled{opacity:.4;cursor:default}button:enabled:hover,select:hover{background:#ffffff22}button[aria-expanded=false]~*{display:none}small{max-width:11em;line-height:1.5}small:empty{display:none}'
    const controls = doc.createElement('div')
    controls.setAttribute('role', 'group')
    controls.setAttribute('aria-label', '讲解镜头')
    // Only measure lines under the right-hand strip. A paragraph's block
    // can span the whole frame even where its last line leaves room.
    placeControls = () => {
      if (!host) return
      const box = host.getBoundingClientRect()
      const area = fullWindow ? { top: 0, height: viewport.clientHeight } : viewport.getBoundingClientRect()
      if (!box.height || !area.height) return
      const compact = controls.offsetWidth + 8 > viewport.clientWidth / 4
      const end = area.height - box.height
      const preferred = compact ? Math.min(8, end) : end / 2
      const tree = viewport.getRootNode() as Document | ShadowRoot
      const range = doc.createRange()
      const lines: DOMRect[] = [], targets: DOMRect[] = []
      const measured = new Set<Element>()
      const inspect = (element: Element) => {
        if (measured.has(element) || !root.contains(element)) return
        measured.add(element)
        if (element.matches('button,a[href],input,textarea,select,summary,[role="button"],[tabindex],[contenteditable="true"]'))
          targets.push(...element.getClientRects())
        for (const node of element.childNodes) {
          if (node.nodeType !== 3 || !node.textContent?.trim()) continue
          range.selectNodeContents(node)
          lines.push(...range.getClientRects())
        }
      }
      // Sample just the proposed location, then move past the actual line
      // or button edge. A fixed stride can skip narrow gaps between lines.
      const step = box.height / 2
      let above = preferred, below = preferred, fallback: number | undefined
      while (above >= 0 || below <= end) {
        const top = above >= 0 && (below > end || preferred - above <= below - preferred) ? above : below
        for (let x = box.left + 1; ; x = Math.min(box.right - 1, x + step)) {
          for (const y of [2, step, box.height - 2])
            tree.elementsFromPoint(x, area.top + top + y).forEach(inspect)
          if (x >= box.right - 1) break
        }
        const overlaps = (rect: DOMRect) => rect.right > box.left && rect.left < box.right &&
          rect.bottom > area.top + top && rect.top < area.top + top + box.height
        // When every gap contains text, leave the authored buttons tappable.
        const buttons = targets.filter(overlaps)
        if (!buttons.length) fallback ??= top
        const blocked = buttons.length ? buttons : lines.filter(overlaps)
        if (!blocked.length) { fallback = top; break }
        if (top === above) above = Math.min(...blocked.map(r => r.top)) - area.top - box.height - 1
        if (top === below) below = Math.max(...blocked.map(r => r.bottom)) - area.top + 1
      }
      host.style.top = Math.max(0, fallback ?? preferred) / area.height * 100 + '%'
    }
    const button = (title: string, label: string, click: () => void) => {
      const item = doc.createElement('button')
      item.type = 'button'
      item.textContent = label
      item.title = title
      item.setAttribute('aria-label', title)
      item.onclick = click
      controls.append(item)
      return item
    }
    const toggle = button('展开或收起镜头', '镜头', () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true'
      toggle.setAttribute('aria-expanded', String(open))
      toggle.textContent = open ? '›' : '镜头'
    })
    toggle.setAttribute('aria-expanded', 'false')
    const choose = (id: string) => { active = id; show(); placeControls?.() }
    const step = (delta: number) => {
      const frame = frames[frames.findIndex(item => item.id === active) + delta]
      if (frame) choose(frame.id)
    }
    previous = button('上一个镜头', '←', () => step(-1))
    select = doc.createElement('select')
    select.setAttribute('aria-label', '选择镜头')
    select.onchange = () => choose(select.value)
    controls.append(select)
    next = button('下一个镜头', '→', () => step(1))
    button('退出镜头', '×', () => { active = ''; show(); toggle.click() })
    message = doc.createElement('small')
    message.setAttribute('role', 'status')
    controls.append(message)
    for (const event of ['pointerdown', 'pointerup', 'click', 'keydown', 'change']) controls.addEventListener(event, e => e.stopPropagation())
    shadow.append(style, controls)
    viewport.append(host)
    resize = new win.ResizeObserver(schedule)
    resize.observe(viewport)
    resize.observe(controls)
    changes = new win.MutationObserver(() => {
      if (!animation || frames.some(frame => frame.id === active && frame.kind === 'follow')) schedule()
    })
    doc.addEventListener('scroll', onScroll, true)
    changes.observe(root, { childList: true, attributes: true, characterData: true, subtree: true })
  }
  const refresh = () => {
    const current = read()
    // Edit on the original canvas. Resume this instance's chosen shot only
    // while its definition still exists, even if it changed during the pause.
    if (active && current !== frames && !current?.some(frame => frame.id === active)) active = ''
    if (!current?.length || !playing()) { if (host) hide(); return }
    if (frames === current) { schedule(); return }
    if (!host) mount()
    frames = current
    select.replaceChildren(new win.Option('原画面', ''), ...frames.map((frame, index) =>
      new win.Option((index + 1) + ' · ' + frame.title, frame.id)))
    show()
  }
  refresh()
  return { refresh, dispose }
}
