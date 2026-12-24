import { scanHtmlSource } from '../htmlSourceScanner'
import { gestureScripts } from './glxGestureSource'

// In the sandbox window listeners on a free-form program may consume an event
// without canceling it. Leave those gestures to the work; the host's pan grip
// and zoom controls remain available even over a full-screen program.
export function trialViewportScript(html: string, localScript?:(src:string)=>string|undefined) {
  let pan = true, wheel = true
  const regions: string[] = []
  if (/<script\b/i.test(html)) {
    const handlers = gestureScripts(html)
    for (const token of scanHtmlSource(html).tokens) {
      const src = token.kind === 'start-tag' && token.name === 'script'
        ? token.attributes?.find(a=>a.name==='src')?.decodedValue : undefined
      if (!src && token.rawKind !== 'script') continue
      const handler = handlers.find(script => token.span.start >= script.from && token.span.end <= script.to)
      if (handler?.rules) {
        if (handler.rules.some(rule => rule.enabled !== false &&
          ['click', 'dblclick', 'drag', 'drop', 'swipe'].includes(rule.trigger.kind))) regions.push(handler.selector)
        continue
      }
      // Apply the same input ownership check to a locally linked classic script.
      // Unreadable sources and scripts with unknown dependencies retain all input.
      const code = src ? localScript?.(src) : html.slice(token.span.start, token.span.end)
      if (code === undefined || src && /\b(?:import|require)\b/.test(code)) return ''
      if (/\b(?:on)?(?:pointer|mouse|touch|drag)(?:down|start|move|up|end)\b/i.test(code) ||
        /(?:^|[^\w$.])(?:(?:window|document(?:\.body|\.documentElement)?)\s*\.\s*)?addEventListener\s*\(\s*["'`](?:dbl)?click\b/i.test(code)) pan = false
      if (/\b(?:on)?(?:mouse)?wheel\b/i.test(code)) wheel = false
    }
  }
  const reserved = JSON.stringify(regions.join(',')).replaceAll('<', '\\u003c')
  return pan || wheel ? `(${installTrialViewport.toString()})(editable,${pan},${wheel},${reserved});` : ''
}

/** Serialized into the author sandbox. Only report real input over unused
 * page space. A scrollable document keeps its wheel, including at its ends. */
function installTrialViewport(editable: () => boolean, pan: boolean, wheel: boolean, reserved: string) {
  function free(event: MouseEvent) {
    if (!event.isTrusted || event.defaultPrevented || editable() || !(event.target instanceof HTMLElement)) return false
    const target = event.target
    if (reserved && target.closest(reserved)) return false
    if (target.closest('a,button,label,input,textarea,select,summary,video,audio,canvas,iframe,[role=button],[tabindex],[draggable=true],[contenteditable],[data-jump],[data-state],[data-camera]')) return false
    for (let el: HTMLElement | null = target; el; el = el.parentElement) {
      if (el.onclick || el.ondblclick || el.onpointerdown || el.onmousedown || el.ontouchstart || el.onwheel) return false
      const style = getComputedStyle(el)
      if (!['auto', 'default'].includes(style.cursor) || style.touchAction === 'none') return false
      const scrollable = (mode: string) => /^(auto|scroll|overlay)$/.test(mode) ||
        (el === document.scrollingElement && mode === 'visible')
      if (el.scrollHeight > el.clientHeight && scrollable(style.overflowY) ||
        el.scrollWidth > el.clientWidth && scrollable(style.overflowX)) return false
    }
    for (const node of target.childNodes) {
      if (node.nodeType !== 3 || !node.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) if (event.clientX >= r.left && event.clientX < r.right &&
        event.clientY >= r.top && event.clientY < r.bottom) return false
    }
    return true
  }
  if (wheel) window.addEventListener('wheel', event => {
    if (!event.deltaY || !free(event)) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1
    parent.postMessage({ type: 'glx.trial.zoom', delta: event.deltaY * unit,
      x: event.clientX / innerWidth, y: event.clientY / innerHeight }, '*')
  }, { passive: false })
  if (!pan) return
  let last: PointerEvent | undefined
  let panned: number | undefined
  // A drag that ends on its starting element still dispatches a native click
  // after pointerup. Consume only that pointer's activation, not the next press.
  const release = () => {
    if (last?.pointerType==='touch') window.removeEventListener('touchmove',reserveTouch)
    last = undefined
  }
  const reset = () => { release(); panned = undefined }
  window.addEventListener('pointerdown', reset, true)
  window.addEventListener('pointerdown', event => {
    last = event.isPrimary && event.button === 0 && free(event) ? event : undefined
    if (last?.pointerType==='touch') window.addEventListener('touchmove',reserveTouch,{passive:false})
  })
  // A browser may cancel the pointer stream as soon as its scroll threshold
  // is crossed. Only reserve a single touch that began in unused space.
  function reserveTouch(event:TouchEvent) {
    if (event.touches.length !== 1 || event.defaultPrevented || editable() || !getSelection()?.isCollapsed) {
      release()
      return
    }
    if (event.cancelable) event.preventDefault()
  }
  window.addEventListener('pointermove', event => {
    if (!last || event.pointerId !== last.pointerId) return
    if (!event.isTrusted || !event.buttons || event.defaultPrevented || editable() || !getSelection()?.isCollapsed) {
      release()
      return
    }
    // The frame itself moves. Client coordinates would feed that motion back.
    const dx = event.screenX - last.screenX, dy = event.screenY - last.screenY
    if (Math.hypot(dx, dy) < 3) return
    last = event
    panned = event.pointerId
    parent.postMessage({ type: 'glx.trial.pan', dx, dy }, '*')
  })
  function suppressActivation(event: MouseEvent) {
    if (panned === undefined || !event.isTrusted || !event.detail || event.button !== 0 ||
      ('pointerId' in event && event.pointerId !== panned)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener('click', suppressActivation, true)
  window.addEventListener('dblclick', suppressActivation, true)
  window.addEventListener('pointercancel', reset, true)
  window.addEventListener('pointerup',release,true)
  window.addEventListener('blur', reset)
}
