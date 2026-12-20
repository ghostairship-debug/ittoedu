import type { ProgramBookmark, ProgramCamera } from '../../shared/contracts/component-platform/project'

/** Runs in both the live program document and the compiled reader. The host
 * serializes this function into the iframe. Keep its dependencies explicit. */
export function mountProgramCamera(root: HTMLElement, read: () => readonly ProgramCamera[] | undefined,
  boundTarget: (key: string) => Node | undefined, playing: () => boolean = () => true,
  readMarks?: () => readonly ProgramBookmark[] | undefined, present?: (index: number | null) => void,
  controlsChanged?: () => void, cameraChanged?: (id: string | null) => void) {
  const doc = root.ownerDocument, win = doc.defaultView!
  let host: HTMLElement | undefined, select: HTMLSelectElement, message: HTMLElement
  let previous: HTMLButtonElement, next: HTMLButtonElement
  // Camera IDs are unique. A talk may visit the same heading several times.
  let active: string | number = ''
  let remoteIndex: number | null = null
  let incoming: { id: string; report?: (visible: boolean) => void; visible?: boolean } | undefined
  const empty: never[] = []
  let frames: readonly ProgramCamera[] = empty, marks: readonly ProgramBookmark[] = empty
  const scroll = new Map<Element, ScrollToOptions>()
  let marked: Element | undefined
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
  const rememberScroll = (start: Element | null) => {
    for (let el = start; el; el = el.parentElement) {
      if (!scroll.has(el) && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight))
        scroll.set(el, { left: el.scrollLeft, top: el.scrollTop, behavior: 'instant' })
    }
  }
  const restoreScroll = (keep = false) => {
    for (const [el, position] of scroll) el.scrollTo(position)
    if (!keep) scroll.clear()
  }
  const point = (id: string, reveal: boolean) => {
    // A bookmark title is editable. Only its saved destination can identify
    // an existing heading or element. Never replay a button, scene or form.
    const byId = id.startsWith('id:')
    const candidates = root.querySelectorAll(byId ? '[id]' : 'h1,h2,h3,h4,h5,h6,[role="heading"]')
    const matches = Array.from(candidates).filter(el => byId ? 'id:' + el.id === id
      : 'heading:' + el.textContent?.replace(/\s+/g, ' ').trim() === id)
    const node = matches[0]
    if (matches.length !== 1 || !node?.getClientRects().length || win.getComputedStyle(node).visibility !== 'visible'
      || node.closest('[hidden],[aria-hidden="true"]')) {
      if (host) message.textContent = '当前画面找不到唯一的讲解位置'
      return
    }
    if (reveal) {
      rememberScroll(node.parentElement)
      node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }
    marked = node
    const ring = { outline: '3px solid #ffcf53', outlineOffset: '2px', boxShadow: '0 0 0 6px #14332c' }
    animation = node.animate([ring, ring], { duration: 0, fill: 'forwards' })
  }
  const releaseRemote = () => {
    if (remoteIndex !== null) present?.(null)
    remoteIndex = null
  }
  const result = (index: number, reached: boolean) => {
    if (host && remoteIndex === index) message.textContent = reached ? '' : '当前画面无法定位该程序的讲解位置'
  }
  const cameraOf = (mark?: ProgramBookmark) => {
    if (mark?.kind !== 'camera' || mark.instanceId || mark.unresolved) return
    const found = frames.filter(frame => frame.id === mark.id)
    if (found.length === 1) return found[0]
  }
  const activeCamera = () => typeof active === 'number' ? cameraOf(marks[active - 1]) : frames.find(frame => frame.id === active)
  const display = (reveal: boolean) => {
    reset()
    marked = undefined
    if (incoming) {
      point(incoming.id, reveal)
      if (incoming.visible !== !!marked) {
        incoming.visible = !!marked
        incoming.report?.(incoming.visible)
      }
      return
    }
    if (!host) return
    const mark = typeof active === 'number' ? marks[active - 1] : undefined
    if (!mark?.instanceId || mark.unresolved || mark.kind === 'camera') releaseRemote()
    if (remoteIndex === null || reveal) message.textContent = ''
    if (typeof active === 'number') {
      select.selectedIndex = frames.length + active
      previous.disabled = active <= 1
      next.disabled = active === marks.length
      if (mark?.kind !== 'camera') {
        if (mark?.unresolved) message.textContent = '当前画面找不到唯一的讲解位置'
        else if (mark?.instanceId) {
          if (reveal) {
            restoreScroll()
            remoteIndex = active - 1
            if (present) present(remoteIndex)
            else result(remoteIndex, false)
          }
        } else if (mark) point(mark.id, reveal)
        return
      }
    } else {
      const index = frames.findIndex(frame => frame.id === active)
      select.value = frames[index]?.id ?? ''
      previous.disabled = index <= 0
      next.disabled = index === frames.length - 1 && !!frames.length
    }
    // A shot inside the talk uses the original viewport, but focusing an
    // input in it can scroll again. Keep the starting position until exit.
    if (mark) {
      if (reveal) { rememberScroll(root); restoreScroll(true) }
    } else restoreScroll()
    const frame = activeCamera()
    if (!frame) {
      if (mark?.kind === 'camera') message.textContent = '原镜头已无法定位，已显示全景'
      return
    }
    if (frame.kind === 'overview') return frame.id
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
    return frame.id
  }
  // A requested shot may have lost its target. Report what was displayed,
  // and avoid sending an event for every resize or mutation of the scene.
  let reported: string | null = null
  const report = (id: string | null) => {
    if (id === reported) return
    reported = id
    cameraChanged?.(id)
  }
  const show = (reveal = false) => report(display(reveal) ?? null)
  const schedule = () => {
    if (!pending) pending = win.requestAnimationFrame(() => {
      pending = 0
      if (active || incoming) show()
      placeControls?.()
    })
  }
  const onScroll = () => { if (!animation) schedule() }
  const hide = () => {
    report(null)
    releaseRemote()
    incoming = undefined
    reset()
    restoreScroll()
    if (pending) win.cancelAnimationFrame(pending)
    pending = 0
    resize?.disconnect()
    changes?.disconnect()
    doc.removeEventListener('scroll', onScroll, true)
    placeControls = undefined
    if (host) {
      host.remove()
      host = undefined
      controlsChanged?.()
    }
    marked = undefined
  }
  const dispose = () => {
    hide()
    active = ''
  }
  const choose = (id: string | number) => { active = id; show(true); placeControls?.() }
  // The directory can choose a saved shot just before the normal trial starts.
  // Keep the edit canvas untouched until refresh sees playback on this mount.
  const visit = (id: string) => {
    if (!read()?.some(frame => frame.id === id)) return false
    if (host) choose(id)
    else active = id
    return true
  }
  const mount = () => {
    const name = frames.length ? '镜头' : '讲解'
    host = doc.createElement('div')
    host.dataset.programCamera = ''
    host.style.cssText = 'all:initial;position:' + (fullWindow ? 'fixed' : 'absolute') +
      ';right:8px;top:50%;z-index:2147483646;max-width:calc(100% - 16px)'
    const shadow = host.attachShadow({ mode: 'open' })
    const style = doc.createElement('style')
    style.textContent = 'div{display:flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background:#17382fee;box-shadow:0 2px 8px #0003;font:13px system-ui;color:white}button,select{padding:5px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}select{min-width:0;max-width:12em}option{color:#18382f;background:white}button:disabled{opacity:.4;cursor:default}button:enabled:hover,select:hover{background:#ffffff22}button[aria-expanded=false]~:not(small){display:none}small{max-width:11em;line-height:1.5}small:empty{display:none}'
    const controls = doc.createElement('div')
    controls.setAttribute('role', 'group')
    controls.setAttribute('aria-label', frames.length ? '讲解镜头' : '讲解路线')
    // Only measure lines under the right-hand strip. A paragraph's block
    // can span the whole frame even where its last line leaves room.
    placeControls = () => {
      if (!host) return
      const box = host.getBoundingClientRect()
      const area = fullWindow ? { top: 0, height: viewport.clientHeight } : viewport.getBoundingClientRect()
      if (!box.height || !area.height) return
      const compact = controls.offsetWidth + 8 > viewport.clientWidth / 4
      const end = area.height - box.height
      // Lecture stops often point to diagrams. A gap between labels near
      // the middle can still be occupied by the diagram itself.
      const preferred = compact || marks.length ? Math.min(8, end) : end / 2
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
      controlsChanged?.()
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
    const toggle = button('展开或收起' + name, name, () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true'
      toggle.setAttribute('aria-expanded', String(open))
      toggle.textContent = open ? '›' : name
    })
    toggle.setAttribute('aria-expanded', 'false')
    const step = (delta: number) => {
      // Only an explicitly mixed talk changes the first step from the original
      // view. Selecting a standalone shot still navigates the camera list.
      if (!frames.length || typeof active === 'number' || !active && marks.some(mark => mark.kind === 'camera')) {
        const ordinal = (typeof active === 'number' ? active : 0) + delta
        if (marks[ordinal - 1]) choose(ordinal)
        return
      }
      const frame = frames[frames.findIndex(item => item.id === active) + delta]
      if (frame) choose(frame.id)
    }
    const position = marks.length ? '讲解位置' : '镜头'
    previous = button('上一个' + position, '←', () => step(-1))
    select = doc.createElement('select')
    select.setAttribute('aria-label', '选择' + position)
    select.onchange = () => choose(select.selectedIndex > frames.length ? select.selectedIndex - frames.length : select.value)
    controls.append(select)
    next = button('下一个' + position, '→', () => step(1))
    button('退出' + name, '×', () => { active = ''; show(); toggle.click() })
    message = doc.createElement('small')
    message.setAttribute('role', 'status')
    controls.append(message)
    for (const event of ['pointerdown', 'pointerup', 'click', 'keydown', 'change']) controls.addEventListener(event, e => e.stopPropagation())
    shadow.append(style, controls)
    viewport.append(host)
    resize = new win.ResizeObserver(schedule)
    resize.observe(viewport)
    resize.observe(controls)
    watch()
  }
  const watch = () => {
    changes?.disconnect()
    changes = new win.MutationObserver(records => {
      const target = marked
      if (!animation || target && (!target.isConnected || records.some(r =>
        target.contains(r.target) || r.type === 'attributes' && r.target.contains(target)))
        || activeCamera()?.kind === 'follow') schedule()
    })
    doc.addEventListener('scroll', onScroll, true)
    changes.observe(root, { childList: true, attributes: true, characterData: true, subtree: true })
  }
  const follow = (id: string | null, report?: (visible: boolean) => void) => {
    if (!id || !playing()) {
      incoming = undefined
      if (!host) hide()
      else show()
      if (id) report?.(false)
      return
    }
    incoming = { id, report }
    if (!host) watch()
    show(true)
  }
  const refresh = () => {
    const current = read() ?? empty, route = readMarks?.() ?? empty
    // Edit on the original canvas. Resume this instance's chosen shot only
    // while its definition still exists, even if it changed during the pause.
    if (typeof active === 'number') {
      if (marks[active - 1]?.kind !== route[active - 1]?.kind || marks[active - 1]?.id !== route[active - 1]?.id ||
        marks[active - 1]?.instanceId !== route[active - 1]?.instanceId) active = ''
    } else if (active && current !== frames && !current.some(frame => frame.id === active)) active = ''
    if (!playing()) { if (host || incoming) hide(); return }
    if (!(current.length || route.length)) { if (host) hide(); return }
    if (host && frames === current && marks === route) { schedule(); return }
    if (host && (!!current.length !== !!frames.length || !!route.length !== !!marks.length)) hide()
    frames = current
    marks = route
    if (!host) mount()
    select.replaceChildren(new win.Option('原画面', ''), ...frames.map((frame, index) =>
      new win.Option((index + 1) + ' · ' + frame.title, frame.id)))
    if (marks.length) {
      const group = doc.createElement('optgroup')
      group.label = '讲解路线'
      group.append(...marks.map((mark, index) => {
        const title = mark.customTitle ? mark.title : cameraOf(mark)?.title ?? mark.title
        return new win.Option((index + 1) + (mark.kind === 'camera' ? ' · 镜头 · ' : ' · ') + title, mark.id)
      }))
      select.append(group)
    }
    show(true)
    // Place the first hit area before the initial resize notification.
    placeControls?.()
  }
  refresh()
  return { refresh, dispose, follow, result, visit, controlsRect: () => host?.getBoundingClientRect() }
}
